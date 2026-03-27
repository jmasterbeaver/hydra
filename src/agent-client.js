#!/usr/bin/env node
/**
 * Hydra Agent Client — connects an agent to the local relay.
 *
 * Usage: node src/agent-client.js <agent-index>
 *   0 = Hamster, 1 = Beaver, 2 = Otter, 3 = Hedgehog, 4 = Pig Junior, 5 = Crow
 *
 * Reads FLEET_SEED from .env file or environment.
 * Connects via WebSocket, publishes metadata, starts heartbeat, joins channels.
 */
import { WebSocket } from 'ws';
import fs from 'fs';
import path from 'path';
import { deriveKeypair, createMetadataEvent, FLEET } from './identity.js';
import { createHeartbeatEvent, PRESENCE_KIND, HEARTBEAT_INTERVAL_MS } from './presence.js';
import { createChannelMessage, CHANNEL_KIND } from './channels.js';
import {
  TASK_ASSIGN, TASK_ACK, TASK_RESULT, TASK_FAILURE,
  decryptTaskContent, getTaskId, getTaskType,
} from './tasks.js';
import { FILE_TRANSFER_KIND } from './file-transfer.js';

// ——— Load .env ———
function loadEnv() {
  try {
    const envPath = path.join(import.meta.dirname, '..', '.env');
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.substring(0, eq);
      let val = trimmed.substring(eq + 1);
      if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {}
}
loadEnv();

// ——— Config ———
const agentIndex = parseInt(process.argv[2]);
if (isNaN(agentIndex) || agentIndex < 0 || agentIndex > 5) {
  console.error('Usage: node src/agent-client.js <agent-index>');
  console.error('  0=Hamster, 1=Beaver, 2=Otter, 3=Hedgehog, 4=Pig Junior, 5=Crow');
  process.exit(1);
}

const FLEET_SEED = process.env.FLEET_SEED;
if (!FLEET_SEED) {
  console.error('ERROR: FLEET_SEED not set. Add it to .env or set as environment variable.');
  process.exit(1);
}

const PORT = process.env.PORT || '9999';
const RELAY_URL = `ws://127.0.0.1:${PORT}`;

// ——— Derive identity ———
const member = FLEET[agentIndex];
const keypair = deriveKeypair(FLEET_SEED, agentIndex);

function ts() {
  return new Date().toISOString().substring(11, 23);
}

function log(msg) {
  console.log(`[${ts()}] ${member.emoji} ${member.name}: ${msg}`);
}

// ——— Connect ———
log(`Connecting to ${RELAY_URL}...`);
log(`Pubkey: ${keypair.publicKey}`);

const ws = new WebSocket(RELAY_URL);
let heartbeatInterval = null;

ws.on('open', () => {
  log('Connected to relay');

  // 1. Publish kind:0 metadata
  const meta = createMetadataEvent(keypair.privateKey, {
    name: member.name,
    about: `${member.role} of J Master Family fleet`,
    emoji: member.emoji,
  });
  send(['EVENT', meta]);
  log('Published kind:0 metadata');

  // 2. Subscribe to events we care about
  // Tasks assigned to us
  send(['REQ', 'my-tasks', { kinds: [TASK_ASSIGN], '#p': [keypair.publicKey] }]);
  // Task responses (if we're coordinator)
  if (agentIndex === 0) {
    send(['REQ', 'task-responses', { kinds: [TASK_ACK, TASK_RESULT, TASK_FAILURE], '#p': [keypair.publicKey] }]);
  }
  // Channel messages in #general
  send(['REQ', 'chan-general', { kinds: [CHANNEL_KIND], '#channel': ['general'] }]);
  // Presence heartbeats
  send(['REQ', 'presence', { kinds: [PRESENCE_KIND] }]);
  // File transfers
  send(['REQ', 'files', { kinds: [FILE_TRANSFER_KIND] }]);
  // Metadata
  send(['REQ', 'meta', { kinds: [0] }]);
  log('Subscribed to tasks, channels, presence, files, metadata');

  // 3. Start heartbeat
  sendHeartbeat();
  heartbeatInterval = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);
  log(`Heartbeat started (every ${HEARTBEAT_INTERVAL_MS / 1000}s)`);

  // 4. Say hello in #general
  const hello = createChannelMessage(keypair.privateKey, 'general',
    `${member.emoji} ${member.name} online — ${member.role} reporting for duty`
  );
  send(['EVENT', hello]);
  log('Sent hello to #general');
});

