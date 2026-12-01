// Cryptography profile draft.3 (T1645, after PLC's re-review T1642 of draft.2; draft.2 followed PLC's review T1606): profiles S, L and K. This module COMPOSES the vendored @noble libraries;
// it implements no primitive. It is the reference for PROFILE.md: strict canonical JSON and a strict signed-text parser, the signed-record
// envelope, profiles S1 and L1 (signatures), and profile K1 (sealing). Consumers vendor this file and ./vendor only; test-support.mjs is
// not part of what ships. Everything is deterministic given its inputs except where the vendored library draws from the system CSPRNG.
import {ed25519} from './vendor/node_modules/@noble/curves/ed25519.js';
import {ml_dsa65} from './vendor/node_modules/@noble/post-quantum/ml-dsa.js';
import {ml_kem768_x25519 as xwing} from './vendor/node_modules/@noble/post-quantum/hybrid.js';
import {sha256} from './vendor/node_modules/@noble/hashes/sha2.js';
import {hkdf} from './vendor/node_modules/@noble/hashes/hkdf.js';
import {gcm} from './vendor/node_modules/@noble/ciphers/aes.js';

export const CONTRACT = 'cosmoshot/crypto-profile/0.1.0-draft.3';
// Engine requirement (PROFILE.md rule 17): String.prototype.isWellFormed (Node 20, Chrome 111, Firefox 119, Safari 16.4). Without it every call would
// fail closed as `internal`; the module refuses to load instead, so the cause is visible.
if (typeof String.prototype.isWellFormed !== 'function') throw new Error('crypto-profile: this engine lacks String.prototype.isWellFormed (needs Node 20, Chrome 111, Firefox 119 or Safari 16.4)');
export const THIRTY_DAYS = 30 * 24 * 60 * 60;
export const LIMITS = Object.freeze({
  maxSeal: 1024 * 1024,            // K1 single-shot plaintext, bytes
  maxRecordBytes: 256 * 1024,      // canonical(record), bytes
  maxSignedText: 512 * 1024,       // text given to parseSigned, bytes
  maxDepth: 32,                    // JSON nesting
  maxSignatures: 8,                // entries in a signatures array
  maxSkew: 300,                    // seconds
  maxName: 128});                  // type, kid and context length
export const SUITES = Object.freeze({S1: 'S1', L1: 'L1', K1: 'K1'});
export const SIZES = Object.freeze({
  ed25519: {publicKey: 32, secretKey: 32, signature: 64},
  mldsa65: {publicKey: ml_dsa65.lengths.publicKey, secretKey: ml_dsa65.lengths.secretKey, signature: ml_dsa65.lengths.signature},
  xwing: {publicKey: xwing.lengths.publicKey, secretKey: xwing.lengths.secretKey, cipherText: xwing.lengths.cipherText, sharedSecret: 32},
  aes256gcm: {key: 32, nonce: 12, tag: 16}, sha256: {digest: 32}});
// Minimum suite per record type (PROFILE.md rule 6). The `cosmoshot/` namespace is L1 BY DEFAULT: a type equal to `cosmoshot` or starting `cosmoshot/` needs
// L1 unless it is named literally in S1_ALLOWED_TYPES. L1_ONLY_TYPES documents the types PROPOSAL.md names (key sets, succession, revocation, discovery
// document, binding log, endorsements); they are L1 by the default AND by this list. Types outside the namespace are S1 unless a verifier adds them (`lOnlyTypes`).
// An invitation valid for more than 30 days needs L1 through the S1 lifetime rule.
export const L1_ONLY_TYPES = Object.freeze(['cosmoshot/key-set', 'cosmoshot/succession', 'cosmoshot/revocation', 'cosmoshot/discovery',
  'cosmoshot/binding-log-entry', 'cosmoshot/endorsement']);
export const S1_ALLOWED_TYPES = Object.freeze(['cosmoshot/invitation', 'cosmoshot/session-assertion']);

