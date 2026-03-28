import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import {
  createFileTransferEvent,
  writeAndCreateEvent,
  verifyFileTransfer,
  parseFileTransfer,
  sha256,
  FILE_TRANSFER_KIND,
} from '../src/file-transfer.js';

describe('file-transfer', () => {
  let tmpDir;
  const sk = generateSecretKey();
  const pk = getPublicKey(sk);

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hydra-ft-'));
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  describe('sha256', () => {
    it('hashes buffer correctly', () => {
      const hash = sha256(Buffer.from('hello'));
      expect(hash).toBe('2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824');
    });

    it('hashes string correctly', () => {
      expect(sha256('hello')).toBe(sha256(Buffer.from('hello')));
    });
  });

  describe('createFileTransferEvent', () => {
    it('creates a valid signed kind:20030 event', () => {
      const event = createFileTransferEvent(sk, {
        filename: 'report.txt',
        size: 1024,
        sha256: 'abc123',
        transport: 'filesystem',
        path_or_url: '/shared/report.txt',
      });

      expect(event.kind).toBe(FILE_TRANSFER_KIND);
      expect(event.pubkey).toBe(pk);
      expect(verifyEvent(event)).toBe(true);

      const content = JSON.parse(event.content);
      expect(content.filename).toBe('report.txt');
      expect(content.size).toBe(1024);
      expect(content.sha256).toBe('abc123');
      expect(content.transport).toBe('filesystem');

      // Check tags
      expect(event.tags).toContainEqual(['t', 'abc123']);
      expect(event.tags).toContainEqual(['filename', 'report.txt']);
      expect(event.tags).toContainEqual(['size', '1024']);
    });

    it('defaults transport to filesystem', () => {
      const event = createFileTransferEvent(sk, {
        filename: 'f.txt',
        size: 10,
        sha256: 'aaa',
        path_or_url: '/tmp/f.txt',
      });
      const content = JSON.parse(event.content);
      expect(content.transport).toBe('filesystem');
    });
  });

  describe('writeAndCreateEvent', () => {
    it('writes file and creates event with correct hash', () => {
      const data = 'hello hydra file transfer';
      const { event, filePath } = writeAndCreateEvent(sk, tmpDir, 'test.txt', data);

      expect(fs.existsSync(filePath)).toBe(true);
      expect(fs.readFileSync(filePath, 'utf8')).toBe(data);

      const content = JSON.parse(event.content);
      expect(content.filename).toBe('test.txt');
      expect(content.size).toBe(Buffer.byteLength(data));
      expect(content.sha256).toBe(sha256(data));
      expect(content.transport).toBe('filesystem');
      expect(verifyEvent(event)).toBe(true);
    });

    it('works with Buffer data', () => {
      const buf = Buffer.from([0x00, 0x01, 0x02, 0xff]);
      const { event, filePath } = writeAndCreateEvent(sk, tmpDir, 'binary.bin', buf);

      expect(fs.readFileSync(filePath)).toEqual(buf);
      const content = JSON.parse(event.content);
      expect(content.size).toBe(4);
    });
  });

  describe('verifyFileTransfer', () => {
    it('returns valid for matching file', () => {
      const { event } = writeAndCreateEvent(sk, tmpDir, 'verify.txt', 'verify me');
      const result = verifyFileTransfer(event, tmpDir);
      expect(result.valid).toBe(true);
    });

    it('returns invalid for missing file', () => {
      const event = createFileTransferEvent(sk, {
        filename: 'missing.txt',
        size: 10,
        sha256: 'abc',
        transport: 'filesystem',
        path_or_url: path.join(tmpDir, 'missing.txt'),
      });
      const result = verifyFileTransfer(event, tmpDir);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('not found');
    });

    it('returns invalid for sha256 mismatch', () => {
      fs.writeFileSync(path.join(tmpDir, 'tampered.txt'), 'original content');
      const event = createFileTransferEvent(sk, {
        filename: 'tampered.txt',
        size: 16,
        sha256: 'wronghash',
        transport: 'filesystem',
        path_or_url: path.join(tmpDir, 'tampered.txt'),
      });
      const result = verifyFileTransfer(event, tmpDir);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('sha256 mismatch');
    });

    it('returns invalid for unsupported transport', () => {
      const event = createFileTransferEvent(sk, {
        filename: 'f.txt',
        size: 10,
        sha256: 'abc',
        transport: 'blossom',
        path_or_url: 'https://example.com/f.txt',
      });
      const result = verifyFileTransfer(event, tmpDir);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('unsupported transport');
    });

    it('returns invalid for bad event content', () => {
      const event = { content: 'not json', tags: [] };
      const result = verifyFileTransfer(event, tmpDir);
      expect(result.valid).toBe(false);
      expect(result.error).toContain('invalid');
    });
  });

  describe('parseFileTransfer', () => {
    it('parses file info from event content', () => {
      const { event } = writeAndCreateEvent(sk, tmpDir, 'parse.txt', 'data');
      const info = parseFileTransfer(event);
      expect(info.filename).toBe('parse.txt');
      expect(info.transport).toBe('filesystem');
    });
  });
});
