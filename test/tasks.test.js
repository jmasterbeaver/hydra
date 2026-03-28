import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import {
  createTaskAssignment,
  createTaskAck,
  createTaskResult,
  createTaskFailure,
  decryptTaskContent,
  getTaskId,
  getTaskTarget,
  getTaskType,
  TaskCoordinator,
  TASK_ASSIGN,
  TASK_ACK,
  TASK_RESULT,
  TASK_FAILURE,
  ACK_TIMEOUT_MS,
} from '../src/tasks.js';

const coordinatorSk = generateSecretKey();
const coordinatorPk = getPublicKey(coordinatorSk);
const workerSk = generateSecretKey();
const workerPk = getPublicKey(workerSk);

describe('Task event creation', () => {
  describe('createTaskAssignment', () => {
    it('creates a valid signed kind:20002 event', async () => {
      const event = await createTaskAssignment(coordinatorSk, workerPk, {
        type: 'build',
        payload: { target: 'relay' },
      });

      expect(event.kind).toBe(TASK_ASSIGN);
      expect(event.pubkey).toBe(coordinatorPk);
      expect(verifyEvent(event)).toBe(true);

      // Check tags
      expect(getTaskTarget(event)).toBe(workerPk);
      expect(getTaskType(event)).toBe('build');
      const taskId = getTaskId(event);
      expect(typeof taskId).toBe('string');
      expect(taskId.length).toBeGreaterThan(0);
    });

    it('encrypts content with NIP-04', async () => {
      const event = await createTaskAssignment(coordinatorSk, workerPk, {
        type: 'build',
        payload: { target: 'relay' },
      });

      // Content should be encrypted (not valid JSON directly)
      expect(() => JSON.parse(event.content)).toThrow();
      expect(event.content).toContain('?iv=');

      // Worker can decrypt
      const decrypted = await decryptTaskContent(workerSk, coordinatorPk, event.content);
      expect(decrypted.type).toBe('build');
      expect(decrypted.payload).toEqual({ target: 'relay' });
    });

    it('uses provided task ID', async () => {
      const event = await createTaskAssignment(coordinatorSk, workerPk, {
        id: 'custom-task-id',
        type: 'test',
        payload: {},
      });
      expect(getTaskId(event)).toBe('custom-task-id');
    });

    it('generates task ID if not provided', async () => {
      const e1 = await createTaskAssignment(coordinatorSk, workerPk, {
        type: 'test',
        payload: {},
      });
      const e2 = await createTaskAssignment(coordinatorSk, workerPk, {
        type: 'test',
        payload: {},
      });
      expect(getTaskId(e1)).not.toBe(getTaskId(e2));
    });
  });

  describe('createTaskAck', () => {
    it('creates a valid signed kind:20003 event', async () => {
      const event = await createTaskAck(workerSk, coordinatorPk, 'task-123');
      expect(event.kind).toBe(TASK_ACK);
      expect(event.pubkey).toBe(workerPk);
      expect(verifyEvent(event)).toBe(true);
      expect(getTaskId(event)).toBe('task-123');
      expect(getTaskTarget(event)).toBe(coordinatorPk);
    });

    it('content is encrypted and decryptable', async () => {
      const event = await createTaskAck(workerSk, coordinatorPk, 'task-123');
      const decrypted = await decryptTaskContent(coordinatorSk, workerPk, event.content);
      expect(decrypted.id).toBe('task-123');
      expect(decrypted.status).toBe('acked');
    });
  });

  describe('createTaskResult', () => {
    it('creates a valid signed kind:20004 event with result', async () => {
      const result = { output: 'build succeeded', artifacts: ['relay.js'] };
      const event = await createTaskResult(workerSk, coordinatorPk, 'task-123', result);
      expect(event.kind).toBe(TASK_RESULT);
      expect(verifyEvent(event)).toBe(true);
      expect(getTaskId(event)).toBe('task-123');

      const decrypted = await decryptTaskContent(coordinatorSk, workerPk, event.content);
      expect(decrypted.status).toBe('completed');
      expect(decrypted.result).toEqual(result);
    });
  });

  describe('createTaskFailure', () => {
    it('creates a valid signed kind:20005 event with error', async () => {
      const event = await createTaskFailure(workerSk, coordinatorPk, 'task-123', 'build failed: missing dep');
      expect(event.kind).toBe(TASK_FAILURE);
      expect(verifyEvent(event)).toBe(true);
      expect(getTaskId(event)).toBe('task-123');

      const decrypted = await decryptTaskContent(coordinatorSk, workerPk, event.content);
      expect(decrypted.status).toBe('failed');
      expect(decrypted.error).toBe('build failed: missing dep');
    });
  });

  describe('decryptTaskContent', () => {
    it('fails to decrypt with wrong key', async () => {
      const event = await createTaskAssignment(coordinatorSk, workerPk, {
        type: 'test',
        payload: { secret: true },
      });
      const wrongSk = generateSecretKey();
      await expect(
        decryptTaskContent(wrongSk, coordinatorPk, event.content)
      ).rejects.toThrow();
    });
  });

  describe('tag helpers', () => {
    it('getTaskId returns null for events without t tag', () => {
      expect(getTaskId({ tags: [] })).toBe(null);
    });
    it('getTaskTarget returns null for events without p tag', () => {
      expect(getTaskTarget({ tags: [] })).toBe(null);
    });
    it('getTaskType returns null for events without task-type tag', () => {
      expect(getTaskType({ tags: [] })).toBe(null);
    });
  });
});

