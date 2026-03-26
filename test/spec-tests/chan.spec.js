/**
 * Hydra Protocol Spec — CHAN Tests
 *
 * CHAN-01: Message sent to channel is received by all subscribers
 * CHAN-02: Message is NOT received by non-subscribers
 * CHAN-03: Channel history is retrievable
 * CHAN-04: Multiple channels work independently
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventStore } from '../../src/event-store.js';
import { NostrRelay } from '../../src/nostr.js';
import { deriveKeypair } from '../../src/identity.js';
import { createChannelMessage, getChannel, CHANNEL_KIND } from '../../src/channels.js';

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

class FakeWS {
  constructor() { this.messages = []; this.readyState = 1; }
  send(data) { this.messages.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  ofType(t) { return this.messages.filter(m => m[0] === t); }
  clear() { this.messages = []; }
}

describe('CHAN — Channels', () => {
  let tmpDir, store, relay;
  let hamster, beaver, otter;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-spec-chan-'));
    store = new EventStore(tmpDir);
    relay = new NostrRelay(store);
    hamster = deriveKeypair(TEST_MNEMONIC, 0);
    beaver = deriveKeypair(TEST_MNEMONIC, 1);
    otter = deriveKeypair(TEST_MNEMONIC, 2);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  function connect() {
    const ws = new FakeWS();
    const conn = relay.handleConnect(ws, '127.0.0.1');
    return { ws, conn };
  }

  it('CHAN-01: Message sent to channel is received by all subscribers', () => {
    const { ws: ws1, conn: conn1 } = connect();
    const { ws: ws2, conn: conn2 } = connect();
    const { ws: ws3, conn: conn3 } = connect(); // sender

    // Agent 1 and 2 subscribe to #general
    relay.handleMessage(conn1, ['REQ', 'chan', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]);
    relay.handleMessage(conn2, ['REQ', 'chan', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]);
    ws1.clear();
    ws2.clear();

    // Agent 3 sends to #general
    const msg = createChannelMessage(otter.privateKey, 'general', 'Hello fleet!');
    relay.handleMessage(conn3, ['EVENT', msg]);

    // Both subscribers receive it
    expect(ws1.ofType('EVENT').length).toBe(1);
    expect(ws1.ofType('EVENT')[0][2].content).toBe('Hello fleet!');
    expect(getChannel(ws1.ofType('EVENT')[0][2])).toBe('general');

    expect(ws2.ofType('EVENT').length).toBe(1);
    expect(ws2.ofType('EVENT')[0][2].content).toBe('Hello fleet!');
  });

  it('CHAN-02: Message is NOT received by non-subscribers', () => {
    const { ws: ws1, conn: conn1 } = connect();
    const { ws: ws2, conn: conn2 } = connect();
    const { ws: ws3, conn: conn3 } = connect();

    // Agent 1 subscribes to #general
    relay.handleMessage(conn1, ['REQ', 'chan', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]);
    // Agent 2 subscribes to #builds (different channel)
    relay.handleMessage(conn2, ['REQ', 'chan', { kinds: [CHANNEL_KIND], '#channel': ['builds'] }]);
    ws1.clear();
    ws2.clear();

    // Agent 3 sends to #general
    const msg = createChannelMessage(otter.privateKey, 'general', 'General message');
    relay.handleMessage(conn3, ['EVENT', msg]);

    // Agent 1 (subscribed to #general) receives it
    expect(ws1.ofType('EVENT').length).toBe(1);

    // Agent 2 (subscribed to #builds) does NOT receive it
    expect(ws2.ofType('EVENT').length).toBe(0);
  });

  it('CHAN-03: Channel history is retrievable', () => {
    const { ws: ws1, conn: conn1 } = connect();

    // Send 5 messages to #general
    for (let i = 0; i < 5; i++) {
      const msg = createChannelMessage(beaver.privateKey, 'general', `Message ${i}`);
      relay.handleMessage(conn1, ['EVENT', msg]);
    }
    ws1.clear();

    // New connection subscribes — should get history via REQ
    const { ws: ws2, conn: conn2 } = connect();
    relay.handleMessage(conn2, ['REQ', 'history', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]);

    const events = ws2.ofType('EVENT');
    expect(events.length).toBe(5);

    // EOSE signals end of stored events
    const eose = ws2.ofType('EOSE');
    expect(eose.length).toBe(1);
  });

  it('CHAN-04: Multiple channels work independently', () => {
    const { ws: ws1, conn: conn1 } = connect(); // subscribes to #general
    const { ws: ws2, conn: conn2 } = connect(); // subscribes to #builds
    const { ws: ws3, conn: conn3 } = connect(); // subscribes to both
    const { ws: ws4, conn: conn4 } = connect(); // sender

    relay.handleMessage(conn1, ['REQ', 'c1', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]);
    relay.handleMessage(conn2, ['REQ', 'c2', { kinds: [CHANNEL_KIND], '#channel': ['builds'] }]);
    relay.handleMessage(conn3, ['REQ', 'c3', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]);
    relay.handleMessage(conn3, ['REQ', 'c4', { kinds: [CHANNEL_KIND], '#channel': ['builds'] }]);
    ws1.clear(); ws2.clear(); ws3.clear();

    // Send to #general
    relay.handleMessage(conn4, ['EVENT', createChannelMessage(hamster.privateKey, 'general', 'Gen msg')]);
    // Send to #builds
    relay.handleMessage(conn4, ['EVENT', createChannelMessage(beaver.privateKey, 'builds', 'Build msg')]);

    // Agent 1: only #general
    expect(ws1.ofType('EVENT').length).toBe(1);
    expect(ws1.ofType('EVENT')[0][2].content).toBe('Gen msg');

    // Agent 2: only #builds
    expect(ws2.ofType('EVENT').length).toBe(1);
    expect(ws2.ofType('EVENT')[0][2].content).toBe('Build msg');

    // Agent 3: both channels
    const a3events = ws3.ofType('EVENT');
    expect(a3events.length).toBe(2);
    const contents = a3events.map(e => e[2].content).sort();
    expect(contents).toEqual(['Build msg', 'Gen msg']);

    // Verify stored independently
    expect(store.query({ kinds: [CHANNEL_KIND], '#channel': ['general'] }).length).toBe(1);
    expect(store.query({ kinds: [CHANNEL_KIND], '#channel': ['builds'] }).length).toBe(1);
  });
});
