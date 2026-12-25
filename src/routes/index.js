import { Router } from 'express';
import authRoutes from './auth.js';
import matchRoutes from './matches.js';
import pushRoutes from './push.js';

const router = Router();

// Required health contract — deliberately dependency-free so it can be used
// as a liveness probe even while MongoDB/Redis are still connecting.
router.get('/health', (_req, res) => res.json({ status: 'ok' }));

router.use('/auth', authRoutes);
router.use('/matches', matchRoutes);
router.use('/push', pushRoutes);

export default router;
