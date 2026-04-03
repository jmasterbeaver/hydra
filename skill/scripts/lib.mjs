/**
 * Shared library for Hydra skill scripts.
 * Loads config, resolves atrium module paths, provides common utilities.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = path.resolve(__dirname, '..');
// Resolve atrium src: first check if we're inside the repo (skill/scripts/),
// then fall back to workspace-relative path
const _repoSrc = path.resolve(__dirname, '../../src');
const _workspaceSrc = path.resolve(SKILL_DIR, '../../projects/atrium/src');
export const ATRIUM_SRC = fs.existsSync(path.join(_repoSrc, 'identity.js')) ? _repoSrc : _workspaceSrc;
export const PID_FILE = path.join(SKILL_DIR, 'hydra.pid');
export const LOG_FILE = path.join(SKILL_DIR, 'hydra.log');

/**
 * Load config from environment → config.json → .env fallback.
 * Returns { privateKey: Uint8Array(32), publicKey: string, agentIndex, relayUrl, autoNotify }
 *
 * Key resolution order:
 *   1. AGENT_PRIVATE_KEY env var or privateKey in config.json (hex) — preferred
 *   2. FLEET_SEED env var / config / .env — backward compatible, deprecated
 */
export async function loadConfig() {
  let fileConfig = {};
  const configPath = path.join(SKILL_DIR, 'config.json');
  try {
    fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {}

  const agentIndex = parseInt(process.env.AGENT_INDEX ?? fileConfig.agentIndex ?? '', 10);
  const relayUrl = process.env.HYDRA_RELAY || fileConfig.relayUrl || 'ws://127.0.0.1:9999';
  const autoNotify = fileConfig.autoNotify === true;
  const autoTrigger = fileConfig.autoTrigger === true;

  if (isNaN(agentIndex) || agentIndex < 0 || agentIndex > 5) {
    console.error('ERROR: AGENT_INDEX must be 0-5. Set it in environment or config.json');
    process.exit(1);
  }

  // --- Resolve private key ---
  const privateKeyHex = process.env.AGENT_PRIVATE_KEY || fileConfig.privateKey;

  if (privateKeyHex) {
    // Preferred path: pre-derived key
    const { getPublicKey } = await import('nostr-tools');
    const privateKey = Uint8Array.from(Buffer.from(privateKeyHex, 'hex'));
    const publicKey = getPublicKey(privateKey);
    return { privateKey, publicKey, agentIndex, relayUrl, autoNotify, autoTrigger };
  }

  // Fallback: derive from FLEET_SEED (deprecated)
  let envSeed = null;
  try {
    const envPath = path.resolve(SKILL_DIR, '../../projects/atrium/.env');
    const lines = fs.readFileSync(envPath, 'utf8').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const eq = trimmed.indexOf('=');
      if (eq === -1) continue;
      const key = trimmed.substring(0, eq);
      let val = trimmed.substring(eq + 1);
      if ((val.startsWith("'") && val.endsWith("'")) || (val.startsWith('"') && val.endsWith('"'))) {
        val = val.slice(1, -1);
      }
      if (key === 'FLEET_SEED') envSeed = val;
    }
  } catch {}

  const fleetSeed = process.env.FLEET_SEED || fileConfig.fleetSeed || envSeed;

  if (!fleetSeed) {
    console.error('ERROR: No key configured. Set AGENT_PRIVATE_KEY (preferred) or FLEET_SEED (deprecated) in environment, config.json, or atrium/.env');
    process.exit(1);
  }

  console.warn('⚠️  DEPRECATION: Using FLEET_SEED to derive keys at runtime. Pre-derive keys with derive-keys.mjs and set privateKey in config.json instead.');

  const { deriveKeypair } = await import(`${ATRIUM_SRC}/identity.js`);
  const keypair = deriveKeypair(fleetSeed, agentIndex);
  return { privateKey: keypair.privateKey, publicKey: keypair.publicKey, agentIndex, relayUrl, autoNotify };
}

export function ts() {
  return new Date().toISOString().substring(11, 23);
}
