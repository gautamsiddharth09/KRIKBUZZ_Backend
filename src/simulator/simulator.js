import { Match } from '../models/Match.js';
import { Ball } from '../models/Ball.js';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { DEFAULT_MATCH_ID } from '../utils/constants.js';
import { acquireLock, extendLock, releaseLock } from './distributedLock.js';
import { randomOutcome, SQUADS } from './outcomes.js';
import { applyDelivery, scorePredictionsForOver } from '../services/ballService.js';
import { broadcastBall, broadcastScore, broadcastLeaderboard } from '../services/realtimeService.js';
import { queueCommentary } from '../ai/commentary.js';
import { queueWicketPush } from '../services/pushService.js';
import { invalidateMatchCache, ensureDemoMatch } from '../services/matchService.js';
import { getLeaderboard, invalidateLeaderboard } from '../services/leaderboardService.js';

const LOCK_NAME = `simulator:${DEFAULT_MATCH_ID}`;
const LOCK_TTL = 10000;

function nextBatter(state, squad) {
  const used = new Set([
    ...state.currentBatsmen.map((b) => b.name),
    ...state.batters.filter((b) => b.out).map((b) => b.name),
  ]);
  return squad.find((name) => !used.has(name)) || squad[Math.floor(Math.random() * squad.length)];
}

function nextBowler(state, squad) {
  const used = new Set(state.bowlers.map((b) => b.name));
  return squad.find((name) => !used.has(name) && name !== state.currentBowler.name) || squad[0];
}

/** Reset all per-innings scoreboard fields while keeping the delivery seq monotonic. */
function resetForInnings(state, { target = null, firstInningsScore = null, swap = false } = {}) {
  const battingTeam = swap ? state.bowlingTeam : state.battingTeam;
  const bowlingTeam = swap ? state.battingTeam : state.bowlingTeam;
  const battingSquad = SQUADS[state.teams[battingTeam].short] || SQUADS.MUM;
  const bowlingSquad = SQUADS[state.teams[bowlingTeam].short] || SQUADS.DEL;

  return {
    innings: swap ? 2 : 1,
    battingTeam,
    bowlingTeam,
    score: 0,
    wickets: 0,
    legalBalls: 0,
    runRate: 0,
    target,
    firstInningsScore,
    currentBatsmen: [
      { name: battingSquad[0], runs: 0, balls: 0, striker: true },
      { name: battingSquad[1], runs: 0, balls: 0, striker: false },
    ],
    currentBowler: { name: bowlingSquad[0], balls: 0, runs: 0, wickets: 0 },
    partnership: { runs: 0, balls: 0 },
    batters: [],
    bowlers: [],
    lastOverRuns: 0,
    overRunsInProgress: 0,
    extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
    status: 'live',
    completedAt: null,
  };
}

/**
 * Singleton simulator. A Redis lock guarantees that exactly one backend
 * instance produces deliveries, even when several node processes are running.
 */
class DemoSimulator {
  constructor() {
    this.interval = null;
    this.ticking = false;
    this.startedAt = null;
    this.io = null;
  }

  attach(io) {
    this.io = io;
  }

  isRunning() {
    return Boolean(this.interval);
  }

  start() {
    if (this.interval) return false;
    this.interval = setInterval(() => this.tick(), env.SIMULATOR_INTERVAL_MS);
    this.startedAt = new Date();
    logger.info('Demo simulator started', { intervalMs: env.SIMULATOR_INTERVAL_MS });
    // Generate the first delivery immediately so the UI is alive from boot.
    this.tick().catch((error) => logger.error('Initial simulator tick failed', { message: error.message }));
    return true;
  }

  stop() {
    if (!this.interval) return false;
    clearInterval(this.interval);
    this.interval = null;
    logger.info('Demo simulator stopped');
    return true;
  }

