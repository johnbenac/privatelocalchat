// SPDX-License-Identifier: AGPL-3.0-only
// The hosted copy for a browser app (T3642). BROWSER.md states the interface. hosted-protocol.mjs speaks with the service; here is what the app's own bytes need.
// hosted-copy.mjs has the signed device list inside the archive. The app's bytes have none, so each copy carries one in front of them, sealed with them: who may read and
// sign, and the present recovery holder. The administrator signs it. A device takes it only from the administrator it knows, and never an older one than it has seen.
import * as W from '../library/wire.mjs';
import {designateRecovery} from '../library/device-recovery.mjs';
import {connector, fail, guard, need, now, proposeDevice as propose, protocol, records, uuid} from './hosted-protocol.mjs';
import {ArchiveError} from './object-format.mjs';
import {concat, openObject, sealObject, sha} from './object-web.mjs';

export {newDevice} from '../library/wire.mjs';
export const connect = connector(concat, {strict: true});
const LIST = 'cosmoshot/hosted-copy/members', RECOVER = Symbol('recover'), utf8 = value => new TextEncoder().encode(JSON.stringify(value));
const {readPin, kitOf, pinOf, genesis} = records({pin: 'cosmoshot/hosted-content-pin/1', kit: 'cosmoshot/hosted-content-kit/1'}, ['genesis', 'list']);

/** Every code an error from this module can have. BROWSER.md says what each means. */
export const CODES = Object.freeze(['answer_false', 'answer_invalid', 'bytes_required', 'cannot_revoke_self', 'copy_altered', 'copy_missing', 'copy_newer', 'device_inserted', 'device_known', 'device_not_approved',
  'device_revoked', 'device_unknown', 'feature_unavailable', 'head_changed', 'history_changed', 'key_refused', 'keys_invalid', 'keys_substituted', 'kit_invalid', 'list_refused', 'membership_changed', 'not_administrator', 'not_found', 'not_sent',
  'nothing_published', 'object_too_large', 'pin_exists', 'pin_invalid', 'pin_missing', 'quota_exceeded', 'recovery_choice_required', 'recovery_mismatch', 'recovery_position_changed', 'removal_unproven', 'request_unknown', 'service_not_private',
  'service_unavailable', 'service_unreachable', 'signer_unknown', 'time_window_invalid', 'unauthorized', 'unexpected', 'upload_refused']);
/** Anything else (a refusal that this module should never cause, a broken store, a mistake here) is `unexpected`, with the error itself as its cause. */
const coded = fn => async (...args) => { try { return await fn(...args); } catch (e) { throw e instanceof ArchiveError && CODES.includes(e.code) ? e : Object.assign(new ArchiveError('unexpected'), {cause: e}); } };
/** What makes the newest copy useless, whoever is at fault: a member that signed nonsense, or a service that lost it. */
const JUNK = ['copy_missing', 'copy_altered', 'list_refused', 'key_refused'];
/** The kid of a recovery key, or null for none. The device itself cannot be its own way back. */
const recoveryKid = (publicKeys, device) => { const kid = publicKeys && guard('keys_invalid', () => W.deviceKid(W.admit(publicKeys))); need(kid !== device.kid, 'keys_invalid'); return kid; };

/** The device's record in IndexedDB, and one lock for all tabs. */
export function indexedDbStore(name) {
  const done = (r, event) => new Promise((ok, no) => { r[event] = () => ok(r.result); r.onerror = r.onabort = () => no(r.error); });
  const within = async (mode, fn) => {
    const open = indexedDB.open(`cosmoshot-hosted/${name}`, 1); open.onupgradeneeded = () => open.result.createObjectStore('pin'); const db = await done(open, 'onsuccess');
    try { const t = db.transaction('pin', mode, {durability: 'strict'}), end = done(t, 'oncomplete'), r = fn(t.objectStore('pin')); await end; return r.result; } finally { db.close(); }
  };
  return {read: async () => await within('readonly', s => s.get('pin')) ?? null, write: async bytes => { await within('readwrite', s => (bytes ? s.put(bytes, 'pin') : s.delete('pin'))); }, lock: fn => navigator.locks.request(`cosmoshot-hosted/${name}`, fn)};
}

