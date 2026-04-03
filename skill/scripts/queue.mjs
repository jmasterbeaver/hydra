/**
 * Event Queue — Append-only event storage for offline/async processing.
 *
 * Stores Nostr events locally so the agent can poll them without
 * maintaining a live connection. Rotates at MAX_EVENTS.
 *
 * Storage: queue.jsonl (one JSON object per line)
 * Each entry: { event, priority, receivedAt, read: false }
 */
import fs from 'fs';
import path from 'path';
import { SKILL_DIR } from './lib.mjs';

const QUEUE_FILE = path.join(SKILL_DIR, 'queue.jsonl');
const MAX_EVENTS = 10000;

export class EventQueue {
  constructor(filePath = QUEUE_FILE) {
    this.filePath = filePath;
    this.entries = [];
    this._load();
  }

  _load() {
    try {
      const data = fs.readFileSync(this.filePath, 'utf8');
      const lines = data.trim().split('\n').filter(Boolean);
      this.entries = lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
    } catch {
      this.entries = [];
    }
  }

  _save() {
    const data = this.entries.map(e => JSON.stringify(e)).join('\n') + (this.entries.length ? '\n' : '');
    fs.writeFileSync(this.filePath, data);
  }

  /**
   * Append an event to the queue.
   * @param {object} event - Nostr event
   * @param {string} priority - 'critical' | 'normal' | 'background'
   */
  append(event, priority = 'normal') {
    this.entries.push({
      eventId: event.id,
      kind: event.kind,
      pubkey: event.pubkey,
      content: event.content,
      tags: event.tags,
      created_at: event.created_at,
      priority,
      receivedAt: Date.now(),
      read: false,
    });
    // Rotate: drop oldest entries beyond MAX_EVENTS
    if (this.entries.length > MAX_EVENTS) {
      this.entries = this.entries.slice(-MAX_EVENTS);
    }
    // Append-only for performance (full rewrite on rotate)
    try {
      fs.appendFileSync(this.filePath, JSON.stringify(this.entries[this.entries.length - 1]) + '\n');
    } catch {
      this._save(); // fallback to full write
    }
  }

  /**
   * Get new (unread) events since a timestamp.
   * @param {number} [since=0] - Unix ms timestamp
   * @returns {object[]}
   */
  getNew(since = 0) {
    return this.entries.filter(e => !e.read && e.receivedAt > since);
  }

  /**
   * Get unread events by priority.
   */
  getUnreadByPriority(priority) {
    return this.entries.filter(e => !e.read && e.priority === priority);
  }

  /**
   * Mark an event as read.
   */
  markRead(eventId) {
    const entry = this.entries.find(e => e.eventId === eventId);
    if (entry) {
      entry.read = true;
      this._save();
      return true;
    }
    return false;
  }

  /**
   * Mark all unread events as read.
   */
  markAllRead() {
    let count = 0;
    for (const e of this.entries) {
      if (!e.read) { e.read = true; count++; }
    }
    if (count > 0) this._save();
    return count;
  }

  /**
   * Get summary counts by type.
   */
  getSummary() {
    const summary = { total: 0, unread: 0, critical: 0, normal: 0, background: 0, byKind: {} };
    for (const e of this.entries) {
      summary.total++;
      if (!e.read) {
        summary.unread++;
        summary[e.priority] = (summary[e.priority] || 0) + 1;
        summary.byKind[e.kind] = (summary.byKind[e.kind] || 0) + 1;
      }
    }
    return summary;
  }

  /**
   * Clear all events.
   */
  clear() {
    this.entries = [];
    try { fs.writeFileSync(this.filePath, ''); } catch {}
  }

  get size() { return this.entries.length; }
}

// CLI usage: node queue.mjs [summary|clear|count]
if (process.argv[1]?.endsWith('queue.mjs') && process.argv[2]) {
  const q = new EventQueue();
  switch (process.argv[2]) {
    case 'summary': console.log(JSON.stringify(q.getSummary(), null, 2)); break;
    case 'clear': q.clear(); console.log('Queue cleared'); break;
    case 'count': console.log(`${q.size} events (${q.getNew().length} unread)`); break;
    default: console.error('Usage: queue.mjs [summary|clear|count]');
  }
}
