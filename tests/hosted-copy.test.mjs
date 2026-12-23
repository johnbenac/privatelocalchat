// The hosted copy (chat/recovery/hosted-copy.mjs) with the real backup, import, merge and vault code. Platform's module and its service are a small stand-in here: it keeps their rules about
// `after`, the pin record, the devices and the recovery key, and seals nothing. The proof against their module and a real service is tests/e2e/hosted-copy.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_CONTENT_BYTES, MESSAGES, NEWEST_BROKEN, RECORD_KEY, HostedCopyError, createHostedCopy, newRecoveryKey } from '../chat/recovery/hosted-copy.mjs';
import { createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { readHostedFile, writeHostedFile } from '../chat/recovery/hosted-files.mjs';
import { hostedHost } from './data/hosted-copy-host.mjs';
import { createEncounters } from '../chat/encounters/encounters.mjs';
import { memoryBackend } from '../chat/encounters/coordination.mjs';
import { normalizeThread } from '../chat/threads.mjs';
import { coordFor, fakeLocks } from './helpers/encounters-env.mjs';

globalThis.window ??= { APP_BUILD: { version: '0', commit: 'test' } };
const REPEAT = Number(process.env.CONC_REPEAT || 20), ADDRESS = 'https://library.example', TOKEN = 'token-SECRET-1';
const refuse = (code, more) => { throw Object.assign(new Error('internal words: ' + TOKEN), { code }, more); };
const tick = () => new Promise((r) => setImmediate(r));
const hex = (bytes) => Buffer.from(bytes).toString('hex');

/** One library at a service. `cut(step)` is asked before and after the commit and may throw, as a lost line does. */
function standIn() {
  const s = { token: TOKEN, copies: [], members: new Set(), out: new Set(), admin: null, recovery: null, made: false, broken: null, junk: new Map(), deletions: 0, cut: () => {}, fault: null };
  const text = (b) => new TextDecoder().decode(b), head = () => s.copies.length;
  const call = async (service) => { await tick(); const token = typeof service.token === 'function' ? await service.token() : service.token; if (token !== s.token) refuse('unauthenticated', { unauthorized: true }); if (s.fault) refuse(...[s.fault].flat()); };
  const readPin = async (store) => { const b = await store.read(); if (!b) refuse('pin_missing'); return JSON.parse(text(b)); };
  const put = (store, pin) => store.write(new TextEncoder().encode(JSON.stringify(pin)));
  const kit = () => ({ library: 'library:1', inside: 'the module\'s own' });
  const openHosted = ({ service, store, device }) => {
    /** As the reviewed module does: the managing device (and a recovery) goes back to the newest copy of use and names the newer ones; any other device gets the error. `s.junk`: copy number -> what is
     * wrong with it. `s.broken`: that is wrong with every copy. */
    const look = (pin) => {
      if (!head()) refuse('nothing_published'); if (!s.members.has(device.kid) && device.kid !== s.recovery) refuse(s.out.has(device.kid) ? 'device_revoked' : 'key_refused');
      const passed = [], wrong = (n) => s.broken ?? s.junk.get(n) ?? (s.copies[n - 1] ? null : 'copy_missing');
      for (let n = head(); n; n--) { const code = wrong(n); if (!code) return { n, passed, kept: [...passed, ...(pin.passed ?? []).filter((o) => !passed.some((q) => q.copy === o.copy))] }; passed.push({ copy: 'commit:' + n, time: 1000 + n, kid: 'kid:signer', code }); if (s.admin !== device.kid) break; }
      return refuse(passed[0].code, { copy: passed[0].copy, kid: 'kid:signer', found: 'a field of a later version' });
    };
    const newest = async (store) => { const pin = await readPin(store), { n, passed, kept } = look(pin), c = s.copies[n - 1]; await put(store, { base: n, passed: kept }); return { bytes: c.bytes.slice(), copy: 'commit:' + n, time: c.time, passed }; };
    /** A step of the managing device puts the newest copy of use on top. */
    const again = async (store) => { const pin = await readPin(store), { n, kept } = look(pin); s.copies.push({ ...s.copies[n - 1] }); await put(store, { base: pin.base === n ? head() : pin.base, passed: kept }); };
    return {
      kit: async () => { await readPin(store); return kit(); },
      status: async () => { const { passed = [] } = await readPin(store); return { library: 'library:1', admin: s.admin, members: [...s.members], recovery: s.recovery, passed }; },
      sync: () => store.lock(async () => { await call(service); await readPin(store); return { head: 'commit:' + head(), sequence: head() }; }),
      restore: () => store.lock(async () => { await call(service); await readPin(store); return newest(store); }),
      publish: (bytes, { after } = {}) => store.lock(async () => {
        await call(service); const pin = await readPin(store), from = head();
        if (s.out.has(device.kid)) refuse('device_revoked');
        let base = pin.base, kept = pin.passed ?? [], none = false;
        if (from && base !== from) {
          if (s.admin !== device.kid || !['commit:' + base, 'commit:' + from].includes(after)) refuse('copy_newer');
          try { const got = look(pin); if (!got.passed.length || got.n !== base) refuse('copy_newer'); kept = got.kept; } catch (e) { if (e.code === 'copy_newer' || after !== 'commit:' + from) throw e; none = true; }
        } else if (from && after !== 'commit:' + from) refuse('copy_newer');
        if (!s.members.has(device.kid)) refuse('key_refused');
        await put(store, { ...pin, pending: true }); await s.cut('before'); await tick();
        if (head() !== from) refuse('copy_newer');
        s.copies.push({ bytes: bytes.slice(), time: 1000 + from }); await s.cut('after');
        await put(store, { base: head(), passed: kept }); if (none) s.broken = null; return { copy: 'commit:' + head() };
      }),
      deleteOlder: () => store.lock(async () => { await call(service); s.deletions++; const deleted = s.copies.slice(0, -1).filter(Boolean).length; s.copies.fill(null, 0, -1); return { deleted, skipped: [], note: 'a field of a later version' }; }),   // as in 8c44a9b: it does not look at the device list
      changeRecovery: (publicKeys) => store.lock(async () => { await call(service); if (s.admin !== device.kid) refuse('not_administrator'); await again(store); s.recovery = 'kid:' + publicKeys; }),
      accept: (request, { kid }) => store.lock(async () => { await call(service); if (s.admin !== device.kid) refuse('not_administrator'); if (request.kid !== kid) refuse('device_not_approved'); s.members.add(kid); return kit(); }),
      revoke: (kid) => store.lock(async () => { await call(service); if (s.admin !== device.kid) refuse('not_administrator'); await again(store); s.members.delete(kid); s.out.add(kid); return kit(); }),
    };
  };
  s.platform = {
    connect: ({ base, token }) => { if (!base.startsWith('https:')) refuse('service_not_private'); return { token }; },
    newDevice: (seeds) => { assert.ok(['ed25519', 'mldsa65', 'xwing'].every((k) => seeds[k].length === 32)); return { kid: 'kid:' + hex(seeds.ed25519).slice(0, 16), publicKeys: hex(seeds.ed25519).slice(0, 16) }; },
    openHosted,
    async createHosted({ service, store, device, recovery }) { await put(store, { base: 0 }); await call(service); s.admin = device.kid; s.members.add(device.kid); s.recovery = recovery && 'kid:' + recovery; return openHosted({ service, store, device }); },
    async proposeDevice({ service, device }) { await call(service); return { kid: device.kid }; },
    async joinHosted({ service, store, device }) { await put(store, { base: 0 }); return openHosted({ service, store, device }); },
    async recoverHosted({ service, store, device, recoveryDevice }) {
      await put(store, { base: 0 });
      try { await call(service); if (recoveryDevice.kid !== s.recovery) refuse('recovery_mismatch'); } catch (e) { await store.write(null); throw e; }
      s.members = new Set([device.kid]); s.admin = device.kid; const hosted = openHosted({ service, store, device }); return { hosted, ...await hosted.restore() };
    },
  };
  return s;
}
const mutex = () => { let last = Promise.resolve(); return (fn) => { const run = last.then(fn); last = run.catch(() => {}); return run; }; };
/** A browser: its storage, one lock for its tabs, and as many tabs as asked for. `opened` counts nothing: a new tab reads the storage again, as a reload does. */
function browser(service, options = {}) {
  const real = memoryStorage(), store = options.store ?? createAppStorage({ realLocal: real, realSession: memoryStorage() }), lock = mutex(), documents = new Map();
  const tab = (more = {}) => { const page = hostedHost(store, { documents, ...options, ...more }); return { ...page, copy: createHostedCopy({ platform: service.platform, storage: more.storage ?? store, content: more.content ?? page.content, lock: more.lock ?? lock, pause: tick, ...options }) }; };
  return { real, store, tab, record: () => JSON.parse(store.local.getItem(RECORD_KEY)) };
}
const code = (name) => (e) => e instanceof HostedCopyError && e.code === name && e.message === MESSAGES[name] && e.cause === undefined;
async function first(service, more = {}) { const b = browser(service), a = b.tab(); await a.write('one', 'first words'); const recoveryKey = await newRecoveryKey(); return { ...b, ...a, recoveryKey, kit: (await a.copy.start({ address: ADDRESS, token: TOKEN, recoveryKey, ...more })).kit }; }
async function second(service, by, options) {
  const b = browser(service, options), t = b.tab(), asked = await t.copy.proposeThisDevice({ address: ADDRESS, token: TOKEN, library: by.kit.library });
  const kit = await by.copy.acceptDevice(asked.request, { code: asked.code }); await t.copy.join({ kit }); return { ...b, ...t, code: asked.code };
}

test('start, a second device joins, both save in turn, and every chat is on both', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a);
  assert.deepEqual(b.said(), ['first words']);
  await b.write('two', 'from b'); await b.copy.publishNow(); await a.write('three', 'from a'); const done = await a.copy.publishNow();
  assert.deepEqual([done.added, done.tries, done.problems], [1, 2, []]); assert.equal((await b.copy.restore()).added, 1);
  for (const d of [a, b]) assert.deepEqual(d.said().sort(), ['first words', 'from a', 'from b']);
  const status = await b.copy.status({ ask: true }); assert.equal(status.state, 'on'); assert.equal(status.newer, false); assert.equal(status.manages, false); assert.equal(status.recovery, true); assert.equal(status.devices.length, 2);
});

