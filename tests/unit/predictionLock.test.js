import { describe, it, expect } from 'vitest';
import { getPredictableOver, isOverLocked } from '../../src/services/predictionLockService.js';
import { BUCKET_INDEX, PREDICTION_BUCKETS } from '../../src/utils/constants.js';

describe('prediction lock', () => {
  it('opens over 1 before any legal ball', () => {
    expect(getPredictableOver({ legalBalls: 0, innings: 1 })).toBe(1);
  });

  it('locks the current over once it starts and opens the next', () => {
    expect(getPredictableOver({ legalBalls: 3, innings: 1 })).toBe(2);
    expect(getPredictableOver({ legalBalls: 6, innings: 1 })).toBe(2);
    expect(isOverLocked({ legalBalls: 3, innings: 1 }, 1, 1)).toBe(true);
    expect(isOverLocked({ legalBalls: 3, innings: 1 }, 1, 2)).toBe(false);
  });

  it('locks all overs of a different innings', () => {
    expect(isOverLocked({ legalBalls: 0, innings: 2 }, 1, 1)).toBe(true);
  });

  it('exposes exactly three scoring buckets', () => {
    expect(PREDICTION_BUCKETS).toEqual(['0-5', '6-10', '11+']);
    expect(BUCKET_INDEX['11+']).toBe(2);
  });
});
