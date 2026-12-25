import { createServer } from 'node:http';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { logger } from './config/logger.js';
import { connectDB, disconnectDB } from './config/db.js';
import { initRedis, closeRedis } from './config/redis.js';
import { setupSockets } from './sockets/index.js';
import { setupNativeWebSocket, initWsSubscriber } from './websocket/wsServer.js';
import { seedMatches } from './jobs/seed.js';
import { autoStartSimulator } from './jobs/startSimulator.js';
import { simulator } from './simulator/simulator.js';

const app = createApp();
const httpServer = createServer(app);

// Infrastructure is initialised before transports so the adapter and pub/sub
// clients are already connected when the first client joins a room.
const redisReady = await initRedis().catch((error) => {
  logger.error('Redis initialisation failed', { message: error.message });
  return false;
});

try {
  await connectDB();
  await seedMatches();
} catch (error) {
  logger.error('Database unavailable at boot; /health will still respond', { message: error.message });
}

const io = setupSockets(httpServer);
setupNativeWebSocket(httpServer);
if (redisReady) await initWsSubscriber();

autoStartSimulator(io);

httpServer.listen(env.PORT, () => {
  logger.info('KRIKBUZZ LIVE backend ready', {
    port: env.PORT,
    redis: redisReady ? 'connected' : 'degraded',
    mode: env.NODE_ENV,
  });
});

httpServer.on('error', (error) => logger.error('HTTP server error', { message: error.message }));

async function shutdown(signal) {
  logger.info('Shutting down', { signal });
  simulator.stop();
  await new Promise((resolve) => httpServer.close(resolve));
  await io.close();
  await Promise.allSettled([closeRedis(), disconnectDB()]);
  process.exit(0);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