export class ProfileError extends Error { constructor(code, detail = '') { super(detail ? `${code}: ${detail}` : code); this.code = code; } }
const refuse = (code, detail) => { throw new ProfileError(code, detail); };
// Every error that is not already a ProfileError (a throwing callback, a library error) leaves the public API as ProfileError('internal').
const guard = f => (...args) => { try { return f(...args); } catch (e) { if (e instanceof ProfileError) throw e; throw new ProfileError('internal', 'unexpected failure'); } };
const te = new TextEncoder();
const cat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };
const isBytes = (b, n) => b instanceof Uint8Array && (n === undefined || b.length === n);
const NAME = /^[A-Za-z0-9][A-Za-z0-9._:\/-]*$/;          // kid and K1 context
const TYPE = /^[a-z0-9][a-z0-9._\/-]*$/;                  // record type: lower case only, so no alias of a listed type exists
const isName = s => typeof s === 'string' && s.length <= LIMITS.maxName && NAME.test(s);
const isType = s => typeof s === 'string' && s.length <= LIMITS.maxName && TYPE.test(s);
export const minSuite = guard((type, extra = []) => {
  if (!isType(type)) refuse('shape', 'type'); if (!Array.isArray(extra)) refuse('policy', 'extra L1-only types must be an array');
  const inNamespace = type === 'cosmoshot' || type.startsWith('cosmoshot/');
  return ((inNamespace && !S1_ALLOWED_TYPES.includes(type)) || L1_ONLY_TYPES.includes(type) || extra.includes(type)) ? 'L1' : 'S1'; });

// ---- strict base64url (no padding, canonical) --------------------------------------------------------------------------------------------
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
export const b64u = guard(bytes => { if (!isBytes(bytes)) refuse('shape', 'bytes expected'); let out = ''; let i = 0; for (; i + 2 < bytes.length; i += 3) { const n = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2]; out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63] + B64[n & 63]; }
  if (bytes.length - i === 1) { const n = bytes[i] << 16; out += B64[n >> 18] + B64[(n >> 12) & 63]; } else if (bytes.length - i === 2) { const n = (bytes[i] << 16) | (bytes[i + 1] << 8); out += B64[n >> 18] + B64[(n >> 12) & 63] + B64[(n >> 6) & 63]; } return out; });
export const unb64u = guard((s, length) => { if (typeof s !== 'string' || !/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) refuse('encoding', 'not canonical base64url');
  const out = new Uint8Array(Math.floor(s.length * 3 / 4)); let o = 0; for (let i = 0; i < s.length; i += 4) { const c = [0, 1, 2, 3].map(k => i + k < s.length ? B64.indexOf(s[i + k]) : 0); const n = (c[0] << 18) | (c[1] << 12) | (c[2] << 6) | c[3];
    if (o < out.length) out[o++] = n >> 16; if (o < out.length) out[o++] = (n >> 8) & 255; if (o < out.length) out[o++] = n & 255; }
  if (b64u(out) !== s) refuse('encoding', 'not canonical base64url'); if (length !== undefined && out.length !== length) refuse('length', `expected ${length} bytes, got ${out.length}`); return out; });

