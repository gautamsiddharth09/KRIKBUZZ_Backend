import 'dotenv/config';
import { z } from 'zod';

/**
 * Centralised environment validation.
 * The application fails fast on invalid configuration, and in production it
 * refuses to boot with the development JWT secret.
 */
const schema = z
  .object({
    PORT: z.coerce.number().int().positive().default(5000),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    CLIENT_URL: z.string().url().default('http://localhost:5173'),
    MONGODB_URI: z.string().min(1).default('mongodb://127.0.0.1:27017/krikbuzz_live'),
    JWT_SECRET: z.string().min(1).default('dev-only-insecure-secret-change-me'),
    JWT_EXPIRES_IN: z.string().default('7d'),
    REDIS_URL: z.string().min(1).default('redis://127.0.0.1:6379'),
    GEMINI_API_KEY: z.string().optional().default(''),
    GEMINI_MODEL: z.string().default('gemini-3.5-flash-lite'),
    // Shared request budget (all backend instances) and commentary sub-budget.
    GEMINI_MAX_RPM: z.coerce.number().int().min(1).default(12),
    GEMINI_COMMENTARY_MAX_RPM: z.coerce.number().int().min(1).default(6),
    GEMINI_MIN_INTERVAL_MS: z.coerce.number().int().min(0).max(60000).default(1000),
    GEMINI_MAX_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
    GEMINI_QUEUE_CONCURRENCY: z.coerce.number().int().min(1).max(8).default(2),
    GEMINI_QUEUE_MAX_DEPTH: z.coerce.number().int().min(1).default(120),
    GEMINI_COMMENTARY_MAX_RETRIES: z.coerce.number().int().min(0).max(4).default(2),
    GEMINI_COMMENTARY_RETRY_BASE_MS: z.coerce.number().int().min(100).max(30000).default(600),
    GEMINI_JOB_CLAIM_TTL_MS: z.coerce.number().int().min(1000).default(600000),
    // Circuit breaker: closed -> open -> half-open with exponential backoff + jitter.
    GEMINI_FAILURE_THRESHOLD: z.coerce.number().int().min(1).default(2),
    GEMINI_COOLDOWN_MS: z.coerce.number().int().min(1000).default(20000),
    GEMINI_MAX_COOLDOWN_MS: z.coerce.number().int().min(1000).default(300000),
    GEMINI_HALF_OPEN_PROBES: z.coerce.number().int().min(1).max(4).default(1),
    GEMINI_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(500).max(30000).default(3000),
    GEMINI_CACHE_TTL_MS: z.coerce.number().int().min(0).default(600000),
    SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(1000).default(3000),
    // VAPID keys for wicket Web Push. When omitted, a demo keypair is generated
    // and persisted locally so push works out of the box without manual setup.
    VAPID_PUBLIC_KEY: z.string().optional().default(''),
    VAPID_PRIVATE_KEY: z.string().optional().default(''),
    VAPID_SUBJECT: z.string().default('mailto:admin@krikbuzz.live'),
  })
  .superRefine((value, ctx) => {
    if (value.NODE_ENV === 'production' && value.JWT_SECRET.includes('dev-only')) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['JWT_SECRET'],
        message: 'JWT_SECRET must be set to a strong value in production',
      });
    }
    if (value.GEMINI_COMMENTARY_MAX_RPM > value.GEMINI_MAX_RPM) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['GEMINI_COMMENTARY_MAX_RPM'],
        message: 'GEMINI_COMMENTARY_MAX_RPM cannot exceed GEMINI_MAX_RPM',
      });
    }
  });

const parsed = schema.safeParse(process.env);

if (!parsed.success) {
  // eslint-disable-next-line no-console
  console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}

export const env = Object.freeze(parsed.data);
export const isProduction = env.NODE_ENV === 'production';
export const isTest = env.NODE_ENV === 'test';
