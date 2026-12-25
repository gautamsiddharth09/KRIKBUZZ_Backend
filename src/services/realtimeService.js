import { EVENTS, REDIS_CHANNELS } from '../utils/constants.js';
import { publish } from '../config/redis.js';

export const matchRoom = (matchId) => `match:${matchId}`;

/**
 * All realtime output funnels through here.
 *
 * Socket.IO clients are reached through the adapter (which uses its own Redis
 * pub/sub for cross-instance delivery). Native /ws clients are reached by our
 * domain-event channel, which the websocket hub subscribes to on every node.
 * Only one Redis publish is made per event, so there is no echo loop.
 */
async function fanOut(matchId, type, payload, io) {
  if (io) io.to(matchRoom(matchId)).emit(type, payload);
  await publish(REDIS_CHANNELS.DOMAIN, { type, matchId, data: payload, at: Date.now() });
}

export const broadcastBall = (matchId, ball, io) => fanOut(matchId, EVENTS.BALL, ball, io);
export const broadcastScore = (matchId, score, io) => fanOut(matchId, EVENTS.SCORE, score, io);
export const broadcastCommentary = (matchId, commentary, io) =>
  fanOut(matchId, EVENTS.COMMENTARY, commentary, io);
export const broadcastChat = (matchId, message, io) => fanOut(matchId, EVENTS.CHAT, message, io);
export const broadcastLeaderboard = (matchId, board, io) =>
  fanOut(matchId, EVENTS.LEADERBOARD, board, io);
export const broadcastPredictionLocked = (matchId, info, io) =>
  fanOut(matchId, EVENTS.PREDICTION_LOCKED, info, io);