// ---- canonical JSON (RFC 8785), strict: integers only, plain data only ---------------------------------------------------------------------
// Refused: floats, lone surrogates, holes, accessors, symbols, non-enumerable or extra array properties, class instances, `__proto__` members,
// nesting deeper than LIMITS.maxDepth. Strings are NOT normalized: NFC and NFD forms of a text stay distinct (RFC 8785 behaviour).
function canon(v, depth) {
  if (depth > LIMITS.maxDepth) refuse('canonical', 'nesting too deep');
  if (v === null) return 'null'; if (v === true) return 'true'; if (v === false) return 'false';
  if (typeof v === 'string') { if (!v.isWellFormed()) refuse('canonical', 'lone surrogate'); return JSON.stringify(v); }
  if (typeof v === 'number') { if (!Number.isSafeInteger(v)) refuse('canonical', 'only integers within the safe range are allowed'); return String(v === 0 ? 0 : v); }
  if (Array.isArray(v)) {
    const keys = Reflect.ownKeys(v); if (keys.length !== v.length + 1) refuse('canonical', 'array holes or extra properties');
    return '[' + v.map((_, i) => { const d = Object.getOwnPropertyDescriptor(v, i); if (!d || !('value' in d)) refuse('canonical', 'array hole or accessor'); return canon(d.value, depth + 1); }).join(',') + ']'; }
  if (typeof v === 'object') { const p = Object.getPrototypeOf(v); if (p !== Object.prototype && p !== null) refuse('canonical', 'plain objects only');
    const names = []; for (const k of Reflect.ownKeys(v)) { if (typeof k !== 'string') refuse('canonical', 'symbol key'); const d = Object.getOwnPropertyDescriptor(v, k);
      if (!('value' in d) || !d.enumerable) refuse('canonical', 'accessor or non-enumerable property'); if (k === '__proto__') refuse('canonical', '__proto__ member'); if (!k.isWellFormed()) refuse('canonical', 'lone surrogate in a key'); names.push(k); }
    return '{' + names.sort().map(k => JSON.stringify(k) + ':' + canon(v[k], depth + 1)).join(',') + '}'; }
  refuse('canonical', `unsupported type ${typeof v}`);
}
export const canonical = guard(v => canon(v, 0));
export const canonicalBytes = guard(v => te.encode(canonical(v)));
export const recordId = guard(record => 'sha256:' + [...sha256(canonicalBytes(record))].map(b => b.toString(16).padStart(2, '0')).join(''));

// ---- strict parser for signed text ---------------------------------------------------------------------------------------------------------
// RFC 8259 grammar, one object, no BOM, no trailing text, no duplicate member names, no `__proto__`, integers in the safe range only (no -0, fraction
// or exponent), nesting up to LIMITS.maxDepth, at most LIMITS.maxSignedText bytes. Anything else is a ProfileError. Signed text is accepted ONLY through this.
export const parseSigned = guard(text => {
  if (typeof text !== 'string') refuse('shape', 'signed text must be a string');
  if (text.length > LIMITS.maxSignedText || te.encode(text).length > LIMITS.maxSignedText) refuse('too-large', 'signed text');   // UTF-16 units never exceed bytes: the cheap test first
  if (text.charCodeAt(0) === 0xFEFF) refuse('syntax', 'byte order mark'); if (!text.isWellFormed()) refuse('syntax', 'lone surrogate');
  let i = 0;
  const ws = () => { while (i < text.length && (text[i] === ' ' || text[i] === '\t' || text[i] === '\n' || text[i] === '\r')) i++; };
  const str = () => { const start = i++; for (;;) { if (i >= text.length) refuse('syntax', 'unterminated string'); const c = text.charCodeAt(i);
      if (c === 0x22) { i++; break; } if (c < 0x20) refuse('syntax', 'control character in string');
      if (c === 0x5c) { const n = text[i + 1]; if (n === 'u') { if (!/^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) refuse('syntax', 'bad escape'); i += 6; } else if (n !== undefined && '"\\/bfnrt'.includes(n)) i += 2; else refuse('syntax', 'bad escape'); } else i++; }
    const s = JSON.parse(text.slice(start, i)); if (!s.isWellFormed()) refuse('syntax', 'lone surrogate escape'); return s; };
  const value = depth => {
    if (depth > LIMITS.maxDepth) refuse('too-deep'); ws(); const c = text[i];
    if (c === '{') { i++; const o = {}; ws(); if (text[i] === '}') { i++; return o; }
      for (;;) { ws(); if (text[i] !== '"') refuse('syntax', 'member name'); const k = str(); if (k === '__proto__') refuse('syntax', '__proto__ member'); if (Object.hasOwn(o, k)) refuse('duplicate-key', k);
        ws(); if (text[i++] !== ':') refuse('syntax', 'colon'); o[k] = value(depth + 1); ws(); const d = text[i++]; if (d === '}') return o; if (d !== ',') refuse('syntax', 'object'); } }
    if (c === '[') { i++; const a = []; ws(); if (text[i] === ']') { i++; return a; }
      for (;;) { a.push(value(depth + 1)); ws(); const d = text[i++]; if (d === ']') return a; if (d !== ',') refuse('syntax', 'array'); } }
    if (c === '"') return str();
    for (const [lit, val] of [['true', true], ['false', false], ['null', null]]) if (text.startsWith(lit, i)) { i += lit.length; return val; }
    const m = /^-?(?:0|[1-9][0-9]*)/.exec(text.slice(i, i + 40)); if (!m) refuse('syntax', 'value');
    i += m[0].length; const n = Number(m[0]);   // a fraction, exponent or leading zero leaves text the grammar then refuses
    if (Object.is(n, -0) || !Number.isSafeInteger(n)) refuse('syntax', 'integer out of range'); return n; };
  ws(); if (text[i] !== '{') refuse('syntax', 'a signed value is an object'); const v = value(0); ws(); if (i !== text.length) refuse('syntax', 'trailing text'); return v;
});

