import { describe, it, expect } from 'vitest';
import {
  oversLabel,
  calculateRunRate,
  requiredRunRate,
  bucketForRuns,
  pointsForPrediction,
  applyDelivery,
  BALLS_PER_INNINGS,
} from '../../src/services/ballService.js';

const baseState = () => ({
  innings: 1,
  battingTeam: 'a',
  bowlingTeam: 'b',
  score: 0,
  wickets: 0,
  legalBalls: 0,
  runRate: 0,
  target: null,
  firstInningsScore: null,
  currentBatsmen: [
    { name: 'A. Sharma', runs: 0, balls: 0, striker: true },
    { name: 'R. Iyer', runs: 0, balls: 0, striker: false },
  ],
  currentBowler: { name: 'K. Yadav', balls: 0, runs: 0, wickets: 0 },
  partnership: { runs: 0, balls: 0 },
  batters: [],
  bowlers: [],
  lastOverRuns: 0,
  overRunsInProgress: 0,
  seq: 0,
  extras: { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 },
});

const delivery = (patch = {}) => ({
  runs: 0,
  extras: 0,
  extraType: 'none',
  isLegal: true,
  isWicket: false,
  wicketType: null,
  seq: 1,
  ...patch,
});

describe('scoring helpers', () => {
  it('formats overs with legal balls only', () => {
    expect(oversLabel(0)).toBe('0.0');
    expect(oversLabel(7)).toBe('1.1');
    expect(oversLabel(12)).toBe('2.0');
  });

  it('calculates run rate and required rate', () => {
    expect(calculateRunRate(30, 12)).toBe(15);
    expect(calculateRunRate(10, 0)).toBe(0);
    expect(requiredRunRate(180, 90, 60)).toBe(9);
  });

  it('maps runs to prediction buckets', () => {
    expect(bucketForRuns(0)).toBe('0-5');
    expect(bucketForRuns(5)).toBe('0-5');
    expect(bucketForRuns(6)).toBe('6-10');
    expect(bucketForRuns(10)).toBe('6-10');
    expect(bucketForRuns(11)).toBe('11+');
  });

  it('awards exact, adjacent and wrong points', () => {
    expect(pointsForPrediction('6-10', 8)).toBe(10);
    expect(pointsForPrediction('0-5', 8)).toBe(3);
    expect(pointsForPrediction('11+', 8)).toBe(3);
    expect(pointsForPrediction('0-5', 14)).toBe(0);
  });
});

describe('applyDelivery', () => {
  it('counts legal balls and credits the batter', () => {
    const { state, overCompleted, totalRuns } = applyDelivery(baseState(), delivery({ runs: 4 }));
    expect(state.score).toBe(4);
    expect(state.legalBalls).toBe(1);
    expect(state.runRate).toBe(24);
    expect(state.currentBatsmen[0].runs).toBe(4);
    expect(state.currentBatsmen[0].balls).toBe(1);
    expect(state.batters[0]).toMatchObject({ name: 'A. Sharma', runs: 4, balls: 1 });
    expect(overCompleted).toBe(false);
    expect(totalRuns).toBe(4);
  });

  it('does not count a wide as a legal ball but adds the extra', () => {
    const { state } = applyDelivery(baseState(), delivery({ extras: 1, extraType: 'wide', isLegal: false }));
    expect(state.score).toBe(1);
    expect(state.legalBalls).toBe(0);
    expect(state.extras.wides).toBe(1);
    expect(state.extras.total).toBe(1);
    expect(state.currentBowler.runs).toBe(1);
    expect(state.currentBowler.balls).toBe(0);
  });

  it('handles a no-ball with runs off the bat', () => {
    const { state } = applyDelivery(baseState(), delivery({ runs: 3, extras: 1, extraType: 'no-ball', isLegal: false }));
    expect(state.score).toBe(4);
    expect(state.legalBalls).toBe(0);
    expect(state.currentBatsmen[0].runs).toBe(3);
    expect(state.extras.noBalls).toBe(1);
    expect(state.currentBowler.runs).toBe(4);
  });

  it('updates wickets, bowler figures and striker on a wicket', () => {
    const { state } = applyDelivery(baseState(), delivery({ isWicket: true, wicketType: 'bowled', nextBatsman: 'S. Yadav' }));
    expect(state.wickets).toBe(1);
    expect(state.currentBatsmen[0].name).toBe('S. Yadav');
    expect(state.currentBowler.wickets).toBe(1);
    expect(state.batters[0].out).toBe(true);
  });

  it('rotates strike and reports a completed over after six legal balls', () => {
    let state = baseState();
    for (let i = 1; i <= 6; i += 1) {
      const result = applyDelivery(state, delivery({ runs: 1, seq: i, nextBowler: 'M. Singh' }));
      state = result.state;
      if (i < 6) expect(result.overCompleted).toBe(false);
      else expect(result.overCompleted).toBe(true);
    }
    expect(state.legalBalls).toBe(6);
    expect(state.score).toBe(6);
    expect(state.lastOverRuns).toBe(6);
    expect(state.overRunsInProgress).toBe(0);
    expect(state.currentBatsmen.find((b) => b.striker).name).toBe('R. Iyer');
    expect(state.currentBowler.name).toBe('M. Singh');
  });

  it('flags innings completion at ten wickets', () => {
    const state = { ...baseState(), wickets: 9 };
    const result = applyDelivery(state, delivery({ isWicket: true }));
    expect(result.inningsCompleted).toBe(true);
  });

  it('flags innings completion at 120 legal balls', () => {
    const state = { ...baseState(), legalBalls: BALLS_PER_INNINGS - 1 };
    const result = applyDelivery(state, delivery({ runs: 1 }));
    expect(result.inningsCompleted).toBe(true);
  });
});
