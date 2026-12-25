import { createClient } from 'redis';
import { createAdapter } from '@socket.io/redis-adapter';
import { env } from './env.js';
import { logger } from './logger.js';

/**
 * Redis infrastructure.
 *
 * Four logical connections are kept:
 *  - `main`      : cache, rate-limit and lock commands (read/write)
 *  - `publisher` : dedicated PUBLISH connection (Redis pub/sub clients cannot issue normal commands while subscribed)
 *  - `subscriber`: dedicated SUBSCRIBE connection for domain events
 *  - adapter pub/sub clients are created here too and handed to the Socket.IO Redis adapter
 *
 * The app degrades explicitly if Redis is unreachable: pub/sub fan-out and the
 * distributed lock are skipped, rate limits fall back to a local limiter, and
 * caching is bypassed. MongoDB remains the permanent source of truth.
 */
const clients = [];
const state = { ready: false, adapterFactory: null };
const CONNECT_TIMEOUT_MS = 2500;

function makeClient(name) {
  const client = createClient({
    url: env.REDIS_URL,
    name,
    socket: {
      reconnectStrategy: (retries) => {
        const delay = Math.min(retries * 250, 3000);
        if (retries > 0) logger.warn('Redis reconnecting', { client: name, retries, delay });
        return delay;
      },
    },
  });

  client.on('error', (error) => logger.error('Redis client error', { client: name, message: error.message }));
  client.on('connect', () => logger.info('Redis connected', { client: name }));
  client.on('reconnecting', () => logger.warn('Redis reconnecting', { client: name }));
  clients.push({ name, client });
  return client;
}

export const redis = makeClient('main');
export const publisher = makeClient('publisher');
export const subscriber = makeClient('subscriber');
const adapterPub = makeClient('adapter-pub');
const adapterSub = makeClient('adapter-sub');

/**
 * Bound the initial connection attempt. node-redis retries forever by design,
 * which would otherwise prevent the HTTP server from ever listening when Redis
 * is absent. A timed-out client is disconnected so no retry timer is leaked.
 */
async function connectWithTimeout(client, name) {
  let timer;
  const timeout = new Promise((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error('Redis connect timeout')), CONNECT_TIMEOUT_MS);
  });

  try {
    await Promise.race([client.connect(), timeout]);
    return true;
  } catch (error) {
    logger.warn('Redis connection failed during boot', { client: name, message: error.message });
    if (client.isOpen) {
      try {
        await client.disconnect();
      } catch (disconnectError) {
        logger.warn('Redis disconnect failed', { client: name, message: disconnectError.message });
      }
    }
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** Initialise every Redis connection. Returns true only when all are usable. */
export async function initRedis() {
  const results = await Promise.all(clients.map(({ client, name }) => connectWithTimeout(client, name)));
  state.ready = results.every(Boolean);
  const failed = results.filter((ready) => !ready).length;

  if (failed) {
    logger.error('Redis unavailable; running in degraded mode', {
      failed,
      total: clients.length,
      url: env.REDIS_URL,
    });
  } else {
    logger.info('Redis ready: pub/sub, adapter, cache, rate limits and locks enabled');
    state.adapterFactory = createAdapter(adapterPub, adapterSub);
  }
  return state.ready;
}

export const isRedisReady = () => state.ready && redis.isOpen;

/** The Socket.IO adapter factory is only available after Redis has connected. */
export const getAdapterFactory = () => state.adapterFactory;

/** Publish a domain event to every backend instance subscribed to the channel. */
export async function publish(channel, payload) {
  if (!isRedisReady()) return false;
  try {
    await publisher.publish(channel, typeof payload === 'string' ? payload : JSON.stringify(payload));
    return true;
  } catch (error) {
    logger.warn('Redis publish failed', { channel, message: error.message });
    return false;
  }
}

export async function closeRedis() {
  await Promise.allSettled(clients.map(({ client }) => (client.isOpen ? client.quit() : null)));
  state.ready = false;
  logger.info('Redis clients closed');
}
