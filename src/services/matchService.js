import { Match } from '../models/Match.js';
import { Ball } from '../models/Ball.js';
import { Commentary } from '../models/Commentary.js';
import { AppError } from '../utils/AppError.js';
import { getCached, setCached, invalidate } from './cacheService.js';
import { DEFAULT_MATCH_ID } from '../utils/constants.js';

const MATCH_LIST_KEY = 'matches:list';
const matchKey = (id) => `match:${id}`;

export const DEFAULT_TEAMS = {
  a: { name: 'Mumbai Mavericks', short: 'MUM', color: '#B7F34A' },
  b: { name: 'Delhi Dynamos', short: 'DEL', color: '#A78BFA' },
};

/** Idempotent bootstrap for the always-live demo match. */
export async function ensureDemoMatch() {
  let match = await Match.findOne({ matchId: DEFAULT_MATCH_ID });
  if (!match) {
    match = await Match.create({
      matchId: DEFAULT_MATCH_ID,
      teams: DEFAULT_TEAMS,
      status: 'live',
      innings: 1,
      battingTeam: 'a',
      bowlingTeam: 'b',
      startedAt: new Date(),
      currentBatsmen: [
        { name: 'A. Sharma', runs: 0, balls: 0, striker: true },
        { name: 'R. Iyer', runs: 0, balls: 0, striker: false },
      ],
      currentBowler: { name: 'K. Yadav', balls: 0, runs: 0, wickets: 0 },
    });
  }
  return match;
}

export async function listMatches() {
  const cached = await getCached(MATCH_LIST_KEY);
  if (cached) return cached;
  const matches = await Match.find().sort({ status: 1, updatedAt: -1 }).limit(30).lean();
  await setCached(MATCH_LIST_KEY, matches, 10);
  return matches;
}

export async function getMatch(id) {
  const cached = await getCached(matchKey(id));
  if (cached) return cached;
  const match = await Match.findOne({ matchId: id }).lean();
  if (!match) throw AppError.notFound(`Match ${id} was not found`);
  await setCached(matchKey(id), match, 5);
  return match;
}

/** Missed-ball replay query. Sequence ordering is guaranteed by the index. */
export async function getBallsSince(id, since = 0, limit = 200) {
  return Ball.find({ matchId: id, seq: { $gt: Number(since) || 0 } })
    .sort({ seq: 1 })
    .limit(Math.min(Math.max(Number(limit) || 200, 1), 500))
    .lean();
}

export async function getCommentary(id, limit = 30) {
  return Commentary.find({ matchId: id })
    .sort({ seq: -1 })
    .limit(Math.min(Number(limit) || 30, 100))
    .lean();
}

/**
 * Ascending commentary replay for a reconnect watermark.
 * Balls are replayed with `since`, but commentary arrives on its own event;
 * without this query a reconnecting client would show "AI commentary
 * generating…" forever on every replayed delivery.
 */
export async function getCommentarySince(id, since = 0, limit = 200) {
  return Commentary.find({ matchId: id, seq: { $gt: Number(since) || 0 } })
    .sort({ seq: 1 })
    .limit(Math.min(Math.max(Number(limit) || 200, 1), 500))
    .lean();
}

export async function invalidateMatchCache(id) {
  await Promise.all([invalidate(matchKey(id)), invalidate(MATCH_LIST_KEY)]);
}
