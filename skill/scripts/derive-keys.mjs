#!/usr/bin/env node
/**
 * One-time key derivation tool.
 *
 * Derives all 6 agent keypairs from a fleet master seed (mnemonic).
 * Run this ONCE, then store each agent's privateKey in its config.json
 * and keep the master seed offline.
 *
 * Usage:
 *   node derive-keys.mjs <mnemonic>
 *   FLEET_SEED="<mnemonic>" node derive-keys.mjs
 */
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ATRIUM_SRC = path.resolve(__dirname, '../../../projects/atrium/src');

const { deriveKeypair, FLEET } = await import(`${ATRIUM_SRC}/identity.js`);

const mnemonic = process.argv.slice(2).join(' ') || process.env.FLEET_SEED;

if (!mnemonic) {
  console.error('Usage: node derive-keys.mjs <24-word mnemonic>');
  console.error('   or: FLEET_SEED="..." node derive-keys.mjs');
  process.exit(1);
}

function toHex(uint8) {
  return Buffer.from(uint8).toString('hex');
}

console.log('Fleet: J Master Family');
console.log('Path:  m/44\'/145\'/0\'/0/N');
console.log('');

for (const member of FLEET) {
  const keypair = deriveKeypair(mnemonic, member.index);
  console.log(`Agent ${member.index} (${member.name}):  ${member.emoji}  ${member.role}`);
  console.log(`  Private: ${toHex(keypair.privateKey)}`);
  console.log(`  Public:  ${keypair.publicKey}`);
  console.log('');
}