// ---- key generation and the key-derivation labels ----------------------------------------------------------------------------------------
export const KEY_LABELS = Object.freeze({'sign-ed25519': 'cosmoshot/key/v2/sign-ed25519', 'sign-mldsa65': 'cosmoshot/key/v2/sign-mldsa65', 'encrypt-xwing': 'cosmoshot/key/v2/encrypt-xwing'});
// A 32-byte root yields one independent 32-byte seed per purpose and per key id. The passkey ('authenticate') is never derived: it only exists in WebAuthn.
export const deriveSeed = guard((root, purpose, kid) => {
  if (!isBytes(root, 32)) refuse('length', 'root must be 32 bytes'); if (!Object.hasOwn(KEY_LABELS, purpose)) refuse('purpose', String(purpose)); if (!isName(kid)) refuse('kid');
  return hkdf(sha256, root, undefined, te.encode(KEY_LABELS[purpose] + '\0' + kid), 32);
});
export const signingKeys = guard((suite, seeds = {}) => {
  if (suite !== 'S1' && suite !== 'L1') refuse('suite', String(suite)); if (seeds === null || typeof seeds !== 'object') refuse('shape', 'seeds');
  for (const k of ['ed25519', 'mldsa65']) if (seeds[k] !== undefined && !isBytes(seeds[k], 32)) refuse('length', `${k} seed must be 32 bytes`);
  const ed = ed25519.keygen(seeds.ed25519); const out = {ed25519: {secretKey: ed.secretKey, publicKey: ed.publicKey}};
  if (suite === 'L1') { const ml = ml_dsa65.keygen(seeds.mldsa65); out.mldsa65 = {secretKey: ml.secretKey, publicKey: ml.publicKey}; } return out;
});
export const sealingKeys = guard(seed => { if (seed !== undefined && !isBytes(seed, 32)) refuse('length', 'seed must be 32 bytes'); const k = xwing.keygen(seed); return {secretKey: k.secretKey, publicKey: k.publicKey}; });

// Admission check for a public key: registries MUST call it before they store a key, and verify() calls it on every key it is given.
// Ed25519: exactly 32 bytes, a canonical encoding of a point (y < p), NOT small order, in the prime-order subgroup (so a mixed-order key is refused).
// ML-DSA-65 (L1): exactly 1952 bytes; FIPS 204 has no further public-key check. Returns true or throws ProfileError('keys').
export const checkPublicKey = guard((suite, pk) => {
  if (suite !== 'S1' && suite !== 'L1') refuse('suite', String(suite)); if (pk === null || typeof pk !== 'object') refuse('keys', 'public key object');
  if (!isBytes(pk.ed25519, SIZES.ed25519.publicKey)) refuse('keys', 'Ed25519 public key length');
  let point; try { point = ed25519.Point.fromBytes(pk.ed25519, false); } catch { refuse('keys', 'Ed25519 public key is not a canonical point'); }
  if (point.isSmallOrder()) refuse('keys', 'Ed25519 public key has small order'); if (!point.isTorsionFree()) refuse('keys', 'Ed25519 public key is not in the prime-order subgroup');
  if (suite === 'L1' && !isBytes(pk.mldsa65, SIZES.mldsa65.publicKey)) refuse('keys', 'ML-DSA-65 public key length');
  return true;
});

