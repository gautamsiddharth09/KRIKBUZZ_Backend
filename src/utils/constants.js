export const ROLES = Object.freeze({ FAN: 'fan', ADMIN: 'admin' });

export const PREDICTION_BUCKETS = Object.freeze(['0-5', '6-10', '11+']);

export const BUCKET_INDEX = Object.freeze({ '0-5': 0, '6-10': 1, '11+': 2 });

export const POINTS = Object.freeze({ EXACT: 10, ADJACENT: 3, WRONG: 0 });

export const EVENTS = Object.freeze({
  BALL: 'ball',
  COMMENTARY: 'commentary',
  CHAT: 'chat',
  SCORE: 'score',
  PREDICTION_LOCKED: 'prediction:locked',
  LEADERBOARD: 'leaderboard',
  PRESENCE: 'presence',
  CONNECTION: 'connection:status',
});

export const REDIS_CHANNELS = Object.freeze({
  DOMAIN: 'krikbuzz:events',
  RATE_LIMIT: 'krikbuzz:ratelimit',
  LOCK: 'krikbuzz:lock',
  CACHE: 'krikbuzz:cache',
});

export const DEFAULT_MATCH_ID = 'demo';

export const MODERATION = Object.freeze({
  ACCEPTED: 'accepted',
  REJECTED: 'rejected',
  PENDING: 'pending',
});

export const commentaryGrades = Object.freeze({
  0: { label: 'Dot ball', color: 'slate' },
  1: { label: 'Single', color: 'blue' },
  2: { label: 'Double', color: 'blue' },
  3: { label: 'Triple', color: 'blue' },
  4: { label: 'FOUR', color: 'lime' },
  5: { label: 'FIVE', color: 'blue' },
  6: { label: 'SIX', color: 'violet' },
});
