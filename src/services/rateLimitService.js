import { randomUUID } from 'node:crypto';
import { redis, isRedisReady } from '../config/redis.js';
import { REDIS_CHANNELS } from '../utils/constants.js';
import { logger } from '../config/logger.js';

/**
 * Atomic distributed sliding-window counter.
 *
 * Redis ZSET members are request timestamps (ms) with a unique suffix so two
 * simultaneous requests never collapse into one member. Expired entries are
 * pruned, the limit is checked, and the request is recorded atomically inside
 * one Lua script — parallel API instances cannot race past the limit, and
 * "5 messages per 10 seconds" holds for ANY 10-second window (not just
 * epoch-aligned fixed windows). A local sliding window is used only when Redis
 * is unavailable (degraded mode, documented in README).
 */
const SLIDING_WINDOW = `
local key = KEYS[1]
local now = tonumber(ARGV[1])
local window = tonumber(ARGV[2])
local limit = tonumber(ARGV[3])
local member = ARGV[4]
redis.call('ZREMRANGEBYSCORE', key, 0, now - window)
local count = redis.call('ZCARD', key)
local allowed = count < limit and 1 or 0
local retryAfter = 0
if allowed == 1 then
  redis.call('ZADD', key, now, member)
  redis.call('PEXPIRE', key, window)
  count = count + 1
else
  local oldest = redis.call('ZRANGE', key, 0, 0, 'WITHSCORES')
  if oldest[2] then
    retryAfter = math.max(1, math.ceil((tonumber(oldest[2]) + window - now) / 1000))
  else
    retryAfter = math.ceil(window / 1000)
  end
end
return { allowed, count, retryAfter }
`;

const localWindows = new Map();

function localCheck(key, limit, windowSeconds) {
  const now = Date.now();
  const cutoff = now - windowSeconds * 1000;
  const timestamps = (localWindows.get(key) || []).filter((ts) => ts > cutoff);
  const allowed = timestamps.length < limit;
  if (allowed) timestamps.push(now);
  localWindows.set(key, timestamps);

  // Bound memory in degraded mode.
  if (localWindows.size > 10000) {
    for (const [storedKey, stored] of localWindows) {
      if (!stored.length || stored.at(-1) <= cutoff) localWindows.delete(storedKey);
    }
  }

  const retryAfter = allowed
    ? 0
    : Math.max(1, Math.ceil((timestamps[0] + windowSeconds * 1000 - now) / 1000));
  return { allowed, count: timestamps.length, retryAfter };
}

/**
 * @returns {{allowed:boolean, count:number, retryAfter:number, distributed:boolean}}
 */
export async function checkRateLimit(scope, identifier, limit, windowSeconds) {
  const now = Date.now();
  const windowMs = windowSeconds * 1000;
  const key = `${REDIS_CHANNELS.RATE_LIMIT}:${scope}:${identifier}`;
  const member = `${now}:${randomUUID()}`;

  if (!isRedisReady()) return { ...localCheck(key, limit, windowSeconds), distributed: false };

  try {
    const [allowed, count, retryAfter] = await redis.eval(SLIDING_WINDOW, {
      keys: [key],
      arguments: [String(now), String(windowMs), String(limit), member],
    });
    return { allowed: Number(allowed) === 1, count: Number(count), retryAfter: Number(retryAfter), distributed: true };
  } catch (error) {
    logger.warn('Distributed rate limit failed; using local fallback', { scope, message: error.message });
    return { ...localCheck(key, limit, windowSeconds), distributed: false };
  }
}
