import { randomUUID } from 'node:crypto';
import { redis, isRedisReady } from '../config/redis.js';
import { REDIS_CHANNELS } from '../utils/constants.js';

const ACQUIRE = `
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 else return 0 end
`;
const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end
`;
const EXTEND = `
if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('PEXPIRE', KEYS[1], ARGV[2]) else return 0 end
`;

const localLocks = new Map();
const keyFor = (name) => `${REDIS_CHANNELS.LOCK}:${name}`;

/** Returns a unique token when the lock was acquired, otherwise null. */
export async function acquireLock(name, ttlMs = 10000) {
  const key = keyFor(name);
  if (!isRedisReady()) {
    const existing = localLocks.get(key);
    if (existing && existing.expires > Date.now()) return null;
    const token = randomUUID();
    localLocks.set(key, { token, expires: Date.now() + ttlMs });
    return token;
  }

  const token = randomUUID();
  // node-redis RESP encoding requires every Lua argument to be a string.
  const acquired = Number(await redis.eval(ACQUIRE, { keys: [key], arguments: [token, String(ttlMs)] }));
  return acquired === 1 ? token : null;
}

export async function releaseLock(name, token) {
  const key = keyFor(name);
  if (!isRedisReady()) {
    const held = localLocks.get(key);
    if (held?.token === token) localLocks.delete(key);
    return true;
  }
  return Number(await redis.eval(RELEASE, { keys: [key], arguments: [token] })) === 1;
}

export async function extendLock(name, token, ttlMs = 10000) {
  const key = keyFor(name);
  if (!isRedisReady()) {
    const held = localLocks.get(key);
    if (held?.token === token) {
      held.expires = Date.now() + ttlMs;
      return true;
    }
    return false;
  }
  return Number(await redis.eval(EXTEND, { keys: [key], arguments: [token, String(ttlMs)] })) === 1;
}