test('unchanged chats are the same bytes again, and documents are only in it when asked for or already there', async () => {
  const s = standIn(), a = await first(s); await a.copy.publishNow(); assert.deepEqual(s.copies[0].bytes, s.copies[1].bytes);
  a.documents.set('d', { id: 'd', name: 'n.txt', kind: 'text', text: 'document words', size: 1 });
  const has = () => new TextDecoder().decode(s.copies.at(-1).bytes).includes('document words');
  await a.copy.publishNow(); assert.equal(has(), false); await a.copy.publishNow({ documents: true }); assert.equal(has(), true);
  const b = await second(s, a); assert.ok(b.documents.get('d')); await b.write('two', 'x'); await b.copy.publishNow(); assert.equal(has(), true, 'a device that got documents does not drop them from the copy');
});

test('one chat continued on two devices: neither text is lost, and going back and forth adds nothing more', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a);
  await a.write('one', 'more on a'); await a.copy.publishNow(); await b.write('one', 'more on b'); await b.copy.publishNow();
  const counts = []; for (let i = 0; i < 4; i++) { await a.copy.publishNow(); await a.copy.restore(); await b.copy.publishNow(); await b.copy.restore(); counts.push(a.chats().length, b.chats().length); }
  for (const d of [a, b]) for (const said of ['more on a', 'more on b']) assert.ok(d.said().includes(said));
  assert.deepEqual(counts, Array(8).fill(counts[0])); assert.ok(counts[0] <= 3, String(counts[0]));
  const c = await second(s, a); await a.write('new', '1'); await a.copy.publishNow(); await c.copy.restore(); await a.write('new', '2'); await a.copy.publishNow();
  await c.write('other', 'c'); await c.copy.publishNow(); const before = a.chats().length; await a.copy.restore(); 
  // c had the beginning of the chat: it went on there in place, and nothing comes back to a but c's own chat
  for (const d of [a, c]) assert.deepEqual(d.chats().filter((t) => t.title.startsWith('new')).map((t) => [t.title, t.said.length]), [['new', 2]]); assert.equal(a.chats().length, before + 1);
});

