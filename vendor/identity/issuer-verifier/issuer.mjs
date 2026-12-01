// Issuer security contract and verifier package, draft 0.1.0-draft.1 (T1607). PROVISIONAL and platform-owned; not a Cyberplanetary standard. Licence: AGPL-3.0-only.
// Pure and stateless: no clock, no randomness, no network, no storage, no host access. The caller passes `now` (integer seconds). Every record is a SIGNED RECORD of
// the programme cryptography profile (./profile/profile.mjs, vendored unmodified); this file adds the record bodies, their rules and the pure functions around them.
// Every verify* function returns {ok:true, ...} or {ok:false, code, message} and never throws. Every entry point bounds sizes first (LIMITS).
import * as P from './profile/profile.mjs';
import {hmac} from './profile/vendor/node_modules/@noble/hashes/hmac.js';
import {sha256} from './profile/vendor/node_modules/@noble/hashes/sha2.js';

export const CONTRACT = 'cosmoshot/issuer/0.1.0-draft.1';
export const PROFILE = P.CONTRACT;
export {P as profile};
export const TYPES = Object.freeze({
  assertion: 'cosmoshot/session-assertion', keySet: 'cosmoshot/key-set', discovery: 'cosmoshot/discovery', succession: 'cosmoshot/key-succession',
  revocation: 'cosmoshot/key-revocation', binding: 'cosmoshot/binding-log-entry', link: 'cosmoshot/link', endorsement: 'cosmoshot/endorsement', attestation: 'cosmoshot/attestation'});
// The limits every entry point enforces before it looks at anything else (CONTRACT.md section 12). The profile adds its own (record 256 KiB, text 512 KiB, 8 signatures).
export const LIMITS = Object.freeze({
  string: 256, name: 64, scopes: 32, keys: 32, endpoints: 16, url: 512, trustIssuers: 256, rootKeys: 8, revocations: 1024, assurance: 16, logEntries: 10000, approval: 4096,
  assertionSeconds: 3600, keyProofSeconds: 300});
export const KINDS = Object.freeze(['person', 'software-agent', 'organization']);
export const PURPOSES = Object.freeze(['sign', 'encrypt']);
export const HUNDRED_YEARS = 100 * 365 * 24 * 3600;

