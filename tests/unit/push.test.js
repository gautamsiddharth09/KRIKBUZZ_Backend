import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendNotification: vi.fn(async () => {}),
  setVapidDetails: vi.fn(),
  generateVAPIDKeys: vi.fn(() => ({ publicKey: 'pub-key', privateKey: 'priv-key' })),
  deliveryDocs: new Map(),
  subscriptions: [],
}));

// Keep generated test VAPID keys in memory rather than writing a dummy keypair
// into the backend working directory.
vi.mock('node:fs', () => ({ promises: { readFile: vi.fn(async () => { throw new Error('ENOENT'); }), writeFile: vi.fn(async () => {}) } }));

vi.mock('web-push', () => ({
  sendNotification: mocks.sendNotification,
  setVapidDetails: mocks.setVapidDetails,
  generateVAPIDKeys: mocks.generateVAPIDKeys,
}));

// In-memory stand-ins for the Mongo ledger and subscription collection.
vi.mock('../../src/models/PushDelivery.js', () => ({
  PushDelivery: {
    findOneAndUpdate: vi.fn(async ({ _id }, update) => {
      if (mocks.deliveryDocs.has(_id)) return { _id };
      mocks.deliveryDocs.set(_id, { _id, ...update.$setOnInsert });
      return null; // new: false returns null when the upsert inserted a row
    }),
    countDocuments: vi.fn(async () => mocks.deliveryDocs.size),
  },
}));

vi.mock('../../src/models/PushSubscription.js', () => ({
  PushSubscription: {
    findOneAndUpdate: vi.fn(async (filter, update) => {
      const doc = { ...update.$set };
      const index = mocks.subscriptions.findIndex((sub) => sub.endpoint === filter.endpoint);
      if (index >= 0) mocks.subscriptions[index] = doc;
      else mocks.subscriptions.push(doc);
      return doc;
    }),
    find: vi.fn(() => ({ lean: async () => mocks.subscriptions })),
    deleteOne: vi.fn(async ({ endpoint }) => {
      const index = mocks.subscriptions.findIndex((sub) => sub.endpoint === endpoint);
      if (index >= 0) mocks.subscriptions.splice(index, 1);
    }),
    countDocuments: vi.fn(async () => mocks.subscriptions.length),
  },
}));

import { ensureVapid, sendWicketPush, savePushSubscription, buildWicketPayload } from '../../src/services/pushService.js';

const wicketBall = {
  matchId: 'demo',
  seq: 123,
  over: 4,
  ball: 2,
  isWicket: true,
  wicketType: 'bowled',
  batsman: 'R. Iyer',
  bowler: 'K. Yadav',
};

beforeEach(() => {
  mocks.deliveryDocs.clear();
  mocks.subscriptions.length = 0;
  vi.clearAllMocks();
});

describe('VAPID wicket push', () => {
  it('provides a stable public key across repeated requests', async () => {
    const first = await ensureVapid();
    const second = await ensureVapid();
    expect(first.publicKey).toBe('pub-key');
    expect(second).toEqual(first);
    expect(mocks.setVapidDetails).toHaveBeenCalledTimes(1);
  });

  it('builds a tagged wicket payload with the cited ball seq', () => {
    const payload = buildWicketPayload(wicketBall);
    expect(payload.title).toContain('R. Iyer');
    expect(payload.tag).toBe('krikbuzz-wicket-demo-123');
    expect(payload.data).toMatchObject({ matchId: 'demo', seq: 123, url: '/match/demo?ball=123' });
  });

  it('delivers once per (matchId, seq) and dedupes reconnect replays', async () => {
    await savePushSubscription({
      matchId: 'demo',
      subscription: {
        endpoint: 'https://push.example/sub/1',
        keys: { p256dh: 'p256dh-key-long-enough', auth: 'auth-key-long-enough' },
      },
    });

    const first = await sendWicketPush(wicketBall);
    const replay = await sendWicketPush({ ...wicketBall });
    const otherMatch = await sendWicketPush({ ...wicketBall, matchId: 'other' });

    expect(first).toEqual({ sent: 1, deduped: false });
    expect(replay).toEqual({ sent: 0, deduped: true });
    expect(otherMatch).toEqual({ sent: 1, deduped: false });
    expect(mocks.sendNotification).toHaveBeenCalledTimes(2);
    expect(JSON.parse(mocks.sendNotification.mock.calls[0][1])).toMatchObject({ tag: 'krikbuzz-wicket-demo-123' });
  });

  it('ignores non-wicket deliveries without claiming a ledger row', async () => {
    expect(await sendWicketPush({ ...wicketBall, isWicket: false })).toEqual({ sent: 0, deduped: false });
    expect(mocks.deliveryDocs.size).toBe(0);
  });
});
