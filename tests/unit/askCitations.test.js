import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/ai/gemini.js', () => ({
  isGeminiConfigured: vi.fn(),
  generateText: vi.fn(),
}));

import { answerQuestionWithCitations, selectCitations } from '../../src/ai/ask.js';
import { generateText, isGeminiConfigured } from '../../src/ai/gemini.js';

const facts = {
  matchId: 'demo',
  status: 'live',
  score: 48,
  wickets: 2,
  overs: '5.0',
  legalBalls: 30,
  runRate: 9.6,
  topScorer: { name: 'A. Sharma', runs: 22, balls: 14 },
  lastOver: { over: 5, runs: 11 },
};

const balls = [
  { seq: 29, over: 5, ball: 1, runs: 6, totalRuns: 6, isWicket: false, batsman: 'A. Sharma', commentary: 'Into the stands!' },
  { seq: 30, over: 5, ball: 2, runs: 0, totalRuns: 0, isWicket: true, wicketType: 'bowled', batsman: 'R. Iyer', commentary: 'Cleaned up!' },
];

beforeEach(() => {
  vi.clearAllMocks();
  isGeminiConfigured.mockReturnValue(true);
});

describe('Ask The Match ball citations', () => {
  it('attaches verified [Ball #seq] citations to deterministic answers', async () => {
    const result = await answerQuestionWithCitations('How many wickets have fallen?', facts, balls);
    expect(result.answer).toContain('[Ball #30]');
    expect(result.citations.map((citation) => citation.seq)).toEqual([30]);
    expect(generateText).not.toHaveBeenCalled();
  });

  it('strips hallucinated seq references and keeps only persisted deliveries', async () => {
    generateText.mockResolvedValue('A. Sharma hit a six [Ball #29] and another [Ball #999].');
    const result = await answerQuestionWithCitations('Tell me about the sixes', facts, balls);
    expect(result.answer).not.toContain('#999');
    expect(result.citations.map((citation) => citation.seq)).toEqual([29]);
  });

  it('never cites balls for a refused answer', async () => {
    generateText.mockResolvedValue('I cannot answer that from the available match data.');
    const result = await answerQuestionWithCitations('Who will win in 2030?', facts, balls);
    expect(result.answer).toBe('I cannot answer that from the available match data.');
    expect(result.citations).toEqual([]);
  });

  it('selects at most three relevant verified balls', () => {
    const citations = selectCitations('Who hit a four or six?', facts, balls, 3);
    expect(citations).toHaveLength(1);
    expect(citations[0]).toMatchObject({ seq: 29, label: '[Ball #29]', over: '5.1', isWicket: false });
  });
});
