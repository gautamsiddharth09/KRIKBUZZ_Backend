import { logger } from '../config/logger.js';
import { env } from '../config/env.js';

/**
 * Bounded in-process worker queue for AI commentary.
 *
 * Commentary is never awaited by the simulator, so a slow Gemini response can
 * never delay or block ball delivery. Delayed scheduling supports bounded
 * backoff retries without occupying a worker while waiting. Queue depth is
 * capped: when full, the oldest pending/scheduled job is dropped so stale
 * commentary cannot accumulate without limit during a provider outage.
 */
const pending = []; // { run, onDrop }
const scheduled = new Map(); // timer -> { run, onDrop }
let active = 0;
let dropped = 0;
const CONCURRENCY = env.GEMINI_QUEUE_CONCURRENCY;
const MAX_DEPTH = env.GEMINI_QUEUE_MAX_DEPTH;

function noteDrop(entry, kind) {
  dropped += 1;
  entry.onDrop?.();
  logger.warn('AI queue full; dropped oldest job', { kind, maxDepth: MAX_DEPTH, dropped });
}

function drain() {
  while (active < CONCURRENCY && pending.length) {
    const entry = pending.shift();
    active += 1;
    Promise.resolve()
      .then(entry.run)
      .catch((error) => logger.error('Background AI job failed', { message: error.message }))
      .finally(() => {
        active -= 1;
        drain();
      });
  }
}

function pushPending(entry) {
  if (pending.length >= MAX_DEPTH) noteDrop(pending.shift(), 'pending');
  pending.push(entry);
  drain();
}

function scheduleDelayed(entry, delayMs) {
  if (scheduled.size >= MAX_DEPTH) {
    const [oldestTimer] = scheduled.keys();
    const oldest = scheduled.get(oldestTimer);
    clearTimeout(oldestTimer);
    scheduled.delete(oldestTimer);
    noteDrop(oldest, 'scheduled');
  }
  const timer = setTimeout(() => {
    scheduled.delete(timer);
    pushPending(entry);
  }, delayMs);
  timer.unref?.();
  scheduled.set(timer, entry);
}

export function enqueueAI(job, { delayMs = 0, onDrop = null } = {}) {
  const entry = { run: job, onDrop };
  if (delayMs > 0) scheduleDelayed(entry, delayMs);
  else pushPending(entry);
}

export function queueDepth() {
  return pending.length + active + scheduled.size;
}

export function queueStats() {
  return {
    pending: pending.length,
    active,
    scheduled: scheduled.size,
    dropped,
    maxDepth: MAX_DEPTH,
    concurrency: CONCURRENCY,
  };
}