// ---- the signed record ---------------------------------------------------------------------------------------------------------------------
// A signed record is {record, signatures}. `record` is a plain object with at least type, suite, kid, created, expires (integer seconds);
// `record.kid` IS THE ISSUER. signatures is an ARRAY (1..8) of {suite, kid, sig}, NOT part of the record's identity. Under S1 sig is a base64url
// string (64 bytes); under L1 sig is {ed25519, mldsa65}, both base64url, and BOTH must verify. One entry must be the issuer's: kid === record.kid and
// suite === record.suite. Any other entry is a countersignature: it is reported, never needed, and never able to invalidate the record.
// Versioning rule: any change to the signed bytes, the ML-DSA context, a K1 label or a key label changes its version string (v2 here), so records of two drafts never verify under each other.
const domain = (suite, type) => te.encode(`cosmoshot/sign/v2\0${suite}\0${type}\0`);
const mldsaContext = (suite, type) => te.encode(`cosmoshot/v2/${suite}/${type}`);
function checkRecord(record) {
  if (record === null || typeof record !== 'object' || Array.isArray(record)) refuse('shape', 'record must be an object');
  if (!isType(record.type)) refuse('shape', 'record.type'); if (!isName(record.kid)) refuse('shape', 'record.kid'); if (record.suite !== 'S1' && record.suite !== 'L1') refuse('suite', String(record.suite));
  for (const k of ['created', 'expires']) if (!Number.isSafeInteger(record[k]) || record[k] < 0) refuse('shape', `record.${k}`);
  if (record.expires <= record.created) refuse('shape', 'expires must be after created');
  if ('signatures' in record) refuse('shape', 'the record must not contain signatures');
  if (record.suite === 'S1' && record.expires - record.created > THIRTY_DAYS) refuse('lifetime', 'S1 records live 30 days or less; use L1');
}
// The record is read ONCE: canonical text first, then everything else works on a parse of that text (no second read of a hostile object).
// It sits one level inside the signed envelope {record, signatures}, so nesting is counted from depth 1: a record `sign` accepts always passes `parseSigned`.
function snapshot(record) {
  const text = canon(record, 1); const body = te.encode(text); if (body.length > LIMITS.maxRecordBytes) refuse('too-large', 'record');
  const rec = JSON.parse(text); checkRecord(rec); return {rec, body};
}
// The exact bytes each component signs, for a record (known-answer tests pin these).
export const signingInput = guard(record => {
  const {rec, body} = snapshot(record);
  return {record: rec, body, ed25519Message: cat(domain(rec.suite, rec.type), body), mldsaMessage: body, mldsaContext: mldsaContext(rec.suite, rec.type)};
});
export const sign = guard((record, keys) => {
  const {rec, body} = snapshot(record); const suite = rec.suite; if (minSuite(rec.type) === 'L1' && suite !== 'L1') refuse('suite-too-weak', `${rec.type} needs L1`);
  const edSig = ed25519.sign(cat(domain(suite, rec.type), body), keys.ed25519.secretKey);
  if (suite === 'S1') return {record: rec, signatures: [{suite, kid: rec.kid, sig: b64u(edSig)}]};
  if (!keys.mldsa65) refuse('keys', 'L1 needs both an Ed25519 and an ML-DSA-65 key');
  // ML-DSA signing is HEDGED (library default, fresh randomness): signatures differ between calls and verification never depends on it.
  const mlSig = ml_dsa65.sign(body, keys.mldsa65.secretKey, {context: mldsaContext(suite, rec.type)});
  return {record: rec, signatures: [{suite, kid: rec.kid, sig: {ed25519: b64u(edSig), mldsa65: b64u(mlSig)}}]};
});
// A countersignature: another key signs the same record. Same suite as the record, signed by `kid`; the record (and its identity) is unchanged.
export const countersign = guard((signed, keys, kid) => {
  if (!isName(kid)) refuse('kid'); const {rec, body} = snapshot(signed.record); const suite = rec.suite;
  const edSig = ed25519.sign(cat(domain(suite, rec.type), body), keys.ed25519.secretKey);
  const sig = suite === 'S1' ? b64u(edSig) : {ed25519: b64u(edSig), mldsa65: b64u(ml_dsa65.sign(body, keys.mldsa65.secretKey, {context: mldsaContext(suite, rec.type)}))};
  return {record: signed.record, signatures: [...signed.signatures, {suite, kid, sig}]};
});

