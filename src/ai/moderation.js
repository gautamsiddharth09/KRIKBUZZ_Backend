import { generateText, isGeminiConfigured } from './gemini.js';
import { logger } from '../config/logger.js';

const BLOCKLIST = [
  'fuck', 'shit', 'bastard', 'idiot', 'moron', 'stupid', 'hate you', 'kill yourself',
  'racist', 'slur', 'asshole', 'dumbass',
];

/**
 * Fail-safe moderation with a documented safe fallback.
 *
 * - Local blocklist always runs first, so explicit abuse is rejected with 422
 *   even before any network call.
 * - No API key configured: the deterministic local filter is the primary check.
 * - Provider configured but unavailable/rate-limited/malformed: apply the same
 *   documented local filter as a safe fallback instead of taking chat offline.
 *   Abusive content is still rejected with HTTP 422; clean messages are stored
 *   with `moderationStatus: 'pending'` for later review.
 */
export async function moderate(text) {
  const lowered = text.toLowerCase();
  const localHit = BLOCKLIST.find((word) => lowered.includes(word));
  if (localHit) return { accepted: false, reason: 'Please keep the chat friendly and respectful.', source: 'local' };

  if (!isGeminiConfigured()) return { accepted: true, source: 'local-fallback' };

  const prompt = [
    'You moderate a cricket fan chat. Decide if the message is abusive, hateful, threatening or spam.',
    'Reply with strict JSON only: {"accepted": true|false, "reason": "short reason or empty string"}.',
    `Message: ${JSON.stringify(text)}`,
  ].join('\n');

  const raw = await generateText(prompt, { maxOutputTokens: 80, category: 'moderation' });
  if (!raw) {
    logger.warn('AI moderation unavailable; using local blocklist fallback');
    return { accepted: true, source: 'local-fallback' };
  }

  try {
    const json = raw.replace(/^```(?:json)?|```$/g, '').trim();
    const decision = JSON.parse(json);
    if (typeof decision.accepted !== 'boolean') throw new Error('Malformed moderation response');
    return {
      accepted: decision.accepted,
      reason: decision.accepted ? null : String(decision.reason || 'Message blocked by moderation.').slice(0, 160),
      source: 'gemini',
    };
  } catch {
    logger.warn('AI moderation returned invalid JSON; using local blocklist fallback');
    return { accepted: true, source: 'local-fallback' };
  }
}
