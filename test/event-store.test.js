import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { EventStore, matchFilter } from '../src/event-store.js';
import { generateSecretKey, getPublicKey, finalizeEvent } from 'nostr-tools';

let eventCounter = 0;
function makeEvent(overrides = {}, sk) {
  sk = sk || generateSecretKey();
  return finalizeEvent({
    kind: overrides.kind ?? 1,
    created_at: overrides.created_at ?? Math.floor(Date.now() / 1000),
    tags: overrides.tags ?? [],
    content: overrides.content ?? `test-${++eventCounter}-${Date.now()}`,
  }, sk);
}

describe('matchFilter', () => {
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);
  const now = Math.floor(Date.now() / 1000);
  const event = makeEvent({ kind: 1, created_at: now, tags: [['t', 'hydra'], ['p', 'abc123']], content: 'hello' }, sk);

  it('matches empty filter (matches everything)', () => {
    expect(matchFilter({}, event)).toBe(true);
  });

  it('matches by kind', () => {
    expect(matchFilter({ kinds: [1] }, event)).toBe(true);
    expect(matchFilter({ kinds: [1, 2] }, event)).toBe(true);
    expect(matchFilter({ kinds: [2] }, event)).toBe(false);
  });

  it('matches by author (full pubkey)', () => {
    expect(matchFilter({ authors: [pk] }, event)).toBe(true);
    expect(matchFilter({ authors: ['0000000000000000000000000000000000000000000000000000000000000000'] }, event)).toBe(false);
  });

  it('matches by author prefix', () => {
    expect(matchFilter({ authors: [pk.substring(0, 8)] }, event)).toBe(true);
    expect(matchFilter({ authors: ['deadbeef'] }, event)).toBe(false);
  });

  it('matches by id prefix', () => {
    expect(matchFilter({ ids: [event.id] }, event)).toBe(true);
    expect(matchFilter({ ids: [event.id.substring(0, 8)] }, event)).toBe(true);
    expect(matchFilter({ ids: ['0000000000000000'] }, event)).toBe(false);
  });

  it('matches by since/until', () => {
    expect(matchFilter({ since: now - 10 }, event)).toBe(true);
    expect(matchFilter({ since: now + 10 }, event)).toBe(false);
    expect(matchFilter({ until: now + 10 }, event)).toBe(true);
    expect(matchFilter({ until: now - 10 }, event)).toBe(false);
  });

  it('matches by tag #t', () => {
    expect(matchFilter({ '#t': ['hydra'] }, event)).toBe(true);
    expect(matchFilter({ '#t': ['other'] }, event)).toBe(false);
  });

  it('matches by tag #p', () => {
    expect(matchFilter({ '#p': ['abc123'] }, event)).toBe(true);
    expect(matchFilter({ '#p': ['xyz'] }, event)).toBe(false);
  });

  it('AND logic: all filter fields must match', () => {
    expect(matchFilter({ kinds: [1], authors: [pk] }, event)).toBe(true);
    expect(matchFilter({ kinds: [2], authors: [pk] }, event)).toBe(false);
    expect(matchFilter({ kinds: [1], authors: ['deadbeef'] }, event)).toBe(false);
  });

  it('matches tag with multiple OR values', () => {
    expect(matchFilter({ '#t': ['hydra', 'other'] }, event)).toBe(true);
    expect(matchFilter({ '#t': ['nope', 'also-nope'] }, event)).toBe(false);
  });

  it('matches multiple tag types simultaneously', () => {
    // event has tags: [['t', 'hydra'], ['p', 'abc123']]
    expect(matchFilter({ '#t': ['hydra'], '#p': ['abc123'] }, event)).toBe(true);
    expect(matchFilter({ '#t': ['hydra'], '#p': ['wrong'] }, event)).toBe(false);
  });

  it('matches combined kind + tag + time range', () => {
    expect(matchFilter({ kinds: [1], '#t': ['hydra'], since: now - 10, until: now + 10 }, event)).toBe(true);
    expect(matchFilter({ kinds: [1], '#t': ['hydra'], since: now + 1 }, event)).toBe(false);
    expect(matchFilter({ kinds: [2], '#t': ['hydra'], since: now - 10 }, event)).toBe(false);
  });

  it('handles events with no tags against tag filter', () => {
    const noTagEvent = makeEvent({ kind: 1, tags: [] }, sk);
    expect(matchFilter({ '#t': ['anything'] }, noTagEvent)).toBe(false);
    expect(matchFilter({}, noTagEvent)).toBe(true);
  });

  it('handles events with multiple tags of same type', () => {
    const multiTagEvent = makeEvent({ kind: 1, tags: [['t', 'alpha'], ['t', 'beta'], ['t', 'gamma']] }, sk);
    expect(matchFilter({ '#t': ['beta'] }, multiTagEvent)).toBe(true);
    expect(matchFilter({ '#t': ['delta'] }, multiTagEvent)).toBe(false);
    expect(matchFilter({ '#t': ['alpha', 'gamma'] }, multiTagEvent)).toBe(true);
  });

  it('id prefix matching with various lengths', () => {
    // 1-char prefix
    expect(matchFilter({ ids: [event.id[0]] }, event)).toBe(true);
    // full id
    expect(matchFilter({ ids: [event.id] }, event)).toBe(true);
    // wrong prefix
    const wrongPrefix = event.id[0] === 'a' ? 'b' : 'a';
    expect(matchFilter({ ids: [wrongPrefix.repeat(8)] }, event)).toBe(false);
  });

  it('multiple ids filter (OR within field)', () => {
    expect(matchFilter({ ids: [event.id, 'deadbeef'] }, event)).toBe(true);
    expect(matchFilter({ ids: ['deadbeef', 'cafebabe'] }, event)).toBe(false);
  });

  it('multiple authors filter (OR within field)', () => {
    expect(matchFilter({ authors: [pk, 'deadbeef'] }, event)).toBe(true);
    expect(matchFilter({ authors: ['deadbeef', 'cafebabe'] }, event)).toBe(false);
  });
});

