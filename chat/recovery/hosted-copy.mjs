// A sealed copy of the person's backup in a library service, and the devices that may read it (T3426, docs/HOSTED-COPY.md). Its screens are hosted-copy-ui.mjs.
//
// Platform's module hosted-browser.mjs does the sealing, the signing and the service; it is handed in as `platform` and this file never names where it comes from.
// What is here: which content is copied (the existing backup, built and read by the existing code), bringing a newer copy together with the chats here, where the
// device's keys live, and one plain sentence for every refusal.
//
//   createHostedContent(host) -> { build, open, add, marks }   the backup as content, on top of chat/transfer/backups.mjs and chat/history/history-io.mjs
//   createHostedCopy({ platform, storage, content, signIn?, lock?, pause?, tries? })
//      -> { start, publishNow, restore, proposeThisDevice, acceptDevice, join, revokeDevice, recover, testRecovery, recoveryFile, recoveryFileSaved, changeRecovery, status, skippedSeen, kit, approveDevice,
//           checkNewest, deleteOlder, deleteCopy, setToken, forget }
//   newRecoveryKey() -> the text the person keeps; it is never stored here
//
// The one stored record (RECORD_KEY, class user) holds the device seeds, the token, Platform's pin record, the name of the copy the chats here were made from and that copy's marks
// (joined-chats.mjs). It is read and written only through `storage`, the vault's store (chat/vault/vault-store.mjs `app`): sealed when the vault is on. No export or backup reads it.
import { refuseIfNewer } from '../transfer/file-formats.mjs';
import { joinChats, marksOf } from './joined-chats.mjs';

export const RECORD_KEY = 'plc.hostedCopy.v1';
const RECORD_FORMAT = 1, LOCK = 'plc-hosted-copy', SEEDS = ['ed25519', 'mldsa65', 'xwing'];
// The service takes 512 MiB for one sealed copy. The last MiB is for the seals and the signed device list that travel in front of the content.
export const MAX_CONTENT_BYTES = 511 * 1024 * 1024;