test('a chat carried on by turns on three devices stays one chat, with its title, folder and record of what was sent', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a), c = await second(s, a), all = [a, b, c];
  for (let i = 0; i < 9; i++) { const d = all[i % 3]; const got = await d.copy.restore(); if (i) assert.deepEqual([got.added, got.updated], [0, 1]); await d.write('one', `turn ${i}`); await d.copy.publishNow(); }
  await a.copy.restore(); await b.copy.restore(); await a.edit('one', (t) => { t.title = 'renamed'; t.messages[1].requests = [{ id: 'q', kind: 'chat', origin: 'https://a.example', at: 1, data: { messages: 1 }, state: 'acknowledged', status: 200 }]; }); await a.copy.publishNow();
  await b.write('one', 'last'); const done = await b.copy.publishNow(); assert.equal(done.updated, 1); await c.copy.restore(); await a.copy.restore();
  for (const d of all) { assert.deepEqual(d.chats(), [{ id: 'one', title: 'renamed', said: ['first words', ...Array.from({ length: 9 }, (_, i) => `turn ${i}`), 'last'] }]); assert.equal(d.stored()[0].messages[1].requests[0].id, 'q'); }
});

test('with the page\'s own writer: what came from the copy is stored without an attribution of its own, and the records of the words said here stay', async () => {
  const s = standIn(), a = await first(s), real = memoryStorage(), store = createAppStorage({ realLocal: real, realSession: memoryStorage() }); let page = null;
  const records = (threads) => { page = createEncounters({ storage: store.local, locks: fakeLocks(), watch: ['chatThreads'], coordination: coordFor(store.local, memoryBackend(), { freshMs: 10 }), threads, normalizeThread, newId: () => 'n', showToast() {} }); page.init(); return page; };
  const b = await second(s, a, { store, records }); await b.write('one', 'said on b'); await b.copy.publishNow(); await a.copy.restore(); await a.write('one', 'said on a'); await a.copy.publishNow();
  assert.equal((await b.copy.restore()).updated, 1); await b.write('one', 'and on b again');
  assert.deepEqual(b.chats(), [{ id: 'one', title: 'one', said: ['first words', 'said on b', 'said on a', 'and on b again'] }]);
  assert.deepEqual(page.facade.events({ thread: 'one' }).filter((e) => e.inTranscript).map((e) => e.content.text), ['said on b', 'and on b again']);
});