  async tick() {
    if (this.ticking) return null;
    this.ticking = true;
    let token = null;

    try {
      token = await acquireLock(LOCK_NAME, LOCK_TTL);
      if (!token) return null; // Another instance owns the simulator.

      await ensureDemoMatch();
      const doc = await Match.findOne({ matchId: DEFAULT_MATCH_ID });
      if (!doc) return null;
      const state = doc.toObject();

      // Atomic sequence allocation: never reuse or duplicate a sequence number.
      const updated = await Match.findOneAndUpdate(
        { matchId: DEFAULT_MATCH_ID },
        { $inc: { seq: 1 } },
        { new: true },
      );
      const seq = updated.seq;

      const battingSquad = SQUADS[state.teams[state.battingTeam].short] || SQUADS.MUM;
      const bowlingSquad = SQUADS[state.teams[state.bowlingTeam].short] || SQUADS.DEL;
      const striker = state.currentBatsmen.find((b) => b.striker) || state.currentBatsmen[0];
      const delivery = {
        ...randomOutcome(),
        seq,
        batsman: striker?.name || battingSquad[0],
        bowler: state.currentBowler.name || bowlingSquad[0],
        nextBatsman: nextBatter(state, battingSquad),
        nextBowler: nextBowler(state, bowlingSquad),
      };
      const over = Math.floor(state.legalBalls / 6) + 1;
      const ballInOver = (state.legalBalls % 6) + 1;

      const result = applyDelivery(state, delivery);

      // MongoDB is the source of truth: persist BEFORE any broadcast.
      const saved = await Ball.create({
        matchId: DEFAULT_MATCH_ID,
        seq,
        innings: state.innings,
        over,
        ball: ballInOver,
        runs: delivery.runs,
        extras: delivery.extras,
        extraType: delivery.extraType,
        totalRuns: result.totalRuns,
        isLegal: delivery.isLegal,
        isWicket: delivery.isWicket,
        wicketType: delivery.wicketType,
        batsman: delivery.batsman,
        bowler: delivery.bowler,
        timestamp: new Date(),
      });

      let finalState = result.state;
      if (result.inningsCompleted) {
        if (state.innings === 1) {
          finalState = {
            ...finalState,
            ...resetForInnings(finalState, {
              target: finalState.score + 1,
              firstInningsScore: finalState.score,
              swap: true,
            }),
          };
        } else {
          // Infinite loop: start a fresh first innings without resetting seq.
          finalState = { ...finalState, ...resetForInnings(finalState) };
        }
      }

      const persisted = await Match.findOneAndUpdate(
        { matchId: DEFAULT_MATCH_ID },
        { $set: {
          innings: finalState.innings,
          battingTeam: finalState.battingTeam,
          bowlingTeam: finalState.bowlingTeam,
          score: finalState.score,
          wickets: finalState.wickets,
          legalBalls: finalState.legalBalls,
          runRate: finalState.runRate,
          target: finalState.target,
          firstInningsScore: finalState.firstInningsScore,
          currentBatsmen: finalState.currentBatsmen,
          currentBowler: finalState.currentBowler,
          partnership: finalState.partnership,
          batters: finalState.batters,
          bowlers: finalState.bowlers,
          lastOverRuns: finalState.lastOverRuns,
          overRunsInProgress: finalState.overRunsInProgress,
          extras: finalState.extras,
          status: finalState.status,
          completedAt: finalState.completedAt,
          startedAt: state.startedAt || new Date(),
        } },
        { new: true },
      ).lean();

      if (result.overCompleted) {
        const scored = await scorePredictionsForOver(
          DEFAULT_MATCH_ID,
          state.innings,
          result.completedOver,
          result.state.lastOverRuns,
        );
        if (scored) {
          await invalidateLeaderboard(DEFAULT_MATCH_ID);
          broadcastLeaderboard(DEFAULT_MATCH_ID, await getLeaderboard(DEFAULT_MATCH_ID), this.io);
        }
      }

      await invalidateMatchCache(DEFAULT_MATCH_ID);
      await extendLock(LOCK_NAME, token, LOCK_TTL).catch(() => {});

      const ballEvent = {
        type: 'ball',
        matchId: DEFAULT_MATCH_ID,
        seq: saved.seq,
        innings: saved.innings,
        over: saved.over,
        ball: saved.ball,
        runs: saved.runs,
        extras: saved.extras,
        extraType: saved.extraType,
        totalRuns: saved.totalRuns,
        isLegal: saved.isLegal,
        isWicket: saved.isWicket,
        wicketType: saved.wicketType,
        batsman: saved.batsman,
        bowler: saved.bowler,
        timestamp: saved.timestamp.toISOString(),
        score: {
          runs: persisted.score,
          wickets: persisted.wickets,
          legalBalls: persisted.legalBalls,
          runRate: persisted.runRate,
          target: persisted.target,
          innings: persisted.innings,
        },
      };

      await broadcastBall(DEFAULT_MATCH_ID, ballEvent, this.io);
      await broadcastScore(
        DEFAULT_MATCH_ID,
        { ...ballEvent.score, seq, lastOverRuns: persisted.lastOverRuns },
        this.io,
      );

      // AI commentary is deliberately queued: it can never slow ball delivery.
      // Every persisted ball triggers an AI job containing only that ball's data.
      queueCommentary({ matchId: DEFAULT_MATCH_ID, seq, ball: ballEvent }, this.io);

      // Wicket Web Push is fire-and-forget and deduped per (matchId, seq).
      // Never awaited: VAPID signing / provider latency cannot delay ball fan-out.
      if (ballEvent.isWicket) queueWicketPush(ballEvent);

      return ballEvent;
    } catch (error) {
      logger.error('Simulator tick failed', { message: error.message });
      return null;
    } finally {
      if (token) await releaseLock(LOCK_NAME, token).catch(() => {});
      this.ticking = false;
    }
  }
}

export const simulator = new DemoSimulator();