// ---- what is said ------------------------------------------------------------------------------------------------------------------------------------------------------------
const FALSE_SERVICE = 'The service’s answers contradict what this device checked before. Stop using it, keep the chats on this device, and ask the person who runs the service.';
const AGAIN = 'That step did not happen. Do the same thing again.';
const NOT_HERE = 'This is about a file the app does not use. Reload the app and do the same thing again.';
export const MESSAGES = Object.freeze({
  // Platform's codes (foundation/private-archive/README.md and BROWSER.md)
  service_unreachable: 'The service did not answer. Check the connection and the address, then try again.',
  service_unavailable: 'The service has a problem right now. Try again later.',
  hosted_busy: 'Another tab is still working on the hosted copy. Wait until it has finished, then try again.',
  copy_newer: 'Other devices kept saving at the same moment. Their chats are now here too; wait a minute and save the copy again.',
  copy_not_restored: 'Restore the newest copy first, then save the copy again.',
  signer_unknown: 'A device this one does not know has saved a copy. Compare its code on that device itself and approve it only if they are the same; if nobody knows the code, stop.',
  copy_missing: 'The service no longer has the newest copy. Save the copy again on the device that manages it.',
  copy_altered: 'The newest copy was damaged at the service. Save the copy again on the device that manages it.',
  history_changed: FALSE_SERVICE, answer_false: FALSE_SERVICE, answer_invalid: FALSE_SERVICE, keys_substituted: FALSE_SERVICE, device_inserted: FALSE_SERVICE,
  device_not_approved: 'This request is not from the device whose code you compared. Make a new request on that device and compare the code again.',
  not_administrator: 'Only the device that manages the copy can do this. Do it on that device.',
  removal_unfinished: 'Removing a device was not finished. Finish it on the device that manages the copy.',
  removal_unproven: 'The service did not show that the device was removed. Remove it again; if this message stays, stop using the service.',
  key_refused: 'This device cannot open the newest copy: it was not let in yet. Let it in on the device that manages the copy.',
  recovery_position_changed: AGAIN, head_changed: AGAIN, membership_changed: AGAIN, not_sent: AGAIN,
  time_window_invalid: 'The clock of this device does not agree with the service. Set the clock right, then try again.',
  quota_exceeded: 'A limit of the service is reached: its room, or what it takes in one day. Delete older copies, or try again tomorrow.',
  not_found: 'The service has no such copy for this account. Check the token; if the copy was deleted, turn the hosted copy off here and start a new one.',
  pin_exists: 'This browser already has a hosted copy set up. Turn it off here first if you want to set up another one.',
  pin_missing: 'This browser’s own record of the hosted copy is incomplete. Turn the hosted copy off here and let this device in again.',
  pin_invalid: 'This browser’s own record of the hosted copy cannot be read. Turn the hosted copy off here and let this device in again.',
  archive_rolled_back: NOT_HERE, copy_merge_only: NOT_HERE, bytes_required: NOT_HERE,
  unauthorized: 'The service refused the token. Enter the present token, then do the same thing again.',
  nothing_published: 'There is no copy to restore yet. Save one on the device that manages the copy first.',
  recovery_mismatch: 'This recovery key does not open the newest copy. Use the newest recovery key; nothing was changed.',
  list_refused: 'The newest copy carries a wrong device list and cannot be used. Save again on the device that manages the copy; if that is refused too, turn it off there and use the recovery file.',
  feature_unavailable: 'The service cannot do this for your copy. Ask the person who runs it for a newer version.',
  service_not_private: 'The address must begin with https://. Correct it and try again.',
  upload_refused: 'The service did not take the copy. The copy before it is still there; try again.',
  newest_damaged: 'Part of the newest copy is damaged. An older copy may be the only good one.',
  recovery_file_old: 'This recovery file is older than the devices of the copy. Renew the recovery file, then test it again.',
  file_unreadable: 'This is not a file or text of the hosted copy, or a part of it is missing. Take the whole of it and try again.',
  file_other: 'This is a file or text of the hosted copy, but not the one needed here. Read again which one is asked for.',
  file_newer: 'This was made by a newer version of the app. Update the app here and try again.',
  kit_invalid: 'This is not the device file for this copy. Get a new one from the device that manages the copy.',
  recovery_choice_required: 'Choose first whether there is a recovery key.',
  cannot_revoke_self: 'The device that manages the copy cannot remove itself. Choose another device.',
  device_unknown: 'That device is not among the devices of this copy. Look at the list again.',
  device_revoked: 'This device was removed from the hosted copy. The chats here stay. To come back, turn the hosted copy off here and ask to be let in again.',
  request_unknown: 'This request was used already, is too old, or is from a device that was removed. Turn the hosted copy off on that device and make a new request there.',
  device_known: 'This device was in this copy before. Turn the hosted copy off here and make a new request.',
  keys_invalid: 'This recovery key cannot be used. Make a new one.',
  object_too_large: 'Your chats are too large for one copy. Leave the documents out, or delete large chats, and try again.',
  // this file's own
  content_too_large: 'Your chats are too large for one copy (the limit is about 512 MB). Leave the documents out, or delete large chats, and try again.',
  nothing_to_copy: 'There are no saved chats here, so no copy was made. Restore the copy or write a chat first.',
  reply_running: 'A reply is still being written in a chat that also changed on another device. Wait until it is finished, then do the same thing again.',
  copy_incomplete: 'Part of the newest copy could not be put back here, so it was not replaced. Look at the list, make room or update the app, then try again.',
  copy_unreadable: 'The newest copy opened, but it is not a backup this app can read. Nothing was changed; save a new copy from a device that has your chats.',
  newer_format: 'The newest copy was made by a newer version of the app. Nothing was changed; update the app here and try again.',
  address_invalid: 'This is not a complete web address. Enter the address of the service, beginning with https://.',
  service_other: 'This belongs to another service than the one you sign in to here. Use it under “A service of your own”, with its token.',
  sign_in_needed: 'Your sign-in to the service has ended. Sign in, then do the same thing again.',
  sign_in_failed: 'The service did not accept the sign-in. Sign in again; if this message stays, tell the people who run the service.',
  not_admitted: 'The service is not open to your account yet. Nothing was sent to it but your sign-in.',
  rate_limited: 'Too many requests in a short time. Wait a minute, then do the same thing again.',
  token_needed: 'Enter the token for the service, then do the same thing again.',
  recovery_key_unreadable: 'This recovery key is incomplete or mistyped. Copy it again as a whole.',
  not_started: 'The hosted copy is not set up in this browser yet. Set it up or finish setting it up first.',
  not_saved_here: 'This browser could not save the change. Make room, close the app’s other tabs, reload, and try again.',
  read_only_tab: 'The app is open in another tab, and only that tab can save. Do this there.',
  newer_here: 'This was set up by a newer version of the app. Update the app here and try again.',
  storage_changed: 'Encryption was turned on, off or locked in the meantime. Reload the app and do the same thing again.',
  no_locks: 'This browser cannot keep several tabs apart, so the hosted copy cannot be used in it. Use a newer browser.',
  unexpected: 'Something went wrong that the app does not know. Nothing here was deleted; reload the app and try again.',
});

