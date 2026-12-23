// Library wire v1 (T1652): the records every client and the service exchange, as signed records of the programme cryptography profile (profile/, vendored
// UNMODIFIED from contracts/crypto-profile/0.1.0-draft.3). Pure code: no clock, no storage, no network. Shared by the service (core.mjs), the contract suite and the tests;
// a client vendors this file and profile/ only.
//
//   Every signed library object is {record, signatures} under suite L1 (Ed25519 AND ML-DSA-65, both must verify). Four record types, all in the `cosmoshot/` namespace,
//   which the profile treats as L1 by default (rule 6): none is added to S1_ALLOWED_TYPES.
//   A device is a KEY SET: Ed25519 (signing), ML-DSA-65 (signing) and X-Wing (K1 sealing). Its kid is derived from the set.
//   Commit id = 'commit:' + base64url(sha256(canonical({record, signatures}))): it covers the suite, the kid and both signatures.
//   `aud` is the library id, `jti` is the operation id of the request; the service enforces both (profile rule 15).
import {sha256 as sha} from './profile/vendor/node_modules/@noble/hashes/sha2.js';
import * as P from './profile/profile.mjs';

export const PROTOCOL = 'library/v1';
export const CONTRACT = P.CONTRACT;
export const TYPES = Object.freeze({commit: 'cosmoshot/library/commit', proposal: 'cosmoshot/library/device-proposal', accept: 'cosmoshot/library/device-accept', revoke: 'cosmoshot/library/device-revoke'});
export const SUITES = Object.freeze(['L1']);
export const ROLES = Object.freeze(['admin', 'writer', 'reader']);
export const MAX_COMMIT_OBJECTS = 100;
export const COMMIT_LIFETIME = 10 * 366 * 86400;   // commits are long-lived history: created + 10 years is accepted
export const AUTH_LIFETIME = 300;                    // a proposal, an acceptance or a revocation is a one-use authorization: at most 5 minutes
export const SKEW = 300;                             // the largest skew the profile allows; a record created more than 5 minutes ahead is refused
export const KEYS = Object.freeze({
  commit: ['type', 'suite', 'kid', 'created', 'expires', 'aud', 'jti', 'sequence', 'parent', 'keyEpoch', 'counter', 'payloadObject', 'objects', 'objectsRoot'],
  proposal: ['type', 'suite', 'kid', 'created', 'expires', 'aud', 'jti', 'publicKeys', 'challengeId', 'challenge'],
  accept: ['type', 'suite', 'kid', 'created', 'expires', 'aud', 'jti', 'proposalId', 'proposalRecordId', 'deviceKid', 'role', 'expectedMembershipVersion', 'keyEpoch', 'keyEnvelope'],
  revoke: ['type', 'suite', 'kid', 'created', 'expires', 'aud', 'jti', 'deviceKid', 'expectedMembershipVersion', 'expectedHead', 'newEpochCommitId', 'keyEpoch', 'keyEnvelopes']});
export const K1_CONTEXT = 'cosmoshot/library/v1/key-envelope';
export const ProfileError = P.ProfileError;

export const b64u = P.b64u;
export const unb64u = P.unb64u;
export const canonical = P.canonical;

// ---- device key sets ------------------------------------------------------------------------------------------------------------------------------------------
// A public key set is {ed25519, mldsa65, xwing}, each base64url. admit() is the registry's admission check (profile rule 3): lengths, a canonical Ed25519 point that is not
// of small or mixed order, an ML-DSA-65 key of the right length, an X-Wing key of the right length. It returns the same set, normalised, or throws ProfileError('keys').
export function admit(publicKeys) {
  if (publicKeys === null || typeof publicKeys !== 'object' || Array.isArray(publicKeys) || Object.keys(publicKeys).sort().join(',') !== 'ed25519,mldsa65,xwing') throw new P.ProfileError('keys', 'a device key set is {ed25519, mldsa65, xwing}');
  const ed = P.unb64u(publicKeys.ed25519, 32), ml = P.unb64u(publicKeys.mldsa65, P.SIZES.mldsa65.publicKey), xw = P.unb64u(publicKeys.xwing, P.SIZES.xwing.publicKey);
  P.checkPublicKey('L1', {ed25519: ed, mldsa65: ml});
  return {ed25519: P.b64u(ed), mldsa65: P.b64u(ml), xwing: P.b64u(xw)};
}
// The kid is derived from the whole set, so a key set has exactly one name and cannot be re-labelled.
export const deviceKid = publicKeys => 'dk:' + b64u(sha(P.canonicalBytes({ed25519: publicKeys.ed25519, mldsa65: publicKeys.mldsa65, xwing: publicKeys.xwing})));
// What a verifier needs: the profile's keyOf answer for a stored key set.
export const keysOf = (publicKeys) => ({ed25519: P.unb64u(publicKeys.ed25519, 32), mldsa65: P.unb64u(publicKeys.mldsa65, P.SIZES.mldsa65.publicKey)});

// A new device (client side). seeds (32 bytes each, optional) make a device deterministic for known answers; without them every key is fresh.
export function newDevice({ed25519, mldsa65, xwing} = {}) {
  const sk = P.signingKeys('L1', {ed25519, mldsa65}), xk = P.sealingKeys(xwing);
  const publicKeys = {ed25519: P.b64u(sk.ed25519.publicKey), mldsa65: P.b64u(sk.mldsa65.publicKey), xwing: P.b64u(xk.publicKey)};
  return {kid: deviceKid(publicKeys), publicKeys, signing: sk, sealing: {kid: deviceKid(publicKeys), publicKey: xk.publicKey, secretKey: xk.secretKey}};
}