test('a chat in which a reply is being written is not touched, in this tab or another; a refused save leaves this tab as it was', async () => {
  const s = standIn(), a = await first(s), full = { now: false }, b = await second(s, a, { refuse: (what) => what === 'threads' && full.now }), later = b.tab();
  await b.edit('one', (t) => { t.messages.push({ id: 'r', role: 'assistant', content: 'half', at: 1, status: 'streaming' }); }); await a.edit('one', (t) => { t.title = 'renamed'; }); await a.copy.publishNow();
  const was = JSON.stringify(b.stored()); for (const tab of [b, later]) { await assert.rejects(tab.copy.restore(), code('reply_running')); await assert.rejects(tab.copy.publishNow(), code('reply_running')); } assert.equal(JSON.stringify(b.stored()), was);
  await b.edit('one', (t) => { t.messages[1].content = 'half and whole'; delete t.messages[1].status; }); await b.copy.publishNow(); await a.copy.restore();
  for (const d of [a, b]) assert.deepEqual(d.chats(), [{ id: 'one', title: 'renamed', said: ['first words', 'half and whole'] }]);
  await a.write('one', 'more'); await a.copy.publishNow(); const shown = JSON.stringify(b.host.threads()); full.now = true; await assert.rejects(b.copy.restore(), code('not_saved_here')); assert.equal(JSON.stringify(b.host.threads()), shown);
  full.now = false; assert.equal((await b.copy.restore()).updated, 1); assert.deepEqual(b.chats(), a.chats());
});

test('concurrency: one chat is continued by two tabs of each of two devices at the same moment; every word is on both devices and it settles', async () => {
  for (let round = 0; round < REPEAT; round++) {
    const s = standIn(), a = await first(s), b = await second(s, a), words = ['first words'];
    for (let i = 0; i < 3; i++) await Promise.all([a, b].map(async (d, k) => {
      const tabs = [d.tab(), d.tab()]; await tabs[0].write('one', `${k} ${i}`); words.push(`${k} ${i}`);
      const got = await Promise.allSettled(tabs.map((t) => (i % 2 ? t.copy.publishNow() : t.copy.restore().then(() => t.copy.publishNow())))); for (const g of got) if (g.reason) assert.equal(g.reason.code, 'not_saved_here', g.reason.stack);
    }));
    for (let i = 0; i < 3; i++) for (const d of [a, b]) await d.tab().copy.publishNow(); const end = JSON.stringify([a.chats(), b.chats()]);
    for (let i = 0; i < 3; i++) for (const d of [a, b]) await d.tab().copy.publishNow(); assert.equal(JSON.stringify([a.chats(), b.chats()]), end);
    for (const d of [a, b]) { assert.deepEqual([...new Set(d.said())].sort(), [...words].sort()); assert.ok(d.chats().length <= 7, String(d.chats().length)); }
  }
});

test('concurrency: five devices, and two tabs of each of two, save at the same moment; no chat is lost', async () => {
  for (let n = 0; n < REPEAT; n++) {
    const s = standIn(), a = await first(s), devices = [a]; for (let i = 0; i < 4; i++) devices.push(await second(s, a));
    const tabs = devices.flatMap((d, i) => (i < 2 ? [d.tab(), d.tab()] : [d.tab()]));
    await Promise.all(tabs.map(async (t, i) => { await t.write('chat ' + i, 'words ' + i); let last; for (let k = 0; k < 4; k++) { try { return await t.copy.publishNow(); } catch (e) { last = e; assert.equal(e.code, 'copy_newer'); } } throw last; }));
    const got = new Set(JSON.parse(new TextDecoder().decode(s.copies.at(-1).bytes)).threads.flatMap((t) => t.messages.map((m) => m.content)));
    for (let i = 0; i < tabs.length; i++) assert.ok(got.has('words ' + i), `round ${n}: words ${i}`);
  }
});

test('a stale tab does not take another tab\'s restored chats out of the copy', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a), stale = a.tab(), other = a.tab();
  await b.write('two', 'from b'); await b.copy.publishNow(); await other.copy.restore(); await stale.write('three', 'late'); await stale.copy.publishNow();
  assert.match(new TextDecoder().decode(s.copies.at(-1).bytes), /from b/);
});

test('it ends: a service that always has something newer gets a bounded number of tries', async () => {
  const s = standIn(), a = await first(s); let n = 0;
  s.cut = async (at) => { if (at === 'before') { n++; s.copies.push({ ...s.copies.at(-1) }); } }; await assert.rejects(a.copy.publishNow(), code('copy_newer')); assert.equal(n, 6);
});

test('stopped at any storage write or on either side of the commit: the next page goes on and nothing is lost', async () => {
  let stops = 0;
  for (let at = 1; ; at++) {
    const s = standIn(), a = await first(s), b = await second(s, a); await b.write('two', 'from b'); await b.copy.publishNow(); await a.write('three', 'from a');
    let n = 0, stopped = false; const die = () => { if (++n === at) { stopped = true; throw new Error('the page is gone'); } if (stopped) throw new Error('the page is gone'); };
    s.cut = die; const dying = { local: { getItem: (k) => a.store.local.getItem(k), setItem: (k, v) => { if (k === RECORD_KEY) die(); a.store.local.setItem(k, v); }, removeItem: () => die() }, flush: async () => {}, readOnly: false, blocked: [], held: [], epoch: a.store.epoch, stats: { failures: 0 } };
    const gone = a.tab({ storage: dying }); await gone.copy.publishNow().catch(() => {}); if (!stopped) break; stops++; s.cut = () => {};
    assert.ok((await b.copy.restore()).complete, 'the last copy is readable'); const again = a.tab(); await again.copy.publishNow(); await b.copy.restore();
    for (const d of [again, b]) assert.deepEqual([...new Set(d.said())].sort(), ['first words', 'from a', 'from b'], 'stop ' + at);
  }
  assert.ok(stops >= 6, String(stops));
});

