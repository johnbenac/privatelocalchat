// SPDX-License-Identifier: AGPL-3.0-only
// object.mjs for a browser: the same sealed-object format with WebCrypto, therefore asynchronous. format-vectors.json and objects sealed by object.mjs are its test.
import {CHUNK_BYTES, FRAME, MANIFEST, checkRoot, checkSealed, countOf, fail, identityOf, json, nonce, readManifest} from './object-format.mjs';
import {b64u} from '../library/wire.mjs';

const subtle = crypto.subtle, random = n => crypto.getRandomValues(new Uint8Array(n));
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
export const sha = async bytes => new Uint8Array(await subtle.digest('SHA-256', bytes));
const hashName = async bytes => 'sha256:' + hex(await sha(bytes));
export function concat(list) { const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0)); let at = 0; for (const b of list) { out.set(b, at); at += b.length; } return out; }

async function manifestKey(root, identity) {
  checkRoot(root); const key = await subtle.importKey('raw', root, 'HKDF', false, ['deriveKey']);
  return subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(), info: json([MANIFEST, ...identity])}, key, {name: 'AES-GCM', length: 256}, false, ['encrypt', 'decrypt']);
}
const contentKey = raw => subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
const encrypt = async (key, iv, additionalData, bytes) => new Uint8Array(await subtle.encrypt({name: 'AES-GCM', iv, additionalData}, key, bytes));
async function decrypt(key, iv, additionalData, sealed) {
  try { return new Uint8Array(await subtle.decrypt({name: 'AES-GCM', iv, additionalData}, key, sealed)); } catch { return fail('object_unreadable'); }
}

/** As sealObject in object.mjs. */
export async function sealObject(bytes, {root, chunkBytes = CHUNK_BYTES, ...position}) {
  const identity = identityOf(position), count = countOf(bytes.length, chunkBytes), wrap = await manifestKey(root, identity), raw = random(32), prefix = random(8), parts = [], out = [];
  let secret;
  try {
    const key = await contentKey(raw);
    for (let i = 0; i < count; i++) {
      const sealed = await encrypt(key, nonce(prefix, i), json([FRAME, ...identity, i, count, bytes.length]), bytes.subarray(i * chunkBytes, (i + 1) * chunkBytes));
      parts.push({index: i, size: sealed.length, cipherHash: b64u(await sha(sealed))}); out.push(sealed);
    }
    const ciphertext = concat(out), iv = random(12); secret = concat([raw, json({nonce: hex(prefix), size: bytes.length, chunkBytes, plainHash: await hashName(bytes)})]);
    return {descriptor: {id: position.objectId, cipherHash: await hashName(ciphertext), cipherSize: ciphertext.length}, parts, sealedManifest: concat([iv, await encrypt(wrap, iv, json([MANIFEST, ...identity]), secret)]), ciphertext};
  } finally { raw.fill(0); secret?.fill(0); }
}

/** As openObject in object.mjs. */
export async function openObject(body, {root, descriptor, sealedManifest, ...position}) {
  const identity = identityOf(position); checkSealed(sealedManifest, descriptor, identity[1], body.length); if (await hashName(body) !== descriptor.cipherHash) fail('object_unreadable');
  const secret = await decrypt(await manifestKey(root, identity), sealedManifest.subarray(0, 12), json([MANIFEST, ...identity]), sealedManifest.subarray(12)), out = [];
  try {
    const {count, size, chunkBytes, nonce: prefix, plainHash} = readManifest(new TextDecoder('utf-8', {ignoreBOM: true}).decode(secret.subarray(32)), body.length), step = chunkBytes + 16;
    const key = await contentKey(secret.subarray(0, 32)), start = Uint8Array.from(prefix.match(/../g), h => parseInt(h, 16));
    for (let i = 0; i < count; i++) out.push(await decrypt(key, nonce(start, i), json([FRAME, ...identity, i, count, size]), body.subarray(i * step, (i + 1) * step)));
    const plain = concat(out); if (await hashName(plain) !== plainHash) fail('object_unreadable'); return plain;
  } finally { secret.fill(0); }
}
