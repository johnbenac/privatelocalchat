// SPDX-License-Identifier: AGPL-3.0-only
// The device's side of the library/v1 protocol for a hosted copy: follow the signed history, finish what was begun, publish, let in, take out, recover, delete.
// hosted-copy.mjs (Node, a SQLite archive) and hosted-browser.mjs (an app's bytes) use it. It has no file, no lock, no cipher and no idea of the content: those come in `port`.
// The service is not trusted for anything but keeping bytes. What this device knows for itself is the PIN: the library, the last commit it verified, who may sign,
// who administers, and the copy the content here is based on (`base`). README.md states the rules and the limits.
import * as W from '../library/wire.mjs';
import {designateRecovery, signRecoveryChange, signRecoveryReplacement} from '../library/device-recovery.mjs';
import {ArchiveError} from './object-format.mjs';

const HEAD = 'cosmoshot/hosted-copy/1';
const PART = 8 * 1024 * 1024, MAX_BYTES = 64 * PART, MAX_PAGES = 100;
const SLACK = 60;   // the service compares some dates without any tolerance: those are written this many seconds back, for a clock here that is ahead
export const fail = (code, cause) => { throw Object.assign(new ArchiveError(code), cause && {cause}); };
export const need = (ok, code) => { if (!ok) fail(code); };
/** For reading what somebody else wrote: whatever goes wrong inside is that writer's fault and gets `code`. Not for our own steps: a mistake there must stay visible.
 * A JSON parser's message quotes its input, which may be opened content: it is not passed on. */
export const guard = (code, fn) => { try { return fn(); } catch (e) { if (e instanceof ArchiveError) throw e; return fail(code, e instanceof SyntaxError ? undefined : e); } };
/** Refusals of a creation that come after the service looked for an earlier success of the same request: they prove that there is none. No other refusal does. */
const NOT_MADE = ['time_window_invalid', 'recovery_authority_invalid', 'signature_invalid', 'manifest_invalid'];
/** Only these answers, in the service's own words, say that an object is not there. Anything else may pass: a rate limit, a page of a proxy or a network login, an expired grant. */
const GONE = ['not_found', 'missing_object'], LOST = ['not_found', 'integrity_failed'];
const codeIn = bytes => { try { return JSON.parse(text(bytes)).error.code; } catch { return null; } };
const noAnswer = e => !(e instanceof ArchiveError) || e.unauthorized || ['service_unreachable', 'service_unavailable'].includes(e.code);
const text = bytes => new TextDecoder('utf-8', {ignoreBOM: true}).decode(bytes), utf8 = s => new TextEncoder().encode(s);
export const now = () => Math.floor(Date.now() / 1000), uuid = () => crypto.randomUUID();

/** Not every browser can iterate a stream itself. */
async function* chunks(body) {
  if (!body || body[Symbol.asyncIterator]) { yield* body ?? []; return; }
  const reader = body.getReader(); try { for (let x; !(x = await reader.read()).done; ) yield x.value; } finally { reader.cancel().catch(() => {}); }
}
/** The service at `base`, spoken to as one account. Only this address is ever contacted, redirects are refused and answers are bounded. `idle`: silence in ms before giving up.
 * `token`: a string, or a function that gives the present one (or a promise of it); it is asked for every request, and once more after a 401.
 * `strict`: a 401 is thrown and not returned, so that no step takes it for the service's answer about that step. A token function always has that. */
