/**
 * Presence — Heartbeat-based agent presence tracking.
 *
 * Each agent publishes kind:20001 events every HEARTBEAT_INTERVAL_MS.
 * An agent not seen for OFFLINE_TIMEOUT_MS is considered offline.
 *
 * The relay stores/broadcasts these events like any other.
 * This module is client-side logic that:
 *   1. Publishes heartbeats on a timer
 *   2. Tracks last-seen timestamps for all agents
 *   3. Resolves agent metadata from kind:0 events
 */
import { finalizeEvent } from 'nostr-tools';

export const HEARTBEAT_INTERVAL_MS = 5000;   // 5 seconds
export const OFFLINE_TIMEOUT_MS = 15000;     // 15 seconds
export const PRESENCE_KIND = 20001;

/**
 * Client-side presence manager.
 *
 * Usage:
 *   const pm = new PresenceManager();
 *   pm.start(publishFn, privateKey);  // begins publishing heartbeats
 *   pm.handleEvent(event);            // feed inbound events
 *   pm.getOnlineAgents();             // returns currently online agents
 *   pm.stop();                        // stops heartbeats
 *
 * publishFn: async (event) => void — sends a signed event to the relay
 */
export class PresenceManager {
  constructor() {
    this.agents = new Map();    // pubkey → { lastSeen, metadata }
    this.metadata = new Map();  // pubkey → { name, about, emoji } from kind:0
    this._interval = null;
    this._privateKey = null;
    this._publishFn = null;
  }

  /**
   * Start publishing heartbeats.
   * @param {Function} publishFn - (event) => void, sends signed event to relay
   * @param {Uint8Array} privateKey - agent's private key for signing
   */
  start(publishFn, privateKey) {
    this._publishFn = publishFn;
    this._privateKey = privateKey;
    // Publish immediately, then on interval
    this._publishHeartbeat();
    this._interval = setInterval(() => this._publishHeartbeat(), HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Stop publishing heartbeats.
   */
  stop() {
    if (this._interval) {
      clearInterval(this._interval);
      this._interval = null;
    }
    this._publishFn = null;
    this._privateKey = null;
  }

  /**
   * Feed an inbound event from the relay.
   * Handles kind:20001 (presence) and kind:0 (metadata).
   */
  handleEvent(event) {
    if (event.kind === PRESENCE_KIND) {
      this.agents.set(event.pubkey, {
        lastSeen: event.created_at * 1000, // convert to ms
        pubkey: event.pubkey,
      });
    } else if (event.kind === 0) {
      try {
        const profile = JSON.parse(event.content);
        this.metadata.set(event.pubkey, {
          name: profile.name || '',
          about: profile.about || '',
          emoji: profile.picture || '',
        });
      } catch {}
    }
  }

  /**
   * Get all agents currently considered online.
   * Returns array of { pubkey, lastSeen, name?, emoji?, role? }
   */
  getOnlineAgents(now = Date.now()) {
    const cutoff = now - OFFLINE_TIMEOUT_MS;
    const online = [];
    for (const [pubkey, info] of this.agents) {
      if (info.lastSeen >= cutoff) {
        const meta = this.metadata.get(pubkey) || {};
        online.push({
          pubkey,
          lastSeen: info.lastSeen,
          ...meta,
        });
      }
    }
    return online;
  }

  /**
   * Check if a specific agent is online.
   */
  isOnline(pubkey, now = Date.now()) {
    const info = this.agents.get(pubkey);
    if (!info) return false;
    return info.lastSeen >= now - OFFLINE_TIMEOUT_MS;
  }

  /**
   * Get metadata for a pubkey (from kind:0 events).
   */
  getMetadata(pubkey) {
    return this.metadata.get(pubkey) || null;
  }

  /**
   * Create a signed heartbeat event.
   */
  _publishHeartbeat() {
    if (!this._publishFn || !this._privateKey) return;
    const event = finalizeEvent({
      kind: PRESENCE_KIND,
      created_at: Math.floor(Date.now() / 1000),
      tags: [],
      content: JSON.stringify({ status: 'online' }),
    }, this._privateKey);
    this._publishFn(event);
  }
}

/**
 * Create a single heartbeat event (for testing or one-off use).
 */
export function createHeartbeatEvent(privateKey) {
  return finalizeEvent({
    kind: PRESENCE_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content: JSON.stringify({ status: 'online' }),
  }, privateKey);
}