test('a removed device cannot read; all devices lost, the recovery key brings the chats back; a wrong key or token leaves nothing behind', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a), stays = await second(s, a); const kit = await a.copy.revokeDevice(b.code); await a.write('two', 'later'); await a.copy.publishNow();
  await assert.rejects(b.copy.restore(), code('device_revoked')); await assert.rejects(b.copy.publishNow(), code('device_revoked')); await stays.write('three', 'from the one that stays'); await stays.copy.publishNow(); assert.ok(!b.said().includes('later')); await assert.rejects(b.copy.revokeDevice('x'), code('not_administrator'));
  const c = browser(s), t = c.tab(), copies = s.copies.length;
  await assert.rejects(t.copy.recover({ address: ADDRESS, token: TOKEN, recoveryKey: await newRecoveryKey(), kit }), code('recovery_mismatch'));
  await assert.rejects(t.copy.recover({ address: ADDRESS, token: 'wrong', recoveryKey: a.recoveryKey, kit }), code('unauthorized'));
  await assert.rejects(t.copy.recover({ address: ADDRESS, token: TOKEN, recoveryKey: a.recoveryKey.slice(0, -1), kit }), code('recovery_key_unreadable'));
  await assert.rejects(t.copy.start({ address: ADDRESS, token: 'wrong', recoveryKey: null }), code('nothing_to_copy')); await t.write('own', 'mine');
  await assert.rejects(t.copy.start({ address: ADDRESS, token: 'wrong', recoveryKey: null }), code('unauthorized'));
  assert.equal(c.real.getItem(RECORD_KEY), null); assert.deepEqual(t.said(), ['mine']); assert.equal(s.copies.length, copies); assert.deepEqual(await t.copy.status(), { state: 'off' });
  await t.copy.recover({ address: ADDRESS, token: TOKEN, recoveryKey: ' ' + a.recoveryKey + '\n', kit }); assert.deepEqual(t.said().sort(), ['first words', 'from the one that stays', 'later', 'mine']);
  const before = JSON.stringify(c.record()); s.token = 'another'; await assert.rejects(t.copy.publishNow(), code('unauthorized')); assert.equal(JSON.stringify(c.record()), before); await t.copy.setToken('another'); await t.copy.publishNow();
});

test('what could not be put back stops the next copy, until the person says to go on', async () => {
  const s = standIn(), a = await first(s, { documents: true }), b = await second(s, a); let full = true; const small = b.tab({ refuse: (what) => full && what === 'docs' });
  a.documents.set('d', { id: 'd', name: 'plan.txt', kind: 'text', text: 'long plan', size: 1 }); await a.copy.publishNow(); const n = s.copies.length;
  assert.equal((await small.copy.restore()).complete, false); await small.write('two', 'b');
  await assert.rejects(small.copy.publishNow(), (e) => code('copy_incomplete')(e) && e.problems[0].name === 'plan.txt'); assert.equal(s.copies.length, n);
  full = false; await small.copy.publishNow(); assert.match(new TextDecoder().decode(s.copies.at(-1).bytes), /long plan/);
  const refused = b.tab({ refuse: (what) => what === 'threads' }); await assert.rejects(refused.copy.publishNow(), code('not_saved_here'));
});

test('a copy from a newer version, or one that is no backup, changes nothing; too much content is refused before anything is sent', async () => {
  const s = standIn(), a = await first(s), bytes = (v) => new TextEncoder().encode(v), before = a.said();
  for (const [text, name] of [['{"format":"plc-backup/9"}', 'newer_format'], ['{"format":"plc-history/1","threads":[]}', 'copy_unreadable'], ['private words', 'copy_unreadable']]) { s.copies.push({ bytes: bytes(text), time: 1 }); await assert.rejects(a.copy.restore(), code(name)); await assert.rejects(a.copy.publishNow(), code(name)); }
  assert.deepEqual(a.said(), before);
  const n = s.copies.length, big = 'x'.repeat(MAX_CONTENT_BYTES), huge = a.tab({ content: { ...a.content, build: async () => ({ threads: [big], exportedAt: 1 }) } }); await assert.rejects(huge.copy.publishNow(), code('content_too_large')); assert.equal(s.copies.length, n);
});

