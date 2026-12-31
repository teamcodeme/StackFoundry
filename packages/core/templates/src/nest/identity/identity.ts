import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file, lines, q } from '../shared/code.js';

/**
 * Built-in identity (P4, ADR 0018): `auth.mode: jwt` in full-stack mode. The API keeps its own users and sessions:
 * scrypt password hashes, lockout after repeated failures, short-lived HS256 access tokens signed with JWT_SECRET,
 * and refresh tokens that live only in an HttpOnly, Secure, SameSite=Strict cookie scoped to /api/auth. Refresh
 * tokens rotate on every use; presenting a used one revokes the whole session (reuse detection).
 * Tables `app_user` and `app_session` come from the schema model (database/schema.ts) and its migrations.
 */

export const REFRESH_COOKIE = 'sf_refresh';
export const CSRF_HEADER = 'x-stackfoundry-csrf';

/** apps/api/src/identity/password.generated.ts */
export function passwordFile(): string {
  return file(`${GENERATED_TS}
// Password hashing with scrypt (OWASP parameters N=2^15, r=8, p=3) from node:crypto: no native add-ons.
// Stored as scrypt$N$r$p$salt$hash (base64url). Verification is constant time; unknown users are checked against a
// dummy hash so response times do not reveal which usernames exist.
import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';

const N = 32768;
const R = 8;
const P = 3;
const KEY_LENGTH = 32;
const MAX_MEMORY = 96 * 1024 * 1024;
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 256;

function scrypt(password: string, salt: Buffer, n: number, r: number, p: number): Promise<Buffer> {
  const options: ScryptOptions = { N: n, r, p, maxmem: MAX_MEMORY };
  return new Promise((resolve, reject) => scryptCallback(password.normalize('NFKC'), salt, KEY_LENGTH, options, (error, key) => (error ? reject(error) : resolve(key))));
}

/** Why a new password is not acceptable, or undefined. Length is what matters (NIST SP 800-63B). */
export function passwordProblem(password: string, username: string): string | undefined {
  if (password.length < PASSWORD_MIN_LENGTH) return \`Passwords need at least \${PASSWORD_MIN_LENGTH} characters.\`;
  if (password.length > PASSWORD_MAX_LENGTH) return \`Passwords may have at most \${PASSWORD_MAX_LENGTH} characters.\`;
  if (password.toLowerCase().includes(username.toLowerCase())) return 'Passwords may not contain the username.';
  if (new Set(password).size < 5) return 'Passwords need at least 5 different characters.';
  return undefined;
}

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password, salt, N, R, P);
  return ['scrypt', N, R, P, salt.toString('base64url'), key.toString('base64url')].join('$');
}

const DUMMY = 'scrypt$32768$8$3$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';

/** true when the password matches. A malformed or missing hash never matches. */
export async function verifyPassword(password: string, stored: string | null | undefined): Promise<boolean> {
  const parts = (stored ?? DUMMY).split('$');
  const [kind, n, r, p, salt, hash] = parts;
  if (parts.length !== 6 || kind !== 'scrypt' || !salt || !hash) return false;
  const params = [Number(n), Number(r), Number(p)] as const;
  if (!params.every(x => Number.isInteger(x) && x > 0) || params[0] > 1_048_576 || params[1] > 32 || params[2] > 16) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scrypt(password.slice(0, PASSWORD_MAX_LENGTH), Buffer.from(salt, 'base64url'), ...params);
  return stored !== null && stored !== undefined && expected.length === actual.length && timingSafeEqual(expected, actual);
}
`);
}

/** apps/api/src/identity/dto/login.dto.generated.ts */
export function loginDto(): string {
  return file(`${GENERATED_TS}
import * as api from '@nestjs/swagger';
import * as v from 'class-validator';

export class LoginDto {
  @api.ApiProperty({ maxLength: 64 })
  @v.IsString()
  @v.MinLength(1)
  @v.MaxLength(64)
  username!: string;

  @api.ApiProperty({ maxLength: 256, format: 'password' })
  @v.IsString()
  @v.MinLength(1)
  @v.MaxLength(256)
  password!: string;
}

export class TokenResponseDto {
  @api.ApiProperty()
  accessToken!: string;

  @api.ApiProperty({ enum: ['Bearer'] })
  tokenType!: 'Bearer';

  @api.ApiProperty({ description: 'Seconds until the access token expires' })
  expiresIn!: number;
}
`);
}

