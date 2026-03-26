/**
 * Hydra Protocol Spec — ID Tests
 *
 * ID-01: Each agent derives a unique keypair from the fleet seed at correct BIP32 path
 * ID-02: All 6 fleet members have distinct pubkeys from the same seed
 * ID-03: Kind:0 metadata event is valid and verifiable
 * ID-04: Keypair derivation is deterministic (same seed+index = same keys)
 */
import { describe, it, expect } from 'vitest';
import { verifyEvent } from 'nostr-tools';
import {
  deriveKeypair,
  deriveFleetKeypairs,
  createMetadataEvent,
  FLEET,
} from '../../src/identity.js';

const TEST_MNEMONIC = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

describe('ID — Identity', () => {
  it('ID-01: Each agent derives a unique keypair at m/44\'/145\'/0\'/0/N', () => {
    for (const member of FLEET) {
      const kp = deriveKeypair(TEST_MNEMONIC, member.index);
      expect(kp.privateKey).toBeInstanceOf(Uint8Array);
      expect(kp.privateKey.length).toBe(32);
      expect(kp.publicKey).toMatch(/^[0-9a-f]{64}$/);
    }
  });

  it('ID-02: All 6 fleet members have distinct pubkeys from the same seed', () => {
    const fleet = deriveFleetKeypairs(TEST_MNEMONIC);
    expect(fleet.size).toBe(6);

    const pubkeys = new Set();
    for (const [name, member] of fleet) {
      pubkeys.add(member.publicKey);
    }
    expect(pubkeys.size).toBe(6);

    // Verify names match expected fleet
    const names = Array.from(fleet.keys());
    expect(names).toEqual(['Hamster', 'Beaver', 'Otter', 'Hedgehog', 'Pig Junior', 'Crow']);
  });

  it('ID-03: Kind:0 metadata event is valid and verifiable', () => {
    const kp = deriveKeypair(TEST_MNEMONIC, 0);
    const event = createMetadataEvent(kp.privateKey, {
      name: 'Hamster',
      about: 'Coordinator of J Master Family fleet',
      emoji: FLEET[0].emoji,
    });

    // Structure checks
    expect(event.kind).toBe(0);
    expect(event.pubkey).toBe(kp.publicKey);
    expect(event.id).toMatch(/^[0-9a-f]{64}$/);
    expect(event.sig).toMatch(/^[0-9a-f]{128}$/);
    expect(event.tags).toEqual([]);
    expect(typeof event.created_at).toBe('number');

    // Signature verification
    expect(verifyEvent(event)).toBe(true);

    // Content is valid JSON with expected fields
    const content = JSON.parse(event.content);
    expect(content.name).toBe('Hamster');
    expect(content.about).toBe('Coordinator of J Master Family fleet');
  });

  it('ID-04: Keypair derivation is deterministic (same seed+index = same keys)', () => {
    const kp1 = deriveKeypair(TEST_MNEMONIC, 0);
    const kp2 = deriveKeypair(TEST_MNEMONIC, 0);
    expect(kp1.publicKey).toBe(kp2.publicKey);

    const kp3 = deriveKeypair(TEST_MNEMONIC, 1);
    const kp4 = deriveKeypair(TEST_MNEMONIC, 1);
    expect(kp3.publicKey).toBe(kp4.publicKey);

    // Different indices produce different keys
    expect(kp1.publicKey).not.toBe(kp3.publicKey);
  });
});