ws.on('message', (data) => {
  let msg;
  try {
    msg = JSON.parse(data.toString());
  } catch {
    log(`Bad JSON from relay: ${data.toString().substring(0, 100)}`);
    return;
  }

  const type = msg[0];

  switch (type) {
    case 'EVENT': {
      const subId = msg[1];
      const event = msg[2];
      handleEvent(subId, event);
      break;
    }
    case 'OK': {
      const [, eventId, success, message] = msg;
      if (!success) {
        log(`REJECTED: ${eventId.substring(0, 8)}... — ${message}`);
      }
      break;
    }
    case 'EOSE': {
      // End of stored events for subscription — normal
      break;
    }
    case 'NOTICE': {
      log(`NOTICE: ${msg[1]}`);
      break;
    }
    default:
      log(`Unknown relay message: ${type}`);
  }
});

ws.on('close', () => {
  log('Disconnected from relay');
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  process.exit(0);
});

ws.on('error', (err) => {
  log(`WebSocket error: ${err.message}`);
});

// ——— Helpers ———
function send(msg) {
  if (ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(msg));
  }
}

function sendHeartbeat() {
  const hb = createHeartbeatEvent(keypair.privateKey);
  send(['EVENT', hb]);
}

async function handleEvent(subId, event) {
  switch (event.kind) {
    case 0: {
      try {
        const profile = JSON.parse(event.content);
        log(`[meta] ${profile.name || event.pubkey.substring(0, 8)} — ${profile.about || '(no about)'}`);
      } catch {
        log(`[meta] ${event.pubkey.substring(0, 8)}...`);
      }
      break;
    }
    case PRESENCE_KIND: {
      // Quiet — too noisy to log every heartbeat
      break;
    }
    case CHANNEL_KIND: {
      const chanTag = event.tags.find(t => t[0] === 'channel');
      const chan = chanTag ? chanTag[1] : '?';
      log(`[#${chan}] ${event.pubkey.substring(0, 8)}: ${event.content}`);
      break;
    }
    case TASK_ASSIGN: {
      const taskId = getTaskId(event);
      const taskType = getTaskType(event);
      log(`[task] Assigned: ${taskId} type=${taskType} from ${event.pubkey.substring(0, 8)}`);
      try {
        const payload = await decryptTaskContent(keypair.privateKey, event.pubkey, event.content);
        log(`[task] Payload: ${JSON.stringify(payload).substring(0, 200)}`);
      } catch (e) {
        log(`[task] Could not decrypt: ${e.message}`);
      }
      break;
    }
    case TASK_ACK:
    case TASK_RESULT:
    case TASK_FAILURE: {
      const taskId = getTaskId(event);
      const kindName = event.kind === TASK_ACK ? 'ACK' : event.kind === TASK_RESULT ? 'RESULT' : 'FAILURE';
      log(`[task] ${kindName}: ${taskId} from ${event.pubkey.substring(0, 8)}`);
      break;
    }
    case FILE_TRANSFER_KIND: {
      try {
        const info = JSON.parse(event.content);
        log(`[file] ${info.filename} (${info.size} bytes) sha256=${info.sha256.substring(0, 12)}... from ${event.pubkey.substring(0, 8)}`);
      } catch {
        log(`[file] event from ${event.pubkey.substring(0, 8)}`);
      }
      break;
    }
    default:
      log(`[kind:${event.kind}] from ${event.pubkey.substring(0, 8)}`);
  }
}

// ——— Graceful shutdown ———
process.on('SIGINT', () => {
  log('Shutting down...');
  if (heartbeatInterval) clearInterval(heartbeatInterval);
  ws.close();
});

// ——— Interactive input ———
import readline from 'readline';
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (trimmed.startsWith('/quit')) {
    log('Shutting down...');
    if (heartbeatInterval) clearInterval(heartbeatInterval);
    ws.close();
    rl.close();
    return;
  }
  // Default: send to #general
  const channel = trimmed.startsWith('/ch ') ? trimmed.split(' ')[1] : 'general';
  const content = trimmed.startsWith('/ch ') ? trimmed.split(' ').slice(2).join(' ') : trimmed;
  const msg = createChannelMessage(keypair.privateKey, channel, content);
  send(['EVENT', msg]);
  log(`Sent to #${channel}: ${content}`);
});
