#!/usr/bin/env node
/**
 * Hydra Mesh — File transfer via kind:20030 Nostr events.
 *
 * Default: inline transport — file content base64-encoded in the event.
 * No shared filesystem needed. Max 1MB.
 *
 * Usage:
 *   node send-file.mjs --file /path/to/doc.md
 *   node send-file.mjs --file ./report.md --output-dir ~/received-files
 */
import { WebSocket } from 'ws';
import fs from 'fs';
import path from 'path';
import { loadConfig, ATRIUM_SRC } from './lib.mjs';

const { FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { readAndCreateInlineEvent, INLINE_MAX_BYTES } = await import(`${ATRIUM_SRC}/file-transfer.js`);

// Parse args
const args = process.argv.slice(2);
function getArg(long, short) {
  let idx = args.indexOf(long);
  if (idx === -1 && short) idx = args.indexOf(short);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : null;
}

const filePath = getArg('--file', '-f');

if (!filePath) {
  console.error('Usage: node send-file.mjs --file <path>');
  console.error('');
  console.error('Sends file content over Nostr (base64 inline, max 1MB).');
  console.error('Receiver extracts and verifies via SHA256.');
  process.exit(1);
}

if (!fs.existsSync(filePath)) {
  console.error(`File not found: ${filePath}`);
  process.exit(1);
}

const stat = fs.statSync(filePath);
if (stat.size > INLINE_MAX_BYTES) {
  console.error(`File too large: ${stat.size} bytes (max ${INLINE_MAX_BYTES} for inline transport)`);
  process.exit(1);
}

const config = await loadConfig();
const member = FLEET[config.agentIndex];
const filename = path.basename(filePath);

console.log(`📁 Sending file: ${filename} (${stat.size} bytes) via Nostr inline transport`);

const event = readAndCreateInlineEvent(config.privateKey, filePath);

const ws = new WebSocket(config.relayUrl);

ws.on('open', () => {
  ws.send(JSON.stringify(['EVENT', event]));
});

ws.on('message', (raw) => {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return; }
  if (msg[0] === 'OK') {
    if (msg[2]) {
      const info = JSON.parse(event.content);
      console.log(`${member.emoji} File sent: ${filename}`);
      console.log(`   SHA256: ${info.sha256}`);
      console.log(`   Size:   ${info.size} bytes`);
      console.log(`   Transport: inline (base64 in Nostr event)`);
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

setTimeout(() => { console.error('Timeout'); ws.close(); process.exit(1); }, 10000);
