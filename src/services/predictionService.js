import { Prediction } from '../models/Prediction.js';
import { Match } from '../models/Match.js';
import { AppError } from '../utils/AppError.js';
import { getPredictableOver } from './predictionLockService.js';
import { invalidate } from './cacheService.js';

/**
 * One prediction per user, per innings, per over.
 * The lock is derived from persisted match state, not from the client clock.
 */
export async function submitPrediction(matchId, userId, { innings, over, bucket }) {
  const match = await Match.findOne({ matchId }).lean();
  if (!match) throw AppError.notFound('Match not found');

  const allowedOver = getPredictableOver(match);
  if (innings !== match.innings || over !== allowedOver) {
    throw AppError.conflict(`Predictions for over ${over} are locked. The open over is ${allowedOver}.`);
  }

  try {
    const prediction = await Prediction.create({ matchId, userId, innings, over, bucket });
    await invalidate(`leaderboard:${matchId}`);
    return prediction;
  } catch (error) {
    if (error.code === 11000) {
      throw AppError.conflict('You have already predicted this over');
    }
    throw error;
  }
}

export async function getMyPredictions(matchId, userId, limit = 20) {
  return Prediction.find({ matchId, userId }).sort({ createdAt: -1 }).limit(limit).lean();
}
