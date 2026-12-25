import * as matchService from '../services/matchService.js';
import { asyncHandler } from '../utils/asyncHandler.js';
import { getBallsSince, getCommentary } from '../services/matchService.js';
import { simulator } from '../simulator/simulator.js';
import { DEFAULT_MATCH_ID } from '../utils/constants.js';
import { AppError } from '../utils/AppError.js';

export const listMatches = asyncHandler(async (_req, res) => {
  res.json({ matches: await matchService.listMatches() });
});

export const getMatch = asyncHandler(async (req, res) => {
  res.json({ match: await matchService.getMatch(req.params.id) });
});

export const getBalls = asyncHandler(async (req, res) => {
  res.json({ balls: await getBallsSince(req.params.id, req.query.since, req.query.limit) });
});

export const getChatter = asyncHandler(async (req, res) => {
  res.json({ commentary: await getCommentary(req.params.id, req.query.limit) });
});

/** Admin-only manual simulator control. Auto-simulation normally handles itself. */
export const simulate = asyncHandler(async (req, res) => {
  const { action } = req.body;
  if (req.params.id !== DEFAULT_MATCH_ID) {
    throw AppError.badRequest('Simulator is only available for the demo match');
  }
  if (action === 'start') simulator.start();
  if (action === 'stop') simulator.stop();
  const tick = action === 'tick' ? await simulator.tick() : null;
  res.json({ success: true, action, running: simulator.isRunning(), ball: tick });
});
