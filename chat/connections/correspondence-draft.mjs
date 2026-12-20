// Correspondence statement, draft 0.1.0-draft.1 (T1634). PROVISIONAL and platform-owned; not a Cyberplanetary standard. Licence: AGPL-3.0-only.
// Pure and stateless like the issuer package it sits on: no clock, no randomness, no network, no storage. The caller passes `now` (integer seconds) and every
// cached input. verifyStatement returns {ok:true, ...} or {ok:false, code, message} and never throws.
// A statement is a bundle of TWO half-statements, one signed by each issuer with its own root key (suite L1), that mirror each other. A signature proves only that
// the issuer signed this record under its own rules after a confirmation was presented to it. It does NOT prove the two subjects are the same person, authorise a
// migration, or carry any permission. The receiving system decides which evidence and which issuers it accepts.
import * as P from '../../vendor/identity/issuer-verifier/profile/profile.mjs';
import * as I from '../../vendor/identity/issuer-verifier/issuer.mjs';
import {sha256} from '../../vendor/identity/issuer-verifier/profile/vendor/node_modules/@noble/hashes/sha2.js';

export const CONTRACT = 'cosmoshot/correspondence/0.1.0-draft.1';
export const TYPE = 'cosmoshot/correspondence';
export const SCOPE = 'recognition-continuity';
// The exact words a person confirms. A half-statement carries the digest of this text, so it cannot be issued for different words.
export const CONFIRMATION_TEXT = 'I confirm that these two sign-ins are both mine, and that I want this app to keep recognising me as the same person across them. ' +
  'This moves no permissions and no payment, and the app decides for itself whether to accept it.';
export const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
export const CONFIRMATION_DIGEST = 'sha256:' + hex(sha256(new TextEncoder().encode(CONFIRMATION_TEXT)));
export const LIMITS = Object.freeze({halfText: 16384, lifetimeSeconds: 30 * 86400, cacheSeconds: 7 * 86400, maxCacheSeconds: 30 * 86400, skew: 300});

const ID = /^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$/, ISSUER = /^[A-Za-z0-9][A-Za-z0-9._~:\/-]{0,255}$/;
const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v), isInt = v => Number.isSafeInteger(v) && v >= 0;
class Refuse extends Error { constructor(code, message = '') { super(message || code); this.code = code; } }
const need = (c, code, message) => { if (!c) throw new Refuse(code, message); };
const run = f => { try { return f(); } catch (e) { if (e instanceof Refuse || e instanceof P.ProfileError) return {ok: false, code: e.code, message: e.message}; return {ok: false, code: 'unreadable', message: 'the input could not be read'}; } };
const exactKeys = (o, list) => isObj(o) && Object.keys(o).sort().join(',') === [...list].sort().join(',');
const ident = p => { need(exactKeys(p, ['issuer', 'subject']) && ISSUER.test(p.issuer) && ID.test(p.subject), 'bad-record', 'identifier pair'); return p; };
const BODY = ['version', 'statementId', 'issuer', 'local', 'remote', 'audience', 'scope', 'confirmation'];

// The record one issuer signs (it then signs it with its root key through the profile). Pure; used by the issuing side and the fixtures.
export const halfRecord = ({kid, created, expires, statementId, local, remote, audience, at}) => ({type: TYPE, suite: 'L1', kid, created, expires, version: 1, statementId, issuer: local.issuer,
  local, remote, audience, scope: SCOPE, confirmation: {text: CONFIRMATION_DIGEST, at}});

const rootList = (trust, issuer) => { let r; try { r = I.rootsOf(trust, issuer); } catch (e) { throw new Refuse('untrusted-issuer', 'the issuer is not on this verifier\'s trust list'); } need(Array.isArray(r) && r.length >= 1 && r.length <= I.LIMITS.rootKeys, 'untrusted-issuer', 'no root keys listed');
  for (const k of r) need(isObj(k) && typeof k.kid === 'string', 'untrusted-issuer', 'root key'); return r; };
const asSigned = h => { if (typeof h === 'string') { need(h.length <= LIMITS.halfText, 'bad-bundle', 'half-statement too large'); return P.parseSigned(h); } return h; };

