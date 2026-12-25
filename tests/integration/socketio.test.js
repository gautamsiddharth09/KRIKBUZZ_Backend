import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { io } from 'socket.io-client';
import { connectDB, disconnectDB } from '../../src/config/db.js';
import { initRedis, closeRedis } from '../../src/config/redis.js';
import { User } from '../../src/models/User.js';
import { EVENTS } from '../../src/utils/constants.js';

const BASE = process.env.TEST_HTTP_URL || 'http://127.0.0.1:5000';
const describeIntegration = process.env.RUN_INTEGRATION === 'true' ? describe : describe.skip;

let adminToken;

async function simulateTick() {
  const response = await fetch(`${BASE}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
    body: JSON.stringify({ action: 'tick' }),
  });
  expect(response.status).toBe(200);
}

describeIntegration('Socket.IO race-safe replay', () => {
  beforeAll(async () => {
    await connectDB();
    await initRedis();
    const email = `socketio-admin-${Date.now()}@example.test`;
    const signup = await fetch(`${BASE}/api/auth/signup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Socket Admin', email, password: 'password123' }),
    });
    expect(signup.status).toBe(201);
    await User.updateOne({ email }, { $set: { role: 'admin' } });
    const login = await fetch(`${BASE}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'password123' }),
    });
    adminToken = (await login.json()).token;
    expect(adminToken).toBeTruthy();
  });

  afterAll(async () => {
    await Promise.allSettled([closeRedis(), disconnectDB()]);
  });

  it('delivers persisted replay and concurrent live balls in order without duplicates', async () => {
    const socket = io(BASE, { transports: ['websocket'], reconnection: false });
    const beforeAck = [];
    const afterAck = [];
    let gotAck = false;
    socket.on(EVENTS.BALL, (ball) => (gotAck ? afterAck : beforeAck).push(ball));

    const subscribed = new Promise((resolve, reject) => {
      socket.on('subscribed', (payload) => {
        gotAck = true;
        resolve(payload);
      });
      socket.on('connect_error', reject);
    });

    // Subscribe while the simulator is broadcasting new balls so live events
    // overlap with the persisted MongoDB replay and must be buffered/deduped.
    socket.emit('subscribe', { matchId: 'demo', since: 0 });
    const [ack] = await Promise.all([subscribed, simulateTick(), simulateTick(), simulateTick()]);
    await new Promise((resolve) => setTimeout(resolve, 300));

    const before = beforeAck.map((ball) => Number(ball.seq));
    const all = [...before, ...afterAck.map((ball) => Number(ball.seq))];
    expect(ack.matchId).toBe('demo');
    expect(ack.replayed).toBeGreaterThan(0);
    expect(Math.max(...before)).toBe(ack.lastSeq);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toEqual([...all].sort((a, b) => a - b));
    socket.disconnect();
  });
});
