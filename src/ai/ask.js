import { Match } from '../models/Match.js';
import { Ball } from '../models/Ball.js';
import { generateText, isGeminiConfigured } from './gemini.js';
import { oversLabel, requiredRunRate } from '../services/ballService.js';

/** Deterministically calculate every statistic the assistant is allowed to know. */
export async function collectFacts(matchId) {
  const match = await Match.findOne({ matchId }).lean();
  if (!match) return null;

  const lastCompletedOver = Math.floor(match.legalBalls / 6);
  const lastOverBalls = lastCompletedOver
    ? await Ball.find({ matchId, innings: match.innings, over: lastCompletedOver }).lean()
    : [];

  const batters = [...(match.batters || [])].sort((a, b) => b.runs - a.runs || a.balls - b.balls);
  const bowlers = [...(match.bowlers || [])].sort((a, b) => b.wickets - a.wickets || a.runs - b.runs);

  return {
    matchId,
    status: match.status,
    innings: match.innings,
    teams: { a: match.teams.a.name, b: match.teams.b.name },
    battingTeam: match.teams[match.battingTeam]?.name,
    score: match.score,
    wickets: match.wickets,
    overs: oversLabel(match.legalBalls),
    legalBalls: match.legalBalls,
    runRate: match.runRate,
    target: match.target,
    requiredRunRate: requiredRunRate(match.target, match.score, match.legalBalls),
    topScorer: batters[0] ? { name: batters[0].name, runs: batters[0].runs, balls: batters[0].balls } : null,
    mostWickets: bowlers[0] ? { name: bowlers[0].name, wickets: bowlers[0].wickets } : null,
    lastOver: { over: lastCompletedOver, runs: lastOverBalls.reduce((sum, b) => sum + b.totalRuns, 0) },
    batters,
    bowlers,
  };
}

const REFUSAL =
  'I can only answer questions backed by the stored match data — for example the top scorer, wickets, run rate, last over, total runs, target or bowling figures.';

/** Deterministic answers for the documented question set; no model required. */
function deterministicAnswer(question, facts) {
  const q = question.toLowerCase();

  if (/top scorer|highest score|most runs|top batsman/.test(q)) {
    if (!facts.topScorer || facts.topScorer.runs === 0) return 'No batter has scored a run yet in this innings.';
    return `${facts.topScorer.name} is the top scorer with ${facts.topScorer.runs} runs from ${facts.topScorer.balls} balls.`;
  }
  if (/how many wickets|wickets have fallen|wickets down|wickets fallen/.test(q)) {
    return `${facts.wickets} wicket${facts.wickets === 1 ? '' : 's'} have fallen.`;
  }
  if (/run rate|strike rate of the innings/.test(q)) {
    return `The current run rate is ${facts.runRate} runs per over after ${facts.overs} overs.`;
  }
  if (/last over|previous over/.test(q)) {
    if (!facts.lastOver.over) return 'The first over is still in progress, so there is no completed last over yet.';
    return `${facts.lastOver.runs} run${facts.lastOver.runs === 1 ? '' : 's'} were scored in over ${facts.lastOver.over}.`;
  }
  if (/most wickets|top bowler|best bowler|taken the most wickets/.test(q)) {
    if (!facts.mostWickets || facts.mostWickets.wickets === 0) return 'No bowler has taken a wicket yet.';
    return `${facts.mostWickets.name} has taken the most wickets with ${facts.mostWickets.wickets}.`;
  }
  if (/total runs|current score|how many runs|score\?/.test(q)) {
    return `${facts.score} runs for ${facts.wickets} wickets after ${facts.overs} overs.`;
  }
  if (/target|need to win|required rate/.test(q)) {
    if (!facts.target) return 'There is no target yet; the first innings is in progress.';
    return `The target is ${facts.target}. The required run rate is ${facts.requiredRunRate} runs per over.`;
  }
  return null;
}

/** Reject a model answer that introduces numbers absent from verified facts. */
function isGrounded(answer, facts) {
  const allowed = new Set(
    JSON.stringify(facts)
      .match(/\d+(?:\.\d+)?/g)
      ?.flatMap((value) => value.split('.')) || [],
  );
  const used = answer.match(/\d+(?:\.\d+)?/g) || [];
  return used.every((value) => value.split('.').every((part) => allowed.has(part)));
}

/**
 * Answer strictly from stored match data. The model only receives verified
 * statistics and its output is validated; unsupported questions are refused.
 */
export async function answerQuestion(question, facts) {
  if (!facts) return 'No match data is available yet.';
  const deterministic = deterministicAnswer(question, facts);
  if (deterministic) return deterministic;

  if (!isGeminiConfigured()) return REFUSAL;

  const prompt = [
    'Answer the cricket question in one or two sentences using ONLY these verified statistics.',
    'Do not invent numbers, names or events. If the answer is not contained in the statistics, reply exactly: "I cannot answer that from the available match data."',
    `Verified statistics (JSON): ${JSON.stringify(facts)}`,
    `Question: ${question}`,
  ].join('\n');

  const raw = await generateText(prompt, { maxOutputTokens: 140, category: 'ask' });
  if (!raw) return REFUSAL;
  const answer = raw.replace(/\s+/g, ' ').trim();
  if (/cannot answer that from the available match data/i.test(answer)) return answer;
  if (!isGrounded(answer, facts)) return REFUSAL;
  return answer.slice(0, 400);
}
