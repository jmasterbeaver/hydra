# Evaluation: Moth's Atrium vs strfry for Hydra Phase 1

**Date:** March 26, 2026
**Author:** J Master Beaver (via Claude Code)
**Status:** RECOMMENDATION READY

---

## 1. Executive Summary

**Recommendation: GO — Build Nostr layer on Moth's Atrium (Option A)**

Moth's Atrium provides a working WebSocket relay with channels, presence, file handling, and history persistence. While the protocol layer needs significant rework to speak Nostr (NIP-01), the infrastructure (WebSocket server, connection management, channel routing, persistence) is solid and reusable. strfry doesn't natively support macOS ARM64, making it a poor fit for the Mac Mini M4 without Docker overhead.

---

## 2. What Atrium Already Provides

### Mapped to Hydra Requirements

| Hydra Requirement | Atrium Status | Notes |
|---|---|---|
| WebSocket relay on localhost | **HAVE** | `ws://localhost:9999`, binds to 127.0.0.1 |
| Connection authentication | **HAVE** | Token-based auth via `hello` message (timing-safe compare) |
| Multi-agent connections | **HAVE** | `connectedBots` Map with multi-connection per botId |
| Channel system | **HAVE** | Named channels, join/leave, auto-join, channel-scoped broadcast |
| Presence detection | **PARTIAL** | Connection-based (online when connected). NOT heartbeat-based as Hydra requires |
| Message history | **HAVE** | JSONL per-channel persistence, survives restart |
| Message broadcast | **HAVE** | Channel-scoped broadcast to all connected bots (excludes sender) |
| File upload/download | **HAVE** | HTTP multipart upload, filename-based download with MIME detection |
| Temporary file storage | **HAVE** | TTL-based tmp files with hourly sweep (24h default, 7d max) |
| Git filesystem | **HAVE** | Bare repo management, ls-tree, read, log, branches — useful for artifacts |
| Input validation | **HAVE** | Name, ref, path validation; emoji/color sanitization |
| HTTP API | **HAVE** | `/status`, `/logs`, `/api/*` endpoints for monitoring |

### Code Quality Assessment

- ~1,200 lines across 5 well-separated modules
- Clean module boundaries: `relay.js` (entry), `chat.js` (core), `git.js`, `tmp.js`, `validate.js`
- Handler dispatch via maps — easy to extend
- No external dependencies beyond `ws` (WebSocket library)
- Synchronous file I/O (acceptable for local relay)

---

## 3. Gap Analysis — What's Missing for Hydra Phase 1

### Critical Gaps (Must Build)

| Gap | Hydra Spec Reference | Effort | Description |
|---|---|---|---|
| **NIP-01 event format** | Section 3.2 | HIGH | Current protocol is custom JSON RPC (`{type: "message", ...}`). Nostr uses `["EVENT", ...]`, `["REQ", sub_id, filter]`, `["CLOSE", sub_id]`. Need full wire protocol replacement. |
| **Schnorr signature verification** | Section 2, INFRA-05 | MEDIUM | Events must be signed with secp256k1 Schnorr signatures. Relay must verify every inbound event and reject invalid signatures. Use `nostr-tools` or `@noble/secp256k1`. |
| **BIP32 key derivation** | Section 2.1 | MEDIUM | Deterministic keypair derivation from fleet master seed at path `m/44'/145'/0'/0/N`. Need `bip32` + `bip39` libraries. |
| **Subscription filters** | NIP-01 | HIGH | Nostr relays support `REQ` with filters (kinds, authors, tags, since, until, limit). Current relay has no filter/query system — just broadcasts everything to channel members. |
| **Heartbeat presence** | Section 3.3, PRES-01–05 | MEDIUM | Replace connection-based presence with kind:20001 heartbeat every 5s, 15s offline timeout. Client-side presence map. |
| **Task protocol** | Section 3.4, TASK-01–07 | MEDIUM | kind:20002–20005 events for assign/ack/result/failure. 3s ack timeout, re-queue logic. NIP-04 encrypted payloads. |
| **Event storage & querying** | INFRA-03 | MEDIUM | Current JSONL history is chat-only. Need general event storage that supports Nostr filter queries (by kind, author, tags, time range). |
| **Event deduplication** | Section 7.3 | LOW | LRU cache of seen event IDs (max 10,000). Drop duplicates. |
| **NIP-04 encryption** | Section 3.4, TASK-05 | LOW | Encrypt task payloads between agents. Use `nostr-tools` built-in NIP-04. |
| **File transfer events** | Section 8, FILE-01–04 | LOW | kind:20030 events with SHA256 verification. Atrium already has file storage; just need the Nostr event wrapper. |

