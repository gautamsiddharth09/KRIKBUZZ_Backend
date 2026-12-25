import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ai/gemini.js', () => ({
  isGeminiConfigured: vi.fn(),
  generateText: vi.fn(),
}));

import { answerQuestion } from '../../src/ai/ask.js';
import { generateText, isGeminiConfigured } from '../../src/ai/gemini.js';

const facts = {
  matchId: 'demo',
  status: 'live',
  innings: 1,
  teams: { a: 'Mumbai Mavericks', b: 'Delhi Dynamos' },
  battingTeam: 'Mumbai Mavericks',
  score: 48,
  wickets: 2,
  overs: '5.0',
  legalBalls: 30,
  runRate: 9.6,
  target: null,
  requiredRunRate: null,
  topScorer: { name: 'A. Sharma', runs: 22, balls: 14 },
  mostWickets: { name: 'K. Yadav', wickets: 1 },
  lastOver: { over: 5, runs: 11 },
  batters: [{ name: 'A. Sharma', runs: 22, balls: 14, out: false }],
  bowlers: [{ name: 'K. Yadav', runs: 18, balls: 12, wickets: 1 }],
};

beforeEach(() => {
  vi.clearAllMocks();
  isGeminiConfigured.mockReturnValue(true);
});

describe('Ask The Match grounding', () => {
  it('answers documented questions without calling the model', async () => {
    const answer = await answerQuestion('Who is the top scorer?', facts);

    expect(answer).toBe('A. Sharma is the top scorer with 22 runs from 14 balls.');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('accepts a model answer whose numbers all come from verified facts', async () => {
    generateText.mockResolvedValue('A. Sharma has 22 runs from 14 balls.');

    const answer = await answerQuestion('How is A. Sharma batting?', facts);

    expect(answer).toBe('A. Sharma has 22 runs from 14 balls.');
    expect(generateText).toHaveBeenCalledOnce();
    expect(JSON.stringify(generateText.mock.calls[0][0])).toContain('Verified statistics');
  });

  it('rejects a model answer that invents a statistic', async () => {
    generateText.mockResolvedValue('A. Sharma has scored 77 runs from 14 balls.');

    const answer = await answerQuestion('How is A. Sharma batting?', facts);

    expect(answer).toMatch(/only answer questions backed by the stored match data/i);
    expect(answer).not.toContain('77');
  });

  it('rejects a model answer that invents a fraction', async () => {
    generateText.mockResolvedValue('The required rate was 12.75 runs per over.');

    const answer = await answerQuestion('How did the projected rate compare with the actual rate?', facts);

    expect(answer).toMatch(/only answer questions backed by the stored match data/i);
    expect(answer).not.toContain('12.75');
  });

  it('preserves an explicit model refusal', async () => {
    const refusal = 'I cannot answer that from the available match data.';
    generateText.mockResolvedValue(refusal);

    expect(await answerQuestion('Who will win the 2030 World Cup?', facts)).toBe(refusal);
  });

  it('uses the documented refusal when no model key is configured', async () => {
    isGeminiConfigured.mockReturnValue(false);

    const answer = await answerQuestion('Who will win the 2030 World Cup?', facts);

    expect(answer).toMatch(/only answer questions backed by the stored match data/i);
    expect(generateText).not.toHaveBeenCalled();
  });
});
