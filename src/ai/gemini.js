import { createHash } from 'node:crypto';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { redis, isRedisReady } from '../config/redis.js';
import { checkRateLimit } from '../services/rateLimitService.js';
import { getCached, setCached } from '../services/cacheService.js';
import { GeminiCircuit } from './geminiCircuit.js';

export const isGeminiConfigured = () => Boolean(env.GEMINI_API_KEY);

const CIRCUIT = new GeminiCircuit({
  failureThreshold: env.GEMINI_FAILURE_THRESHOLD,
  cooldownMs: env.GEMINI_COOLDOWN_MS,
  maxCooldownMs: env.GEMINI_MAX_COOLDOWN_MS,
  halfOpenProbes: env.GEMINI_HALF_OPEN_PROBES,
});

const COOLDOWN_KEY = 'krikbuzz:ai:gemini:cooldown_until';
const SLOT_KEY = 'krikbuzz:ai:gemini:last_request_at';
const LOCAL_CACHE_LIMIT = 200;

// Atomically enforce a minimum gap between requests across all instances.
const RESERVE_SLOT = `
local last = tonumber(redis.call('GET', KEYS[1]) or '0')
local now = tonumber(ARGV[1])
local spacing = tonumber(ARGV[2])
if now - last < spacing then return 0 end
redis.call('SET', KEYS[1], tostring(now), 'PX', tonumber(ARGV[3]))
return 1
`;

// Propagate the longest cooldown deadline across instances (never shorten it).
const PUBLISH_COOLDOWN = `
local existing = tonumber(redis.call('GET', KEYS[1]) or '0')
local deadline = tonumber(ARGV[1])
if deadline > existing then
  redis.call('SET', KEYS[1], ARGV[1], 'PX', tonumber(ARGV[2]))
  return 1
end
return 0
`;

const localCache = new Map();
const inFlight = new Map();
const stats = {
  total: 0,
  sent: 0,
  succeeded: 0,
  failed: 0,
  rateLimited: 0,
  throttled: 0,
  circuitBlocked: 0,
  cacheHits: 0,
  dedupHits: 0,
};
let activeRequests = 0;
let localLastSlotAt = 0;

export const getGeminiStats = () => ({
  ...stats,
  ...CIRCUIT.getState(),
  activeRequests,
  inFlight: inFlight.size,
  cacheSize: localCache.size,
});

/** Parse both numeric seconds and HTTP-date Retry-After headers. */
export function parseRetryAfterMs(value) {
  if (!value) return 0;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const date = Date.parse(String(value));
  if (!Number.isNaN(date)) return Math.max(0, date - Date.now());
  return 0;
}

function requestKey(prompt, { maxOutputTokens, temperature, category }) {
  return createHash('sha256')
    .update(JSON.stringify([prompt, maxOutputTokens, temperature, category]))
    .digest('hex')
    .slice(0, 32);
}

function readLocalCache(key) {
  const entry = localCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    localCache.delete(key);
    return null;
  }
  // Refresh LRU order.
  localCache.delete(key);
  localCache.set(key, entry);
  return entry.text;
}

function writeLocalCache(key, text) {
  if (env.GEMINI_CACHE_TTL_MS <= 0) return;
  localCache.delete(key);
  localCache.set(key, { text, expiresAt: Date.now() + env.GEMINI_CACHE_TTL_MS });
  while (localCache.size > LOCAL_CACHE_LIMIT) {
    localCache.delete(localCache.keys().next().value);
  }
}

async function readCache(key) {
  const local = readLocalCache(key);
  if (local) return local;
  if (env.GEMINI_CACHE_TTL_MS <= 0) return null;
  const shared = await getCached(`gemini:${key}`);
  if (typeof shared === 'string') {
    writeLocalCache(key, shared);
    return shared;
  }
  return null;
}

async function writeCache(key, text) {
  writeLocalCache(key, text);
  if (env.GEMINI_CACHE_TTL_MS > 0) {
    await setCached(`gemini:${key}`, text, Math.ceil(env.GEMINI_CACHE_TTL_MS / 1000));
  }
}

