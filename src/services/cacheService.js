import { redis, isRedisReady } from '../config/redis.js';
import { logger } from '../config/logger.js';

const PREFIX = 'krikbuzz:cache:';

/**
 * Short-lived Redis cache. MongoDB stays authoritative; a cache miss or Redis
 * outage simply falls through to the database.
 */
export async function getCached(key) {
  if (!isRedisReady()) return null;
  try {
    const raw = await redis.get(PREFIX + key);
    return raw ? JSON.parse(raw) : null;
  } catch (error) {
    logger.warn('Cache read failed', { key, message: error.message });
    return null;
  }
}

export async function setCached(key, value, ttlSeconds = 15) {
  if (!isRedisReady()) return false;
  try {
    await redis.set(PREFIX + key, JSON.stringify(value), { EX: ttlSeconds });
    return true;
  } catch (error) {
    logger.warn('Cache write failed', { key, message: error.message });
    return false;
  }
}

/** Invalidate by exact key or by prefix using SCAN (never KEYS in production). */
export async function invalidate(keyOrPrefix) {
  if (!isRedisReady()) return 0;
  let removed = 0;
  try {
    let cursor = 0;
    do {
      const { cursor: next, keys } = await redis.scan(cursor, {
        MATCH: `${PREFIX}${keyOrPrefix}*`,
        COUNT: 100,
      });
      cursor = Number(next);
      if (keys.length) {
        await redis.del(keys);
        removed += keys.length;
      }
    } while (cursor !== 0);
  } catch (error) {
    logger.warn('Cache invalidation failed', { keyOrPrefix, message: error.message });
  }
  return removed;
}
