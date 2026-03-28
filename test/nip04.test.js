import { describe, it, expect } from 'vitest';
import { generateSecretKey, getPublicKey, verifyEvent } from 'nostr-tools';
import {
  encrypt, decrypt, createEncryptedDM, decryptDM, DM_KIND, EXT_DM_KIND,
} from '../src/nip04.js';

describe('nip04', () => {
  const sk1 = generateSecretKey();
  const pk1 = getPublicKey(sk1);
  const sk2 = generateSecretKey();
  const pk2 = getPublicKey(sk2);

  describe('encrypt / decrypt', () => {
    it('round-trips plaintext', async () => {
      const plaintext = 'hello secret agent';
      const ciphertext = await encrypt(sk1, pk2, plaintext);
      expect(ciphertext).not.toBe(plaintext);
      expect(ciphertext).toContain('?iv=');

      const decrypted = await decrypt(sk2, pk1, ciphertext);
      expect(decrypted).toBe(plaintext);
    });

    it('handles unicode content', async () => {
      const plaintext = 'J Master Family fleet reporting for duty';
      const ciphertext = await encrypt(sk1, pk2, plaintext);
      const decrypted = await decrypt(sk2, pk1, ciphertext);
      expect(decrypted).toBe(plaintext);
    });

    it('fails to decrypt with wrong key', async () => {
      const plaintext = 'secret message';
      const ciphertext = await encrypt(sk1, pk2, plaintext);
      const wrongSk = generateSecretKey();
      await expect(decrypt(wrongSk, pk1, ciphertext)).rejects.toThrow();
    });
  });

  describe('createEncryptedDM', () => {
    it('creates a valid signed DM event (kind 4)', async () => {
      const event = await createEncryptedDM(sk1, pk2, 'hello beaver');
      expect(event.kind).toBe(DM_KIND);
      expect(event.pubkey).toBe(pk1);
      expect(verifyEvent(event)).toBe(true);
      expect(event.tags).toContainEqual(['p', pk2]);
      expect(event.content).toContain('?iv=');
      expect(event.content).not.toContain('hello beaver');
    });

    it('creates external DM with kind 30011', async () => {
      const event = await createEncryptedDM(sk1, pk2, 'cross-fleet message', EXT_DM_KIND);
      expect(event.kind).toBe(EXT_DM_KIND);
      expect(verifyEvent(event)).toBe(true);
    });
  });

  describe('decryptDM', () => {
    it('decrypts a DM event', async () => {
      const event = await createEncryptedDM(sk1, pk2, 'task completed');
      const plaintext = await decryptDM(sk2, event);
      expect(plaintext).toBe('task completed');
    });
  });
});
