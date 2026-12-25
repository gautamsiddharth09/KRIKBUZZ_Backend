import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/env.js', () => ({
  env: {
    GEMINI_API_KEY: 'test-api-key',
    GEMINI_MODEL: 'gemini-test',
    GEMINI_MAX_RPM: 12,
    GEMINI_COMMENTARY_MAX_RPM: 6,
    GEMINI_MIN_INTERVAL_MS: 1000,
    GEMINI_MAX_CONCURRENCY: 2,
    GEMINI_FAILURE_THRESHOLD: 2,
    GEMINI_COOLDOWN_MS: 20000,
    GEMINI_MAX_COOLDOWN_MS: 300000,
    GEMINI_HALF_OPEN_PROBES: 1,
    GEMINI_REQUEST_TIMEOUT_MS: 3000,
    GEMINI_CACHE_TTL_MS: 600000,
  },
}));
vi.mock('../../src/config/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../../src/config/redis.js', () => ({
  redis: { get: vi.fn(), eval: vi.fn() },
  isRedisReady: vi.fn(() => false),
}));
vi.mock('../../src/services/rateLimitService.js', () => ({
  checkRateLimit: vi.fn(),
}));
vi.mock('../../src/services/cacheService.js', () => ({
  getCached: vi.fn(),
  setCached: vi.fn(),
}));

import { generateText, getGeminiStats, parseRetryAfterMs } from '../../src/ai/gemini.js';
import { redis, isRedisReady } from '../../src/config/redis.js';
import { checkRateLimit } from '../../src/services/rateLimitService.js';
import { getCached, setCached } from '../../src/services/cacheService.js';

function okResponse(text) {
  return {
    ok: true,
    status: 200,
    headers: { get: () => null },
    json: async () => ({ candidates: [{ content: { parts: [{ text }] } }] }),
  };
}

function quotaResponse(retryAfter = null) {
  return {
    ok: false,
    status: 429,
    headers: { get: (name) => (name.toLowerCase() === 'retry-after' ? retryAfter : null) },
    text: async () => '{"error":{"status":"RESOURCE_EXHAUSTED"}}',
  };
}

let clock = 1700000000000;

describe('generateText', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clock += 10000;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    isRedisReady.mockReturnValue(false);
    checkRateLimit.mockResolvedValue({ allowed: true, count: 1, retryAfter: 0, distributed: false });
    getCached.mockResolvedValue(null);
    setCached.mockResolvedValue(true);
    redis.get.mockResolvedValue(null);
    redis.eval.mockResolvedValue(1);
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('deduplicates identical concurrent requests into one API call', async () => {
    let release;
    fetch.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(okResponse('One short sentence.'));
        }),
    );

    const first = generateText('Same prompt', { category: 'commentary' });
    const second = generateText('Same prompt', { category: 'commentary' });

    await vi.waitFor(() => expect(release).toBeDefined());
    release();
    expect(await Promise.all([first, second])).toEqual(['One short sentence.', 'One short sentence.']);
    expect(fetch).toHaveBeenCalledOnce();
    expect(getGeminiStats().dedupHits).toBe(1);
  });

  it('serves repeated prompts from cache without calling the API', async () => {
    fetch.mockResolvedValue(okResponse('Cached line.'));

    expect(await generateText('Repeatable prompt', { category: 'commentary' })).toBe('Cached line.');
    expect(await generateText('Repeatable prompt', { category: 'commentary' })).toBe('Cached line.');
    expect(fetch).toHaveBeenCalledOnce();
    expect(getGeminiStats().cacheHits).toBe(1);
  });

  it('uses a shared cache when Redis is available', async () => {
    isRedisReady.mockReturnValue(true);
    getCached.mockResolvedValue('Shared cached line.');

    expect(await generateText('Shared prompt', { category: 'commentary' })).toBe('Shared cached line.');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects requests when the distributed request budget is exhausted', async () => {
    checkRateLimit.mockResolvedValue({ allowed: false, count: 6, retryAfter: 24, distributed: true });

    expect(await generateText('Over budget', { category: 'commentary' })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(getGeminiStats().rateLimited).toBeGreaterThan(0);
  });

  it('throttles requests that violate the global minimum interval', async () => {
    isRedisReady.mockReturnValue(true);
    redis.eval.mockImplementation((_script, { keys }) => (keys[0].includes('last_request_at') ? 0 : 1));

    expect(await generateText('Too soon', { category: 'commentary' })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
    expect(getGeminiStats().throttled).toBe(1);
  });

  it('opens the circuit on HTTP 429, respects Retry-After and recovers through half-open', async () => {
    isRedisReady.mockReturnValue(true);
    fetch.mockResolvedValueOnce(quotaResponse('5'));

    expect(await generateText('Quota hit', { category: 'commentary' })).toBeNull();
    expect(getGeminiStats().state).toBe('open');
    expect(getGeminiStats().retryAfterMs).toBeGreaterThanOrEqual(20000); // at least base cooldown
    expect(redis.eval.mock.calls.some(([, options]) => options.keys[0].includes('cooldown_until'))).toBe(true);

    // No network call while the circuit is open.
    clock += 10000;
    expect(await generateText('While open', { category: 'commentary' })).toBeNull();
    expect(fetch).toHaveBeenCalledOnce();

    clock += 25000;
    fetch.mockResolvedValueOnce(okResponse('Recovered line.'));
    expect(await generateText('Probe', { category: 'commentary' })).toBe('Recovered line.');
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(getGeminiStats().state).toBe('closed');
  });

  it('honours a longer Retry-After published by another instance', async () => {
    isRedisReady.mockReturnValue(true);
    redis.get.mockResolvedValue(String(clock + 45000));

    expect(await generateText('Shared cooldown', { category: 'ask' })).toBeNull();
    expect(getGeminiStats().state).toBe('open');
    expect(getGeminiStats().retryAfterMs).toBe(45000);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('parses numeric and HTTP-date Retry-After headers', () => {
    expect(parseRetryAfterMs('12')).toBe(12000);
    expect(parseRetryAfterMs(undefined)).toBe(0);
    expect(parseRetryAfterMs('Wed, 21 Oct 2015 07:28:00 GMT')).toBe(0);
    const future = new Date(Date.now() + 8000).toUTCString();
    expect(parseRetryAfterMs(future)).toBeGreaterThan(7000);
  });
});