async function readSharedCooldown() {
  if (!isRedisReady()) return 0;
  try {
    return Number(await redis.get(COOLDOWN_KEY)) || 0;
  } catch (error) {
    logger.warn('Gemini shared cooldown read failed', { message: error.message });
    return 0;
  }
}

async function publishSharedCooldown(untilMs) {
  if (!isRedisReady()) return;
  const ttlMs = Math.max(1000, untilMs - Date.now());
  try {
    await redis.eval(PUBLISH_COOLDOWN, { keys: [COOLDOWN_KEY], arguments: [String(untilMs), String(ttlMs)] });
  } catch (error) {
    logger.warn('Gemini shared cooldown write failed', { message: error.message });
  }
}

async function reserveSlot() {
  const spacing = env.GEMINI_MIN_INTERVAL_MS;
  if (!spacing) return true;
  const now = Date.now();

  if (isRedisReady()) {
    try {
      return (
        Number(
          await redis.eval(RESERVE_SLOT, {
            keys: [SLOT_KEY],
            arguments: [String(now), String(spacing), String(Math.max(2000, spacing * 2))],
          }),
        ) === 1
      );
    } catch (error) {
      logger.warn('Gemini slot coordination failed; using local fallback', { message: error.message });
    }
  }

  if (now - localLastSlotAt < spacing) return false;
  localLastSlotAt = now;
  return true;
}

/** Global ceiling plus a category budget that reserves capacity for commentary. */
async function acquireQuota(category) {
  const checks = category === 'commentary'
    ? [
        { scope: 'commentary', limit: env.GEMINI_COMMENTARY_MAX_RPM },
        { scope: 'global', limit: env.GEMINI_MAX_RPM },
      ]
    : [
        { scope: 'interactive', limit: Math.max(1, env.GEMINI_MAX_RPM - env.GEMINI_COMMENTARY_MAX_RPM) },
        { scope: 'global', limit: env.GEMINI_MAX_RPM },
      ];

  for (const check of checks) {
    const result = await checkRateLimit('gemini', check.scope, check.limit, 60);
    if (!result.allowed) return { ...result, scope: check.scope };
  }
  return { allowed: true, scope: 'ok', count: 0, retryAfter: 0, distributed: true };
}

async function isQuotaError(response) {
  if (response.status === 429) return true;
  if (response.status !== 403) return false;
  if (response.headers.get('retry-after')) return true;
  try {
    return /RESOURCE_EXHAUSTED|quota|rate limit/i.test(await response.text());
  } catch {
    return false;
  }
}

async function executeRequest(prompt, { maxOutputTokens, temperature, category, key }) {
  activeRequests += 1;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), env.GEMINI_REQUEST_TIMEOUT_MS);

  try {
    stats.sent += 1;
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.GEMINI_MODEL)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': env.GEMINI_API_KEY,
        },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { maxOutputTokens, temperature, topP: 0.8 },
          safetySettings: [
            { category: 'HARM_CATEGORY_HARASSMENT', threshold: 'BLOCK_ONLY_HIGH' },
            { category: 'HARM_CATEGORY_HATE_SPEECH', threshold: 'BLOCK_ONLY_HIGH' },
          ],
        }),
        signal: controller.signal,
      },
    );

    const durationMs = Date.now() - startedAt;
    if (!response.ok) {
      const quota = await isQuotaError(response);
      const retryAfterMs = parseRetryAfterMs(response.headers?.get('retry-after'));
      stats.failed += 1;
      if (quota) {
        stats.rateLimited += 1;
        const until = CIRCUIT.openFor(
          Math.max(retryAfterMs, env.GEMINI_COOLDOWN_MS),
          'upstream-quota-exhausted',
        );
        await publishSharedCooldown(until);
      } else {
        CIRCUIT.recordFailure({ retryAfterMs });
      }
      logger.warn('Gemini request failed', {
        status: response.status,
        category,
        durationMs,
        quota,
        retryAfterMs,
        state: CIRCUIT.getState().state,
      });
      return null;
    }

    const data = await response.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('').trim();
    if (!text) {
      stats.failed += 1;
      CIRCUIT.recordFailure({ reason: 'empty-response' });
      logger.warn('Gemini returned empty response', {
        category,
        durationMs,
        state: CIRCUIT.getState().state,
      });
      return null;
    }

    circuitSuccess(key, text);
    logger.info('Gemini request succeeded', { category, durationMs, state: CIRCUIT.getState().state });
    return text;
  } catch (error) {
    stats.failed += 1;
    CIRCUIT.recordFailure({ reason: error.name === 'AbortError' ? 'timeout' : 'network-error' });
    logger.warn('Gemini unavailable', {
      category,
      durationMs: Date.now() - startedAt,
      message: error.message,
      state: CIRCUIT.getState().state,
    });
    return null;
  } finally {
    clearTimeout(timeout);
    activeRequests -= 1;
  }
}

