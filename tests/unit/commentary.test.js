import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/env.js', () => ({
  env: {
    GEMINI_QUEUE_CONCURRENCY: 2,
    GEMINI_QUEUE_MAX_DEPTH: 120,
    GEMINI_COMMENTARY_MAX_RETRIES: 2,
    GEMINI_COMMENTARY_RETRY_BASE_MS: 600,
    GEMINI_JOB_CLAIM_TTL_MS: 600000,
  },
}));
vi.mock('../../src/models/Commentary.js', () => ({
  Commentary: { updateOne: vi.fn() },
}));
vi.mock('../../src/ai/gemini.js', () => ({
  generateText: vi.fn(),
  isGeminiConfigured: vi.fn(),
  getGeminiStats: vi.fn(),
}));
vi.mock('../../src/ai/queue.js', () => ({
  enqueueAI: vi.fn(),
  queueStats: vi.fn(() => ({ pending: 0, active: 0, scheduled: 0, dropped: 0 })),
}));
vi.mock('../../src/services/realtimeService.js', () => ({
  broadcastCommentary: vi.fn(),
}));
vi.mock('../../src/config/redis.js', () => ({
  redis: { set: vi.fn() },
  isRedisReady: vi.fn(() => false),
}));

import { buildPrompt, deterministicCommentary, processCommentary, queueCommentary } from '../../src/ai/commentary.js';
import { Commentary } from '../../src/models/Commentary.js';
import { generateText, getGeminiStats, isGeminiConfigured } from '../../src/ai/gemini.js';
import { enqueueAI } from '../../src/ai/queue.js';
import { broadcastCommentary } from '../../src/services/realtimeService.js';
import { redis, isRedisReady } from '../../src/config/redis.js';

const CLEAN_STATS = {
  total: 0, sent: 0, succeeded: 0, failed: 0, rateLimited: 0, throttled: 0,
  circuitBlocked: 0, cacheHits: 0, dedupHits: 0, state: 'closed', retryAfterMs: 0,
};

function ball(patch = {}) {
  return {
    over: 3,
    ball: 1,
    batsman: 'A. Sharma',
    bowler: 'K. Yadav',
    runs: 1,
    extras: 0,
    extraType: 'none',
    totalRuns: 1,
    isWicket: false,
    wicketType: null,
    ...patch,
  };
}

let seq = 1000;
const nextSeq = () => (seq += 1);

describe('ball-only commentary prompt and fallback', () => {
  it('sends only current ball data to Gemini, never match summaries or previous balls', () => {
    const prompt = buildPrompt(ball({ runs: 4, totalRuns: 4 }));
    const facts = prompt.split('\n').find((line) => line.startsWith('Delivery facts:'));
    expect(facts).toContain('runs off the bat 4');
    expect(facts).toContain('batter A. Sharma');
    expect(facts).toContain('bowler K. Yadav');
    expect(facts).not.toMatch(/score|wickets \/|overs|milestone|previous|innings|target/i);
  });

  it('writes deterministic fallback without inventing names or shots', () => {
    expect(deterministicCommentary(ball({ runs: 0, totalRuns: 0 }))).toContain('Dot ball');
    expect(deterministicCommentary(ball({ runs: 4, totalRuns: 4 }))).toContain('4 runs');
    expect(deterministicCommentary(ball({ isWicket: true, runs: 0, totalRuns: 0, wicketType: 'bowled' }))).toContain('Wicket');
    expect(deterministicCommentary(ball({ runs: 4, totalRuns: 4 }))).not.toMatch(/A\. Sharma|cover drive|straight drive/);
  });
});