/** apps/api/src/identity/identity.service.generated.ts */
export function identityService(): string {
  return file(`${GENERATED_TS}
// Login, refresh-token rotation with reuse detection, and logout for the built-in identity.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { SignJWT } from 'jose';
import type { DataSource } from 'typeorm';
import { loadConfig, type AppConfig } from '../config/configuration.generated.js';
import { AuditService } from '../audit/audit.service.generated.js';
import { currentContext } from '../common/request-context/request-context.generated.js';
import { verifyPassword } from './password.generated.js';

export const MAX_FAILED_LOGINS = 5;
export const LOCKOUT_MINUTES = 15;
const INVALID = 'Invalid username or password.';
const SESSION_INVALID = 'Your session has ended. Sign in again.';

export interface IssuedSession {
  readonly accessToken: string;
  readonly expiresIn: number;
  readonly refreshToken: string;
  /** Seconds the refresh cookie may live (the session's absolute end). */
  readonly refreshMaxAge: number;
}

interface UserRow { id: string; username: string; password_hash: string; roles: string[]; status: string; locked: boolean }
interface SessionRow { id: string; user_id: string; family_id: string; expires_at: Date; revoked_at: Date | null }

export const tokenHash = (token: string): string => createHash('sha256').update(token).digest('hex');
export const normaliseUsername = (username: string): string => username.trim().toLowerCase();

@Injectable()
export class IdentityService {
  private readonly config: AppConfig = loadConfig();
  private readonly key = new TextEncoder().encode(this.config.auth.secret ?? '');

  constructor(@InjectDataSource() private readonly dataSource: DataSource, private readonly audit: AuditService) {}

  async login(username: string, password: string): Promise<IssuedSession> {
    const name = normaliseUsername(username);
    // PostgreSQL has no text with a NUL character, so no user has such a name.
    const rows: UserRow[] = name.includes('\\0') ? [] : await this.dataSource.query(
      'SELECT id, username, password_hash, roles, status, (locked_until IS NOT NULL AND locked_until > now()) AS locked FROM app_user WHERE username = $1',
      [name],
    );
    const user = rows[0];
    // Always run the hash, also for unknown, disabled or locked users, so timing does not tell them apart.
    const matches = await verifyPassword(password, user?.password_hash);
    if (!user || user.status !== 'active' || user.locked || !matches) {
      if (user && user.status === 'active' && !user.locked && !matches) {
        await this.dataSource.query(
          \`UPDATE app_user SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN failed_logins + 1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END
           WHERE id = $1\`,
          [user.id, MAX_FAILED_LOGINS, LOCKOUT_MINUTES],
        );
      }
      await this.audit.security('identity.login', 'failure', { reason: !user ? 'unknown-user' : user.status !== 'active' ? 'disabled' : user.locked ? 'locked' : 'bad-password' });
      throw new UnauthorizedException(INVALID);
    }
    await this.dataSource.query('UPDATE app_user SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [user.id]);
    const ctx = currentContext();
    if (ctx) ctx.principal = { subject: user.id, roles: user.roles, claims: {} };
    await this.audit.security('identity.login', 'success');
    return this.startSession(user);
  }

  /** Rotate a refresh token. A token that was already used revokes its whole session family. */
  async refresh(refreshToken: string | undefined): Promise<IssuedSession> {
    if (!refreshToken || !/^[A-Za-z0-9_-]{43}$/.test(refreshToken)) throw new UnauthorizedException(SESSION_INVALID);
    // A refused refresh must still revoke (reuse, disabled user): decide inside the transaction, revoke after it, so
    // the revocation is not rolled back with the refused rotation.
    const outcome = await this.dataSource.transaction(async manager => {
      const rows: SessionRow[] = await manager.query(
        'SELECT id, user_id, family_id, expires_at, revoked_at FROM app_session WHERE token_hash = $1 FOR UPDATE',
        [tokenHash(refreshToken)],
      );
      const session = rows[0];
      if (!session) return { refused: 'unknown' as const };
      if (session.revoked_at !== null) return { refused: 'reused' as const, family: session.family_id };
      if (session.expires_at.getTime() <= Date.now()) return { refused: 'expired' as const };
      const users: UserRow[] = await manager.query(
        'SELECT id, username, password_hash, roles, status, false AS locked FROM app_user WHERE id = $1',
        [session.user_id],
      );
      const user = users[0];
      if (!user || user.status !== 'active') return { refused: 'disabled' as const, family: session.family_id };
      await manager.query('UPDATE app_session SET revoked_at = now() WHERE id = $1', [session.id]);
      const next = randomBytes(32).toString('base64url');
      await manager.query(
        'INSERT INTO app_session (id, user_id, family_id, token_hash, expires_at) VALUES ($1, $2, $3, $4, $5)',
        [randomUUID(), user.id, session.family_id, tokenHash(next), session.expires_at],
      );
      const access = await this.accessToken(user);
      return { issued: { ...access, refreshToken: next, refreshMaxAge: Math.max(1, Math.floor((session.expires_at.getTime() - Date.now()) / 1000)) } };
    });
    if (outcome.issued) return outcome.issued;
    if (outcome.refused === 'reused' || outcome.refused === 'disabled') {
      await this.dataSource.query('UPDATE app_session SET revoked_at = now() WHERE family_id = $1 AND revoked_at IS NULL', [outcome.family]);
      if (outcome.refused === 'reused') await this.audit.security('identity.refresh-reuse', 'failure', { session: outcome.family });
    }
    throw new UnauthorizedException(SESSION_INVALID);
  }

  /** End the session of this refresh token (all tokens of its family). Unknown tokens are ignored. */
  async logout(refreshToken: string | undefined): Promise<void> {
    if (!refreshToken || !/^[A-Za-z0-9_-]{43}$/.test(refreshToken)) return;
    await this.dataSource.query(
      'UPDATE app_session SET revoked_at = now() WHERE revoked_at IS NULL AND family_id = (SELECT family_id FROM app_session WHERE token_hash = $1)',
      [tokenHash(refreshToken)],
    );
    await this.audit.security('identity.logout', 'success');
  }

  private async startSession(user: UserRow): Promise<IssuedSession> {
    const refreshToken = randomBytes(32).toString('base64url');
    const lifetime = this.config.auth.identity.sessionHours * 3600;
    await this.dataSource.query(
      "INSERT INTO app_session (id, user_id, family_id, token_hash, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))",
      [randomUUID(), user.id, randomUUID(), tokenHash(refreshToken), lifetime],
    );
    // Housekeeping: sessions that ended more than a day ago are no longer needed for reuse detection.
    await this.dataSource.query("DELETE FROM app_session WHERE expires_at < now() - interval '1 day'");
    return { ...(await this.accessToken(user)), refreshToken, refreshMaxAge: lifetime };
  }

  private async accessToken(user: UserRow): Promise<{ accessToken: string; expiresIn: number }> {
    const expiresIn = this.config.auth.identity.accessTokenSeconds;
    const accessToken = await new SignJWT({ roles: user.roles, preferred_username: user.username })
      .setProtectedHeader({ alg: 'HS256', typ: 'JWT' })
      .setSubject(user.id)
      .setIssuer(this.config.auth.issuer)
      .setAudience(this.config.auth.audience)
      .setIssuedAt()
      .setJti(randomUUID())
      .setExpirationTime(Math.floor(Date.now() / 1000) + expiresIn)
      .sign(this.key);
    return { accessToken, expiresIn };
  }
}
`);
}