/** Codes of Platform's module for a copy that is of no use, whoever is at fault. The managing device goes back to the newest one that is of use; any other device only gets the error. */
const USELESS = new Set(['copy_missing', 'copy_altered', 'list_refused', 'key_refused']);
/** Codes that say the newest copy itself is not good. Nothing was sent then: every step reads that copy before it changes anything. */
export const NEWEST_BROKEN = new Set(['copy_missing', 'copy_altered', 'list_refused', 'copy_unreadable', 'newest_damaged']);

/** `message` is the sentence; `code` its name. Never a cause: an error of the browser or of a parser can quote the chats, an address or a header. */
export class HostedCopyError extends Error {
  constructor(code, more = {}) { super(MESSAGES[code]); this.name = 'HostedCopyError'; this.code = code; Object.assign(this, more); }
}
const fail = (code, more) => { throw new HostedCopyError(code, more); };
function plain(error) {
  if (error instanceof HostedCopyError) return error;
  if (error?.unauthorized) return new HostedCopyError('unauthorized');   // Platform gives the service's own word as the code here
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'signer_unknown') return new HostedCopyError(code, { kid: /^[\w:.-]{1,200}$/.test(error.kid) ? error.kid : '', administrator: error.administrator === true });
  if (Object.hasOwn(MESSAGES, code)) return new HostedCopyError(code);
  return new HostedCopyError('unexpected', /^[a-z_]{1,40}$/.test(code) ? { detail: code } : {});
}

// ---- small tools ------------------------------------------------------------------------------------------------------------------------------------------------------------
const utf8 = (text) => new TextEncoder().encode(text);
const b64u = (bytes) => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const sha256 = async (bytes) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
const random = (n) => crypto.getRandomValues(new Uint8Array(n));
const RECOVERY = 'plc-recovery-key-1.';

/** The text the person keeps: three seeds and four check bytes. Made before anything else, so that it is in the person's hands before a copy exists that needs it. */
export async function newRecoveryKey() {
  const seeds = random(96), check = (await sha256(seeds)).subarray(0, 4);
  return RECOVERY + b64u(new Uint8Array([...seeds, ...check]));
}
async function readRecoveryKey(text) {
  let all; try { const clean = String(text).replace(/\s+/g, ''); all = clean.startsWith(RECOVERY) ? unb64u(clean.slice(RECOVERY.length)) : null; } catch { all = null; }
  if (all?.length !== 100 || b64u((await sha256(all.subarray(0, 96))).subarray(0, 4)) !== b64u(all.subarray(96))) fail('recovery_key_unreadable');
  return Object.fromEntries(SEEDS.map((name, i) => [name, all.slice(i * 32, i * 32 + 32)]));
}