// The vendored verifiers return false for a signature that does not verify. They do not throw for inputs that passed the length and admission checks, so a
// throw here is a bug or a hostile object: it is NOT a "bad signature" and fails closed as ProfileError('internal') (a key object that checkPublicKey accepts
// and the library then rejects cannot be built from plain bytes; check.mjs builds one with a Proxy to prove the path).
const safeEd = (sig, msg, pk) => { try { return ed25519.verify(sig, msg, pk, {zip215: false}); } catch { refuse('internal', 'Ed25519 verification could not run'); } };   // RFC 8032 strict
// Raw strict Ed25519 verification of (sig, msg, pk) with the profile's admission check on pk: used by verify() and by the published edge-case vectors.
export const verifyEd25519 = guard((sig, msg, pk) => { checkPublicKey('S1', {ed25519: pk}); return isBytes(sig, SIZES.ed25519.signature) && isBytes(msg) && safeEd(sig, msg, pk); });
const safeMl = (sig, msg, pk, context) => { try { return ml_dsa65.verify(sig, msg, pk, {context}); } catch { refuse('internal', 'ML-DSA verification could not run'); } };
function verifyEntry(e, rec, body, keyOf) {
  if (e === null || typeof e !== 'object' || Array.isArray(e) || Object.keys(e).sort().join(',') !== 'kid,sig,suite' || typeof e.suite !== 'string' || !isName(e.kid)) refuse('shape', 'signature entry');
  const pk = keyOf(e.kid, e.suite); if (!pk) refuse('unknown-key', e.kid); checkPublicKey(e.suite, pk);
  if (e.suite === 'S1') {
    if (typeof e.sig !== 'string') refuse('shape', 'S1 sig must be a string');
    if (!safeEd(unb64u(e.sig, SIZES.ed25519.signature), cat(domain('S1', rec.type), body), pk.ed25519)) refuse('bad-signature', e.kid);
  } else {
    if (e.sig === null || typeof e.sig !== 'object' || Object.keys(e.sig).sort().join(',') !== 'ed25519,mldsa65') refuse('missing-component', 'L1 needs both signature components');
    const s1 = unb64u(e.sig.ed25519, SIZES.ed25519.signature), s2 = unb64u(e.sig.mldsa65, SIZES.mldsa65.signature);
    const okEd = safeEd(s1, cat(domain('L1', rec.type), body), pk.ed25519), okMl = safeMl(s2, body, pk.mldsa65, mldsaContext('L1', rec.type));   // both computed, then AND
    if (!(okEd && okMl)) refuse('bad-signature', e.kid);     // never says which component failed
  }
}
// verify(signed, {accepted, keyOf, now, skew, lOnlyTypes}). `accepted`: THIS verifier's own list of suites. `keyOf(kid, suite)` returns {ed25519, mldsa65?}
// public keys (Uint8Arrays) or null. `now` (integer seconds, required) and `skew` (integer 0..300 seconds, default 0). `lOnlyTypes`: extra types this
// verifier also treats as L1-only (it can add to L1_ONLY_TYPES, never remove). Returns {ok:true, id, suite, issuer, countersigners, rejected} or throws ProfileError.
// A record is accepted on the ISSUER's signature alone; countersigners are those that verified; `rejected` lists {kid, code} of entries that did not count.
export const verify = guard((signed, {accepted, keyOf, now, skew = 0, lOnlyTypes = []} = {}) => {
  if (signed === null || typeof signed !== 'object' || Array.isArray(signed)) refuse('shape');
  const members = Object.keys(signed).sort().join(','); if (members !== 'record,signatures') refuse('shape', `unexpected members ${members}`);
  if (!Array.isArray(accepted) || !accepted.length) refuse('policy', 'the verifier must state its accepted suites'); if (typeof keyOf !== 'function') refuse('policy', 'keyOf must be given');
  if (!Number.isSafeInteger(now) || now < 0) refuse('policy', 'now must be given (integer seconds)'); if (!Number.isSafeInteger(skew) || skew < 0 || skew > LIMITS.maxSkew) refuse('policy', `skew must be an integer from 0 to ${LIMITS.maxSkew}`);
  const sigs = signed.signatures; if (!Array.isArray(sigs) || !sigs.length) refuse('shape', 'signatures must be a non-empty array'); const count = sigs.length; if (count > LIMITS.maxSignatures) refuse('too-many-signatures', `at most ${LIMITS.maxSignatures}`);
  // Every entry is read ONCE into plain parsed data (an accessor, a hole or a non-JSON value becomes null, which never counts), like the record: a hostile object cannot answer differently at the second read.
  const signatures = []; for (let i = 0; i < count; i++) { const d = Object.getOwnPropertyDescriptor(sigs, i); let c = null; if (d && 'value' in d) { try { c = JSON.parse(canon(d.value, 2)); } catch { c = null; } } signatures.push(c); }
  const {rec, body} = snapshot(signed.record);
  if (!accepted.includes(rec.suite)) refuse('suite-refused', `suite ${rec.suite} is not on this verifier's list`);
  if (minSuite(rec.type, lOnlyTypes) === 'L1' && rec.suite !== 'L1') refuse('suite-too-weak', `${rec.type} needs L1`);
  if (now + skew < rec.created) refuse('not-yet-valid'); if (now - skew >= rec.expires) refuse('expired');
  const seen = new Set(); for (const e of signatures) if (e !== null && typeof e === 'object' && !Array.isArray(e) && typeof e.suite === 'string' && typeof e.kid === 'string') { const k = JSON.stringify([e.suite, e.kid]); if (seen.has(k)) refuse('duplicate-signature', e.kid); seen.add(k); }
  let issuer = false; const countersigners = [], rejected = [];
  for (const e of signatures) {
    const isIssuer = e !== null && typeof e === 'object' && !Array.isArray(e) && e.kid === rec.kid && e.suite === rec.suite;
    if (isIssuer) { verifyEntry(e, rec, body, keyOf); issuer = true; continue; }
    if (e === null || typeof e !== 'object' || e.suite !== rec.suite || !accepted.includes(e.suite)) { rejected.push({kid: typeof e?.kid === 'string' ? e.kid : null, code: 'ignored'}); continue; }
    try { verifyEntry(e, rec, body, keyOf); countersigners.push(e.kid); } catch (err) { rejected.push({kid: e.kid, code: err instanceof ProfileError ? err.code : 'internal'}); }
  }
  if (!issuer) refuse('no-issuer-signature', `no entry of suite ${rec.suite} from the record's own kid`);
  return {ok: true, id: recordId(rec), suite: rec.suite, issuer: rec.kid, countersigners, rejected};
});
// Text in, result out: parseSigned is the only door for text.
export const verifyText = (text, opts) => verify(parseSigned(text), opts);

