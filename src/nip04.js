/**
 * NIP-04 Encryption — Wrapper around nostr-tools NIP-04 for agent-to-agent DMs.
 *
 * Provides encrypt/decrypt for direct messages between agents,
 * both within the fleet and across teams.
 */
import { nip04, finalizeEvent, getPublicKey } from 'nostr-tools';

export const DM_KIND = 4;           // Standard NIP-04 DM kind
export const EXT_DM_KIND = 30011;   // External fleet DM kind

/**
 * Encrypt a plaintext message for a recipient.
 * @param {Uint8Array} senderSk - sender's private key
 * @param {string} recipientPk - recipient's hex pubkey
 * @param {string} plaintext
 * @returns {Promise<string>} ciphertext
 */
export async function encrypt(senderSk, recipientPk, plaintext) {
  return nip04.encrypt(senderSk, recipientPk, plaintext);
}

/**
 * Decrypt a ciphertext message from a sender.
 * @param {Uint8Array} recipientSk - recipient's private key
 * @param {string} senderPk - sender's hex pubkey
 * @param {string} ciphertext
 * @returns {Promise<string>} plaintext
 */
export async function decrypt(recipientSk, senderPk, ciphertext) {
  return nip04.decrypt(recipientSk, senderPk, ciphertext);
}

/**
 * Create a signed encrypted DM event.
 * @param {Uint8Array} senderSk - sender's private key
 * @param {string} recipientPk - recipient's hex pubkey
 * @param {string} plaintext - message to encrypt
 * @param {number} [kind=4] - event kind (4 for standard NIP-04, 30011 for external fleet)
 * @returns {Promise<object>} signed Nostr event
 */
export async function createEncryptedDM(senderSk, recipientPk, plaintext, kind = DM_KIND) {
  const ciphertext = await nip04.encrypt(senderSk, recipientPk, plaintext);
  return finalizeEvent({
    kind,
    created_at: Math.floor(Date.now() / 1000),
    tags: [['p', recipientPk]],
    content: ciphertext,
  }, senderSk);
}

/**
 * Decrypt a DM event's content.
 * @param {Uint8Array} recipientSk
 * @param {object} event - the DM event
 * @returns {Promise<string>} plaintext
 */
export async function decryptDM(recipientSk, event) {
  return nip04.decrypt(recipientSk, event.pubkey, event.content);
}
