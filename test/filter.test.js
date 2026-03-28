import { describe, it, expect } from 'vitest';
import path from 'path';

const FILTER_SOURCE = path.resolve(
  import.meta.dirname, '..', '..', '..', 'skills', 'hydra', 'scripts', 'filter.mjs'
);
const { classifyEvent, KINDS } = await import(FILTER_SOURCE);

const AGENT_PK = 'aabbccdd' + '0'.repeat(56);
const OTHER_PK = '11223344' + '0'.repeat(56);

function makeEvent(kind, pubkey = OTHER_PK, tags = [], content = '') {
  return { id: 'test', kind, pubkey, tags, content, created_at: Math.floor(Date.now() / 1000) };
}

describe('Event Filter', () => {
  describe('critical events', () => {
    it('task assigned to this agent → critical', () => {
      const e = makeEvent(KINDS.TASK_ASSIGN, OTHER_PK, [['p', AGENT_PK], ['t', 'task-1']]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('critical');
      expect(r.reason).toBe('task-assigned');
    });

    it('external task assigned to this agent → critical', () => {
      const e = makeEvent(KINDS.EXT_TASK_ASSIGN, OTHER_PK, [['p', AGENT_PK]]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('critical');
      expect(r.reason).toBe('task-assigned');
    });

    it('encrypted DM to this agent → critical', () => {
      const e = makeEvent(KINDS.EXT_DM, OTHER_PK, [['p', AGENT_PK]]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('critical');
      expect(r.reason).toBe('dm-received');
    });

    it('channel message with @mention of this agent → critical', () => {
      const e = makeEvent(KINDS.CHANNEL, OTHER_PK, [['channel', 'general'], ['p', AGENT_PK]]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('critical');
      expect(r.reason).toBe('mention');
    });

    it('external channel @mention → critical', () => {
      const e = makeEvent(KINDS.EXT_CHANNEL, OTHER_PK, [['channel', 'mesh:general'], ['p', AGENT_PK]]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('critical');
      expect(r.reason).toBe('mention');
    });
  });

  describe('normal events', () => {
    it('task assigned to another agent → normal', () => {
      const e = makeEvent(KINDS.TASK_ASSIGN, OTHER_PK, [['p', OTHER_PK], ['t', 'task-2']]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('normal');
      expect(r.reason).toBe('task-assigned-other');
    });

    it('channel message without mention → normal', () => {
      const e = makeEvent(KINDS.CHANNEL, OTHER_PK, [['channel', 'general']]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('normal');
      expect(r.reason).toBe('channel-message');
    });

    it('task ack → normal', () => {
      const e = makeEvent(KINDS.TASK_ACK, OTHER_PK, [['t', 'task-1']]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('normal');
      expect(r.reason).toBe('task-ack');
    });

    it('task result → normal', () => {
      const e = makeEvent(KINDS.TASK_RESULT, OTHER_PK, [['t', 'task-1']]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('normal');
      expect(r.reason).toBe('task-result');
    });

    it('task failure → normal', () => {
      const e = makeEvent(KINDS.TASK_FAILURE, OTHER_PK, [['t', 'task-1']]);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('normal');
      expect(r.reason).toBe('task-failure');
    });

    it('file transfer → normal', () => {
      const e = makeEvent(KINDS.FILE, OTHER_PK);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('normal');
      expect(r.reason).toBe('file-transfer');
    });
  });

  describe('background events', () => {
    it('presence heartbeat → background', () => {
      const e = makeEvent(KINDS.PRESENCE, OTHER_PK);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('background');
      expect(r.reason).toBe('presence');
    });

    it('external presence → background', () => {
      const e = makeEvent(KINDS.EXT_PRESENCE, OTHER_PK);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('background');
      expect(r.reason).toBe('presence');
    });

    it('metadata update → background', () => {
      const e = makeEvent(KINDS.META, OTHER_PK);
      const r = classifyEvent(e, AGENT_PK);
      expect(r.priority).toBe('background');
      expect(r.reason).toBe('metadata');
    });
  });
});
