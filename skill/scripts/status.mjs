#!/usr/bin/env node
/**
 * Hydra Mesh — Status checker.
 *
 * Shows relay stats, online agents, and recent messages.
 * Usage: node status.mjs [--json]
 */
import { WebSocket } from 'ws';
import http from 'http';
import { loadConfig, ATRIUM_SRC, PID_FILE } from './lib.mjs';
import fs from 'fs';

const { deriveKeypair, FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { PRESENCE_KIND, OFFLINE_TIMEOUT_MS } = await import(`${ATRIUM_SRC}/presence.js`);
const { CHANNEL_KIND } = await import(`${ATRIUM_SRC}/channels.js`);

const jsonMode = process.argv.includes('--json');
const config = loadConfig();

// 1. Fetch relay HTTP status
const relayHost = config.relayUrl.replace('ws://', '').replace('wss://', '');
let relayStats = null;
try {
  const res = await fetch(`http://${relayHost}/status`);
  relayStats = await res.json();
} catch (e) {
  if (!jsonMode) console.error(`Cannot reach relay at ${config.relayUrl}: ${e.message}`);
  if (jsonMode) console.log(JSON.stringify({ error: `relay unreachable: ${e.message}` }));
  process.exit(1);
}

// 2. Connect briefly to get presence + recent messages
const profiles = new Map();
const presenceMap = new Map();
const recentMessages = [];

await new Promise((resolve, reject) => {
  const ws = new WebSocket(config.relayUrl);
  const timeout = setTimeout(() => { ws.close(); resolve(); }, 3000);

  ws.on('open', () => {
    ws.send(JSON.stringify(['REQ', 'meta', { kinds: [0], limit: 20 }]));
    ws.send(JSON.stringify(['REQ', 'pres', { kinds: [PRESENCE_KIND], limit: 50 }]));
    ws.send(JSON.stringify(['REQ', 'msgs', { kinds: [CHANNEL_KIND], limit: 10 }]));
  });

  let eoseCount = 0;
  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data.toString()); } catch { return; }

    if (msg[0] === 'EOSE') {
      eoseCount++;
      if (eoseCount >= 3) { clearTimeout(timeout); ws.close(); resolve(); }
    }

    if (msg[0] !== 'EVENT') return;
    const event = msg[2];

    if (event.kind === 0) {
      try {
        const p = JSON.parse(event.content);
        profiles.set(event.pubkey, { name: p.name, emoji: p.picture, about: p.about });
      } catch {}
    } else if (event.kind === PRESENCE_KIND) {
      const existing = presenceMap.get(event.pubkey) || 0;
      if (event.created_at * 1000 > existing) {
        presenceMap.set(event.pubkey, event.created_at * 1000);
      }
    } else if (event.kind === CHANNEL_KIND) {
      const chanTag = event.tags.find(t => t[0] === 'channel');
      recentMessages.push({
        pubkey: event.pubkey,
        channel: chanTag ? chanTag[1] : '?',
        content: event.content,
        created_at: event.created_at,
      });
    }
  });

  ws.on('error', (err) => { clearTimeout(timeout); reject(err); });
});

// 3. Build output
const now = Date.now();
const agents = [];
for (const [pubkey, seen] of presenceMap) {
  const online = (now - seen) < OFFLINE_TIMEOUT_MS;
  const p = profiles.get(pubkey) || {};
  agents.push({
    pubkey: pubkey.substring(0, 16),
    name: p.name || pubkey.substring(0, 8),
    emoji: p.emoji || '',
    online,
    lastSeen: Math.floor((now - seen) / 1000),
  });
}
agents.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));

// Daemon PID
let daemonPid = null;
try {
  const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim());
  try { process.kill(pid, 0); daemonPid = pid; } catch {}
} catch {}

if (jsonMode) {
  console.log(JSON.stringify({ relay: relayStats, agents, recentMessages, daemonPid }, null, 2));
} else {
  console.log('\n  Hydra Mesh Status');
  console.log('  ' + '='.repeat(40));
  console.log(`  Relay:        ${config.relayUrl}`);
  console.log(`  Events:       ${relayStats.events}`);
  console.log(`  Connections:  ${relayStats.connections}`);
  console.log(`  Uptime:       ${relayStats.uptime}s`);
  console.log(`  Daemon PID:   ${daemonPid || 'not running'}`);
  console.log();
  console.log('  Fleet:');
  for (const a of agents) {
    const dot = a.online ? '\x1b[32m●\x1b[0m' : '\x1b[90m○\x1b[0m';
    const age = a.online ? '' : ` (${a.lastSeen}s ago)`;
    console.log(`    ${dot} ${a.emoji} ${a.name.padEnd(12)}${age}`);
  }
  if (agents.length === 0) console.log('    (no agents seen)');
  console.log();
  if (recentMessages.length > 0) {
    console.log('  Recent messages:');
    // Sort oldest first
    recentMessages.sort((a, b) => a.created_at - b.created_at);
    for (const m of recentMessages.slice(-5)) {
      const p = profiles.get(m.pubkey) || {};
      const name = p.name || m.pubkey.substring(0, 8);
      const time = new Date(m.created_at * 1000).toLocaleTimeString();
      console.log(`    [${time}] #${m.channel} ${p.emoji || ''} ${name}: ${m.content.substring(0, 80)}`);
    }
  } else {
    console.log('  No recent messages');
  }
  console.log();
}
