import { describe, expect, it, vi } from 'vitest';
import { CIRCUIT_STATES, GeminiCircuit } from '../../src/ai/geminiCircuit.js';

function makeClock(start = 1000000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms) => {
      now += ms;
    },
  };
}

describe('GeminiCircuit', () => {
  it('opens after the failure threshold and blocks calls without hitting the API', () => {
    const clock = makeClock();
    const log = { warn: vi.fn() };
    const circuit = new GeminiCircuit({
      failureThreshold: 2,
      cooldownMs: 20000,
      random: () => 0.5,
      now: clock.now,
      log,
    });

    expect(circuit.canProceed()).toBe(true);
    circuit.recordFailure();
    expect(circuit.getState().state).toBe(CIRCUIT_STATES.CLOSED);
    circuit.recordFailure();
    expect(circuit.getState().state).toBe(CIRCUIT_STATES.OPEN);
    expect(circuit.canProceed()).toBe(false);
    expect(circuit.beginRequest()).toBe(false);
    expect(log.warn).toHaveBeenCalledWith(
      'Gemini circuit state changed',
      expect.objectContaining({ from: 'closed', to: 'open', reason: 'failure-threshold', cooldownMs: 20000 }),
    );
  });

  it('respects Retry-After on quota exhaustion and opens immediately', () => {
    const clock = makeClock();
    const circuit = new GeminiCircuit({ cooldownMs: 20000, random: () => 0.5, now: clock.now });

    circuit.recordFailure({ quota: true, retryAfterMs: 90000 });
    expect(circuit.getState().state).toBe(CIRCUIT_STATES.OPEN);
    expect(circuit.getState().retryAfterMs).toBe(90000);
    clock.advance(89999);
    expect(circuit.canProceed()).toBe(false);
    clock.advance(1);
    expect(circuit.canProceed()).toBe(true);
  });

  it('grows backoff exponentially with jitter and caps it', () => {
    const clock = makeClock();
    const circuit = new GeminiCircuit({
      failureThreshold: 1,
      cooldownMs: 20000,
      maxCooldownMs: 50000,
      jitterRatio: 0.2,
      random: () => 1, // +20% jitter
      now: clock.now,
    });

    circuit.recordFailure();
    expect(circuit.getState().retryAfterMs).toBe(24000);
    clock.advance(24000);
    circuit.canProceed();
    circuit.beginRequest();
    circuit.recordFailure();
    expect(circuit.getState().retryAfterMs).toBe(48000);
    clock.advance(48000);
    circuit.canProceed();
    circuit.beginRequest();
    circuit.recordFailure();
    expect(circuit.getState().retryAfterMs).toBe(50000);
  });

  it('allows only one half-open probe and closes on success', () => {
    const clock = makeClock();
    const circuit = new GeminiCircuit({
      failureThreshold: 1,
      cooldownMs: 10000,
      halfOpenProbes: 1,
      random: () => 0.5,
      now: clock.now,
    });

    circuit.recordFailure();
    clock.advance(10000);
    expect(circuit.canProceed()).toBe(true);
    expect(circuit.getState().state).toBe(CIRCUIT_STATES.HALF_OPEN);
    expect(circuit.beginRequest()).toBe(true);
    expect(circuit.beginRequest()).toBe(false);
    circuit.recordSuccess();
    expect(circuit.getState().state).toBe(CIRCUIT_STATES.CLOSED);
    expect(circuit.getState().failures).toBe(0);
    expect(circuit.getState().openCount).toBe(0);
  });

  it('re-opens with a longer cooldown when the half-open probe fails', () => {
    const clock = makeClock();
    const circuit = new GeminiCircuit({
      failureThreshold: 1,
      cooldownMs: 10000,
      random: () => 0.5,
      now: clock.now,
    });

    circuit.recordFailure();
    clock.advance(10000);
    circuit.canProceed();
    circuit.beginRequest();
    circuit.recordFailure();
    expect(circuit.getState().state).toBe(CIRCUIT_STATES.OPEN);
    expect(circuit.getState().retryAfterMs).toBe(20000);
  });

  it('adopts a longer shared cooldown published by another instance', () => {
    const clock = makeClock();
    const circuit = new GeminiCircuit({ cooldownMs: 20000, random: () => 0.5, now: clock.now });

    expect(circuit.syncOpenUntil(clock.now() + 45000)).toBe(true);
    expect(circuit.getState().state).toBe(CIRCUIT_STATES.OPEN);
    expect(circuit.getState().retryAfterMs).toBe(45000);
    expect(circuit.syncOpenUntil(clock.now() + 10000)).toBe(false);
    expect(circuit.getState().retryAfterMs).toBe(45000);
  });
});