function signList(device, {library, version, members, authority}) {
  const created = now(); return W.sign({type: LIST, suite: 'L1', kid: device.kid, created, expires: created + W.COMMIT_LIFETIME, aud: library, jti: 'list:' + uuid(), publicKeys: device.publicKeys, version, members: [...members].sort(), authority}, device);
}
const withList = (list, bytes) => { const head = utf8(list), size = new Uint8Array(4); new DataView(size.buffer).setUint32(0, head.length); return concat([size, head, bytes]); };
function split(plain) {
  return guard('list_refused', () => { const end = 4 + new DataView(plain.buffer, plain.byteOffset, 4).getUint32(0); need(end <= plain.length, 'list_refused'); return {list: JSON.parse(new TextDecoder('utf-8', {ignoreBOM: true}).decode(plain.subarray(4, end))), bytes: plain.slice(end)}; });
}
const holder = authority => authority?.record.recoveryKid ?? null;
/** The service checks one date of a designation without tolerance. Everything else in it was checked here. */
const clock = e => { const code = e.cause?.code ?? e.code; if (code === 'recovery_authority_invalid') fail('time_window_invalid', e); throw e; };
const start = (store, device, make) => store.lock(async () => { const bytes = await store.read(); if (!bytes) await store.write(utf8(make())); return bytes && readPin(bytes, device); });

/** Make the library, with this device as its administrator. `recovery`: the public keys of the recovery key, or null for none. After a stop the same call goes on. */
export const createHosted = coded(async ({service, store, device, recovery}) => {
  need(recovery !== undefined, 'recovery_choice_required'); const wanted = recoveryKid(recovery, device);
  const old = await start(store, device, () => genesis(device, recovery, crypto.getRandomValues(new Uint8Array(32)), (library, authority, id) => ({genesis: id, same: [], list: signList(device, {library, version: 1, members: [device.kid], authority})})));
  need(!old || old.sequence <= 0 && old.genesis === (old.head ?? old.pending?.id) && holder(old.authority) === wanted, 'pin_exists'); const hosted = openHosted({service, store, device}); try { await hosted.sync(); } catch (e) { clock(e); } return hosted;
});
/** A new device asks to be let in. Give the answer to the person at the administrator device, with this device's kid. */
export const proposeDevice = coded(async args => { try { return await propose(args); } catch (e) { if (e.code === 'object_conflict') fail('device_known', e); throw e; } });
/** Start on a new device with the kit the administrator device handed over. Do not take it from the service. */
export const joinHosted = coded(async ({service, store, device, kit}) => {
  const first = pinOf(kit, device, {same: []}), old = await start(store, device, () => first); need(!old || old.library === kit.library, 'pin_exists'); return openHosted({service, store, device});
});
/** Every device is lost: the recovery key puts a new device in their place. `kit`, `approved` and `administrator` as in hosted-copy.mjs. */
export const recoverHosted = coded(async ({service, store, device, recoveryDevice, kit, approved = [], administrator = null}) => {
  const first = pinOf(kit, device, {same: [], recovering: true}), old = await start(store, device, () => first); need(!old || old.recovering && old.library === kit.library, 'pin_exists');
  const hosted = openHosted({service, store, device}); return {hosted, ...await hosted[RECOVER](recoveryDevice, approved, [administrator ?? []].flat())};
});