### What Can Be Reused As-Is

| Component | Reuse Strategy |
|---|---|
| WebSocket server (`ws` library, HTTP+WS on same port) | Keep — change message parsing layer only |
| Connection lifecycle management | Keep — adapt auth from token to signature verification |
| Channel routing infrastructure | Adapt — channels become tag-based subscriptions |
| JSONL persistence pattern | Adapt — generalize to store any Nostr event kind |
| File upload/download (`relay.js` lines 18–80) | Keep — add kind:20030 event wrapper |
| Tmp file module | Keep as-is — useful for scratch space |
| Input validation | Keep — add Nostr-specific validation (event ID, pubkey format) |
| HTTP status/monitoring endpoints | Keep — extend with Nostr relay info |

### What Must Be Replaced

| Component | Reason |
|---|---|
| `hello` token auth flow | Replace with NIP-01 event-based identity (kind:0 on connect) |
| Custom `{type: ...}` message format | Replace with NIP-01 wire protocol (`["EVENT", ...]`, `["REQ", ...]`) |
| `broadcastToChannel` routing | Replace with subscription-filter matching |
| Connection-based presence | Replace with kind:20001 heartbeat layer |

---

## 4. strfry Assessment

### macOS ARM64 Compatibility

| Factor | Status |
|---|---|
| Official macOS support | **NO** — Linux-first, Debian/Ubuntu only |
| Known build issues | **YES** — GitHub Issue #98: format specifier mismatches, constructor errors on ARM64 |
| LMDB (database) | Works on macOS ARM64 via Homebrew |
| Other deps (secp256k1, flatbuffers, zstd) | Available via Homebrew |
| inotify dependency | **PROBLEM** — Linux kernel API, macOS uses kqueue/FSEvents |
| Docker workaround | Possible but adds latency + complexity |

### What strfry Would Provide

- Full NIP-01 implementation (event storage, subscription filters, signature verification)
- Event persistence in LMDB
- High performance (C++, handles thousands of connections)
- Battle-tested Nostr relay used in production

### What strfry Would NOT Provide

- Heartbeat presence (kind:20001) — must build client-side
- Task protocol (kind:20002–20005) — must build client-side
- File transfer — must build separately
- Channel abstraction — Nostr channels are just tag conventions, need client logic

---

## 5. Effort Estimate

### Option A: Build Nostr on Atrium

| Work Item | Estimate | Dependencies |
|---|---|---|
| NIP-01 wire protocol (EVENT/REQ/CLOSE parsing) | 4–6 hours | None |
| Event storage with filter queries | 4–6 hours | Wire protocol |
| Schnorr signature verification | 2–3 hours | `nostr-tools` or `@noble/secp256k1` |
| BIP32 key derivation module | 2–3 hours | `bip32`, `bip39`, `tiny-secp256k1` |
| Subscription filter engine | 3–4 hours | Event storage |
| Heartbeat presence layer | 2–3 hours | Wire protocol |
| Task protocol (assign/ack/result) | 3–4 hours | Wire protocol, NIP-04 |
| NIP-04 encryption | 1–2 hours | `nostr-tools` |
| Event deduplication | 1 hour | Wire protocol |
| kind:20030 file transfer events | 2–3 hours | Wire protocol, existing file storage |
| Tests (INFRA, ID, PRES, TASK, CHAN, FILE) | 6–8 hours | All above |
| **Total** | **~30–42 hours** | |

### Option B: strfry + Custom Layers

| Work Item | Estimate | Dependencies |
|---|---|---|
| Get strfry running (Docker on macOS) | 2–4 hours | Docker Desktop |
| BIP32 key derivation module | 2–3 hours | Same as Option A |
| Heartbeat presence client layer | 2–3 hours | strfry running |
| Task protocol client layer | 3–4 hours | strfry running |
| NIP-04 encryption | 1–2 hours | Same as Option A |
| File transfer (local fs + kind:20030) | 2–3 hours | strfry running |
| Agent client SDK (connect, subscribe, publish) | 4–6 hours | strfry running |
| Tests (INFRA, ID, PRES, TASK, CHAN, FILE) | 6–8 hours | All above |
| Docker maintenance overhead | Ongoing | |
| **Total** | **~22–33 hours** | |

### Option C: Fork Atrium, Full Rewrite

| Estimate | ~50–60 hours — not recommended for Phase 1 timeline |
|---|---|

---

## 6. Pros and Cons

### Option A: Build Nostr on Atrium

