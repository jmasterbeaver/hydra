#!/usr/bin/env node
/**
 * Hydra Mesh — One-shot message sender.
 *
 * Usage:
 *   node send.mjs --channel general --message "hello from beaver"
 *   node send.mjs -c builds -m "deploy complete"
 */
import { WebSocket } from 'ws';
import { loadConfig, ATRIUM_SRC } from './lib.mjs';

const { deriveKeypair, FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { createChannelMessage } = await import(`${ATRIUM_SRC}/channels.js`);

// Parse args
const args = process.argv.slice(2);
function getArg(long, short) {
  let idx = args.indexOf(long);
  if (idx === -1) idx = args.indexOf(short);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : null;
}

const channel = getArg('--channel', '-c') || 'general';
const message = getArg('--message', '-m');

if (!message) {
  console.error('Usage: node send.mjs --channel <name> --message <text>');
  process.exit(1);
}

const config = loadConfig();
const member = FLEET[config.agentIndex];
const keypair = deriveKeypair(config.fleetSeed, config.agentIndex);

const ws = new WebSocket(config.relayUrl);

ws.on('open', () => {
  const event = createChannelMessage(keypair.privateKey, channel, message);
  ws.send(JSON.stringify(['EVENT', event]));
});

ws.on('message', (data) => {
  let msg;
  try { msg = JSON.parse(data.toString()); } catch { return; }
  if (msg[0] === 'OK') {
    if (msg[2]) {
      console.log(`${member.emoji} Sent to #${channel}: ${message}`);
    } else {
      console.error(`Rejected: ${msg[3]}`);
    }
    ws.close();
  }
});

ws.on('error', (err) => {
  console.error(`Connection failed: ${err.message}`);
  process.exit(1);
});

ws.on('close', () => process.exit(0));

// Timeout safety
setTimeout(() => { console.error('Timeout'); ws.close(); process.exit(1); }, 5000);