describe('commentary processing', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isGeminiConfigured.mockReturnValue(true);
    getGeminiStats.mockReturnValue({ ...CLEAN_STATS });
    generateText.mockResolvedValue('A crisp single to mid-wicket.');
    Commentary.updateOne.mockResolvedValue({});
    broadcastCommentary.mockResolvedValue(true);
    isRedisReady.mockReturnValue(false);
    redis.set.mockResolvedValue('OK');
  });

  it.each([
    ['dot ball', { runs: 0, totalRuns: 0 }],
    ['single', { runs: 1, totalRuns: 1 }],
    ['four', { runs: 4, totalRuns: 4 }],
    ['six', { runs: 6, totalRuns: 6 }],
    ['wicket', { isWicket: true, runs: 0, totalRuns: 0, wicketType: 'caught' }],
  ])('attempts Gemini for every ball type: %s', async (_name, patch) => {
    const currentSeq = nextSeq();
    const payload = await processCommentary({ matchId: 'demo', seq: currentSeq, ball: ball(patch) }, null);

    expect(generateText).toHaveBeenCalledWith(expect.stringContaining('Delivery facts:'), {
      maxOutputTokens: 80,
      category: 'commentary',
    });
    expect(payload).toEqual(expect.objectContaining({ matchId: 'demo', seq: currentSeq, source: 'gemini' }));
    expect(Commentary.updateOne).toHaveBeenCalledWith(
      { matchId: 'demo', seq: currentSeq },
      expect.objectContaining({ $set: expect.objectContaining({ status: 'ready' }) }),
      { upsert: true },
    );
    expect(broadcastCommentary).toHaveBeenCalledWith('demo', payload, null);
  });

  it('uses deterministic fallback and tracks source when Gemini is unconfigured', async () => {
    isGeminiConfigured.mockReturnValue(false);
    const currentSeq = nextSeq();
    const payload = await processCommentary({ matchId: 'demo', seq: currentSeq, ball: ball() }, null);

    expect(generateText).not.toHaveBeenCalled();
    expect(payload.source).toBe('deterministic-fallback');
    expect(Commentary.updateOne).toHaveBeenCalledWith(
      { matchId: 'demo', seq: currentSeq },
      expect.objectContaining({ $set: expect.objectContaining({ status: 'failed' }) }),
      { upsert: true },
    );
  });

  it('falls back immediately on HTTP 429 / quota without scheduling a retry', async () => {
    getGeminiStats
      .mockReturnValueOnce({ ...CLEAN_STATS })
      .mockReturnValueOnce({ ...CLEAN_STATS, failed: 1, rateLimited: 1, state: 'open', retryAfterMs: 20000 });
    generateText.mockResolvedValue(null);

    const payload = await processCommentary({ matchId: 'demo', seq: nextSeq(), ball: ball() }, null);
    expect(payload.source).toBe('deterministic-fallback');
    expect(enqueueAI).not.toHaveBeenCalled();
  });

  it('schedules a bounded backoff retry on transient failure before publishing', async () => {
    getGeminiStats
      .mockReturnValueOnce({ ...CLEAN_STATS })
      .mockReturnValueOnce({ ...CLEAN_STATS, failed: 1 });
    generateText.mockResolvedValue(null);

    const result = await processCommentary({ matchId: 'demo', seq: nextSeq(), ball: ball() }, null);
    expect(result).toBeNull();
    expect(broadcastCommentary).not.toHaveBeenCalled();
    expect(enqueueAI).toHaveBeenCalledWith(expect.any(Function), expect.objectContaining({ delayMs: expect.any(Number) }));
    const [, options] = enqueueAI.mock.calls[0];
    expect(options.delayMs).toBeGreaterThanOrEqual(480);
    expect(options.delayMs).toBeLessThanOrEqual(720);
    expect(options.onDrop).toEqual(expect.any(Function));
  });

  it('does not retry when the circuit is open', async () => {
    getGeminiStats
      .mockReturnValueOnce({ ...CLEAN_STATS })
      .mockReturnValueOnce({ ...CLEAN_STATS, failed: 1, state: 'open', retryAfterMs: 20000 });
    generateText.mockResolvedValue(null);

    const payload = await processCommentary({ matchId: 'demo', seq: nextSeq(), ball: ball() }, null);
    expect(payload.source).toBe('deterministic-fallback');
    expect(enqueueAI).not.toHaveBeenCalled();
  });

  it('deduplicates repeated jobs for the same match and seq', async () => {
    const job = { matchId: 'demo', seq: nextSeq(), ball: ball({ runs: 6, totalRuns: 6 }) };
    const first = await processCommentary(job, null);
    const second = await processCommentary(job, null);

    expect(first).not.toBeNull();
    expect(second).toBeNull();
    expect(generateText).toHaveBeenCalledOnce();
    expect(broadcastCommentary).toHaveBeenCalledOnce();
  });
});

describe('queueCommentary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    isGeminiConfigured.mockReturnValue(true);
    isRedisReady.mockReturnValue(false);
  });

  it('enqueues a job for every ball without awaiting Gemini', () => {
    queueCommentary({ matchId: 'demo', seq: 5001, ball: ball({ runs: 0, totalRuns: 0 }) }, null);
    queueCommentary({ matchId: 'demo', seq: 5002, ball: ball({ runs: 1, totalRuns: 1 }) }, null);
    expect(enqueueAI).toHaveBeenCalledTimes(2);
  });

  it('prevents duplicate jobs across instances using a Redis claim', async () => {
    isRedisReady.mockReturnValue(true);
    redis.set.mockResolvedValueOnce('OK').mockResolvedValueOnce(null);

    queueCommentary({ matchId: 'demo', seq: 6001, ball: ball() }, null);
    queueCommentary({ matchId: 'demo', seq: 6001, ball: ball() }, null);
    await vi.waitFor(() => expect(enqueueAI).toHaveBeenCalledTimes(1));

    expect(redis.set).toHaveBeenCalledWith(
      'krikbuzz:ai:commentary:job:demo:6001',
      '1',
      { NX: true, PX: 600000 },
    );
  });
});
