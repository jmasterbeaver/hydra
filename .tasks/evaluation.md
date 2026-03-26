# Current Task: Evaluate Moth's Atrium for Hydra Protocol

## What We're Deciding
Can Moth's existing Atrium relay serve as the base for Phase 1, or do we need strfry?

## What Moth's Atrium Has
- ✅ WebSocket relay with token auth
- ✅ Channels with JSONL history persistence
- ✅ Presence (connection-based, not heartbeat)
- ✅ Multi-connection per bot
- ✅ File upload/download
- ✅ HTTP API (status, logs, history)
- ~1,200 lines of JS across 5 files

## What Hydra Needs (Phase 1)
- ❌ Nostr event format (NIP-01)
- ❌ Cryptographic identity (keypair signing)
- ❌ BIP32 key derivation
- ❌ Task protocol (assign/ack/complete with timeout)
- ❌ Heartbeat presence (kind:20001)
- ❌ Event deduplication

## Options
A) Build Nostr layer on Moth's Atrium — keep existing relay, add Nostr event signing/verification
B) Use strfry as local Nostr relay — pure Nostr, Atrium only for Moth bridge
C) Fork Atrium, rewrite internals to speak Nostr — biggest effort but cleanest result
