/**
 * End-to-end integration test for the Hydra Protocol stack.
 *
 * Exercises the full lifecycle:
 *   1. Relay + event store setup
 *   2. Two agents (Hamster + Beaver) with real BIP32-derived keypairs
 *   3. Kind:0 metadata publishing
 *   4. Heartbeat presence
 *   5. Task assignment → ack → complete
 *   6. Channel messaging
 *   7. File transfer
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventStore } from '../src/event-store.js';
import { NostrRelay } from '../src/nostr.js';
import { deriveKeypair, createMetadataEvent, FLEET } from '../src/identity.js';
import { PresenceManager, createHeartbeatEvent, PRESENCE_KIND } from '../src/presence.js';
import {
  createTaskAssignment, createTaskAck, createTaskResult,
  decryptTaskContent, getTaskId, TaskCoordinator,
  TASK_ASSIGN, TASK_ACK, TASK_RESULT,
} from '../src/tasks.js';
import { createChannelMessage, getChannel, CHANNEL_KIND } from '../src/channels.js';
import {
  writeAndCreateEvent, verifyFileTransfer, FILE_TRANSFER_KIND,
} from '../src/file-transfer.js';

// Fixed test mnemonic
const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

/** Fake WebSocket */
class FakeWS {
  constructor() {
    this.messages = [];
    this.readyState = 1;
  }
  send(data) { this.messages.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  ofType(type) { return this.messages.filter(m => m[0] === type); }
  get last() { return this.messages[this.messages.length - 1]; }
  clear() { this.messages = []; }
}

describe('Hydra Protocol Integration', () => {
  let tmpDir;
  let store;
  let relay;

  // Hamster (coordinator) and Beaver (worker) keypairs
  let hamster;
  let beaver;

  // Connections
  let hamsterWs, hamsterConn;
  let beaverWs, beaverConn;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-integration-'));
    store = new EventStore(tmpDir);
    relay = new NostrRelay(store);

    hamster = deriveKeypair(TEST_MNEMONIC, 0); // index 0 = Hamster
    beaver = deriveKeypair(TEST_MNEMONIC, 1);  // index 1 = Beaver

    hamsterWs = new FakeWS();
    hamsterConn = relay.handleConnect(hamsterWs, '127.0.0.1');

    beaverWs = new FakeWS();
    beaverConn = relay.handleConnect(beaverWs, '127.0.0.1');
  });

