// Per-connection AES-GCM keys from the database read key. The room never has this key.

import { asKeyBytes, b64, decode, text, unb64 } from './bytes.mjs';

export async function importRoot(readKey) {
  const raw = asKeyBytes(readKey);
  return crypto.subtle.importKey('raw', raw, 'HKDF', false, ['deriveKey']);
}

/** Label, then the connection: one key for each connection. */
export function liveKey(root, conn, use) {
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: text.encode('key.live\0' + conn) },
    root,
    { name: 'AES-GCM', length: 256 },
    false,
    [use],
  );
}

export function liveBound(database, conn, seq) {
  return text.encode(`${database}.${conn}.${seq}`);
}

export async function seal(root, database, conn, seq, body) {
  const key = await liveKey(root, conn, 'encrypt');
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: liveBound(database, conn, seq) },
    key,
    text.encode(JSON.stringify(body)),
  ));
  const packed = new Uint8Array(iv.length + sealed.length);
  packed.set(iv, 0);
  packed.set(sealed, iv.length);
  return b64(packed);
}

export async function openSealed(openKey, database, conn, seq, packed) {
  const sealed = unb64(packed);
  if (sealed.byteLength < 13) throw new Error('short sealed message');
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: sealed.slice(0, 12), additionalData: liveBound(database, conn, seq) },
    await openKey,
    sealed.slice(12),
  );
  return JSON.parse(decode.decode(plain));
}
