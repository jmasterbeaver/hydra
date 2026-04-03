#!/usr/bin/env node
/**
 * Hydra Mesh — File transfer via kind:20030 events.
 *
 * Copies the file to a shared directory, computes SHA256,
 * publishes a file-transfer event so the receiving agent
 * can verify and locate it.
 *
 * Usage:
 *   node send-file.mjs --file /path/to/doc.md
 *   node send-file.mjs --file ./report.md --shared-dir /tmp/hydra-files
 */
import { WebSocket } from 'ws';
import fs from 'fs';
import path from 'path';
import { loadConfig, ATRIUM_SRC } from './lib.mjs';

const { FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { writeAndCreateEvent } = await import(`${ATRIUM_SRC}/file-transfer.js`);

// Parse args
const args = process.argv.slice(2);
function getArg(long, short) {
  let idx = args.indexOf(long);
  if (idx === -1 && short) idx = args.indexOf(short);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : null;
}

const filePath = getArg('--file', '-f');
const sharedDir = getArg('--shared-dir', '-d') || '/tmp/hydra-files';

if (!filePath) {
  console.error('Usage: node send-file.mjs --file <path> [--shared-dir <dir>]');
  console.error('');
  console.error('Options:');
  console.error('  --file, -f       Path to the file to send (required)');
  console.error('  --shared-dir, -d Shared directory for file exchange (default: /tmp/hydra-files)');
  process.exit(1);
}

if (!fs.existsSync(filePath)) {
  console.error(`File not found: ${filePath}`);
  process.exit(1);
}

const config = await loadConfig();
const member = FLEET[config.agentIndex];
const filename = path.basename(filePath);
const data = fs.readFileSync(filePath);

console.log(`📁 Preparing file transfer: ${filename} (${data.length} bytes)`);

const { event, filePath: destPath } = writeAndCreateEvent(
  config.privateKey,
  sharedDir,
  filename,
  data,
);

console.log(`📂 File copied to: ${destPath}`);

// Publish event to relay
const ws = new WebSocket(config.relayUrl);

ws.on('open', () => {
  ws.send(JSON.stringify(['EVENT', event]));
});

ws.on('message', (raw) => {
  let msg;
  try { msg = JSON.parse(raw.toString()); } catch { return; }
  if (msg[0] === 'OK') {
    if (msg[2]) {
      console.log(`${member.emoji} File transfer published: ${filename}`);
      console.log(`   SHA256: ${JSON.parse(event.content).sha256}`);
      console.log(`   Path:   ${destPath}`);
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

setTimeout(() => { console.error('Timeout'); ws.close(); process.exit(1); }, 5000);
