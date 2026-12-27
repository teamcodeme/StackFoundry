/** Rate limits counted once for all replicas (P5, ADR 0065), in projects that have both a cache and rate limiting. */
import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file } from '../shared/code.js';

/** Whether the generated API counts its rate limits in Redis or Valkey. */
export const sharesRateLimits = (m: ProjectModel): boolean => m.cache !== undefined && m.security.rateLimiting;

/** apps/api/src/cache/shared-rate-limit.generated.ts */
export function sharedRateLimitFile(m: ProjectModel): string {
  return file(`${GENERATED_TS}
// Rate limits shared by every replica (ADR 0065), counted in ${m.cache?.provider ?? 'redis'}. While it is unset, slow or
// unreachable each replica counts for itself, so an outage loosens the limit to one budget per replica and never lifts it.
import { Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorageService, type ThrottlerStorage } from '@nestjs/throttler';
import { CacheService } from './cache.service.generated.js';

type Counted = Awaited<ReturnType<ThrottlerStorage['increment']>>;

/** A request never waits longer than this for the shared count. */
const PATIENCE_MS = 250;

/**
 * Sliding window over two buckets, in one atomic step on the server's own clock: the previous bucket counts for the part
 * of it that still lies in the window. One small hash per client and route, gone after two windows.
 */
const COUNT = \`
local clock = redis.call('TIME')
local now = clock[1] * 1000 + math.floor(clock[2] / 1000)
local window, limit = tonumber(ARGV[1]), tonumber(ARGV[2])
local bucket, passed = math.floor(now / window), now % window
local saved = redis.call('HMGET', KEYS[1], 'bucket', 'current', 'previous')
local at, current, previous = tonumber(saved[1] or -1), tonumber(saved[2] or 0), tonumber(saved[3] or 0)
if at == bucket - 1 then previous, current = current, 0 elseif at ~= bucket then previous, current = 0, 0 end
local used = previous * (window - passed) / window + current
if used >= limit then return { math.floor(used) + 1, 1, window - passed } end
redis.call('HSET', KEYS[1], 'bucket', bucket, 'current', current + 1, 'previous', previous)
redis.call('PEXPIRE', KEYS[1], window * 2)
return { math.floor(used) + 1, 0, window - passed }
\`;

@Injectable()
export class SharedRateLimit implements ThrottlerStorage {
  private readonly own = new ThrottlerStorageService();
  private readonly logger = new Logger('RateLimit');
  private lastWarning = 0;

  constructor(private readonly cache: CacheService) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, name: string): Promise<Counted> {
    if (this.cache.enabled) {
      try {
        const [hits, blocked, resetMs] = await this.shared(\`\${name}:\${key}\`, ttl, limit);
        const seconds = Math.max(1, Math.ceil(resetMs / 1000));
        return { totalHits: hits, timeToExpire: seconds, isBlocked: blocked === 1, timeToBlockExpire: blocked === 1 ? seconds : 0 };
      } catch (err) {
        this.warn(err);
      }
    }
    return this.own.increment(key, ttl, limit, blockDuration, name);
  }

  onApplicationShutdown(): void { this.own.onApplicationShutdown(); }

  private async shared(key: string, windowMs: number, limit: number): Promise<[number, number, number]> {
    let timer: NodeJS.Timeout | undefined;
    const patience = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { reject(new Error('no answer in time')); }, PATIENCE_MS); });
    try {
      const reply = await Promise.race([this.cache.script(COUNT, \`rate:\${key}\`, [String(windowMs), String(limit)]), patience]);
      if (!Array.isArray(reply) || reply.length !== 3 || !reply.every(n => typeof n === 'number')) throw new Error('unexpected answer');
      return reply as [number, number, number];
    } finally {
      clearTimeout(timer);
    }
  }

  private warn(err: unknown): void {
    if (Date.now() - this.lastWarning < 30_000) return;
    this.lastWarning = Date.now();
    this.logger.warn({ message: 'shared rate limit unavailable; this replica counts for itself', error: err instanceof Error ? err.message : String(err) });
  }
}
`);
}

/** The part of tests/generated/security/rate-limit.test.ts for limits shared over replicas. */
export function sharedRateLimitTest(m: ProjectModel): string {
  if (!sharesRateLimits(m)) return '';
  return `
const CACHE_URL = process.env['TEST_CACHE_URL'];
// CI must run this suite: there a missing TEST_CACHE_URL fails instead of skipping.
const SKIP = CACHE_URL || process.env['CI'] === 'true' ? false : 'set TEST_CACHE_URL to a disposable Redis or Valkey server';

describe('rate limits over replicas', { skip: SKIP }, () => {
  const HOUR = 3_600_000;
  const replica = (url: string): { cache: CacheService; limit: SharedRateLimit } => {
    process.env['CACHE_URL'] = url;
    process.env['CACHE_KEY_PREFIX'] = 'sftest';
    process.env['CACHE_ENCRYPTION_KEY'] ??= randomBytes(32).toString('base64');
    const cache = new CacheService();
    return { cache, limit: new SharedRateLimit(cache) };
  };
  const ready = async (r: { limit: SharedRateLimit; cache: CacheService }) => {
    for (let i = 0; i < 100 && !r.cache.ready; i++) await new Promise(resolve => { setTimeout(resolve, 50); });
    assert.ok(r.cache.ready, 'the test cache answers');
  };
  after(() => { delete process.env['CACHE_URL']; delete process.env['CACHE_KEY_PREFIX']; delete process.env['CACHE_ENCRYPTION_KEY']; });

  it('one budget for all of them, and one for each client', async () => {
    assert.ok(CACHE_URL, 'TEST_CACHE_URL is required in CI');
    const [a, b] = [replica(CACHE_URL), replica(CACHE_URL)];
    try {
      await ready(a);
      await ready(b);
      const key = randomUUID();
      const answers = await Promise.all(Array.from({ length: 12 }, (_, i) => (i % 2 ? a : b).limit.increment(key, HOUR, 5, HOUR, 'default')));
      assert.equal(answers.filter(x => !x.isBlocked).length, 5, 'five pass, wherever they arrive');
      assert.ok(answers.filter(x => x.isBlocked).every(x => x.timeToBlockExpire > 0 && x.timeToBlockExpire <= 3600), 'the others learn when to come back');
      assert.equal((await b.limit.increment(randomUUID(), HOUR, 5, HOUR, 'default')).isBlocked, false, 'another client is not affected');
    } finally {
      for (const r of [a, b]) { r.limit.onApplicationShutdown(); await r.cache.onApplicationShutdown(); }
    }
  });

  it('each replica keeps limiting while the cache is unreachable', async () => {
    const r = replica('redis://127.0.0.1:1');
    try {
      const key = randomUUID();
      const blocked: boolean[] = [];
      for (let i = 0; i < 4; i++) blocked.push((await r.limit.increment(key, HOUR, 3, HOUR, 'default')).isBlocked);
      assert.deepEqual(blocked, [false, false, false, true]);
    } finally {
      r.limit.onApplicationShutdown();
      await r.cache.onApplicationShutdown();
    }
  });
});
`;
}