export function connector(concat, {strict = false} = {}) {
  return ({base, token, fetch: send = fetch, idle = 120_000}) => {
    const origin = new URL(base).origin; need(origin.startsWith('https:') || ['127.0.0.1', 'localhost', '[::1]'].includes(new URL(base).hostname), 'service_not_private');
    const ask = async (url, init, patience = idle) => {
      const stop = new AbortController(); let timer; const alive = () => { clearTimeout(timer); timer = setTimeout(() => stop.abort(), patience); }; alive();
      try {
        const r = await send(url, {...init, redirect: 'error', credentials: 'omit', signal: stop.signal}), out = []; let n = 0; alive();
        for await (const b of chunks(r.body)) { alive(); n += b.length; need(n <= PART, 'answer_invalid'); out.push(b); }
        need(r.status < 500 || r.status === 501, 'service_unavailable'); return {status: r.status, bytes: concat(out)};
      } catch (e) { return e instanceof ArchiveError ? fail(e.code) : fail('service_unreachable', e); } finally { clearTimeout(timer); }
    };
    const grant = url => guard('answer_invalid', () => { const u = new URL(url), to = origin + u.pathname + u.search; need(u.pathname.startsWith('/') && new URL(to).origin === origin, 'answer_invalid'); return to; });
    return Object.freeze({
      /** {ok, code, ...answer}. A refusal is returned; no answer, or a failing service, is thrown: then nobody knows whether it happened. */
      async call(method, path, body) {
        const live = typeof token === 'function', once = async () => ask(`${origin}/library/v1${path}`, {method, headers: {Authorization: `Bearer ${live ? await token() : token}`, ...(body && {'Content-Type': 'application/json'})}, body: body && JSON.stringify(body)});
        let r = await once(); if (live && r.status === 401) r = await once();
        need(r.status !== 429 || text(r.bytes).includes('"quota_exceeded"'), 'service_unavailable');   // slow down: no answer about the step
        const json = guard('answer_invalid', () => JSON.parse(text(r.bytes))), ok = r.status < 300; need(json && typeof json === 'object' && !Array.isArray(json), 'answer_invalid');
        if (r.status === 401 && (live || strict)) throw Object.assign(new ArchiveError(String(json.error?.code)), {unauthorized: true});
        return {...json, ok, code: ok ? null : String(json.error?.code)};
      },
      async put(url, bytes) { const r = await ask(grant(url), {method: 'PUT', headers: {'Content-Type': 'application/octet-stream'}, body: bytes}, idle * 8); need(r.status === 200, 'upload_refused'); },   // progress of a part is not seen
      async get(url) { const r = await ask(grant(url), {method: 'GET'}); need(r.status === 200, LOST.includes(codeIn(r.bytes)) ? 'copy_missing' : 'service_unavailable'); return r.bytes; },
    });
  };
}
const must = async promise => { const r = await promise; need(r.ok, r.code); return r; };
const at = library => `/libraries/${encodeURIComponent(library)}`;

/** A new device asks to be let in. Give the answer to the person at the administrator device, and compare the device's kid there by another way than the service. */
export async function proposeDevice({service, library, device}) {
  const c = await must(service.call('POST', `${at(library)}/devices/challenge`, {deviceKid: device.kid})), operationId = 'op:' + uuid();
  const proposal = W.makeProposal(device, {lib: library, op: operationId, challengeId: c.challengeId, challenge: c.challenge});
  const r = await must(service.call('POST', `${at(library)}/devices/propose`, {operationId, proposal})); return {proposalId: r.proposalId, proposal};
}

/** `formats` names the pin and the kit of one kind of content. `out`: devices whose removal the followed history shows. `vouched`: signers the person named since the last
 * restore. `successor`: who took over by recoveries this device has not followed yet, in order, named by the person. `more`: what that kind of content adds to pin and kit. */
