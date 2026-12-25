import { Match } from '../models/Match.js';
import { Ball } from '../models/Ball.js';
import { Commentary } from '../models/Commentary.js';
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

/**
 * Verified ball evidence for voice/text Ask answers. Every citation carries a
 * persisted `seq` so the UI can render a clickable [Ball #<seq>] chip that
 * scrolls directly to that delivery in the commentary feed.
 */
export async function collectAskContext(matchId, limit = 20) {
  const facts = await collectFacts(matchId);
  if (!facts) return { facts: null, balls: [] };
  const balls = await Ball.find({ matchId })
    .sort({ seq: -1 })
    .limit(limit)
    .lean();
  const notes = await Commentary.find({ matchId, seq: { $in: balls.map((ball) => ball.seq) } })
    .lean();
  const notesBySeq = new Map(notes.map((note) => [note.seq, note.text]));
  return {
    facts,
    balls: balls.reverse().map((ball) => ({
      seq: ball.seq,
      over: ball.over,
      ball: ball.ball,
      runs: ball.runs,
      totalRuns: ball.totalRuns,
      extraType: ball.extraType,
      isWicket: Boolean(ball.isWicket),
      wicketType: ball.wicketType || null,
      batsman: ball.batsman,
      bowler: ball.bowler,
      commentary: notesBySeq.get(ball.seq) || null,
    })),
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
  // Citation tokens contain seq numbers, which are verified separately against
  // the allowed ball evidence list; exclude them from statistic grounding.
  const withoutCitations = answer.replace(/\[Ball #\d+\]/gi, '');
  const allowed = new Set(
    JSON.stringify(facts)
      .match(/\d+(?:\.\d+)?/g)
      ?.flatMap((value) => value.split('.')) || [],
  );
  const used = withoutCitations.match(/\d+(?:\.\d+)?/g) || [];
  return used.every((value) => value.split('.').every((part) => allowed.has(part)));
}

export function toCitation(ball) {
  return {
    seq: Number(ball.seq),
    label: `[Ball #${ball.seq}]`,
    over: `${ball.over}.${ball.ball}`,
    totalRuns: Number(ball.totalRuns ?? ball.runs ?? 0),
    isWicket: Boolean(ball.isWicket),
    batsman: ball.batsman || null,
    text: ball.commentary || null,
  };
}

/** Pick the balls most relevant to the question (verified seqs only, max 3). */
export function selectCitations(question, facts, balls, max = 3) {
  if (!facts || !balls?.length) return [];
  const q = String(question || '').toLowerCase();
  let picked = [];
  if (/wicket|dismiss|out|bowler|bowling/.test(q)) picked = balls.filter((ball) => ball.isWicket);
  else if (/last over|previous over/.test(q)) picked = balls.filter((ball) => Number(ball.over) === Number(facts.lastOver?.over));
  else if (/six|four|boundary|big hit/.test(q)) picked = balls.filter((ball) => Number(ball.totalRuns) >= 4);
  else if (/top scorer|most runs|highest score/.test(q) && facts.topScorer) {
    picked = balls.filter((ball) => ball.batsman === facts.topScorer.name && Number(ball.runs) > 0);
  } else picked = balls;
  return picked.slice(0, max).map(toCitation);
}

function appendCitations(answer, citations) {
  if (!citations.length) return answer;
  const tokens = citations.map((citation) => citation.label).join(' ');
  return answer.includes('[Ball #') ? answer : `${answer} ${tokens}`;
}

/**
 * Answer strictly from stored match data and attach verified ball citations.
 * The model only receives verified statistics + ball evidence, and both its
 * numbers and its [Ball #<seq>] references are validated before publication.
 */
export async function answerQuestionWithCitations(question, facts, balls = []) {
  if (!facts) return { answer: 'No match data is available yet.', citations: [] };

  const deterministic = deterministicAnswer(question, facts);
  if (deterministic) {
    const citations = selectCitations(question, facts, balls);
    return { answer: appendCitations(deterministic, citations), citations };
  }

  if (!isGeminiConfigured()) return { answer: REFUSAL, citations: [] };

  const allowedSeqs = new Set(balls.map((ball) => Number(ball.seq)));
  const ballEvidence = balls
    .map((ball) =>
      `[Ball #${ball.seq}] over ${ball.over}.${ball.ball}: ${ball.totalRuns} runs` +
      `${ball.isWicket ? `, WICKET (${ball.wicketType || 'out'})` : ''}` +
      `${ball.batsman ? `, ${ball.batsman}` : ''}${ball.commentary ? ` — "${ball.commentary}"` : ''}`,
    )
    .join('\n');

  const prompt = [
    'Answer the cricket question in one or two sentences using ONLY these verified statistics and ball evidence.',
    'When referencing a specific delivery, cite it inline as [Ball #<seq>] using ONLY sequence numbers listed in the ball evidence.',
    'Do not invent numbers, names or events. If the answer is not contained in the statistics, reply exactly: "I cannot answer that from the available match data."',
    `Verified statistics (JSON): ${JSON.stringify(facts)}`,
    ballEvidence ? `Ball evidence:\n${ballEvidence}` : '',
    `Question: ${question}`,
  ]
    .filter(Boolean)
    .join('\n');

  const raw = await generateText(prompt, { maxOutputTokens: 180, category: 'ask' });
  if (!raw) return { answer: REFUSAL, citations: [] };
  let answer = raw.replace(/\s+/g, ' ').trim();
  if (/cannot answer that from the available match data/i.test(answer)) return { answer, citations: [] };
  if (!isGrounded(answer, facts)) return { answer: REFUSAL, citations: [] };

  // Strip any hallucinated citation so only persisted seqs become clickable.
  const citedSeqs = new Set();
  answer = answer.replace(/\[Ball #(\d+)\]/gi, (match, seq) => {
    const numeric = Number(seq);
    if (!allowedSeqs.has(numeric)) return '';
    citedSeqs.add(numeric);
    return `[Ball #${numeric}]`;
  });
  answer = answer.replace(/\s+/g, ' ').trim().slice(0, 420);

  const citations = citedSeqs.size
    ? balls.filter((ball) => citedSeqs.has(Number(ball.seq))).slice(0, 3).map(toCitation)
    : selectCitations(question, facts, balls);
  return { answer: appendCitations(answer, citations), citations };
}

/** Backward-compatible string answer for existing callers/tests. */
export async function answerQuestion(question, facts) {
  return (await answerQuestionWithCitations(question, facts, [])).answer;
}
