/**
 * Event Filter — Classify Hydra events by priority.
 *
 * Categories:
 *   critical — tasks assigned to this agent, encrypted DMs, @mentions
 *   normal   — channel messages, task results from others
 *   background — presence heartbeats, metadata updates
 */

// Event kinds
const KINDS = {
  META: 0,
  PRESENCE: 20001,
  TASK_ASSIGN: 20002,
  TASK_ACK: 20003,
  TASK_RESULT: 20004,
  TASK_FAILURE: 20005,
  CHANNEL: 20010,
  FILE: 20030,
  // Phase 2 external kinds
  EXT_PRESENCE: 30001,
  EXT_CHANNEL: 30010,
  EXT_DM: 30011,
  EXT_TASK_ASSIGN: 30002,
  EXT_FILE: 30030,
};

/**
 * Classify an event by priority for a given agent.
 *
 * @param {object} event - Nostr event
 * @param {string} agentPubkey - This agent's public key
 * @param {string[]} [criticalTypes] - Override critical event types
 * @returns {{ priority: 'critical'|'normal'|'background', reason: string }}
 */
export function classifyEvent(event, agentPubkey, criticalTypes = null) {
  const kind = event.kind;
  const pTags = event.tags.filter(t => t[0] === 'p').map(t => t[1]);
  const isTargetedAtMe = pTags.includes(agentPubkey);

  // ——— Critical ———

  // Task assigned to this agent
  if ((kind === KINDS.TASK_ASSIGN || kind === KINDS.EXT_TASK_ASSIGN) && isTargetedAtMe) {
    return { priority: 'critical', reason: 'task-assigned' };
  }

  // Encrypted DM to this agent
  if (kind === KINDS.EXT_DM && isTargetedAtMe) {
    return { priority: 'critical', reason: 'dm-received' };
  }

  // Channel message that @mentions this agent
  if ((kind === KINDS.CHANNEL || kind === KINDS.EXT_CHANNEL) && isTargetedAtMe) {
    return { priority: 'critical', reason: 'mention' };
  }

  // ——— Background ———

  // Presence heartbeats
  if (kind === KINDS.PRESENCE || kind === KINDS.EXT_PRESENCE) {
    return { priority: 'background', reason: 'presence' };
  }

  // Metadata updates
  if (kind === KINDS.META) {
    return { priority: 'background', reason: 'metadata' };
  }

  // ——— Normal (everything else) ———

  if (kind === KINDS.CHANNEL || kind === KINDS.EXT_CHANNEL) {
    return { priority: 'normal', reason: 'channel-message' };
  }

  if (kind === KINDS.TASK_ACK) {
    return { priority: 'normal', reason: 'task-ack' };
  }

  if (kind === KINDS.TASK_RESULT) {
    return { priority: 'normal', reason: 'task-result' };
  }

  if (kind === KINDS.TASK_FAILURE) {
    return { priority: 'normal', reason: 'task-failure' };
  }

  if (kind === KINDS.TASK_ASSIGN || kind === KINDS.EXT_TASK_ASSIGN) {
    return { priority: 'normal', reason: 'task-assigned-other' };
  }

  if (kind === KINDS.FILE || kind === KINDS.EXT_FILE) {
    return { priority: 'normal', reason: 'file-transfer' };
  }

  return { priority: 'normal', reason: 'unknown' };
}

export { KINDS };
