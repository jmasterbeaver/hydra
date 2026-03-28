/**
 * Hydra Protocol Spec — PRES Tests
 *
 * PRES-01: Agent publishes kind:20001 every 5 seconds
 * PRES-02: Agent is marked offline after 15 seconds of no heartbeat
 * PRES-03: Presence map shows all connected agents
 * PRES-04: Reconnecting agent becomes online again
 * PRES-05: Presence map updates within 1 second of new heartbeat
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools';
import {
  PresenceManager,
  createHeartbeatEvent,
  PRESENCE_KIND,
  HEARTBEAT_INTERVAL_MS,
  OFFLINE_TIMEOUT_MS,
} from '../../src/presence.js';

describe('PRES — Presence', () => {
  let pm;

  beforeEach(() => {
    pm = new PresenceManager();
  });

  afterEach(() => {
    pm.stop();
  });

  it('PRES-01: Agent publishes kind:20001 every 5 seconds', () => {
    vi.useFakeTimers();
    const sk = generateSecretKey();
    const published = [];
    pm.start((event) => published.push(event), sk);

    // Immediate publish on start
    expect(published.length).toBe(1);
    expect(published[0].kind).toBe(PRESENCE_KIND);

    // After 5s
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(published.length).toBe(2);

    // After 10s
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(published.length).toBe(3);

    // After 15s
    vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
    expect(published.length).toBe(4);

    // Verify interval is 5000ms
    expect(HEARTBEAT_INTERVAL_MS).toBe(5000);

    pm.stop();
    vi.useRealTimers();
  });

  it('PRES-02: Agent is marked offline after 15 seconds of no heartbeat', () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const now = Math.floor(Date.now() / 1000);

    // Heartbeat from 10 seconds ago — still online
    pm.handleEvent(finalizeEvent({
      kind: PRESENCE_KIND, created_at: now - 10, tags: [], content: '{"status":"online"}',
    }, sk));
    expect(pm.isOnline(pk)).toBe(true);

    // Heartbeat from 16 seconds ago — offline
    const sk2 = generateSecretKey();
    const pk2 = getPublicKey(sk2);
    pm.handleEvent(finalizeEvent({
      kind: PRESENCE_KIND, created_at: now - 16, tags: [], content: '{"status":"online"}',
    }, sk2));
    expect(pm.isOnline(pk2)).toBe(false);

    // Verify timeout is 15000ms
    expect(OFFLINE_TIMEOUT_MS).toBe(15000);
  });

  it('PRES-03: Presence map shows all connected agents', () => {
    const agents = [];
    for (let i = 0; i < 5; i++) {
      const sk = generateSecretKey();
      agents.push({ sk, pk: getPublicKey(sk) });
      pm.handleEvent(createHeartbeatEvent(sk));
    }

    const online = pm.getOnlineAgents();
    expect(online.length).toBe(5);

    const onlinePubkeys = online.map(a => a.pubkey);
    for (const agent of agents) {
      expect(onlinePubkeys).toContain(agent.pk);
    }
  });

  it('PRES-04: Reconnecting agent becomes online again', () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);
    const now = Math.floor(Date.now() / 1000);

    // Agent goes offline (old heartbeat)
    pm.handleEvent(finalizeEvent({
      kind: PRESENCE_KIND, created_at: now - 20, tags: [], content: '{"status":"online"}',
    }, sk));
    expect(pm.isOnline(pk)).toBe(false);

    // Agent reconnects (new heartbeat)
    pm.handleEvent(createHeartbeatEvent(sk));
    expect(pm.isOnline(pk)).toBe(true);
  });

  it('PRES-05: Presence map updates within 1 second of new heartbeat', () => {
    const sk = generateSecretKey();
    const pk = getPublicKey(sk);

    expect(pm.isOnline(pk)).toBe(false);

    // Simulate receiving heartbeat — should update immediately (synchronous)
    const start = Date.now();
    pm.handleEvent(createHeartbeatEvent(sk));
    const elapsed = Date.now() - start;

    expect(pm.isOnline(pk)).toBe(true);
    expect(elapsed).toBeLessThan(1000); // well under 1 second (should be <1ms)
  });
});
