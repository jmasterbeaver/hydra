import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools';
import {
  PresenceManager,
  createHeartbeatEvent,
  PRESENCE_KIND,
  HEARTBEAT_INTERVAL_MS,
  OFFLINE_TIMEOUT_MS,
} from '../src/presence.js';

describe('PresenceManager', () => {
  let pm;

  beforeEach(() => {
    pm = new PresenceManager();
  });

  afterEach(() => {
    pm.stop();
  });

  describe('handleEvent — kind:20001 presence', () => {
    it('tracks agents from heartbeat events', () => {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);
      const event = createHeartbeatEvent(sk);

      pm.handleEvent(event);
      expect(pm.isOnline(pk)).toBe(true);
    });

    it('marks agents offline after timeout', () => {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);
      const now = Math.floor(Date.now() / 1000);

      // Create heartbeat from 20 seconds ago
      const event = finalizeEvent({
        kind: PRESENCE_KIND,
        created_at: now - 20,
        tags: [],
        content: JSON.stringify({ status: 'online' }),
      }, sk);

      pm.handleEvent(event);
      expect(pm.isOnline(pk)).toBe(false);
    });

    it('returns unknown agents as offline', () => {
      expect(pm.isOnline('nonexistent')).toBe(false);
    });

    it('updates lastSeen on new heartbeat', () => {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);
      const now = Math.floor(Date.now() / 1000);

      // Old heartbeat
      const old = finalizeEvent({
        kind: PRESENCE_KIND,
        created_at: now - 20,
        tags: [],
        content: JSON.stringify({ status: 'online' }),
      }, sk);
      pm.handleEvent(old);
      expect(pm.isOnline(pk)).toBe(false);

      // Fresh heartbeat
      const fresh = createHeartbeatEvent(sk);
      pm.handleEvent(fresh);
      expect(pm.isOnline(pk)).toBe(true);
    });
  });

  describe('handleEvent — kind:0 metadata', () => {
    it('stores agent metadata from kind:0 events', () => {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);
      const event = finalizeEvent({
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({ name: 'Hamster', about: 'Coordinator', picture: '\u{1F439}' }),
      }, sk);

      pm.handleEvent(event);
      const meta = pm.getMetadata(pk);
      expect(meta).toEqual({ name: 'Hamster', about: 'Coordinator', emoji: '\u{1F439}' });
    });

    it('returns null for unknown pubkey metadata', () => {
      expect(pm.getMetadata('unknown')).toBe(null);
    });
  });

  describe('getOnlineAgents', () => {
    it('returns empty array when no agents', () => {
      expect(pm.getOnlineAgents()).toEqual([]);
    });

    it('returns online agents with metadata', () => {
      const sk1 = generateSecretKey();
      const pk1 = getPublicKey(sk1);
      const sk2 = generateSecretKey();
      const pk2 = getPublicKey(sk2);

      // Add metadata for agent 1
      pm.handleEvent(finalizeEvent({
        kind: 0,
        created_at: Math.floor(Date.now() / 1000),
        tags: [],
        content: JSON.stringify({ name: 'Beaver', about: 'Builder', picture: '\u{1F9AB}' }),
      }, sk1));

      // Both agents send heartbeats
      pm.handleEvent(createHeartbeatEvent(sk1));
      pm.handleEvent(createHeartbeatEvent(sk2));

      const online = pm.getOnlineAgents();
      expect(online.length).toBe(2);

      const beaver = online.find(a => a.pubkey === pk1);
      expect(beaver.name).toBe('Beaver');
      expect(beaver.emoji).toBe('\u{1F9AB}');

      const unknown = online.find(a => a.pubkey === pk2);
      expect(unknown.pubkey).toBe(pk2);
      expect(unknown.name).toBeUndefined();
    });

    it('filters out offline agents', () => {
      const sk1 = generateSecretKey();
      const sk2 = generateSecretKey();
      const pk1 = getPublicKey(sk1);
      const now = Math.floor(Date.now() / 1000);

      // Agent 1: fresh heartbeat
      pm.handleEvent(createHeartbeatEvent(sk1));

      // Agent 2: stale heartbeat (20s ago)
      pm.handleEvent(finalizeEvent({
        kind: PRESENCE_KIND,
        created_at: now - 20,
        tags: [],
        content: JSON.stringify({ status: 'online' }),
      }, sk2));

      const online = pm.getOnlineAgents();
      expect(online.length).toBe(1);
      expect(online[0].pubkey).toBe(pk1);
    });
  });

  describe('start/stop heartbeat publishing', () => {
    it('publishes heartbeat immediately on start', () => {
      const sk = generateSecretKey();
      const published = [];
      pm.start((event) => published.push(event), sk);

      expect(published.length).toBe(1);
      expect(published[0].kind).toBe(PRESENCE_KIND);
      expect(published[0].pubkey).toBe(getPublicKey(sk));
    });

    it('publishes heartbeats on interval', async () => {
      vi.useFakeTimers();
      const sk = generateSecretKey();
      const published = [];
      pm.start((event) => published.push(event), sk);

      expect(published.length).toBe(1); // immediate

      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
      expect(published.length).toBe(2);

      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
      expect(published.length).toBe(3);

      pm.stop();
      vi.advanceTimersByTime(HEARTBEAT_INTERVAL_MS);
      expect(published.length).toBe(3); // no more after stop

      vi.useRealTimers();
    });

    it('stop is idempotent', () => {
      pm.stop();
      pm.stop(); // no error
    });
  });

  describe('createHeartbeatEvent', () => {
    it('creates a valid kind:20001 event', () => {
      const sk = generateSecretKey();
      const event = createHeartbeatEvent(sk);
      expect(event.kind).toBe(PRESENCE_KIND);
      expect(event.pubkey).toBe(getPublicKey(sk));
      expect(event.tags).toEqual([]);
      const content = JSON.parse(event.content);
      expect(content.status).toBe('online');
    });
  });
});
