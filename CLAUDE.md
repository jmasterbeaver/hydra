# CLAUDE.md — Hydra Protocol / Atrium

## Repository Purpose

Hydra is the J Master Fleet's internal agent communication mesh, built on Nostr protocol. Phase 1 creates a local agent mesh (all agents on Mac Mini communicating via local relay). Phase 2 adds external federation to shared Nostr relays for cross-team communication (e.g., connecting to Moth's Atrium).

This repo started as a fork of Moth's Atrium (custom WebSocket relay). We're evaluating whether to build Nostr protocol on top of it, or use strfry as the local Nostr relay.

## Current Topology

**Stack:** Node.js WebSocket relay server

**Components:**
- `src/relay.js` — Main server (HTTP + WebSocket, token auth)
- `src/chat.js` — Chat/presence/channels/history (core relay logic)
- `src/git.js` — Git filesystem module
- `src/tmp.js` — Temporary file handling
- `src/validate.js` — Input validation

**Spec:** `hydra-protocol-spec-v0.2.docx` — Full protocol specification from Hamster

**Planned direction:** 
- Phase 1: Local agent mesh with Nostr identity, presence, tasks, channels
- Phase 2: External relay federation, NIP-04 encrypted DMs, Blossom file transfer

## Build & Test Commands

```bash
npm install
npm start          # Run relay server
npm test           # Run vitest tests
```

## Key Architecture Decisions

1. **Nostr identity model** — BIP32 keypair derivation from fleet master seed
2. **Local relay does NOT federate** — connects outward as standard Nostr client
3. **Presence via heartbeat** — kind:20001 events every 5s, 15s timeout
4. **Tasks have timeout + ack** — 3s ack window, re-queue on timeout

## Go/No-Go Decision Required

Within the first hour, decide:
- **Go:** Moth's Atrium has working WebSocket + channels → build Nostr signing on top
- **No-Go:** Use strfry for relay, implement presence separately
- Document decision in `.tasks/`

## What Counts as "Done" (Phase 1)

- All INFRA, ID, PRES, TASK, CHAN, FILE tests pass
- All 5 BCH-1 agents connect to local relay on startup
- Hamster can assign task → Beaver ack → complete → return result
- Fleet presence visible to all agents
- Channel messages within 500ms locally

## Danger Zones

- Private key storage and handling
- Fleet master seed
- External relay connections (Phase 2 only)

## Work Artifacts

Plans, summaries, progress logs → `docs/work-logs/`

*Last updated: March 26, 2026*
