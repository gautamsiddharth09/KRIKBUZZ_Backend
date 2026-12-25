import { Commentary } from '../models/Commentary.js';
import { generateText, getGeminiStats, isGeminiConfigured } from './gemini.js';
import { enqueueAI, queueStats } from './queue.js';
import { broadcastCommentary } from '../services/realtimeService.js';
import { logger } from '../config/logger.js';
import { redis, isRedisReady } from '../config/redis.js';
import { env } from '../config/env.js';

const CLAIM_PREFIX = 'krikbuzz:ai:commentary:job:';
const PROCESSED_LIMIT = 1000;
const RETRY_JITTER_RATIO = 0.2;

/**
 * Deterministic fallback line built ONLY from the delivered ball's data.
 * No match summaries, previous balls, invented names or shots.
 */
export function deterministicCommentary(ball) {
  const runs = ball.totalRuns || 0;
  const suffix = runs === 1 ? '' : 's';
  if (ball.isWicket) return `Wicket. ${runs} run${suffix} on the delivery.`;
  if (ball.extraType === 'wide') return `Wide. ${ball.extras} extra run${ball.extras === 1 ? '' : 's'}.`;
  if (ball.extraType === 'no-ball') return `No-ball. ${runs} run${suffix} added.`;
  if (runs === 0) return 'Dot ball. No runs on the delivery.';
  const grade = runs >= 6 ? 'Big hit' : runs === 4 ? 'Boundary' : 'Runs';
  return `${grade}: ${runs} run${suffix} added on the delivery.`;
}

/**
 * Build a Gemini prompt containing ONLY the current ball's fields.
 * Deliberately excludes score, wickets, overs label, milestones, previous balls
 * and match summaries so AI commentary is strictly ball-scoped.
 */
export function buildPrompt(ball) {
  const facts = [
    `over ${ball.over}, ball ${ball.ball}`,
    ball.batsman ? `batter ${ball.batsman}` : null,
    ball.bowler ? `bowler ${ball.bowler}` : null,
    `runs off the bat ${ball.runs}`,
    `extras ${ball.extras} (${ball.extraType})`,
    `total runs on the delivery ${ball.totalRuns}`,
    `wicket ${ball.isWicket}${ball.wicketType ? ` (${ball.wicketType})` : ''}`,
  ]
    .filter(Boolean)
    .join(', ');

  return [
    'You are a cricket commentator. Write exactly one short sentence (max 22 words) about this single delivery.',
    'Use ONLY the supplied delivery facts. Never invent player names, shots, fielders, scores, match summaries or previous balls.',
    `Delivery facts: ${facts}.`,
    'Return the sentence only, with no quotes or prefix.',
  ].join('\n');
}

function clean(text) {
  return String(text || '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/^["'`]|["'`]$/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 220);
}

const inFlightJobs = new Set();
const processedJobs = new Set();
const stats = { total: 0, aiGenerated: 0, fallback: 0, retries: 0, deduped: 0 };

export const getCommentaryStats = () => ({ ...stats, ...queueStats() });

function noteCommentary(source) {
  stats.total += 1;
  if (source === 'gemini') stats.aiGenerated += 1;
  else stats.fallback += 1;
  if (stats.total % 50 === 0) logger.info('Commentary source summary', getCommentaryStats());
}

function noteProcessed(key) {
  processedJobs.add(key);
  if (processedJobs.size > PROCESSED_LIMIT) {
    processedJobs.delete(processedJobs.values().next().value);
  }
}

/** Classify a null Gemini result using monotonic counters (safe with single-flight dedup). */
function classifyFailure(before, after) {
  if (after.rateLimited > before.rateLimited) return 'quota';
  if (after.circuitBlocked > before.circuitBlocked) return 'circuit-open';
  if (after.dedupHits > before.dedupHits) return 'deduplicated';
  if (after.failed > before.failed) return 'transient';
  if (after.throttled > before.throttled) return 'throttled';
  return 'unconfigured';
}

/**
 * Only transient/throttled failures are retried, with exponential backoff and
 * jitter. Quota (HTTP 429 / RPM budget), circuit-open and deduplicated outcomes
 * fall back immediately; the shared circuit breaker governs recovery.
 */