function half(h, {trust, now, skew, revocations}) {
  const signed = asSigned(h); need(isObj(signed) && isObj(signed.record), 'bad-bundle', 'half-statement'); const r = signed.record;
  need(r.type === TYPE, 'wrong-type'); need(r.suite === 'L1', 'suite-too-weak');
  const body = Object.keys(r).filter(k => !['type', 'suite', 'kid', 'created', 'expires'].includes(k)).sort().join(',');
  need(body === [...BODY].sort().join(','), 'bad-record', 'members'); need(typeof r.kid === 'string' && isInt(r.created) && isInt(r.expires) && r.expires > r.created, 'bad-record', 'lifetime');
  need(r.expires - r.created <= LIMITS.lifetimeSeconds, 'bad-lifetime', 'a statement lives 30 days or less'); need(r.version === 1, 'bad-record', 'version');
  need(ID.test(r.statementId) && ISSUER.test(r.issuer) && ID.test(r.audience) && r.scope === SCOPE, 'bad-record', 'fields');
  ident(r.local); ident(r.remote); need(r.local.issuer === r.issuer, 'bad-record', 'the local identifier must be at the signing issuer'); need(r.remote.issuer !== r.issuer, 'same-issuer', 'a correspondence joins two different issuers');
  need(exactKeys(r.confirmation, ['text', 'at']) && isInt(r.confirmation.at) && r.confirmation.at <= r.created, 'bad-record', 'confirmation'); need(r.confirmation.text === CONFIRMATION_DIGEST, 'confirmation-mismatch', 'a different confirmation text');
  const roots = rootList(trust, r.issuer); need(!(revocations ?? []).some(x => x && x.target === r.kid && r.created >= x.at), 'revoked-key', r.kid);
  const keyOf = (kid, suite) => { const k = roots.find(x => x.kid === kid); if (!k || suite !== 'L1') return null; try { return {ed25519: P.unb64u(k.ed25519, 32), mldsa65: P.unb64u(k.mldsa65, P.SIZES.mldsa65.publicKey)}; } catch { return null; } };
  const res = P.verify(signed, {accepted: ['L1'], keyOf, now, skew}); return {r, id: res.id};
}
// A cached key set shows the cached roots still describe the issuer: it must verify against the listed roots, be inside its own validity, and have been fetched no more than
// `cacheSeconds` ago. A missing or stale cache refuses; it never silently passes.
function cacheOf(cache, issuer, {trust, now, cacheSeconds}) {
  const c = isObj(cache) && Object.hasOwn(cache, issuer) ? cache[issuer] : null; need(isObj(c), 'no-cache', `no cached key set for ${issuer}`);
  need(isInt(c.fetchedAt) && c.fetchedAt <= now, 'stale-cache', 'fetch time'); need(now - c.fetchedAt <= cacheSeconds, 'stale-cache', `the cached key set for ${issuer} is older than the freshness bound`);
  const ks = I.verifyKeySet(c.keySet, {rootKeys: rootList(trust, issuer), now}); need(ks.ok && ks.subject === issuer, 'stale-cache', `the cached key set for ${issuer} does not verify`); }

// verifyStatement(bundle, {trust, cache, audience, now, skew?, cacheSeconds?, revocations?}).
// bundle: {version: 1, halves: [signedOrText, signedOrText]}. trust: {issuers: {<issuer>: {rootKeys: [{kid, ed25519, mldsa65}]}}}, this verifier's own list.
// cache: {<issuer>: {fetchedAt, keySet}} (the issuer's signed key set as last fetched). audience: the relying party's own client id.
export const verifyStatement = (bundle, {trust, cache, audience, now, skew = 0, cacheSeconds = LIMITS.cacheSeconds, revocations} = {}) => run(() => {
  need(isObj(bundle) && exactKeys(bundle, ['version', 'halves']) && bundle.version === 1 && Array.isArray(bundle.halves), 'bad-bundle', 'a bundle is {version, halves}');
  need(bundle.halves.length === 2, 'one-sided', 'both issuers must have signed'); need(isInt(now) && Number.isSafeInteger(skew) && skew >= 0 && skew <= LIMITS.skew, 'bad-policy', 'now and skew');
  need(Number.isSafeInteger(cacheSeconds) && cacheSeconds > 0 && cacheSeconds <= LIMITS.maxCacheSeconds, 'bad-policy', 'cacheSeconds'); need(typeof audience === 'string' && ID.test(audience), 'bad-policy', 'audience');
  const opts = {trust, now, skew, revocations}, [a, b] = bundle.halves.map(h => half(h, opts)), x = a.r, y = b.r;
  need(x.issuer !== y.issuer, 'same-issuer', 'both halves are from one issuer'); need(x.audience === audience && y.audience === audience, 'wrong-audience', 'the statement is for another audience');
  need(x.statementId === y.statementId && x.scope === y.scope, 'mismatch', 'the halves are not one statement');
  need(x.local.issuer === y.remote.issuer && x.local.subject === y.remote.subject && y.local.issuer === x.remote.issuer && y.local.subject === x.remote.subject, 'mismatch', 'the halves do not mirror');
  cacheOf(cache, x.issuer, {trust, now, cacheSeconds}); cacheOf(cache, y.issuer, {trust, now, cacheSeconds});
  const key = p => p.issuer + '\0' + p.subject, pair = [x.local, y.local].sort((p, q) => key(p) < key(q) ? -1 : 1);
  return Object.freeze({ok: true, id: 'sha256:' + hex(sha256(new TextEncoder().encode(P.canonical({statementId: x.statementId, pair, audience, scope: x.scope})))), statementId: x.statementId, pair, audience,
    scope: x.scope, expires: Math.min(x.expires, y.expires), halfIds: [a.id, b.id]}); });
