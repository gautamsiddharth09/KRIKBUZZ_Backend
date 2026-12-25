import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import routes from './routes/index.js';
import { apiLimiter } from './middlewares/rateLimit.js';
import { errorHandler, notFoundHandler } from './middlewares/error.js';
import { env } from './config/env.js';
import { AppError } from './utils/AppError.js';

/** Reject MongoDB operator keys before they can reach any query. */
function rejectMongoOperators(req, _res, next) {
  const dangerous = (value) =>
    value && typeof value === 'object' && Object.keys(value).some((key) => key.startsWith('$') || key.includes('.'));
  if (dangerous(req.body) || dangerous(req.query)) {
    return next(AppError.badRequest('Unsupported query operators are not allowed'));
  }
  return next();
}

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({ origin: env.CLIENT_URL.split(',').map((url) => url.trim()), credentials: true }));
  app.use(express.json({ limit: '20kb' }));
  app.use(rejectMongoOperators);

  app.use('/api', apiLimiter, routes);
  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
