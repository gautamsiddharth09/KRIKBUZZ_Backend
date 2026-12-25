import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import WebSocket from 'ws';
import { connectDB, disconnectDB } from '../../src/config/db.js';
import { initRedis, closeRedis, publisher } from '../../src/config/redis.js';
import { REDIS_CHANNELS, EVENTS } from '../../src/utils/constants.js';

const BASE = process.env.TEST_WS_URL || 'ws://127.0.0.1:5000';
const describeIntegration = process.env.RUN_INTEGRATION === 'true' ? describe : describe.skip;

function connect(since = 0, waitForReplay = false) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${BASE}/ws?matchId=demo&since=${since}`);
    const events = [];
    ws.on('message', (raw) => {
      const event = JSON.parse(raw.toString());
      events.push(event);
      if (waitForReplay && event.type === 'replay:complete') resolve({ ws, events });
    });
    ws.on('open', () => {
      if (!waitForReplay) resolve({ ws, events });
    });
    ws.on('error', reject);
  });
}

function publishBall(seq) {
  return publisher.publish(
    REDIS_CHANNELS.DOMAIN,
    JSON.stringify({
      type: EVENTS.BALL,
      matchId: 'demo',
      at: Date.now(),
      data: { type: EVENTS.BALL, matchId: 'demo', seq, runs: seq % 7, totalRuns: seq % 7 },
    }),
  );
}

describeIntegration('native /ws contract', () => {
  beforeAll(async () => {
    await connectDB();
    await initRedis();
  });

  afterAll(async () => {
    await Promise.allSettled([closeRedis(), disconnectDB()]);
  });

  it('fans a published ball out to two independent clients', async () => {
    const a = await connect(0);
    const b = await connect(0);
    const seq = 900000 + Math.floor(Math.random() * 1000);
    await publishBall(seq);
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(a.events.some((event) => event.type === EVENTS.BALL && event.seq === seq)).toBe(true);
    expect(b.events.some((event) => event.type === EVENTS.BALL && event.seq === seq)).toBe(true);
    a.ws.close();
    b.ws.close();
  });

  it('replays persisted balls in ascending sequence on reconnect', async () => {
    const client = await connect(0, true);
    const replay = client.events.filter((event) => event.type === EVENTS.BALL && event.replay);
    const seqs = replay.map((event) => event.seq);
    expect(seqs).toEqual([...seqs].sort((x, y) => x - y));
    expect(new Set(seqs).size).toBe(seqs.length);
    expect(client.events.some((event) => event.type === 'replay:complete')).toBe(true);
    client.ws.close();
  });
});
