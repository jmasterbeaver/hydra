/**
 * Nostr NIP-01 wire protocol handler for the Hydra relay.
 *
 * Client → Relay:
 *   ["EVENT", <event>]
 *   ["REQ", <sub_id>, <filter>, ...]
 *   ["CLOSE", <sub_id>]
 *
 * Relay → Client:
 *   ["EVENT", <sub_id>, <event>]
 *   ["OK", <event_id>, <bool>, <message>]
 *   ["EOSE", <sub_id>]
 *   ["NOTICE", <message>]
 *
 * Each WebSocket connection maintains its own set of subscriptions.
 * Events are verified (signature check) before storage and broadcast.
 */
import { verifyEvent, validateEvent } from 'nostr-tools';
import { matchFilter } from './event-store.js';
import { log } from './chat.js';

const MAX_SUBS_PER_CONNECTION = 20;
const MAX_FILTERS_PER_SUB = 10;
const MAX_SUB_ID_LENGTH = 64;

/**
 * Per-connection state. Created when a WebSocket connects.
 */
export class NostrConnection {
  constructor(ws, clientAddr) {
    this.ws = ws;
    this.clientAddr = clientAddr;
    this.subscriptions = new Map(); // sub_id → filters[]
  }

  send(msg) {
    if (this.ws.readyState === 1) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  sendOK(eventId, ok, message = '') {
    this.send(['OK', eventId, ok, message]);
  }

  sendEvent(subId, event) {
    this.send(['EVENT', subId, event]);
  }

  sendEOSE(subId) {
    this.send(['EOSE', subId]);
  }

  sendNotice(message) {
    this.send(['NOTICE', message]);
  }

  close() {
    this.subscriptions.clear();
  }
}

/**
 * The Nostr relay protocol engine.
 * Manages connections, dispatches messages, handles subscriptions.
 */
export class NostrRelay {
  constructor(eventStore) {
    this.eventStore = eventStore;
    this.connections = new Set(); // all active NostrConnection instances
  }

  /**
   * Called when a new WebSocket connects. Returns a NostrConnection.
   */
  handleConnect(ws, clientAddr) {
    const conn = new NostrConnection(ws, clientAddr);
    this.connections.add(conn);
    log(`Nostr connection from ${clientAddr}`);
    return conn;
  }

  /**
   * Called when a WebSocket disconnects.
   */
  handleDisconnect(conn) {
    conn.close();
    this.connections.delete(conn);
    log(`Nostr disconnect from ${conn.clientAddr}`);
  }

  /**
   * Handle an incoming raw message (already parsed JSON).
   */
  handleMessage(conn, msg) {
    if (!Array.isArray(msg) || msg.length < 2) {
      conn.sendNotice('invalid: message must be a JSON array');
      return;
    }

    const type = msg[0];

    switch (type) {
      case 'EVENT':
        this._handleEvent(conn, msg);
        break;
      case 'REQ':
        this._handleReq(conn, msg);
        break;
      case 'CLOSE':
        this._handleClose(conn, msg);
        break;
      default:
        conn.sendNotice(`unknown message type: ${type}`);
    }
  }

