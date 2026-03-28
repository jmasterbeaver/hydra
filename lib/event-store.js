/**
 * Event Store — Nostr event persistence, filtering, and deduplication.
 * Stores events in memory with JSONL persistence to disk.
 * Supports NIP-01 filter queries: ids, authors, kinds, tags, since, until, limit.
 */
import fs from 'fs';
import path from 'path';

const MAX_EVENTS = 10000;
const DEDUP_CACHE_SIZE = 10000;

export class EventStore {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.events = [];           // all events, ordered by created_at ascending
    this.eventsById = new Map(); // id → event (dedup + fast lookup)
    this.filePath = path.join(dataDir, 'events.jsonl');
  }

  load() {
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
    } catch {}
    try {
      const data = fs.readFileSync(this.filePath, 'utf8');
      const lines = data.trim().split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const event = JSON.parse(line);
          if (event.id && !this.eventsById.has(event.id)) {
            this.eventsById.set(event.id, event);
            this.events.push(event);
          }
        } catch {}
      }
      // Keep only the most recent MAX_EVENTS
      if (this.events.length > MAX_EVENTS) {
        const removed = this.events.splice(0, this.events.length - MAX_EVENTS);
        for (const e of removed) this.eventsById.delete(e.id);
      }
      this.events.sort((a, b) => a.created_at - b.created_at);
    } catch {}
  }

  /**
   * Add an event. Returns true if stored (new), false if duplicate.
   * Caller is responsible for signature verification before calling this.
   */
  add(event) {
    if (this.eventsById.has(event.id)) {
      return false; // duplicate
    }
    this.eventsById.set(event.id, event);
    // Insert in sorted position (by created_at ascending)
    let insertIdx = this.events.length;
    while (insertIdx > 0 && this.events[insertIdx - 1].created_at > event.created_at) {
      insertIdx--;
    }
    this.events.splice(insertIdx, 0, event);
    // Evict oldest if over limit
    if (this.events.length > MAX_EVENTS) {
      const removed = this.events.shift();
      this.eventsById.delete(removed.id);
    }
    // Persist
    try {
      fs.appendFileSync(this.filePath, JSON.stringify(event) + '\n');
    } catch (e) {
      // Non-fatal — event is in memory
    }
    return true;
  }

  /**
   * Query events matching a NIP-01 filter.
   * Filter fields: ids, authors, kinds, #<tag>, since, until, limit
   * Returns events in reverse chronological order (newest first), capped by limit.
   */
  query(filter) {
    const limit = filter.limit ?? 500;
    const results = [];
    // Iterate newest-first for limit efficiency
    for (let i = this.events.length - 1; i >= 0 && results.length < limit; i--) {
      const event = this.events[i];
      if (matchFilter(filter, event)) {
        results.push(event);
      }
    }
    return results;
  }

  /**
   * Check if an event ID is already stored.
   */
  has(id) {
    return this.eventsById.has(id);
  }

  /**
   * Get an event by ID.
   */
  get(id) {
    return this.eventsById.get(id) ?? null;
  }

  /**
   * Return count of stored events.
   */
  get size() {
    return this.events.length;
  }
}

/**
 * Check if a single event matches a NIP-01 filter.
 * All specified fields must match (AND logic).
 * Within a field, values are OR (e.g., kinds: [1, 2] matches kind 1 OR 2).
 */
export function matchFilter(filter, event) {
  if (filter.ids && !filter.ids.some(id => event.id.startsWith(id))) {
    return false;
  }
  if (filter.kinds && !filter.kinds.includes(event.kind)) {
    return false;
  }
  if (filter.authors && !filter.authors.some(a => event.pubkey.startsWith(a))) {
    return false;
  }
  if (filter.since && event.created_at < filter.since) {
    return false;
  }
  if (filter.until && event.created_at > filter.until) {
    return false;
  }
  // Tag filters: #e, #p, #t, #channel, etc.
  for (const key of Object.keys(filter)) {
    if (key.startsWith('#') && key.length >= 2) {
      const tagName = key.slice(1);
      const values = filter[key];
      if (Array.isArray(values) && values.length > 0) {
        const hasMatch = event.tags.some(
          tag => tag[0] === tagName && values.includes(tag[1])
        );
        if (!hasMatch) return false;
      }
    }
  }
  return true;
}
