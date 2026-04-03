#!/usr/bin/env node
/**
 * Hydra Mesh — Receive files from kind:20030 events.
 *
 * Scans the event queue for file transfer events, extracts inline content,
 * verifies SHA256, and saves to output directory.
 *
 * Usage:
 *   node receive-file.mjs                          # list pending file transfers
 *   node receive-file.mjs --save                   # save all to default dir
 *   node receive-file.mjs --save --output-dir ~/files  # save to custom dir
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { loadConfig, ATRIUM_SRC } from './lib.mjs';

const { receiveInlineFile, parseFileTransfer, FILE_TRANSFER_KIND } = await import(`${ATRIUM_SRC}/file-transfer.js`);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const QUEUE_PATH = path.join(__dirname, '..', 'queue.jsonl');

const args = process.argv.slice(2);
const doSave = args.includes('--save');
function getArg(long, short) {
  let idx = args.indexOf(long);
  if (idx === -1 && short) idx = args.indexOf(short);
  return idx !== -1 && idx + 1 < args.length ? args[idx + 1] : null;
}
const outputDir = getArg('--output-dir', '-o') || path.join(__dirname, '..', 'received');

if (!fs.existsSync(QUEUE_PATH)) {
  console.log('No queue file found. No file transfers pending.');
  process.exit(0);
}

const lines = fs.readFileSync(QUEUE_PATH, 'utf8').trim().split('\n').filter(Boolean);
const fileEvents = [];

for (const line of lines) {
  try {
    const entry = JSON.parse(line);
    if (entry.kind === FILE_TRANSFER_KIND) {
      const info = parseFileTransfer(entry);
      fileEvents.push({ entry, info });
    }
  } catch {}
}

if (fileEvents.length === 0) {
  console.log('No file transfer events in queue.');
  process.exit(0);
}

console.log(`Found ${fileEvents.length} file transfer(s):\n`);

for (const { entry, info } of fileEvents) {
  const date = new Date(entry.created_at * 1000).toLocaleString();
  console.log(`  📄 ${info.filename} (${info.size} bytes)`);
  console.log(`     Transport: ${info.transport}`);
  console.log(`     SHA256: ${info.sha256}`);
  console.log(`     Date: ${date}`);

  if (doSave && info.transport === 'inline') {
    try {
      const result = receiveInlineFile(entry, outputDir);
      if (result.valid) {
        console.log(`     ✅ Saved to: ${result.outputPath}`);
      } else {
        console.log(`     ❌ Verification failed!`);
      }
    } catch (e) {
      console.log(`     ❌ Error: ${e.message}`);
    }
  } else if (doSave && info.transport === 'filesystem') {
    console.log(`     ⚠️  Filesystem transport — file at: ${info.path_or_url}`);
  }

  console.log('');
}

if (!doSave && fileEvents.some(f => f.info.transport === 'inline')) {
  console.log('Run with --save to extract and verify files.');
}
