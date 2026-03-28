#!/usr/bin/env node
/**
 * Hydra Mesh — Long-lived connection manager.
 *
 * Connects to the Hydra relay, publishes metadata, starts heartbeat,
 * subscribes to channels/tasks/files, and queues events for async processing.
 *
 * Auto-reconnects with exponential backoff on disconnect.
 */
import { WebSocket } from 'ws';
import { loadConfig, ts, ATRIUM_SRC } from './lib.mjs';
import { EventQueue } from './queue.mjs';
import { classifyEvent } from './filter.mjs';
import { notify, triggerAgentTurn } from './notify.mjs';

const { createMetadataEvent, FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { createHeartbeatEvent, PRESENCE_KIND, HEARTBEAT_INTERVAL_MS, OFFLINE_TIMEOUT_MS } = await import(`${ATRIUM_SRC}/presence.js`);
const { createChannelMessage, CHANNEL_KIND } = await import(`${ATRIUM_SRC}/channels.js`);
const { TASK_ASSIGN, TASK_ACK, TASK_RESULT, TASK_FAILURE, decryptTaskContent, getTaskId, getTaskType } = await import(`${ATRIUM_SRC}/tasks.js`);
const { FILE_TRANSFER_KIND } = await import(`${ATRIUM_SRC}/file-transfer.js`);

const config = await loadConfig();
const member = FLEET[config.agentIndex];
const keypair = { privateKey: config.privateKey, publicKey: config.publicKey };
const queue = new EventQueue();

function log(msg) {
  console.log(`[${ts()}] ${member.emoji} ${member.name}: ${msg}`);
}

// ——— Presence tracking ———
const profiles = new Map();
const lastSeen = new Map();

function resolve(pubkey) {
  const p = profiles.get(pubkey);
  if (p) return `${p.emoji || ''} ${p.name || pubkey.substring(0, 8)}`.trim();
  return pubkey.substring(0, 8);
}

function getOnlineCount() {
  const now = Date.now();
  let count = 0;
  for (const [, seen] of lastSeen) {
    if (now - seen < OFFLINE_TIMEOUT_MS) count++;
  }
  return count;
}

// ——— Connection with reconnect ———
let ws = null;
let heartbeatInterval = null;
let reconnectDelay = 1000;
let eoseCount = 0;
let expectedEose = 0;
const MAX_RECONNECT_DELAY = 30000;

function isLive() { return eoseCount >= expectedEose && expectedEose > 0; }

function connect() {
  log(`Connecting to ${config.relayUrl}...`);
  ws = new WebSocket(config.relayUrl);

  ws.on('open', () => {
    reconnectDelay = 1000;
    eoseCount = 0;
    expectedEose = 0;
    log('Connected');

    // Publish metadata
    const meta = createMetadataEvent(keypair.privateKey, {
      name: member.name,
      about: `${member.role} of J Master Family fleet`,
      emoji: member.emoji,
    });
    send(['EVENT', meta]);

    // Subscribe (count expected EOSE)
    send(['REQ', 'meta', { kinds: [0] }]); expectedEose++;
    send(['REQ', 'presence', { kinds: [PRESENCE_KIND] }]); expectedEose++;
    send(['REQ', 'chan-general', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]); expectedEose++;
    send(['REQ', 'my-tasks', { kinds: [TASK_ASSIGN], '#p': [keypair.publicKey] }]); expectedEose++;
    if (config.agentIndex === 0) {
      send(['REQ', 'task-responses', { kinds: [TASK_ACK, TASK_RESULT, TASK_FAILURE], '#p': [keypair.publicKey] }]); expectedEose++;
    }
    send(['REQ', 'files', { kinds: [FILE_TRANSFER_KIND] }]); expectedEose++;

    // Heartbeat
    sendHeartbeat();
    heartbeatInterval = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

    // Hello
    const hello = createChannelMessage(keypair.privateKey, 'general',
      `${member.emoji} ${member.name} online — ${member.role} reporting for duty`
    );
    send(['EVENT', hello]);
    log(`Online | pubkey: ${keypair.publicKey.substring(0, 16)}...`);
  });

  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg[0] === 'EVENT') handleEvent(msg[2]);
    else if (msg[0] === 'EOSE') {
      eoseCount++;
      if (eoseCount === expectedEose) log(`Subscriptions synced — live mode (${getOnlineCount()} agents online)`);
    }
    else if (msg[0] === 'OK' && !msg[2]) log(`REJECTED: ${msg[1]?.substring(0, 8)} — ${msg[3]}`);
    else if (msg[0] === 'NOTICE') log(`NOTICE: ${msg[1]}`);
  });

  ws.on('close', () => {
    log(`Disconnected — reconnecting in ${reconnectDelay / 1000}s`);
    cleanup();
    setTimeout(connect, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, MAX_RECONNECT_DELAY);
  });

  ws.on('error', (err) => {
    log(`WS error: ${err.message}`);
  });
}

