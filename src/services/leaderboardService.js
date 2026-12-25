import { Prediction } from '../models/Prediction.js';
import { getCached, setCached, invalidate } from './cacheService.js';
import { ROLES } from '../utils/constants.js';

const cacheKey = (matchId) => `leaderboard:${matchId}`;

async function aggregate(matchId) {
  const rows = await Prediction.aggregate([
    { $match: { matchId, status: 'scored' } },
    {
      $group: {
        _id: '$userId',
        points: { $sum: '$points' },
        correct: { $sum: { $cond: [{ $eq: ['$points', 10] }, 1, 0] } },
        total: { $sum: 1 },
      },
    },
    { $sort: { points: -1, correct: -1, total: -1 } },
    { $limit: 100 },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'user',
      },
    },
    { $unwind: { path: '$user', preserveNullAndEmptyArrays: true } },
    {
      $project: {
        _id: 0,
        userId: { $toString: '$_id' },
        name: { $ifNull: ['$user.name', 'Former fan'] },
        avatar: { $ifNull: ['$user.avatar', null] },
        role: { $ifNull: ['$user.role', ROLES.FAN] },
        points: 1,
        correct: 1,
        total: 1,
      },
    },
  ]);

  return rows.map((row, index) => ({ ...row, rank: index + 1 }));
}

/** Cached board with a 10 second TTL; invalidated whenever predictions are scored. */
export async function getLeaderboard(matchId, currentUserId = null) {
  const cached = await getCached(cacheKey(matchId));
  const rows = cached || (await aggregate(matchId));
  if (!cached) await setCached(cacheKey(matchId), rows, 10);

  const me = currentUserId ? rows.find((row) => row.userId === String(currentUserId)) : null;
  return {
    matchId,
    entries: rows,
    myRank: me ? { rank: me.rank, points: me.points, correct: me.correct, total: me.total } : null,
    generatedAt: new Date().toISOString(),
  };
}

export async function invalidateLeaderboard(matchId) {
  await invalidate(cacheKey(matchId));
}
