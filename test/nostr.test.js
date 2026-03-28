import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventStore } from '../src/event-store.js';
import { NostrRelay, NostrConnection } from '../src/nostr.js';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools';

let eventCounter = 0;
function makeEvent(overrides = {}, sk) {
  sk = sk || generateSecretKey();
  return finalizeEvent({
    kind: overrides.kind ?? 1,
    created_at: overrides.created_at ?? Math.floor(Date.now() / 1000),
    tags: overrides.tags ?? [],
    content: overrides.content ?? `test-${++eventCounter}-${Date.now()}`,
  }, sk);
}

/** Create a plain object copy of an event (strips nostr-tools Symbol cache) */
function plainEvent(event) {
  return { id: event.id, pubkey: event.pubkey, created_at: event.created_at, kind: event.kind, tags: event.tags, content: event.content, sig: event.sig };
}

/** Fake WebSocket that captures sent messages */
class FakeWS {
  constructor() {
    this.messages = [];
    this.readyState = 1; // OPEN
    this.closed = false;
  }
  send(data) {
    this.messages.push(JSON.parse(data));
  }
  close() {
    this.readyState = 3;
    this.closed = true;
  }
  /** Get all messages of a specific type */
  ofType(type) {
    return this.messages.filter(m => m[0] === type);
  }
  /** Get the last message */
  get last() {
    return this.messages[this.messages.length - 1];
  }
  clear() {
    this.messages = [];
  }
}

