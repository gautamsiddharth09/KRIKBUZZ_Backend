import { z } from 'zod';
import { PREDICTION_BUCKETS } from '../utils/constants.js';

export const predictionSchema = z.object({
  innings: z.number().int().min(1).max(2),
  over: z.number().int().min(1).max(20),
  bucket: z.enum(PREDICTION_BUCKETS),
});

export const chatSchema = z.object({
  text: z.string().trim().min(1).max(280),
});

export const askSchema = z.object({
  question: z.string().trim().min(3).max(300),
});

export const ballsQuerySchema = z.object({
  since: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(500).default(200),
});

export const simulateSchema = z.object({
  action: z.enum(['tick', 'start', 'stop']).default('tick'),
});