  afterEach(() => {
    relay.handleDisconnect(hamsterConn);
    relay.handleDisconnect(beaverConn);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  // Helper: publish event from a connection
  function publish(conn, event) {
    relay.handleMessage(conn, ['EVENT', event]);
  }

  // Helper: subscribe
  function subscribe(conn, subId, ...filters) {
    relay.handleMessage(conn, ['REQ', subId, ...filters]);
  }

  it('Step 1-2: Both agents connect to relay', () => {
    expect(relay.getStats().connections).toBe(2);
  });

  it('Step 3: Both agents publish kind:0 metadata', () => {
    // Subscribe Beaver to all metadata
    subscribe(beaverConn, 'meta', { kinds: [0] });
    beaverWs.clear();

    // Hamster publishes metadata
    const hamsterMeta = createMetadataEvent(hamster.privateKey, {
      name: 'Hamster',
      about: 'Coordinator of J Master Family fleet',
      emoji: FLEET[0].emoji,
    });
    publish(hamsterConn, hamsterMeta);

    // Verify stored
    const ok = hamsterWs.ofType('OK');
    expect(ok.length).toBe(1);
    expect(ok[0][2]).toBe(true);

    // Beaver should receive it
    const received = beaverWs.ofType('EVENT');
    expect(received.length).toBe(1);
    expect(received[0][2].pubkey).toBe(hamster.publicKey);
    const profile = JSON.parse(received[0][2].content);
    expect(profile.name).toBe('Hamster');

    // Beaver publishes metadata
    beaverWs.clear();
    const beaverMeta = createMetadataEvent(beaver.privateKey, {
      name: 'Beaver',
      about: 'Builder of J Master Family fleet',
      emoji: FLEET[1].emoji,
    });
    publish(beaverConn, beaverMeta);

    // Both metadata events in store
    const allMeta = store.query({ kinds: [0] });
    expect(allMeta.length).toBe(2);
  });

  it('Step 4: Presence heartbeats are published and tracked', () => {
    const pm = new PresenceManager();

    // Subscribe to presence events
    subscribe(hamsterConn, 'presence', { kinds: [PRESENCE_KIND] });
    hamsterWs.clear();

    // Beaver publishes heartbeat
    const heartbeat = createHeartbeatEvent(beaver.privateKey);
    publish(beaverConn, heartbeat);

    // Hamster receives it
    const received = hamsterWs.ofType('EVENT');
    expect(received.length).toBe(1);
    expect(received[0][2].kind).toBe(PRESENCE_KIND);

    // Feed to presence manager
    pm.handleEvent(received[0][2]);
    expect(pm.isOnline(beaver.publicKey)).toBe(true);
    expect(pm.isOnline(hamster.publicKey)).toBe(false); // hasn't sent one yet

    // Hamster heartbeat
    const hamsterHb = createHeartbeatEvent(hamster.privateKey);
    pm.handleEvent(hamsterHb);
    expect(pm.isOnline(hamster.publicKey)).toBe(true);

    const online = pm.getOnlineAgents();
    expect(online.length).toBe(2);
  });

  it('Step 5-6: Hamster assigns task → Beaver acks → completes', async () => {
    const coordinator = new TaskCoordinator();

    // Both subscribe to task events directed at them
    subscribe(hamsterConn, 'my-tasks', { kinds: [TASK_ACK, TASK_RESULT], '#p': [hamster.publicKey] });
    subscribe(beaverConn, 'my-tasks', { kinds: [TASK_ASSIGN], '#p': [beaver.publicKey] });
    hamsterWs.clear();
    beaverWs.clear();

    // 1. Hamster assigns task to Beaver
    const assignEvent = await createTaskAssignment(hamster.privateKey, beaver.publicKey, {
      id: 'task-001',
      type: 'build',
      payload: { target: 'relay', branch: 'main' },
    });
    publish(hamsterConn, assignEvent);
    coordinator.trackAssignment('task-001', { type: 'build' }, beaver.publicKey);

    // Beaver receives assignment
    const beaverReceived = beaverWs.ofType('EVENT');
    expect(beaverReceived.length).toBe(1);
    const assignedEvent = beaverReceived[0][2];
    expect(assignedEvent.kind).toBe(TASK_ASSIGN);
    expect(getTaskId(assignedEvent)).toBe('task-001');

    // Beaver decrypts task payload
    const taskData = await decryptTaskContent(beaver.privateKey, hamster.publicKey, assignedEvent.content);
    expect(taskData.type).toBe('build');
    expect(taskData.payload.target).toBe('relay');

    // 2. Beaver acks
    const ackEvent = await createTaskAck(beaver.privateKey, hamster.publicKey, 'task-001');
    publish(beaverConn, ackEvent);
    coordinator.handleAck('task-001');
    expect(coordinator.getTask('task-001').state).toBe('acked');

    // Hamster receives ack
    const hamsterReceived = hamsterWs.ofType('EVENT');
    expect(hamsterReceived.length).toBe(1);
    expect(hamsterReceived[0][2].kind).toBe(TASK_ACK);

    // 3. Beaver completes
    hamsterWs.clear();
    const resultEvent = await createTaskResult(beaver.privateKey, hamster.publicKey, 'task-001', {
      success: true,
      output: 'relay built successfully',
    });
    publish(beaverConn, resultEvent);
    coordinator.handleResult('task-001', { success: true });
    expect(coordinator.getTask('task-001').state).toBe('completed');

    // Hamster receives result
    const resultReceived = hamsterWs.ofType('EVENT');
    expect(resultReceived.length).toBe(1);
    const resultPayload = await decryptTaskContent(
      hamster.privateKey, beaver.publicKey, resultReceived[0][2].content
    );
    expect(resultPayload.status).toBe('completed');
    expect(resultPayload.result.output).toBe('relay built successfully');
  });

  it('Step 7: Beaver sends a channel message, Hamster receives it', () => {
    // Both subscribe to #general
    subscribe(hamsterConn, 'chan-general', { kinds: [CHANNEL_KIND], '#channel': ['general'] });
    subscribe(beaverConn, 'chan-general', { kinds: [CHANNEL_KIND], '#channel': ['general'] });
    hamsterWs.clear();
    beaverWs.clear();

    // Beaver sends message
    const msg = createChannelMessage(beaver.privateKey, 'general', 'Build complete, relay is up!');
    publish(beaverConn, msg);

    // Hamster receives it
    const received = hamsterWs.ofType('EVENT');
    expect(received.length).toBe(1);
    expect(received[0][2].content).toBe('Build complete, relay is up!');
    expect(getChannel(received[0][2])).toBe('general');
    expect(received[0][2].pubkey).toBe(beaver.publicKey);

    // Beaver does NOT receive own message (relay excludes sender)
    expect(beaverWs.ofType('EVENT').length).toBe(0);
  });

  it('Step 8: File transfer with SHA256 verification', () => {
    const sharedDir = path.join(tmpDir, 'shared');

    // Beaver subscribes to file events
    subscribe(beaverConn, 'files', { kinds: [FILE_TRANSFER_KIND] });
    beaverWs.clear();

    // Hamster writes a file and publishes transfer event
    const fileContent = 'fleet-config: { agents: [hamster, beaver] }';
    const { event: ftEvent } = writeAndCreateEvent(
      hamster.privateKey, sharedDir, 'fleet-config.yaml', fileContent
    );
    publish(hamsterConn, ftEvent);

    // Beaver receives file event
    const received = beaverWs.ofType('EVENT');
    expect(received.length).toBe(1);
    expect(received[0][2].kind).toBe(FILE_TRANSFER_KIND);

    // Beaver verifies the file
    const verification = verifyFileTransfer(received[0][2], sharedDir);
    expect(verification.valid).toBe(true);
  });

  it('Full lifecycle: metadata → presence → task → channel → file', async () => {
    // This test exercises all protocols in sequence

    // --- Metadata ---
    const hamsterMeta = createMetadataEvent(hamster.privateKey, {
      name: 'Hamster', about: 'Coordinator', emoji: FLEET[0].emoji,
    });
    const beaverMeta = createMetadataEvent(beaver.privateKey, {
      name: 'Beaver', about: 'Builder', emoji: FLEET[1].emoji,
    });
    publish(hamsterConn, hamsterMeta);
    publish(beaverConn, beaverMeta);

    // --- Presence ---
    publish(hamsterConn, createHeartbeatEvent(hamster.privateKey));
    publish(beaverConn, createHeartbeatEvent(beaver.privateKey));

    // --- Subscribe to all relevant events ---
    subscribe(hamsterConn, 'all', { kinds: [TASK_ACK, TASK_RESULT] , '#p': [hamster.publicKey] });
    subscribe(beaverConn, 'tasks', { kinds: [TASK_ASSIGN], '#p': [beaver.publicKey] });
    subscribe(hamsterConn, 'chan', { kinds: [CHANNEL_KIND], '#channel': ['general'] });
    subscribe(beaverConn, 'chan', { kinds: [CHANNEL_KIND], '#channel': ['general'] });
    subscribe(beaverConn, 'files', { kinds: [FILE_TRANSFER_KIND] });
    hamsterWs.clear();
    beaverWs.clear();

    // --- Task: Hamster → Beaver ---
    const assign = await createTaskAssignment(hamster.privateKey, beaver.publicKey, {
      id: 'lifecycle-task',
      type: 'deploy',
      payload: { service: 'relay' },
    });
    publish(hamsterConn, assign);

    const ack = await createTaskAck(beaver.privateKey, hamster.publicKey, 'lifecycle-task');
    publish(beaverConn, ack);

    const result = await createTaskResult(beaver.privateKey, hamster.publicKey, 'lifecycle-task', { deployed: true });
    publish(beaverConn, result);

    // --- Channel message ---
    const chanMsg = createChannelMessage(beaver.privateKey, 'general', 'Deploy complete!');
    publish(beaverConn, chanMsg);

    // --- File transfer ---
    const sharedDir = path.join(tmpDir, 'shared');
    const { event: ftEvent } = writeAndCreateEvent(
      beaver.privateKey, sharedDir, 'deploy-log.txt', 'deployed relay at 2026-03-26'
    );
    publish(beaverConn, ftEvent);

    // --- Verify everything stored ---
    expect(store.query({ kinds: [0] }).length).toBe(2);                     // 2 metadata
    expect(store.query({ kinds: [PRESENCE_KIND] }).length).toBe(2);         // 2 heartbeats
    expect(store.query({ kinds: [TASK_ASSIGN] }).length).toBe(1);           // 1 assignment
    expect(store.query({ kinds: [TASK_ACK] }).length).toBe(1);              // 1 ack
    expect(store.query({ kinds: [TASK_RESULT] }).length).toBe(1);           // 1 result
    expect(store.query({ kinds: [CHANNEL_KIND] }).length).toBe(1);          // 1 channel msg
    expect(store.query({ kinds: [FILE_TRANSFER_KIND] }).length).toBe(1);    // 1 file transfer

    // Hamster should have received: ack, result, channel msg (3 events)
    const hamsterEvents = hamsterWs.ofType('EVENT');
    expect(hamsterEvents.length).toBe(3);

    // Beaver should have received: task assignment, channel msg from self is excluded,
    // file transfer from self is excluded — so just the task assignment
    // Wait — Beaver subscribed to tasks (#p = beaver.publicKey) and files.
    // Beaver sent the file transfer himself, so relay excludes it.
    // Beaver also subscribed to chan:general, but sent the channel msg himself.
    // So Beaver gets: task assignment only.
    const beaverEvents = beaverWs.ofType('EVENT');
    expect(beaverEvents.length).toBe(1);
    expect(beaverEvents[0][2].kind).toBe(TASK_ASSIGN);

    // Verify file
    const ftEvents = store.query({ kinds: [FILE_TRANSFER_KIND] });
    expect(verifyFileTransfer(ftEvents[0], sharedDir).valid).toBe(true);

    // Total events in store
    expect(store.size).toBe(9); // 2 meta + 2 presence + 3 task + 1 channel + 1 file
  });
});
