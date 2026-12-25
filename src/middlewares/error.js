import mongoose from 'mongoose';
import { AppError } from '../utils/AppError.js';
import { logger } from '../config/logger.js';
import { isProduction, isTest } from '../config/env.js';

export function notFoundHandler(req, _res, next) {
  next(AppError.notFound(`Route ${req.method} ${req.originalUrl} does not exist`));
}

/** Single consistent error envelope for every failure path. */
export function errorHandler(error, _req, res, _next) {
  let normalized = error;

  if (error instanceof mongoose.Error.ValidationError) {
    normalized = AppError.badRequest('Validation failed', Object.values(error.errors).map((e) => ({ path: e.path, message: e.message })));
  } else if (error?.code === 11000) {
    normalized = AppError.conflict('A record with these unique values already exists');
  } else if (error?.name === 'CastError') {
    normalized = AppError.badRequest('Invalid identifier');
  } else if (!(error instanceof AppError)) {
    if (!isTest) logger.error('Unhandled error', { message: error.message, stack: error.stack });
    normalized = new AppError(500, isProduction ? 'Internal server error' : error.message, 'INTERNAL_ERROR');
  }

  res.status(normalized.status).json({
    success: false,
    error: {
      code: normalized.code,
      message: normalized.message,
      ...(normalized.details ? { details: normalized.details } : {}),
    },
  });
}
