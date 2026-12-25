# KRIKBUZZ LIVE — Backend

Production-ready Express + MongoDB + Redis + Socket.IO service that owns all scoring, persistence, realtime fan-out and AI calls for KRIKBUZZ LIVE.

## Requirements

- **Node.js >= 20** and npm (see `engines` in `package.json`)
- **MongoDB** (permanent source of truth) and **Redis** (pub/sub, Socket.IO adapter, distributed rate limits, caches, simulator lock)
- Optional: a server-side **Gemini API key** for live AI commentary, Ask The Match and chat moderation

## Quick start

```bash
cd backend
cp .env.example .env       # Windows: copy .env.example .env
npm ci
npm run dev                # http://localhost:5000
```

`npm start` runs without the watcher. MongoDB and Redis may be local or managed; only `MONGODB_URI` and `REDIS_URL` need to change. `.env`, `.env.*`, `node_modules/` and `coverage/` are ignored by `backend/.gitignore`.

## Configuration

Configuration is validated with Zod at boot; invalid values fail fast. Production refuses to start with the development `JWT_SECRET`.

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `5000` | HTTP/WebSocket port |
| `NODE_ENV` | `development` | `development`, `test` or `production` |
| `CLIENT_URL` | `http://localhost:5173` | Comma-separated CORS origins |
| `MONGODB_URI` | local `krikbuzz_live` | MongoDB connection string |
| `JWT_SECRET` | dev-only value | Signing secret; **must be strong in production** |
| `JWT_EXPIRES_IN` | `7d` | Token lifetime |
| `REDIS_URL` | `redis://127.0.0.1:6379` | Redis connection string |
| `GEMINI_API_KEY` | empty | Server-side AI key; empty enables deterministic fallbacks |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Gemini model id |
| `GEMINI_MAX_RPM` | `12` | Shared Gemini requests/minute across all instances |
| `GEMINI_COMMENTARY_MAX_RPM` | `6` | Commentary sub-budget per minute (cannot exceed `GEMINI_MAX_RPM`) |
| `GEMINI_MIN_INTERVAL_MS` | `1000` | Minimum gap between upstream requests (Redis-coordinated) |
| `GEMINI_MAX_CONCURRENCY` | `2` | Concurrent upstream requests per instance |
| `GEMINI_QUEUE_CONCURRENCY` | `2` | Concurrent commentary jobs per instance |
| `GEMINI_QUEUE_MAX_DEPTH` | `120` | Maximum queued (+ delayed retry) commentary jobs |
| `GEMINI_COMMENTARY_MAX_RETRIES` | `2` | Bounded retries for transient Gemini failures |
| `GEMINI_COMMENTARY_RETRY_BASE_MS` | `600` | Base delay for exponential-backoff retries (with jitter) |
| `GEMINI_JOB_CLAIM_TTL_MS` | `600000` | Redis claim TTL preventing duplicate jobs across instances |
| `GEMINI_FAILURE_THRESHOLD` | `2` | Consecutive failures before the circuit opens |
| `GEMINI_COOLDOWN_MS` | `20000` | Base circuit cooldown (exponential backoff with jitter) |
| `GEMINI_MAX_COOLDOWN_MS` | `300000` | Cap on circuit backoff |
| `GEMINI_HALF_OPEN_PROBES` | `1` | Recovery probes allowed while half-open |
| `GEMINI_REQUEST_TIMEOUT_MS` | `3000` | Upstream request timeout |
| `GEMINI_CACHE_TTL_MS` | `600000` | Response cache TTL (local + Redis); `0` disables |
| `SIMULATOR_INTERVAL_MS` | `3000` | Delay between demo deliveries |

## Scripts

| Command | Description |
| --- | --- |
| `npm ci` | Clean install from `package-lock.json` (use in CI/production) |
| `npm run dev` | Start with `node --watch` |
| `npm start` | Start once |
| `npm run seed` | Idempotently seed the `demo` and showcase matches |
| `npm test` | Unit tests; integration tests are skipped unless enabled |
| `npm run test:watch` | Watch mode |
| `npm run test:load` | 50-client native WebSocket load test (needs a running backend) |

## HTTP contract

All routes are mounted under `/api`. See [docs/API_DOCUMENTATION.md](../docs/API_DOCUMENTATION.md) for request/response examples.