/** apps/api/src/identity/identity.controller.generated.ts */
export function identityController(m: ProjectModel): string {
  const shared = m.tenancy.mode !== 'single';
  return file(lines(
    GENERATED_TS,
    '// POST /api/auth/login, /refresh and /logout. The refresh token never reaches JavaScript: it travels only in an',
    `// HttpOnly, Secure, SameSite=Strict cookie scoped to /api/auth. /refresh and /logout also need the ${CSRF_HEADER}`,
    '// header, which a cross-site form cannot send.',
    "import { Body, Controller, ForbiddenException, HttpCode, Post, Req, Res } from '@nestjs/common';",
    "import { ApiTags } from '@nestjs/swagger';",
    m.security.rateLimiting ? "import { Throttle } from '@nestjs/throttler';" : undefined,
    m.security.rateLimiting ? "import { loadConfig } from '../config/configuration.generated.js';" : undefined,
    "import type { FastifyReply, FastifyRequest } from 'fastify';",
    `import { Public${shared ? ', TenantScope' : ''} } from '../security/decorators.generated.js';`,
    "import { IdentityService, type IssuedSession } from './identity.service.generated.js';",
    "import { LoginDto, TokenResponseDto } from './dto/login.dto.generated.js';",
    '',
    `export const REFRESH_COOKIE = ${q(REFRESH_COOKIE)};`,
    `export const CSRF_HEADER = ${q(CSRF_HEADER)};`,
    "const COOKIE_PATH = '/api/auth';",
    m.security.rateLimiting ? '/** Sign-in attempts per client and minute (RATE_LIMIT_LOGIN_PER_MINUTE), on top of the per-account lockout. */\nconst LOGIN_LIMIT = loadConfig().rateLimit.loginPerMinute;' : undefined,
    '',
    'export function readCookie(header: string | undefined, name: string): string | undefined {',
    '  if (!header || header.length > 8192) return undefined;',
    "  for (const part of header.split(';')) {",
    "    const index = part.indexOf('=');",
    '    if (index > 0 && part.slice(0, index).trim() === name) return part.slice(index + 1).trim();',
    '  }',
    '  return undefined;',
    '}',
    '',
    'function setRefreshCookie(reply: FastifyReply, value: string, maxAge: number): void {',
    "  void reply.header('set-cookie', `${REFRESH_COOKIE}=${value}; Path=${COOKIE_PATH}; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Strict`);",
    '}',
    '',
    'function requireCsrfHeader(request: FastifyRequest): void {',
    "  if (request.headers[CSRF_HEADER] !== '1') throw new ForbiddenException('Missing CSRF header.');",
    '}',
    '',
    "@ApiTags('Auth')",
    shared ? "@TenantScope('none')" : undefined,
    "@Controller('auth')",
    'export class IdentityController {',
    '  constructor(private readonly identity: IdentityService) {}',
    '',
    "  @Post('login')",
    '  @Public()',
    '  @HttpCode(200)',
    m.security.rateLimiting ? '  @Throttle({ default: { limit: LOGIN_LIMIT, ttl: 60_000 } })' : undefined,
    '  async login(@Body() body: LoginDto, @Res({ passthrough: true }) reply: FastifyReply): Promise<TokenResponseDto> {',
    '    return this.issue(reply, await this.identity.login(body.username, body.password));',
    '  }',
    '',
    "  @Post('refresh')",
    '  @Public()',
    '  @HttpCode(200)',
    m.security.rateLimiting ? '  @Throttle({ default: { limit: LOGIN_LIMIT * 3, ttl: 60_000 } })' : undefined,
    '  async refresh(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<TokenResponseDto> {',
    '    requireCsrfHeader(request);',
    '    try {',
    '      return this.issue(reply, await this.identity.refresh(readCookie(request.headers.cookie, REFRESH_COOKIE)));',
    '    } catch (error) {',
    "      setRefreshCookie(reply, '', 0);",
    '      throw error;',
    '    }',
    '  }',
    '',
    "  @Post('logout')",
    '  @Public()',
    '  @HttpCode(204)',
    '  async logout(@Req() request: FastifyRequest, @Res({ passthrough: true }) reply: FastifyReply): Promise<void> {',
    '    requireCsrfHeader(request);',
    '    await this.identity.logout(readCookie(request.headers.cookie, REFRESH_COOKIE));',
    "    setRefreshCookie(reply, '', 0);",
    '  }',
    '',
    '  private issue(reply: FastifyReply, session: IssuedSession): TokenResponseDto {',
    '    setRefreshCookie(reply, session.refreshToken, session.refreshMaxAge);',
    "    return { accessToken: session.accessToken, tokenType: 'Bearer', expiresIn: session.expiresIn };",
    '  }',
    '}',
  ));
}

