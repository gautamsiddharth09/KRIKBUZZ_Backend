import { describe, it, expect } from 'vitest';
import { randomOutcome, SQUADS } from '../../src/simulator/outcomes.js';
import { sanitizeChatText } from '../../src/services/chatService.js';
import { deterministicCommentary } from '../../src/ai/commentary.js';

/** Deterministic sequence so the weighted generator is reproducible in tests. */
function seededRng(seed) {
  let value = seed;
  return () => {
    value = (value * 1664525 + 1013904223) % 4294967296;
    return value / 4294967296;
  };
}

describe('delivery generator', () => {
  it('always returns a valid scoring shape', () => {
    for (let seed = 1; seed <= 200; seed += 1) {
      const outcome = randomOutcome(seededRng(seed));
      expect([0, 1, 2, 3, 4, 6]).toContain(outcome.runs);
      expect(['none', 'wide', 'no-ball', 'bye', 'leg-bye']).toContain(outcome.extraType);
      expect(typeof outcome.isLegal).toBe('boolean');
      expect(typeof outcome.isWicket).toBe('boolean');
      if (outcome.isWicket) expect(outcome.isLegal).toBe(true);
      if (outcome.extraType === 'wide') expect(outcome.isLegal).toBe(false);
    }
  });

  it('produces all documented outcome types over a long run', () => {
    const seen = new Set();
    const rng = seededRng(42);
    for (let i = 0; i < 3000; i += 1) {
      const outcome = randomOutcome(rng);
      seen.add(outcome.isWicket ? 'wicket' : outcome.extraType !== 'none' ? outcome.extraType : `runs:${outcome.runs}`);
    }
    expect(seen).toContain('runs:0'); // dot balls
    expect(seen).toContain('runs:1');
    expect(seen).toContain('runs:4');
    expect(seen).toContain('runs:6');
    expect(seen).toContain('wide');
    expect(seen).toContain('no-ball');
    expect(seen).toContain('wicket');
  });

  it('has eleven players per squad', () => {
    expect(SQUADS.MUM).toHaveLength(11);
    expect(SQUADS.DEL).toHaveLength(11);
  });
});

describe('input hygiene and AI fallbacks', () => {
  it('sanitises chat input', () => {
    expect(sanitizeChatText('  <b>India</b>  will win!!  ')).toBe('bIndia/b will win!!');
    expect(sanitizeChatText('\u0000hello')).toBe('hello');
  });

  it('writes deterministic commentary without inventing names or shots', () => {
    const ball = { runs: 4, extras: 0, totalRuns: 4, isWicket: false, extraType: 'none' };
    const match = { score: 24, wickets: 1, legalBalls: 12 };
    expect(deterministicCommentary(ball, match)).toContain('4 runs');
    expect(deterministicCommentary(ball, match)).not.toMatch(/A\. Sharma|cover drive|straight drive/);
  });
});
