import { describe, it, expect, beforeEach } from 'vitest';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import {
  createChannelMessage,
  channelFilter,
  getChannel,
  getMentions,
  ChannelManager,
  CHANNEL_KIND,
} from '../src/channels.js';

const sk = generateSecretKey();
const pk = getPublicKey(sk);

describe('Channel event creation', () => {
  describe('createChannelMessage', () => {
    it('creates a valid signed kind:20010 event', () => {
      const event = createChannelMessage(sk, 'general', 'hello fleet');
      expect(event.kind).toBe(CHANNEL_KIND);
      expect(event.pubkey).toBe(pk);
      expect(event.content).toBe('hello fleet');
      expect(verifyEvent(event)).toBe(true);
      expect(event.tags).toContainEqual(['channel', 'general']);
    });

    it('includes mention tags', () => {
      const other = getPublicKey(generateSecretKey());
      const event = createChannelMessage(sk, 'general', 'hey @someone', [other]);
      expect(event.tags).toContainEqual(['channel', 'general']);
      expect(event.tags).toContainEqual(['p', other]);
    });

    it('handles multiple mentions', () => {
      const pk2 = getPublicKey(generateSecretKey());
      const pk3 = getPublicKey(generateSecretKey());
      const event = createChannelMessage(sk, 'ops', 'attention', [pk2, pk3]);
      const mentions = getMentions(event);
      expect(mentions).toContain(pk2);
      expect(mentions).toContain(pk3);
    });
  });

  describe('channelFilter', () => {
    it('creates a filter for a channel', () => {
      const filter = channelFilter('general');
      expect(filter).toEqual({ kinds: [CHANNEL_KIND], '#channel': ['general'] });
    });

    it('merges extra filter fields', () => {
      const filter = channelFilter('ops', { since: 1000 });
      expect(filter.since).toBe(1000);
      expect(filter['#channel']).toEqual(['ops']);
    });
  });

  describe('getChannel', () => {
    it('extracts channel name from event', () => {
      const event = createChannelMessage(sk, 'builds', 'msg');
      expect(getChannel(event)).toBe('builds');
    });

    it('returns null if no channel tag', () => {
      expect(getChannel({ tags: [] })).toBe(null);
    });
  });

  describe('getMentions', () => {
    it('returns empty array for no mentions', () => {
      const event = createChannelMessage(sk, 'general', 'hi');
      expect(getMentions(event)).toEqual([]);
    });
  });
});

describe('ChannelManager', () => {
  let cm;
  let published;
  let subscriptions;
  let unsubscribed;

  beforeEach(() => {
    published = [];
    subscriptions = [];
    unsubscribed = [];
    cm = new ChannelManager(
      (event) => published.push(event),
      (subId, filter) => subscriptions.push({ subId, filter }),
      (subId) => unsubscribed.push(subId),
    );
  });

  it('join creates subscription', () => {
    cm.join('general');
    expect(subscriptions.length).toBe(1);
    expect(subscriptions[0].filter).toEqual(channelFilter('general'));
    expect(cm.getJoinedChannels()).toEqual(['general']);
  });

  it('join is idempotent', () => {
    cm.join('general');
    cm.join('general');
    expect(subscriptions.length).toBe(1);
  });

  it('leave unsubscribes', () => {
    cm.join('general');
    const subId = subscriptions[0].subId;
    cm.leave('general');
    expect(unsubscribed).toContain(subId);
    expect(cm.getJoinedChannels()).toEqual([]);
  });

  it('leave on unjoined channel is no-op', () => {
    cm.leave('nonexistent');
    expect(unsubscribed.length).toBe(0);
  });

  it('send publishes a channel message event', () => {
    cm.join('general');
    const event = cm.send(sk, 'general', 'hello');
    expect(published.length).toBe(1);
    expect(published[0].kind).toBe(CHANNEL_KIND);
    expect(getChannel(published[0])).toBe('general');
    expect(published[0].content).toBe('hello');
  });

  it('handleEvent stores messages for joined channels', () => {
    cm.join('general');
    const event = createChannelMessage(sk, 'general', 'test msg');
    cm.handleEvent(event);

    const history = cm.getHistory('general');
    expect(history.length).toBe(1);
    expect(history[0].content).toBe('test msg');
    expect(history[0].pubkey).toBe(pk);
    expect(history[0].channel).toBe('general');
  });

  it('handleEvent ignores messages for unjoined channels', () => {
    const event = createChannelMessage(sk, 'secret', 'hidden');
    cm.handleEvent(event);
    expect(cm.getHistory('secret')).toEqual([]);
  });

  it('handleEvent ignores non-channel events', () => {
    cm.join('general');
    cm.handleEvent({ kind: 1, tags: [], content: 'not a channel msg' });
    expect(cm.getHistory('general')).toEqual([]);
  });

  it('getHistory respects limit', () => {
    cm.join('general');
    for (let i = 0; i < 10; i++) {
      cm.handleEvent(createChannelMessage(sk, 'general', `msg ${i}`));
    }
    expect(cm.getHistory('general', 3).length).toBe(3);
    // Returns last 3
    expect(cm.getHistory('general', 3)[0].content).toBe('msg 7');
  });

  it('multiple channels are independent', () => {
    cm.join('general');
    cm.join('builds');
    cm.handleEvent(createChannelMessage(sk, 'general', 'gen msg'));
    cm.handleEvent(createChannelMessage(sk, 'builds', 'build msg'));

    expect(cm.getHistory('general').length).toBe(1);
    expect(cm.getHistory('builds').length).toBe(1);
    expect(cm.getHistory('general')[0].content).toBe('gen msg');
    expect(cm.getHistory('builds')[0].content).toBe('build msg');
  });
});
