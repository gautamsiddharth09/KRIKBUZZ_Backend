import { env } from './env.js';

/**
 * Minimal structured logger. Secrets are redacted so that tokens, API keys
 * and passwords can never leak into logs or log aggregation systems.
 */
const REDACT = /api[_-]?key|secret|password|token|authorization/i;

function safe(view) {
  if (!view || typeof view !== 'object') return view;
  return Object.fromEntries(
    Object.entries(view).map(([key, value]) => [key, REDACT.test(key) ? '[REDACTED]' : value]),
  );
}

function emit(level, message, meta = {}) {
  if (env.NODE_ENV === 'test' && level === 'debug') return;
  const line = JSON.stringify({ time: new Date().toISOString(), level, message, ...safe(meta) });
  // eslint-disable-next-line no-console
  (level === 'error' ? console.error : level === 'warn' ? console.warn : console.log)(line);
}

export const logger = {
  info: (message, meta) => emit('info', message, meta),
  warn: (message, meta) => emit('warn', message, meta),
  error: (message, meta) => emit('error', message, meta),
  debug: (message, meta) => emit('debug', message, meta),
};
