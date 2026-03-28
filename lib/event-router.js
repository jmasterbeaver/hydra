/**
 * Event Router — Routes events to correct relays based on kind ranges.
 *
 * Routing rules:
 *   kind 20000-29999 → internal relay only (Phase 1 local mesh)
 *   kind 30000-39999 → external relays only (Phase 2 federation)
 *   kind 0-19999     → both (standard Nostr events)
 *   kind 40000+      → both (future extensions)
 */

/**
 * Determine the routing scope for an event kind.
 * @param {number} kind
 * @returns {'internal'|'external'|'both'}
 */
export function routeByKind(kind) {
  if (kind >= 20000 && kind < 30000) return 'internal';
  if (kind >= 30000 && kind < 40000) return 'external';
  return 'both';
}

/**
 * Check if an event kind is internal-only.
 */
export function isInternal(kind) {
  return kind >= 20000 && kind < 30000;
}

/**
 * Check if an event kind is external-only.
 */
export function isExternal(kind) {
  return kind >= 30000 && kind < 40000;
}

/**
 * Map internal kind to its external equivalent (Phase 2).
 * Internal kinds are in 20xxx, external in 30xxx.
 */
export function toExternalKind(internalKind) {
  if (internalKind >= 20000 && internalKind < 30000) {
    return internalKind + 10000;
  }
  return internalKind;
}

/**
 * Map external kind back to internal equivalent.
 */
export function toInternalKind(externalKind) {
  if (externalKind >= 30000 && externalKind < 40000) {
    return externalKind - 10000;
  }
  return externalKind;
}

// Kind mapping table for reference
export const KIND_MAP = {
  // Internal (Phase 1) → External (Phase 2)
  20001: 30001, // presence
  20002: 30002, // task assign
  20003: 30003, // task ack
  20004: 30004, // task result
  20005: 30005, // task failure
  20010: 30010, // channel message
  20030: 30030, // file transfer
};
