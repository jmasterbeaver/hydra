/**
 * File Transfer — kind:20030 events for sharing files between agents.
 *
 * Transports:
 *   'inline'     — file content base64-encoded inside the Nostr event (default, ≤1MB)
 *   'filesystem' — notification only, file at a local path (legacy, same-user only)
 *   'blossom'    — BUD-01 blob upload/download (future)
 *
 * Inline event content: JSON { filename, size, sha256, transport, data }
 *   where data is base64-encoded file content.
 *
 * Tags: ['t', sha256], ['filename', name], ['size', bytes_string], ['transport', type]
 */
import { finalizeEvent } from 'nostr-tools';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export const FILE_TRANSFER_KIND = 20030;
export const INLINE_MAX_BYTES = 1_048_576; // 1MB limit for inline transport

/**
 * Compute SHA256 hash of a buffer or file contents.
 */
export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * Create an inline file transfer event (kind:20030).
 * File content is base64-encoded inside the event — no shared filesystem needed.
 *
 * @param {Uint8Array} privateKey
 * @param {string} filename
 * @param {Buffer|string} data - file contents
 * @returns {object} signed Nostr event
 */
export function createInlineFileEvent(privateKey, filename, data) {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  if (buf.length > INLINE_MAX_BYTES) {
    throw new Error(`File too large for inline transport: ${buf.length} bytes (max ${INLINE_MAX_BYTES})`);
  }
  const hash = sha256(buf);
  const content = JSON.stringify({
    filename,
    size: buf.length,
    sha256: hash,
    transport: 'inline',
    data: buf.toString('base64'),
  });
  return finalizeEvent({
    kind: FILE_TRANSFER_KIND,
    created_at: Math.floor(Date.now() / 1000),
    tags: [
      ['t', hash],
      ['filename', filename],
      ['size', String(buf.length)],
      ['transport', 'inline'],
    ],
    content,
  }, privateKey);
}

/**
 * Create a filesystem file transfer event (kind:20030).
 * Legacy: only works when sender and receiver share filesystem access.
 *
 * @param {Uint8Array} privateKey
 * @param {object} fileInfo - { filename, size, sha256, path_or_url }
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
      ['transport', fileInfo.transport || 'filesystem'],
    ],
    content,
  }, privateKey);
}

/**
 * Read a file and create an inline transfer event.
 * Convenience: reads file from disk, base64 encodes, publishes via Nostr.
 *
 * @param {Uint8Array} privateKey
 * @param {string} filePath - path to source file
 * @returns {object} signed Nostr event
 */
export function readAndCreateInlineEvent(privateKey, filePath) {
  const data = fs.readFileSync(filePath);
  const filename = path.basename(filePath);
  return createInlineFileEvent(privateKey, filename, data);
}

/**
 * Extract file from an inline transfer event.
 * Returns the decoded file content as a Buffer.
 *
 * @param {object} event - kind:20030 Nostr event with transport:'inline'
 * @param {string} [outputDir] - if provided, writes file to this directory
 * @returns {{ filename, data, sha256, valid, outputPath? }}
 */
export function receiveInlineFile(event, outputDir) {
  const info = JSON.parse(event.content);
  if (info.transport !== 'inline') {
    throw new Error(`Not an inline transfer: transport=${info.transport}`);
  }
  const buf = Buffer.from(info.data, 'base64');
  const actualHash = sha256(buf);
  const valid = actualHash === info.sha256 && buf.length === info.size;

  const result = {
    filename: info.filename,
    data: buf,
    sha256: actualHash,
    valid,
  };

  if (outputDir && valid) {
    fs.mkdirSync(outputDir, { recursive: true });
    const outputPath = path.join(outputDir, info.filename);
    fs.writeFileSync(outputPath, buf);
    result.outputPath = outputPath;
  }

  return result;
}

/**
 * Verify a file transfer event (any transport).
 */
export function verifyFileTransfer(event, sharedDir) {
  let info;
  try {
    info = JSON.parse(event.content);
  } catch {
    return { valid: false, error: 'invalid event content' };
  }

  if (info.transport === 'inline') {
    const buf = Buffer.from(info.data, 'base64');
    const actualHash = sha256(buf);
    if (actualHash !== info.sha256) {
      return { valid: false, error: `sha256 mismatch: expected ${info.sha256}, got ${actualHash}` };
    }
    if (buf.length !== info.size) {
      return { valid: false, error: `size mismatch: expected ${info.size}, got ${buf.length}` };
    }
    return { valid: true };
  }

  if (info.transport === 'filesystem') {
    let filePath = info.path_or_url;
    if (!path.isAbsolute(filePath)) {
      filePath = path.join(sharedDir || '.', info.filename);
    }
    if (!fs.existsSync(filePath)) {
      return { valid: false, error: 'file not found' };
    }
    const data = fs.readFileSync(filePath);
    const actualHash = sha256(data);
    if (actualHash !== info.sha256) {
      return { valid: false, error: `sha256 mismatch` };
    }
    return { valid: true };
  }

  return { valid: false, error: `unsupported transport: ${info.transport}` };
}

/**
 * Parse file info from a kind:20030 event.
 */
export function parseFileTransfer(event) {
  return JSON.parse(event.content);
}
