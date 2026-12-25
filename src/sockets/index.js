import { Server } from 'socket.io';
import { env } from '../config/env.js';
import { getAdapterFactory } from '../config/redis.js';
import { logger } from '../config/logger.js';
import { EVENTS } from '../utils/constants.js';
import { socketUser } from '../middlewares/auth.js';
import { getBallsSince, getCommentarySince } from '../services/matchService.js';
import { matchRoom } from '../services/realtimeService.js';
import { sendChat } from '../services/chatService.js';
import { submitPrediction } from '../services/predictionService.js';
import { AppError } from '../utils/AppError.js';

/**
 * Socket.IO is the frontend transport. The Redis adapter makes room broadcasts
 * reach clients attached to any backend instance. The separate native /ws
 * server lives in websocket/wsServer.js for the external contract.
 */
export function setupSockets(httpServer) {
  const io = new Server(httpServer, {
    path: '/socket.io',
    cors: { origin: env.CLIENT_URL.split(','), credentials: true },
    transports: ['websocket', 'polling'],
  });

  const adapterFactory = getAdapterFactory();
  if (adapterFactory) {
    io.adapter(adapterFactory);
    logger.info('Socket.IO Redis adapter enabled');
  } else {
    logger.warn('Socket.IO running without Redis adapter (degraded mode)');
  }

  io.use((socket, next) => {
    const token = socket.handshake.auth?.token || socket.handshake.query?.token;
    socket.data.user = socketUser(token);
    next();
  });

  const notifyPresence = async (room, matchId) => {
    try {
      // allSockets() asks the Redis adapter across every instance, not just local clients.
      const online = (await io.in(room).allSockets()).size;
      io.to(room).emit(EVENTS.PRESENCE, { matchId, online, at: Date.now() });
    } catch (error) {
      logger.warn('Presence broadcast failed', { message: error.message });
    }
  };

  // Events buffered while a socket is replaying missed deliveries from MongoDB.
  const BUFFERED_EVENTS = new Set([
    EVENTS.BALL,
    EVENTS.SCORE,
    EVENTS.COMMENTARY,
    EVENTS.CHAT,
    EVENTS.LEADERBOARD,
    EVENTS.PREDICTION_LOCKED,
  ]);

  // Socket.IO room broadcasts (including those relayed by the Redis adapter)
  // write pre-encoded frames via socket.client.writeToEngine, not socket.emit.
  // Intercepting that single funnel covers both direct emits and broadcasts.
  const eventFrame = (event, payload) => `2${JSON.stringify([event, payload])}`;
  const parseFrame = (frame) => {
    if (typeof frame !== 'string' || !frame.startsWith('2[')) return null;
    try {
      const parsed = JSON.parse(frame.slice(1));
      return Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };

  io.on('connection', (socket) => {
    socket.on('subscribe', ({ matchId, since = 0 } = {}) => {
      // Serialise concurrent subscribe calls on the same socket so buffers
      // and the replay watermark can never interleave.
      socket.data.subscribeChain = (socket.data.subscribeChain || Promise.resolve()).then(async () => {
        const requested = matchId || 'demo';
        if (socket.data.matchId && socket.data.matchId !== requested) {
          socket.leave(matchRoom(socket.data.matchId));
        }
        const room = matchRoom(requested);
        socket.data.matchId = requested;
        socket.join(room);
        await notifyPresence(room, requested);

        const client = socket.client;
        const originalWrite = client.writeToEngine.bind(client);
        const buffer = [];
        let replaying = true;
        client.writeToEngine = (encodedPackets, opts) => {
          const frames = Array.isArray(encodedPackets) ? encodedPackets : [encodedPackets];
          const hold = [];
          const pass = [];
          for (const frame of frames) {
            const parsed = parseFrame(frame);
            if (replaying && parsed && BUFFERED_EVENTS.has(parsed[0])) hold.push(frame);
            else pass.push(frame);
          }
          if (hold.length) buffer.push(...hold);
          if (pass.length) originalWrite(pass, opts);
          return true;
        };

        try {
          // 1. Replay persisted balls in ascending sequence order.
          const balls = await getBallsSince(requested, since, 500);
          let lastSeq = Number(since) || 0;
          for (const ball of balls) {
            originalWrite(eventFrame(EVENTS.BALL, { ...ball, type: EVENTS.BALL, replay: true }), { compress: true });
            lastSeq = Math.max(lastSeq, Number(ball.seq) || 0);
          }

          // 1b. Replay persisted AI commentary for the same missed seq window.
          // Replaying balls without their commentary left replayed cards stuck
          // on "AI commentary generating…" on both mobile and desktop.
          const missedCommentary = await getCommentarySince(requested, since, 500);
          for (const note of missedCommentary) {
            originalWrite(
              eventFrame(EVENTS.COMMENTARY, {
                matchId: requested,
                seq: note.seq,
                text: note.text,
                source: note.status === 'failed' ? 'deterministic-fallback' : 'gemini',
                generatedAt: note.generatedAt instanceof Date ? note.generatedAt.toISOString() : note.generatedAt,
                replay: true,
              }),
              { compress: true },
            );
          }

          // 2. Deduplicate buffered balls covered by replay and flush the rest
          //    in strict sequence order before returning to live delivery.
          const liveBalls = [];
          const otherFrames = [];
          for (const frame of buffer) {
            const parsed = parseFrame(frame);
            if (parsed?.[0] === EVENTS.BALL) {
              const seq = Number(parsed[1]?.seq);
              if (seq > lastSeq) liveBalls.push({ seq, frame });
            } else {
              otherFrames.push(frame);
            }
          }
          liveBalls.sort((a, b) => a.seq - b.seq);
          for (const { seq, frame } of liveBalls) {
            originalWrite(frame, { compress: true });
            lastSeq = Math.max(lastSeq, seq);
          }
          for (const frame of otherFrames) originalWrite(frame, { compress: true });

          replaying = false;
          client.writeToEngine = originalWrite;
          socket.emit('subscribed', {
            matchId: requested,
            replayed: balls.length,
            replayedCommentary: missedCommentary.length,
            buffered: liveBalls.length,
            lastSeq,
          });
        } catch (error) {
          replaying = false;
          client.writeToEngine = originalWrite;
          socket.emit('error', { message: error.message });
        }
      });
    });

    // Protected socket events: the user identity comes from the verified JWT.
    socket.on('chat:send', async ({ matchId, text }, ack) => {
      try {
        if (!socket.data.user) throw AppError.unauthorized('Sign in to send chat messages');
        const message = await sendChat(matchId, socket.data.user, text);
        ack?.({ success: true, message });
      } catch (error) {
        ack?.({ success: false, error: { message: error.message, status: error.status } });
      }
    });

    socket.on('predict:submit', async ({ matchId, ...payload }, ack) => {
      try {
        if (!socket.data.user) throw AppError.unauthorized('Sign in to predict');
        const prediction = await submitPrediction(matchId, socket.data.user.id, payload);
        ack?.({ success: true, prediction });
      } catch (error) {
        ack?.({ success: false, error: { message: error.message, status: error.status } });
      }
    });

    socket.on('disconnect', () => {
      const room = matchRoom(socket.data.matchId || 'demo');
      socket.leave(room);
      notifyPresence(room, socket.data.matchId || 'demo');
    });
  });

  return io;
}