// ---- the content: the existing backup ----------------------------------------------------------------------------------------------------------------------------------------
// Parts whose loss would be a loss of something the person wrote. A preset, look or preference that differs is the existing rule "what is here is kept", so it is told and does not stop a copy.
const MUST_ARRIVE = new Set(['chats', 'docs', 'folders', 'memory']);
const WRITING = new Set(['streaming', 'preparing']);
const isWriting = (thread) => (thread?.messages || []).some((m) => WRITING.has(m?.status));

/** host: buildBackup (chat/transfer/backups.mjs), openContents, addContents (chat/history/history-io.mjs), persistThreads, threads(), storedThreads() (the raw saved list), model (chat/threads.mjs),
 *  writing()? the id of the chat a reply is being made for, also before its first word */
export function createHostedContent(host) {
  return {
    /** The chats come from storage, not from this tab's memory: another tab may have brought a newer copy in, and the name of that copy is in the shared record. */
    async build({ documents }) {
      if (!(await host.persistThreads(null, 'The copy was not made')).saved) fail('not_saved_here');
      return host.buildBackup(documents, { threads: host.storedThreads().map((t) => host.model.normalizeThread(t)).filter((t) => t && !t.temporary) });
    },
    async open(bytes) {
      let data; try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); } catch { fail('copy_unreadable'); }
      try { refuseIfNewer(data); } catch { fail('newer_format'); }
      if (data?.format !== 'plc-backup/1') fail('copy_unreadable');
      try { return await host.openContents(data); } catch { return fail('copy_unreadable'); }
    },
    /** -> { added, updated, problems }: how many chats are new here, how many went on in place, and every item that is in the copy and not here afterwards. `marks`: of the copy both know. */
    async add(found, marks = {}) {
      const list = () => host.storedThreads().filter((t) => t && !t.temporary);
      const plan = (here) => {
        const writing = new Set([host.writing?.(), ...[...list(), ...host.threads()].filter(isWriting).map((t) => t.id)]);   // in this tab or in another one
        try { return joinChats(here, found.threads, { marks, live: (id) => writing.has(id) }); } catch (error) { if (error.waiting) fail('reply_running'); throw error; }
      };
      const result = await host.addContents(found, { join: { stored: () => list().map((t) => host.model.normalizeThread(t)), plan } });
      if (!result.saved) fail('not_saved_here');
      return { added: result.added, updated: result.updated, problems: result.problems };
    },
    marks: marksOf,
  };
}

// ---- the copy ---------------------------------------------------------------------------------------------------------------------------------------------------------------
const webLock = (fn) => (globalThis.navigator?.locks?.request ? navigator.locks.request(LOCK, fn) : fail('no_locks'));

/**
 * platform  Platform's module (hosted-browser.mjs)
 * storage   the vault's store: { local, flush(), readOnly, blocked, held, epoch, stats, active, rememberKeys }
 * signIn    optional: { address, ready(), token(), end() } (library-sign-in.mjs). A copy made with it (`signIn` in the record) stores no token. Any other copy uses the person's own service and token.
 * lock      runs one action at a time among all tabs; pause(n) waits before try n + 1
 */
