/**
 * Task Protocol — Assign, acknowledge, complete, and fail tasks between agents.
 *
 * Event kinds:
 *   20002 — task assignment (coordinator → worker)
 *   20003 — task acknowledgment (worker → coordinator)
 *   20004 — task result (worker → coordinator)
 *   20005 — task failure (worker → coordinator)
 *
 * Each task event includes:
 *   tags: [['p', targetPubkey], ['t', taskId], ['task-type', type]]
 *   content: NIP-04 encrypted JSON payload
 *
 * Workflow:
 *   1. Coordinator assigns task (kind:20002)
 *   2. Worker acks within 3s (kind:20003) or task is re-queued
 *   3. Worker completes (kind:20004) or fails (kind:20005)
 */
import { finalizeEvent, nip04 } from 'nostr-tools';
import crypto from 'crypto';

export const TASK_ASSIGN = 20002;
export const TASK_ACK = 20003;
export const TASK_RESULT = 20004;
export const TASK_FAILURE = 20005;
export const ACK_TIMEOUT_MS = 3000;

/**
 * Create a task assignment event (kind:20002).
 * Content is NIP-04 encrypted from sender to target.
 */
export async function createTaskAssignment(senderPrivateKey, targetPubkey, task) {
  const taskId = task.id || crypto.randomUUID();
  const payload = JSON.stringify({
    id: taskId,
    type: task.type,
    payload: task.payload,
    timeout: task.timeout || null,
  });
  const encrypted = await nip04.encrypt(senderPrivateKey, targetPubkey, payload);
  return finalizeEvent({
    kind: TASK_ASSIGN,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['p', targetPubkey],
      ['t', taskId],
      ['task-type', task.type],
    ],
    content: encrypted,
  }, senderPrivateKey);
}

/**
 * Create a task acknowledgment event (kind:20003).
 */
export async function createTaskAck(workerPrivateKey, coordinatorPubkey, taskId) {
  const payload = JSON.stringify({ id: taskId, status: 'acked' });
  const encrypted = await nip04.encrypt(workerPrivateKey, coordinatorPubkey, payload);
  return finalizeEvent({
    kind: TASK_ACK,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['p', coordinatorPubkey],
      ['t', taskId],
    ],
    content: encrypted,
  }, workerPrivateKey);
}

/**
 * Create a task result event (kind:20004).
 */
export async function createTaskResult(workerPrivateKey, coordinatorPubkey, taskId, result) {
  const payload = JSON.stringify({ id: taskId, status: 'completed', result });
  const encrypted = await nip04.encrypt(workerPrivateKey, coordinatorPubkey, payload);
  return finalizeEvent({
    kind: TASK_RESULT,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['p', coordinatorPubkey],
      ['t', taskId],
    ],
    content: encrypted,
  }, workerPrivateKey);
}

/**
 * Create a task failure event (kind:20005).
 */
export async function createTaskFailure(workerPrivateKey, coordinatorPubkey, taskId, error) {
  const payload = JSON.stringify({ id: taskId, status: 'failed', error });
  const encrypted = await nip04.encrypt(workerPrivateKey, coordinatorPubkey, payload);
  return finalizeEvent({
    kind: TASK_FAILURE,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['p', coordinatorPubkey],
      ['t', taskId],
    ],
    content: encrypted,
  }, workerPrivateKey);
}

/**
 * Decrypt task event content using recipient's private key and sender's pubkey.
 */
export async function decryptTaskContent(recipientPrivateKey, senderPubkey, encryptedContent) {
  const json = await nip04.decrypt(recipientPrivateKey, senderPubkey, encryptedContent);
  return JSON.parse(json);
}

/**
 * Extract the task ID from a task event's tags.
 */
export function getTaskId(event) {
  const tag = event.tags.find(t => t[0] === 't');
  return tag ? tag[1] : null;
}

/**
 * Extract the target pubkey from a task event's tags.
 */
export function getTaskTarget(event) {
  const tag = event.tags.find(t => t[0] === 'p');
  return tag ? tag[1] : null;
}

/**
 * Extract the task type from a task event's tags.
 */
export function getTaskType(event) {
  const tag = event.tags.find(t => t[0] === 'task-type');
  return tag ? tag[1] : null;
}