- `GET /api/health` — dependency-free liveness probe returning `{ "status": "ok" }`
- `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me`
- `GET /api/matches`, `GET /api/matches/:id`, `GET /api/matches/:id/balls?since=<seq>`
- `GET /api/matches/:id/commentary`
- `POST /api/matches/:id/predictions`, `GET /api/matches/:id/predictions/me`, `GET /api/matches/:id/leaderboard`
- `GET /api/matches/:id/chat`, `POST /api/matches/:id/chat`
- `POST /api/matches/:id/ask`
- `POST /api/matches/:id/simulate` — **admin only**

Errors always use `{ success: false, error: { code, message, details? } }`.

## Stack and security controls

- **Express 4** with Helmet, strict CORS from `CLIENT_URL`, Zod validation, `trust proxy = 1`, a 20 kb JSON body limit and centralized error envelopes
- **MongoDB / Mongoose** with a guard that rejects `$` / `.` operator keys in request bodies and queries, plus unique indexes on `(matchId, seq)` for balls and commentary
- **Redis** for pub/sub, the Socket.IO adapter, atomic Lua sliding-window rate limits, short-lived caches, the simulator lock and shared Gemini coordination keys
- **Auth**: bcrypt password hashes, signed JWTs, role derived only from the token; `protect` + `authorize('admin')` enforce admin routes server-side
- **Socket.IO** at `/socket.io` for the React client and **native `ws`** at `/ws?matchId=demo&since=<seq>` for the documented external contract
- **Gemini** (`generativelanguage.googleapis.com` REST via `fetch`) with the key sent only as `x-goog-api-key` header, never in URLs or logs

## Admin access

Signup assigns `fan`; the role is derived only from the signed JWT. Promote a user directly in MongoDB:

```js
db.users.updateOne({ email: 'admin@example.com' }, { $set: { role: 'admin' } })
```

Then sign in again so the new role is present in the JWT. Admin buttons in the UI are cosmetic; server middlewares enforce the rule.

## Realtime model

`simulator → MongoDB persist → realtimeService.fanOut → Socket.IO adapter + Redis domain channel → clients`

1. Sequence numbers are allocated atomically with `Match.findOneAndUpdate({ matchId }, { $inc: { seq: 1 } })`.
2. A `Ball` document is inserted with a unique `(matchId, seq)` index **before** any event is broadcast.
3. `realtimeService` emits to the Socket.IO room and publishes one Redis domain event on `krikbuzz:events`.
4. Every backend instance's native `/ws` hub subscribes to that channel and fans out to its local clients.
5. Clients replay persisted balls with `since` and drop anything at or below their last processed `seq`.

See [docs/WEBSOCKET_FLOW.md](../docs/WEBSOCKET_FLOW.md).

## Redis degradation

Redis is mandatory in normal operation, but boot does not crash if it is unavailable. Each of the five Redis connections has a bounded 2.5 s connect attempt, so the HTTP server starts within a few seconds even when Redis is down. In degraded mode:

- Caching is bypassed and every read falls through to MongoDB.
- Rate limiting uses a per-process in-memory sliding window.
- The simulator uses a process-local lock, so **run only one backend instance** in this mode.
- Socket.IO works locally without the adapter, and native `/ws` live events are unavailable because there is no domain subscriber.

The log line `redis: degraded` and `running in degraded mode` warnings make this state explicit. `/api/health` stays available as a liveness probe.

## AI behaviour

- Commentary runs in a bounded in-process queue (`GEMINI_QUEUE_CONCURRENCY`, `GEMINI_QUEUE_MAX_DEPTH`). It is never awaited by the simulator, so Gemini latency cannot delay a ball.
- **Every persisted ball** triggers an asynchronous Gemini commentary job. The prompt contains only that delivery's fields (over/ball, batter, bowler, runs, extras, total, wicket); no score, previous balls, match summaries or unrelated context.
- Commentaries are claimed per `(matchId, seq)` via Redis `SET NX PX` (with local dedup fallback), stored with a unique index and broadcast once as `{ matchId, seq, text, source, generatedAt }`.
- If Gemini is unconfigured, throttled, cached, deduplicated, or fails, a deterministic line built only from the delivered ball is stored with `status: 'failed'` and `source: 'deterministic-fallback'`. Transient failures schedule bounded exponential-backoff retries with jitter before publishing the single commentary line; quota/circuit-open failures fall back immediately.
- Every upstream call is governed by a Redis-coordinated RPM budget, commentary/interactive sub-budgets, minimum request spacing, concurrency limits, in-flight single-flight deduplication and a local + Redis response cache. No retries are issued while the provider is rate-limited.
- A closed/open/half-open circuit breaker opens immediately on HTTP 429 / quota exhaustion, honours `Retry-After`, applies exponential backoff with jitter, shares the cooldown via Redis across instances, and allows one controlled recovery probe (`GEMINI_HALF_OPEN_PROBES`) before closing.
- Ask The Match first answers deterministic questions from stored statistics. Other questions go to Gemini with verified facts only; answers containing numbers absent from those facts are rejected.
- Chat moderation: the local blocklist always runs first (abusive content → HTTP 422, never persisted or broadcast). Without a key, or when Gemini is unavailable/rate-limited/malformed, the same local blocklist is used as a safe fallback; messages accepted during fallback are stored with `moderationStatus: 'pending'`.