/** apps/api/src/identity/identity.module.generated.ts */
export function identityModule(): string {
  return file(`${GENERATED_TS}
import { Module } from '@nestjs/common';
import { IdentityController } from './identity.controller.generated.js';
import { IdentityService } from './identity.service.generated.js';

@Module({ controllers: [IdentityController], providers: [IdentityService] })
export class IdentityModule {}
`);
}

/** apps/api/src/identity/manage-users.generated.ts — operator CLI; there are no default accounts. */
export function manageUsers(): string {
  return file(`${GENERATED_TS}
// Manage built-in users from a trusted shell. There is no default account and no sign-up: an operator creates the
// first administrator here. Passwords come from STACKFOUNDRY_USER_PASSWORD or standard input, never from arguments
// (they would end up in shell history and process lists).
//
//   npm run user:create -w apps/api -- <username> ROLE_ADMIN[,ROLE_...]
//   npm run user:password -w apps/api -- <username>      (also ends the user's sessions)
//   npm run user:disable -w apps/api -- <username>       (also ends the user's sessions)
//   npm run user:enable -w apps/api -- <username>
import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { stdin } from 'node:process';
import dataSource from '../database/data-source.generated.js';
import { hashPassword, passwordProblem } from './password.generated.js';
import { normaliseUsername } from './identity.service.generated.js';

const USERNAME = /^[a-z0-9][a-z0-9._@-]{2,63}$/;
const ROLE = /^[A-Z][A-Z0-9_]{1,63}$/;

async function readPassword(): Promise<string> {
  const fromEnv = process.env['STACKFOUNDRY_USER_PASSWORD'];
  if (fromEnv) return fromEnv;
  if (stdin.isTTY) throw new Error('Pipe the password on standard input or set STACKFOUNDRY_USER_PASSWORD.');
  let text = '';
  for await (const chunk of stdin) text += String(chunk);
  return text.replace(/\\r?\\n$/, '');
}

async function main(): Promise<void> {
  const [command, rawName, rawRoles] = process.argv.slice(2);
  const username = normaliseUsername(rawName ?? '');
  if (!command || !['create', 'password', 'disable', 'enable'].includes(command) || !USERNAME.test(username)) {
    throw new Error('Usage: manage-users <create|password|disable|enable> <username> [ROLE_A,ROLE_B]');
  }
  await dataSource.initialize();
  try {
    if (command === 'create' || command === 'password') {
      const password = await readPassword();
      const problem = passwordProblem(password, username);
      if (problem) throw new Error(problem);
      const hash = await hashPassword(password);
      if (command === 'create') {
        const roles = (rawRoles ?? '').split(',').map(r => r.trim()).filter(Boolean);
        if (roles.some(r => !ROLE.test(r))) throw new Error('Roles look like ROLE_ADMIN,ROLE_USER.');
        await dataSource.query('INSERT INTO app_user (id, username, password_hash, roles) VALUES ($1, $2, $3, $4)', [randomUUID(), username, hash, roles]);
      } else {
        const done: [unknown[], number] = await dataSource.query('UPDATE app_user SET password_hash = $2, password_changed_at = now(), failed_logins = 0, locked_until = NULL WHERE username = $1', [username, hash]);
        if (done[1] !== 1) throw new Error('No such user.');
      }
    } else {
      const done: [unknown[], number] = await dataSource.query('UPDATE app_user SET status = $2 WHERE username = $1', [username, command === 'disable' ? 'disabled' : 'active']);
      if (done[1] !== 1) throw new Error('No such user.');
    }
    if (command !== 'create' && command !== 'enable') {
      await dataSource.query('UPDATE app_session SET revoked_at = now() WHERE revoked_at IS NULL AND user_id = (SELECT id FROM app_user WHERE username = $1)', [username]);
    }
    const id: { id: string }[] = await dataSource.query('SELECT id FROM app_user WHERE username = $1', [username]);
    console.log(\`\${command}: \${username} (subject \${id[0]?.id ?? '?'})\`);
  } finally {
    await dataSource.destroy();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
`);
}