describe('TaskCoordinator', () => {
  let coordinator;

  beforeEach(() => {
    vi.useFakeTimers();
    coordinator = new TaskCoordinator();
  });

  afterEach(() => {
    coordinator.destroy();
    vi.useRealTimers();
  });

  it('tracks assigned tasks as pending', () => {
    coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
    const task = coordinator.getTask('t1');
    expect(task.state).toBe('pending');
    expect(task.targetPubkey).toBe(workerPk);
    expect(task.attempts).toBe(1);
  });

  it('transitions to acked on handleAck', () => {
    coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
    const ok = coordinator.handleAck('t1');
    expect(ok).toBe(true);
    expect(coordinator.getTask('t1').state).toBe('acked');
  });

  it('transitions to completed on handleResult', () => {
    coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
    coordinator.handleAck('t1');
    const ok = coordinator.handleResult('t1', { output: 'done' });
    expect(ok).toBe(true);
    const task = coordinator.getTask('t1');
    expect(task.state).toBe('completed');
    expect(task.result).toEqual({ output: 'done' });
  });

  it('transitions to failed on handleFailure', () => {
    coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
    coordinator.handleAck('t1');
    const ok = coordinator.handleFailure('t1', 'crash');
    expect(ok).toBe(true);
    const task = coordinator.getTask('t1');
    expect(task.state).toBe('failed');
    expect(task.error).toBe('crash');
  });

  it('allows result without prior ack (fast worker)', () => {
    coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
    const ok = coordinator.handleResult('t1', { output: 'done' });
    expect(ok).toBe(true);
    expect(coordinator.getTask('t1').state).toBe('completed');
  });

  it('rejects duplicate ack', () => {
    coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
    coordinator.handleAck('t1');
    expect(coordinator.handleAck('t1')).toBe(false);
  });

  it('rejects result on already completed task', () => {
    coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
    coordinator.handleResult('t1', 'first');
    expect(coordinator.handleResult('t1', 'second')).toBe(false);
  });

  it('returns null for unknown task', () => {
    expect(coordinator.getTask('nonexistent')).toBe(null);
  });

  describe('ack timeout', () => {
    it('fires timeout callback after ACK_TIMEOUT_MS', () => {
      const onTimeout = vi.fn();
      coordinator.onTimeout(onTimeout);
      coordinator.trackAssignment('t1', { type: 'build' }, workerPk);

      expect(onTimeout).not.toHaveBeenCalled();
      vi.advanceTimersByTime(ACK_TIMEOUT_MS);
      expect(onTimeout).toHaveBeenCalledWith('t1', { type: 'build' }, workerPk, 1);
      expect(coordinator.getTask('t1').state).toBe('timeout');
    });

    it('does not fire timeout if acked in time', () => {
      const onTimeout = vi.fn();
      coordinator.onTimeout(onTimeout);
      coordinator.trackAssignment('t1', { type: 'build' }, workerPk);

      vi.advanceTimersByTime(ACK_TIMEOUT_MS - 100);
      coordinator.handleAck('t1');

      vi.advanceTimersByTime(200);
      expect(onTimeout).not.toHaveBeenCalled();
      expect(coordinator.getTask('t1').state).toBe('acked');
    });

    it('does not fire timeout if result arrives before ack', () => {
      const onTimeout = vi.fn();
      coordinator.onTimeout(onTimeout);
      coordinator.trackAssignment('t1', { type: 'build' }, workerPk);

      vi.advanceTimersByTime(ACK_TIMEOUT_MS - 100);
      coordinator.handleResult('t1', 'fast');

      vi.advanceTimersByTime(200);
      expect(onTimeout).not.toHaveBeenCalled();
    });

    it('increments attempts on re-assignment', () => {
      const onTimeout = vi.fn();
      coordinator.onTimeout(onTimeout);

      coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
      vi.advanceTimersByTime(ACK_TIMEOUT_MS);
      expect(onTimeout).toHaveBeenCalledTimes(1);
      expect(coordinator.getTask('t1').attempts).toBe(1);

      // Re-assign (simulating re-queue)
      coordinator.trackAssignment('t1', { type: 'build' }, workerPk);
      expect(coordinator.getTask('t1').state).toBe('pending');
      expect(coordinator.getTask('t1').attempts).toBe(2);

      vi.advanceTimersByTime(ACK_TIMEOUT_MS);
      expect(onTimeout).toHaveBeenCalledTimes(2);
      expect(onTimeout).toHaveBeenLastCalledWith('t1', { type: 'build' }, workerPk, 2);
    });
  });

  describe('getTasksByState', () => {
    it('filters tasks by state', () => {
      coordinator.trackAssignment('t1', { type: 'a' }, workerPk);
      coordinator.trackAssignment('t2', { type: 'b' }, workerPk);
      coordinator.trackAssignment('t3', { type: 'c' }, workerPk);
      coordinator.handleAck('t2');
      coordinator.handleResult('t3', 'done');

      expect(coordinator.getTasksByState('pending').length).toBe(1);
      expect(coordinator.getTasksByState('acked').length).toBe(1);
      expect(coordinator.getTasksByState('completed').length).toBe(1);
    });
  });

  describe('getStats', () => {
    it('returns counts by state', () => {
      coordinator.trackAssignment('t1', { type: 'a' }, workerPk);
      coordinator.trackAssignment('t2', { type: 'b' }, workerPk);
      coordinator.handleAck('t1');
      coordinator.handleResult('t1', 'done');

      const stats = coordinator.getStats();
      expect(stats.pending).toBe(1);
      expect(stats.completed).toBe(1);
    });
  });

  describe('full workflow', () => {
    it('assign → ack → complete', async () => {
      // Coordinator assigns
      const assignEvent = await createTaskAssignment(coordinatorSk, workerPk, {
        id: 'workflow-1',
        type: 'build',
        payload: { target: 'relay' },
      });
      coordinator.trackAssignment('workflow-1', { type: 'build', payload: { target: 'relay' } }, workerPk);

      // Worker decrypts and acks
      const taskData = await decryptTaskContent(workerSk, coordinatorPk, assignEvent.content);
      expect(taskData.type).toBe('build');

      const ackEvent = await createTaskAck(workerSk, coordinatorPk, 'workflow-1');
      coordinator.handleAck(getTaskId(ackEvent));
      expect(coordinator.getTask('workflow-1').state).toBe('acked');

      // Worker completes
      const resultEvent = await createTaskResult(workerSk, coordinatorPk, 'workflow-1', { built: true });
      coordinator.handleResult(getTaskId(resultEvent), { built: true });
      expect(coordinator.getTask('workflow-1').state).toBe('completed');
      expect(coordinator.getTask('workflow-1').result).toEqual({ built: true });
    });

    it('assign → timeout → re-assign → ack → fail', async () => {
      const onTimeout = vi.fn();
      coordinator.onTimeout(onTimeout);

      coordinator.trackAssignment('wf-2', { type: 'test' }, workerPk);
      vi.advanceTimersByTime(ACK_TIMEOUT_MS);
      expect(coordinator.getTask('wf-2').state).toBe('timeout');

      // Re-assign
      coordinator.trackAssignment('wf-2', { type: 'test' }, workerPk);
      expect(coordinator.getTask('wf-2').state).toBe('pending');
      expect(coordinator.getTask('wf-2').attempts).toBe(2);

      coordinator.handleAck('wf-2');
      coordinator.handleFailure('wf-2', 'test failed');
      expect(coordinator.getTask('wf-2').state).toBe('failed');
      expect(coordinator.getTask('wf-2').error).toBe('test failed');
    });
  });
});
