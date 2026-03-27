/**
 * Multi-Relay Client — Connect to multiple Nostr relays with deduplication.
 *
 * Routes events based on kind ranges:
 *   kind 20000-29999 → internal relay only
 *   kind 30000-39999 → external relays only
 *   everything else  → both
 *
 * Deduplicates inbound events by event ID.
 */
import { WebSocket } from 'ws';

const DEDUP_CACHE_SIZE = 5000;

export class MultiRelayClient {
  /**
   * @param {object} opts
   * @param {string} opts.localUrl - Local relay URL (ws://127.0.0.1:9999)
   * @param {string[]} opts.externalUrls - External relay URLs
   * @param {Function} opts.onEvent - (event, relayUrl) => void
   * @param {Function} [opts.onConnect] - (relayUrl) => void
   * @param {Function} [opts.onDisconnect] - (relayUrl) => void
   * @param {Function} [opts.log] - (msg) => void
   */
  constructor(opts) {
    this.localUrl = opts.localUrl;
    this.externalUrls = opts.externalUrls || [];
    this.onEvent = opts.onEvent;
    this.onConnect = opts.onConnect || (() => {});
    this.onDisconnect = opts.onDisconnect || (() => {});
    this.log = opts.log || (() => {});

    this.connections = new Map(); // url → { ws, connected, reconnectDelay, subscriptions }
    this.seenIds = new Set();
    this.subscriptions = new Map(); // subId → { filters, scope }
    this._subCounter = 0;
  }

  /**
   * Connect to all relays.
   */
  connect() {
    this._connectRelay(this.localUrl);
    for (const url of this.externalUrls) {
      this._connectRelay(url);
    }
  }

  /**
   * Disconnect from all relays.
   */
  disconnect() {
    for (const [url, conn] of this.connections) {
      if (conn.ws) {
        conn.ws.removeAllListeners();
        conn.ws.close();
      }
      if (conn.reconnectTimer) clearTimeout(conn.reconnectTimer);
    }
    this.connections.clear();
  }

  /**
   * Publish an event to the appropriate relays based on kind routing.
   */
  publish(event) {
    const targets = this._getTargetRelays(event.kind);
    for (const url of targets) {
      this._send(url, ['EVENT', event]);
    }
  }

  /**
   * Publish to local relay only.
   */
  publishInternal(event) {
    this._send(this.localUrl, ['EVENT', event]);
  }

  /**
   * Publish to all external relays.
   */
  publishExternal(event) {
    for (const url of this.externalUrls) {
      this._send(url, ['EVENT', event]);
    }
  }

  /**
   * Subscribe on appropriate relays.
   * @param {string} subId
   * @param {object} filter
   * @param {'local'|'external'|'both'} [scope='both']
   */
  subscribe(subId, filter, scope = 'both') {
    this.subscriptions.set(subId, { filter, scope });
    const targets = scope === 'local' ? [this.localUrl]
      : scope === 'external' ? this.externalUrls
      : [this.localUrl, ...this.externalUrls];
    for (const url of targets) {
      this._send(url, ['REQ', subId, filter]);
    }
  }

  /**
   * Unsubscribe from all relays.
   */
  unsubscribe(subId) {
    this.subscriptions.delete(subId);
    for (const [url] of this.connections) {
      this._send(url, ['CLOSE', subId]);
    }
  }

  /**
   * Get connection status for all relays.
   */
  getStatus() {
    const status = {};
    for (const [url, conn] of this.connections) {
      status[url] = { connected: conn.connected, type: url === this.localUrl ? 'local' : 'external' };
    }
    return status;
  }

  // ——— Internal ———

  _getTargetRelays(kind) {
    if (kind >= 20000 && kind < 30000) return [this.localUrl]; // internal only
    if (kind >= 30000 && kind < 40000) return this.externalUrls; // external only
    return [this.localUrl, ...this.externalUrls]; // both
  }

  _connectRelay(url) {
    const existing = this.connections.get(url);
    if (existing?.connected) return;

    const conn = this.connections.get(url) || { ws: null, connected: false, reconnectDelay: 1000, reconnectTimer: null };
    this.connections.set(url, conn);

    try {
      const ws = new WebSocket(url);
      conn.ws = ws;

      ws.on('open', () => {
        conn.connected = true;
        conn.reconnectDelay = 1000;
        this.log(`Connected to ${url}`);
        this.onConnect(url);
        // Re-subscribe
        for (const [subId, sub] of this.subscriptions) {
          const targets = sub.scope === 'local' ? [this.localUrl]
            : sub.scope === 'external' ? this.externalUrls
            : [this.localUrl, ...this.externalUrls];
          if (targets.includes(url)) {
            this._send(url, ['REQ', subId, sub.filter]);
          }
        }
      });

      ws.on('message', (data) => {
        let msg;
        try { msg = JSON.parse(data.toString()); } catch { return; }
        if (msg[0] === 'EVENT' && msg[2]) {
          const event = msg[2];
          // Deduplicate
          if (this.seenIds.has(event.id)) return;
          this.seenIds.add(event.id);
          if (this.seenIds.size > DEDUP_CACHE_SIZE) {
            const iter = this.seenIds.values();
            for (let i = 0; i < 1000; i++) {
              this.seenIds.delete(iter.next().value);
            }
          }
          this.onEvent(event, url);
        }
      });

      ws.on('close', () => {
        conn.connected = false;
        this.log(`Disconnected from ${url}`);
        this.onDisconnect(url);
        conn.reconnectTimer = setTimeout(() => this._connectRelay(url), conn.reconnectDelay);
        conn.reconnectDelay = Math.min(conn.reconnectDelay * 2, 30000);
      });

      ws.on('error', () => {});
    } catch (e) {
      this.log(`Failed to connect to ${url}: ${e.message}`);
      conn.reconnectTimer = setTimeout(() => this._connectRelay(url), conn.reconnectDelay);
      conn.reconnectDelay = Math.min(conn.reconnectDelay * 2, 30000);
    }
  }

  _send(url, msg) {
    const conn = this.connections.get(url);
    if (conn?.ws?.readyState === WebSocket.OPEN) {
      conn.ws.send(JSON.stringify(msg));
    }
  }
}
