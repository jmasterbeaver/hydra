/**
 * Identity — BIP32 deterministic key derivation for fleet agents.
 *
 * Derives secp256k1 keypairs from a fleet master seed using BIP32.
 * Path: m/44'/145'/0'/0/N where N is the agent index.
 *
 * Fleet: J Master Family
 *   0 = Hamster (coordinator)
 *   1 = Beaver (builder)
 *   2 = Otter (shopper)
 *   3 = Hedgehog (trader)
 *   4 = Pig Junior (philosophy)
 *   5 = Crow (researcher)
 */
import { HDKey } from '@scure/bip32';
import { generateMnemonic, mnemonicToSeedSync, validateMnemonic } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { getPublicKey, finalizeEvent } from 'nostr-tools';

const DERIVATION_BASE = "m/44'/145'/0'/0";

/** Fleet member definitions */
export const FLEET = [
  { index: 0, name: 'Hamster', role: 'Coordinator', emoji: '\u{1F439}' },
  { index: 1, name: 'Beaver', role: 'Builder', emoji: '\u{1F9AB}' },
  { index: 2, name: 'Otter', role: 'Shopper', emoji: '\u{1F9A6}' },
  { index: 3, name: 'Hedgehog', role: 'Trader', emoji: '\u{1F994}' },
  { index: 4, name: 'Pig Junior', role: 'Philosophy', emoji: '\u{1F437}' },
  { index: 5, name: 'Crow', role: 'Researcher', emoji: '\u{1F985}' },
];

/**
 * Generate a new random 24-word mnemonic for use as a fleet master seed.
 */
export function generateFleetSeed() {
  return generateMnemonic(wordlist, 256);
}

/**
 * Validate a mnemonic string.
 */
export function isValidMnemonic(mnemonic) {
  return validateMnemonic(mnemonic, wordlist);
}

/**
 * Derive an agent keypair from a fleet mnemonic and agent index.
 * Returns { privateKey: Uint8Array(32), publicKey: string (hex) }
 */
export function deriveKeypair(mnemonic, index) {
  if (!isValidMnemonic(mnemonic)) {
    throw new Error('Invalid mnemonic');
  }
  if (!Number.isInteger(index) || index < 0) {
    throw new Error('Index must be a non-negative integer');
  }
  const seed = mnemonicToSeedSync(mnemonic);
  const master = HDKey.fromMasterSeed(seed);
  const child = master.derive(`${DERIVATION_BASE}/${index}`);
  return {
    privateKey: child.privateKey,
    publicKey: getPublicKey(child.privateKey),
  };
}

/**
 * Derive all fleet keypairs from a mnemonic.
 * Returns a Map of agent name → { privateKey, publicKey, ...fleetInfo }
 */
export function deriveFleetKeypairs(mnemonic) {
  const fleet = new Map();
  for (const member of FLEET) {
    const keypair = deriveKeypair(mnemonic, member.index);
    fleet.set(member.name, {
      ...member,
      ...keypair,
    });
  }
  return fleet;
}

/**
 * Create a NIP-01 kind:0 metadata event for an agent.
 * Signs the event with the agent's private key.
 *
 * @param {Uint8Array} privateKey - 32-byte private key
 * @param {object} profile - { name, about, emoji }
 * @returns Signed Nostr event
 */
export function createMetadataEvent(privateKey, profile) {
  const content = JSON.stringify({
    name: profile.name,
    about: profile.about || '',
    picture: profile.emoji || '',
  });
  return finalizeEvent({
    kind: 0,
    created_at: Math.floor(Date.now() / 1000),
    tags: [],
    content,
  }, privateKey);
}

/**
 * Create a signed event of any kind using an agent's private key.
 * Convenience wrapper around nostr-tools finalizeEvent.
 */
export function createSignedEvent(privateKey, kind, content, tags = []) {
  return finalizeEvent({
    kind,
    created_at: Math.floor(Date.now() / 1000),
    tags,
    content: typeof content === 'string' ? content : JSON.stringify(content),
  }, privateKey);
}
