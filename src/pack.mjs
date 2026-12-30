// Keep each sealed frame inside the room's 6000-character limit.

import { text } from './bytes.mjs';

export const MOST_FRAME = 6000;

/** Base64 length of iv (12) plus AES-GCM ciphertext (plain + 16-byte tag). */
export function packedChars(plainBytes) {
  return Math.ceil((12 + plainBytes + 16) / 3) * 4;
}

export function frameChars(seq, packedLen) {
  return JSON.stringify({ t: 'm', s: seq, d: 'A'.repeat(packedLen) }).length;
}

export function saidFits(seq, said) {
  const plain = text.encode(JSON.stringify(said)).length;
  return frameChars(seq, packedChars(plain)) <= MOST_FRAME;
}