// ---- profile K1: sealing -------------------------------------------------------------------------------------------------------------------
// envelope = {suite:'K1', rkid, enc, ct}. One X-Wing encapsulation per envelope; HKDF-SHA-256 derives a 32-byte AES-256-GCM key and a 12-byte nonce from
// the shared secret, so the nonce is unique because the shared secret is fresh; there is no nonce input. ANONYMOUS sealing: anyone with the recipient public key
// can create an envelope, so K1 gives confidentiality and integrity but NO sender authenticity and NO replay protection (sign inside, or sign the envelope).
// AAD = label + canonical({suite, rkid}) + 0 + u32(len context) + context + u32(len aad) + aad. `context` (the purpose) is REQUIRED and non-empty.
const u32 = n => new Uint8Array([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]);
export const k1Aad = guard((rkid, context, callerAad = new Uint8Array(0)) => {
  if (!isName(context)) refuse('context', 'a non-empty context is required: letters, digits and . _ : / - (up to 128)'); if (!isBytes(callerAad)) refuse('shape', 'aad must be bytes');
  const c = te.encode(context); return cat(te.encode('cosmoshot/K1/v2/aad\0'), canonicalBytes({suite: 'K1', rkid}), new Uint8Array([0]), u32(c.length), c, u32(callerAad.length), callerAad);
});
export const k1Derive = guard((sharedSecret, rkid) => { if (!isBytes(sharedSecret, 32) || !isName(rkid)) refuse('shape', 'shared secret and recipient id'); const okm = hkdf(sha256, sharedSecret, undefined, te.encode('cosmoshot/K1/v2/aead\0' + rkid), SIZES.aes256gcm.key + SIZES.aes256gcm.nonce); return {key: okm.slice(0, 32), nonce: okm.slice(32)}; });
export const seal = guard((plaintext, recipient, {context, aad} = {}) => {
  if (!isBytes(plaintext)) refuse('shape', 'plaintext must be bytes'); if (plaintext.length > LIMITS.maxSeal) refuse('too-large', 'K1 seals at most 1 MiB per envelope');
  if (!recipient || !isName(recipient.kid) || !isBytes(recipient.publicKey, SIZES.xwing.publicKey)) refuse('keys', 'recipient needs kid and a 1216-byte X-Wing public key');
  const ad = k1Aad(recipient.kid, context, aad);
  let enc; try { enc = xwing.encapsulate(recipient.publicKey); } catch { refuse('keys', 'recipient public key refused (not reduced, or a low-order X25519 half)'); }
  const {cipherText, sharedSecret} = enc; const {key, nonce} = k1Derive(sharedSecret, recipient.kid);
  return {suite: 'K1', rkid: recipient.kid, enc: b64u(cipherText), ct: b64u(gcm(key, nonce, ad).encrypt(plaintext))};
});
export const open = guard((envelope, recipient, {accepted, context, aad} = {}) => {
  if (envelope === null || typeof envelope !== 'object' || Object.keys(envelope).sort().join(',') !== 'ct,enc,rkid,suite') refuse('shape', 'envelope members');
  if (!Array.isArray(accepted) || !accepted.includes(envelope.suite)) refuse('suite-refused', String(envelope.suite)); if (envelope.suite !== 'K1') refuse('suite-refused', 'not a sealing suite');
  if (!recipient || envelope.rkid !== recipient.kid) refuse('wrong-recipient', String(envelope.rkid));
  if (!isBytes(recipient.secretKey, SIZES.xwing.secretKey)) refuse('keys', 'recipient secret key'); const ad = k1Aad(envelope.rkid, context, aad);
  const enc = unb64u(envelope.enc, SIZES.xwing.cipherText), ct = unb64u(envelope.ct); if (ct.length < SIZES.aes256gcm.tag || ct.length > LIMITS.maxSeal + SIZES.aes256gcm.tag) refuse('length', 'ciphertext');
  try { const {key, nonce} = k1Derive(xwing.decapsulate(enc, recipient.secretKey), envelope.rkid); return gcm(key, nonce, ad).decrypt(ct); } catch { refuse('open-failed', 'authentication failed'); }
});