  /**
   * Handle ["EVENT", <event>]
   */
  _handleEvent(conn, msg) {
    if (msg.length < 2) {
      conn.sendNotice('invalid: EVENT requires an event object');
      return;
    }

    const event = msg[1];

    // Basic structure validation
    if (!event || typeof event !== 'object') {
      conn.sendNotice('invalid: event must be an object');
      return;
    }

    if (typeof event.id !== 'string' || event.id.length !== 64) {
      conn.sendOK(event.id || '', false, 'invalid: bad event id');
      return;
    }

    if (typeof event.pubkey !== 'string' || event.pubkey.length !== 64) {
      conn.sendOK(event.id, false, 'invalid: bad pubkey');
      return;
    }

    if (typeof event.kind !== 'number' || !Number.isInteger(event.kind) || event.kind < 0) {
      conn.sendOK(event.id, false, 'invalid: bad kind');
      return;
    }

    if (typeof event.created_at !== 'number') {
      conn.sendOK(event.id, false, 'invalid: bad created_at');
      return;
    }

    if (!Array.isArray(event.tags)) {
      conn.sendOK(event.id, false, 'invalid: tags must be an array');
      return;
    }

    if (typeof event.content !== 'string') {
      conn.sendOK(event.id, false, 'invalid: content must be a string');
      return;
    }

    if (typeof event.sig !== 'string' || event.sig.length !== 128) {
      conn.sendOK(event.id, false, 'invalid: bad signature');
      return;
    }

    // Dedup check before expensive signature verification
    if (this.eventStore.has(event.id)) {
      conn.sendOK(event.id, true, 'duplicate:');
      return;
    }

    // Verify event ID and signature
    if (!validateEvent(event)) {
      conn.sendOK(event.id, false, 'invalid: event validation failed');
      return;
    }

    if (!verifyEvent(event)) {
      conn.sendOK(event.id, false, 'invalid: bad signature');
      return;
    }

    // Store event
    const stored = this.eventStore.add(event);
    conn.sendOK(event.id, true, '');

    // Broadcast to all connections with matching subscriptions
    if (stored) {
      this._broadcastEvent(event, conn);
    }
  }

  /**
   * Handle ["REQ", <sub_id>, <filter>, ...]
   */
  _handleReq(conn, msg) {
    if (msg.length < 3) {
      conn.sendNotice('invalid: REQ requires subscription id and at least one filter');
      return;
    }

    const subId = msg[1];
    if (typeof subId !== 'string' || subId.length === 0 || subId.length > MAX_SUB_ID_LENGTH) {
      conn.sendNotice('invalid: bad subscription id');
      return;
    }

    // Check subscription limit
    if (!conn.subscriptions.has(subId) && conn.subscriptions.size >= MAX_SUBS_PER_CONNECTION) {
      conn.sendNotice(`error: too many subscriptions (max ${MAX_SUBS_PER_CONNECTION})`);
      return;
    }

    const filters = msg.slice(2, 2 + MAX_FILTERS_PER_SUB);
    for (const f of filters) {
      if (!f || typeof f !== 'object' || Array.isArray(f)) {
        conn.sendNotice('invalid: filter must be an object');
        return;
      }
    }

    // Replace existing subscription with same ID (per NIP-01)
    conn.subscriptions.set(subId, filters);

    // Send stored events matching the filters
    for (const filter of filters) {
      const events = this.eventStore.query(filter);
      for (const event of events) {
        conn.sendEvent(subId, event);
      }
    }

    // Signal end of stored events
    conn.sendEOSE(subId);
  }

  /**
   * Handle ["CLOSE", <sub_id>]
   */
  _handleClose(conn, msg) {
    if (msg.length < 2) {
      conn.sendNotice('invalid: CLOSE requires subscription id');
      return;
    }

    const subId = msg[1];
    conn.subscriptions.delete(subId);
  }

  /**
   * Broadcast a new event to all connections with matching subscriptions.
   * Excludes the sender connection.
   */
  _broadcastEvent(event, senderConn) {
    for (const conn of this.connections) {
      if (conn === senderConn) continue;
      for (const [subId, filters] of conn.subscriptions) {
        const matches = filters.some(f => matchFilter(f, event));
        if (matches) {
          conn.sendEvent(subId, event);
        }
      }
    }
  }

  /**
   * Get relay stats for the HTTP /status endpoint.
   */
  getStats() {
    let totalSubs = 0;
    for (const conn of this.connections) {
      totalSubs += conn.subscriptions.size;
    }
    return {
      connections: this.connections.size,
      subscriptions: totalSubs,
      events: this.eventStore.size,
    };
  }
}
