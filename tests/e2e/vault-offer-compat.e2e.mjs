// T1075 compatibility proofs for the first-run encryption offer and the recovery wrap (docs/DATA-COMPATIBILITY.md, docs/ENCRYPTION-AT-REST-PLAN.md step 6.2).
//   node scripts/e2e.mjs vault-offer-compat
// A (default): ONE browser profile and ONE origin. The CURRENT build makes a vault with a recovery wrap (the offer accepted with a recovery code); an OLDER release (default: the previous
//   production release a3ff942 and the transition suite's 0b0ef275; PLC_COMPAT_OLD="rev,rev" picks others) opens the same profile: it must unlock with the passphrase, read the chats, write, change the
//   passphrase, and leave the recovery wrap as it found it; then the CURRENT build must open the same profile again, with the old build's new passphrase and with the recovery code.
// B (opt-in, PLC_COMPAT_KILL=1): a REAL process kill (SIGKILL of the browser this test started, found by its parent pid and profile folder, never by name) while a turn-on is stalled
//   (a) after the vault header is written, (b) with two records written, (c) before the read-back, (d) after the read-back with the unencrypted copy still there. The persistent profile is then
//   opened again: nothing is lost, the unencrypted copy is untouched until the read-back passed, and the same passphrase finishes (a) to (c). Each point is killed at once ("-now") and after 75 s
//   ("-late"): the browser writes local storage to disk late (on this box more than 12 s, measured: a write 12 s old was lost, one 20 s old was kept), so a kill at once loses the setup record and the vault marker, which live there
//   (FINDINGS: the vault header in IndexedDB is durable, the record that lets the same passphrase finish is not). PLC_COMPAT_POINTS=k1-header,... and PLC_COMPAT_DWELLS=0,75000 narrow the run.
// Old and new builds are `git archive` builds of real commits (tests/e2e/vault-transition-support.mjs); only throwaway passphrases are used; profiles are made in PLC_E2E_PROFILE_ROOT.
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { buildArchive, allocateScratchChild, cleanupOwnedChild } from './vault-transition-support.mjs';
import { newProfileDir } from './profile-root.mjs';
import { startFakeApi } from './fake-api.mjs';
import { assert } from './harness.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 18531 + Number(process.env.E2E_PORT_OFFSET || 0), ORIGIN = `http://127.0.0.1:${PORT}`;
const OLD_REVS = (process.env.PLC_COMPAT_OLD || 'a3ff942,0b0ef27530a25e9d218ecae5460066162b07a6da').split(',').map((s) => s.trim()).filter(Boolean);
const NEW_REV = process.env.PLC_COMPAT_NEW || 'HEAD';
const KILL = process.env.PLC_COMPAT_KILL === '1';
const PASS = 'correct horse', PASS2 = 'battery staple', PASS3 = 'purple tractor';
const MARK1 = 'GIRAFFE-MARKER-7741', MARK2 = 'ZEBRA-MARKER-5512';
const ok = (n) => console.log('PASS ' + n);
const note = (n) => console.log('NOTE ' + n);
const owned = allocateScratchChild(process.env.PLC_TRANSITION_SCRATCH || path.join(ROOT, 'work', 'compat-scratch'), 'compat');
const api = await startFakeApi();
const errors = [];
const findings = [];
let stopServer = async () => {};
const text = (o) => JSON.stringify(o);

