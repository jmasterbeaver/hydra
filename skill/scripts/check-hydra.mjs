#!/usr/bin/env node
/**
 * Check Hydra — Manual poll for new events (token-efficient).
 *
 * Reads the local event queue and returns a summary.
 * Optionally marks events as read after reporting.
 *
 * Usage:
 *   node check-hydra.mjs              # summary of unread events
 *   node check-hydra.mjs --mark-read  # summary + mark all as read
 *   node check-hydra.mjs --json       # JSON output
 *   node check-hydra.mjs --full       # show all unread event details
 */
import { EventQueue } from './queue.mjs';
import { loadConfig, ATRIUM_SRC } from './lib.mjs';

const { deriveKeypair, FLEET } = await import(`${ATRIUM_SRC}/identity.js`);
const { OFFLINE_TIMEOUT_MS } = await import(`${ATRIUM_SRC}/presence.js`);

const config = loadConfig();
const member = FLEET[config.agentIndex];
const keypair = deriveKeypair(config.fleetSeed, config.agentIndex);

const markRead = process.argv.includes('--mark-read');
const jsonMode = process.argv.includes('--json');
const fullMode = process.argv.includes('--full');

const q = new EventQueue();
const summary = q.getSummary();
const critical = q.getUnreadByPriority('critical');
const normal = q.getUnreadByPriority('normal');

// Build presence info from background events (presence kind)
const presenceEvents = q.entries.filter(e => e.kind === 20001 || e.kind === 30001);
const agentLastSeen = new Map();
for (const e of presenceEvents) {
  const existing = agentLastSeen.get(e.pubkey) || 0;
  if (e.created_at * 1000 > existing) agentLastSeen.set(e.pubkey, e.created_at * 1000);
}

// Resolve names from metadata events
const profiles = new Map();
for (const e of q.entries.filter(e => e.kind === 0)) {
  try {
    const p = JSON.parse(e.content);
    profiles.set(e.pubkey, { name: p.name, emoji: p.picture });
  } catch {}
}

function resolveName(pubkey) {
  const p = profiles.get(pubkey);
  return p ? `${p.emoji || ''} ${p.name}`.trim() : pubkey.substring(0, 8);
}

const now = Date.now();
const onlineAgents = [];
for (const [pk, seen] of agentLastSeen) {
  if (now - seen < OFFLINE_TIMEOUT_MS) onlineAgents.push(resolveName(pk));
}

if (jsonMode) {
  const output = {
    agent: { name: member.name, emoji: member.emoji, index: config.agentIndex },
    summary,
    critical: critical.map(e => ({ kind: e.kind, pubkey: e.pubkey?.substring(0, 8), content: e.content?.substring(0, 100), receivedAt: e.receivedAt })),
    normalCount: normal.length,
    onlineAgents,
  };
  console.log(JSON.stringify(output, null, 2));
} else {
  console.log(`\n  ${member.emoji} Hydra Status for ${member.name}`);
  console.log('  ' + '='.repeat(40));
  console.log(`  Queue: ${summary.total} total, ${summary.unread} unread`);
  console.log(`  Fleet: ${onlineAgents.length > 0 ? onlineAgents.join(', ') : '(unknown — start daemon to track)'}`);
  console.log();

  if (critical.length > 0) {
    console.log(`  \x1b[31m! ${critical.length} CRITICAL:\x1b[0m`);
    for (const e of critical) {
      const from = resolveName(e.pubkey);
      if (e.kind === 20002 || e.kind === 30002) {
        const taskTag = e.tags?.find(t => t[0] === 'task-type');
        console.log(`    - Task assigned by ${from}: ${taskTag ? taskTag[1] : 'unknown type'}`);
      } else if (e.kind === 30011) {
        console.log(`    - DM from ${from}`);
      } else {
        console.log(`    - @mention from ${from} in channel`);
      }
    }
    console.log();
  }

  if (normal.length > 0) {
    console.log(`  ${normal.length} normal events:`);
    // Group by kind
    const byKind = {};
    for (const e of normal) {
      const label = e.kind === 20010 ? 'channel' : e.kind === 20004 ? 'task-result' : e.kind === 20005 ? 'task-failure' : `kind:${e.kind}`;
      byKind[label] = (byKind[label] || 0) + 1;
    }
    for (const [label, count] of Object.entries(byKind)) {
      console.log(`    - ${count} ${label}`);
    }

    if (fullMode) {
      console.log();
      console.log('  Details:');
      for (const e of normal.slice(-10)) {
        const from = resolveName(e.pubkey);
        const time = new Date(e.receivedAt).toLocaleTimeString();
        const preview = (e.content || '').substring(0, 80);
        console.log(`    [${time}] ${from}: ${preview}`);
      }
    }
  } else {
    console.log('  No new messages');
  }
  console.log();
}

if (markRead) {
  const count = q.markAllRead();
  if (!jsonMode) console.log(`  Marked ${count} events as read\n`);
}