function send(msg) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg));
}

function sendHeartbeat() {
  send(['EVENT', createHeartbeatEvent(keypair.privateKey)]);
}

function cleanup() {
  if (heartbeatInterval) { clearInterval(heartbeatInterval); heartbeatInterval = null; }
}

async function handleEvent(event) {
  // Always track profiles and presence (even during replay)
  if (event.kind === 0) {
    try {
      const p = JSON.parse(event.content);
      profiles.set(event.pubkey, { name: p.name, about: p.about, emoji: p.picture });
    } catch {}
  }
  if (event.kind === PRESENCE_KIND) {
    lastSeen.set(event.pubkey, event.created_at * 1000);
  }

  // Only queue + log live events (after EOSE)
  if (!isLive()) return;

  // Queue the event with priority classification
  const { priority, reason } = classifyEvent(event, keypair.publicKey);
  if (priority !== 'background') {
    queue.append(event, priority);
  }

  // Log based on kind
  switch (event.kind) {
    case 0: {
      log(`[meta] ${profiles.get(event.pubkey)?.name || event.pubkey.substring(0, 8)} joined fleet`);
      break;
    }
    case PRESENCE_KIND: {
      const wasOffline = (Date.now() - (lastSeen.get(event.pubkey) || 0)) > OFFLINE_TIMEOUT_MS;
      // Only log transitions, not every heartbeat
      if (wasOffline && event.pubkey !== keypair.publicKey) {
        log(`[presence] ${resolve(event.pubkey)} is online (${getOnlineCount()} agents)`);
      }
      break;
    }
    case CHANNEL_KIND: {
      if (event.pubkey !== keypair.publicKey) {
        const chanTag = event.tags.find(t => t[0] === 'channel');
        log(`[#${chanTag?.[1] || '?'}] ${resolve(event.pubkey)}: ${event.content}`);
      }
      break;
    }
    case TASK_ASSIGN: {
      const taskId = getTaskId(event);
      const taskType = getTaskType(event);
      log(`[task] ASSIGNED: ${taskId} type=${taskType} from ${resolve(event.pubkey)}`);
      try {
        const payload = await decryptTaskContent(keypair.privateKey, event.pubkey, event.content);
        log(`[task] payload: ${JSON.stringify(payload).substring(0, 200)}`);
      } catch (e) {
        log(`[task] (encrypted — cannot decrypt: ${e.message})`);
      }
      break;
    }
    case TASK_ACK: case TASK_RESULT: case TASK_FAILURE: {
      const label = event.kind === TASK_ACK ? 'ACK' : event.kind === TASK_RESULT ? 'RESULT' : 'FAILURE';
      log(`[task] ${label}: ${getTaskId(event)} from ${resolve(event.pubkey)}`);
      break;
    }
    case FILE_TRANSFER_KIND: {
      try {
        const info = JSON.parse(event.content);
        log(`[file] ${info.filename} (${info.size}B) from ${resolve(event.pubkey)}`);
      } catch {}
      break;
    }
  }

  // Log critical events prominently
  if (priority === 'critical') {
    log(`*** CRITICAL: ${reason} ***`);
    if (config.autoNotify) {
      notify(`🐉 Hydra: ${reason} from ${resolve(event.pubkey)}`);
    }
    if (config.autoTrigger) {
      triggerAgentTurn(`${reason} from ${resolve(event.pubkey)}`);
    }
  }
}

// ——— Shutdown ———
process.on('SIGINT', () => { log('Shutting down (SIGINT)'); cleanup(); ws?.close(); process.exit(0); });
process.on('SIGTERM', () => { log('Shutting down (SIGTERM)'); cleanup(); ws?.close(); process.exit(0); });

// ——— Start ———
connect();