export function records({pin: PIN, kit: KIT}, inKit = []) {
  const newPin = more => ({format: PIN, next: null, base: null, plain: null, seen: null, key: null, pending: null, vouched: [], out: [], successor: [], ...more});
  return {
    readPin: (bytes, device) => { need(bytes, 'pin_missing'); const pin = guard('pin_invalid', () => JSON.parse(text(bytes))); need(pin?.format === PIN && pin.kid === device.kid, 'pin_invalid'); return pin; },
    kitOf: pin => Object.fromEntries([['format', KIT], ...['library', ...inKit, 'authority', 'head', 'sequence', 'epoch', 'next', 'members', 'admin', 'key'].map(k => [k, pin[k]])]),
    pinOf(kit, device, more) { need(kit?.format === KIT, 'kit_invalid'); const {format, ...known} = kit; return newPin({...known, key: known.key?.rkid === device.kid ? known.key : null, kid: device.kid, ...more}); },
    /** The first pin of a new library: its creation, signed and not sent yet. */
    genesis(device, recovery, key, more = () => ({})) {
      const library = 'library:' + uuid(), operationId = 'op:' + uuid(), initialCommit = W.makeCommit(device, {lib: library, op: operationId, sequence: 0, counter: 1, created: now() - SLACK}), id = W.commitId(initialCommit), {created, expires} = initialCommit.record;
      const authority = recovery && designateRecovery(device, {libraryId: library, genesisId: id, recoveryPublicKeys: recovery, operationId, created, expires});
      const body = {operationId, libraryId: library, initialDevice: {publicKeys: device.publicKeys}, initialCommit, ...(authority && {recoveryAuthority: authority})};
      return newPin({library, authority, kid: device.kid, head: null, sequence: -1, epoch: 1, members: [], admin: device.kid, ...more(library, authority, id),
        pending: {path: '/libraries', body, id, objects: [], adopt: {members: [device.kid], plain: null, key: W.sealKey(key, device, library, 1)}}});
    },
  };
}

/** `port`: {sha(bytes) -> 32 bytes, concat, random(n), sealObject, openObject, read() -> the pin, save(pin), drop(), lock(fn)}; all but `random` and `concat` may be asynchronous.
 * `whole()` fetches the newest copy and refuses it unless the content's own rules accept it too. `led(id)`, if there is one, takes over the member list in that copy of the administrator.
 * `explain(e, listed)`, if there is one, gives the error to throw in the place of `e`.
 * Everything below runs inside `run`, one operation at a time, and works on the pin that `run` has read. */