async function serve(dir) {
  await stopServer();
  const web = spawn('node', ['scripts/serve.mjs'], { cwd: dir, env: { ...process.env, PORT: String(PORT) }, stdio: 'pipe' });
  for (let i = 0; i < 100; i++) { try { if ((await fetch(ORIGIN + '/')).ok) break; } catch { /* starting */ } await sleep(100); }
  let stopped = false;
  stopServer = async () => { if (stopped) return; stopped = true; web.kill(); await new Promise((r) => web.once('exit', r)); await sleep(200); };
}
// seeds: the fake provider for this tab (session storage is not kept across a browser start); freshProfile also strips the keys the harness pre-fills so the profile is really new
async function open(profile, { fresh = false, label = '' } = {}) {
  const context = await chromium.launchPersistentContext(profile, { viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
  const page = context.pages()[0] || await context.newPage();
  page.on('pageerror', (e) => errors.push(label + ': ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|WebGPU|webgpu/i.test(m.text())) errors.push(label + ': ' + m.text()); });
  await page.addInitScript(({ endpoint, fresh }) => {
    if (!sessionStorage.getItem('chatConfig')) sessionStorage.setItem('chatConfig', JSON.stringify({ endpoint, token: '', model: 'fake-model', theme: 'light' }));
    if (!sessionStorage.getItem('chatModels')) sessionStorage.setItem('chatModels', JSON.stringify(['fake-model']));
    if (fresh) { localStorage.removeItem('plc.inferenceMode.v1'); localStorage.removeItem('plc.lockSplash.v1'); }
    else { if (!localStorage.getItem('plc.inferenceMode.v1')) localStorage.setItem('plc.inferenceMode.v1', 'api'); if (!localStorage.getItem('plc.lockSplash.v1')) localStorage.setItem('plc.lockSplash.v1', 'off'); }
  }, { endpoint: `http://127.0.0.1:${api.port}/v1`, fresh });
  return { context, page };
}
const done = (p) => p.waitForFunction(() => /^(Response complete\.|Response stopped|The response was interrupted|The response reached)/.test(document.querySelector('#generationStatus').textContent), null, { timeout: 30000 });
const send = async (p, t) => { await p.fill('#messageInput', t); await p.click('#sendBtn'); await done(p); await p.waitForTimeout(1500); };
const openSettings = async (p, section) => { if (!await p.locator('#settingsPage').isVisible()) { await p.click('button[aria-label="This device menu"]'); await p.click('.shell-pop-row:has-text("Settings")'); } await p.click(`.settings-nav-item[data-section="${section}"]`); };
const ready = async (p) => { await p.waitForSelector('#messageInput'); await p.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell), null, { timeout: 40000 }); await p.waitForFunction(() => !document.querySelector('#messageInput').disabled); };
const shows = (p, mark) => p.waitForFunction((m) => document.body.innerText.includes(m) || [...document.querySelectorAll('.message')].some((n) => n.textContent.includes(m)), mark, { timeout: 20000 }); // in the open chat or the chat list (a restarted browser opens a new chat)
const unlock = async (p, pass) => { await p.waitForSelector('#lockScreen', { state: 'visible', timeout: 30000 }); await p.fill('#unlockPass', pass); await p.press('#unlockPass', 'Enter'); };
const afterUnlock = async (p) => { await p.waitForSelector('#lockScreen', { state: 'hidden', timeout: 30000 }); await ready(p); };
const dump = (p) => p.evaluate(async () => {
  const out = { local: {}, session: {}, idb: {} };
  for (let i = 0; i < localStorage.length; i++) out.local[localStorage.key(i)] = localStorage.getItem(localStorage.key(i));
  for (const { name } of await indexedDB.databases()) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(name); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    out.idb[name] = {};
    for (const store of [...db.objectStoreNames]) out.idb[name][store] = await new Promise((res, rej) => { const r = db.transaction(store).objectStore(store).getAll(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    db.close();
  }
  return out;
});
const offerRecord = (p) => p.evaluate(() => JSON.parse(localStorage.getItem('plc.encryptionOffer.v1') || 'null'));
const wrapsOf = (d) => d.idb['plc-vault']?.header?.[0]?.wraps || [];
const settleRemoveDialog = async (p, remove) => {
  const asked = await p.waitForSelector('.app-dialog:has-text("Remove the unencrypted copy")', { timeout: 30000 }).then(() => true, () => false);
  if (asked) await p.click(remove ? '.app-dialog button:has-text("Remove it")' : '.app-dialog button:has-text("Cancel")');
  return asked;
};
const closeAll = async (context) => { await Promise.race([context.close().catch(() => {}), sleep(15000)]); };

// ------------------------------------------------------------------------------------------------------------ A
async function caseA(oldBuild, newBuild, { recovery = true } = {}) {
  const tag = oldBuild.sha.slice(0, 8) + (recovery ? '' : '-norecovery');
  const oldReadsTyped = /SEMANTIC_FORMAT/.test(fs.readFileSync(path.join(oldBuild.dir, 'chat/vault/vault.mjs'), 'utf8')); // an older build that predates the typed header (plc-vault/2) refuses any vault the current build makes
  const profile = newProfileDir('compat-' + tag);
  note(`A ${tag}: profile ${profile}`);
  // 1. the current build makes the vault, with a recovery wrap
  await serve(newBuild.dir);
  let { context, page: p } = await open(profile, { fresh: true, label: 'new-1' });
  await p.goto(ORIGIN + '/');
  await p.waitForSelector('#encryptionOffer', { timeout: 20000 });
  await p.click('#offerSetup');
  await p.waitForSelector('.app-dialog:has-text("Encrypt your chats")');
  const code = (await p.locator('#recoveryCodeBox').innerText()).trim();
  assert(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/.test(code), 'a recovery code is shown');
  await p.fill('#lockNew1', PASS); await p.fill('#lockNew2', PASS);
  if (recovery) await p.fill('#recoveryConfirm', code); else await p.check('#recoveryNone');
  await p.click('.app-dialog button:has-text("Turn on encryption")');
  await settleRemoveDialog(p, true);
  await p.waitForFunction(() => /encrypted with your passphrase/.test(document.body.innerText), null, { timeout: 40000 });
  await ready(p);
  await send(p, 'remember ' + MARK1);
  let d = await dump(p);
  const recWrap1 = wrapsOf(d).filter((w) => w.type === 'recovery');
  assert(recWrap1.length === (recovery ? 1 : 0), 'the current build wrote the recovery wrap it was asked for: ' + wrapsOf(d).map((w) => w.type));
  note(`A ${tag}: header.format written by the current build: ${d.idb['plc-vault'].header[0].format}; wrap types ${wrapsOf(d).map((w) => w.type)}`);
  assert(!text(d).includes(MARK1), 'chat encrypted at rest');
  const header1 = text(d.idb['plc-vault'].header[0]);
  await closeAll(context);
  ok(`A ${tag}: current build made a vault with a recovery wrap (types ${wrapsOf(d).map((w) => w.type)})`);

  // 2. the older release opens the same profile
  await serve(oldBuild.dir);
  ({ context, page: p } = await open(profile, { label: 'old-' + tag }));
  await p.goto(ORIGIN + '/');
  await p.waitForSelector('#lockScreen', { state: 'visible', timeout: 40000 });
  assert(await p.locator('#unlockRecoveryLink').count() === 0, 'the old build knows no recovery code');
  await unlock(p, 'not the passphrase'); await p.waitForTimeout(2500); // the old build says "made by a newer version" once it reads the header, i.e. after a try
  const refused = /made by a newer version/.test(await p.locator('#lockScreen').innerText());
  const headerNow = await dump(p);
  note(`A ${tag}: old build ${oldBuild.sha.slice(0, 8)} lock screen: ${(await p.locator('#lockScreen').innerText()).replace(/\s+/g, ' ')}`);
  assert(refused === !oldReadsTyped, 'the old build refuses the vault exactly when it predates the typed header (plc-vault/2): refused=' + refused + ' predatesTyped=' + !oldReadsTyped);
  if (refused) {
    await unlock(p, PASS); await p.waitForTimeout(2500);
    assert(await p.locator('#lockScreen').isVisible(), 'the refusing old build stays locked even with the right passphrase');
    const after = await dump(p);
    assert(text(after.idb['plc-vault']) === text(headerNow.idb['plc-vault']) && after.local['plc.vault.v1'] === headerNow.local['plc.vault.v1'], 'the refusing old build wrote nothing to the vault');
    ok(`A ${tag}: the old build refuses the vault as "made by a newer version" and changes nothing (cause: header format ${d.idb['plc-vault'].header[0].format}, same with or without a recovery wrap: ${!recovery ? 'no wrap here' : 'see the -norecovery control'})`);
    await closeAll(context);
    await serve(newBuild.dir);
    ({ context, page: p } = await open(profile, { label: 'new-2-' + tag }));
    await p.goto(ORIGIN + '/');
    if (recovery) { await p.waitForSelector('#lockScreen', { state: 'visible', timeout: 40000 }); await p.click('#unlockRecoveryLink'); await p.fill('#unlockRecoveryCode', code); await p.fill('#unlockRecoveryNew1', PASS3); await p.fill('#unlockRecoveryNew2', PASS3); await p.click('#unlockRecoveryGo'); }
    else await unlock(p, PASS);
    await afterUnlock(p); await shows(p, MARK1);
    ok(`A ${tag}: after the old build's refusal the current build still opens the profile (${recovery ? 'recovery code' : 'passphrase'}) with everything`);
    await closeAll(context);
    return;
  }
  await p.waitForFunction(() => /not right/.test(document.querySelector('#lockScreen [role=alert]')?.textContent || ''), null, { timeout: 15000 }).catch(async (e) => { note(`A ${tag}: lock screen after a wrong passphrase: ` + (await p.locator('#lockScreen').innerText()).replace(/\s+/g, ' ')); throw e; });
  await p.waitForTimeout(3500);
  await unlock(p, PASS); await afterUnlock(p); await shows(p, MARK1);
  ok(`A ${tag}: the old build unlocks with the passphrase (a wrong one is refused) and reads the chat written by the new build`);
  await send(p, 'old build says ' + MARK2);
  d = await dump(p);
  assert(!text(d).includes(MARK2) && d.local['plc.vault.v1'], 'the old build writes encrypted');
  let rec = wrapsOf(d).filter((w) => w.type === 'recovery');
  assert(rec.length === 1 && text(rec[0]) === text(recWrap1[0]), 'after an ordinary write the recovery wrap is byte for byte as it was');
  ok(`A ${tag}: the old build wrote a message; the recovery wrap is untouched`);
  // the old build rewrites the header when the passphrase is changed
  let changed = true;
  try {
    await openSettings(p, 'security'); await p.click('.set-row:has-text("App lock") button');
    await p.fill('#lockCurrent', PASS); await p.fill('#lockNewPass', PASS2);
    await p.click('.app-dialog button:has-text("Change passphrase")');
    await p.waitForFunction(() => /changed|Passphrase changed/i.test(document.body.innerText), null, { timeout: 40000 });
  } catch (e) { changed = false; note(`A ${tag}: change passphrase in the old build did not complete: ${e.message.split('\n')[0]}`); }
  await p.waitForTimeout(1500);
  d = await dump(p);
  const types = wrapsOf(d).map((w) => w.type);
  rec = wrapsOf(d).filter((w) => w.type === 'recovery');
  note(`A ${tag}: header wrap types after the old build changed the passphrase: ${types} (change completed: ${changed})`);
  assert(changed, 'the old build changed the passphrase');
  assert(rec.length === 1 && text(rec[0]) === text(recWrap1[0]), 'after the old build rewrote the header (passphrase change) the recovery wrap is still there, byte for byte');
  ok(`A ${tag}: the old build changed the passphrase and kept the recovery wrap (${types})`);
  await closeAll(context);

  // 3. the current build again: the old build's new passphrase, then the recovery code
  await serve(newBuild.dir);
  ({ context, page: p } = await open(profile, { label: 'new-2-' + tag }));
  await p.goto(ORIGIN + '/');
  await p.waitForSelector('#lockScreen', { state: 'visible', timeout: 40000 });
  await p.click('#unlockRecoveryLink');
  await p.fill('#unlockRecoveryCode', code); await p.fill('#unlockRecoveryNew1', PASS3); await p.fill('#unlockRecoveryNew2', PASS3);
  await p.click('#unlockRecoveryGo');
  await afterUnlock(p); await shows(p, MARK1); await shows(p, MARK2);
  ok(`A ${tag}: the current build opens the profile with the recovery code and shows the old build's message too; new passphrase set`);
  await p.reload(); await unlock(p, PASS3); await afterUnlock(p); await shows(p, MARK2);
  d = await dump(p);
  assert(wrapsOf(d).some((w) => w.type === 'recovery'), 'the recovery wrap is still there');
  ok(`A ${tag}: the recovery-set passphrase opens it; the recovery wrap remains`);
  // and the old build once more on the profile the new build touched last
  await closeAll(context);
  await serve(oldBuild.dir);
  ({ context, page: p } = await open(profile, { label: 'old-again-' + tag }));
  await p.goto(ORIGIN + '/');
  await unlock(p, PASS3); await afterUnlock(p); await shows(p, MARK2);
  ok(`A ${tag}: the old build opens it again with the passphrase the new build set by recovery`);
  await closeAll(context);
}

// ------------------------------------------------------------------------------------------------------------ B
function descendants(pid) {
  const kids = new Map();
  for (const n of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try { const st = fs.readFileSync(`/proc/${n}/stat`, 'utf8'); const ppid = Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]); (kids.get(ppid) || kids.set(ppid, []).get(ppid)).push(Number(n)); } catch { /* gone */ }
  }
  const out = [], walk = (p) => { for (const k of kids.get(p) || []) { out.push(k); walk(k); } };
  walk(pid); return out;
}
const cmdline = (pid) => { try { return fs.readFileSync(`/proc/${pid}/cmdline`, 'utf8').replaceAll('\0', ' '); } catch { return ''; } };
// the browser WE started: a direct child of this process whose command line names OUR profile folder and is not a helper (--type=)
function ourBrowserPid(profile) {
  const mine = descendants(process.pid).filter((pid) => { const c = cmdline(pid); return c.includes(profile) && !/--type=/.test(c); });
  const direct = mine.filter((pid) => { const st = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return Number(st.slice(st.lastIndexOf(')') + 2).split(' ')[1]) !== undefined; });
  assert(direct.length >= 1, 'found the browser this test started');
  return direct[0];
}
const stallScript = ({ kind, pass }) => {
  window.__headerWritten = false; window.__stalled = false; let passed = 0;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (...a) { const r = put.apply(this, a); if (this.name === 'header') window.__headerWritten = true; return r; };
  const proto = SubtleCrypto.prototype, orig = proto[kind];
  proto[kind] = function (...a) { if (window.__headerWritten && passed++ >= pass) { window.__stalled = true; return new Promise(() => {}); } return orig.apply(this, a); };
};
async function caseB(newBuild, point) {
  const profile = newProfileDir('compat-kill-' + point.id);
  const id = point.id;
  note(`B ${point.id}: profile ${profile}`);
  await serve(newBuild.dir);
  let { context, page: p } = await open(profile, { label: 'kill-1-' + point.id });
  await p.goto(ORIGIN + '/'); await ready(p);
  await send(p, 'plain chat ' + MARK1);
  await p.evaluate(() => localStorage.setItem('compat.canary.before', 'b'));
  await p.waitForTimeout(7000); // the browser writes local storage to disk a few seconds after a change: the person's existing data has long been on disk
  let d = await dump(p);
  const plain = d.local.chatThreads;
  assert(plain && plain.includes(MARK1), 'a plain chat exists');
  if (point.kind) await p.evaluate(`(${stallScript.toString()})(${JSON.stringify({ kind: point.kind, pass: point.pass })})`);
  await openSettings(p, 'security'); await p.click('.set-row:has-text("App lock") button');
  await p.check('#lockEncrypt'); await p.fill('#lockNew1', PASS); await p.fill('#lockNew2', PASS); await p.check('#recoveryNone');
  await p.click('.app-dialog button:has-text("Lock the app")');
  if (point.kind) await p.waitForFunction(() => window.__stalled === true, null, { timeout: 40000 });
  else assert(await settleRemoveDialog(p, false), 'the removal question is on the screen');
  d = await dump(p);
  const stateAtKill = { header: Boolean(d.idb['plc-vault']?.header?.length), records: d.idb['plc-vault']?.log?.length || 0, marker: Boolean(d.local['plc.vault.v1']), plainThreadsPresent: d.local.chatThreads === plain, setup: Boolean((await offerRecord(p))?.setup) };
  note(`B ${point.id}: state at the moment of the kill ${text(stateAtKill)}`);
  assert(stateAtKill.plainThreadsPresent, 'the unencrypted copy is untouched at the kill');
  await p.evaluate(() => localStorage.setItem('compat.canary.stall', 's'));
  if (point.dwell) await p.waitForTimeout(point.dwell); // variant: the turn-on sits at this point long enough for the browser to have written local storage
  // THE kill: SIGKILL of the browser this test started
  const pid = ourBrowserPid(profile);
  const tree = [pid, ...descendants(pid)]; // the browser this test started and every helper below it
  note(`B ${point.id}: SIGKILL browser pid ${pid} (${tree.length} processes of this profile)`);
  for (const t of [pid, ...tree.filter((x) => x !== pid)]) { try { process.kill(t, 'SIGKILL'); } catch { /* already gone */ } }
  await sleep(1500);
  const left = tree.filter((x) => { try { process.kill(x, 0); return true; } catch { return false; } });
  assert(!left.length, 'every process of the killed browser is gone: ' + left);
  await closeAll(context);
  // relaunch the same profile
  ({ context, page: p } = await open(profile, { label: 'kill-2-' + point.id }));
  await p.goto(ORIGIN + '/');
  if (point.afterReadBack) {
    await p.waitForTimeout(4000);
    if (await p.locator('#lockScreen').isHidden()) { // the browser had not yet written the vault marker (local storage) to disk
      d = await dump(p);
      note(`B ${point.id}: AFTER THE KILL THE VAULT MARKER IS NOT ON DISK: the app starts plain (marker ${Boolean(d.local['plc.vault.v1'])}), vault header ${Boolean(d.idb['plc-vault']?.header?.length)}, records ${d.idb['plc-vault']?.log?.length || 0}, unencrypted chats intact ${d.local.chatThreads === plain}, setup record ${text((await offerRecord(p))?.setup || null)}`);
      findings.push(`${point.id}: a real kill right after a completed turn-on lost the vault marker (local storage not yet on disk): the app opens unlocked and plain beside a complete vault`);
      await closeAll(context); return;
    }
    await unlock(p, PASS); await afterUnlock(p); await shows(p, MARK1);
    d = await dump(p);
    assert(d.local.chatThreads === plain, 'the unencrypted copy is still there after the kill (nobody agreed to remove it)');
    ok(`B ${point.id}: killed with the read-back done and the removal question open: unlocks with the passphrase, chat present, unencrypted copy still there`);
  } else {
    await ready(p); await shows(p, MARK1).catch(async (e) => { note('page text after restart: ' + (await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 600) + ' | threads: ' + (await p.evaluate(() => (localStorage.getItem('chatThreads') || '').slice(0, 200)))); throw e; });
    assert(await p.locator('#lockScreen').isHidden(), 'the app starts plain: a half-made vault is not an unlock screen');
    d = await dump(p);
    assert(d.local.chatThreads === plain && !d.local['plc.vault.v1'], 'the unencrypted copy is exactly as it was and no marker says the vault is on');
    note(`B ${point.id}: after the kill, canary written 7 s before the turn-on: ${await p.evaluate(() => localStorage.getItem('compat.canary.before'))}; canary written at the stall: ${await p.evaluate(() => localStorage.getItem('compat.canary.stall'))}`);
    if (!(await offerRecord(p))?.setup) { // the browser had not yet written local storage to disk when it was killed, but the vault header (IndexedDB) was: observe what the person sees
      const rec = await offerRecord(p);
      note(`B ${point.id}: AFTER THE KILL THE SETUP RECORD IS NOT THERE (offer record: ${text(rec)}), the vault header is: ${Boolean(d.idb['plc-vault']?.header?.length)}, marker: ${Boolean(d.local['plc.vault.v1'])}`);
      await openSettings(p, 'security'); await p.click('.set-row:has-text("App lock") button');
      await p.check('#lockEncrypt'); await p.fill('#lockNew1', PASS); await p.fill('#lockNew2', PASS); await p.check('#recoveryNone');
      await p.click('.app-dialog button:has-text("Lock the app")');
      await p.waitForTimeout(6000);
      note(`B ${point.id}: same-passphrase turn-on after the lost record answers: ${(await p.locator('.app-dialog [role=alert]').allInnerTexts().catch(() => ['(no alert)'])).join(' / ').replace(/\s+/g, ' ')}`);
      d = await dump(p);
      note(`B ${point.id}: state now: header ${Boolean(d.idb['plc-vault']?.header?.length)}, records ${d.idb['plc-vault']?.log?.length || 0}, marker ${Boolean(d.local['plc.vault.v1'])}, unencrypted chats intact ${d.local.chatThreads === plain}`);
      await p.reload(); await p.waitForTimeout(4000);
      note(`B ${point.id}: after a reload: lock screen ${await p.locator('#lockScreen').isVisible()}, page: ${(await p.evaluate(() => document.body.innerText)).replace(/\s+/g, ' ').slice(0, 300)}`);
      findings.push(`${point.id}: a real kill lost the setup record (local storage not yet on disk) while the vault header was durable`);
      await closeAll(context); return;
    }
    await openSettings(p, 'security'); await p.click('.set-row:has-text("App lock") button');
    await p.check('#lockEncrypt'); await p.fill('#lockNew1', 'another passphrase'); await p.fill('#lockNew2', 'another passphrase'); await p.check('#recoveryNone');
    await p.click('.app-dialog button:has-text("Lock the app")');
    await p.waitForFunction(() => /Type the same passphrase you chose then/.test(document.querySelector('.app-dialog [role=alert]')?.textContent || ''), null, { timeout: 40000 });
    d = await dump(p); assert(d.local.chatThreads === plain && !d.local['plc.vault.v1'], 'another passphrase finishes nothing and changes nothing');
    await p.fill('#lockNew1', PASS); await p.fill('#lockNew2', PASS);
    await p.click('.app-dialog button:has-text("Lock the app")');
    assert(await settleRemoveDialog(p, true), 'after the read-back the removal question comes');
    await p.waitForFunction(() => !localStorage.getItem('chatThreads'), null, { timeout: 40000 });
    await p.reload(); await unlock(p, PASS); await afterUnlock(p); await shows(p, MARK1);
    ok(`B ${point.id}: real kill (${point.label}): app restarts plain, nothing lost, another passphrase refused, same passphrase finishes, data opens after`);
  }
  await closeAll(context);
}

try {
  const root = process.env.PLC_COMPAT_SKIP_A === '1' ? null : true;
  const newBuild = buildArchive({ repo: ROOT, rev: NEW_REV, workDir: owned.dir, name: 'new', nodeModules: path.join(ROOT, 'node_modules') });
  note(`NEW ${newBuild.sha}`);
  if (root) for (const rev of OLD_REVS) {
    const old = buildArchive({ repo: ROOT, rev, workDir: owned.dir, name: 'old-' + rev.slice(0, 8), nodeModules: path.join(ROOT, 'node_modules') });
    note(`OLD ${old.sha}`);
    assert(old.sha !== newBuild.sha, 'old and new differ');
    await caseA(old, newBuild);
    if (/SEMANTIC_FORMAT/.test(fs.readFileSync(path.join(old.dir, 'chat/vault/vault.mjs'), 'utf8')) === false) await caseA(old, newBuild, { recovery: false }); // control: the refusal is not caused by the recovery wrap
  }
  if (KILL) {
    const only = (process.env.PLC_COMPAT_POINTS || '').split(',').filter(Boolean);
    const points = [
      { id: 'k1-header', kind: 'encrypt', pass: 0, label: 'header written, no record yet' },
      { id: 'k2-records', kind: 'encrypt', pass: 2, label: 'header and two records written' },
      { id: 'k3-before-readback', kind: 'decrypt', pass: 0, label: 'all records written, read-back not started' },
      { id: 'k4-after-readback', kind: null, afterReadBack: true, label: 'read-back passed, removal question open' },
    ];
    for (const point of points.filter((q) => !only.length || only.includes(q.id))) {
      if (point.kind) for (const dwell of (process.env.PLC_COMPAT_DWELLS || '0,75000').split(',').map(Number)) await caseB(newBuild, { ...point, id: point.id + (dwell ? '-late' : '-now'), dwell });
      else await caseB(newBuild, point);
    }
  } else note('B (real process kill) skipped: set PLC_COMPAT_KILL=1');
  for (const f of findings) console.error('FINDING ' + f);
  if (findings.length) process.exitCode = 1;
  assert(errors.length === 0, 'no page errors: ' + errors.join(' | '));
  console.log(findings.length ? 'vault-offer-compat e2e: ' + findings.length + ' FINDINGS (see above)' : 'vault-offer-compat e2e: ok');
} catch (e) { console.error(e); if (errors.length) console.error('page errors:', errors.join(' | ')); process.exitCode = 1; }
finally { await stopServer(); await api.close(); try { cleanupOwnedChild(owned); } catch (e) { console.error(e.message); } }
