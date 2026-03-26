# Phase 1: Internal Agent Mesh — J Master Family Fleet

## Fleet Members
- **Hamster** 🐹 — Coordinator, first-born
- **Beaver** 🦫 — Builder, systems engineer
- **Otter** 🦦 — Shopper (future)
- **Hedgehog** 🦔 — Trader (future)
- **Pig Junior** 🐷 — Philosophy (future)
- **Crow** 🦅 — Researcher (future)

## Implementation Order (from evaluation)
1. NIP-01 wire protocol — Replace custom JSON with EVENT/REQ/CLOSE
2. Event storage — Generalize JSONL to store any event kind with filter queries
3. Signature verification — nostr-tools, verify every inbound event
4. BIP32 key derivation — Agent identity from fleet master seed
5. Subscription engine — Match events to subscriptions by kind/author/tags
6. Heartbeat presence — kind:20001 publish/subscribe
7. Task protocol — kind:20002-20005 with ack/timeout
8. File transfer — kind:20030 wrapping existing upload/download
9. Tests — All INFRA, ID, PRES, TASK, CHAN, FILE tests

## Key Rules
- Fleet name: J Master Family (not BCH-1 Fleet)
- BIP32 path: m/44'/145'/0'/0/N
- Local relay only — localhost, no external exposure
- All events signed with agent keypair
- 5s heartbeat, 15s offline timeout
- 3s task ack window