test('with the vault on the record is sealed; seeds and token are in no backup, status, error or kit', async () => {
  const adapter = createMemoryAdapter(), vault = createVault({ adapter }), real = memoryStorage(), store = createAppStorage({ realLocal: real, realSession: memoryStorage() }); store.attach(await vault.create('pass phrase', { iterations: 1000 }), { adapter });
  const s = standIn(), b = browser(s, { store }), t = b.tab(); await t.write('one', 'words'); const recoveryKey = await newRecoveryKey(), started = await t.copy.start({ address: ADDRESS, token: TOKEN, recoveryKey });
  const { seeds, token } = b.record(), secrets = [...Object.values(seeds), token, recoveryKey.slice(25, 60)]; assert.equal(token, TOKEN);
  assert.equal(real.getItem(RECORD_KEY), null); const raw = JSON.stringify(adapter.raw(), (k, v) => (ArrayBuffer.isView(v) || v instanceof ArrayBuffer ? Buffer.from(v.buffer ?? v).toString('latin1') : v)); assert.ok(raw.length > 1000);
  s.fault = 'some_new_code'; const errors = [await t.copy.publishNow().catch((e) => e), await t.copy.setToken().catch((e) => e)]; assert.deepEqual([errors[0].code, errors[0].detail], ['unexpected', 'some_new_code']); s.fault = null;
  await assert.rejects(t.copy.publishNow(), code('token_needed')); await t.copy.setToken(TOKEN);
  const seen = [raw, JSON.stringify(started), JSON.stringify(await t.copy.status()), JSON.stringify(await t.copy.kit()), JSON.stringify(await t.backups.buildBackup(true)), new TextDecoder().decode(s.copies[0].bytes), ...errors.map((e) => String(e?.stack) + JSON.stringify(e ?? null))];
  for (const text of seen) for (const secret of secrets) assert.equal(text.includes(secret), false);
  const later = createAppStorage({ realLocal: real, realSession: memoryStorage() }); later.attach(await createVault({ adapter }).unlock('pass phrase'), { adapter }); assert.deepEqual(JSON.parse(later.local.getItem(RECORD_KEY)).seeds, seeds);
  store.setRememberKeys(false); await t.copy.setToken('for this visit'); assert.equal(b.record().token, null); s.token = 'for this visit'; await t.copy.publishNow();
  s.cut = async (at) => { if (at === 'before') store.detach(); }; await t.write('two', 'x'); await assert.rejects(t.copy.publishNow(), HostedCopyError); assert.equal(real.getItem(RECORD_KEY), null, 'the seeds are not written into open storage when the vault goes away');
});

test('a tab that cannot save does nothing; a sign-in function is asked and never stored; another set-up is refused', async () => {
  const s = standIn(), a = await first(s), readOnly = a.tab({ storage: { ...a.store, local: a.store.local, readOnly: true, blocked: [], held: [], epoch: 0, stats: { failures: 0 } } });
  await assert.rejects(readOnly.copy.publishNow(), code('read_only_tab')); await assert.rejects(a.copy.start({ address: ADDRESS, token: TOKEN, recoveryKey: null }), code('pin_exists')); await assert.rejects(a.copy.start({ address: ADDRESS, token: TOKEN }), code('recovery_choice_required'));
  let asked = 0, open = true; const signIn = { address: ADDRESS, ready: () => open, token: () => { asked++; return TOKEN; }, end() { open = false; } }, b = browser(standIn(), { signIn }), t = b.tab(); await t.write('one', 'x');
  await assert.rejects(t.copy.start({ address: 'nonsense', token: TOKEN, recoveryKey: null }), code('address_invalid')); await assert.rejects(t.copy.start({ address: 'http://library.example', token: TOKEN, recoveryKey: null }), code('service_not_private')); await assert.rejects(t.copy.publishNow(), code('not_started'));
  
  await assert.rejects(t.copy.start({ address: 'https://other.example', signedIn: true, recoveryKey: null }), code('service_other')); assert.equal(asked, 0, 'the token goes to no other address');
  await t.copy.start({ signedIn: true, recoveryKey: null }); assert.ok(asked > 0); assert.equal(b.record().token, null); assert.equal(b.record().signIn, true); assert.equal((await t.copy.status()).tokenNeeded, false);
  open = false; const ended = await t.copy.status(); assert.deepEqual([ended.signIn, ended.tokenNeeded, ended.state], [true, true, 'on']); await assert.rejects(t.copy.publishNow(), code('sign_in_needed')); open = true; await t.copy.publishNow();
  await t.copy.forget(); assert.deepEqual(await t.copy.status(), { state: 'off' }); assert.deepEqual(t.said(), ['x']);
});

test('every code of Platform\'s tables has one plain sentence that says what to do', () => {
  // foundation/private-archive/README.md and BROWSER.md at b4e4f29; the e2e script reads the tables themselves
  const codes = 'service_unreachable service_unavailable hosted_busy copy_newer copy_not_restored archive_rolled_back copy_merge_only signer_unknown copy_missing copy_altered history_changed answer_false answer_invalid keys_substituted device_inserted device_not_approved not_administrator removal_unfinished removal_unproven key_refused recovery_position_changed head_changed membership_changed time_window_invalid not_sent quota_exceeded not_found pin_exists pin_missing pin_invalid unauthorized nothing_published recovery_mismatch list_refused feature_unavailable bytes_required device_revoked device_known device_unknown request_unknown keys_invalid cannot_revoke_self upload_refused object_too_large kit_invalid service_not_private recovery_choice_required unexpected';
  for (const c of codes.split(' ')) assert.ok(MESSAGES[c], c);
  for (const [c, text] of Object.entries(MESSAGES)) { assert.match(text, /^[A-Z].*\.$/, c); assert.doesNotMatch(text, /\b(pin|kid|kit|epoch|head|commit)\b|[_{}]/, c); assert.ok(text.length < 200, c); }
});

