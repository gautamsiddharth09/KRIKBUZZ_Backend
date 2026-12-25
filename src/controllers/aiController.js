import { asyncHandler } from '../utils/asyncHandler.js';
import { collectAskContext, answerQuestionWithCitations } from '../ai/ask.js';

/** Ask The Match: facts and ball citations come from storage, never from the model. */
export const ask = asyncHandler(async (req, res) => {
  const { facts, balls } = await collectAskContext(req.params.id);
  const result = await answerQuestionWithCitations(req.body.question, facts, balls);
  res.json(result);
});
