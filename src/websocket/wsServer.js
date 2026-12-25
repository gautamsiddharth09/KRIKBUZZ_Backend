import { WebSocketServer } from 'ws';
import { subscriber, isRedisReady } from '../config/redis.js';
import { REDIS_CHANNELS, EVENTS, DEFAULT_MATCH_ID } from '../utils/constants.js';
import { getBallsSince, getCommentarySince } from '../services/matchService.js';
import { logger } from '../config/logger.js';

/**
 * Native WebSocket contract: /ws?matchId=demo&since=<seq>
 *
 * Race-safe connection sequence:
 *  1. Join the local match room and start buffering incoming live events.
 *  2. Read persisted balls with seq > since from MongoDB, in ascending order.
 *  3. Send replay events first and advance lastSeq.
 *  4. Drop buffered events already covered by replay, sort the rest by seq and send them.
 *  5. Mark the client ready; future events go out immediately.
 */
const rooms = new Map();

function roomFor(matchId) {
  if (!rooms.has(matchId)) rooms.set(matchId, new Set());
  return rooms.get(matchId);
}

function send(client, payload) {
  if (client.ws.readyState !== 1) return;
  try {
    client.ws.send(JSON.stringify(payload));
  } catch (error) {
    logger.warn('WebSocket send failed', { message: error.message });
  }
}

function deliver(client, event) {
  send(client, event);
  if (Number(event.seq) > client.lastSeq) client.lastSeq = Number(event.seq);
}

export function setupNativeWebSocket(server) {
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (request, socket, head) => {
    const url = new URL(request.url || '/', 'http://localhost');
    // Socket.IO owns /socket.io; only claim /ws.
    if (url.pathname !== '/ws') return;
    const query = Object.fromEntries(url.searchParams.entries());
    wss.handleUpgrade(request, socket, head, (ws) => wss.emit('connection', ws, query));
  });

  wss.on('connection', async (ws, query) => {
    const matchId = String(query.matchId || DEFAULT_MATCH_ID);
    const since = Number(query.since) || 0;
    const client = { ws, matchId, lastSeq: since, replaying: true, buffer: [] };
    roomFor(matchId).add(client);
    send(client, { type: 'connected', matchId, since, at: Date.now() });

    try {
      const balls = await getBallsSince(matchId, since, 500);
      for (const ball of balls) deliver(client, { ...ball, type: EVENTS.BALL, replay: true });

      // Commentary replays alongside balls so the external /ws contract has the
      // same catch-up parity as Socket.IO; clients dedupe by (matchId, seq).
      const notes = await getCommentarySince(matchId, since, 500);
      for (const note of notes) {
        send(client, {
          type: EVENTS.COMMENTARY,
          matchId,
          seq: note.seq,
          text: note.text,
          source: note.status === 'failed' ? 'deterministic-fallback' : 'gemini',
          generatedAt: note.generatedAt instanceof Date ? note.generatedAt.toISOString() : note.generatedAt,
          replay: true,
        });
      }

      const remainingBalls = client.buffer
        .filter((event) => event.type === EVENTS.BALL && Number(event.seq) > client.lastSeq)
        .sort((a, b) => Number(a.seq) - Number(b.seq));
      const otherEvents = client.buffer.filter((event) => event.type !== EVENTS.BALL);
      client.buffer = [];
      for (const event of remainingBalls) deliver(client, event);
      for (const event of otherEvents) send(client, event);
      client.replaying = false;
      send(client, { type: 'replay:complete', matchId, lastSeq: client.lastSeq, at: Date.now() });
    } catch (error) {
      client.replaying = false;
      send(client, { type: 'error', message: error.message });
    }

    // Lightweight heartbeat so dead sockets are removed promptly.
    client.ws.on('pong', () => {
      client.alive = true;
    });
    client.alive = true;
    const heartbeat = setInterval(() => {
      if (!client.alive) return client.ws.terminate();
      client.alive = false;
      if (client.ws.readyState === 1) client.ws.ping();
    }, 30000);

    ws.on('close', () => {
      clearInterval(heartbeat);
      roomFor(matchId).delete(client);
    });
    ws.on('error', () => {
      clearInterval(heartbeat);
      roomFor(matchId).delete(client);
    });
  });

  return wss;
}

/** Subscribe once per process to Redis domain events and fan out to LOCAL /ws clients. */
let subscribed = false;
export async function initWsSubscriber() {
  if (subscribed || !isRedisReady()) return false;
  await subscriber.subscribe(REDIS_CHANNELS.DOMAIN, (message) => {
    try {
      const event = JSON.parse(message);
      if (!event?.matchId) return;
      const payload = { ...event.data, type: event.type, publishedAt: event.at || Date.now() };
      for (const client of roomFor(event.matchId)) {
        if (client.replaying) client.buffer.push(payload);
        else deliver(client, payload);
      }
    } catch (error) {
      logger.warn('Invalid Redis domain event', { message: error.message });
    }
  });
  subscribed = true;
  logger.info('Native /ws Redis subscriber ready');
  return true;
}

export function localWsClients(matchId) {
  return roomFor(matchId).size;
}
