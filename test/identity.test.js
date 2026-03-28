import { describe, it, expect } from 'vitest';
import { verifyEvent } from 'nostr-tools';
import {
  generateFleetSeed,
  isValidMnemonic,
  deriveKeypair,
  deriveFleetKeypairs,
  createMetadataEvent,
  createSignedEvent,
  FLEET,
} from '../src/identity.js';

// Fixed test mnemonic (BIP39 "abandon" x11 + "about")
const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('identity', () => {
  describe('generateFleetSeed', () => {
    it('generates a valid 24-word mnemonic', () => {
      const mnemonic = generateFleetSeed();
      const words = mnemonic.split(' ');
      expect(words.length).toBe(24);
      expect(isValidMnemonic(mnemonic)).toBe(true);
    });

    it('generates unique mnemonics each time', () => {
      const m1 = generateFleetSeed();
      const m2 = generateFleetSeed();
      expect(m1).not.toBe(m2);
    });
  });

  describe('isValidMnemonic', () => {
    it('accepts valid mnemonics', () => {
      expect(isValidMnemonic(TEST_MNEMONIC)).toBe(true);
    });

    it('rejects invalid mnemonics', () => {
      expect(isValidMnemonic('not a valid mnemonic')).toBe(false);
      expect(isValidMnemonic('')).toBe(false);
      expect(isValidMnemonic('abandon abandon abandon')).toBe(false);
    });
  });

  describe('deriveKeypair', () => {
    it('derives a keypair with 32-byte private key and 64-char hex pubkey', () => {
      const kp = deriveKeypair(TEST_MNEMONIC, 0);
      expect(kp.privateKey).toBeInstanceOf(Uint8Array);
      expect(kp.privateKey.length).toBe(32);
      expect(typeof kp.publicKey).toBe('string');
      expect(kp.publicKey.length).toBe(64);
      expect(/^[0-9a-f]{64}$/.test(kp.publicKey)).toBe(true);
    });

    it('produces deterministic keys from same seed + index', () => {
      const kp1 = deriveKeypair(TEST_MNEMONIC, 0);
      const kp2 = deriveKeypair(TEST_MNEMONIC, 0);
      expect(kp1.publicKey).toBe(kp2.publicKey);
    });

    it('produces different keys for different indices', () => {
      const kp0 = deriveKeypair(TEST_MNEMONIC, 0);
      const kp1 = deriveKeypair(TEST_MNEMONIC, 1);
      expect(kp0.publicKey).not.toBe(kp1.publicKey);
    });

    it('produces different keys for different seeds', () => {
      const otherMnemonic = generateFleetSeed();
      const kp1 = deriveKeypair(TEST_MNEMONIC, 0);
      const kp2 = deriveKeypair(otherMnemonic, 0);
      expect(kp1.publicKey).not.toBe(kp2.publicKey);
    });

    it('throws on invalid mnemonic', () => {
      expect(() => deriveKeypair('bad mnemonic', 0)).toThrow('Invalid mnemonic');
    });

    it('throws on negative index', () => {
      expect(() => deriveKeypair(TEST_MNEMONIC, -1)).toThrow('non-negative');
    });

    it('throws on non-integer index', () => {
      expect(() => deriveKeypair(TEST_MNEMONIC, 1.5)).toThrow('non-negative');
    });
  });

  describe('deriveFleetKeypairs', () => {
    it('derives keypairs for all 6 fleet members', () => {
      const fleet = deriveFleetKeypairs(TEST_MNEMONIC);
      expect(fleet.size).toBe(6);
      expect(fleet.has('Hamster')).toBe(true);
      expect(fleet.has('Beaver')).toBe(true);
      expect(fleet.has('Otter')).toBe(true);
      expect(fleet.has('Hedgehog')).toBe(true);
      expect(fleet.has('Pig Junior')).toBe(true);
      expect(fleet.has('Crow')).toBe(true);
    });

    it('each member has correct metadata and unique keys', () => {
      const fleet = deriveFleetKeypairs(TEST_MNEMONIC);
      const pubkeys = new Set();
      for (const [name, member] of fleet) {
        expect(member.privateKey).toBeInstanceOf(Uint8Array);
        expect(member.publicKey.length).toBe(64);
        expect(typeof member.role).toBe('string');
        expect(typeof member.emoji).toBe('string');
        expect(typeof member.index).toBe('number');
        pubkeys.add(member.publicKey);
      }
      // All pubkeys must be unique
      expect(pubkeys.size).toBe(6);
    });

    it('Hamster is index 0, Beaver is index 1', () => {
      const fleet = deriveFleetKeypairs(TEST_MNEMONIC);
      expect(fleet.get('Hamster').index).toBe(0);
      expect(fleet.get('Beaver').index).toBe(1);

      // Verify they match direct derivation
      const kp0 = deriveKeypair(TEST_MNEMONIC, 0);
      const kp1 = deriveKeypair(TEST_MNEMONIC, 1);
      expect(fleet.get('Hamster').publicKey).toBe(kp0.publicKey);
      expect(fleet.get('Beaver').publicKey).toBe(kp1.publicKey);
    });
  });

  describe('FLEET constant', () => {
    it('has 6 members with sequential indices', () => {
      expect(FLEET.length).toBe(6);
      for (let i = 0; i < FLEET.length; i++) {
        expect(FLEET[i].index).toBe(i);
        expect(typeof FLEET[i].name).toBe('string');
        expect(typeof FLEET[i].role).toBe('string');
        expect(typeof FLEET[i].emoji).toBe('string');
      }
    });
  });

  describe('createMetadataEvent', () => {
    it('creates a valid signed kind:0 event', () => {
      const kp = deriveKeypair(TEST_MNEMONIC, 0);
      const event = createMetadataEvent(kp.privateKey, {
        name: 'Hamster',
        about: 'Coordinator of J Master Family fleet',
        emoji: '\u{1F439}',
      });

      expect(event.kind).toBe(0);
      expect(event.pubkey).toBe(kp.publicKey);
      expect(typeof event.id).toBe('string');
      expect(event.id.length).toBe(64);
      expect(typeof event.sig).toBe('string');
      expect(event.sig.length).toBe(128);
      expect(event.tags).toEqual([]);
      expect(verifyEvent(event)).toBe(true);

      const content = JSON.parse(event.content);
      expect(content.name).toBe('Hamster');
      expect(content.about).toBe('Coordinator of J Master Family fleet');
    });

    it('handles minimal profile', () => {
      const kp = deriveKeypair(TEST_MNEMONIC, 1);
      const event = createMetadataEvent(kp.privateKey, { name: 'Beaver' });

      expect(verifyEvent(event)).toBe(true);
      const content = JSON.parse(event.content);
      expect(content.name).toBe('Beaver');
      expect(content.about).toBe('');
    });
  });

  describe('createSignedEvent', () => {
    it('creates a valid signed event of any kind', () => {
      const kp = deriveKeypair(TEST_MNEMONIC, 0);
      const event = createSignedEvent(kp.privateKey, 1, 'hello hydra');

      expect(event.kind).toBe(1);
      expect(event.content).toBe('hello hydra');
      expect(event.pubkey).toBe(kp.publicKey);
      expect(verifyEvent(event)).toBe(true);
    });

    it('supports tags', () => {
      const kp = deriveKeypair(TEST_MNEMONIC, 0);
      const event = createSignedEvent(kp.privateKey, 20001, '', [['t', 'presence']]);

      expect(event.tags).toEqual([['t', 'presence']]);
      expect(verifyEvent(event)).toBe(true);
    });

    it('stringifies object content', () => {
      const kp = deriveKeypair(TEST_MNEMONIC, 0);
      const event = createSignedEvent(kp.privateKey, 1, { task: 'build' });

      expect(event.content).toBe('{"task":"build"}');
      expect(verifyEvent(event)).toBe(true);
    });
  });
});