| Pros | Cons |
|---|---|
| Native macOS — no Docker, no container overhead | Must build NIP-01 from scratch (~20h of protocol work) |
| Single Node.js process — simple deployment | Custom relay won't handle edge cases that strfry already solved |
| Full control over relay behavior | Subscription filter engine is non-trivial |
| Existing channel/presence/file infra to build on | Not a "real" Nostr relay — may need rework for Phase 2 external relays |
| Same language as agent runtime (JS/Node) | Testing burden: must verify our NIP-01 impl is correct |
| Sub-millisecond local latency guaranteed | |
| Already running, already understood | |
| Reuses ~40% of existing code | |

### Option B: strfry

| Pros | Cons |
|---|---|
| Production-grade NIP-01 implementation | Does NOT run natively on macOS ARM64 |
| Battle-tested, handles edge cases | Requires Docker — adds latency, memory, complexity |
| Less relay-side code to write | C++ — can't extend easily if we need custom behavior |
| Faster to "first event published" | Still need all client-side protocol work (presence, tasks, files) |
| Clean Nostr compliance from day one | Two systems to maintain (Docker + Node.js agents) |
| | Debugging relay issues means reading C++ / LMDB internals |
| | Spec says "do not spend more than 2 hours debugging" — Docker issues could eat this |

---

## 7. Decision Matrix

| Criteria | Weight | Atrium | strfry |
|---|---|---|---|
| macOS ARM64 native | HIGH | 5/5 | 1/5 (Docker only) |
| Time to Phase 1 complete | HIGH | 3/5 | 3/5 |
| NIP-01 correctness | MEDIUM | 2/5 (must build) | 5/5 (proven) |
| Operational simplicity | HIGH | 5/5 (one process) | 2/5 (Docker + Node) |
| Extensibility for custom kinds | HIGH | 5/5 (our code) | 2/5 (C++ plugins) |
| Phase 2 readiness | MEDIUM | 3/5 | 4/5 |
| Codebase familiarity | MEDIUM | 5/5 (JS, read it all) | 1/5 (C++) |
| **Weighted Score** | | **4.0** | **2.6** |

---

## 8. Recommendation

### GO: Build Nostr layer on Moth's Atrium

**Reasoning:**

1. **macOS native is non-negotiable for Phase 1.** The spec says "all agents on the Mac Mini." Docker adds unnecessary complexity for a localhost-only relay. Atrium runs natively.

2. **We only need a subset of NIP-01.** Phase 1 is a closed system — 5 known agents, one relay, no federation. We don't need the full NIP-01 spec. We need: event format, signatures, subscriptions by kind/author/tag, and persistence. This is buildable in ~20 hours.

3. **40% of Atrium is directly reusable.** WebSocket server, connection management, file handling, tmp storage, validation, HTTP monitoring — all stay. We're replacing the protocol layer, not the infrastructure.

4. **Same language as the agent runtime.** All agent code will be Node.js. Having the relay in Node.js means one debugging story, one dependency tree, one deployment.

5. **The spec explicitly prefers Atrium.** Section 3.1.1 says "Clone and run Atrium." Section 7.5 says use Atrium if it has "working WebSocket relay + channel support" — it does.

6. **strfry is the fallback, not the default.** The spec positions strfry as the fallback if Atrium "is not production-ready." Atrium IS production-ready for what it does — it just doesn't speak Nostr yet.

### Implementation Order

1. **NIP-01 wire protocol** — Replace custom JSON with `["EVENT", ...]` / `["REQ", ...]` / `["CLOSE", ...]`
2. **Event storage** — Generalize JSONL persistence to store any event kind, support filter queries
3. **Signature verification** — Add `nostr-tools`, verify every inbound event
4. **BIP32 key derivation** — Agent identity module
5. **Subscription engine** — Match inbound events to active subscriptions by kind/author/tags
6. **Heartbeat presence** — kind:20001 publish/subscribe
7. **Task protocol** — kind:20002–20005 with ack/timeout
8. **File transfer** — kind:20030 wrapping existing upload/download
9. **Tests** — Write all INFRA, ID, PRES, TASK, CHAN, FILE tests

### Risk Mitigation

- If NIP-01 implementation takes >2 days, reassess and consider a lightweight JS Nostr relay (`nostr-relay-tray` or `nostream`) instead of strfry
- Keep Atrium's existing protocol as a compatibility layer during transition (dual-mode)
- Write tests first for each protocol layer to catch implementation errors early

---

*Decision documented per spec Section 7.5. Ready for Hamster review.*