// ---- signed records -------------------------------------------------------------------------------------------------------------------------------------------
export const sign = (record, device) => P.sign(record, device.signing);
export const commitId = signed => 'commit:' + b64u(sha(P.canonicalBytes({record: signed.record, signatures: signed.signatures})));
export const recordId = P.recordId;
// Verifies one signed record against one device key set (the service looks the set up by record.kid). Returns the profile's result, or throws ProfileError.
export const verifyWith = (signed, publicKeys, {now, skew = SKEW} = {}) => P.verify(signed, {accepted: [...SUITES], now, skew, keyOf: kid => (kid === deviceKid(publicKeys) ? keysOf(publicKeys) : null)});
// Re-verification of history (a new device replaying the feed): the time window is the record's own created, never the current clock (correction 4).
export const verifyHistory = (signed, publicKeys) => verifyWith(signed, publicKeys, {now: signed.record.created, skew: 0});

// ---- the commit's closure ------------------------------------------------------------------------------------------------------------------------------------
// objectsRoot: 'sha256:' + hex of the canonical, id-sorted list of {id, cipherHash, cipherSize} of the objects the commit names. The service computes it from its own rows.
export const objectsRoot = descriptors => P.recordId([...descriptors].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)).map(d => ({id: d.id, cipherHash: d.cipherHash, cipherSize: d.cipherSize})));

// ---- building records (client side) ---------------------------------------------------------------------------------------------------------------------------
const nowSeconds = () => Math.floor(Date.now() / 1000);
export function commitRecord(device, {lib, op, sequence, parent = null, counter, keyEpoch = 1, payload = null, objects = [], created = nowSeconds(), lifetime = COMMIT_LIFETIME}) {
  const ids = objects.map(o => o.id).sort();
  return {type: TYPES.commit, suite: 'L1', kid: device.kid, created, expires: created + lifetime, aud: lib, jti: op, sequence, parent, keyEpoch, counter, payloadObject: payload, objects: ids, objectsRoot: objectsRoot(objects)};
}
export const makeCommit = (device, args) => sign(commitRecord(device, args), device);
export function proposalRecord(device, {lib, op, challengeId, challenge, created = nowSeconds()}) {
  return {type: TYPES.proposal, suite: 'L1', kid: device.kid, created, expires: created + AUTH_LIFETIME, aud: lib, jti: op, publicKeys: device.publicKeys, challengeId, challenge};
}
export const makeProposal = (device, args) => sign(proposalRecord(device, args), device);
export function acceptRecord(admin, {lib, op, proposal, role, expectedMembershipVersion, keyEpoch, keyEnvelope, created = nowSeconds()}) {
  return {type: TYPES.accept, suite: 'L1', kid: admin.kid, created, expires: created + AUTH_LIFETIME, aud: lib, jti: op, proposalId: proposal.proposalId, proposalRecordId: P.recordId(proposal.record),
    deviceKid: proposal.record.kid, role, expectedMembershipVersion, keyEpoch, keyEnvelope};
}
export const makeAccept = (admin, args) => sign(acceptRecord(admin, args), admin);
export function revokeRecord(admin, {lib, op, deviceKid: target, expectedMembershipVersion, expectedHead, newEpochCommitId, keyEpoch, keyEnvelopes, created = nowSeconds()}) {
  return {type: TYPES.revoke, suite: 'L1', kid: admin.kid, created, expires: created + AUTH_LIFETIME, aud: lib, jti: op, deviceKid: target, expectedMembershipVersion, expectedHead, newEpochCommitId, keyEpoch, keyEnvelopes};
}
export const makeRevoke = (admin, args) => sign(revokeRecord(admin, args), admin);
// A key envelope for one device: the library key of an epoch sealed to its X-Wing key (profile K1); library id, epoch and recipient kid are bound in the context.
export const sealKey = (libraryKey, recipient, lib, epoch) => P.seal(libraryKey, {kid: recipient.kid, publicKey: P.unb64u(recipient.publicKeys.xwing, P.SIZES.xwing.publicKey)}, {context: ctxName(lib, epoch)});
export const openKey = (envelope, device, lib, epoch) => P.open(envelope, device.sealing, {accepted: ['K1'], context: ctxName(lib, epoch)});
// The profile's context is a name of at most 128 characters from letters, digits and . _ : / -; the library id may be longer or contain other characters, so it is hashed in.
const ctxName = (lib, epoch) => `${K1_CONTEXT}/${b64u(sha(new TextEncoder().encode(lib))).slice(0, 22)}/${epoch}`;

// ---- shape checks (service side) ------------------------------------------------------------------------------------------------------------------------------
// A signed library object has exactly {record, signatures}, exactly one signature entry (the issuer's: the profile allows countersignatures, this protocol does not), a record
// of the named type with exactly the listed members, suite L1 and integer-second times.
export function shapeOk(signed, which) {
  if (!signed || typeof signed !== 'object' || Array.isArray(signed) || Object.keys(signed).sort().join(',') !== 'record,signatures') return false;
  if (!Array.isArray(signed.signatures) || signed.signatures.length !== 1) return false;
  const r = signed.record, keys = KEYS[which]; if (!r || typeof r !== 'object' || Array.isArray(r)) return false;
  if (Object.keys(r).length !== keys.length || !keys.every(k => k in r)) return false;
  return r.type === TYPES[which] && r.suite === 'L1' && typeof r.kid === 'string' && Number.isSafeInteger(r.created) && Number.isSafeInteger(r.expires) && r.expires > r.created;
}
