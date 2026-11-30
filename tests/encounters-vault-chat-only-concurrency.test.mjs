// T1640 review round. The multi-actor 4/8/16 x 20 repeat test (R4), the byte-identity tests (R2) and the turning-off refusal tests (R3) and the two guards that chat-only saves must not
// bypass (a lost exclusive writer, a locked session) were written by the independent reviewer of work/t1640-reading-fixes (a fork of the plc session that did not write the change);
// the plc session took them into the suite as they were, with this header. They share the cooperative limits of the other encounter suites (an in-process first-come lock and the memory adapter).
// Stated invariants for R4: every save either succeeds or is refused with a stated code and none throws; the plain ledger is, at the end, byte for byte its original, or its repaired original,
// or gone with its records in the vault; every chat an actor saved successfully is in the vault.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createEncounters, LEDGER_KEY } from '../chat/encounters/encounters.mjs';
import { createMemoryAdapter } from '../chat/vault/vault-db.mjs';
import { createVault } from '../chat/vault/vault.mjs';
import { createAndMigrate, createAppStorage, memoryStorage } from '../chat/vault/vault-store.mjs';
import { fakeLocks, msg, normalizeThread, thread } from './helpers/encounters-env.mjs';

const PASSWORD = 'synthetic vault test';
const CHAT_KEY = 'chatThreads';

function setup({ exclusive } = {}) {
  const adapter = createMemoryAdapter();
  const realLocal = memoryStorage();
  const realSession = memoryStorage();
  const vault = createAppStorage({ realLocal, realSession });
  const locks = fakeLocks();
  const flags = { ledgerBlocked: false, exclusive: exclusive ?? null };
  const toasts = [];
  function actor() {
    const threads = JSON.parse(vault.local.getItem(CHAT_KEY) || '[]').map(normalizeThread);
    const enc = createEncounters({
      vault, storage: vault.local, locks, threads: () => threads, normalizeThread,
      vaultOn: () => vault.active, exclusiveWriter: () => (flags.exclusive === null ? vault.exclusive : flags.exclusive), now: () => 1000,
      isLedgerBlocked: () => flags.ledgerBlocked, showToast: (text) => toasts.push(text),
    });
    return { threads, enc };
  }
  async function enable() {
    const { session } = await createAndMigrate({ passphrase: PASSWORD, adapter, realLocal, realSession, iterations: 1000 });
    vault.attach(session, { lease: { supported: true, owned: true }, adapter });
    return session;
  }
  return { actor, vault, realLocal, realSession, adapter, enable, flags, toasts };
}

async function plainThenVault(damage, { extraMessages = false } = {}) {
  const ctx = setup();
  const { enc, threads } = ctx.actor();
  await enc.init();
  threads.push(thread('before', [msg('first', 'user', 'unencrypted example')]));
  assert.equal((await enc.saveThreads()).ok, true);
  if (extraMessages) {
    threads[0].messages.push(msg('second', 'user', 'another'));
    assert.equal((await enc.saveThreads()).ok, true);
  }
  let text = ctx.realLocal.getItem(LEDGER_KEY);
  if (damage) {
    if (typeof damage === 'string') text = damage;
    else { const ledger = JSON.parse(text); damage(ledger); text = JSON.stringify(ledger); }
    ctx.realLocal.setItem(LEDGER_KEY, text);
  }
  const session = await ctx.enable();
  return { ctx, session, ledgerText: text };
}
const stored = (session) => session.readChatProjection();

const CLASSES = [
  ['unknown field', (l) => { l.futureField = { a: 1 }; }],
  ['missing chat', (l) => { l.encounters['enc:gone'] = { id: 'enc:gone', thread: 'gone', createdAt: 1, seq: 0, msgs: {}, origin: 'local' }; }],
  ['intent', (l) => { l.intent = { id: 'x', kind: 'commit', startedAt: 1, threads: {}, removed: [], sweep: [], undo: {} }; }],
  ['malformed', '{ not json'],
  ['newer', (l) => { l.v = 99; }],
];

