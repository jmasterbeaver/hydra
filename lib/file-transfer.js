/**
 * File Transfer — kind:20030 events for notifying agents about shared files.
 *
 * Phase 1 transport: 'filesystem' — files written to a shared directory,
 * the Nostr event is the notification with metadata + SHA256 for verification.
 *
 * Phase 2 transport: 'blossom' — BUD-01 blob upload/download (future).
 *
 * Event content: JSON { filename, size, sha256, transport, path_or_url }
 * Tags: ['t', sha256], ['filename', name], ['size', bytes_string]
 */
import { finalizeEvent } from 'nostr-tools';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const FILE_TRANSFER_KIND = 20030;

/**
 * Compute SHA256 hash of a buffer or file contents.
 */
export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Create a file transfer event (kind:20030).
 * The file should already be written to the shared directory.
 *
 * @param {Uint8Array} privateKey
 * @param {object} fileInfo - { filename, size, sha256, transport, path_or_url }
 */
export function createFileTransferEvent(privateKey, fileInfo) {
  const content = JSON.stringify({
    filename: fileInfo.filename,
    size: fileInfo.size,
    sha256: fileInfo.sha256,
    transport: fileInfo.transport || 'filesystem',
    path_or_url: fileInfo.path_or_url,
  });
  return finalizeEvent({
    kind: FILE_TRANSFER_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['t', fileInfo.sha256],
      ['filename', fileInfo.filename],
      ['size', String(fileInfo.size)],
    ],
    content,
  }, privateKey);
}

/**
 * Write a file to the shared directory and create a transfer event.
 * Convenience function that handles hashing + event creation.
 *
 * @param {Uint8Array} privateKey
 * @param {string} sharedDir - path to shared file directory
 * @param {string} filename - destination filename
 * @param {Buffer|string} data - file contents
 * @returns {{ event, filePath }} - the signed event and the path where file was written
 */
export function writeAndCreateEvent(privateKey, sharedDir, filename, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const hash = sha256(buf);
  const filePath = path.join(sharedDir, filename);
  fs.mkdirSync(sharedDir, { recursive: true });
  fs.writeFileSync(filePath, buf);

  const event = createFileTransferEvent(privateKey, {
    filename,
    size: buf.length,
    sha256: hash,
    transport: 'filesystem',
    path_or_url: filePath,
  });

  return { event, filePath };
}

/**
 * Verify a file transfer event: check that the file exists and SHA256 matches.
 *
 * @param {object} event - kind:20030 Nostr event
 * @param {string} sharedDir - path to shared file directory (used as fallback for resolution)
 * @returns {{ valid: boolean, error?: string }}
 */
export function verifyFileTransfer(event, sharedDir) {
  let info;
  try {
    info = JSON.parse(event.content);
  } catch {
    return { valid: false, error: 'invalid event content' };
  }

  if (info.transport !== 'filesystem') {
    return { valid: false, error: `unsupported transport: ${info.transport}` };
  }

  // Resolve path: use path_or_url if absolute, otherwise look in sharedDir
  let filePath = info.path_or_url;
  if (!path.isAbsolute(filePath)) {
    filePath = path.join(sharedDir, info.filename);
  }

  if (!fs.existsSync(filePath)) {
    return { valid: false, error: 'file not found' };
  }

  const data = fs.readFileSync(filePath);
  const actualHash = sha256(data);

  if (actualHash !== info.sha256) {
    return { valid: false, error: `sha256 mismatch: expected ${info.sha256}, got ${actualHash}` };
  }

  if (data.length !== info.size) {
    return { valid: false, error: `size mismatch: expected ${info.size}, got ${data.length}` };
  }

  return { valid: true };
}

/**
 * Parse file info from a kind:20030 event.
 */
export function parseFileTransfer(event) {
  return JSON.parse(event.content);
}
