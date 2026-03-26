/**
 * Channel Protocol — kind:20010 events for named channel messaging.
 *
 * Channels are a tag convention on Nostr events:
 *   kind: 20010
 *   tags: [['channel', channelName], optionally ['p', pubkey] for mentions]
 *   content: message text
 *
 * Subscribing to a channel is just a REQ filter:
 *   { kinds: [20010], '#channel': [channelName] }
 */
import { finalizeEvent } from 'nostr-tools';

export const CHANNEL_KIND = 20010;

/**
 * Create a channel message event (kind:20010).
 *
 * @param {Uint8Array} privateKey
 * @param {string} channel - channel name
 * @param {string} content - message text
 * @param {string[]} [mentions] - pubkeys to mention via 'p' tags
 */
export function createChannelMessage(privateKey, channel, content, mentions = []) {
  const tags = [['channel', channel]];
  for (const pk of mentions) {
    tags.push(['p', pk]);
  }
  return finalizeEvent({
    kind: CHANNEL_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content,
  }, privateKey);
}

/**
 * Build a NIP-01 subscription filter for a channel.
 */
export function channelFilter(channelName, extra = {}) {
  return { kinds: [CHANNEL_KIND], '#channel': [channelName], ...extra };
}

/**
 * Extract channel name from a kind:20010 event.
 */
export function getChannel(event) {
  const tag = event.tags.find(t => t[0] === 'channel');
  return tag ? tag[1] : null;
}

/**
 * Extract mentioned pubkeys from a channel event.
 */
export function getMentions(event) {
  return event.tags.filter(t => t[0] === 'p').map(t => t[1]);
}

/**
 * Client-side channel manager.
 * Wraps subscribe/publish operations for named channels.
 */
export class ChannelManager {
  /**
   * @param {Function} publishFn - (event) => void, sends signed event to relay
   * @param {Function} subscribeFn - (subId, filter) => void, creates relay subscription
   * @param {Function} unsubscribeFn - (subId) => void, closes relay subscription
   */
  constructor(publishFn, subscribeFn, unsubscribeFn) {
    this._publishFn = publishFn;
    this._subscribeFn = subscribeFn;
    this._unsubscribeFn = unsubscribeFn;
    this._channels = new Map(); // channelName → subId
    this._messages = new Map(); // channelName → message[]
    this._subCounter = 0;
  }

  /**
   * Join a channel (subscribe to its events).
   */
  join(channel) {
    if (this._channels.has(channel)) return; // already joined
    const subId = `chan:${channel}:${++this._subCounter}`;
    this._channels.set(channel, subId);
    this._messages.set(channel, []);
    this._subscribeFn(subId, channelFilter(channel));
  }

  /**
   * Leave a channel (unsubscribe).
   */
  leave(channel) {
    const subId = this._channels.get(channel);
    if (!subId) return;
    this._unsubscribeFn(subId);
    this._channels.delete(channel);
    this._messages.delete(channel);
  }

  /**
   * Send a message to a channel.
   */
  send(privateKey, channel, content, mentions = []) {
    const event = createChannelMessage(privateKey, channel, content, mentions);
    this._publishFn(event);
    return event;
  }

  /**
   * Handle an inbound event. Stores it if it belongs to a joined channel.
   */
  handleEvent(event) {
    if (event.kind !== CHANNEL_KIND) return;
    const channel = getChannel(event);
    if (!channel) return;
    const msgs = this._messages.get(channel);
    if (msgs) {
      msgs.push({
        id: event.id,
        pubkey: event.pubkey,
        content: event.content,
        channel,
        mentions: getMentions(event),
        created_at: event.created_at,
      });
    }
  }

  /**
   * Get message history for a channel.
   */
  getHistory(channel, limit = 50) {
    const msgs = this._messages.get(channel) || [];
    return msgs.slice(-limit);
  }

  /**
   * Get list of joined channels.
   */
  getJoinedChannels() {
    return Array.from(this._channels.keys());
  }
}