class Refuse extends Error { constructor(code, message = '') { super(message || code); this.code = code; } }
const refuse = (code, message) => { throw new Refuse(code, message); };
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const isInt = v => Number.isSafeInteger(v) && v >= 0;
const str = (v, max = LIMITS.string) => typeof v === 'string' && v.length >= 1 && v.length <= max && v.isWellFormed() && !/[\u0000-\u001f\u007f]/.test(v);
const ID = /^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$/;                   // opaque identifiers: subject ids, owner claims, client ids, key ids, record ids
const WORD = /^[a-z][a-z0-9._:-]{0,63}$/;                             // scopes, assurance types, actions, claims
const ISSUER = /^[A-Za-z0-9][A-Za-z0-9._~:\/-]{0,255}$/;              // an issuer or subject identifier (our own is the https origin)
const DIGEST = /^sha256:[0-9a-f]{64}$/;
const HTTPS = /^https:\/\/[A-Za-z0-9.-]+(:[0-9]{1,5})?(\/[A-Za-z0-9._~%!$&'()*+,;=:@\/-]*)?$/;
const exact = (o, required, optional = []) => { if (!isObj(o)) refuse('bad-record', 'record must be an object'); for (const k of required) if (!(k in o)) refuse('bad-record', `missing ${k}`);
  for (const k of Object.keys(o)) if (!required.includes(k) && !optional.includes(k) && !['type', 'suite', 'kid', 'created', 'expires'].includes(k)) refuse('unknown-field', k); };
const need = (cond, code, message) => { if (!cond) refuse(code, message); };
// A hostile object is read ONCE into plain canonical data: what is checked is exactly what is signed.
const snap = v => { try { return JSON.parse(P.canonical(v)); } catch { throw new Refuse('unreadable', 'not plain JSON data'); } };
const envelope = signed => { if (typeof signed === 'string') { try { return P.parseSigned(signed); } catch (e) { throw new Refuse(e.code || 'unreadable', 'signed text refused'); } } need(isObj(signed), 'bad-record', 'a signed record is {record, signatures}'); const rec = signed.record, sigs = signed.signatures;   // each member read once
  need(isObj(rec) && Array.isArray(sigs), 'bad-record', 'a signed record is {record, signatures}'); return {record: snap(rec), signatures: snap(sigs)}; };
const run = f => { try { return f(); } catch (e) { if (e instanceof Refuse) return {ok: false, code: e.code, message: e.message}; if (e instanceof P.ProfileError) return {ok: false, code: e.code, message: e.message}; return {ok: false, code: 'unreadable', message: 'the input could not be read'}; } };
// Results that came out of a verify* function here are remembered, so a later function can require "a VERIFIED key set" and not just an object that looks like one.
const verified = new WeakSet(); const brand = o => { Object.freeze(o); verified.add(o); return o; };
const mustBe = (r, what) => need(isObj(r) && verified.has(r), 'not-verified', `${what} must be the result of its verify function`);

// ---- keys ----------------------------------------------------------------------------------------------------------------------------------------
// Public keys travel as {ed25519, mldsa65?} (S1/L1) or {xwing} (K1), each base64url. A trust-list root key is flat: {kid, ed25519, mldsa65}.
function decodeKey(pk, suite) {
  need(isObj(pk), 'bad-key', 'public key'); const out = {};
  if (suite === 'K1') { exact0(pk, ['xwing']); out.xwing = P.unb64u(pk.xwing, P.SIZES.xwing.publicKey); return out; }
  exact0(pk, suite === 'L1' ? ['ed25519', 'mldsa65'] : ['ed25519']); out.ed25519 = P.unb64u(pk.ed25519, 32); if (suite === 'L1') out.mldsa65 = P.unb64u(pk.mldsa65, P.SIZES.mldsa65.publicKey);
  P.checkPublicKey(suite, out); return out; }
const exact0 = (o, keys) => { need(Object.keys(o).sort().join(',') === [...keys].sort().join(','), 'bad-key', 'public key members'); };
export const keyFingerprint = pk => { const k = P.unb64u(pk, 32); P.checkPublicKey('S1', {ed25519: k}); return 'ed25519:' + P.b64u(sha256(k)); };
const rootSigners = rootKeys => { need(Array.isArray(rootKeys) && rootKeys.length >= 1 && rootKeys.length <= LIMITS.rootKeys, 'bad-trust', 'rootKeys'); const seen = new Set();
  return rootKeys.map(r => { need(isObj(r) && ID.test(r.kid) && !seen.has(r.kid), 'bad-trust', 'root key'); seen.add(r.kid); return {kid: r.kid, suite: 'L1', publicKey: {ed25519: r.ed25519, mldsa65: r.mldsa65}}; }); };
// `signers` are what a verifier accepts as signing keys: root keys of a trust-list entry, or the 'sign' keys of a VERIFIED key set.
export const signersFromRoots = rootKeys => rootSigners(rootKeys);
export const signersFromKeySet = ks => { mustBe(ks, 'keySet'); return ks.keys.filter(k => k.purpose === 'sign').map(k => ({kid: k.id, suite: k.suite, publicKey: k.publicKey, created: k.created, expires: k.expires, status: k.status})); };
export const rootsOf = (trust, issuer) => { need(isObj(trust) && isObj(trust.issuers) && Object.keys(trust.issuers).length <= LIMITS.trustIssuers, 'bad-trust', 'trust list'); const e = Object.hasOwn(trust.issuers, issuer) ? trust.issuers[issuer] : null;
  need(isObj(e), 'untrusted-issuer', 'the issuer is not on this verifier\'s trust list'); return e.rootKeys; };
// keyOf for the profile: the signer must exist for the suite, be inside its own validity window at the record's creation, not be revoked, and not be revoked by a verified revocation.
function keyOf(signers, rec, revocations) {
  return (kid, suite) => { const s = signers.find(x => x.kid === kid); if (!s) return null;
    if (s.status === 'revoked') return null; if (isInt(s.created) && rec.created < s.created) return null; if (isInt(s.expires) && rec.created >= s.expires) return null;
    for (const r of revocations) if (r.target === kid && rec.created >= r.at) return null;
    try { return suite === 'S1' ? {ed25519: P.unb64u(s.publicKey.ed25519, 32)} : decodeKey(s.publicKey, 'L1'); } catch { return null; } }; }
const revs = list => { if (list === undefined) return []; need(Array.isArray(list) && list.length <= LIMITS.revocations, 'bad-policy', 'revocations'); return list.map(r => { need(isObj(r) && verified.has(r) && r.type === 'key-revocation', 'not-verified', 'revocations must be results of verifyRevocation'); return {target: r.target, at: r.at}; }); };
// The one place the profile is called: the record must be of `type`, the issuer's signature must verify with `signers`, and the suite must be accepted.
function check(signed, type, suite, {signers, now, skew = 0, accepted, revocations}) {
  const env = envelope(signed); need(env.record.type === type, 'wrong-type', `expected ${type}`); need(env.record.suite === suite, 'suite-too-weak', `${type} needs ${suite}`);
  need(Array.isArray(signers) && signers.length >= 1, 'bad-policy', 'signers');
  const res = P.verify(env, {accepted: accepted ?? [suite], keyOf: keyOf(signers, env.record, revs(revocations)), now, skew}); return {rec: env.record, res}; }

// ---- key set --------------------------------------------------------------------------------------------------------------------------------------
// {type 'cosmoshot/key-set', suite 'L1', kid (a root key id), created, expires, subject, version, keys: [{id, purpose, suite, status, created, expires, publicKey}]}
export const verifyKeySet = (signed, {rootKeys, now, skew} = {}) => run(() => {
  const env = envelope(signed); const r = env.record; exact(r, ['subject', 'version', 'keys']); need(ISSUER.test(r.subject), 'bad-record', 'subject'); need(Number.isSafeInteger(r.version) && r.version >= 1, 'bad-record', 'version');
  need(Array.isArray(r.keys) && r.keys.length >= 1 && r.keys.length <= LIMITS.keys, 'bad-record', 'keys'); const ids = new Set(); const keys = [];
  for (const k of r.keys) { exact0o(k, ['id', 'purpose', 'suite', 'status', 'created', 'expires', 'publicKey']); need(ID.test(k.id) && !ids.has(k.id), 'bad-record', 'key id'); ids.add(k.id);
    need(PURPOSES.includes(k.purpose), 'bad-record', 'purpose'); need(['active', 'superseded', 'revoked'].includes(k.status), 'bad-record', 'status'); need(isInt(k.created) && isInt(k.expires) && k.expires > k.created, 'bad-record', 'key window');
    need(k.purpose === 'sign' ? (k.suite === 'S1' || k.suite === 'L1') : k.suite === 'K1', 'bad-record', 'a key serves one purpose with its own suite'); decodeKey(k.publicKey, k.suite); keys.push({id: k.id, purpose: k.purpose, suite: k.suite, status: k.status, created: k.created, expires: k.expires, publicKey: k.publicKey}); }
  const {res} = check(signed, TYPES.keySet, 'L1', {signers: rootSigners(rootKeys), now, skew});
  return brand({ok: true, id: res.id, subject: r.subject, version: r.version, keys, signedBy: r.kid, countersigners: res.countersigners}); });
const exact0o = (o, keys) => { need(isObj(o) && Object.keys(o).sort().join(',') === [...keys].sort().join(','), 'bad-record', 'unexpected members'); };

// ---- discovery document -----------------------------------------------------------------------------------------------------------------------
// {type 'cosmoshot/discovery', suite 'L1', ..., subject, endpoints {name: https url}, keySetId, keySetVersion, suites [..]}
export const verifyDiscovery = (signed, {rootKeys, now, skew, keySet} = {}) => run(() => {
  const env = envelope(signed); const r = env.record; exact(r, ['subject', 'endpoints', 'keySetId', 'keySetVersion', 'suites']); need(ISSUER.test(r.subject), 'bad-record', 'subject');
  need(isObj(r.endpoints) && Object.keys(r.endpoints).length >= 1 && Object.keys(r.endpoints).length <= LIMITS.endpoints, 'bad-record', 'endpoints');
  for (const [n, u] of Object.entries(r.endpoints)) { need(WORD.test(n), 'bad-record', 'endpoint name'); need(typeof u === 'string' && u.length <= LIMITS.url && HTTPS.test(u), 'bad-record', 'endpoint must be an https url'); }
  need(DIGEST.test(r.keySetId), 'bad-record', 'keySetId'); need(Number.isSafeInteger(r.keySetVersion) && r.keySetVersion >= 1, 'bad-record', 'keySetVersion');
  need(Array.isArray(r.suites) && r.suites.length >= 1 && r.suites.length <= 4 && r.suites.every(s => ['S1', 'L1', 'K1'].includes(s)) && new Set(r.suites).size === r.suites.length, 'bad-record', 'suites');
  if (keySet !== undefined) { mustBe(keySet, 'keySet'); need(keySet.id === r.keySetId && keySet.version === r.keySetVersion && keySet.subject === r.subject, 'key-set-mismatch', 'the discovery document names a different key set'); }
  const {res} = check(signed, TYPES.discovery, 'L1', {signers: rootSigners(rootKeys), now, skew});
  return brand({ok: true, id: res.id, subject: r.subject, endpoints: r.endpoints, keySetId: r.keySetId, keySetVersion: r.keySetVersion, suites: r.suites}); });

// ---- succession and revocation ------------------------------------------------------------------------------------------------------------
// succession: {type 'cosmoshot/key-succession', suite 'L1', kid = the OLD key, subject, new (key id), newKey (public key, suite L1), join (boolean)}, signed by the old key.
export const verifySuccession = (signed, {signers, now, skew} = {}) => run(() => {
  const r = envelope(signed).record; exact(r, ['subject', 'new', 'newKey', 'join']); need(ISSUER.test(r.subject) && ID.test(r.new) && r.new !== r.kid && typeof r.join === 'boolean', 'bad-record', 'succession fields'); decodeKey(r.newKey, 'L1');
  const {res} = check(signed, TYPES.succession, 'L1', {signers, now, skew}); return brand({ok: true, id: res.id, type: 'key-succession', subject: r.subject, old: r.kid, new: r.new, newKey: r.newKey, join: r.join}); });
// The trust entry after a verified succession: the new key replaces the old one, or joins it (a new key family added to the old).
export const applySuccession = (rootKeys, s) => { mustBe(s, 'succession'); need(Array.isArray(rootKeys) && rootKeys.some(k => k.kid === s.old), 'unknown-key', 'the old key is not a root key here');
  const added = {kid: s.new, ed25519: s.newKey.ed25519, mldsa65: s.newKey.mldsa65}; const kept = s.join ? rootKeys : rootKeys.filter(k => k.kid !== s.old); need(kept.length + 1 <= LIMITS.rootKeys && !kept.some(k => k.kid === s.new), 'bad-trust', 'root keys'); return [...kept, added]; };
// revocation: {type 'cosmoshot/key-revocation', suite 'L1', kid (the revoking key: the key itself or a root key), subject, target (a key id), at (effective from, seconds)}.
// A record the target key signed with `created` before `at` stays valid; one created at or after `at` is refused.
export const verifyRevocation = (signed, {signers, now, skew} = {}) => run(() => {
  const r = envelope(signed).record; exact(r, ['subject', 'target', 'at']); need(ISSUER.test(r.subject) && ID.test(r.target) && isInt(r.at), 'bad-record', 'revocation fields');
  const {res} = check(signed, TYPES.revocation, 'L1', {signers, now, skew}); return brand({ok: true, id: res.id, type: 'key-revocation', subject: r.subject, target: r.target, at: r.at, by: r.kid}); });

// ---- the assertion --------------------------------------------------------------------------------------------------------------------------------
// {type 'cosmoshot/session-assertion', suite 'S1', kid (an issuer 'sign' key), created, expires, iss, sub (per-application subject id), aud (the client/audience), scopes,
//  jti, kind?, owner? (owner claim), onBehalfOf? (principal's per-application id), name? (plain text), assurance? (types present, never evidence), nonce?}
// There is no member for a raw account id, a payment, a permission or an app name; an unknown member is refused.
export const verifyAssertion = (signed, {keySet, revocations, audience, now, skew, accepted = ['S1'], requireOwner = true} = {}) => run(() => {
  mustBe(keySet, 'keySet'); const r = envelope(signed).record;
  exact(r, ['iss', 'sub', 'aud', 'scopes', 'jti'], ['kind', 'owner', 'onBehalfOf', 'name', 'assurance', 'nonce']);
  need(r.iss === keySet.subject, 'wrong-issuer', 'the assertion names another issuer than the key set'); need(ID.test(r.sub) && ID.test(r.aud) && ID.test(r.jti), 'bad-record', 'sub, aud and jti are opaque ids');
  need(str(audience, 128) && r.aud === audience, 'wrong-audience', 'the assertion is for another audience');
  need(Array.isArray(r.scopes) && r.scopes.length >= 1 && r.scopes.length <= LIMITS.scopes && r.scopes.every(s => WORD.test(s)) && new Set(r.scopes).size === r.scopes.length, 'bad-record', 'scopes');
  need(r.expires - r.created <= LIMITS.assertionSeconds, 'bad-lifetime', `an assertion lives ${LIMITS.assertionSeconds} seconds or less`);
  if ('kind' in r) need(KINDS.includes(r.kind), 'bad-record', 'kind');
  if ('owner' in r) { need(r.kind === 'software-agent' && ID.test(r.owner), 'bad-record', 'only a software agent has an owner claim'); }
  if ('onBehalfOf' in r) { need(r.kind === 'software-agent' && ID.test(r.onBehalfOf) && 'owner' in r, 'bad-record', 'onBehalfOf needs an owned software agent'); }
  if (r.kind === 'software-agent' && requireOwner) need('owner' in r, 'unowned-agent', 'an agent assertion without an owner claim is refused');
  if ('name' in r) need(str(r.name, LIMITS.name), 'bad-record', 'name is plain text of 1 to 64 characters');
  if ('assurance' in r) need(Array.isArray(r.assurance) && r.assurance.length <= LIMITS.assurance && r.assurance.every(s => WORD.test(s)) && new Set(r.assurance).size === r.assurance.length, 'bad-record', 'assurance lists types only');
  if ('nonce' in r) need(ID.test(r.nonce), 'bad-record', 'nonce');
  const {res} = check(signed, TYPES.assertion, 'S1', {signers: signersFromKeySet(keySet), now, skew, accepted, revocations});
  return brand({ok: true, id: res.id, issuer: r.iss, subject: r.sub, audience: r.aud, scopes: r.scopes, jti: r.jti, expires: r.expires, kind: r.kind ?? null, owner: r.owner ?? null, onBehalfOf: r.onBehalfOf ?? null,
    name: r.name ?? null, assurance: r.assurance ?? [], nonce: r.nonce ?? null}); });

// ---- per-application ids, owner claims and the one audited owner-resolution function ------------------------------------------------------
// id = prefix + key version + '.' + base64url(HMAC-SHA-256(secret, "cosmoshot/id/v1\0" purpose "\0" clientId "\0" accountId)); prefix p (subject) or o (owner claim).
// The server secret is versioned so it can rotate: old ids keep resolving through the subject_ids table. The raw account id is never in an id.
export const deriveId = (purpose, secret, version, clientId, accountId) => { need(purpose === 'subject' || purpose === 'owner', 'bad-policy', 'purpose'); need(secret instanceof Uint8Array && secret.length === 32, 'bad-policy', 'secret must be 32 bytes');
  need(Number.isSafeInteger(version) && version >= 1 && version < 1e6 && ID.test(clientId) && str(accountId, 128), 'bad-policy', 'version, client and account'); const te = new TextEncoder();
  return `${purpose === 'owner' ? 'o' : 'p'}${version}.${P.b64u(hmac(sha256, secret, te.encode(`cosmoshot/id/v1\0${purpose}\0${clientId}\0${accountId}`)))}`; };
// resolveOwner(claim, {clientId, lookup, audit, now, actor}). ISSUER-INTERNAL: never reachable from an app. lookup(clientId, claim) returns an account id or null; audit(entry) must
// succeed BEFORE anything is returned (a failing audit sink means no answer). The audit entry holds hashes, never the claim or the account in the clear. No access policy is set yet.
export const resolveOwner = (claim, {clientId, lookup, audit, now, actor} = {}) => run(() => {
  need(typeof lookup === 'function' && typeof audit === 'function', 'bad-policy', 'lookup and audit are both required'); need(typeof claim === 'string' && /^o[1-9][0-9]{0,5}\.[A-Za-z0-9_-]{43}$/.test(claim) && ID.test(clientId) && isInt(now) && str(actor, 64), 'bad-claim', 'claim, client, now and actor');
  const account = lookup(clientId, claim); need(account === null || str(account, 128), 'bad-lookup', 'lookup must return an account id or null'); const hex = b => [...b].map(x => x.toString(16).padStart(2, '0')).join(''); const te = new TextEncoder();
  const entry = {at: now, action: 'owner-resolution', actor, clientId, subjectRef: hex(sha256(te.encode(claim))).slice(0, 32), detail: {found: account !== null, accountRef: account === null ? null : hex(sha256(te.encode(account))).slice(0, 16)}};
  try { audit(entry); } catch { throw new Refuse('audit-failed', 'the audit entry could not be written; no answer is given'); }
  return account === null ? {ok: false, code: 'unknown-owner', message: 'no account for this owner claim'} : {ok: true, account}; });

// ---- the ownership binding log ----------------------------------------------------------------------------------------------------------------------
// entry: {type 'cosmoshot/binding-log-entry', suite 'L1', kid (issuer key), created, expires (created + 100 years), seq, prev ('genesis' or the previous entry's id), action,
//  agent {kid, key}, owner (the issuer's internal account reference), scopes, validUntil (seconds or null), approval (the owner's passkey assertion AS GIVEN), retention {until, policy},
//  and for a transfer also to (the new owner reference) and toApproval}. action: bind | revoke | transfer. Nothing is edited; every change is a further entry.
const approvalOk = a => isObj(a) && Object.keys(a).sort().join(',') === 'authenticatorData,clientDataJSON,credentialId,signature' && Object.values(a).every(v => typeof v === 'string' && v.length >= 1 && v.length <= LIMITS.approval && /^[A-Za-z0-9_-]+$/.test(v));
function entryBody(r) {
  exact(r, ['seq', 'prev', 'action', 'agent', 'owner', 'scopes', 'validUntil', 'approval', 'retention'], ['to', 'toApproval']); need(Number.isSafeInteger(r.seq) && r.seq >= 1, 'bad-record', 'seq');
  need(r.prev === 'genesis' || DIGEST.test(r.prev), 'bad-record', 'prev'); need(['bind', 'revoke', 'transfer'].includes(r.action), 'bad-record', 'action');
  need(isObj(r.agent) && Object.keys(r.agent).sort().join(',') === 'key,kid' && ID.test(r.agent.kid), 'bad-record', 'agent'); P.unb64u(r.agent.key, 32); P.checkPublicKey('S1', {ed25519: P.unb64u(r.agent.key, 32)});
  need(ID.test(r.owner), 'bad-record', 'owner reference'); need(Array.isArray(r.scopes) && r.scopes.length <= LIMITS.scopes && r.scopes.every(s => WORD.test(s)), 'bad-record', 'scopes');
  need(r.validUntil === null || isInt(r.validUntil), 'bad-record', 'validUntil'); need(approvalOk(r.approval), 'bad-record', 'the owner\'s approval is required, as given');
  need(isObj(r.retention) && Object.keys(r.retention).sort().join(',') === 'policy,until' && (r.retention.until === null || isInt(r.retention.until)) && r.retention.policy === null, 'bad-record', 'retention fields exist and no policy is set');
  if (r.action === 'transfer') { need(ID.test(r.to) && r.to !== r.owner && approvalOk(r.toApproval), 'bad-record', 'a transfer needs both owners to sign'); } else need(!('to' in r) && !('toApproval' in r), 'bad-record', 'to is for transfers'); }
export const verifyBindingEntry = (signed, {signers, prevId, seq, skew} = {}) => run(() => {
  const r = envelope(signed).record; entryBody(r); need(r.seq === seq, 'seq-mismatch', `expected seq ${seq}`); need(r.prev === (prevId ?? 'genesis'), 'chain-broken', 'prev is not the previous entry');
  need(r.expires === r.created + HUNDRED_YEARS, 'bad-record', 'a log entry expires 100 years after it is created');
  // An entry is checked as of the moment it was made: a key that was valid then stays valid for history.
  const {res} = check(signed, TYPES.binding, 'L1', {signers, now: r.created, skew}); return brand({ok: true, id: res.id, seq: r.seq, action: r.action, agent: r.agent.kid, owner: r.owner, created: r.created}); });
// The next entry's fixed members from the head: {seq, prev}. The issuer fills the rest, signs with P.sign, and inserts into binding_log (the database enforces seq and prev).
export const nextBindingFields = head => { if (head === null || head === undefined) return {seq: 1, prev: 'genesis'}; need(isObj(head) && Number.isSafeInteger(head.seq) && head.seq >= 1 && DIGEST.test(head.id), 'bad-head', 'head is {seq, id}'); return {seq: head.seq + 1, prev: head.id}; };
// Verify a whole log and derive the current state: agent kid -> {owner, scopes, validUntil, status, since, seq}. Refuses a gap, a wrong prev, a bad signature and an impossible action.
export const verifyBindingLog = (entries, {signers, skew} = {}) => run(() => {
  need(Array.isArray(entries) && entries.length <= LIMITS.logEntries, 'too-many', `at most ${LIMITS.logEntries} entries per call`); let prev = null, last = 0; const state = new Map(); let checkpoint = null;
  for (const [i, e] of entries.entries()) { const v = verifyBindingEntry(e, {signers, prevId: prev, seq: i + 1, skew}); if (!v.ok) return {ok: false, code: v.code, message: `entry ${i + 1}: ${v.message}`, at: i + 1};
    need(v.created >= last, 'time-went-back', `entry ${i + 1}`); last = v.created; const r = envelope(e).record; const cur = state.get(r.agent.kid);
    if (r.action === 'bind') { need(!cur || cur.status === 'revoked', 'already-bound', r.agent.kid); need(!cur || cur.key === r.agent.key, 'key-changed', r.agent.kid); state.set(r.agent.kid, {key: r.agent.key, owner: r.owner, scopes: r.scopes, validUntil: r.validUntil, status: 'active', since: r.created, seq: r.seq}); }
    else { need(cur && cur.status === 'active', 'not-bound', r.agent.kid); need(cur.owner === r.owner, 'wrong-owner', r.agent.kid);
      if (r.action === 'revoke') state.set(r.agent.kid, {...cur, status: 'revoked', since: r.created, seq: r.seq}); else state.set(r.agent.kid, {...cur, owner: r.to, since: r.created, seq: r.seq}); }
    prev = v.id; checkpoint = {seq: v.seq, id: v.id}; }
  return {ok: true, count: entries.length, checkpoint, state: Object.fromEntries(state)}; });
// Who answers for an agent at `now`: the owner reference while the binding is active and unexpired; otherwise null.
export const ownerAt = (state, agentKid, now) => { const s = isObj(state) && Object.hasOwn(state, agentKid) ? state[agentKid] : null; return s && s.status === 'active' && (s.validUntil === null || now < s.validUntil) ? s.owner : null; };

// ---- link record, endorsement and attestation -----------------------------------------------------------------------------------------
// link: {type 'cosmoshot/link', suite 'L1', kid (the person's own signing key), local {issuer, subject}, remote {issuer, subject}}: "these two identifiers are the same person",
// a claim the person signs. It proves a key signed a statement; it does not prove personhood, authorise a move, or carry permissions. Apps never assume identifiers are equal without it.
const pair = p => { need(isObj(p) && Object.keys(p).sort().join(',') === 'issuer,subject' && ISSUER.test(p.issuer) && ID.test(p.subject), 'bad-record', 'identifier pair'); return p; };
export const verifyLink = (signed, {signers, now, skew} = {}) => run(() => {
  const r = envelope(signed).record; exact(r, ['local', 'remote']); pair(r.local); pair(r.remote); need(!(r.local.issuer === r.remote.issuer && r.local.subject === r.remote.subject), 'bad-record', 'a link joins two different identifiers');
  const {res} = check(signed, TYPES.link, 'L1', {signers, now, skew}); return brand({ok: true, id: res.id, local: r.local, remote: r.remote, signedBy: r.kid}); });
// endorsement: {.., kid (the endorser's key), about {kind 'digest'|'key', value}, claim (a word), scope?, supersedes? (a record id), owner? (owner claim of an owned agent)}.
// A signed claim; trust is local policy; there is no score and no count anywhere in this contract.
export const verifyEndorsement = (signed, {signers, now, skew} = {}) => run(() => {
  const r = envelope(signed).record; exact(r, ['about', 'claim'], ['scope', 'supersedes', 'owner']); need(isObj(r.about) && Object.keys(r.about).sort().join(',') === 'kind,value', 'bad-record', 'about');
  need((r.about.kind === 'digest' && DIGEST.test(r.about.value)) || (r.about.kind === 'key' && /^ed25519:[A-Za-z0-9_-]{43}$/.test(r.about.value)), 'bad-record', 'about names a sha256 digest or a key fingerprint'); need(WORD.test(r.claim), 'bad-record', 'claim');
  if ('scope' in r) need(str(r.scope, 128), 'bad-record', 'scope'); if ('supersedes' in r) need(DIGEST.test(r.supersedes), 'bad-record', 'supersedes'); if ('owner' in r) need(ID.test(r.owner), 'bad-record', 'owner');
  const {res} = check(signed, TYPES.endorsement, 'L1', {signers, now, skew}); return brand({ok: true, id: res.id, endorser: r.kid, about: r.about, claim: r.claim, scope: r.scope ?? null, supersedes: r.supersedes ?? null, owner: r.owner ?? null}); });
// assurance entry (attestation): {.., kid (the issuer key), account (internal reference), attestation (a word), attestedBy, evidence (a hash or an external id, never the evidence), retention}.
export const verifyAttestation = (signed, {signers, now, skew} = {}) => run(() => {
  const r = envelope(signed).record; exact(r, ['account', 'attestation', 'attestedBy', 'evidence', 'retention']); need(ID.test(r.account) && WORD.test(r.attestation) && ISSUER.test(r.attestedBy), 'bad-record', 'attestation fields');
  need(typeof r.evidence === 'string' && /^(sha256:[0-9a-f]{64}|ext:[A-Za-z0-9._~:-]{1,120})$/.test(r.evidence), 'bad-record', 'evidence is a hash or an external id, never the evidence');
  need(isObj(r.retention) && Object.keys(r.retention).sort().join(',') === 'policy,until' && r.retention.policy === null && (r.retention.until === null || isInt(r.retention.until)), 'bad-record', 'retention');
  const {res} = check(signed, TYPES.attestation, 'L1', {signers, now, skew}); return brand({ok: true, id: res.id, account: r.account, attestation: r.attestation, attestedBy: r.attestedBy, evidence: r.evidence}); });

// ---- key proof (an agent, or a person without a passkey) and key-proof account creation ---------------------------------------------------------------------
// The issuer hands out a challenge (32 random bytes, base64url) that expires within 5 minutes. The key holder signs the message below with its Ed25519 key (profile S).
// purpose: 'register' (create an account with this key: no passkey, no recovery code), 'sign-in', or 'agent' (register an agent key; the owner's approval is a separate record).
export const keyProofMessage = ({purpose, issuer, challenge, expires}) => { need(['register', 'sign-in', 'agent'].includes(purpose) && ISSUER.test(issuer) && isInt(expires), 'bad-proof', 'proof fields'); P.unb64u(challenge, 32);
  return new TextEncoder().encode(`cosmoshot/key-proof/v1\0${purpose}\0${issuer}\0${challenge}\0${expires}`); };
export const verifyKeyProof = (proof, {purpose, issuer, challenge, expires, now} = {}) => run(() => {
  need(isObj(proof) && Object.keys(proof).sort().join(',') === 'key,sig', 'bad-proof', 'proof is {key, sig}'); need(isInt(now) && isInt(expires), 'bad-policy', 'now and expires');
  need(now < expires, 'expired', 'the challenge has expired'); need(expires - now <= LIMITS.keyProofSeconds, 'bad-proof', `a challenge lives ${LIMITS.keyProofSeconds} seconds or less`);
  const key = P.unb64u(proof.key, 32); const ok = P.verifyEd25519(P.unb64u(proof.sig, 64), keyProofMessage({purpose, issuer, challenge, expires}), key); need(ok, 'bad-signature', 'the proof does not verify');
  return {ok: true, key: proof.key, fingerprint: keyFingerprint(proof.key), credential: {kind: 'key-proof', suite: 'S1'}, recoveryCode: null}; });

// ---- inbound federation ---------------------------------------------------------------------------------------------------------------------------------
// planInboundSignIn({verified, trusted, lookup}): what our issuer does with an assertion from ANOTHER issuer. `verified` must be a verifyAssertion result; `trusted` is OUR issuer's own
// list of issuer ids whose assertions it accepts for sign-in to our hosted services (EMPTY at launch; the operator's decision); lookup(issuer, subject) reads external_identities.
// Returns the plan only; writing it is the sign-in route's job (built later). Nobody needs our permission to run an issuer: this list only decides whom WE accept.
export const planInboundSignIn = ({verified: v, trusted, lookup} = {}) => run(() => {
  need(Array.isArray(trusted) && trusted.length <= LIMITS.trustIssuers && trusted.every(i => ISSUER.test(i)), 'bad-policy', 'trusted'); need(typeof lookup === 'function', 'bad-policy', 'lookup');
  if (trusted.length === 0) return {ok: false, code: 'inbound-disabled', message: 'no issuer is on the inbound list'}; mustBe(v, 'verified assertion'); need(v.id && v.subject && v.issuer, 'not-verified', 'assertion');
  if (!trusted.includes(v.issuer)) return {ok: false, code: 'issuer-not-trusted', message: 'this issuer is not on the inbound list'};
  const account = lookup(v.issuer, v.subject); need(account === null || str(account, 128), 'bad-lookup', 'lookup must return an account id or null');
  return account !== null ? {ok: true, action: 'sign-in', account} : {ok: true, action: 'create-account', link: {issuer: v.issuer, subject: v.subject}, credential: null}; });