describe('EventStore', () => {
  let tmpDir;
  let store;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-test-'));
    store = new EventStore(tmpDir);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('stores and retrieves events', () => {
    const event = makeEvent();
    expect(store.add(event)).toBe(true);
    expect(store.size).toBe(1);
    expect(store.get(event.id)).toEqual(event);
    expect(store.has(event.id)).toBe(true);
  });

  it('deduplicates events by id', () => {
    const event = makeEvent();
    expect(store.add(event)).toBe(true);
    expect(store.add(event)).toBe(false);
    expect(store.size).toBe(1);
  });

  it('queries by kind', () => {
    const sk = generateSecretKey();
    const e1 = makeEvent({ kind: 1 }, sk);
    const e2 = makeEvent({ kind: 20001 }, sk);
    const e3 = makeEvent({ kind: 1 }, sk);
    store.add(e1);
    store.add(e2);
    store.add(e3);

    const results = store.query({ kinds: [1] });
    expect(results.length).toBe(2);
    expect(results.every(e => e.kind === 1)).toBe(true);
  });

  it('queries by author', () => {
    const sk1 = generateSecretKey();
    const sk2 = generateSecretKey();
    const pk1 = getPublicKey(sk1);
    store.add(makeEvent({ kind: 1 }, sk1));
    store.add(makeEvent({ kind: 1 }, sk2));
    store.add(makeEvent({ kind: 1 }, sk1));

    const results = store.query({ authors: [pk1] });
    expect(results.length).toBe(2);
    expect(results.every(e => e.pubkey === pk1)).toBe(true);
  });

  it('queries with limit', () => {
    const sk = generateSecretKey();
    for (let i = 0; i < 10; i++) {
      store.add(makeEvent({ kind: 1 }, sk));
    }
    const results = store.query({ kinds: [1], limit: 3 });
    expect(results.length).toBe(3);
  });

  it('returns newest first', () => {
    const sk = generateSecretKey();
    const now = Math.floor(Date.now() / 1000);
    const e1 = makeEvent({ kind: 1, created_at: now - 100 }, sk);
    const e2 = makeEvent({ kind: 1, created_at: now }, sk);
    const e3 = makeEvent({ kind: 1, created_at: now - 50 }, sk);
    store.add(e1);
    store.add(e2);
    store.add(e3);

    const results = store.query({ kinds: [1] });
    expect(results[0].created_at).toBeGreaterThanOrEqual(results[1].created_at);
    expect(results[1].created_at).toBeGreaterThanOrEqual(results[2].created_at);
  });

  it('queries by tag', () => {
    const sk = generateSecretKey();
    const e1 = makeEvent({ kind: 1, tags: [['t', 'hydra']] }, sk);
    const e2 = makeEvent({ kind: 1, tags: [['t', 'other']] }, sk);
    store.add(e1);
    store.add(e2);

    const results = store.query({ '#t': ['hydra'] });
    expect(results.length).toBe(1);
    expect(results[0].id).toBe(e1.id);
  });

  it('queries with since/until', () => {
    const sk = generateSecretKey();
    const now = Math.floor(Date.now() / 1000);
    store.add(makeEvent({ kind: 1, created_at: now - 200 }, sk));
    store.add(makeEvent({ kind: 1, created_at: now - 100 }, sk));
    store.add(makeEvent({ kind: 1, created_at: now }, sk));

    const results = store.query({ since: now - 150, until: now - 50 });
    expect(results.length).toBe(1);
    expect(results[0].created_at).toBe(now - 100);
  });

  it('persists to disk and reloads', () => {
    const event = makeEvent();
    store.add(event);

    // Create new store from same directory
    const store2 = new EventStore(tmpDir);
    store2.load();
    expect(store2.size).toBe(1);
    const loaded = store2.get(event.id);
    expect(loaded.id).toBe(event.id);
    expect(loaded.pubkey).toBe(event.pubkey);
    expect(loaded.kind).toBe(event.kind);
    expect(loaded.content).toBe(event.content);
    expect(loaded.sig).toBe(event.sig);
  });

  it('handles empty filter (returns all up to default limit)', () => {
    const sk = generateSecretKey();
    for (let i = 0; i < 5; i++) {
      store.add(makeEvent({ kind: 1 }, sk));
    }
    const results = store.query({});
    expect(results.length).toBe(5);
  });
});
