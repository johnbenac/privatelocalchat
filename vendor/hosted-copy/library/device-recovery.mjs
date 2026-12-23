import * as P from './profile/profile.mjs';
import * as W from './wire.mjs';

export const RECOVERY_AUTHORITY = 'cosmoshot/library/recovery-authority';
export const RECOVERY_REPLACE = 'cosmoshot/library/recovery-replace';
export const RECOVERY_CHANGE = 'cosmoshot/library/recovery-change';
const header = ['type', 'suite', 'kid', 'created', 'expires', 'aud', 'jti'];
const designationFields = ['genesisId', 'recoveryKid', 'recoveryPublicKeys'];
const replacementFields = ['authorityId', 'expectedHead', 'expectedSequence', 'expectedMembershipVersion',
  'expectedKeyEpoch', 'replacementKid', 'replacementCommitId', 'keyEnvelopeId'];
const changeFields = ['authorityId', 'nextAuthorityId', 'expectedHead', 'expectedMembershipVersion', 'newEpochCommitId',
  'keyEpoch', 'keyEnvelopes'];
const exact = (value, names) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
const name = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/.test(value);
const integer = (value, lower) => Number.isSafeInteger(value) && value >= lower;
const refuse = code => ({ok: false, code});
const keyEnvelopeOK = (envelope, recipient) => exact(envelope, ['suite', 'rkid', 'enc', 'ct']) &&
  envelope.suite === 'K1' && envelope.rkid === recipient && W.unb64u(envelope.enc, P.SIZES.xwing.cipherText) &&
  W.unb64u(envelope.ct).length === 48;

function shape(signed, type, fields, lifetime) {
  const r = signed?.record;
  return exact(signed, ['record', 'signatures']) && signed.signatures?.length === 1 &&
    exact(r, [...header, ...fields]) && r.type === type && r.suite === 'L1' &&
    [r.kid, r.aud, r.jti].every(name) && integer(r.created, 1) &&
    integer(r.expires, r.created + 1) && r.expires - r.created <= lifetime;
}

export function designateRecovery(administrator, {libraryId, genesisId, recoveryPublicKeys, operationId, created, expires}) {
  const keys = W.admit(recoveryPublicKeys);
  return W.sign({type: RECOVERY_AUTHORITY, suite: 'L1', kid: administrator.kid, aud: libraryId,
    jti: operationId, created, expires, genesisId, recoveryKid: W.deviceKid(keys), recoveryPublicKeys: keys}, administrator);
}

function validDesignation(authority, genesis, now) {
  const d = authority?.record;
  return shape(authority, RECOVERY_AUTHORITY, designationFields, W.COMMIT_LIFETIME) &&
    d.aud === genesis.libraryId && d.genesisId === genesis.commitId &&
    d.created === genesis.created && now < d.expires &&
    W.verifyWith(authority, genesis.administratorKeys, {now: genesis.created, skew: 0}).ok &&
    d.recoveryKid === W.deviceKid(W.admit(d.recoveryPublicKeys)) && d.recoveryKid !== d.kid;
}

// Called only on the initial creation path with its already-validated commit
// and administrator keys. Never derive a replacement pin from a service read.
export function initialRecoveryAnchor(authority, {libraryId, commitId, administratorKeys, created}, now) {
  try {
    const genesis = {libraryId, commitId, administratorKeys, created};
    if (!integer(created, 1) || !integer(now, created) || !validDesignation(authority, genesis, now)) {
      return refuse('recovery_authority_invalid');
    }
    return {ok: true, anchor: {...genesis, authorityId: W.recordId(authority.record)}};
  } catch {
    return refuse('recovery_authority_invalid');
  }
}

// The administrator puts another recovery key, or none, in the place of the present one. The record names the exact
// position and both designations (null: none), so it can be used once and never brings an earlier designation back.
export function signRecoveryChange(administrator, {libraryId, previous, next, expectedHead, expectedMembershipVersion,
  newEpochCommit, keyEnvelopes, operationId, created, expires}) {
  return W.sign({type: RECOVERY_CHANGE, suite: 'L1', kid: administrator.kid, aud: libraryId, jti: operationId, created, expires,
    authorityId: previous && W.recordId(previous.record), nextAuthorityId: next && W.recordId(next.record),
    expectedHead, expectedMembershipVersion, newEpochCommitId: W.commitId(newEpochCommit),
    keyEpoch: newEpochCommit.record.keyEpoch, keyEnvelopes}, administrator);
}
export const recoveryChangeShape = signed => shape(signed, RECOVERY_CHANGE, changeFields, W.AUTH_LIFETIME);

