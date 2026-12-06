// T542 in the real app: turning encryption OFF while encrypted conversation records exist writes them back as the plain ledger (docs/ENCOUNTERS.md), in real Chromium on the built app.
// A person's whole path with visible controls only: chats before encryption, encryption on, more chats and a permanent delete while sealed, reload and unlock, then "Turn encryption off";
// the plain storage then holds the chats and the records (the deleted chat's text nowhere), the app keeps saving in plain mode with no refusal, a reload needs no passphrase, and the same
// cycle (on again, off again) gives the same records back. SCOPE: the answering model is the suite's fake provider (tests/e2e/fake-api.mjs): it qualifies the record pathways, not a real model.
// The cut-point cases use real Chromium, with a debugger pause after the native ledger write and host-triggered renderer termination.
//   node scripts/e2e.mjs vault-typed-off
import { launch, assert } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';
import { chromium } from 'playwright';
const ok = (n) => console.log('PASS ' + n);
const profileDir = newProfileDir('vault-typed-off');
const h = await launch({ port: 18551, profileDir });
let { context, page } = h;
const LEDGER = 'plc.encounters.v1', PASSPHRASE = 'correct horse battery staple 542';
const ready = async () => { await page.waitForSelector('#messageInput'); await page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell), null, { timeout: 20000 }); await page.waitForFunction(() => !document.querySelector('#messageInput').disabled); };
const settle = async () => { await page.waitForFunction(() => /^(Response complete\.|Response stopped|The response was interrupted)/.test(document.querySelector('#generationStatus').textContent) && !document.querySelector('#stopGeneration').offsetParent, null, { timeout: 30000 }); };
// Right after Send the previous reply's "Response complete." and hidden Stop are still true, so a wait on them alone returns early and the next click can land while the first send is still
// in flight (the app then rightly ignores it and keeps the text in the composer). Wait for this send's own reply: one more assistant message, no longer streaming (as the mobile suite does).
const send = async (text) => {
  const before = await page.locator('.message.assistant').count();
  await page.fill('#messageInput', text); await page.click('#sendBtn');
  await page.waitForFunction((n) => { const all = [...document.querySelectorAll('.message.assistant')]; const last = all[all.length - 1]; return all.length > n && last && !last.classList.contains('streaming'); }, before, { timeout: 30000 });
  await settle();
};
const until = async (fn, what, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } throw new Error('timed out waiting for ' + what); };
const f = (fn, arg) => page.evaluate(fn, arg);
const threadId = () => page.evaluate(() => window.plcApp.currentThreadId());
const eventsOf = (id) => f((thread) => window.plcApp.encounters.events(thread), id);
const plainState = () => f((L) => ({ chats: JSON.parse(localStorage.getItem('chatThreads') || 'null'), ledgerRaw: localStorage.getItem(L), all: JSON.stringify({ ...localStorage }), marker: localStorage.getItem('plc.vault.v1') }), LEDGER);
// A late save redraws the chat list, which closes an open menu (renderThreadList starts with closeThreadMenu): open it again, as a person would, until the item can be clicked.
const chatMenu = async (text, item) => {
  for (let i = 0; ; i++) {
    await page.locator('#threadList li[data-id]').filter({ hasText: text }).locator('.thread-menu-btn').click();
    try { await page.locator('.thread-menu button', { hasText: item }).click({ timeout: 3000 }); return; } catch (e) { if (i >= 3) throw e; }
  }
};
const openSecurity = async () => { await page.click('button[aria-label="This device menu"]'); await page.click('.shell-pop-row:has-text("Settings")'); await page.click('.settings-nav-item[data-section="security"]'); await page.click('.set-row:has-text("App lock") button'); };
const closeSettings = () => page.click('button[aria-label="Close settings"]').catch(() => {});
const summaryOf = (events) => events.map((e) => (e.content?.text || '') + '|' + e.speaker + '|' + e.state).sort();
const turnOn = async () => {
  await openSecurity();
  await page.check('#lockEncrypt'); await page.check('#recoveryNone'); await page.fill('#lockNew1', PASSPHRASE); await page.fill('#lockNew2', PASSPHRASE); await page.click('.app-dialog button:has-text("Lock the app")');
  const cleanup = page.locator('.app-dialog:has-text("Remove the unencrypted copy")');
  await cleanup.waitFor({ timeout: 30000 }); await cleanup.getByRole('button', { name: 'Remove it', exact: true }).click();
  await page.waitForFunction((L) => !localStorage.getItem('chatThreads') && !localStorage.getItem(L), LEDGER, { timeout: 20000 });
  await closeSettings();
};
const askOff = async () => {
  await openSecurity();
  await page.fill('#lockCurrent', PASSPHRASE);
  await page.click('.app-dialog button:has-text("Turn encryption off")');
  const sure = page.locator('.app-dialog:has-text("Turn encryption off?")');
  await sure.waitFor({ timeout: 10000 });
  const said = await sure.innerText();
  assert(/records of who said what/.test(said), 'the confirmation says the records of who said what come back unencrypted: ' + said.slice(0, 300));
  return sure.getByRole('button', { name: 'Turn it off', exact: true });
};
const turnOff = async () => {
  await (await askOff()).click();
  await page.waitForFunction(() => !localStorage.getItem('plc.vault.v1'), null, { timeout: 60000 });
  await page.locator('.app-dialog:has-text("Turn encryption off?")').waitFor({ state: 'hidden', timeout: 10000 }).catch(() => {});
  await closeSettings();
};
try {
  await ready();

  // 1. a chat before encryption, then encryption on
  await page.click('#newChatBtn'); await send('before encryption question');
  const plainThread = await threadId();
  await until(async () => (await eventsOf(plainThread)).filter((e) => e.state === 'final').length >= 2, 'the plain records of the first chat');
  await turnOn();
  await until(async () => (await eventsOf(plainThread)).length >= 2, 'the first chat records after the move into the vault');

  // 2. while sealed: a second chat that stays, a third that is deleted for good, then reload and unlock
  await page.click('#newChatBtn'); await send('sealed question that stays');
  const keptThread = await threadId();
  await until(async () => (await eventsOf(keptThread)).filter((e) => e.state === 'final').length >= 2, 'the records of the kept chat right after it was sent');   // its saves are done before the next chat opens
  await page.click('#newChatBtn'); await send('sealed question that is deleted');
  const goneThread = await threadId();
  await until(async () => (await eventsOf(goneThread)).filter((e) => e.state === 'final').length >= 2, 'the records of the chat that will be deleted');
  await chatMenu('sealed question that is deleted', 'Delete');
  await page.click('button[aria-label="This device menu"]'); await page.click('.shell-pop-row:has-text("Settings")'); await page.click('.settings-nav-item[data-section="data"]');
  await page.click('.set-row:has-text("Recently deleted") button');
  await chatMenu('sealed question that is deleted', 'Delete permanently');
  await page.locator('.app-dialog').getByRole('button', { name: 'Delete permanently', exact: true }).click();
  await until(async () => !(await eventsOf(goneThread)).length, 'the deleted chat loses its records');
  await closeSettings();
  await page.reload();
  await page.waitForSelector('#lockScreen', { state: 'visible', timeout: 20000 }); await page.fill('#unlockPass', PASSPHRASE); await page.press('#unlockPass', 'Enter'); await page.waitForSelector('#lockScreen', { state: 'hidden', timeout: 30000 });
  await ready();
  // the records are read from the vault after unlock: wait for them like the person's screen does, never read them in the first instant
  const settled = async (id) => until(async () => { const e = await eventsOf(id); return e.filter((x) => x.state === 'final').length >= 2 ? e : null; }, 'the sealed records of a chat after unlock');
  const sealedBefore = { plain: summaryOf(await settled(plainThread)), kept: summaryOf(await settled(keptThread)) };
  assert(sealedBefore.plain.length >= 2 && sealedBefore.kept.length >= 2, 'both surviving chats have their records while sealed: ' + JSON.stringify(sealedBefore));
  const sealedPlain = await plainState();
  assert(!sealedPlain.all.includes('sealed question that stays') && !sealedPlain.ledgerRaw, 'while sealed nothing of the chats or the ledger is in plain storage');
  ok('sealed: chats and records exist only in the vault, one chat deleted for good, reload and unlock');

  // 3. turn encryption off
  await turnOff();
  const off = await plainState();
  assert(off.marker === null, 'the vault marker is gone');
  assert(off.ledgerRaw, 'the plain ledger was written back');
  const ids = off.chats.filter((t) => (t.messages || []).length).map((t) => t.id).sort(); // the app also keeps one empty "New chat"
  assert(JSON.stringify(ids) === JSON.stringify([plainThread, keptThread].sort()), 'exactly the two surviving chats with messages are plain again: ' + JSON.stringify(ids));
  assert(!off.all.includes('sealed question that is deleted'), 'nothing of the chat deleted while sealed is written back (chats or ledger)');
  const ledger = JSON.parse(off.ledgerRaw);
  assert(Object.values(ledger.events).every((e) => e.encounter !== 'enc:' + goneThread), 'the deleted chat has no records in the plain ledger');
  const afterOff = { plain: summaryOf(await eventsOf(plainThread)), kept: summaryOf(await eventsOf(keptThread)) };
  assert(JSON.stringify(afterOff) === JSON.stringify(sealedBefore), 'the records are exactly the ones that were sealed (text, speaker, state): ' + JSON.stringify(afterOff));
  ok('off: the plain ledger and chats equal what was sealed; the deleted chat is nowhere');

  // 4. the app keeps saving in plain mode, and a reload needs no passphrase
  await page.click('#newChatBtn'); await send('plain question after turning off');
  const laterThread = await threadId();
  await until(async () => (await eventsOf(laterThread)).filter((e) => e.state === 'final').length >= 2, 'plain records of a chat saved after turning off');
  const saved = await plainState();
  assert(saved.chats.some((t) => t.id === laterThread) && JSON.parse(saved.ledgerRaw).events && Object.values(JSON.parse(saved.ledgerRaw).events).some((e) => e.content?.text === 'plain question after turning off'), 'the new chat and its records are plain');
  await page.reload(); await ready();
  assert((await page.locator('#lockScreen').isVisible().catch(() => false)) === false, 'no lock screen after reload');
  assert(JSON.stringify(summaryOf(await eventsOf(keptThread))) === JSON.stringify(sealedBefore.kept), 'the records are still there after a reload');
  ok('plain again: saving works with no refusal, and a reload needs no passphrase');

  // 5. on again, off again: the same records come back
  await turnOn();
  const resealed = await until(async () => { const e = summaryOf(await eventsOf(keptThread)); return JSON.stringify(e) === JSON.stringify(sealedBefore.kept) ? e : null; }, 'the records after turning encryption on again');
  assert(resealed.length >= 2, 'turned on again: the records moved into the vault once more');
  await turnOff();
  const again = await plainState();
  assert(again.ledgerRaw && again.marker === null, 'off again: the plain ledger is there');
  assert(JSON.stringify(summaryOf(await eventsOf(keptThread))) === JSON.stringify(sealedBefore.kept) && JSON.stringify(summaryOf(await eventsOf(plainThread))) === JSON.stringify(sealedBefore.plain), 'the second round trip gives the same records');
  ok('round trip: on again and off again give the same records');

  // Force each refusal against the real vault from a known sealed state.
  await turnOn();
  const encryptedBefore = await plainState();
  const missing = await f(async passphrase => {
    const base = '/releases/' + window.APP_BUILD.commit + '/chat/';
    const [{ app }, { createVaultControl }] = await Promise.all([
      import(base + 'vault/vault-store.mjs'), import(base + 'vault/vault-control.mjs')
    ]);
    const control = createVaultControl({ app }); // typed conversion provider deliberately absent
    try { await control.disable(passphrase); return 'unexpected-success'; }
    catch (error) { return error.code; }
  }, PASSPHRASE);
  assert(missing === 'typed-hold', 'without the typed provider the control refuses');
  assert(JSON.stringify(await plainState()) === JSON.stringify(encryptedBefore), 'missing provider writes no plain value');
  ok('missing typed conversion provider: vault remains sealed and unchanged');

  const stale = JSON.parse(again.ledgerRaw);
  stale.epoch++;
  const staleText = JSON.stringify(stale);
  await f(({ key, text }) => localStorage.setItem(key, text), { key: LEDGER, text: staleText });
  await (await askOff()).click();
  await page.getByText(/conversation records changed during conversion|already exist here and differ/).first().waitFor();
  assert((await plainState()).marker && (await plainState()).ledgerRaw === staleText, 'divergent source is kept with the vault');
  assert(JSON.stringify(summaryOf(await eventsOf(keptThread))) === JSON.stringify(sealedBefore.kept), 'encrypted records stay readable');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  await closeSettings();
  // Remove only the synthetic stale fixture to set up cut-point recovery.
  await f(key => localStorage.removeItem(key), LEDGER);
  ok('stale plain source: refusal preserves both the source and encrypted state');

  if ((process.env.PLC_E2E_ENGINE || 'chromium') === 'chromium') {
    // Pause after committing the exact restored plain ledger and before the
    // vault clear. This is a real renderer teardown, not a throwing adapter.
    // Reopen the same profile in a new browser process after every crash.
    for (let round = 0; round < 20; round++) {
      const target = page;
      const cdp = await context.newCDPSession(target);
      await cdp.send('Debugger.enable');
      await target.evaluate(key => {
        const set = Storage.prototype.setItem;
        Storage.prototype.setItem = function (name, value) {
          set.call(this, name, value);
          if (this === localStorage && name === key) {
            Storage.prototype.setItem = set;
            debugger;
          }
        };
      }, LEDGER);
      const confirm = await askOff();
      const paused = new Promise(resolve => cdp.once('Debugger.paused', resolve));
      const click = confirm.click({ timeout: 10000 }).catch(error => error);
      let deadline;
      try {
        await Promise.race([paused, click.then(error => {
          if (error) throw error;
          return paused;
        }), new Promise((_, reject) => {
          deadline = setTimeout(() => reject(new Error('did not reach the restored-ledger cut point')), 20000);
        })]);
      } finally { clearTimeout(deadline); }
      const crashed = target.waitForEvent('crash', { timeout: 10000 });
      // Chromium may emit the crash without responding to the command.
      void cdp.send('Page.crash').catch(() => {});
      await crashed;
      await context.close();
      await click;

      context = await chromium.launchPersistentContext(profileDir, { serviceWorkers: 'block' });
      page = context.pages()[0];
      page.on('pageerror', error => h.errors.push(error.message));
      await page.goto(h.origin);
      await page.waitForSelector('#lockScreen', { state: 'visible', timeout: 30000 });
      const stopped = await plainState();
      assert(stopped.marker && stopped.ledgerRaw, 'the restored ledger and original vault survive the cut');
      await page.fill('#unlockPass', PASSPHRASE);
      await page.getByRole('button', { name: 'Unlock', exact: true }).click();
      await page.waitForSelector('#lockScreen', { state: 'hidden', timeout: 30000 });
      await ready();
      assert(!(await plainState()).ledgerRaw, 'the matching restored ledger is removed before a protected send');
      assert(JSON.stringify(summaryOf(await eventsOf(keptThread))) === JSON.stringify(sealedBefore.kept), 'recovered records exactly match');
      console.log('Recovery round ' + (round + 1) + '/20');
    }
    ok('20 real renderer crashes after plain-ledger restore: reload recovers encrypted records and removes the exact duplicate');
  }

  const unexpected = h.errors.filter((e) => !/ResizeObserver|API responded with status 500|network error/.test(e));
  assert(unexpected.length === 0, 'no unexpected page errors: ' + JSON.stringify(unexpected));
  console.log('vault-typed-off e2e: ok');
} catch (e) {
  console.error(e); console.error(h.errors);
  console.error('DIALOGS:', await page.evaluate(() => [...document.querySelectorAll('.app-dialog,.toast,#chatNotice')].map((n) => n.className + ': ' + n.textContent.slice(0, 240))).catch(() => ''));
  process.exitCode = 1;
} finally {
  if (context !== h.context) await context.close();
  await h.close();
}
