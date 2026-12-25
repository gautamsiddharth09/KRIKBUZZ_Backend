import { logger } from '../config/logger.js';

export const CIRCUIT_STATES = Object.freeze({
  CLOSED: 'closed',
  OPEN: 'open',
  HALF_OPEN: 'half-open',
});

/**
 * Circuit breaker for the Gemini API with closed, open and half-open states.
 *
 * - CLOSED: normal operation; consecutive failures open the circuit after
 *   `failureThreshold`, or immediately on an explicit quota/rate-limit signal.
 * - OPEN: every caller uses its deterministic fallback without touching the
 *   network. Recovery is delayed by exponential backoff with +/-20% jitter,
 *   never shorter than the provider's `Retry-After` hint.
 * - HALF_OPEN: after the cooldown expires, at most `halfOpenProbes` requests
 *   are allowed through. One success closes the circuit; any failure re-opens
 *   it with a longer backoff.
 *
 * `syncOpenUntil` lets other backend instances propagate a shared quota
 * cooldown (via Redis) into their local breaker immediately.
 */
export class GeminiCircuit {
  constructor({
    failureThreshold = 2,
    cooldownMs = 20000,
    maxCooldownMs = 300000,
    halfOpenProbes = 1,
    jitterRatio = 0.2,
    now = () => Date.now(),
    random = () => Math.random(),
    log = logger,
  } = {}) {
    this.failureThreshold = failureThreshold;
    this.cooldownMs = cooldownMs;
    this.maxCooldownMs = maxCooldownMs;
    this.halfOpenProbes = halfOpenProbes;
    this.jitterRatio = jitterRatio;
    this.now = now;
    this.random = random;
    this.log = log;

    this.state = CIRCUIT_STATES.CLOSED;
    this.failures = 0;
    this.openCount = 0;
    this.openUntil = 0;
    this.probesUsed = 0;
    this.transitions = 0;
  }

  /** Transition to half-open once the cooldown has elapsed; no probe consumed yet. */
  canProceed() {
    if (this.state === CIRCUIT_STATES.OPEN && this.now() >= this.openUntil) {
      this.probesUsed = 0;
      this.transition(CIRCUIT_STATES.HALF_OPEN, 'cooldown-elapsed', { cooldownMs: 0 });
    }
    return this.state !== CIRCUIT_STATES.OPEN;
  }

  /** Reserve a half-open probe slot immediately before the upstream HTTP call. */
  beginRequest() {
    if (this.state === CIRCUIT_STATES.OPEN) return false;
    if (this.state === CIRCUIT_STATES.HALF_OPEN) {
      if (this.probesUsed >= this.halfOpenProbes) return false;
      this.probesUsed += 1;
    }
    return true;
  }

  recordSuccess() {
    this.failures = 0;
    this.openCount = 0;
    this.probesUsed = 0;
    this.openUntil = 0;
    if (this.state !== CIRCUIT_STATES.CLOSED) {
      this.transition(CIRCUIT_STATES.CLOSED, 'probe-succeeded', { cooldownMs: 0 });
    }
  }

  /**
   * Record an upstream failure. `quota: true` (HTTP 429 / quota exhaustion)
   * opens the circuit immediately because retrying cannot succeed until the
   * provider's quota window resets.
   */
  recordFailure({ quota = false, retryAfterMs = 0, reason = 'request-failed' } = {}) {
    if (this.state === CIRCUIT_STATES.OPEN) return this.openUntil;

    if (this.state === CIRCUIT_STATES.CLOSED) {
      this.failures += 1;
      if (!quota && this.failures < this.failureThreshold) return 0;
      return this.open({ retryAfterMs, reason: quota ? 'quota-exhausted' : 'failure-threshold' });
    }

    return this.open({ retryAfterMs, reason: 'probe-failed' });
  }

  /** Force the circuit open for at least `retryAfterMs` (e.g. HTTP Retry-After). */
  openFor(retryAfterMs, reason = 'retry-after') {
    return this.open({ retryAfterMs, reason });
  }

  /** Adopt a cooldown deadline published by another backend instance. */
  syncOpenUntil(untilMs, reason = 'shared-cooldown') {
    const now = this.now();
    if (!untilMs || untilMs <= now) return false;
    if (this.state === CIRCUIT_STATES.OPEN && untilMs <= this.openUntil) return false;

    this.probesUsed = 0;
    this.openUntil = untilMs;
    this.failures = Math.max(this.failures, this.failureThreshold);
    this.transition(CIRCUIT_STATES.OPEN, reason, { cooldownMs: untilMs - now });
    return true;
  }

  open({ retryAfterMs = 0, reason = 'failure-threshold' } = {}) {
    const now = this.now();
    this.openCount += 1;
    const ceiling = Math.min(this.cooldownMs * 2 ** (this.openCount - 1), this.maxCooldownMs);
    const jitter = ceiling * this.jitterRatio * (this.random() * 2 - 1);
    const backoff = Math.min(this.maxCooldownMs, Math.max(1000, Math.round(ceiling + jitter)));
    // A provider-specified Retry-After always wins, even if it exceeds maxCooldownMs.
    const cooldownMs = Math.max(backoff, Math.max(0, Number(retryAfterMs) || 0));

    this.openUntil = now + cooldownMs;
    this.probesUsed = 0;
    this.transition(CIRCUIT_STATES.OPEN, reason, { cooldownMs, retryAfterMs });
    return this.openUntil;
  }

  transition(to, reason, meta = {}) {
    const from = this.state;
    this.state = to;
    this.transitions += 1;
    this.log.warn('Gemini circuit state changed', {
      from,
      to,
      reason,
      failures: this.failures,
      openCount: this.openCount,
      ...meta,
    });
  }

  getState() {
    return {
      state: this.state,
      failures: this.failures,
      openCount: this.openCount,
      openUntil: this.openUntil,
      retryAfterMs: Math.max(0, this.openUntil - this.now()),
    };
  }
}