function materialContext(authority) {
  const authorityId = W.recordId(authority.record);
  return {context: 'cosmoshot/library/recovery-material',
    aad: P.canonicalBytes({libraryId: authority.record.aud, authorityId})};
}

// These are client-side operations. The envelope and the unlocking recipient
// stay outside the service. The plaintext encoding belongs to the vault.
export function sealRecoveryMaterial(bytes, recipient, authority) {
  return P.seal(bytes, recipient, materialContext(authority));
}

export function openRecoveryMaterial(envelope, recipient, authority) {
  return P.open(envelope, recipient, {accepted: ['K1'], ...materialContext(authority)});
}

export function signRecoveryReplacement(recoveryDevice, {authority, position, replacementPublicKeys,
  replacementCommit, keyEnvelope, operationId, created, expires}) {
  return W.sign({type: RECOVERY_REPLACE, suite: 'L1', kid: recoveryDevice.kid, aud: position.libraryId,
    jti: operationId, created, expires, authorityId: W.recordId(authority.record),
    expectedHead: position.head, expectedSequence: position.sequence, expectedMembershipVersion: position.membershipVersion,
    expectedKeyEpoch: position.keyEpoch, replacementKid: W.deviceKid(W.admit(replacementPublicKeys)),
    replacementCommitId: W.commitId(replacementCommit), keyEnvelopeId: W.recordId(keyEnvelope)}, recoveryDevice);
}

export function verifyRecoveryReplacement({authority, authorization, replacementPublicKeys, replacementCommit, keyEnvelope}, {
  genesis, position, operationId, now,
}) {
  if (!genesis || !position || genesis.libraryId !== position.libraryId || !name(genesis.commitId) ||
      !name(genesis.authorityId) || !integer(genesis.created, 1) || !Array.isArray(position.deviceKids) || !position.deviceKids.every(name) || !name(position.head) || !integer(position.sequence, 0) || !integer(position.keyEpoch, 1) ||
      !integer(position.membershipVersion, 1) || !integer(now, 1)) return refuse('recovery_anchor_required');
  try {
    const d = authority?.record;
    if (!validDesignation(authority, genesis, now) || W.recordId(d) !== genesis.authorityId) {
      return refuse('recovery_authority_invalid');
    }
    const r = authorization?.record;
    if (!shape(authorization, RECOVERY_REPLACE, replacementFields, W.AUTH_LIFETIME) ||
        r.aud !== position.libraryId || r.jti !== operationId || r.authorityId !== W.recordId(d) ||
        r.kid !== d.recoveryKid || now >= r.expires ||
        !W.verifyWith(authorization, d.recoveryPublicKeys, {now, skew: 0}).ok) {
      return refuse('recovery_authorization_invalid');
    }
    if (r.expectedHead !== position.head || r.expectedSequence !== position.sequence ||
        r.expectedMembershipVersion !== position.membershipVersion || r.expectedKeyEpoch !== position.keyEpoch) {
      return refuse('recovery_position_changed');
    }
    const keys = W.admit(replacementPublicKeys), kid = W.deviceKid(keys);
    const c = replacementCommit?.record;
    if (r.replacementKid !== kid || kid === d.recoveryKid || position.deviceKids.includes(kid) || !W.shapeOk(replacementCommit, 'commit') ||
        c.aud !== r.aud || c.jti !== operationId || c.kid !== kid || c.counter !== 1 ||
        c.parent !== r.expectedHead || c.sequence !== position.sequence + 1 ||
        c.keyEpoch !== position.keyEpoch + 1 || W.commitId(replacementCommit) !== r.replacementCommitId ||
        !W.verifyWith(replacementCommit, keys, {now, skew: 0}).ok) return refuse('recovery_commit_invalid');
    if (!keyEnvelopeOK(keyEnvelope, kid) || W.recordId(keyEnvelope) !== r.keyEnvelopeId) {
      return refuse('recovery_envelope_invalid');
    }
    return {ok: true, replacementKid: kid, head: r.replacementCommitId, sequence: c.sequence,
      keyEpoch: c.keyEpoch, membershipVersion: position.membershipVersion + 1};
  } catch {
    return refuse('recovery_invalid');
  }
}
