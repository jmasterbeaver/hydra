/**
 * Hydra Protocol Spec — FILE Tests
 *
 * FILE-01: File written + kind:20030 event created
 * FILE-02: SHA256 verification passes for valid file
 * FILE-03: SHA256 verification fails for tampered file
 * FILE-04: File metadata (name, size) matches event tags
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { verifyEvent } from 'nostr-tools';
import { deriveKeypair } from '../../src/identity.js';
import {
  writeAndCreateEvent,
  verifyFileTransfer,
  sha256,
  FILE_TRANSFER_KIND,
} from '../../src/file-transfer.js';

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('FILE — File Transfer', () => {
  let tmpDir, sharedDir;
  let beaver;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-spec-file-'));
    sharedDir = path.join(tmpDir, 'shared');
    beaver = deriveKeypair(TEST_MNEMONIC, 1);
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('FILE-01: File written + kind:20030 event created', () => {
    const data = 'fleet configuration data v1.0';
    const { event, filePath } = writeAndCreateEvent(
      beaver.privateKey, sharedDir, 'config.yaml', data
    );

    // File exists on disk
    expect(fs.existsSync(filePath)).toBe(true);
    expect(fs.readFileSync(filePath, 'utf8')).toBe(data);

    // Event is valid kind:20030
    expect(event.kind).toBe(FILE_TRANSFER_KIND);
    expect(event.pubkey).toBe(beaver.publicKey);
    expect(verifyEvent(event)).toBe(true);

    // Content has correct metadata
    const info = JSON.parse(event.content);
    expect(info.filename).toBe('config.yaml');
    expect(info.size).toBe(Buffer.byteLength(data));
    expect(info.sha256).toBe(sha256(data));
    expect(info.transport).toBe('filesystem');
    expect(info.path_or_url).toBe(filePath);
  });

  it('FILE-02: SHA256 verification passes for valid file', () => {
    const data = 'this file has not been tampered with';
    const { event } = writeAndCreateEvent(beaver.privateKey, sharedDir, 'clean.txt', data);

    const result = verifyFileTransfer(event, sharedDir);
    expect(result.valid).toBe(true);
    expect(result.error).toBeUndefined();
  });

  it('FILE-03: SHA256 verification fails for tampered file', () => {
    const data = 'original content that should not change';
    const { event, filePath } = writeAndCreateEvent(
      beaver.privateKey, sharedDir, 'tampered.txt', data
    );

    // Tamper with the file on disk
    fs.writeFileSync(filePath, 'TAMPERED CONTENT');

    const result = verifyFileTransfer(event, sharedDir);
    expect(result.valid).toBe(false);
    expect(result.error).toContain('sha256 mismatch');
  });

  it('FILE-04: File metadata (name, size) matches event tags', () => {
    const data = 'a]b'.repeat(100); // 300 bytes
    const { event } = writeAndCreateEvent(beaver.privateKey, sharedDir, 'report.json', data);

    // Check tags contain correct metadata
    const filenameTag = event.tags.find(t => t[0] === 'filename');
    expect(filenameTag).toBeTruthy();
    expect(filenameTag[1]).toBe('report.json');

    const sizeTag = event.tags.find(t => t[0] === 'size');
    expect(sizeTag).toBeTruthy();
    expect(sizeTag[1]).toBe(String(Buffer.byteLength(data)));

    const hashTag = event.tags.find(t => t[0] === 't');
    expect(hashTag).toBeTruthy();
    expect(hashTag[1]).toBe(sha256(data));

    // Cross-check with event content
    const info = JSON.parse(event.content);
    expect(info.filename).toBe(filenameTag[1]);
    expect(String(info.size)).toBe(sizeTag[1]);
    expect(info.sha256).toBe(hashTag[1]);
  });
});
