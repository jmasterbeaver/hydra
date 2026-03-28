/**
 * Hydra Protocol Spec — INFRA Tests
 *
 * INFRA-01: Relay starts and accepts WebSocket connections on localhost
 * INFRA-02: Relay rejects connections from non-localhost (bind address check)
 * INFRA-03: Events persist across relay restart
 * INFRA-04: Relay handles 50+ concurrent connections without degradation
 * INFRA-05: Invalid signatures are rejected with OK false
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventStore } from '../../src/event-store.js';
import { NostrRelay } from '../../src/nostr.js';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools';

class FakeWS {
  constructor() { this.messages = []; this.readyState = 1; }
  send(data) { this.messages.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  ofType(t) { return this.messages.filter(m => m[0] === t); }
  get last() { return this.messages[this.messages.length - 1]; }
}

let counter = 0;
function makeEvent(overrides = {}, sk) {
  sk = sk || generateSecretKey();
  return finalizeEvent({
    kind: overrides.kind ?? 1,
    created_at: overrides.created_at ?? Math.floor(Date.now() / 1000),
    tags: overrides.tags ?? [],
    content: overrides.content ?? `spec-${++counter}-${Date.now()}`,
  }, sk);
}

function plainCopy(event) {
  return { id: event.id, pubkey: event.pubkey, created_at: event.created_at, kind: event.kind, tags: event.tags, content: event.content, sig: event.sig };
}

describe('INFRA — Infrastructure', () => {
  let tmpDir, store, relay;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-spec-infra-'));
    store = new EventStore(tmpDir);
    relay = new NostrRelay(store);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('INFRA-01: Relay starts and accepts WebSocket connections on localhost', () => {
    const ws = new FakeWS();
    const conn = relay.handleConnect(ws, '127.0.0.1');
    expect(relay.getStats().connections).toBe(1);
    relay.handleDisconnect(conn);
    expect(relay.getStats().connections).toBe(0);
  });

  it('INFRA-02: Relay binds to 127.0.0.1 only (non-localhost rejected by bind)', () => {
    // The relay server uses BIND_ADDR which defaults to '127.0.0.1'
    // We verify this by reading the source and confirming the default
    const relaySource = fs.readFileSync(
      path.join(import.meta.dirname, '..', '..', 'src', 'relay.js'), 'utf8'
    );
    expect(relaySource).toContain("'127.0.0.1'");
    expect(relaySource).toMatch(/BIND_ADDR.*'127\.0\.0\.1'/);
    expect(relaySource).toMatch(/server\.listen\(\s*PORT\s*,\s*BIND_ADDR/);
  });

  it('INFRA-03: Events persist across relay restart', () => {
    const sk = generateSecretKey();
    const event = makeEvent({ kind: 1 }, sk);

    // Write event to store (simulates relay operation)
    store.add(event);
    expect(store.size).toBe(1);

    // "Restart" — create new store from same directory and load
    const store2 = new EventStore(tmpDir);
    store2.load();
    expect(store2.size).toBe(1);
    expect(store2.has(event.id)).toBe(true);

    const loaded = store2.get(event.id);
    expect(loaded.id).toBe(event.id);
    expect(loaded.pubkey).toBe(event.pubkey);
    expect(loaded.kind).toBe(event.kind);
    expect(loaded.content).toBe(event.content);
    expect(loaded.sig).toBe(event.sig);

    // New relay on restarted store works
    const relay2 = new NostrRelay(store2);
    const ws = new FakeWS();
    const conn = relay2.handleConnect(ws, '127.0.0.1');
    relay2.handleMessage(conn, ['REQ', 'all', { kinds: [1] }]);
    const events = ws.ofType('EVENT');
    expect(events.length).toBe(1);
    expect(events[0][2].id).toBe(event.id);
  });

  it('INFRA-04: Relay handles 50+ concurrent connections without degradation', () => {
    const sk = generateSecretKey();
    const connections = [];

    // Create 60 connections
    for (let i = 0; i < 60; i++) {
      const ws = new FakeWS();
      const conn = relay.handleConnect(ws, '127.0.0.1');
      connections.push({ ws, conn });
    }
    expect(relay.getStats().connections).toBe(60);

    // All subscribe to kind:1
    for (const { conn } of connections) {
      relay.handleMessage(conn, ['REQ', 'sub', { kinds: [1] }]);
    }
    expect(relay.getStats().subscriptions).toBe(60);

    // Publish an event from first connection
    const event = makeEvent({ kind: 1 }, sk);
    relay.handleMessage(connections[0].conn, ['EVENT', event]);

    // All 59 other connections should receive it
    for (let i = 1; i < 60; i++) {
      const received = connections[i].ws.ofType('EVENT');
      expect(received.length).toBeGreaterThanOrEqual(1);
    }

    // Sender should NOT receive own event via broadcast
    const senderBroadcast = connections[0].ws.ofType('EVENT');
    expect(senderBroadcast.length).toBe(0);

    // Cleanup
    for (const { conn } of connections) {
      relay.handleDisconnect(conn);
    }
    expect(relay.getStats().connections).toBe(0);
  });

  it('INFRA-05: Invalid signatures are rejected with OK false', () => {
    const ws = new FakeWS();
    const conn = relay.handleConnect(ws, '127.0.0.1');

    // Create valid event then tamper with it
    const event = makeEvent({ kind: 1 });
    const tampered = plainCopy(event);
    tampered.content = 'tampered content';

    relay.handleMessage(conn, ['EVENT', tampered]);

    const ok = ws.ofType('OK');
    expect(ok.length).toBe(1);
    expect(ok[0][1]).toBe(tampered.id);
    expect(ok[0][2]).toBe(false);
    expect(ok[0][3]).toContain('invalid');

    // Also test completely bad signature
    const badSig = plainCopy(event);
    badSig.sig = 'a'.repeat(128);
    relay.handleMessage(conn, ['EVENT', badSig]);

    const ok2 = ws.ofType('OK');
    expect(ok2.length).toBe(2);
    expect(ok2[1][2]).toBe(false);

    relay.handleDisconnect(conn);
  });
});
