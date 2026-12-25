import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/config/env.js', () => ({
  env: {
    GEMINI_QUEUE_CONCURRENCY: 2,
    GEMINI_QUEUE_MAX_DEPTH: 3,
  },
}));
vi.mock('../../src/config/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { enqueueAI, queueDepth, queueStats } from '../../src/ai/queue.js';

const flush = async () => {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
};

describe('bounded AI queue', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('enforces controlled concurrency', async () => {
    let active = 0;
    let peak = 0;
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const job = vi.fn(async () => {
      active += 1;
      peak = Math.max(peak, active);
      await gate;
      active -= 1;
    });

    for (let i = 0; i < 2; i += 1) enqueueAI(job);
    await flush();
    expect(job).toHaveBeenCalledTimes(2);
    expect(peak).toBe(2);

    release();
    await flush();
    expect(active).toBe(0);
    expect(queueDepth()).toBe(0);
  });

  it('caps pending depth and drops the oldest job with its onDrop callback', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const blocking = vi.fn(async () => gate);
    const onDrop = vi.fn();

    enqueueAI(blocking);
    enqueueAI(blocking);
    await flush();

    enqueueAI(vi.fn(), { onDrop });
    enqueueAI(vi.fn());
    enqueueAI(vi.fn());
    enqueueAI(vi.fn());

    expect(queueStats().pending).toBeLessThanOrEqual(3);
    expect(queueStats().dropped).toBeGreaterThanOrEqual(1);
    expect(onDrop).toHaveBeenCalledOnce();

    release();
    await flush();
  });

  it('schedules delayed retry jobs without blocking a worker while waiting', async () => {
    const job = vi.fn();
    enqueueAI(job, { delayMs: 500 });
    await flush();
    expect(job).not.toHaveBeenCalled();
    expect(queueDepth()).toBe(1);

    vi.advanceTimersByTime(499);
    await flush();
    expect(job).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    await flush();
    expect(job).toHaveBeenCalledOnce();
    expect(queueDepth()).toBe(0);
  });
});
