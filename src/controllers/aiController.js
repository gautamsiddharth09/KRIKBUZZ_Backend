import { asyncHandler } from '../utils/asyncHandler.js';
import { collectFacts, answerQuestion } from '../ai/ask.js';

/** Ask The Match: facts are calculated on the backend, never by the model. */
export const ask = asyncHandler(async (req, res) => {
  const facts = await collectFacts(req.params.id);
  const answer = await answerQuestion(req.body.question, facts);
  res.json({ answer });
});
