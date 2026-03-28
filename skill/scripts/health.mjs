#!/usr/bin/env node
/**
 * Hydra Health Check — Exit codes for monitoring.
 *
 * Exit 0 = healthy (local relay reachable, daemon running)
 * Exit 1 = degraded (relay up but daemon not running)
 * Exit 2 = critical (local relay down)
 *
 * Usage: node health.mjs [--json]
 */
import fs from 'fs';
import { PID_FILE, SKILL_DIR } from './lib.mjs';

const jsonMode = process.argv.includes('--json');
const relayUrl = process.env.HYDRA_RELAY || 'ws://127.0.0.1:9999';
const httpUrl = relayUrl.replace('ws://', 'http://').replace('wss://', 'https://');

// Check relay
let relayOk = false;
let relayStats = null;
try {
  const res = await fetch(`${httpUrl}/status`);
  relayStats = await res.json();
  relayOk = true;
} catch {}

// Check daemon PID
let daemonOk = false;
let daemonPid = null;
try {
  daemonPid = parseInt(fs.readFileSync(PID_FILE, 'utf8').trim());
  process.kill(daemonPid, 0); // test if alive
  daemonOk = true;
} catch {}

const status = !relayOk ? 'critical' : !daemonOk ? 'degraded' : 'healthy';
const exitCode = status === 'critical' ? 2 : status === 'degraded' ? 1 : 0;

if (jsonMode) {
  console.log(JSON.stringify({ status, relay: relayOk, daemon: daemonOk, daemonPid, relayStats }));
} else {
  const icon = status === 'healthy' ? '\x1b[32m OK\x1b[0m' : status === 'degraded' ? '\x1b[33m WARN\x1b[0m' : '\x1b[31m CRIT\x1b[0m';
  console.log(`${icon}  Hydra: ${status}`);
  console.log(`  Relay:  ${relayOk ? 'up' : 'DOWN'} (${httpUrl})`);
  console.log(`  Daemon: ${daemonOk ? `running (PID ${daemonPid})` : 'not running'}`);
  if (relayStats) {
    console.log(`  Events: ${relayStats.events}, Connections: ${relayStats.connections}`);
  }
}

process.exit(exitCode);
