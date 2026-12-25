import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ai/gemini.js', () => ({
  isGeminiConfigured: vi.fn(),
  generateText: vi.fn(),
}));

import { moderate } from '../../src/ai/moderation.js';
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
  batters: [],
  bowlers: [],
};

beforeEach(() => {
  vi.clearAllMocks();
  isGeminiConfigured.mockReturnValue(true);
});

describe('moderation', () => {
  it('blocks abusive content through the local filter without calling the model', async () => {
    const result = await moderate('you are an idiot');
    expect(result.accepted).toBe(false);
    expect(result.source).toBe('local');
    expect(generateText).not.toHaveBeenCalled();
  });

  it('accepts ordinary cricket chat through Gemini', async () => {
    generateText.mockResolvedValue('{"accepted": true, "reason": ""}');
    const result = await moderate('India will win this match!');
    expect(result.accepted).toBe(true);
    expect(result.source).toBe('gemini');
    expect(generateText).toHaveBeenCalledOnce();
  });

  it('returns 422-worthy rejection for abusive Gemini decisions', async () => {
    generateText.mockResolvedValue('{"accepted": false, "reason": "Abusive language"}');
    const result = await moderate('You are rubbish');
    expect(result.accepted).toBe(false);
    expect(result.reason).toBe('Abusive language');
    expect(result.source).toBe('gemini');
  });

  it('falls back to the local filter when the moderation provider is unavailable', async () => {
    generateText.mockResolvedValue(null);
    const clean = await moderate('Hello cricket fans');
    expect(clean.accepted).toBe(true);
    expect(clean.source).toBe('local-fallback');
  });

  it('uses the documented local fallback when no AI key is configured', async () => {
    isGeminiConfigured.mockReturnValue(false);
    const result = await moderate('India will win this match!');
    expect(result.accepted).toBe(true);
    expect(result.source).toBe('local-fallback');
    expect(generateText).not.toHaveBeenCalled();
  });
});

describe('grounded Ask The Match', () => {
  it('answers the documented questions from verified facts', async () => {
    expect(await answerQuestion('Who is the top scorer?', facts)).toContain('A. Sharma');
    expect(await answerQuestion('How many wickets have fallen?', facts)).toContain('2 wickets');
    expect(await answerQuestion('What is the current run rate?', facts)).toContain('9.6');
    expect(await answerQuestion('How many runs in the last over?', facts)).toContain('11 runs');
    expect(await answerQuestion('Who has taken the most wickets?', facts)).toContain('K. Yadav');
  });

  it('refuses questions that are not backed by stored data', async () => {
    generateText.mockResolvedValue('I cannot answer that from the available match data.');
    const answer = await answerQuestion('Who will win the 2030 World Cup?', facts);
    expect(answer).toMatch(/cannot answer|only answer questions backed by the stored match data/i);
  });

  it('handles a missing match gracefully', async () => {
    expect(await answerQuestion('Who is the top scorer?', null)).toMatch(/No match data/);
  });
});
