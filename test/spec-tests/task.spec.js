/**
 * Hydra Protocol Spec — TASK Tests
 *
 * TASK-01: Coordinator assigns task, worker receives it
 * TASK-02: Worker acks within 3 seconds
 * TASK-03: Unacked task triggers timeout callback
 * TASK-04: Worker completes task, coordinator receives result
 * TASK-05: Task payload is NIP-04 encrypted (ciphertext != plaintext)
 * TASK-06: Task failure is reported correctly
 * TASK-07: Re-assigned task increments attempt counter
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { generateSecretKey, getPublicKey } from 'nostr-tools';
import { EventStore } from '../../src/event-store.js';
import { NostrRelay } from '../../src/nostr.js';
import { deriveKeypair } from '../../src/identity.js';
import {
  createTaskAssignment, createTaskAck, createTaskResult, createTaskFailure,
  decryptTaskContent, getTaskId, getTaskTarget,
  TaskCoordinator,
  TASK_ASSIGN, TASK_ACK, TASK_RESULT, TASK_FAILURE, ACK_TIMEOUT_MS,
} from '../../src/tasks.js';

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

class FakeWS {
  constructor() { this.messages = []; this.readyState = 1; }
  send(data) { this.messages.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
  ofType(t) { return this.messages.filter(m => m[0] === t); }
  clear() { this.messages = []; }
}

describe('TASK — Task Protocol', () => {
  let tmpDir, store, relay;
  let hamster, beaver;
  let hamsterWs, hamsterConn, beaverWs, beaverConn;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-spec-task-'));
    store = new EventStore(tmpDir);
    relay = new NostrRelay(store);
    hamster = deriveKeypair(TEST_MNEMONIC, 0);
    beaver = deriveKeypair(TEST_MNEMONIC, 1);

    hamsterWs = new FakeWS();
    hamsterConn = relay.handleConnect(hamsterWs, '127.0.0.1');
    beaverWs = new FakeWS();
    beaverConn = relay.handleConnect(beaverWs, '127.0.0.1');

    // Subscribe each to task events targeted at them
    relay.handleMessage(hamsterConn, ['REQ', 'tasks', { kinds: [TASK_ACK, TASK_RESULT, TASK_FAILURE], '#p': [hamster.publicKey] }]);
    relay.handleMessage(beaverConn, ['REQ', 'tasks', { kinds: [TASK_ASSIGN], '#p': [beaver.publicKey] }]);
    hamsterWs.clear();
    beaverWs.clear();
  });

  afterEach(() => {
    relay.handleDisconnect(hamsterConn);
    relay.handleDisconnect(beaverConn);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('TASK-01: Coordinator assigns task, worker receives it', async () => {
    const event = await createTaskAssignment(hamster.privateKey, beaver.publicKey, {
      id: 'spec-task-01', type: 'build', payload: { target: 'relay' },
    });
    relay.handleMessage(hamsterConn, ['EVENT', event]);

    // Beaver receives assignment
    const received = beaverWs.ofType('EVENT');
    expect(received.length).toBe(1);
    expect(received[0][2].kind).toBe(TASK_ASSIGN);
    expect(getTaskId(received[0][2])).toBe('spec-task-01');
    expect(getTaskTarget(received[0][2])).toBe(beaver.publicKey);
  });

  it('TASK-02: Worker acks within 3 seconds', async () => {
    vi.useFakeTimers();
    const coordinator = new TaskCoordinator();

    const assign = await createTaskAssignment(hamster.privateKey, beaver.publicKey, {
      id: 'spec-task-02', type: 'test', payload: {},
    });
    relay.handleMessage(hamsterConn, ['EVENT', assign]);
    coordinator.trackAssignment('spec-task-02', { type: 'test' }, beaver.publicKey);

    // Ack arrives at 2s (within 3s window)
    vi.advanceTimersByTime(2000);
    const ack = await createTaskAck(beaver.privateKey, hamster.publicKey, 'spec-task-02');
    relay.handleMessage(beaverConn, ['EVENT', ack]);
    coordinator.handleAck('spec-task-02');

    expect(coordinator.getTask('spec-task-02').state).toBe('acked');
    expect(ACK_TIMEOUT_MS).toBe(3000);

    coordinator.destroy();
    vi.useRealTimers();
  });

  it('TASK-03: Unacked task triggers timeout callback', () => {
    vi.useFakeTimers();
    const coordinator = new TaskCoordinator();
    const onTimeout = vi.fn();
    coordinator.onTimeout(onTimeout);

    coordinator.trackAssignment('spec-task-03', { type: 'build' }, beaver.publicKey);

    // Before timeout
    vi.advanceTimersByTime(ACK_TIMEOUT_MS - 1);
    expect(onTimeout).not.toHaveBeenCalled();

    // At timeout
    vi.advanceTimersByTime(1);
    expect(onTimeout).toHaveBeenCalledTimes(1);
    expect(onTimeout).toHaveBeenCalledWith('spec-task-03', { type: 'build' }, beaver.publicKey, 1);
    expect(coordinator.getTask('spec-task-03').state).toBe('timeout');

    coordinator.destroy();
    vi.useRealTimers();
  });

  it('TASK-04: Worker completes task, coordinator receives result', async () => {
    // Assign
    const assign = await createTaskAssignment(hamster.privateKey, beaver.publicKey, {
      id: 'spec-task-04', type: 'build', payload: {},
    });
    relay.handleMessage(hamsterConn, ['EVENT', assign]);

    // Ack
    const ack = await createTaskAck(beaver.privateKey, hamster.publicKey, 'spec-task-04');
    relay.handleMessage(beaverConn, ['EVENT', ack]);

    // Complete
    hamsterWs.clear();
    const result = await createTaskResult(beaver.privateKey, hamster.publicKey, 'spec-task-04', {
      output: 'build succeeded', artifacts: ['relay.js'],
    });
    relay.handleMessage(beaverConn, ['EVENT', result]);

    // Coordinator receives result
    const received = hamsterWs.ofType('EVENT');
    expect(received.length).toBe(1);
    expect(received[0][2].kind).toBe(TASK_RESULT);

    // Decrypt and verify result payload
    const payload = await decryptTaskContent(
      hamster.privateKey, beaver.publicKey, received[0][2].content
    );
    expect(payload.status).toBe('completed');
    expect(payload.result.output).toBe('build succeeded');
  });

  it('TASK-05: Task payload is NIP-04 encrypted (ciphertext != plaintext)', async () => {
    const event = await createTaskAssignment(hamster.privateKey, beaver.publicKey, {
      id: 'spec-task-05', type: 'secret-op', payload: { password: 'hunter2' },
    });

    // Content is encrypted — not valid JSON, contains ?iv=
    expect(() => JSON.parse(event.content)).toThrow();
    expect(event.content).toContain('?iv=');

    // Does NOT contain plaintext
    expect(event.content).not.toContain('hunter2');
    expect(event.content).not.toContain('secret-op');

    // But decrypts correctly
    const decrypted = await decryptTaskContent(beaver.privateKey, hamster.publicKey, event.content);
    expect(decrypted.payload.password).toBe('hunter2');
  });

  it('TASK-06: Task failure is reported correctly', async () => {
    // Assign + ack
    const assign = await createTaskAssignment(hamster.privateKey, beaver.publicKey, {
      id: 'spec-task-06', type: 'deploy', payload: {},
    });
    relay.handleMessage(hamsterConn, ['EVENT', assign]);
    const ack = await createTaskAck(beaver.privateKey, hamster.publicKey, 'spec-task-06');
    relay.handleMessage(beaverConn, ['EVENT', ack]);

    // Fail
    hamsterWs.clear();
    const fail = await createTaskFailure(beaver.privateKey, hamster.publicKey, 'spec-task-06', 'deploy crashed: OOM');
    relay.handleMessage(beaverConn, ['EVENT', fail]);

    const received = hamsterWs.ofType('EVENT');
    expect(received.length).toBe(1);
    expect(received[0][2].kind).toBe(TASK_FAILURE);

    const payload = await decryptTaskContent(
      hamster.privateKey, beaver.publicKey, received[0][2].content
    );
    expect(payload.status).toBe('failed');
    expect(payload.error).toBe('deploy crashed: OOM');
  });

  it('TASK-07: Re-assigned task increments attempt counter', () => {
    vi.useFakeTimers();
    const coordinator = new TaskCoordinator();
    const onTimeout = vi.fn();
    coordinator.onTimeout(onTimeout);

    // First attempt
    coordinator.trackAssignment('spec-task-07', { type: 'build' }, beaver.publicKey);
    expect(coordinator.getTask('spec-task-07').attempts).toBe(1);
    vi.advanceTimersByTime(ACK_TIMEOUT_MS);
    expect(coordinator.getTask('spec-task-07').state).toBe('timeout');

    // Re-assign (second attempt)
    coordinator.trackAssignment('spec-task-07', { type: 'build' }, beaver.publicKey);
    expect(coordinator.getTask('spec-task-07').attempts).toBe(2);
    expect(coordinator.getTask('spec-task-07').state).toBe('pending');
    vi.advanceTimersByTime(ACK_TIMEOUT_MS);

    // Third attempt
    coordinator.trackAssignment('spec-task-07', { type: 'build' }, beaver.publicKey);
    expect(coordinator.getTask('spec-task-07').attempts).toBe(3);

    coordinator.destroy();
    vi.useRealTimers();
  });
});
