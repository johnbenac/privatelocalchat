// SPDX-License-Identifier: AGPL-3.0-only
// What object.mjs (Node, synchronous) and object-web.mjs (WebCrypto) share of the sealed-object format: names, limits and the bytes that are authenticated. No platform code.
export const FRAME = 'cosmogenitor/local-vault-object/1', MANIFEST = 'cosmogenitor/local-vault-object-manifest/1';
export const CHUNK_BYTES = 8 * 1024 * 1024 - 16, MAX_CHUNKS = 64;
export const HASH = /^sha256:[a-f0-9]{64}$/;

export class ArchiveError extends Error { constructor(code) { super(code); this.name = 'ArchiveError'; this.code = code; } }
export const fail = code => { throw new ArchiveError(code); };
const utf8 = new TextEncoder();
export const json = value => utf8.encode(JSON.stringify(value));
const okId = v => typeof v === 'string' && v.length > 0 && v.isWellFormed() && utf8.encode(v).length <= 256 && !/[\x00-\x1f\x7f]/.test(v);

export function identityOf({libraryId, objectId, keyEpoch}) {
  if (!okId(libraryId) || !okId(objectId) || !Number.isSafeInteger(keyEpoch) || keyEpoch < 1) fail('object_invalid');
  return [libraryId, objectId, keyEpoch];
}
export function countOf(size, chunk) {
  if (!Number.isSafeInteger(size) || size < 0 || !Number.isSafeInteger(chunk) || chunk < 1 || chunk > CHUNK_BYTES) fail('object_invalid');
  const n = Math.max(1, Math.ceil(size / chunk)); if (n > MAX_CHUNKS) fail('object_too_large'); return n;
}
export const checkRoot = root => { if (!(root instanceof Uint8Array) || root.length !== 32) fail('key_required'); };
export const nonce = (prefix, index) => { const iv = new Uint8Array(12); iv.set(prefix); new DataView(iv.buffer).setUint32(8, index); return iv; };
export const checkSealed = (sealedManifest, descriptor, objectId, size) => { if (!(sealedManifest instanceof Uint8Array) || sealedManifest.length < 60 || sealedManifest.length > 1024 || descriptor?.id !== objectId || descriptor.cipherSize !== size || !HASH.test(descriptor.cipherHash)) fail('object_unreadable'); };
/** The opened manifest behind its 32-byte key: {nonce, size, chunkBytes, plainHash}, and the number of parts of a body of `bodySize` bytes. */
export function readManifest(text, bodySize) {
  let info; try { info = JSON.parse(text); } catch { fail('object_unreadable'); }
  if (!info || Object.keys(info).length !== 4 || !/^[a-f0-9]{16}$/.test(info.nonce) || !HASH.test(info.plainHash)) fail('object_unreadable');
  const count = countOf(info.size, info.chunkBytes); if (bodySize !== info.size + count * 16) fail('object_unreadable'); return {...info, count};
}
