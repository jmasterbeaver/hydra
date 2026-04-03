#!/usr/bin/env node
/**
 * Hydra Dashboard — Real-time terminal view of mesh status.
 *
 * Shows relay status, fleet presence, recent events, queue depth.
 * Refreshes every 2 seconds. Ctrl-C to exit.
 */
import { WebSocket } from 'ws';
import { loadConfig, ts, ATRIUM_SRC, PID_FILE } from './lib.mjs';
import { EventQueue } from './queue.mjs';
import fs from 'fs';

const { FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { PRESENCE_KIND, OFFLINE_TIMEOUT_MS } = await import(`${ATRIUM_SRC}/presence.js`);
const { CHANNEL_KIND } = await import(`${ATRIUM_SRC}/channels.js`);

const config = await loadConfig();
const member = FLEET[config.agentIndex];
const queue = new EventQueue();

// State
const profiles = new Map();
const presenceMap = new Map();
const recentEvents = [];
let relayStats = null;
let wsConnected = false;

// Connect to relay
const ws = new WebSocket(config.relayUrl);

ws.on('open', () => {
  wsConnected = true;
  ws.send(JSON.stringify(['REQ', 'meta', { kinds: [0], limit: 20 }]));
  ws.send(JSON.stringify(['REQ', 'pres', { kinds: [PRESENCE_KIND] }]));
  ws.send(JSON.stringify(['REQ', 'recent', { kinds: [CHANNEL_KIND], limit: 8 }]));
});

ws.on('message', (data) => {
  let msg;
  try { msg = JSON.parse(data.toString()); } catch { return; }
  if (msg[0] !== 'EVENT') return;
  const event = msg[2];
  if (event.kind === 0) {
    try { const p = JSON.parse(event.content); profiles.set(event.pubkey, p); } catch {}
  } else if (event.kind === PRESENCE_KIND) {
    const prev = presenceMap.get(event.pubkey) || 0;
    if (event.created_at * 1000 > prev) presenceMap.set(event.pubkey, event.created_at * 1000);
  } else if (event.kind === CHANNEL_KIND) {
    recentEvents.push(event);
    if (recentEvents.length > 10) recentEvents.shift();
  }
});

ws.on('close', () => { wsConnected = false; });
ws.on('error', () => {});

function resolveName(pk) {
  const p = profiles.get(pk);
  return p ? `${p.picture || ''} ${p.name || pk.substring(0, 8)}`.trim() : pk.substring(0, 8);
}

// Render loop
const REFRESH = 2000;
function render() {
  const now = Date.now();
  const lines = [];

  lines.push('\x1b[2J\x1b[H'); // clear screen
  lines.push(`\x1b[1m  Hydra Dashboard\x1b[0m  —  ${member.emoji} ${member.name}  —  ${new Date().toLocaleTimeString()}`);
  lines.push('  ' + '─'.repeat(56));

  // Relay
  lines.push(`  Relay: ${wsConnected ? '\x1b[32mconnected\x1b[0m' : '\x1b[31mdisconnected\x1b[0m'} (${config.relayUrl})`);

  // Daemon PID
  let daemonPid = null;
  try { const pid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim()); process.kill(pid, 0); daemonPid = pid; } catch {}
  lines.push(`  Daemon: ${daemonPid ? `PID ${daemonPid}` : '\x1b[33mnot running\x1b[0m'}`);

  // Queue
  const summary = queue.getSummary();
  lines.push(`  Queue:  ${summary.total} total, ${summary.unread} unread (${summary.critical} critical)`);
  lines.push('');

  // Fleet
  lines.push('  \x1b[1mFleet Presence\x1b[0m');
  const agents = [];
  for (const [pk, seen] of presenceMap) {
    const online = (now - seen) < OFFLINE_TIMEOUT_MS;
    agents.push({ pk, online, seen, name: resolveName(pk) });
  }
  agents.sort((a, b) => (b.online - a.online) || a.name.localeCompare(b.name));
  if (agents.length === 0) {
    lines.push('    (no agents seen yet)');
  } else {
    for (const a of agents) {
      const dot = a.online ? '\x1b[32m●\x1b[0m' : '\x1b[90m○\x1b[0m';
      const ago = Math.floor((now - a.seen) / 1000);
      lines.push(`    ${dot} ${a.name.padEnd(20)} ${a.online ? '' : `(${ago}s ago)`}`);
    }
  }
  lines.push('');

  // Recent messages
  lines.push('  \x1b[1mRecent Messages\x1b[0m');
  if (recentEvents.length === 0) {
    lines.push('    (none)');
  } else {
    for (const e of recentEvents.slice(-6)) {
      const name = resolveName(e.pubkey);
      const ch = e.tags.find(t => t[0] === 'channel');
      const time = new Date(e.created_at * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const preview = e.content.substring(0, 50) + (e.content.length > 50 ? '...' : '');
      lines.push(`    [${time}] #${ch?.[1] || '?'} ${name}: ${preview}`);
    }
  }
  lines.push('');
  lines.push('  \x1b[90mPress Ctrl-C to exit\x1b[0m');

  process.stdout.write(lines.join('\n') + '\n');
}

// Initial delay for WS to connect
setTimeout(() => {
  render();
  setInterval(render, REFRESH);
}, 1500);

process.on('SIGINT', () => { ws.close(); process.exit(0); });
