// Hex, base64 and small helpers shared by sealing and the session.

const HEX64 = /^[0-9a-f]{64}$/;
const HEX32 = /^[0-9a-f]{32}$/;
const LABEL = /^[a-z0-9][a-z0-9-]{0,40}$/;

export { HEX64, HEX32, LABEL };

export const text = new TextEncoder();
export const decode = new TextDecoder();

export function hex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function unhex(value) {
  if (typeof value !== 'string' || value.length % 2 || /[^0-9a-f]/i.test(value)) {
    throw new Error('not hex');
  }
  return Uint8Array.from(value.match(/../g) || [], (b) => parseInt(b, 16));
}

export function b64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if (typeof Buffer !== 'undefined') return Buffer.from(view).toString('base64');
  let out = '';
  for (const b of view) out += String.fromCharCode(b);
  return btoa(out);
}

export function unb64(value) {
  if (typeof Buffer !== 'undefined') return new Uint8Array(Buffer.from(value, 'base64'));
  return Uint8Array.from(atob(value), (c) => c.charCodeAt(0));
}

export function b64urlFromHex(value) {
  return b64(unhex(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fresh(n) {
  return hex(crypto.getRandomValues(new Uint8Array(n)));
}

export function asKeyBytes(value) {
  if (value instanceof Uint8Array) {
    if (value.byteLength !== 32) throw new Error('the read key is 32 bytes');
    return value;
  }
  if (typeof value === 'string' && HEX64.test(value)) return unhex(value);
  throw new Error('the read key is 32 bytes, as hex or bytes');
}

/** The node gives a hex signature; the live room forwards it and the relay reads base64url. */
export function wireAsk(ask) {
  if (!ask || typeof ask !== 'object') throw new Error('signJoin returned no ask');
  const signature = String(ask.signature || '');
  if (/^[0-9a-f]+$/i.test(signature) && signature.length % 2 === 0 && signature.length >= 64) {
    return { ...ask, signature: b64urlFromHex(signature) };
  }
  return { ...ask };
}

export function jsonSize(value) {
  return JSON.stringify(value === undefined ? null : value).length;
}