## Production deployment

1. **Provision dependencies**: managed MongoDB with the indexes from [docs/DATABASE_SCHEMA.md](../docs/DATABASE_SCHEMA.md), and managed Redis reachable by every instance. Redis is required for multi-instance operation (adapter, domain pub/sub, distributed rate limits, simulator lock, shared AI cooldown).
2. **Inject secrets via the environment** (never commit `.env`): strong `JWT_SECRET`, real `MONGODB_URI` / `REDIS_URL`, exact comma-separated `CLIENT_URL`, `NODE_ENV=production`, and a dedicated `GEMINI_API_KEY` with quota suited to `GEMINI_MAX_RPM`.
3. **Install and start**:
   ```bash
   npm ci --omit=dev
   npm start
   ```
   Run behind a process manager or container orchestrator; forward `SIGTERM` for graceful shutdown.
4. **Terminate TLS at the reverse proxy** and forward WebSocket upgrades for `/socket.io` and `/ws` (`Upgrade` and `Connection` headers). Set `trust proxy` awareness (already `1`) so rate limiting sees the client IP correctly.
5. **Health checks**: point liveness/readiness at `GET /api/health` (`{ "status": "ok" }`). It is dependency-free by design; monitor MongoDB/Redis logs separately.
6. **Scale horizontally** only while Redis is healthy: the Redis adapter and domain channel fan out across instances, and the simulator lock ensures a single producer. Keep `GEMINI_MAX_RPM`, `GEMINI_COMMENTARY_MAX_RPM` and cooldown keys shared in Redis so the fleet respects the provider quota together.
7. **Smoke-test a release**: `GET /api/health`, login, `GET /api/matches/demo`, `GET /api/matches/demo/balls?since=0`, `GET /api/matches/demo/commentary`, Socket.IO subscribe and native `/ws?matchId=demo&since=0`.

## Observability

Structured JSON logs are emitted by `src/config/logger.js` with key/secret redaction. Operational signals:

- `KRIKBUZZ LIVE backend ready` — port, Redis `connected`/`degraded`, mode
- `Gemini request succeeded` / `Gemini request failed` / `Gemini unavailable` — status, category, duration, `Retry-After`, circuit state
- `Gemini request budget reached; using fallback` — scope, count, retry-after seconds
- `Gemini circuit state changed` — `from`, `to`, reason, cooldown
- `Gemini usage summary` (every 60 s), `Commentary source summary` (every 50 lines), `Scheduling Gemini commentary retry`, `AI queue full; dropped oldest job`
- `Commentary generated by Gemini` / `Commentary used deterministic fallback` — `matchId`, `seq`, reason

Ship these logs to your aggregator and alert on repeated 429/quota events, circuit-open transitions and queue drops. API keys are never logged.

## Testing

```bash
npm test                        # 65 unit tests; integration tests skipped
# PowerShell:
$env:RUN_INTEGRATION='true'; npm test   # requires MongoDB + Redis (and a running backend on :5000)
# POSIX:
RUN_INTEGRATION=true npm test
npm run test:load               # with backend running; 50 native /ws clients
```

Load test overrides: `TEST_WS_URL`, `LOAD_CLIENTS`, `LOAD_DURATION_MS`, `LOAD_SINCE`. It reports connection failures and delivery latency percentiles; it does not claim a result that has not been measured.

> A Rollup WASM alias (`@rollup/wasm-node`) is declared in `devDependencies` because the native Rollup binary is blocked by this environment's application-control policy. It does not affect runtime code.

## Operational notes

- `SIGTERM`/`SIGINT` stop the simulator, close HTTP and Socket.IO, then close Redis and MongoDB.
- Match documents are cached for 5 seconds and the match list for 10 seconds; leaderboards for 10 seconds. Each is invalidated on the relevant write.
- Chat history has a 7-day TTL index.
- The demo simulator always loops: innings 2 is followed by a fresh innings 1 with a monotonically increasing sequence number.
- Manual simulator control accepts `tick`, `start` and `stop` and is only available for `matchId=demo`.