// ——— Task states ———
const TASK_STATE_PENDING = 'pending';
const TASK_STATE_ACKED = 'acked';
const TASK_STATE_COMPLETED = 'completed';
const TASK_STATE_FAILED = 'failed';
const TASK_STATE_TIMEOUT = 'timeout';

/**
 * TaskCoordinator — Tracks assigned tasks, handles ack timeout and re-queue.
 *
 * Used by the coordinator agent (Hamster).
 */
export class TaskCoordinator {
  constructor() {
    this.tasks = new Map(); // taskId → { task, targetPubkey, state, assignedAt, ackTimer, attempts }
    this._onTimeout = null;
  }

  /**
   * Set a callback for when a task times out waiting for ack.
   * Callback receives (taskId, task, targetPubkey, attempts).
   */
  onTimeout(fn) {
    this._onTimeout = fn;
  }

  /**
   * Track a newly assigned task. Starts the ack timeout timer.
   */
  trackAssignment(taskId, task, targetPubkey) {
    const existing = this.tasks.get(taskId);
    const attempts = existing ? existing.attempts + 1 : 1;

    // Clear any existing timer
    if (existing?.ackTimer) {
      clearTimeout(existing.ackTimer);
    }

    const ackTimer = setTimeout(() => {
      const entry = this.tasks.get(taskId);
      if (entry && entry.state === TASK_STATE_PENDING) {
        entry.state = TASK_STATE_TIMEOUT;
        entry.ackTimer = null;
        if (this._onTimeout) {
          this._onTimeout(taskId, entry.task, entry.targetPubkey, entry.attempts);
        }
      }
    }, ACK_TIMEOUT_MS);

    this.tasks.set(taskId, {
      task,
      targetPubkey,
      state: TASK_STATE_PENDING,
      assignedAt: Date.now(),
      ackTimer,
      attempts,
    });
  }

  /**
   * Handle an ack from a worker. Clears the ack timeout.
   * Returns true if the ack was expected, false otherwise.
   */
  handleAck(taskId) {
    const entry = this.tasks.get(taskId);
    if (!entry || entry.state !== TASK_STATE_PENDING) return false;
    clearTimeout(entry.ackTimer);
    entry.ackTimer = null;
    entry.state = TASK_STATE_ACKED;
    return true;
  }

  /**
   * Handle a result from a worker.
   * Returns true if the result was expected.
   */
  handleResult(taskId, result) {
    const entry = this.tasks.get(taskId);
    if (!entry || (entry.state !== TASK_STATE_ACKED && entry.state !== TASK_STATE_PENDING)) return false;
    if (entry.ackTimer) clearTimeout(entry.ackTimer);
    entry.ackTimer = null;
    entry.state = TASK_STATE_COMPLETED;
    entry.result = result;
    return true;
  }

  /**
   * Handle a failure from a worker.
   * Returns true if the failure was expected.
   */
  handleFailure(taskId, error) {
    const entry = this.tasks.get(taskId);
    if (!entry || (entry.state !== TASK_STATE_ACKED && entry.state !== TASK_STATE_PENDING)) return false;
    if (entry.ackTimer) clearTimeout(entry.ackTimer);
    entry.ackTimer = null;
    entry.state = TASK_STATE_FAILED;
    entry.error = error;
    return true;
  }

  /**
   * Get the current state of a task.
   */
  getTask(taskId) {
    const entry = this.tasks.get(taskId);
    if (!entry) return null;
    return {
      taskId,
      task: entry.task,
      targetPubkey: entry.targetPubkey,
      state: entry.state,
      assignedAt: entry.assignedAt,
      attempts: entry.attempts,
      result: entry.result,
      error: entry.error,
    };
  }

  /**
   * Get all tasks in a specific state.
   */
  getTasksByState(state) {
    const results = [];
    for (const [taskId, entry] of this.tasks) {
      if (entry.state === state) {
        results.push({ taskId, ...entry });
      }
    }
    return results;
  }

  /**
   * Get counts of tasks by state.
   */
  getStats() {
    const stats = { pending: 0, acked: 0, completed: 0, failed: 0, timeout: 0 };
    for (const entry of this.tasks.values()) {
      stats[entry.state] = (stats[entry.state] || 0) + 1;
    }
    return stats;
  }

  /**
   * Clean up all timers.
   */
  destroy() {
    for (const entry of this.tasks.values()) {
      if (entry.ackTimer) clearTimeout(entry.ackTimer);
    }
    this.tasks.clear();
  }
}
