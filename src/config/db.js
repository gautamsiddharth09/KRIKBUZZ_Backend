import mongoose from 'mongoose';
import { env } from './env.js';
import { logger } from './logger.js';

mongoose.set('strictQuery', true);

let connecting = null;

/** Connect to MongoDB once. Concurrent callers share the same promise. */
export async function connectDB() {
  if (mongoose.connection.readyState === 1) return mongoose.connection;
  if (connecting) return connecting;

  connecting = mongoose
    .connect(env.MONGODB_URI, {
      maxPoolSize: 50,
      minPoolSize: 2,
      serverSelectionTimeoutMS: 8000,
      retryWrites: true,
    })
    .then(() => {
      logger.info('MongoDB connected');
      return mongoose.connection;
    })
    .catch((error) => {
      logger.error('MongoDB connection failed', { message: error.message });
      connecting = null;
      throw error;
    });

  return connecting;
}

export async function disconnectDB() {
  if (mongoose.connection.readyState !== 0) {
    await mongoose.disconnect();
    logger.info('MongoDB disconnected');
  }
}

export const isDbReady = () => mongoose.connection.readyState === 1;