export function protocol({service, device, port}) {
  let pin; const sha = async bytes => W.b64u(await port.sha(bytes)), describe = async (id, bytes) => ({id, cipherHash: await sha(bytes), cipherSize: bytes.length});
  const save = () => port.save(pin), post = (path, body) => service.call('POST', at(pin.library) + path, body);
  const run = fn => port.lock(async () => { pin = await port.read(); try { return await fn(pin); } catch (e) { throw port.explain ? await port.explain(e, listed) : e; } });
  /** Every page of a list, but not without end. */
  async function* pages(path, name) {
    let next = null;
    for (let n = 0; n < MAX_PAGES; n++) { const r = await must(service.call('GET', `${at(pin.library)}/${path}${next ? '?cursor=' + encodeURIComponent(next) : ''}`)); need(Array.isArray(r[name]), 'answer_invalid'); yield r[name]; if (!r.next) return; next = r.next; }
    fail('answer_invalid');
  }
  /** The service's device list. A kid is the hash of its keys, so other keys under a known kid show; with `members`, so does a device nobody approved. */
  async function listed(members) {
    const out = new Map();
    for await (const page of pages('devices', 'members')) for (const m of page) {
      const kid = m?.deviceKid, keys = guard('answer_invalid', () => W.admit(m.publicKeys)); need(W.deviceKid(keys) === kid, 'keys_substituted'); need(!out.has(kid), 'answer_invalid');
      need(!members || m.state !== 'active' || members.includes(kid), 'device_inserted'); out.set(kid, {keys, active: m.state === 'active'});
    }
    return out;
  }
  /** Follow the history from the last verified commit. Every step must be signed by a known device and name the one before it; a history that is shorter or different is refused.
   * A new key means that a device went out. Which one is only known after the next restore, so until then only the administrator and this device may sign. */
  async function follow() {
    let known;
    for (;;) {
      const r = await service.call('GET', `${at(pin.library)}/feed?limit=100${pin.next ? '&after=' + encodeURIComponent(pin.next) : ''}`), before = pin.sequence;
      need(r.ok, r.code === 'cursor_expired' ? 'history_changed' : r.code);
      need(Array.isArray(r.commits) && Number.isSafeInteger(r.sequence), 'answer_invalid');
      for (const c of r.commits) {
        need(W.shapeOk(c, 'commit'), 'answer_invalid'); const x = c.record, id = guard('answer_invalid', () => W.commitId(c));
        if (x.sequence <= pin.sequence) { need(x.sequence < pin.sequence || id === pin.head, 'history_changed'); continue; }
        need(x.aud === pin.library && x.sequence === pin.sequence + 1 && x.parent === pin.head, 'history_changed');
        if (id === pin.pending?.id) Object.assign(pin, pin.pending.adopt, {base: id, pending: null, vouched: []});   // our own, exactly as we signed it
        else {
          const step = x.keyEpoch === pin.epoch + 1, next = pin.successor[0] === x.kid, recovering = pin.recovering && pin.base === null; need(step || x.keyEpoch === pin.epoch, 'history_changed');
          const stranger = async () => { await save(); throw Object.assign(new ArchiveError('signer_unknown'), {kid: x.kid, administrator: step}); };   // what was verified so far stays verified
          const signer = () => (step ? next || x.kid === pin.admin : [...pin.members, ...pin.vouched].includes(x.kid));
          if (!signer() && !step && pin.led) { await port.led(pin.led); pin.led = null; }   // the administrator may have said meanwhile who is in
          if (!signer()) await stranger();
          known ??= await listed(); if (!known.has(x.kid)) await stranger(); guard('answer_invalid', () => W.verifyHistory(c, known.get(x.kid).keys));
          // The device that went out may be one the person named before. Only in a recovery the names were given for this very history.
          if (step) Object.assign(pin, {admin: x.kid, members: [x.kid, device.kid], vouched: recovering ? pin.vouched : [], successor: next ? pin.successor.slice(1) : recovering ? pin.successor : []}, port.led && x.kid === device.kid && {stale: true});   // stale: our own step, but this record is older, and so is its member list
        }
        Object.assign(pin, {head: id, sequence: x.sequence, epoch: x.keyEpoch}, port.led && x.kid === pin.admin && x.objects.length > 0 && {led: id});
      }
      if (pin.sequence >= r.sequence) { need(pin.head === r.head && pin.sequence === r.sequence, 'history_changed'); pin.next = r.next; await save(); return; }
      need(pin.sequence > before, 'history_changed'); pin.next = r.next;
    }
  }
  /** Finish what was signed before, by sending exactly that again: the service answers a repeat with its first answer. Only the followed history says whether it happened.
   * What was uploaded but not signed yet is cleared away. */
  async function settle() {
    const p = pin.pending, r = p?.body && await service.call('POST', p.path, p.body); if (r && !r.ok && pin.sequence < 0 && r.code !== 'object_conflict') { if (NOT_MADE.includes(r.code)) await port.drop(); fail(r.code); }   // object_conflict: it is there, and follow() checks that it is ours
    await follow(); if (!pin.pending) return null;
    need(!r?.ok, 'answer_false'); for (const o of p.objects) await remove(o); pin.pending = null; await save(); return r ? r.code : 'not_sent';
  }
  async function remove(o) {
    const expectedHead = pin.head, ops = `${o.id}:${pin.sequence}`, plan = await post('/objects/delete-preview', {operationId: `op:plan:${ops}`, expectedHead, objects: [o]});
    const r = plan.ok ? await post('/objects/delete', {operationId: `op:delete:${ops}`, planId: `op:plan:${ops}`, root: W.objectsRoot([o]), expectedHead, approvalId: `op:delete:${ops}`}) : plan;
    if (!r.ok) need(GONE.includes((await post(`/objects/${encodeURIComponent(o.id)}/download`, {part: 0})).code), r.code);   // refused because it is not there (any more), or for another reason
  }
  /** `size` is what the signed commit says; without it the object is one part. */
  async function download(id, size) {
    const out = [], parts = Math.ceil((size ?? 1) / PART);
    for (let part = 0; part < parts; part++) { const g = await post(`/objects/${encodeURIComponent(id)}/download`, {part}); need(g.ok, GONE.includes(g.code) ? 'copy_missing' : 'service_unavailable'); const b = await service.get(g.download?.url); need(b.length === g.part?.size, 'service_unavailable'); need(size === undefined ? b.length : b.length === Math.min(PART, size - part * PART), 'copy_altered'); out.push(b); }
    return port.concat(out);
  }
  /** The head object of one commit, proven by the commit's own signed root over both objects. */
  async function headOf(commit) {
    const {payloadObject: id, objects, objectsRoot} = commit.record, bytes = await download(id), head = guard('copy_altered', () => JSON.parse(text(bytes))), own = await describe(id, bytes);
    need(head?.format === HEAD && objects.length === 2 && objects.includes(head.body?.id) && head.body.id !== id && guard('copy_altered', () => W.objectsRoot([head.body, own])) === objectsRoot, 'copy_altered');
    need(Number.isSafeInteger(head.body.cipherSize) && head.body.cipherSize > 0 && head.body.cipherSize <= MAX_BYTES, 'copy_altered'); return {...head, own};
  }
  async function commitAt(id) { const {ok, code, ...c} = await must(service.call('GET', `${at(pin.library)}/commits/${encodeURIComponent(id)}`)); need(W.shapeOk(c, 'commit') && guard('answer_invalid', () => W.commitId(c)) === id, 'history_changed'); return c; }
  /** The newest copy, or that of another commit, fetched and opened: {plain, key, time, epoch}. The library key is only believed when it opens the bytes an approved device signed for. */
  async function fetchCopy(reader = device, commit = null) {
    need(pin.sequence > 0, 'nothing_published'); commit ??= await commitAt(pin.head); const epoch = commit.record.keyEpoch, head = await headOf(commit), {id, cipherSize, cipherHash} = head.body;
    need(reader.kid === device.kid || head.recovery?.rkid === reader.kid, 'key_refused'); const body = await download(id, cipherSize); need(await sha(body) === cipherHash, 'copy_altered');
    const descriptor = {id, cipherHash: 'sha256:' + [...W.unb64u(cipherHash)].map(b => b.toString(16).padStart(2, '0')).join(''), cipherSize};
    const open = async envelopes => { for (const e of envelopes) if (e?.rkid === reader.kid) try { const root = W.openKey(e, reader, pin.library, epoch); return {key: e, epoch, time: commit.record.created, plain: await port.openObject(body, {root, libraryId: pin.library, objectId: id, keyEpoch: epoch, descriptor, sealedManifest: W.unb64u(head.manifest)})}; } catch { /* not this one */ } };
    const own = await open([pin.key, head.recovery]); if (own) return own;
    for await (const page of pages('key-envelopes', 'envelopes')) { const got = await open(page.map(e => e?.envelope)); if (got) return got; }
    return fail('key_refused');
  }
  /** Seal `plain`, for the devices under `root` and for the recovery key of `authority`. Nothing is sent yet. `state` is what the pin remembers as `plain` once it is published. */
  async function seal(plain, state, {root = rootNow(), epoch = pin.epoch, authority = pin.authority} = {}) {
    const id = 'copy:' + uuid(), s = await port.sealObject(plain, {root, libraryId: pin.library, objectId: id, keyEpoch: epoch}), to = authority?.record;
    const body = await describe(id, s.ciphertext), recovery = to ? W.sealKey(root, {kid: to.recoveryKid, publicKeys: to.recoveryPublicKeys}, pin.library, epoch) : null;
    const head = utf8(JSON.stringify({format: HEAD, body, manifest: W.b64u(s.sealedManifest), recovery})), own = await describe('head:' + uuid(), head);
    return {objects: [body, own], payload: own.id, plain: state, send: async () => { await upload(body, s.ciphertext, s.parts); await upload(own, head, [{index: 0, size: head.length, cipherHash: own.cipherHash}]); }};
  }
  async function upload(o, bytes, parts) {
    const t = await must(post('/objects', {operationId: 'op:' + uuid(), objectId: o.id, cipherHash: o.cipherHash, cipherSize: o.cipherSize, parts})); let from = 0;
    for (const p of parts) { const g = await must(post(`/transfers/${t.transferId}/part`, {index: p.index})); await service.put(g.upload.url, bytes.subarray(from, from += p.size)); }
    await must(post(`/transfers/${t.transferId}/complete`, {operationId: 'op:' + uuid()}));
  }
  const commitOf = (copy, op, {epoch = pin.epoch, ...more} = {}) => W.makeCommit(device, {lib: pin.library, op, sequence: pin.sequence + 1, parent: pin.head, counter: pin.sequence + 2, keyEpoch: epoch, payload: copy.payload, objects: copy.objects, ...more});
  /** One published step. The upload comes first, because a signed authorization lives only minutes; `sign` then makes {path, body, commit}. What was uploaded, and then what was signed,
   * is on disk before the next byte leaves, so a lost answer or a crash at any point can be finished or cleared away later. */
  async function propose(copy, sign, adopt) {
    const from = pin.head; pin.pending = {objects: copy.objects}; await save(); await copy.send();
    const {path, body, commit} = await sign('op:' + uuid()), id = W.commitId(commit); pin.pending = {path: at(pin.library) + path, body, id, objects: copy.objects, adopt: {...adopt, plain: copy.plain}}; await save();
    const code = await settle(); if (pin.base !== id) fail(pin.head !== from ? 'copy_newer' : code); return {copy: id};
  }
  const version = async () => (await must(service.call('GET', `${at(pin.library)}/head`))).membershipVersion;
  const rootNow = () => guard('key_refused', () => W.openKey(pin.key, device, pin.library, pin.epoch));
  const envelopesFor = (root, epoch, stay) => stay.map(([k, d]) => ({deviceKid: k, envelope: W.sealKey(root, {kid: k, publicKeys: d.keys}, pin.library, epoch)}));
  const myKey = (root, epoch) => W.sealKey(root, device, pin.library, epoch);

  return {
    run, save, settle, listed, commitAt, fetchCopy, seal, random: port.random,
    publish: (copy, adopt) => propose(copy, op => { const commit = commitOf(copy, op); return {path: '/commits', commit, body: {operationId: op, expectedHead: pin.head, commit}}; }, adopt),
    /** Is this request from the device whose kid the person compared? */
    checkRequest(request, kid) {
      const p = request?.proposal; need(W.shapeOk(p, 'proposal') && p.record.kid === kid && p.record.aud === pin.library && guard('device_not_approved', () => W.deviceKid(W.admit(p.record.publicKeys))) === kid, 'device_not_approved');
      guard('device_not_approved', () => W.verifyHistory(p, p.record.publicKeys)); return p.record;
    },
    async letIn({proposalId, proposal: {record}}) {
      const op = 'op:' + uuid(), keyEnvelope = W.sealKey(rootNow(), record, pin.library, pin.epoch);
      await must(post('/devices/accept', {operationId: op, accept: W.makeAccept(device, {lib: pin.library, op, proposal: {proposalId, record}, role: 'writer', expectedMembershipVersion: await version(), keyEpoch: pin.epoch, keyEnvelope})}));
    },
    /** `copy` is sealed under `root` for the next epoch; `there` is the service's checked device list. */
    takeOut(copy, root, kid, there, adopt) {
      const epoch = pin.epoch + 1, stay = [...there].filter(([k, d]) => d.active && k !== kid);
      return propose(copy, async op => {
        const commit = commitOf(copy, op, {epoch}), keyEnvelopes = envelopesFor(root, epoch, stay);
        return {path: '/devices/revoke', commit, body: {operationId: op, newEpochCommit: commit, revoke: W.makeRevoke(device, {lib: pin.library, op, deviceKid: kid, expectedMembershipVersion: await version(), expectedHead: pin.head, newEpochCommitId: W.commitId(commit), keyEpoch: epoch, keyEnvelopes})}};
      }, {...adopt, out: [...pin.out, kid], key: myKey(root, epoch)});
    },
    /** Another recovery key (`next`: its designation, or null for none), with a new library key for everybody who stays. */
    changeRecovery(copy, root, next, there, adopt) {
      const epoch = pin.epoch + 1, stay = [...there].filter(([, d]) => d.active);
      return propose(copy, async op => {
        const newEpochCommit = commitOf(copy, op, {epoch}), created = now();
        const change = signRecoveryChange(device, {libraryId: pin.library, previous: pin.authority, next, expectedHead: pin.head, expectedMembershipVersion: await version(), newEpochCommit, keyEnvelopes: envelopesFor(root, epoch, stay), operationId: op, created, expires: created + W.AUTH_LIFETIME});
        return {path: '/devices/recovery', commit: newEpochCommit, body: {operationId: op, authority: next, change, newEpochCommit}};
      }, {...adopt, authority: next, key: myKey(root, epoch)});
    },
    /** The recovery key puts this device in the place of all others. */
    replaceAll(copy, root, recovery, adopt) {
      const epoch = pin.epoch + 1, keyEnvelope = myKey(root, epoch);
      return propose(copy, async op => {
        const created = now() - SLACK, commit = commitOf(copy, op, {epoch, counter: 1, created}), position = {libraryId: pin.library, head: pin.head, sequence: pin.sequence, keyEpoch: pin.epoch, membershipVersion: await version()};
        const authorization = signRecoveryReplacement(recovery, {authority: pin.authority, position, replacementPublicKeys: device.publicKeys, replacementCommit: commit, keyEnvelope, operationId: op, created, expires: created + W.AUTH_LIFETIME});
        return {path: '/devices/recover', commit, body: {operationId: op, authority: pin.authority, authorization, replacementPublicKeys: device.publicKeys, replacementCommit: commit, keyEnvelope}};
      }, {...adopt, members: [device.kid], admin: device.kid, key: keyEnvelope});
    },
    /** What a recovery begins with: the signers and administrators the person named. */
    named(approved, administrator) {
      Object.assign(pin, {vouched: [...new Set([...pin.vouched, ...approved])]}, pin.base === null && administrator.length > 0 && {successor: administrator.slice(administrator.indexOf(pin.admin) + 1)});
    },
    /** The calls that are the same for every kind of content. */
    calls: {
      /** Follow the history and finish anything left open. `refused` says why an open step will not happen. */
      sync: () => run(async () => { const refused = await settle(); return {head: pin.head, sequence: pin.sequence, current: pin.base === pin.head, refused}; }),
      /** The person vouches for a signer this device has not learnt of (`signer_unknown`, which names the kid and whether it acted as administrator): compare the
       * kid on that device. `administrator`: it took over by a recovery; several recoveries are named in their order. */
      approve: (kid, {administrator = false} = {}) => run(async () => { if (administrator) pin.successor = [...pin.successor.filter(k => k !== kid), kid]; else pin.vouched = [...new Set([...pin.vouched, kid])]; await save(); }),
      /** Delete every hosted copy but the newest, oldest first, after the newest was fetched, opened and found whole. `skipped`: commits whose copy could not be identified or deleted. */
      deleteOlder: () => run(async () => {
        await settle(); await port.whole(); const older = [], skipped = []; let deleted = 0;
        for (let c = await commitAt(pin.head); c?.record.parent; ) { const id = c.record.parent; try { c = await commitAt(id); if (c.record.objects.length) older.push(c); } catch (e) { if (noAnswer(e)) throw e; skipped.push(id); c = null; } }
        for (const c of older.reverse()) try { const h = await headOf(c); await remove(h.body); await remove(h.own); deleted++; } catch (e) { if (noAnswer(e)) throw e; if (e.code !== 'copy_missing') skipped.push(W.commitId(c)); }
        return {deleted, skipped};
      }),
      /** Delete the whole library in the service, also copies this device has not seen, and the pin. The content here stays. */
      deleteAll: () => run(async () => {
        try { await settle(); } catch (e) { if (e.code !== 'not_found') throw e; }   // gone already: the same request again tells whether we did it
        const op = `op:end:${pin.head}`; await must(service.call('DELETE', at(pin.library), {operationId: op, expectedHead: pin.head, approvalId: op})); await port.drop();
      }),
    },
  };
}