for (const [name, damage] of CLASSES) {
  test(`R2 ${name}: edit, delete and Clear leave the plain ledger byte-identical and nothing is converted`, async () => {
    const { ctx, session, ledgerText } = await plainThenVault(damage);
    const { enc, threads } = ctx.actor();
    await enc.prepare(); await enc.init();
    threads.push(thread('b', [msg('b1', 'user', 'x')]));
    assert.equal((await enc.saveThreads()).ok, true);
    threads.find((t) => t.id === 'b').messages.push(msg('b2', 'user', 'edit/append'));
    assert.equal((await enc.saveThreads()).ok, true);
    threads.find((t) => t.id === 'b').messages.splice(0, 1);   // delete a message
    assert.equal((await enc.saveThreads()).ok, true);
    threads.splice(threads.findIndex((t) => t.id === 'before'), 1);   // delete the chat the ledger talks about
    assert.equal((await enc.saveThreads()).ok, true);
    assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText, 'ledger bytes after edits and deletes');
    assert.equal((await enc.clearAll()).ok, true);
    assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText, 'ledger bytes after Clear');
    assert.equal((await stored(session)).order.length, 0);
    // a fresh actor after all that still saves
    const next = ctx.actor(); await next.enc.prepare(); await next.enc.init();
    next.threads.push(thread('z', [msg('z1', 'user', 'again')]));
    assert.equal((await next.enc.saveThreads()).ok, true);
    assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText);
  });

  test(`R3 ${name}: turning the vault off is refused and changes nothing`, async () => {
    const { ctx, session, ledgerText } = await plainThenVault(damage);
    const { enc, threads } = ctx.actor();
    await enc.prepare(); await enc.init();
    threads.push(thread('b', [msg('b1', 'user', 'x')]));
    assert.equal((await enc.saveThreads()).ok, true);
    let ran = false;
    await assert.rejects(enc.withTypedRecordsOff(async () => { ran = true; }));
    assert.equal(ran, false, 'the rest of the turning-off must not run');
    assert.equal(ctx.realLocal.getItem(LEDGER_KEY), ledgerText);
    assert.ok((await stored(session)).order.includes('b'));
  });
}

test('R6 a lost exclusive writer still refuses chat-only saves (the guard is not bypassed)', async () => {
  const { ctx, session } = await plainThenVault((l) => { l.futureField = 1; });
  const { enc, threads } = ctx.actor();
  await enc.prepare(); await enc.init();
  ctx.flags.exclusive = false;
  threads.push(thread('x', [msg('x1', 'user', 'must not be written without the lease')]));
  const r = await enc.saveThreads();
  assert.equal(r.ok, false, 'saved without the exclusive writer: ' + JSON.stringify(r));
  assert.equal((await stored(session)).order.includes('x'), false);
});

test('R6b a session that was locked still refuses', async () => {
  const { ctx, session } = await plainThenVault((l) => { l.futureField = 1; });
  const { enc, threads } = ctx.actor();
  await enc.prepare(); await enc.init();
  session.lock();
  threads.push(thread('x', [msg('x1', 'user', 'no session')]));
  const r = await enc.saveThreads();
  assert.equal(r.ok, false, JSON.stringify(r));
});

for (const N of [4, 8, 16]) {
  test(`R4 ${N} actors x 20 repeats: chat-only saves, deletes, Clear and a conversion becoming possible never leave a half state`, async () => {
    for (let rep = 0; rep < 20; rep++) {
      const { ctx, session, ledgerText } = await plainThenVault((l) => { l.futureField = 1; });
      const actors = [];
      for (let i = 0; i < N; i++) { const a = ctx.actor(); await a.enc.prepare(); await a.enc.init(); actors.push(a); }
      const fixedText = (() => { const f = JSON.parse(ledgerText); delete f.futureField; return JSON.stringify(f); })();
      const tasks = actors.map((a, i) => (async () => {
        const id = `c${rep}-${i}`;
        a.threads.push(thread(id, [msg(id + 'm', 'user', 'hello ' + i)]));
        const r = await a.enc.saveThreads();
        if (i === 2) ctx.realLocal.setItem(LEDGER_KEY, fixedText);   // the ledger becomes convertible mid-run
        const r2 = i % 3 === 0 ? (a.threads.push(thread(id + 'x', [msg(id + 'xm', 'user', 'again')])), await a.enc.saveThreads()) : { ok: true };
        return [r, r2];
      })());
      const out = await Promise.all(tasks);
      // every save either succeeded or refused for a stated reason; none threw
      for (const [r, r2] of out) for (const x of [r, r2]) assert.ok(x.ok || x.code, JSON.stringify(x));
      const raw = ctx.realLocal.getItem(LEDGER_KEY);
      const proj = await stored(session);
      if (raw !== null) assert.ok(raw === ledgerText || raw === fixedText, 'ledger bytes changed to something that is neither original nor repaired original');
      else assert.ok(proj.encounters.some(({ id }) => id === 'enc:before'), 'ledger removed but its record is not in the vault');
      // every chat any actor saved successfully is in the vault
      out.forEach(([r], i) => { if (r.ok) assert.ok(proj.order.includes(`c${rep}-${i}`), 'saved chat missing: ' + i); });
      session.lock();
    }
  });
}