export function openHosted({service, store, device}) {
  let pin; const random = n => crypto.getRandomValues(new Uint8Array(n));
  let reader;   // the recovery key, while it recovers
  const {run, save, settle, listed, commitAt, fetchCopy, seal, publish: commitCopy, checkRequest, letIn, takeOut, changeRecovery, replaceAll, named, calls} = protocol({service, device, port: {
    sha, concat, random, sealObject, openObject, lock: fn => store.lock(fn), read: async () => (pin = readPin(await store.read(), device)), save: value => store.write(utf8(value)), drop: () => store.write(null),
    async whole() { const {list} = await newest(false); need(W.recordId(list.record) === W.recordId(pin.list.record), 'list_refused'); },   // the administrator also opens a copy with an older list of its own; nobody else would
    async led(id) { try { take(await read(await commitAt(id))); } catch (e) { if (!JUNK.includes(e.code)) throw e; } },
    // What a removed device meets first depends on what happened since. If the service says that it was removed, that is the useful answer; a false one only refuses, as the service can anyway.
    async explain(e, list) {
      if (!['copy_newer', 'key_refused', 'signer_unknown'].includes(e.code) || (await list().catch(() => null))?.get(device.kid)?.active !== false) return e;
      return Object.assign(new ArchiveError('device_revoked'), {cause: e}, e.code === 'signer_unknown' && {kid: e.kid, administrator: e.administrator});
    },
  }});
  /** The copy of one commit, with its list checked. Changes nothing here. */
  async function read(commit) {
    const {plain, ...got} = await fetchCopy(reader, commit), {list, bytes} = split(plain), r = list?.record, mine = pin.list.record;
    guard('list_refused', () => {
      need(r.type === LIST && r.aud === pin.library && r.kid === pin.admin && W.deviceKid(W.admit(r.publicKeys)) === r.kid && Number.isSafeInteger(r.version) && Array.isArray(r.members) && r.members.includes(r.kid), 'list_refused'); W.verifyHistory(list, r.publicKeys);
      need(r.version > mine.version || r.version === mine.version && W.recordId(r) === W.recordId(mine) || device.kid === pin.admin, 'list_refused');   // the administrator's own list may be ahead of the copy
      need(!reader || holder(r.authority) === reader.kid, 'list_refused');   // a member put a list from before the last changeRecovery there
    });
    return {...got, list, bytes, plain: W.b64u(await sha(plain))};
  }
  function take({list, key, epoch}) {
    if (epoch === pin.epoch && list.record.version > pin.list.record.version) pin.stale = false;   // each step to a new key has a newer list, so an older one here is a replay
    if (list.record.version > pin.list.record.version) Object.assign(pin, {list, authority: list.record.authority}); pin.members = pin.list.record.members; if (!reader && epoch === pin.epoch) pin.key = key;
  }
  /** The newest copy, taken over: its bytes, `from` (which one it is) and `passed`. For the administrator, and in a recovery, it is the newest that is of use, however far back; `passed` are the newer
   * ones that are not, and why. They stay in the pin for status(). In the pin `plain` is the hash of list and bytes in the copy `base`; `same`: earlier copies with the same bytes. */
  async function newest(deep = reader !== undefined || device.kid === pin.admin) {
    const passed = []; need(pin.sequence > 0, 'nothing_published');
    for (let c = await commitAt(pin.head); c?.record.sequence > 0; c = await commitAt(c.record.parent).catch(e => { if (e.code !== 'not_found') throw e; return null; })) {
      const from = {copy: W.commitId(c), time: c.record.created};
      try {
        const got = await read(c); take(got); if (passed.length) pin.passed = [...passed, ...(pin.passed ?? []).filter(o => !passed.some(p => p.copy === o.copy))].slice(0, 100);
        return {...got, from, passed, same: [...(pin.base === from.copy ? pin.same : []), from.copy]};
      } catch (e) { if (!JUNK.includes(e.code)) throw e; passed.push({...from, kid: c.record.kid, code: e.code}); if (!deep) break; }
    }
    const {code, copy, kid} = reader && passed.find(p => p.code === 'key_refused') || passed[0]; throw Object.assign(new ArchiveError(code), {copy, kid});
  }
  /** An administrator that started again from an old kit must not sign, or seal a key for, the members of that time: one of them may be out since. */
  const upToDate = () => need(!pin.stale, 'list_refused');
  const nextList = change => signList(device, {library: pin.library, version: pin.list.record.version + 1, members: pin.members, authority: pin.authority, ...change});
  const sealed = async (list, bytes, next) => { const plain = withList(list, bytes); return seal(plain, W.b64u(await sha(plain)), next); };
  /** A step of the administrator device. It works on the newest copy, so another device's publication in between only means: once more. */
  const administer = fn => run(async () => {
    for (let n = 1; ; n++) try { await settle(); need(device.kid === pin.admin, 'not_administrator'); await fn(); await save(); return kitOf(pin); } catch (e) {
      if (e.code === 'manifest_invalid') fail('answer_false', e);   // our keys are not for the devices it has: its list was not the true one
      if (e.code !== 'copy_newer' || n === 5) throw e;
    }
  });
  /** A new library key for `members`, and a designation of the recovery key. */
  async function renew(bytes, there, publicKeys, {members, ...adopt}) {
    const created = now() - 60, root = random(32), authority = publicKeys && designateRecovery(device, {libraryId: pin.library, genesisId: pin.genesis, recoveryPublicKeys: publicKeys, operationId: 'op:' + uuid(), created, expires: created + W.COMMIT_LIFETIME});
    const list = nextList({members, authority}); try { await changeRecovery(await sealed(list, bytes, {root, epoch: pin.epoch + 1, authority}), root, authority, there, {members, list, ...adopt}); } catch (e) { if (e.code === 'not_found') fail('feature_unavailable', e); clock(e); }   // not_found: an older service
  }
  async function restore() { const {bytes, time, plain, same, from, passed} = await newest(); Object.assign(pin, {base: from.copy, plain, same, vouched: []}); await save(); return {bytes, copy: from.copy, time, passed}; }

  const api = {
    ...calls,   // sync, approve, deleteOlder, deleteAll
    /** What the newest copy that this device has opened or made says, and the copies it passed over. Asks nobody. */
    status: () => run(async () => { const {kid, members, authority} = pin.list.record; return {library: pin.library, admin: kid, members: [...members], recovery: holder(authority), passed: pin.passed ?? []}; }),
    kit: () => run(async () => kitOf(pin)),
    restore: () => run(async () => { await settle(); return restore(); }),
    /** `after`: the copy these bytes were made from. Without it, or with another one, a copy that is already there is not replaced. The administrator may put its bytes on top of newer copies that
     * are of no use, if the newest one of use is `after` or has the same bytes; and if there is none at all, by naming the useless one (`copy` of the error). */
    async publish(bytes, {after} = {}) {
      need(bytes instanceof Uint8Array, 'bytes_required'); const own = bytes.slice();
      return run(async () => {
        await settle(); const seen = [pin.base, ...pin.same]; let none = false;
        if (pin.sequence > 0 && pin.base !== pin.head) {
          need(device.kid === pin.admin && [...seen, pin.head].includes(after), 'copy_newer'); const good = await newest().catch(e => { if (!JUNK.includes(e.code) || after !== pin.head) throw e; none = true; });
          need(none || good.passed.length > 0 && seen.includes(good.from.copy), 'copy_newer');
        }
        upToDate(); need(pin.key, 'nothing_published');   // before anything is sealed: the key here is the one of the copy `base`
        const copy = await sealed(pin.list, own), again = pin.base === pin.head && pin.plain === copy.plain;
        if (again) try { await fetchCopy(); return {copy: pin.head}; } catch (e) { if (!['copy_missing', 'copy_altered'].includes(e.code)) throw e; }   // the service lost it: send it again
        else need(pin.sequence === 0 || none || seen.includes(after), 'copy_newer');
        if (device.kid === pin.admin) await listed(pin.members); return commitCopy(copy, {members: pin.members, same: again ? seen : []});
      });
    },
    /** Let a device in whose kid the person compared, and publish the newest content again: the new device can only take a list that names it. */
    accept: (request, {kid}) => administer(async () => {
      const wanted = checkRequest(request, kid), now = pin.sequence > 0 && await newest(); upToDate(); const there = await listed([...pin.members, wanted.kid]); need(!pin.out.includes(kid) && there.get(kid)?.active !== false, 'request_unknown');
      if (!pin.members.includes(kid)) { pin.list = nextList({members: [...pin.members, kid]}); pin.members = pin.list.record.members; await save(); }   // first here, so that the device is no stranger if this stops halfway
      if (!there.get(kid)?.active) try { await letIn(request); } catch (e) { if (['not_found', 'object_conflict'].includes(e.code)) fail('request_unknown', e); throw e; }
      if (now) { const copy = await sealed(pin.list, now.bytes); if (copy.plain !== now.plain || now.passed.length) await commitCopy(copy, {members: pin.members, same: now.same}); }
    }),
    /** Take a device out: a new library key and the newest content again under it, in one signed step. */
    revoke: kid => administer(async () => {
      need(kid !== device.kid, 'cannot_revoke_self'); if (pin.out.includes(kid)) return; const {bytes, same} = await newest(); upToDate(); need(pin.members.includes(kid), 'device_unknown');
      const there = await listed(pin.members), members = pin.members.filter(k => k !== kid);
      if (!there.has(kid)) return renew(bytes, there, pin.authority?.record.recoveryPublicKeys ?? null, {members, same, out: [...pin.out, kid]});   // its accept() never ended. A new key all the same: a false service may only say so
      need(there.get(kid).active, 'removal_unproven');
      const list = nextList({members}), root = random(32); await takeOut(await sealed(list, bytes, {root, epoch: pin.epoch + 1}), root, kid, there, {members, list, same});
    }),
    /** Another recovery key, or null for none: a new library key and the newest content again. What the old key could open before, it can open until deleteOlder(). */
    async changeRecovery(publicKeys) {
      need(publicKeys !== undefined, 'recovery_choice_required'); const wanted = recoveryKid(publicKeys, device);
      return administer(async () => { const {bytes, same, passed} = await newest(); upToDate(); if (!passed.length && holder(pin.authority) === wanted) return; await renew(bytes, await listed(pin.members), publicKeys, {members: pin.members, same}); });
    },
    [RECOVER]: (recovery, approved, administrator) => run(async () => {
      named(approved, administrator);
      if (pin.base === null) try {
        reader = recovery;
        for (let n = 1; ; n++) try {
          await settle(); if (pin.base !== null) break; const {bytes, from, passed} = await newest();
          need(holder(pin.authority) === recovery.kid, 'recovery_mismatch'); need(!(await listed()).has(device.kid), 'device_known'); const root = random(32), list = nextList({members: [device.kid]});
          await replaceAll(await sealed(list, bytes, {root, epoch: pin.epoch + 1}), root, recovery, {list, out: pin.members, same: [], recovered: {from, passed}}); break;
        } catch (e) { if (e.code !== 'copy_newer' || n === 5) throw e; }
      } catch (e) {
        if (pin.base === null && !pin.pending) await store.write(null);   // nothing is under way: the next call starts afresh
        if (['key_refused', 'recovery_authority_invalid', 'feature_unavailable'].includes(e.code)) fail('recovery_mismatch', e); if (['recovery_authorization_invalid', 'recovery_invalid'].includes(e.code)) fail('time_window_invalid', e); throw e;   // a date in the future is the one thing here the service can refuse. Mismatch: it opens nothing, or the service has another one by now
      } finally { reader = undefined; }
      return {...await restore(), ...pin.recovered};
    }),
  };
  return Object.freeze({...Object.fromEntries(Object.entries(api).map(([name, call]) => [name, coded(call)])), [RECOVER]: api[RECOVER]});
}
