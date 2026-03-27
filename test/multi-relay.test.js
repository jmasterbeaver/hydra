import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { MultiRelayClient } from '../src/multi-relay.js';

/**
 * MultiRelayClient unit tests.
 * These test the routing logic, dedup, and status without real WebSockets.
 * Integration tests (actual relay connections) are in skills/hydra/test/integration/.
 */
describe('MultiRelayClient', () => {
  describe('routing logic', () => {
    it('routes internal kinds (20xxx) to local relay only', () => {
      const events = [];
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: ['wss://ext1.com', 'wss://ext2.com'],
        onEvent: () => {},
      });
      // Test the internal routing method
      const targets = client._getTargetRelays(20001);
      expect(targets).toEqual(['ws://local:9999']);
    });

    it('routes external kinds (30xxx) to external relays only', () => {
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: ['wss://ext1.com', 'wss://ext2.com'],
        onEvent: () => {},
      });
      const targets = client._getTargetRelays(30001);
      expect(targets).toEqual(['wss://ext1.com', 'wss://ext2.com']);
    });

    it('routes standard kinds to all relays', () => {
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: ['wss://ext1.com'],
        onEvent: () => {},
      });
      const targets = client._getTargetRelays(0);
      expect(targets).toEqual(['ws://local:9999', 'wss://ext1.com']);
    });

    it('routes kind:1 to both', () => {
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: ['wss://ext1.com'],
        onEvent: () => {},
      });
      expect(client._getTargetRelays(1)).toEqual(['ws://local:9999', 'wss://ext1.com']);
    });

    it('handles no external relays', () => {
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: [],
        onEvent: () => {},
      });
      expect(client._getTargetRelays(30001)).toEqual([]);
      expect(client._getTargetRelays(20001)).toEqual(['ws://local:9999']);
    });
  });

  describe('dedup', () => {
    it('dedup set tracks seen IDs', () => {
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: [],
        onEvent: () => {},
      });
      expect(client.seenIds.size).toBe(0);
      client.seenIds.add('abc123');
      expect(client.seenIds.has('abc123')).toBe(true);
      expect(client.seenIds.has('xyz')).toBe(false);
    });
  });

  describe('getStatus', () => {
    it('returns empty status when not connected', () => {
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: ['wss://ext1.com'],
        onEvent: () => {},
      });
      expect(client.getStatus()).toEqual({});
    });
  });

  describe('subscription management', () => {
    it('tracks subscriptions', () => {
      const client = new MultiRelayClient({
        localUrl: 'ws://local:9999',
        externalUrls: [],
        onEvent: () => {},
      });
      client.subscribe('sub1', { kinds: [1] }, 'local');
      expect(client.subscriptions.has('sub1')).toBe(true);
      expect(client.subscriptions.get('sub1').scope).toBe('local');

      client.unsubscribe('sub1');
      expect(client.subscriptions.has('sub1')).toBe(false);
    });
  });
});
