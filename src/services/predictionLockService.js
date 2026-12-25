/**
 * The over open for prediction is the next over, except exactly at an over
 * boundary where that boundary over is still open. Derived from legal balls so
 * every backend instance computes the same lock without shared memory.
 */
export function getPredictableOver(match) {
  const currentOver = Math.floor((match.legalBalls || 0) / 6) + 1;
  const ballsIntoOver = (match.legalBalls || 0) % 6;
  return ballsIntoOver === 0 ? currentOver : currentOver + 1;
}

export function isOverLocked(match, innings, over) {
  if (innings !== match.innings) return true;
  return over !== getPredictableOver(match);
}