test('the recovery is tested without changing anything, here or at the service, and only the present key opens the copy', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a), now = () => JSON.stringify([a.record(), a.said(), s.copies.length, [...s.members], s.recovery, s.admin]);
  const { filing, ...file } = await a.copy.recoveryFile(a.recoveryKey); assert.deepEqual(file, { address: ADDRESS, library: 'library:1', recoveryKey: a.recoveryKey, kit: a.kit });
  assert.equal((await a.copy.status()).fileCurrent, null); await a.copy.recoveryFileSaved({ filing }); assert.equal((await a.copy.status()).fileCurrent, true); assert.ok(!JSON.stringify(a.record()).includes(a.recoveryKey), 'the key is not kept');
  const before = now(), tested = await a.copy.testRecovery(file); assert.deepEqual(tested.found.threads.map((t) => t.messages[0].content), ['first words']); assert.equal(now(), before);
  await assert.rejects(a.copy.testRecovery({ ...file, recoveryKey: await newRecoveryKey() }), code('recovery_mismatch')); await assert.rejects(a.copy.testRecovery({ ...file, kit: { library: 'library:2' } }), code('kit_invalid')); await assert.rejects(a.copy.testRecovery({ ...file, recoveryKey: 'x' }), code('recovery_key_unreadable'));
  s.fault = 'signer_unknown'; await assert.rejects(a.copy.testRecovery(file), code('recovery_file_old')); s.fault = null; assert.equal(now(), before);
  await a.copy.revokeDevice(b.code); assert.equal((await a.copy.status()).fileCurrent, false, 'the devices changed: the file is old');
  const next = await newRecoveryKey(); await a.copy.changeRecovery(next); await assert.rejects(a.copy.testRecovery(file), code('recovery_mismatch')); await assert.rejects(a.copy.recoveryFile(a.recoveryKey), code('recovery_mismatch'));
  await a.copy.testRecovery({ ...file, recoveryKey: next }); await assert.rejects(browser(s).tab().copy.testRecovery(file), code('not_started'));
});

test('a request is kept until this device has joined, and is the same one when it is asked for again', async () => {
  const s = standIn(), a = await first(s), b = browser(s), t = b.tab(), ask = () => t.copy.proposeThisDevice({ address: ADDRESS, token: TOKEN, library: a.kit.library });
  const asked = await ask(); assert.deepEqual(await ask(), asked); const state = await b.tab().copy.status(); assert.deepEqual([state.state, state.request, state.code], ['ask', asked.request, asked.code]);
  await t.copy.join({ kit: await a.copy.acceptDevice(asked.request, { code: asked.code }) }); assert.ok(!('request' in b.record()));
});

test('what is carried by hand: each text is read back as what it is, and anything else is refused in one plain sentence', () => {
  const all = { recovery: { address: ADDRESS, library: 'l', recoveryKey: 'k', kit: { library: 'l' } }, invitation: { address: ADDRESS, library: 'l' }, request: { library: 'l', code: 'c', request: { a: 1 } }, answer: { library: 'l', kit: { library: 'l' } } };
  for (const [kind, content] of Object.entries(all)) {
    const text = writeHostedFile(kind, { ...content, token: TOKEN, filing: 'x' }); assert.ok(!text.includes(TOKEN)); assert.deepEqual(readHostedFile(kind, text), { format: 'plc-hosted-copy/1', kind, ...content });
    for (const other of Object.keys(all)) if (other !== kind) assert.throws(() => readHostedFile(other, text), code('file_other'));
    for (const key of Object.keys(content)) { const less = JSON.parse(text); delete less[key]; assert.throws(() => readHostedFile(kind, JSON.stringify(less)), code('file_unreadable')); }
    assert.throws(() => readHostedFile(kind, text.slice(0, -5)), code('file_unreadable')); assert.throws(() => readHostedFile(kind, text.replace('/1"', '/2"')), code('file_newer'));
  }
  for (const text of ['', 'null', '[]', '{}', '{"format":"plc-backup/1"}', '{"format":"plc-hosted-copy/1","kind":"toString"}']) assert.throws(() => readHostedFile('recovery', text), code('file_unreadable'), text);
});