function retryDelayMs(attempt, reason, geminiStats) {
  if (!isGeminiConfigured()) return 0;
  if (attempt >= env.GEMINI_COMMENTARY_MAX_RETRIES) return 0;
  if (reason !== 'transient' && reason !== 'throttled') return 0;
  if (geminiStats.state === 'open' || geminiStats.state === 'half-open') return 0;

  const ceiling = env.GEMINI_COMMENTARY_RETRY_BASE_MS * 2 ** attempt;
  const jitter = ceiling * RETRY_JITTER_RATIO * (Math.random() * 2 - 1);
  return Math.max(100, Math.round(ceiling + jitter));
}

/**
 * Persist and broadcast exactly one commentary line per ball; safe from a worker.
 * Retries happen before publishing so clients receive a single update per seq.
 */
export async function processCommentary({ matchId, seq, ball }, io, attempt = 0) {
  const key = `${matchId}:${seq}`;
  if (inFlightJobs.has(key) || processedJobs.has(key)) {
    stats.deduped += 1;
    logger.debug('Duplicate commentary job skipped', { matchId, seq });
    return null;
  }
  inFlightJobs.add(key);
  let retryScheduled = false;

  try {
    const before = getGeminiStats();
    const text = isGeminiConfigured()
      ? clean(await generateText(buildPrompt(ball), { maxOutputTokens: 80, category: 'commentary' }))
      : null;
    const after = getGeminiStats();

    if (!text) {
      const reason = classifyFailure(before, after);
      const delayMs = retryDelayMs(attempt, reason, after);
      if (delayMs > 0) {
        retryScheduled = true;
        stats.retries += 1;
        logger.info('Scheduling Gemini commentary retry', {
          matchId,
          seq,
          attempt: attempt + 1,
          delayMs,
          reason,
        });
        enqueueAI(() => processCommentary({ matchId, seq, ball }, io, attempt + 1), {
          delayMs,
          onDrop: () => inFlightJobs.delete(key),
        });
        return null;
      }
      logger.debug('Commentary used deterministic fallback', { matchId, seq, reason, attempt });
    } else {
      logger.info('Commentary generated by Gemini', { matchId, seq, attempt });
    }

    const usedFallback = !text;
    const finalText = text || deterministicCommentary(ball);
    const source = usedFallback ? 'deterministic-fallback' : 'gemini';

    await Commentary.updateOne(
      { matchId, seq },
      {
        $set: {
          text: finalText,
          status: usedFallback ? 'failed' : 'ready',
          generatedAt: new Date(),
        },
      },
      { upsert: true },
    );

    const payload = {
      matchId,
      seq,
      text: finalText,
      source,
      generatedAt: new Date().toISOString(),
    };
    await broadcastCommentary(matchId, payload, io);
    noteProcessed(key);
    noteCommentary(source);
    return payload;
  } finally {
    if (!retryScheduled) inFlightJobs.delete(key);
  }
}

/**
 * Non-blocking entry point used by the simulator for EVERY persisted ball.
 * A Redis `SET NX PX` claim prevents duplicate jobs across backend instances.
 */
export function queueCommentary(job, io) {
  const { matchId, seq } = job;
  const key = `${matchId}:${seq}`;
  if (inFlightJobs.has(key) || processedJobs.has(key)) {
    stats.deduped += 1;
    logger.debug('Duplicate commentary job skipped at queue time', { matchId, seq });
    return;
  }

  const start = () => enqueueAI(() => processCommentary(job, io, 0));

  if (isRedisReady()) {
    redis
      .set(`${CLAIM_PREFIX}${key}`, '1', { NX: true, PX: env.GEMINI_JOB_CLAIM_TTL_MS })
      .then((result) => {
        if (result === 'OK') start();
        else {
          stats.deduped += 1;
          logger.debug('Duplicate commentary job claim rejected', { matchId, seq });
        }
      })
      .catch((error) => {
        logger.warn('Commentary job claim failed; using local dedup', {
          matchId,
          seq,
          message: error.message,
        });
        start();
      });
    return;
  }

  start();
}