function circuitSuccess(key, text) {
  CIRCUIT.recordSuccess();
  stats.succeeded += 1;
  // Caching is best-effort: a Redis outage must never affect the response.
  writeCache(key, text).catch(() => {});
}

async function coordinateRequest(prompt, options, key) {
  const { maxOutputTokens, temperature, category } = options;

  // Cached answers stay available even while the upstream circuit is open.
  const cached = await readCache(key);
  if (cached) {
    stats.cacheHits += 1;
    logger.debug('Gemini cache hit', { category });
    return cached;
  }

  const sharedUntil = await readSharedCooldown();
  if (sharedUntil) CIRCUIT.syncOpenUntil(sharedUntil);
  if (!CIRCUIT.canProceed()) {
    stats.circuitBlocked += 1;
    logger.debug('Gemini request skipped; circuit open', { category, ...CIRCUIT.getState() });
    return null;
  }

  if (activeRequests >= env.GEMINI_MAX_CONCURRENCY) {
    stats.throttled += 1;
    logger.debug('Gemini request throttled; concurrency limit', { category, active: activeRequests });
    return null;
  }

  const quota = await acquireQuota(category);
  if (!quota.allowed) {
    stats.rateLimited += 1;
    logger.warn('Gemini request budget reached; using fallback', {
      category,
      scope: quota.scope,
      count: quota.count,
      retryAfterSec: quota.retryAfter,
      distributed: quota.distributed,
    });
    return null;
  }

  if (!(await reserveSlot())) {
    stats.throttled += 1;
    logger.debug('Gemini request throttled; minimum interval', { category });
    return null;
  }

  if (!CIRCUIT.beginRequest()) {
    stats.circuitBlocked += 1;
    logger.debug('Gemini half-open probe already in flight', { category });
    return null;
  }

  return executeRequest(prompt, { maxOutputTokens, temperature, category, key });
}

/**
 * Thin, rate-limited wrapper over the Gemini generateContent REST endpoint.
 * The key is sent as a header (never in the URL, where proxies could log it)
 * and stays on the server. All AI failures are non-fatal for the caller.
 */
export function generateText(prompt, { maxOutputTokens = 180, temperature = 0.2, category = 'other' } = {}) {
  stats.total += 1;
  if (!isGeminiConfigured()) return Promise.resolve(null);

  const key = requestKey(prompt, { maxOutputTokens, temperature, category });

  // Register synchronously so concurrent identical prompts single-flight.
  const existing = inFlight.get(key);
  if (existing) {
    stats.dedupHits += 1;
    logger.debug('Gemini request deduplicated', { category });
    return existing;
  }

  const promise = coordinateRequest(
    prompt,
    { maxOutputTokens, temperature, category },
    key,
  ).finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

// Periodic operational counter log; unref keeps shutdown immediate.
const summaryTimer = setInterval(() => {
  if (stats.sent > 0) logger.info('Gemini usage summary', getGeminiStats());
}, 60000);
summaryTimer.unref?.();
