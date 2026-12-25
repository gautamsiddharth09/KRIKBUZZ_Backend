import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler } from '../utils/asyncHandler.js';
import { validate } from '../middlewares/validate.js';
import { authorize, protect } from '../middlewares/auth.js';
import { ROLES } from '../utils/constants.js';
import {
  ensureVapid,
  savePushSubscription,
  removePushSubscription,
  getPushStats,
} from '../services/pushService.js';

const router = Router();
const subscribeSchema = z.object({
  subscription: z.object({
    endpoint: z.string().url().max(1000),
    keys: z.object({ p256dh: z.string().min(10).max(300), auth: z.string().min(10).max(300) }),
  }),
  matchId: z.string().min(1).max(64).optional(),
});
const unsubscribeSchema = z.object({ endpoint: z.string().min(1).max(1000) });

/** Public VAPID public key used by the browser's PushManager.subscribe(). */
router.get('/vapid-public-key', asyncHandler(async (_req, res) => {
  const { publicKey } = await ensureVapid();
  res.json({ publicKey });
}));

router.post('/subscribe', validate(subscribeSchema), asyncHandler(async (req, res) => {
  const result = await savePushSubscription(req.body);
  if (!result.ok) return res.status(400).json({ success: false, error: { code: 'BAD_REQUEST', message: result.error } });
  return res.json({ subscribed: true, endpoint: result.endpoint });
}));

router.delete('/subscribe', validate(unsubscribeSchema), asyncHandler(async (req, res) => {
  await removePushSubscription(req.body.endpoint);
  res.json({ subscribed: false });
}));

/** Admin-only observability for verifying push wiring. */
router.get('/stats', protect, authorize(ROLES.ADMIN), asyncHandler(async (_req, res) => {
  res.json(await getPushStats());
}));

export default router;
