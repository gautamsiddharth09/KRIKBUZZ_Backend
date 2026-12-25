/**
 * 50-client native WebSocket load test.
 * Usage: with the backend running, `npm run test:load`.
 * Reports actual delivery latency — no claims are made without a measured run.
 */
import WebSocket from 'ws';

const URL = process.env.TEST_WS_URL || 'ws://127.0.0.1:5000';
const CLIENTS = Number(process.env.LOAD_CLIENTS || 50);
const DURATION_MS = Number(process.env.LOAD_DURATION_MS || 10000);
const START_SEQ = Number(process.env.LOAD_SINCE || 0);

const clients = [];
let connected = 0;
let errors = 0;
let balls = 0;
const latencies = [];

const started = Date.now();

await Promise.all(
  Array.from({ length: CLIENTS }, (_, index) =>
    new Promise((resolve) => {
      const ws = new WebSocket(`${URL}/ws?matchId=demo&since=${START_SEQ}`);
      const client = { ws, index, connectedAt: 0, firstBallAt: 0 };
      clients.push(client);

      ws.on('open', () => {
        connected += 1;
        client.connectedAt = Date.now();
        resolve();
      });
      ws.on('error', () => {
        errors += 1;
        resolve();
      });
      ws.on('message', (raw) => {
        let event;
        try {
          event = JSON.parse(raw.toString());
        } catch {
          return;
        }
        if (event.type !== 'ball' || event.replay) return;
        balls += 1;
        if (!client.firstBallAt) client.firstBallAt = Date.now();
        // publishedAt is stamped by the Redis fan-out publisher; timestamp is the
        // MongoDB delivery creation time. Both precede client receipt.
        const published = event.publishedAt || Date.parse(event.timestamp) || Date.now();
        latencies.push(Math.max(0, Date.now() - published));
      });
    }),
  ),
);

await new Promise((resolve) => setTimeout(resolve, DURATION_MS));

clients.forEach((client) => client.ws.close());
await new Promise((resolve) => setTimeout(resolve, 300));

const sorted = [...latencies].sort((a, b) => a - b);
const percentile = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);

console.log(
  JSON.stringify(
    {
      target: URL,
      clients: CLIENTS,
      connected,
      connectionFailures: CLIENTS - connected,
      errors,
      durationMs: DURATION_MS,
      liveBallsReceived: balls,
      latencyMs: {
        samples: sorted.length,
        p50: percentile(0.5),
        p95: percentile(0.95),
        p99: percentile(0.99),
        max: sorted.at(-1) || null,
      },
    },
    null,
    2,
  ),
);

process.exit(errors || connected < CLIENTS ? 1 : 0);
