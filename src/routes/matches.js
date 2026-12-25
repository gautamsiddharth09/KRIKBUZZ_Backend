import { Router } from 'express';
import * as matchController from '../controllers/matchController.js';
import * as predictionController from '../controllers/predictionController.js';
import * as chatController from '../controllers/chatController.js';
import * as aiController from '../controllers/aiController.js';
import { authorize, optionalAuth, protect } from '../middlewares/auth.js';
import { validate } from '../middlewares/validate.js';
import { ballsQuerySchema, askSchema, chatSchema, predictionSchema, simulateSchema } from '../validators/match.js';
import { ROLES } from '../utils/constants.js';

const router = Router();

router.get('/', matchController.listMatches);
router.get('/:id', matchController.getMatch);
router.get('/:id/balls', validate(ballsQuerySchema, 'query'), matchController.getBalls);
router.get('/:id/commentary', matchController.getChatter);

router.get('/:id/leaderboard', optionalAuth, predictionController.leaderboard);
router.get('/:id/predictions/me', protect, predictionController.mine);
router.post('/:id/predictions', protect, validate(predictionSchema), predictionController.submit);

router.get('/:id/chat', chatController.recent);
router.post('/:id/chat', protect, validate(chatSchema), chatController.send);

router.post('/:id/ask', validate(askSchema), aiController.ask);

// Server-side role check; a normal fan can never drive the simulator.
router.post(
  '/:id/simulate',
  protect,
  authorize(ROLES.ADMIN),
  validate(simulateSchema),
  matchController.simulate,
);

export default router;
