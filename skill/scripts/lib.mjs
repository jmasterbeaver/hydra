/**
 * Shared library for Hydra skill scripts.
 * Loads config, resolves atrium module paths, provides common utilities.
 */
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const SKILL_DIR = path.resolve(__dirname, '..');
export const ATRIUM_SRC = path.resolve(SKILL_DIR, '../../projects/atrium/src');
export const PID_FILE = path.join(SKILL_DIR, 'hydra.pid');
export const LOG_FILE = path.join(SKILL_DIR, 'hydra.log');

/**
 * Load config from environment → config.json → .env fallback.
 * Returns { fleetSeed, agentIndex, relayUrl }
 */
export function loadConfig() {
  let fileConfig = {};
  const configPath = path.join(SKILL_DIR, 'config.json');
  try {
    fileConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  } catch {}

  // Also try loading atrium .env for fleet seed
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
  const agentIndex = parseInt(process.env.AGENT_INDEX ?? fileConfig.agentIndex ?? '', 10);
  const relayUrl = process.env.HYDRA_RELAY || fileConfig.relayUrl || 'ws://127.0.0.1:9999';

  if (!fleetSeed) {
    console.error('ERROR: FLEET_SEED not configured. Set it in environment, config.json, or atrium/.env');
    process.exit(1);
  }
  if (isNaN(agentIndex) || agentIndex < 0 || agentIndex > 5) {
    console.error('ERROR: AGENT_INDEX must be 0-5. Set it in environment or config.json');
    process.exit(1);
  }

  return { fleetSeed, agentIndex, relayUrl };
}

export function ts() {
  return new Date().toISOString().substring(11, 23);
}
