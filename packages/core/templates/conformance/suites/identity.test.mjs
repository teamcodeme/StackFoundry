// The users that the service keeps itself: signing in, the session in a cookie that no script can read, and signing out.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { before, describe, it } from 'node:test';
import { Api, model, multiTenant } from '../lib/api.mjs';

const PASSWORD = 'correct horse battery staple';
const CSRF = { 'x-stackfoundry-csrf': '1' };
const COOKIE = /^sf_refresh=([\w-]{43}); Path=\/api\/auth; Max-Age=(\d+); HttpOnly; Secure; SameSite=Strict$/;
const CLEARED = 'sf_refresh=; Path=/api/auth; Max-Age=0; HttpOnly; Secure; SameSite=Strict';

/** Runs the command that manages the users, with the password on its standard input. Returns its exit code and what it said. */
function users(args, password = '') {
  const [program, ...parameters] = model.service.users;
  const { STACKFOUNDRY_USER_PASSWORD: _none, ...env } = process.env;
  return new Promise(resolve => {
    const child = execFile(program, [...parameters, ...args], { cwd: new URL(`../../../${model.service.directory}/`, import.meta.url), env }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
    child.stdin.on('error', () => {}).end(password);
  });
}

describe('built-in identity', { skip: model.features.identity ? false : 'the project has no users of its own' }, () => {
  let api;
  before(async () => { api = await Api.connect(); });

  const post = (action, options) => api.request('POST', `/api/auth/${action}`, { tenant: null, ...options });
  const login = (username, password = PASSWORD) => post('login', { body: { username, password } });
  const withCookie = (action, token, headers = CSRF) => post(action, { headers: { ...headers, ...(token === undefined ? {} : { cookie: `theme=dark; sf_refresh=${token}; other=1` }) } });
  const refresh = (token, headers) => withCookie('refresh', token, headers);
  const cookieOf = response => {
    assert.equal(response.status, 200, JSON.stringify(response.body));
    const [, token, seconds] = COOKIE.exec(response.headers['set-cookie']) ?? assert.fail(`the cookie is ${response.headers['set-cookie']}`);
    return { token, seconds: Number(seconds) };
  };
  const manage = async (...args) => {
    const { code, stdout, stderr } = await users(args, `${PASSWORD}\n`);
    assert.equal(code, 0, stderr);
    return stdout;
  };
  const newUser = async (roles = 'ROLE_USER') => {
    const username = `u${randomUUID().slice(0, 12)}`;
    const [, subject] = /\(subject ([\da-f-]{36})\)/.exec(await manage('create', username, roles));
    return { username, subject };
  };

  it('signs a user in with a short token, and a cookie that only this service gets back', async () => {
    const { username, subject } = await newUser('ROLE_ADMIN,ROLE_USER');
    const response = await login(`  ${username.toUpperCase()} `);
    assert.ok(cookieOf(response).seconds > 0);
    assert.deepEqual(Object.keys(response.body).sort(), ['accessToken', 'expiresIn', 'tokenType'], 'the refresh token is in the cookie alone');
    assert.equal(response.body.tokenType, 'Bearer');
    assert.ok(response.body.expiresIn > 0 && response.body.expiresIn <= 3600);
    const { body: me } = await api.request('GET', '/api/account', { token: response.body.accessToken, tenant: null });
    assert.deepEqual({ subject: me.subject, username: me.username, roles: me.roles }, { subject, username, roles: ['ROLE_ADMIN', 'ROLE_USER'] });
  });

  it('gives a wrong password, an unknown user and a disabled one the same answer', async () => {
    const [known, disabled] = [await newUser(), await newUser()];
    await manage('disable', disabled.username);
    const answers = [await login(known.username, 'wrong password!!'), await login(`nobody-${randomUUID().slice(0, 8)}`), await login(disabled.username), await login('nul\u0000')];
    for (const { status, body } of answers) assert.deepEqual([status, body.detail], [401, 'Invalid username or password.']);
    await manage('enable', disabled.username);
    assert.equal((await login(disabled.username)).status, 200);
  });

  it('locks an account after five failures, even for the right password', async () => {
    const { username } = await newUser();
    for (let i = 0; i < 4; i += 1) assert.equal((await login(username, 'wrong password!!')).status, 401);
    assert.equal((await login(username)).status, 200, 'a success starts the count again');
    for (let i = 0; i < 5; i += 1) assert.equal((await login(username, 'wrong password!!')).status, 401);
    assert.equal((await login(username)).status, 401);
    await manage('password', username);
    assert.equal((await login(username)).status, 200, 'a new password unlocks it');
  });

  it('refuses a body that is not a name and a password', async () => {
    const fine = { username: 'maria', password: PASSWORD };
    for (const body of [{}, { ...fine, username: '' }, { ...fine, password: '' }, { ...fine, username: 'x'.repeat(65) }, { ...fine, password: 'x'.repeat(257) }, { ...fine, username: 7 }, { ...fine, admin: true }]) {
      assert.equal((await post('login', { body })).status, 400, JSON.stringify(body).slice(0, 80));
    }
  });

  it('gives a new refresh token for every use, within the same end', async () => {
    const { username } = await newUser();
    const first = cookieOf(await login(username));
    assert.equal((await refresh(first.token, {})).status, 403, 'a form of another site cannot send the header');
    const second = cookieOf(await refresh(first.token));
    assert.notEqual(second.token, first.token);
    assert.ok(second.seconds <= first.seconds, 'the session does not get longer');
    cookieOf(await refresh(second.token));
  });

  it('ends the whole session when a used refresh token comes back', async () => {
    const { username } = await newUser();
    const [first, other] = [cookieOf(await login(username)), cookieOf(await login(username))];
    const second = cookieOf(await refresh(first.token));
    const reused = await refresh(first.token);
    assert.equal(reused.status, 401);
    assert.equal(reused.headers['set-cookie'], CLEARED);
    assert.equal((await refresh(second.token)).status, 401);
    cookieOf(await refresh(other.token));
  });

  it('lets one of two uses at the same time win', async () => {
    const { token } = cookieOf(await login((await newUser()).username));
    const statuses = (await Promise.all([refresh(token), refresh(token)])).map(r => r.status);
    assert.deepEqual(statuses.sort(), [200, 401]);
  });

  it('refuses a refresh token that it never gave', async () => {
    for (const token of [undefined, '', 'not-a-token', 'A'.repeat(43)]) {
      const response = await refresh(token);
      assert.deepEqual([response.status, response.body.detail, response.headers['set-cookie']], [401, 'Your session has ended. Sign in again.', CLEARED], `${token}`);
    }
  });

  it('signs out, whatever the cookie holds', async () => {
    const { token } = cookieOf(await login((await newUser()).username));
    assert.equal((await withCookie('logout', token, {})).status, 403);
    for (const sent of [token, token, 'not-a-token', undefined]) {
      const response = await withCookie('logout', sent);
      assert.deepEqual([response.status, response.headers['set-cookie']], [204, CLEARED]);
    }
    assert.equal((await refresh(token)).status, 401);
  });

  it('ends the sessions of a user who is disabled or gets another password', async () => {
    for (const action of ['disable', 'password']) {
      const { username } = await newUser();
      const { token } = cookieOf(await login(username));
      await manage(action, username);
      assert.equal((await refresh(token)).status, 401, action);
    }
  });

  it('gives roles within a tenant to its members only', { skip: multiTenant ? false : 'the project has no tenants' }, async () => {
    const { username, subject } = await newUser(model.roles.join(','));
    const { accessToken } = (await login(username)).body;
    const account = () => api.request('GET', '/api/account', { token: accessToken });
    assert.equal((await account()).status, 403);
    await api.join(api.tenant, subject, ['ROLE_USER']);
    assert.equal((await account()).status, 200);
  });

  it('makes no user with a weak password, an odd name or an odd role, and says why', async () => {
    const name = () => `u${randomUUID().slice(0, 12)}`;
    const long = name();
    const refused = [
      [['create', name(), 'ROLE_USER'], 'short', /at least 12 characters/],
      [['create', name(), 'ROLE_USER'], 'x'.repeat(257), /at most 256 characters/],
      [['create', long, 'ROLE_USER'], `my name is ${long}`, /may not contain the username/],
      [['create', name(), 'ROLE_USER'], 'ababababababab', /at least 5 different characters/],
      [['create', name(), 'admin'], PASSWORD, /roles look like/i],
      [['create', 'a b', 'ROLE_USER'], PASSWORD, /usage/i],
      [['promote', name()], PASSWORD, /usage/i],
      [[], PASSWORD, /usage/i],
      [['password', name()], PASSWORD, /no such user/i],
      [['disable', name()], '', /no such user/i],
    ];
    for (const [args, password, why] of refused) {
      const { code, stderr } = await users(args, password);
      assert.notEqual(code, 0, args.join(' '));
      assert.match(stderr, why, args.join(' '));
      assert.doesNotMatch(stderr, /horse battery/, 'the password is never shown');
    }
    const { username } = await newUser();
    assert.notEqual((await users(['create', username, 'ROLE_USER'], PASSWORD)).code, 0, 'a name is used once');
  });
});
