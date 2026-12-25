import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/app.js';
import { connectDB, disconnectDB } from '../../src/config/db.js';
import { initRedis, closeRedis } from '../../src/config/redis.js';
import { ensureDemoMatch } from '../../src/services/matchService.js';

/**
 * These tests exercise the real stack and therefore need MongoDB and Redis.
 * Run with:  RUN_INTEGRATION=true npm test
 * Unit tests always run; this suite is opt-in for CI environments that provide
 * the two services (for example via docker run / service containers).
 */
const describeIntegration = process.env.RUN_INTEGRATION === 'true' ? describe : describe.skip;
const app = createApp();

let adminToken;
let fanToken;
let fanId;

async function signup(name, role) {
  const unique = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const email = `${name.toLowerCase().replace(/\s/g, '')}-${unique}@example.test`;
  const response = await request(app).post('/api/auth/signup').send({ name, email, password: 'password123' });
  expect(response.status).toBe(201);
  if (role === 'admin') {
    const { User } = await import('../../src/models/User.js');
    await User.updateOne({ email }, { $set: { role: 'admin' } });
    const login = await request(app).post('/api/auth/login').send({ email, password: 'password123' });
    return login.body;
  }
  return response.body;
}

describeIntegration('HTTP contract', () => {
  beforeAll(async () => {
    await connectDB();
    await initRedis();
    await ensureDemoMatch();
    const admin = await signup('Integration Admin', 'admin');
    const fan = await signup('Integration Fan');
    adminToken = admin.token;
    fanToken = fan.token;
    fanId = fan.user.id;
  });

  afterAll(async () => {
    await Promise.allSettled([closeRedis(), disconnectDB()]);
  });

  it('reports health', async () => {
    const response = await request(app).get('/api/health');
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: 'ok' });
  });

  it('rejects invalid signup and bad credentials', async () => {
    expect((await request(app).post('/api/auth/signup').send({ name: 'x' })).status).toBe(400);
    expect(
      (await request(app).post('/api/auth/login').send({ email: 'nobody@example.test', password: 'wrong' })).status,
    ).toBe(401);
  });

  it('keeps admin simulation protected', async () => {
    expect((await request(app).post('/api/matches/demo/simulate').send({ action: 'tick' })).status).toBe(401);
    const fan = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`)
      .send({ action: 'tick' });
    expect(fan.status).toBe(403);
    const admin = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'tick' });
    expect(admin.status).toBe(200);
  });

  it('persists balls with increasing sequences', async () => {
    const first = await request(app).get('/api/matches/demo/balls');
    expect(first.status).toBe(200);
    expect(Array.isArray(first.body.balls)).toBe(true);
    await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'tick' });
    const second = await request(app).get('/api/matches/demo/balls?since=0');
    const seqs = second.body.balls.map((ball) => ball.seq);
    expect(seqs).toEqual([...seqs].sort((a, b) => a - b));
    expect(new Set(seqs).size).toBe(seqs.length);
  });

  it('enforces one prediction per over and locks the active over', async () => {
    const match = (await request(app).get('/api/matches/demo')).body.match;
    const over = Math.floor(match.legalBalls / 6) + (match.legalBalls % 6 === 0 ? 1 : 2);
    const payload = { innings: match.innings, over, bucket: '6-10' };
    expect(
      (await request(app).post('/api/matches/demo/predictions').set('Authorization', `Bearer ${fanToken}`).send(payload)).status,
    ).toBe(201);
    expect(
      (await request(app).post('/api/matches/demo/predictions').set('Authorization', `Bearer ${fanToken}`).send(payload)).status,
    ).toBe(409);
    expect(
      (await request(app).post('/api/matches/demo/predictions').set('Authorization', `Bearer ${fanToken}`).send({ ...payload, over: over + 1 })).status,
    ).toBe(409);
    const mine = await request(app).get('/api/matches/demo/predictions/me').set('Authorization', `Bearer ${fanToken}`);
    expect(mine.body.predictions.length).toBeGreaterThan(0);
    expect(String(mine.body.predictions[0].userId)).toBe(fanId);
  });

  it('rate limits chat at five messages per ten seconds and blocks abuse with 422', async () => {
    for (let i = 0; i < 5; i += 1) {
      const response = await request(app)
        .post('/api/matches/demo/chat')
        .set('Authorization', `Bearer ${fanToken}`)
        .send({ text: `Go team ${i}` });
      expect(response.status).toBe(201);
    }
    expect(
      (await request(app).post('/api/matches/demo/chat').set('Authorization', `Bearer ${fanToken}`).send({ text: 'One more' })).status,
    ).toBe(429);
    const blocked = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ text: 'you are an idiot' });
    expect(blocked.status).toBe(422);
  });

  it('answers ask requests from stored data', async () => {
    const response = await request(app).post('/api/matches/demo/ask').send({ question: 'What is the current run rate?' });
    expect(response.status).toBe(200);
    expect(response.body.answer).toMatch(/run rate/i);
  });
});