export function createHostedCopy({ platform, storage, content, signIn = null, lock = webLock, tries = 6, pause = (n) => new Promise((r) => setTimeout(r, Math.random() * 400 * n)) }) {
  let epoch = null, typed = null, viaSignIn = false;   // typed: a token that may not be stored ("Remember my API keys" is off); it lasts as long as the page

  function read() {
    const raw = storage.local.getItem(RECORD_KEY); if (raw === null || raw === undefined) return null;
    let record; try { record = JSON.parse(raw); } catch { fail('pin_invalid'); }
    if (record?.format > RECORD_FORMAT) fail('newer_here');
    if (record?.format !== RECORD_FORMAT || !SEEDS.every((name) => typeof record.seeds?.[name] === 'string')) fail('pin_invalid');
    return record;
  }
  /** Resolves when the value is stored, and throws when that cannot be said: Platform's module sends the next byte only after its record is safe. */
  async function write(record) {
    const text = record && JSON.stringify(record), failures = storage.stats.failures;
    if (storage.epoch !== epoch) fail('storage_changed');   // without the vault the same call would write the seeds into the browser's open storage
    try { if (record) storage.local.setItem(RECORD_KEY, text); else storage.local.removeItem(RECORD_KEY); await storage.flush(); } catch { fail('not_saved_here'); }
    if (storage.epoch !== epoch || storage.stats.failures !== failures || (storage.local.getItem(RECORD_KEY) ?? null) !== text) fail('not_saved_here');
  }
  const save = (change) => write({ ...read(), ...change });

  /** One action at a time, with one plain error whatever went wrong. */
  async function run(fn) {
    try {
      return await lock(async () => {
        if (storage.readOnly) fail('read_only_tab');
        if (storage.blocked.includes(RECORD_KEY) || storage.held.some((h) => h.key === RECORD_KEY)) fail('newer_here');
        epoch = storage.epoch; return fn();
      });
    } catch (error) { throw said(error); }
  }
  /** A token of the sign-in that the service no longer takes is forgotten, and the sentence is about signing in. */
  function said(error) {
    const it = plain(error); if (it.code !== 'unauthorized' || !viaSignIn) return it;
    signIn?.end(); return new HostedCopyError('sign_in_needed');
  }

  /** Which devices and which key the last recovery file was made for. */
  const filing = (members, recovery) => [recovery, ...[...members].sort()].join(' ');
  const deviceOf = (seeds) => platform.newDevice(seeds);
  const ownDevice = (record) => deviceOf(Object.fromEntries(SEEDS.map((name) => [name, unb64u(record.seeds[name])])));
  const tokenMissing = (record) => (record.signIn ? !signIn?.ready() : !(record.token ?? typed));
  function serviceOf(record) {
    if (tokenMissing(record)) fail(record.signIn ? 'sign_in_needed' : 'token_needed');
    if (record.signIn && record.address !== signIn.address) fail('service_other');   // the token goes to the service it is from, never to another address
    viaSignIn = record.signIn === true;
    const token = record.signIn ? signIn.token : record.token ?? typed;
    return platform.connect({ base: record.address, token });
  }
  /** What Platform's calls take. `store.lock` adds nothing: every action here already holds the one lock. */
  function parts(record = read()) {
    const store = {
      read: async () => { const pin = read()?.pin; return pin ? utf8(pin) : null; },
      write: (bytes) => save({ pin: bytes ? new TextDecoder().decode(bytes) : null }),
      lock: async (fn) => fn(),
    };
    return { service: serviceOf(record), store, device: ownDevice(record) };
  }
  function opened() { const record = read(); if (record?.step !== 'on') fail('not_started'); return platform.openHosted(parts(record)); }

  const keepable = (token) => { typed = token || null; return storage.active && !storage.rememberKeys ? null : typed; };
  function cleanAddress(address) {
    let url; try { url = new URL(address); } catch { fail('address_invalid'); }
    if (!/^https?:$/.test(url.protocol)) fail('address_invalid');
    return url.origin;
  }
  /** Start, ask or recover: the seeds are stored before the first byte goes out, and the same action again goes on with them. What came to nothing leaves no record behind. */
  async function begin(step, { address, token, signedIn = false, library = null, documents = false }, fn) {
    const old = read(); if (old && (old.step !== step || old.library !== library)) fail('pin_exists');
    if (signedIn && (!signIn || (address !== undefined && cleanAddress(address) !== signIn.address))) fail('service_other');
    const base = signedIn ? signIn.address : cleanAddress(address), seeds = old?.seeds ?? Object.fromEntries(SEEDS.map((name) => [name, b64u(random(32))]));
    const record = { format: RECORD_FORMAT, pin: null, copy: null, savedAt: null, made: null, ...old, step, address: base, token: signedIn ? null : keepable(token), signIn: signedIn || undefined, seeds, library, documents };
    serviceOf(record);   // a bad address or no token: before anything is stored
    await write(record);
    try { return await fn(parts(record)); }
    catch (error) { if (!old && (error?.unauthorized || !read()?.pin)) await write(null); throw error; }
  }

  // ---- content ----
  async function make(documents) {
    const backup = await content.build({ documents }); if (!backup.threads.length) fail('nothing_to_copy');
    const encode = (exportedAt) => {
      let text; try { text = JSON.stringify({ ...backup, exportedAt }); } catch (error) { if (error instanceof RangeError) fail('content_too_large'); throw error; }   // longer than any text the browser can hold
      if (text.length > MAX_CONTENT_BYTES) fail('content_too_large');
      const bytes = utf8(text); if (bytes.length > MAX_CONTENT_BYTES) fail('content_too_large'); return bytes;
    };
    // Unchanged content keeps the time it was first copied with, so it is the same bytes and Platform's module sends nothing new.
    const digest = b64u(await sha256(encode(0))), last = read()?.made, exportedAt = last?.digest === digest ? last.exportedAt : backup.exportedAt;
    return { bytes: encode(exportedAt), made: { digest, exportedAt }, marks: content.marks(backup.threads) };
  }
  /** Bring a restored copy together with what is here. Its name is stored only AFTER its chats are: a stop in between means the same copy is brought in once more, never that it counts as here. */
  async function takeIn({ bytes, copy, time }, leaveOut = false) {
    const found = await content.open(bytes), { added, updated, problems } = await content.add(found, read().marks);
    const complete = !problems.some((p) => MUST_ARRIVE.has(p.part));
    if (complete || leaveOut) await save({ copy, marks: content.marks(found.threads), savedAt: time * 1000, documents: read().documents || Array.isArray(found.extras?.docs) });   // a copy with documents stays one
    return { added, updated, problems, complete, savedAt: time * 1000 };
  }
  async function publish(hosted, { documents, leaveOut = false } = {}) {
    let added = 0, updated = 0, over = null; const problems = [];
    /** No copy at the service is of any use: the managing device, and only it, puts the chats here in the place of the newest one by naming that one. */
    const putOver = async (error) => { if (!USELESS.has(error?.code) || typeof error.copy !== 'string' || error.copy === over || (await hosted.status()).admin !== ownDevice(read()).kid) throw error; over = error.copy; };
    for (let n = 1; ; n++) {
      const record = read(), withDocuments = documents ?? record.documents, { bytes, made, marks } = await make(withDocuments);
      try {
        const after = over ?? record.copy, { copy } = await hosted.publish(bytes, after ? { after } : {});
        await save({ copy, made, marks, documents: withDocuments, savedAt: made.exportedAt });
        return { copy, savedAt: made.exportedAt, added, updated, problems, replaced: over !== null, tries: n };
      } catch (error) {
        if (n >= tries) throw error;
        if (error?.code !== 'copy_newer') { await putOver(error); continue; }
      }
      if (n > 1) await pause(n);
      let newest; try { newest = await hosted.restore(); } catch (error) { await putOver(error); continue; }
      over = null; const got = await takeIn(newest, leaveOut); added += got.added; updated += got.updated;
      for (const p of got.problems) if (!problems.some((q) => q.part === p.part && q.name === p.name && q.reason === p.reason)) problems.push(p);
      if (!got.complete && !leaveOut) fail('copy_incomplete', { problems });
    }
  }

  async function checked(hosted) {
    const { bytes, time, passed = [] } = await hosted.restore();
    if (passed.length) fail(NEWEST_BROKEN.has(passed[0].code) ? passed[0].code : 'newest_damaged');   // the managing device was given an older one
    const found = await content.open(bytes);
    if (!found.threads.length || found.problems.length) fail('newest_damaged'); return { savedAt: time * 1000 };
  }

  return Object.freeze({
    /** Make the library with this device as its manager and save the first copy. `recoveryKey`: from newRecoveryKey(), or null for none, said aloud. -> { kit, copy, ... } */
    start: ({ address, token, signedIn, recoveryKey, documents = false }) => run(async () => {
      if (recoveryKey === undefined) fail('recovery_choice_required');
      const recovery = recoveryKey === null ? null : deviceOf(await readRecoveryKey(recoveryKey)).publicKeys;
      await make(documents);   // too large or empty is said before anything is made
      return begin('start', { address, token, signedIn, documents }, async (given) => {
        const hosted = await platform.createHosted({ ...given, recovery }), { library } = await hosted.status();
        await save({ step: 'on', library });
        const done = await publish(hosted, { documents }); return { ...done, kit: await hosted.kit() };
      });
    }),
    /** Save a copy of what is here. A newer one is brought in first. `leaveOut`: go on although part of the newer copy could not be put back here. */
    publishNow: (options = {}) => run(() => publish(opened(), options)),
    /** Bring the newest copy in. A chat here is only ever continued, never cut or replaced. -> { added, updated, problems, complete, savedAt } */
    restore: () => run(async () => takeIn(await opened().restore())),
    /** On a new device. The person carries `request` to the managing device and compares `code` there, not through the service. */
    proposeThisDevice: ({ address, token, signedIn, library }) => run(() => begin('ask', { address, token, signedIn, library }, async (given) => {
      const request = read().request ?? await platform.proposeDevice({ service: given.service, library, device: given.device });
      await save({ request }); return { request, code: given.device.kid };   // kept: the person may come back to it after a reload
    })),
    /** On the managing device. -> the kit: for the new device, and into the person's safe in place of the old one. */
    acceptDevice: (request, { code }) => run(() => opened().accept(request, { kid: code })),
    /** On the new device, with the kit from the managing one: join and bring the newest copy in. */
    join: ({ kit }) => run(async () => {
      const record = read(); if (record?.step !== 'ask') fail(record ? 'pin_exists' : 'not_started');
      if (!kit || kit.library !== record.library) fail('kit_invalid');
      const hosted = await platform.joinHosted({ ...parts(record), kit }); await save({ step: 'on', request: undefined });
      return takeIn(await hosted.restore());
    }),
    /** On the managing device. The removed device can still open older copies it can fetch: change the token, then deleteOlder(). -> the new kit */
    revokeDevice: (code) => run(() => opened().revoke(code)),
    /** Every device is lost: this one takes their place. `approved`, `administrator`: codes the person vouches for after signer_unknown. -> { kit, added, problems, ... } */
    recover: ({ address, token, signedIn, recoveryKey, kit, approved, administrator }) => run(async () => {
      const recoveryDevice = deviceOf(await readRecoveryKey(recoveryKey)); if (typeof kit?.library !== 'string') fail('kit_invalid');
      return begin('recover', { address, token, signedIn, library: kit.library }, async (given) => {
        const { hosted, ...newest } = await platform.recoverHosted({ ...given, recoveryDevice, kit, ...(approved && { approved }), ...(administrator && { administrator }) });
        await save({ step: 'on' }); return { ...await takeIn(newest), kit: await hosted.kit() };
      });
    }),
    /**
     * Open the newest copy with what is in a recovery file, as a device with the recovery key would, and give back what is in it. Nothing changes: not at the service, where joinHosted and restore
     * only read, and not here, because the record of this visit is kept in memory. -> { found: what content.open gives, savedAt }
     */
    testRecovery: ({ recoveryKey, kit }) => run(async () => {
      const record = read(); if (record?.step !== 'on') fail('not_started');
      const device = deviceOf(await readRecoveryKey(recoveryKey)); if (!kit || kit.library !== record.library) fail('kit_invalid');
      let held = null; const store = { read: async () => held, write: async (bytes) => { held = bytes; }, lock: async (fn) => fn() };
      try {
        const { bytes, time } = await (await platform.joinHosted({ service: serviceOf(record), store, device, kit })).restore();
        return { found: await content.open(bytes), savedAt: time * 1000 };
      } catch (error) {
        if (['key_refused', 'device_revoked'].includes(error?.code)) fail('recovery_mismatch');
        if (error?.code === 'signer_unknown') fail('recovery_file_old');
        throw error;
      }
    }),
    /** What belongs in the recovery file now: the key the person has, if it is the present one, and the present kit. */
    recoveryFile: (recoveryKey) => run(async () => {
      const { kid } = deviceOf(await readRecoveryKey(recoveryKey)), hosted = opened(), { library, members, recovery } = await hosted.status(); if (kid !== recovery) fail('recovery_mismatch');
      return { address: read().address, library, recoveryKey, kit: await hosted.kit(), filing: filing(members, recovery) };
    }),
    /** The person saved that file on this device: `filing` says which devices and which key it is for. */
    recoveryFileSaved: ({ filing: filed }) => run(() => save({ filed })),
    /** On the managing device: another recovery key, for a lost or a seen one. The old one still opens the copies made before, until deleteOlder(). */
    changeRecovery: (recoveryKey) => run(async () => { await opened().changeRecovery(deviceOf(await readRecoveryKey(recoveryKey)).publicKeys); }),
    /** What is known here, without the service; with `ask` also whether there is a newer copy. No key and no token is in it. */
    async status({ ask = false } = {}) {
      try {
        const record = read(); if (!record) return { state: 'off' };
        const device = ownDevice(record).kid, base = { state: record.step, address: record.address, library: record.library, code: device, copy: record.copy, savedAt: record.savedAt, documents: record.documents, tokenNeeded: tokenMissing(record), signIn: record.signIn === true, ...(record.request && { request: record.request }) };
        if (record.step !== 'on' || base.tokenNeeded) return base;
        const { admin, members, recovery, passed = [] } = await platform.openHosted(parts(record)).status(), seen = passed.findIndex((p) => p.copy === record.skippedSeen);
        const known = { ...base, manages: admin === device, manager: admin, devices: [...members], recovery: recovery !== null, fileCurrent: record.filed ? record.filed === filing(members, recovery) : null,
          skipped: passed.slice(0, seen < 0 ? passed.length : seen).map(({ copy, time, kid, code }) => ({ copy, savedAt: time * 1000, device: kid, code })) };   // newer copies that were of no use, and that the person was not told about yet
        if (!ask) return known;
        const { sequence, head } = await run(() => opened().sync()); return { ...known, sequence, head, newer: head !== read()?.copy };
      } catch (error) { throw said(error); }
    },
    /** The person has read about the skipped copies up to this one. */
    skippedSeen: (copy) => run(() => save({ skippedSeen: copy })),
    kit: () => run(() => opened().kit()),
    approveDevice: (code, { administrator = false } = {}) => run(() => opened().approve(code, { administrator })),
    /** Is the newest copy good: can it be fetched, opened with the right device list, and read whole as a backup? Throws what is wrong with it. Brings nothing in here. -> { savedAt } */
    checkNewest: () => run(() => checked(opened())),
    /** Every copy but the newest. The newest is checked first, in the same step: when it is not good, an older one may be the only good one, and nothing is deleted. */
    deleteOlder: () => run(async () => { const hosted = opened(); await checked(hosted); return hosted.deleteOlder(); }),
    /** Delete the whole copy at the service, every older one too, and this browser's record of it. The chats here stay; other devices of the copy find nothing there afterwards. */
    deleteCopy: () => run(async () => { await opened().deleteAll(); await write(null); typed = null; }),
    setToken: (token) => run(async () => { if (!read()) fail('not_started'); await save({ token: keepable(token) }); }),
    /** Remove this browser's keys and record. The copy at the service stays, and so do the chats here. */
    forget: () => run(async () => { await write(null); typed = null; }),
  });
}
