#!/usr/bin/env node
/**
 * Fleet Presence Publisher — Publishes kind:30001 fleet status to external relays.
 *
 * Intended for Hamster (coordinator, index 0) to run.
 * Publishes every 30s with aggregate fleet presence info.
 *
 * Usage: node fleet-presence.mjs [--external-url wss://relay.example.com]
 */
import { WebSocket } from 'ws';
import { loadConfig, ts, ATRIUM_SRC } from './lib.mjs';

const { deriveKeypair, FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { PRESENCE_KIND, OFFLINE_TIMEOUT_MS } = await import(`${ATRIUM_SRC}/presence.js`);
const { finalizeEvent } = await import('nostr-tools');

const EXT_PRESENCE_KIND = 30001;
const PUBLISH_INTERVAL = 30000; // 30s
const FLEET_ID = 'jmaster-family';

const config = loadConfig();
const member = FLEET[config.agentIndex];
const keypair = deriveKeypair(config.fleetSeed, config.agentIndex);

// Parse external URL from args or config
const extArg = process.argv.indexOf('--external-url');
const externalUrl = extArg !== -1 ? process.argv[extArg + 1] : null;

function log(msg) {
  console.log(`[${ts()}] ${member.emoji} ${member.name} [fleet-presence]: ${msg}`);
}

if (!externalUrl) {
  log('No --external-url provided. Fleet presence requires an external relay.');
  log('Usage: node fleet-presence.mjs --external-url wss://relay.example.com');
  process.exit(1);
}

// First, connect to local relay to get presence data
const presenceMap = new Map(); // pubkey → lastSeen (ms)
const profiles = new Map();

const localWs = new WebSocket(config.relayUrl);
localWs.on('open', () => {
  log(`Connected to local relay ${config.relayUrl}`);
  localWs.send(JSON.stringify(['REQ', 'meta', { kinds: [0], limit: 20 }]));
  localWs.send(JSON.stringify(['REQ', 'pres', { kinds: [PRESENCE_KIND] }]));
});

localWs.on('message', (data) => {
  let msg;
  try { msg = JSON.parse(data.toString()); } catch { return; }
  if (msg[0] !== 'EVENT') return;
  const event = msg[2];
  if (event.kind === 0) {
    try {
      const p = JSON.parse(event.content);
      profiles.set(event.pubkey, p.name || event.pubkey.substring(0, 8));
    } catch {}
  }
  if (event.kind === PRESENCE_KIND) {
    const existing = presenceMap.get(event.pubkey) || 0;
    if (event.created_at * 1000 > existing) {
      presenceMap.set(event.pubkey, event.created_at * 1000);
    }
  }
});

// Connect to external relay
const extWs = new WebSocket(externalUrl);
extWs.on('open', () => {
  log(`Connected to external relay ${externalUrl}`);
  startPublishing();
});

extWs.on('error', (err) => {
  log(`External relay error: ${err.message}`);
});

extWs.on('close', () => {
  log('External relay disconnected');
  process.exit(1);
});

function startPublishing() {
  publishFleetPresence();
  setInterval(publishFleetPresence, PUBLISH_INTERVAL);
}

function publishFleetPresence() {
  const now = Date.now();
  let online = 0;
  let idle = 0;
  const capabilities = new Set();

  for (const [pubkey, lastSeen] of presenceMap) {
    if (now - lastSeen < OFFLINE_TIMEOUT_MS) {
      online++;
    } else if (now - lastSeen < OFFLINE_TIMEOUT_MS * 4) {
      idle++;
    }
  }

  // Map roles to capabilities
  for (const m of FLEET) {
    const kp = keypair; // We only know our own key but can list fleet capabilities
    capabilities.add(m.role.toLowerCase());
  }

  const event = finalizeEvent({
    kind: EXT_PRESENCE_KIND,
    created_at: Math.floor(now / 1000),
    tags: [
      ['fleet', FLEET_ID],
      ['agents_online', String(online)],
      ['agents_idle', String(idle)],
      ['capabilities', Array.from(capabilities).join(',')],
      ['expiry', String(Math.floor(now / 1000) + 90)],
    ],
    content: JSON.stringify({
      fleet: FLEET_ID,
      online,
      idle,
      total: FLEET.length,
    }),
  }, keypair.privateKey);

  if (extWs.readyState === WebSocket.OPEN) {
    extWs.send(JSON.stringify(['EVENT', event]));
    log(`Published fleet presence: ${online} online, ${idle} idle`);
  }
}

process.on('SIGINT', () => { log('Stopping'); localWs.close(); extWs.close(); process.exit(0); });
process.on('SIGTERM', () => { log('Stopping'); localWs.close(); extWs.close(); process.exit(0); });
