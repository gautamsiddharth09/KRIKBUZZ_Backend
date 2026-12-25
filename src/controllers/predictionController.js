import * as predictionService from '../services/predictionService.js';
import { getLeaderboard } from '../services/leaderboardService.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { broadcastLeaderboard } from '../services/realtimeService.js';

export const submit = asyncHandler(async (req, res) => {
  const prediction = await predictionService.submitPrediction(req.params.id, req.user.id, req.body);
  const board = await getLeaderboard(req.params.id, req.user.id);
  broadcastLeaderboard(req.params.id, board);
  res.status(201).json({ prediction, leaderboard: board });
});

export const mine = asyncHandler(async (req, res) => {
  res.json({ predictions: await predictionService.getMyPredictions(req.params.id, req.user.id) });
});

export const leaderboard = asyncHandler(async (req, res) => {
  res.json(await getLeaderboard(req.params.id, req.user?.id || null));
});