describe('NostrRelay', () => {
  let tmpDir;
  let store;
  let relay;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-test-'));
    store = new EventStore(tmpDir);
    relay = new NostrRelay(store);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function connect() {
    const ws = new FakeWS();
    const conn = relay.handleConnect(ws, '127.0.0.1');
    return { ws, conn };
  }

  describe('EVENT handling', () => {
    it('accepts valid events and returns OK', () => {
      const { ws, conn } = connect();
      const event = makeEvent();
      relay.handleMessage(conn, ['EVENT', event]);

      const ok = ws.ofType('OK');
      expect(ok.length).toBe(1);
      expect(ok[0]).toEqual(['OK', event.id, true, '']);
      expect(store.has(event.id)).toBe(true);
    });

    it('rejects events with bad signature', () => {
      const { ws, conn } = connect();
      const event = makeEvent();
      // Create a plain copy to strip the cached verifiedSymbol
      const badSig = plainEvent(event);
      badSig.sig = 'a'.repeat(128);

      relay.handleMessage(conn, ['EVENT', badSig]);

      const ok = ws.ofType('OK');
      expect(ok.length).toBe(1);
      expect(ok[0][2]).toBe(false);
      expect(ok[0][3]).toContain('invalid');
    });

    it('rejects events with tampered content', () => {
      const { ws, conn } = connect();
      const event = makeEvent({ content: 'original' });
      // Plain copy so verifiedSymbol is not carried over
      const tampered = plainEvent(event);
      tampered.content = 'tampered';

      relay.handleMessage(conn, ['EVENT', tampered]);

      const ok = ws.ofType('OK');
      expect(ok[0][2]).toBe(false);
    });

    it('handles duplicate events gracefully', () => {
      const { ws, conn } = connect();
      const event = makeEvent();

      relay.handleMessage(conn, ['EVENT', event]);
      relay.handleMessage(conn, ['EVENT', event]);

      const oks = ws.ofType('OK');
      expect(oks.length).toBe(2);
      expect(oks[0][2]).toBe(true); // first: stored
      expect(oks[1][2]).toBe(true); // second: duplicate but OK
      expect(oks[1][3]).toContain('duplicate');
    });

    it('rejects malformed events', () => {
      const { ws, conn } = connect();

      // Missing id
      relay.handleMessage(conn, ['EVENT', { pubkey: 'a', kind: 1 }]);
      expect(ws.last[0]).toBe('OK');
      expect(ws.last[2]).toBe(false);

      // Bad kind
      relay.handleMessage(conn, ['EVENT', { id: 'a'.repeat(64), pubkey: 'b'.repeat(64), kind: -1, created_at: 0, tags: [], content: '', sig: 'c'.repeat(128) }]);
      expect(ws.last[2]).toBe(false);
    });

    it('rejects non-array messages', () => {
      const { ws, conn } = connect();
      relay.handleMessage(conn, { type: 'hello' });

      const notices = ws.ofType('NOTICE');
      expect(notices.length).toBe(1);
      expect(notices[0][1]).toContain('invalid');
    });
  });

  describe('REQ/subscription handling', () => {
    it('returns stored events matching filter and EOSE', () => {
      const sk = generateSecretKey();
      const e1 = makeEvent({ kind: 1 }, sk);
      const e2 = makeEvent({ kind: 20001 }, sk);
      store.add(e1);
      store.add(e2);

      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 'sub1', { kinds: [1] }]);

      const events = ws.ofType('EVENT');
      expect(events.length).toBe(1);
      expect(events[0][1]).toBe('sub1');
      expect(events[0][2].id).toBe(e1.id);

      const eose = ws.ofType('EOSE');
      expect(eose.length).toBe(1);
      expect(eose[0][1]).toBe('sub1');
    });

    it('returns multiple matching events', () => {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);
      store.add(makeEvent({ kind: 1 }, sk));
      store.add(makeEvent({ kind: 1 }, sk));
      store.add(makeEvent({ kind: 2 }, sk));

      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 'sub1', { kinds: [1], authors: [pk] }]);

      const events = ws.ofType('EVENT');
      expect(events.length).toBe(2);
    });

    it('supports multiple filters per subscription', () => {
      const sk = generateSecretKey();
      store.add(makeEvent({ kind: 1 }, sk));
      store.add(makeEvent({ kind: 20001 }, sk));
      store.add(makeEvent({ kind: 3 }, sk));

      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 'sub1', { kinds: [1] }, { kinds: [20001] }]);

      const events = ws.ofType('EVENT');
      expect(events.length).toBe(2);
    });

    it('replaces existing subscription with same id', () => {
      const { ws, conn } = connect();
      const sk = generateSecretKey();
      store.add(makeEvent({ kind: 1 }, sk));
      store.add(makeEvent({ kind: 2 }, sk));

      relay.handleMessage(conn, ['REQ', 'sub1', { kinds: [1] }]);
      ws.clear();

      relay.handleMessage(conn, ['REQ', 'sub1', { kinds: [2] }]);
      const events = ws.ofType('EVENT');
      expect(events.length).toBe(1);
      expect(events[0][2].kind).toBe(2);
    });

    it('rejects REQ with no filters', () => {
      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 'sub1']);
      expect(ws.last[0]).toBe('NOTICE');
    });

    it('rejects REQ with bad sub_id', () => {
      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', '', { kinds: [1] }]);
      expect(ws.last[0]).toBe('NOTICE');
    });
  });

  describe('CLOSE handling', () => {
    it('removes subscription', () => {
      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 'sub1', { kinds: [1] }]);
      expect(conn.subscriptions.has('sub1')).toBe(true);

      relay.handleMessage(conn, ['CLOSE', 'sub1']);
      expect(conn.subscriptions.has('sub1')).toBe(false);
    });
  });

  describe('Event broadcast', () => {
    it('broadcasts new events to subscribers', () => {
      const sk = generateSecretKey();

      // Subscriber connects and subscribes to kind:1
      const { ws: ws1, conn: conn1 } = connect();
      relay.handleMessage(conn1, ['REQ', 'sub1', { kinds: [1] }]);
      ws1.clear();

      // Publisher connects and sends event
      const { ws: ws2, conn: conn2 } = connect();
      const event = makeEvent({ kind: 1 }, sk);
      relay.handleMessage(conn2, ['EVENT', event]);

      // Subscriber should receive the event
      const received = ws1.ofType('EVENT');
      expect(received.length).toBe(1);
      expect(received[0][1]).toBe('sub1');
      expect(received[0][2].id).toBe(event.id);

      // Publisher should NOT receive its own event
      const pubEvents = ws2.ofType('EVENT');
      expect(pubEvents.length).toBe(0);
    });

    it('only broadcasts to matching subscriptions', () => {
      const sk = generateSecretKey();

      const { ws: ws1, conn: conn1 } = connect();
      relay.handleMessage(conn1, ['REQ', 'sub1', { kinds: [20001] }]);
      ws1.clear();

      const { ws: ws2, conn: conn2 } = connect();
      const event = makeEvent({ kind: 1 }, sk); // kind:1, not 20001
      relay.handleMessage(conn2, ['EVENT', event]);

      expect(ws1.ofType('EVENT').length).toBe(0);
    });

    it('does not broadcast after CLOSE', () => {
      const sk = generateSecretKey();

      const { ws: ws1, conn: conn1 } = connect();
      relay.handleMessage(conn1, ['REQ', 'sub1', { kinds: [1] }]);
      relay.handleMessage(conn1, ['CLOSE', 'sub1']);
      ws1.clear();

      const { conn: conn2 } = connect();
      relay.handleMessage(conn2, ['EVENT', makeEvent({ kind: 1 }, sk)]);

      expect(ws1.ofType('EVENT').length).toBe(0);
    });

    it('broadcasts to multiple subscribers', () => {
      const sk = generateSecretKey();

      const { ws: ws1, conn: conn1 } = connect();
      const { ws: ws2, conn: conn2 } = connect();
      relay.handleMessage(conn1, ['REQ', 's1', { kinds: [1] }]);
      relay.handleMessage(conn2, ['REQ', 's2', { kinds: [1] }]);
      ws1.clear();
      ws2.clear();

      const { conn: conn3 } = connect();
      relay.handleMessage(conn3, ['EVENT', makeEvent({ kind: 1 }, sk)]);

      expect(ws1.ofType('EVENT').length).toBe(1);
      expect(ws2.ofType('EVENT').length).toBe(1);
    });
  });

  describe('Connection lifecycle', () => {
    it('tracks connections in stats', () => {
      expect(relay.getStats().connections).toBe(0);

      const { conn: conn1 } = connect();
      expect(relay.getStats().connections).toBe(1);

      const { conn: conn2 } = connect();
      expect(relay.getStats().connections).toBe(2);

      relay.handleDisconnect(conn1);
      expect(relay.getStats().connections).toBe(1);
    });

    it('cleans up subscriptions on disconnect', () => {
      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 'sub1', { kinds: [1] }]);
      expect(relay.getStats().subscriptions).toBe(1);

      relay.handleDisconnect(conn);
      expect(relay.getStats().subscriptions).toBe(0);
    });
  });

  describe('Subscription edge cases', () => {
    it('tag-based subscription receives matching broadcast', () => {
      const sk = generateSecretKey();

      const { ws: ws1, conn: conn1 } = connect();
      relay.handleMessage(conn1, ['REQ', 'tasks', { kinds: [20002], '#p': [getPublicKey(sk)] }]);
      ws1.clear();

      const { conn: conn2 } = connect();
      const event = makeEvent({ kind: 20002, tags: [['p', getPublicKey(sk)]] }, generateSecretKey());
      relay.handleMessage(conn2, ['EVENT', event]);

      const received = ws1.ofType('EVENT');
      expect(received.length).toBe(1);
      expect(received[0][2].id).toBe(event.id);
    });

    it('multi-filter subscription matches union of filters', () => {
      const sk = generateSecretKey();
      const e1 = makeEvent({ kind: 1 }, sk);
      const e2 = makeEvent({ kind: 20001 }, sk);
      const e3 = makeEvent({ kind: 999 }, sk);
      store.add(e1);
      store.add(e2);
      store.add(e3);

      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 's1', { kinds: [1] }, { kinds: [20001] }]);

      const events = ws.ofType('EVENT');
      expect(events.length).toBe(2);
      const receivedKinds = events.map(e => e[2].kind).sort();
      expect(receivedKinds).toEqual([1, 20001]);
    });

    it('single sub with overlapping filters sends event once per sub', () => {
      const sk = generateSecretKey();

      const { ws: ws1, conn: conn1 } = connect();
      // One sub with two filters that both match kind:1
      relay.handleMessage(conn1, ['REQ', 's1', { kinds: [1] }, { kinds: [1, 2] }]);
      ws1.clear();

      const { conn: conn2 } = connect();
      relay.handleMessage(conn2, ['EVENT', makeEvent({ kind: 1 }, sk)]);

      // Should receive once for sub s1 (filters.some() short-circuits)
      expect(ws1.ofType('EVENT').length).toBe(1);
      expect(ws1.ofType('EVENT')[0][1]).toBe('s1');
    });

    it('two subs on same connection both receive matching event', () => {
      const sk = generateSecretKey();

      const { ws: ws1, conn: conn1 } = connect();
      relay.handleMessage(conn1, ['REQ', 'all', { kinds: [1] }]);
      relay.handleMessage(conn1, ['REQ', 'broad', {}]); // matches everything
      ws1.clear();

      const { conn: conn2 } = connect();
      relay.handleMessage(conn2, ['EVENT', makeEvent({ kind: 1 }, sk)]);

      // Both subs should receive the event
      const events = ws1.ofType('EVENT');
      expect(events.length).toBe(2);
      const subIds = events.map(e => e[1]).sort();
      expect(subIds).toEqual(['all', 'broad']);
    });

    it('author prefix subscription works for broadcast', () => {
      const sk = generateSecretKey();
      const pk = getPublicKey(sk);

      const { ws: ws1, conn: conn1 } = connect();
      relay.handleMessage(conn1, ['REQ', 's1', { authors: [pk.substring(0, 8)] }]);
      ws1.clear();

      const { conn: conn2 } = connect();
      relay.handleMessage(conn2, ['EVENT', makeEvent({ kind: 1 }, sk)]);

      expect(ws1.ofType('EVENT').length).toBe(1);
    });

    it('multiple independent subscriptions each receive events', () => {
      const sk = generateSecretKey();

      const { ws, conn } = connect();
      relay.handleMessage(conn, ['REQ', 'kind1', { kinds: [1] }]);
      relay.handleMessage(conn, ['REQ', 'presence', { kinds: [20001] }]);
      ws.clear();

      const { conn: conn2 } = connect();
      relay.handleMessage(conn2, ['EVENT', makeEvent({ kind: 1 }, sk)]);
      relay.handleMessage(conn2, ['EVENT', makeEvent({ kind: 20001 }, sk)]);

      // Each sub should get its matching event
      const kind1Events = ws.ofType('EVENT').filter(e => e[1] === 'kind1');
      const presenceEvents = ws.ofType('EVENT').filter(e => e[1] === 'presence');
      expect(kind1Events.length).toBe(1);
      expect(presenceEvents.length).toBe(1);
    });
  });

  describe('Unknown message types', () => {
    it('sends NOTICE for unknown types', () => {
      const { ws, conn } = connect();
      relay.handleMessage(conn, ['UNKNOWN', 'data']);
      expect(ws.last[0]).toBe('NOTICE');
      expect(ws.last[1]).toContain('unknown');
    });
  });
});
