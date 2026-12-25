import { Chat } from '../models/Chat.js';
import { User } from '../models/User.js';
import { moderate } from '../ai/moderation.js';
import { checkRateLimit } from './rateLimitService.js';
import { AppError } from '../utils/AppError.js';
import { MODERATION } from '../utils/constants.js';

export const CHAT_LIMIT = 5;
export const CHAT_WINDOW_SECONDS = 10;

/** Strip control characters and HTML-ish markup before storage or display. */
export function sanitizeChatText(text) {
  return String(text || '')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .replace(/[<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
}

/**
 * Full pipeline: validate → distributed rate limit → AI moderation → persist.
 * Blocked messages are rejected with 422 and are never broadcast.
 */
export async function sendChat(matchId, user, rawText) {
  const text = sanitizeChatText(rawText);
  if (text.length < 1) throw AppError.badRequest('Message cannot be empty');

  // Tokens issued before display claims were added still work: resolve the
  // author from MongoDB instead of rejecting an otherwise valid session.
  const author = user.name
    ? user
    : await User.findById(user.id || user._id).select('name avatar').lean();
  if (!author) throw AppError.unauthorized('Please sign in to continue');

  const limit = await checkRateLimit('chat', String(user.id || user._id), CHAT_LIMIT, CHAT_WINDOW_SECONDS);
  if (!limit.allowed) {
    throw AppError.tooMany(`You can send ${CHAT_LIMIT} messages every ${CHAT_WINDOW_SECONDS} seconds`);
  }

  const decision = await moderate(text);
  if (!decision.accepted) {
    throw AppError.unprocessable(decision.reason || 'Message blocked by moderation', {
      moderation: decision.source,
    });
  }

  const message = await Chat.create({
    matchId,
    userId: user.id || user._id,
    authorName: author.name,
    avatar: author.avatar || null,
    text,
    moderationStatus: decision.source === 'gemini' ? MODERATION.ACCEPTED : MODERATION.PENDING,
  });

  return {
    id: message._id.toString(),
    matchId: message.matchId,
    userId: String(message.userId),
    authorName: message.authorName,
    avatar: message.avatar,
    text: message.text,
    timestamp: message.timestamp.toISOString(),
    moderationStatus: message.moderationStatus,
  };
}

export async function getRecentChat(matchId, limit = 40) {
  const rows = await Chat.find({ matchId })
    .sort({ timestamp: -1 })
    .limit(Math.min(Number(limit) || 40, 100))
    .lean();
  return rows.reverse().map((row) => ({
    id: row._id.toString(),
    matchId: row.matchId,
    userId: String(row.userId),
    authorName: row.authorName,
    avatar: row.avatar,
    text: row.text,
    timestamp: new Date(row.timestamp).toISOString(),
  }));
}
