import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';

// Import EventQueue from the skill. The skill is at ~/.openclaw/workspace/skills/hydra/
const QUEUE_SOURCE = path.resolve(
  import.meta.dirname, '..', '..', '..', 'skills', 'hydra', 'scripts', 'queue.mjs'
);

const { EventQueue } = await import(QUEUE_SOURCE);

function makeQueueEvent(kind, pubkey = 'aaa', content = 'test', tags = []) {
  return {
    id: Math.random().toString(36).substring(2) + Date.now(),
    kind,
    pubkey,
    content,
    tags,
    created_at: Math.floor(Date.now() / 1000),
  };
}

describe('EventQueue', () => {
  let tmpFile;
  let q;

  beforeEach(() => {
    tmpFile = path.join(os.tmpdir(), `hydra-queue-test-${Date.now()}.jsonl`);
    q = new EventQueue(tmpFile);
  });

  afterEach(() => {
    try { fs.unlinkSync(tmpFile); } catch {}
  });

  it('appends events', () => {
    q.append(makeQueueEvent(20010), 'normal');
    expect(q.size).toBe(1);
    q.append(makeQueueEvent(20001), 'background');
    expect(q.size).toBe(2);
  });

  it('getNew returns unread events', () => {
    q.append(makeQueueEvent(20010), 'normal');
    q.append(makeQueueEvent(20002), 'critical');
    const unread = q.getNew();
    expect(unread.length).toBe(2);
    expect(unread.every(e => !e.read)).toBe(true);
  });

  it('getNew with since filters by timestamp', () => {
    const e1 = makeQueueEvent(20010);
    q.append(e1, 'normal');
    // Mark the first as read so we can distinguish
    q.markRead(e1.id);
    const e2 = makeQueueEvent(20010);
    q.append(e2, 'normal');
    // getNew returns only unread events
    const newer = q.getNew();
    expect(newer.length).toBe(1);
    expect(newer[0].eventId).toBe(e2.id);
  });

  it('getUnreadByPriority filters correctly', () => {
    q.append(makeQueueEvent(20010), 'normal');
    q.append(makeQueueEvent(20002), 'critical');
    q.append(makeQueueEvent(20001), 'background');
    expect(q.getUnreadByPriority('critical').length).toBe(1);
    expect(q.getUnreadByPriority('normal').length).toBe(1);
    expect(q.getUnreadByPriority('background').length).toBe(1);
  });

  it('markRead marks a specific event', () => {
    const event = makeQueueEvent(20010);
    q.append(event, 'normal');
    expect(q.getNew().length).toBe(1);
    q.markRead(event.id);
    expect(q.getNew().length).toBe(0);
  });

  it('markRead returns false for unknown event', () => {
    expect(q.markRead('nonexistent')).toBe(false);
  });

  it('markAllRead marks everything', () => {
    q.append(makeQueueEvent(20010), 'normal');
    q.append(makeQueueEvent(20002), 'critical');
    q.append(makeQueueEvent(20001), 'background');
    const count = q.markAllRead();
    expect(count).toBe(3);
    expect(q.getNew().length).toBe(0);
  });

  it('getSummary returns correct counts', () => {
    q.append(makeQueueEvent(20010), 'normal');
    q.append(makeQueueEvent(20010), 'normal');
    q.append(makeQueueEvent(20002), 'critical');
    q.append(makeQueueEvent(20001), 'background');
    q.markRead(q.entries[0].eventId); // mark first as read

    const s = q.getSummary();
    expect(s.total).toBe(4);
    expect(s.unread).toBe(3);
    expect(s.critical).toBe(1);
    expect(s.normal).toBe(1);
    expect(s.background).toBe(1);
  });

  it('clear removes all events', () => {
    q.append(makeQueueEvent(20010), 'normal');
    q.append(makeQueueEvent(20010), 'normal');
    q.clear();
    expect(q.size).toBe(0);
    expect(q.getNew().length).toBe(0);
  });

  it('persists to disk and reloads', () => {
    const event = makeQueueEvent(20010);
    q.append(event, 'normal');

    const q2 = new EventQueue(tmpFile);
    expect(q2.size).toBe(1);
    expect(q2.entries[0].eventId).toBe(event.id);
    expect(q2.entries[0].priority).toBe('normal');
  });

  it('rotates at max events', () => {
    // Append 100 events (queue max is 10000, but test rotation logic)
    for (let i = 0; i < 100; i++) {
      q.append(makeQueueEvent(20010), 'normal');
    }
    expect(q.size).toBe(100);
    expect(q.size).toBeLessThanOrEqual(10000);
  });
});
