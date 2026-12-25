import { BUCKET_INDEX, POINTS, PREDICTION_BUCKETS } from '../utils/constants.js';
import { Prediction } from '../models/Prediction.js';

export const BALLS_PER_OVER = 6;
export const BALLS_PER_INNINGS = 120; // T20 format used by the demo match

/** "5.3" style overs string from a legal-ball count. */
export function oversLabel(legalBalls) {
  return `${Math.floor(legalBalls / BALLS_PER_OVER)}.${legalBalls % BALLS_PER_OVER}`;
}

/** Runs per 6 legal balls. Wides/no-balls therefore inflate the rate correctly. */
export function calculateRunRate(runs, legalBalls) {
  if (!legalBalls) return 0;
  return Number(((runs * BALLS_PER_OVER) / legalBalls).toFixed(2));
}

export function requiredRunRate(target, score, legalBalls) {
  const ballsLeft = BALLS_PER_INNINGS - legalBalls;
  if (!target || ballsLeft <= 0) return null;
  return Number((((target - score) * BALLS_PER_OVER) / ballsLeft).toFixed(2));
}

/** Convert an over's total into the prediction bucket. */
export function bucketForRuns(runs) {
  if (runs <= 5) return PREDICTION_BUCKETS[0];
  if (runs <= 10) return PREDICTION_BUCKETS[1];
  return PREDICTION_BUCKETS[2];
}

/** Exact bucket = 10 points, neighbouring bucket = 3, otherwise 0. */
export function pointsForPrediction(bucket, actualRuns) {
  const guess = BUCKET_INDEX[bucket];
  if (guess === undefined) return POINTS.WRONG;
  const actual = BUCKET_INDEX[bucketForRuns(actualRuns)];
  const distance = Math.abs(guess - actual);
  if (distance === 0) return POINTS.EXACT;
  if (distance === 1) return POINTS.ADJACENT;
  return POINTS.WRONG;
}

function upsertStat(list, name, patch) {
  const entry = list.find((item) => item.name === name);
  if (entry) {
    Object.entries(patch).forEach(([key, value]) => {
      entry[key] = (Number(entry[key]) || 0) + value;
    });
  } else {
    list.push({ name, ...patch });
  }
}

/**
 * Pure scoring engine. It copies the incoming state, applies one delivery and
 * reports whether an over or an innings completed. Keeping this logic pure
 * makes it straightforward to unit-test extras, overs and wickets.
 */
export function applyDelivery(state, delivery) {
  const next = {
    ...state,
    currentBatsmen: state.currentBatsmen.map((b) => ({ ...b })),
    currentBowler: { ...state.currentBowler },
    partnership: { ...state.partnership },
    extras: { ...state.extras },
    batters: state.batters.map((b) => ({ ...b })),
    bowlers: state.bowlers.map((b) => ({ ...b })),
    overRunsInProgress: state.overRunsInProgress || 0,
  };

  const striker = next.currentBatsmen.find((b) => b.striker) || next.currentBatsmen[0];
  const batsmanName = delivery.batsman || striker?.name || 'Unknown';
  const bowlerName = delivery.bowler || next.currentBowler.name || 'Unknown';
  const runs = Number(delivery.runs) || 0;
  const extras = Number(delivery.extras) || 0;
  const totalRuns = runs + extras;

  next.score += totalRuns;
  next.overRunsInProgress += totalRuns;
  next.seq = delivery.seq;

  // Extras are tracked independently and added to the team total (not the batter).
  const extraKey = {
    wide: 'wides',
    'no-ball': 'noBalls',
    bye: 'byes',
    'leg-bye': 'legByes',
  }[delivery.extraType];
  if (extraKey && extras) {
    next.extras[extraKey] += extras;
    next.extras.total += extras;
  }

  next.partnership.runs += totalRuns;

  if (delivery.isLegal) {
    next.legalBalls += 1;
    if (striker) striker.balls += 1;
    next.partnership.balls += 1;
    // Wides and no-balls are charged to the bowler; byes and leg-byes are not.
    const bowlerRuns = runs + (delivery.extraType === 'wide' || delivery.extraType === 'no-ball' ? extras : 0);
    upsertStat(next.bowlers, bowlerName, { balls: 1, runs: bowlerRuns, wickets: 0 });
    next.currentBowler.balls += 1;
    next.currentBowler.runs += bowlerRuns;
  } else {
    // Illegal deliveries still charge wides/no-balls to the bowler, without a legal ball.
    if (delivery.extraType === 'wide' || delivery.extraType === 'no-ball') {
      // Runs off the bat on a no-ball are charged to the bowler along with the penalty.
      const bowlerRuns = runs + extras;
      upsertStat(next.bowlers, bowlerName, { balls: 0, runs: bowlerRuns, wickets: 0 });
      next.currentBowler.runs += bowlerRuns;
    }
  }

  // Batter runs are only runs off the bat; byes/wides are credited to extras above.
  upsertStat(next.batters, batsmanName, { runs, balls: delivery.isLegal ? 1 : 0, out: 0 });
  if (striker) striker.runs += runs;

  if (delivery.isWicket) {
    next.wickets += 1;
    const batter = next.batters.find((b) => b.name === batsmanName);
    if (batter) batter.out = true;
    upsertStat(next.bowlers, bowlerName, { balls: 0, runs: 0, wickets: 1 });
    next.currentBowler.wickets += 1;
    if (striker && delivery.nextBatsman) {
      const index = next.currentBatsmen.findIndex((b) => b.striker);
      next.currentBatsmen[index] = {
        name: delivery.nextBatsman,
        runs: 0,
        balls: 0,
        striker: true,
      };
    }
    next.partnership = { runs: 0, balls: 0 };
  }

  next.runRate = calculateRunRate(next.score, next.legalBalls);

  let overCompleted = false;
  let completedOver = null;
  if (delivery.isLegal && next.legalBalls % BALLS_PER_OVER === 0) {
    overCompleted = true;
    completedOver = next.legalBalls / BALLS_PER_OVER;
    next.lastOverRuns = next.overRunsInProgress;
    next.overRunsInProgress = 0;
    // End of over: strike rotates and a fresh bowler takes up the attack.
    next.currentBatsmen.forEach((b) => {
      b.striker = !b.striker;
    });
    next.currentBowler = { name: delivery.nextBowler || bowlerName, balls: 0, runs: 0, wickets: 0 };
  }

  const inningsCompleted =
    next.wickets >= 10 ||
    next.legalBalls >= BALLS_PER_INNINGS ||
    (next.target && next.score >= next.target);

  return { state: next, overCompleted, completedOver, inningsCompleted, totalRuns };
}

/**
 * Score every pending prediction for a completed over using the persisted
 * actual runs. Called only once per over, after all balls have been stored.
 */
export async function scorePredictionsForOver(matchId, innings, over, actualRuns, session) {
  const filter = { matchId, innings, over, status: 'pending' };
  const predictions = await Prediction.find(filter).session(session || null);
  if (!predictions.length) return 0;

  const bulkOps = predictions.map((prediction) => ({
    updateOne: {
      filter: { _id: prediction._id, status: 'pending' },
      update: {
        $set: {
          points: pointsForPrediction(prediction.bucket, actualRuns),
          actualRuns,
          status: 'scored',
        },
      },
    },
  }));
  await Prediction.bulkWrite(bulkOps, { session });
  return predictions.length;
}
