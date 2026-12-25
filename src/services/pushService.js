import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
// `web-push` is CommonJS with named exports detected by Node's ESM loader;
// it does not provide a default export.
import * as webpush from 'web-push';
import { z } from 'zod';
import { env } from '../config/env.js';
import { logger } from '../config/logger.js';
import { DEFAULT_MATCH_ID } from '../utils/constants.js';
import { PushSubscription } from '../models/PushSubscription.js';
import { PushDelivery } from '../models/PushDelivery.js';

const KEY_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '.vapid-keys.json');
const subscriptionSchema = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(10).max(300), auth: z.string().min(10).max(300) }),
});

let configured = false;
let activeVapid = null;
// In-memory fallbacks keep demo push functional even if MongoDB is temporarily
// unavailable; the unique Mongo _id still governs dedupe whenever DB is up.
const memorySubscriptions = new Map();
const memoryDeliveries = new Set();

/**
 * Resolve VAPID keys from env, then a local gitignored keypair, then generate
 * a demo keypair. Generating on demand makes the push stack demo-ready without
 * forcing manual key setup, while explicit env keys remain authoritative.
 */
export async function ensureVapid() {
  if (configured && activeVapid) return activeVapid;
  let publicKey = env.VAPID_PUBLIC_KEY;
  let privateKey = env.VAPID_PRIVATE_KEY;

  if (!publicKey || !privateKey) {
    try {
      const parsed = JSON.parse(await fs.readFile(KEY_FILE, 'utf8'));
      publicKey = publicKey || parsed.publicKey;
      privateKey = privateKey || parsed.privateKey;
    } catch {
      // No persisted key file yet — generate below.
    }
  }

  if (!publicKey || !privateKey) {
    const keys = webpush.generateVAPIDKeys();
    publicKey = keys.publicKey;
    privateKey = keys.privateKey;
    try {
      await fs.writeFile(KEY_FILE, JSON.stringify(keys, null, 2), { mode: 0o600 });
    } catch (error) {
      logger.warn('Could not persist generated VAPID keys; using in-memory keypair', { message: error.message });
    }
    logger.info('Generated demo VAPID keypair for wicket push');
  }

  webpush.setVapidDetails(env.VAPID_SUBJECT, publicKey, privateKey);
  activeVapid = { publicKey, privateKey, subject: env.VAPID_SUBJECT };
  configured = true;
  return activeVapid;
}

export async function savePushSubscription({ subscription, matchId = DEFAULT_MATCH_ID }) {
  const parsed = subscriptionSchema.safeParse(subscription);
  if (!parsed.success) return { ok: false, error: 'Invalid push subscription' };
  const { endpoint, keys } = parsed.data;
  const doc = { endpoint, keys, matchId: String(matchId) || DEFAULT_MATCH_ID };

  try {
    await PushSubscription.findOneAndUpdate(
      { endpoint },
      { $set: doc },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    );
  } catch (error) {
    logger.warn('Push subscription DB write failed; keeping in-memory fallback', { message: error.message });
    memorySubscriptions.set(endpoint, doc);
  }
  return { ok: true, endpoint };
}

export async function removePushSubscription(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint) return false;
  memorySubscriptions.delete(endpoint);
  try {
    await PushSubscription.deleteOne({ endpoint });
  } catch (error) {
    logger.warn('Push subscription removal failed', { message: error.message });
  }
  return true;
}

/**
 * Atomic claim for (matchId, seq). Returns true only for the first caller, so
 * reconnects, replays and multiple backend instances never spam duplicate pushes.
 */
async function claimWicketDelivery(matchId, seq) {
  const id = `${matchId}:${seq}`;
  try {
    // `new: false` returns null when $setOnInsert actually created the row.
    const existing = await PushDelivery.findOneAndUpdate(
      { _id: id },
      { $setOnInsert: { matchId, seq, sentAt: new Date() } },
      { upsert: true, new: false },
    );
    return !existing;
  } catch (error) {
    logger.warn('Push delivery claim DB failed; using local dedupe', { message: error.message });
    if (memoryDeliveries.has(id)) return false;
    memoryDeliveries.add(id);
    return true;
  }
}

async function loadSubscriptions(matchId) {
  try {
    return await PushSubscription.find({ matchId }).lean();
  } catch {
    return [...memorySubscriptions.values()].filter((sub) => sub.matchId === matchId);
  }
}

/** Build the wicket notification payload from verified delivery fields only. */
export function buildWicketPayload(ball) {
  const matchId = ball.matchId || DEFAULT_MATCH_ID;
  const seq = Number(ball.seq);
  const label = ball.wicketType ? `${ball.wicketType}` : 'Wicket';
  return {
    title: `Wicket! ${ball.batsman || 'Batter'} out`,
    body: `Over ${ball.over}.${ball.ball} · ${label} · ${ball.bowler || 'Bowler'} to ${ball.batsman || 'batter'} · Ball #${seq}`,
    icon: '/icons/icon.svg',
    tag: `krikbuzz-wicket-${matchId}-${seq}`,
    data: { matchId, seq, url: `/match/${matchId}?ball=${seq}` },
  };
}

/** Deliver a wicket push to every subscribed browser; never throws. */
export async function sendWicketPush(ball) {
  if (!ball?.isWicket || !Number.isFinite(Number(ball.seq))) return { sent: 0, deduped: false };
  const matchId = ball.matchId || DEFAULT_MATCH_ID;
  const seq = Number(ball.seq);

  if (!(await claimWicketDelivery(matchId, seq))) {
    logger.debug('Wicket push deduped', { matchId, seq });
    return { sent: 0, deduped: true };
  }

  try {
    await ensureVapid();
  } catch (error) {
    logger.warn('VAPID setup failed; skipping push', { message: error.message });
    return { sent: 0, deduped: false };
  }

  const subscriptions = await loadSubscriptions(matchId);
  if (!subscriptions.length) return { sent: 0, deduped: false };

  const payload = JSON.stringify(buildWicketPayload(ball));
  const results = await Promise.allSettled(
    subscriptions.map(async (sub) => {
      try {
        await webpush.sendNotification(
          { endpoint: sub.endpoint, keys: sub.keys },
          payload,
          { TTL: 3600, urgency: 'high' },
        );
        return true;
      } catch (error) {
        // 404/410 means the browser subscription expired: prune it so future
        // deliveries stay fast and error-free.
        if (error.statusCode === 404 || error.statusCode === 410) {
          await removePushSubscription(sub.endpoint);
        } else {
          logger.warn('Wicket push failed', { endpoint: sub.endpoint, message: error.message });
        }
        return false;
      }
    }),
  );

  const sent = results.filter((result) => result.status === 'fulfilled' && result.value).length;
  logger.info('Wicket push dispatched', { matchId, seq, sent, subscribers: subscriptions.length });
  return { sent, deduped: false };
}

/**
 * Non-blocking entry point for the simulator: intentionally NOT awaited so a
 * slow push provider can never delay the < 1s ball fan-out.
 */
export function queueWicketPush(ball) {
  Promise.resolve()
    .then(() => sendWicketPush(ball))
    .catch((error) => logger.warn('Background wicket push error', { message: error.message }));
}

export async function getPushStats() {
  let subscriptions = memorySubscriptions.size;
  try {
    subscriptions = await PushSubscription.countDocuments();
  } catch {
    // in-memory fallback count already set
  }
  return { subscriptions, vapidConfigured: configured };
}
