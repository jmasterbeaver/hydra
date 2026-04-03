#!/usr/bin/env node
/**
 * Hydra Mesh — Daemon manager.
 *
 * Starts connect.mjs as a detached background process with auto-restart.
 *
 * Commands:
 *   node daemon.mjs start    — start daemon
 *   node daemon.mjs stop     — stop daemon
 *   node daemon.mjs status   — check if running
 *   node daemon.mjs logs     — tail log file
 *   node daemon.mjs restart  — stop + start
 */
import { spawn, execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { PID_FILE, LOG_FILE, SKILL_DIR } from './lib.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CONNECT_SCRIPT = path.join(__dirname, 'connect.mjs');

const command = process.argv[2] || 'status';

function readPid() {
  try {
    return parseInt(fs.readFileSync(PID_FILE, 'utf8').trim());
  } catch {
    return null;
  }
}

function isRunning(pid) {
  if (!pid) return false;
  try { process.kill(pid, 0); return true; } catch { return false; }
}

function start() {
  const existingPid = readPid();
  if (isRunning(existingPid)) {
    console.log(`Hydra daemon already running (PID ${existingPid})`);
    return;
  }

  // Clean stale PID file
  try { fs.unlinkSync(PID_FILE); } catch {}

  // Start connect.mjs as detached process
  const logStream = fs.openSync(LOG_FILE, 'a');
  const child = spawn('node', [CONNECT_SCRIPT], {
    cwd: SKILL_DIR,
    detached: true,
    stdio: ['ignore', logStream, logStream],
    env: { ...process.env },
  });

  child.unref();
  fs.writeFileSync(PID_FILE, String(child.pid));
  fs.closeSync(logStream);

  console.log(`Hydra daemon started (PID ${child.pid})`);
  console.log(`Log: ${LOG_FILE}`);
}

function stop() {
  const pid = readPid();
  if (!isRunning(pid)) {
    console.log('Hydra daemon is not running');
    try { fs.unlinkSync(PID_FILE); } catch {}
    return;
  }

  // Send SIGTERM, then SIGKILL after 3s
  process.kill(pid, 'SIGTERM');
  let attempts = 0;
  const check = setInterval(() => {
    attempts++;
    if (!isRunning(pid)) {
      clearInterval(check);
      try { fs.unlinkSync(PID_FILE); } catch {}
      console.log(`Hydra daemon stopped (was PID ${pid})`);
    } else if (attempts > 6) {
      clearInterval(check);
      try { process.kill(pid, 'SIGKILL'); } catch {}
      try { fs.unlinkSync(PID_FILE); } catch {}
      console.log(`Hydra daemon killed (PID ${pid})`);
    }
  }, 500);
}

function status() {
  const pid = readPid();
  if (isRunning(pid)) {
    // Get uptime from log
    let startTime = null;
    try {
      const stat = fs.statSync(PID_FILE);
      startTime = stat.mtime;
    } catch {}
    const uptime = startTime ? Math.floor((Date.now() - startTime.getTime()) / 1000) : '?';
    console.log(`Hydra daemon running (PID ${pid}, uptime ${uptime}s)`);
    console.log(`Log: ${LOG_FILE}`);
  } else {
    console.log('Hydra daemon is not running');
    if (pid) {
      try { fs.unlinkSync(PID_FILE); } catch {}
    }
  }
}

function logs() {
  if (!fs.existsSync(LOG_FILE)) {
    console.log('No log file yet');
    return;
  }
  const lines = process.argv.includes('--tail')
    ? parseInt(process.argv[process.argv.indexOf('--tail') + 1]) || 20
    : 30;
  const content = fs.readFileSync(LOG_FILE, 'utf8');
  const allLines = content.trim().split('\n');
  const tail = allLines.slice(-lines);
  console.log(tail.join('\n'));
}

switch (command) {
  case 'start': start(); break;
  case 'stop': stop(); break;
  case 'status': status(); break;
  case 'logs': logs(); break;
  case 'restart':
    stop();
    // Wait for stop then start
    setTimeout(() => start(), 2000);
    break;
  default:
    console.error(`Unknown command: ${command}`);
    console.error('Usage: daemon.mjs [start|stop|status|logs|restart]');
    process.exit(1);
}
