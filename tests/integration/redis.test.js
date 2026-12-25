import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { initRedis, closeRedis, isRedisReady } from '../../src/config/redis.js';
import { checkRateLimit } from '../../src/services/rateLimitService.js';
import { getCached, setCached, invalidate } from '../../src/services/cacheService.js';
import { acquireLock, releaseLock, extendLock } from '../../src/simulator/distributedLock.js';

const describeIntegration = process.env.RUN_INTEGRATION === 'true' ? describe : describe.skip;

describeIntegration('Redis infrastructure', () => {
  beforeAll(async () => {
    await initRedis();
    expect(isRedisReady()).toBe(true);
  });

  afterAll(async () => {
    await closeRedis();
  });

  it('enforces the distributed 5-per-10-second chat limit atomically', async () => {
    const id = `test-chat-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const results = [];
    for (let i = 0; i < 6; i += 1) {
      results.push(await checkRateLimit('chat', id, 5, 10));
    }
    expect(results.every((result) => result.distributed)).toBe(true);
    expect(results.slice(0, 5).every((result) => result.allowed)).toBe(true);
    expect(results[5].allowed).toBe(false);
    expect(results[5].retryAfter).toBeGreaterThan(0);
  });

  it('caches values with a TTL and invalidates by prefix', async () => {
    const key = `test:cache:${Date.now()}`;
    expect(await setCached(key, { runs: 42 }, 30)).toBe(true);
    expect(await getCached(key)).toEqual({ runs: 42 });
    expect(await invalidate('test:cache:')).toBeGreaterThan(0);
    expect(await getCached(key)).toBeNull();
  });

  it('grants the simulator lock to only one instance and releases by token', async () => {
    const name = `test-simulator-${Date.now()}`;
    const first = await acquireLock(name, 5000);
    const second = await acquireLock(name, 5000);
    expect(first).toBeTruthy();
    expect(second).toBeNull();
    expect(await extendLock(name, first, 5000)).toBe(true);
    expect(await extendLock(name, 'wrong-token', 5000)).toBe(false);
    expect(await releaseLock(name, first)).toBe(true);
    const third = await acquireLock(name, 5000);
    expect(third).toBeTruthy();
    expect(await releaseLock(name, third)).toBe(true);
  });
});