test('a newest copy that is not good: every step says so, and no older copy is deleted until the newest is good again', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a); await a.write('two', 'more'); await a.copy.publishNow(); const copies = s.copies.length; assert.ok(copies > 1);
  for (const broken of ['copy_altered', 'copy_missing', 'list_refused']) {
    s.broken = broken; assert.ok(NEWEST_BROKEN.has(broken)); const before = [a.said(), a.record().copy];
    for (const step of [() => a.copy.checkNewest(), () => a.copy.deleteOlder(), () => a.copy.restore(), () => a.copy.revokeDevice(b.code), async () => a.copy.changeRecovery(await newRecoveryKey())]) await assert.rejects(step(), code(broken));
    assert.deepEqual([s.copies.length, s.deletions, s.members.size], [copies, 0, 2]); assert.deepEqual([a.said(), a.record().copy], before);
  }
  s.broken = null; const good = s.copies.at(-1).bytes, spoil = (change) => { const d = JSON.parse(new TextDecoder().decode(good)); change(d); s.copies.at(-1).bytes = new TextEncoder().encode(JSON.stringify(d)); };
  for (const [bytes, name] of [[() => { s.copies.at(-1).bytes = good.slice(0, 40); }, 'copy_unreadable'], [() => spoil((d) => { d.threads = []; }), 'newest_damaged'], [() => spoil((d) => { d.threads[0].messages = 'x'; }), 'newest_damaged'], [() => spoil((d) => { d.format = 'plc-backup/9'; }), 'newer_format']]) {
    bytes(); for (const step of ['checkNewest', 'deleteOlder']) await assert.rejects(a.copy[step](), (e) => code(name)(e) || (name === 'newest_damaged' && code('copy_unreadable')(e)), name); assert.deepEqual([s.copies.length, s.deletions], [copies, 0], name);
  }
  s.copies.at(-1).bytes = good; assert.ok((await a.copy.checkNewest()).savedAt > 0); assert.equal(s.deletions, 0, 'a check deletes nothing');
  assert.equal((await a.copy.deleteOlder()).deleted, copies - 1); assert.deepEqual([s.copies.filter(Boolean).length, s.deletions], [1, 1]);
  await b.write('three', 'after the check'); await b.copy.publishNow(); await a.copy.checkNewest(); await a.write('four', 'x'); await a.copy.publishNow(); assert.ok(a.said().includes('after the check'), 'a check does not count as having brought the copy in');
});

test('the managing device goes back past useless copies: the chats stay, the person is told once, and an older copy is not deleted', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a); await b.write('two', 'only in the damaged one'); await b.copy.publishNow(); const bad = s.copies.length; s.junk.set(bad, 'copy_altered');
  const got = await a.copy.restore(); assert.deepEqual([got.added, a.said()], [0, ['first words']]); assert.deepEqual((await b.copy.restore().catch((e) => e)).code, 'copy_altered', 'the other device is told to use the managing one');
  let { skipped } = await a.copy.status(); assert.deepEqual(skipped, [{ copy: 'commit:' + bad, savedAt: (1000 + bad) * 1000, device: 'kid:signer', code: 'copy_altered' }]);
  for (const step of ['checkNewest', 'deleteOlder']) await assert.rejects(a.copy[step](), code('copy_altered'), step); assert.deepEqual([s.copies.length, s.deletions], [bad, 0]);
  await a.copy.revokeDevice(b.code); assert.ok(!s.members.has(b.code)); await a.copy.changeRecovery(await newRecoveryKey()); assert.ok((await a.copy.checkNewest()).savedAt > 0, 'a step put a good copy on top');
  await a.copy.skippedSeen(skipped[0].copy); ({ skipped } = await a.copy.status()); assert.deepEqual(skipped, []);
  await a.copy.publishNow(); s.junk.set(s.copies.length, 'key_refused'); await a.copy.restore(); await a.write('three', 'x'); const done = await a.copy.publishNow(); assert.equal(done.replaced, false); assert.ok((await a.copy.checkNewest()).savedAt > 0);
  ({ skipped } = await a.copy.status()); assert.deepEqual(skipped.map((p) => p.code), ['key_refused'], 'a later one is told again, the one that was read is not');
});

test('a useless newest copy on the managing device: a check says the newest is not good, whatever the reason', async () => {
  for (const [why, said] of [['copy_missing', 'copy_missing'], ['list_refused', 'list_refused'], ['key_refused', 'newest_damaged']]) { const s = standIn(), a = await first(s); await a.write('two', 'x'); await a.copy.publishNow(); s.junk.set(s.copies.length, why); for (const step of ['checkNewest', 'deleteOlder']) await assert.rejects(a.copy[step](), code(said)); assert.equal(s.deletions, 0); }
});

test('no copy at the service is of any use: saving on the managing device puts the chats here on top; another device only says so', async () => {
  const s = standIn(), a = await first(s), b = await second(s, a); await b.write('two', 'b'); await b.copy.publishNow(); s.broken = 'copy_missing'; const there = s.copies.length;
  await assert.rejects(b.copy.publishNow().then(() => b.copy.restore()), code('copy_missing')); const copies = s.copies.length; s.broken = 'copy_missing';
  const done = await a.copy.publishNow(); assert.equal(done.replaced, true); assert.equal(s.copies.length, copies + 1); assert.ok(there <= copies); await a.copy.checkNewest();
  await b.write('three', 'later'); const next = await b.copy.publishNow(); assert.equal(next.replaced, false); await a.copy.restore(); for (const d of [a, b]) assert.deepEqual(d.said().sort(), ['b', 'first words', 'later'], 'and nothing that a device still had is lost');
});
