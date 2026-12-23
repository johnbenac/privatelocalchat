// T3426: Settings > Data controls > Hosted copy, in the real page, through the controls a person sees, against Platform's own module and a real library service on this machine. Each device is a browser
// context of its own. Synthetic chats only.
//
// The page has the module this repository pins (vendor/hosted-copy). Without PLC_PLATFORM_FOUNDATION there is no service, and it checks that the section offers its three beginnings and that nothing is
// loaded before Data controls is opened, and nothing asked of anybody then. With the foundation folder of the same Platform commit it does everything:
//   PLC_PLATFORM_FOUNDATION=<.../foundation> PLC_HOSTED_SCRATCH=<a new folder on a disk> [PLC_HOSTED_ONLY=<part of a name>] [PLC_HOSTED_SHOTS=<folder>] node tests/e2e/hosted-copy-settings.e2e.mjs
import path from 'node:path';
import { mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { launch, assert } from './harness.mjs';
import { startHostedService } from '../helpers/hosted-service.mjs';

const FOUNDATION = process.env.PLC_PLATFORM_FOUNDATION, SCRATCH = process.env.PLC_HOSTED_SCRATCH, ONLY = process.env.PLC_HOSTED_ONLY || '', SHOTS = process.env.PLC_HOSTED_SHOTS, PASS = 'correct horse';
const openData = async (page) => {
  if (!await page.locator('#settingsPage').isVisible()) {
    if (await page.evaluate(() => matchMedia('(min-width: 900px)').matches)) { await page.click('button[aria-label="This device menu"]'); await page.click('.shell-pop-row:has-text("Settings")'); }
    else { await page.click('button[aria-label="Open sidebar"]'); await page.waitForSelector('.sidebar[aria-hidden="false"]'); await page.waitForTimeout(400); await page.click('.sidebar .mobile-only:has-text("Settings")'); }
  }
  await page.click('.settings-nav-item[data-section="data"]'); await page.locator('#receiverPolicy').waitFor();
};

if (!FOUNDATION) {
  const h = await launch({ port: 18491 });
  try {
    const asked = []; h.page.context().on('request', (r) => { if (!r.serviceWorker()) asked.push(r.url()); }); const mine = () => asked.filter((u) => /chat\/recovery\/hosted|vendor\/hosted-copy/.test(u));
    await h.page.reload(); await h.page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell)); await h.page.waitForTimeout(500);
    assert(await h.page.evaluate(() => /^vendor\/hosted-copy\//.test(window.APP_BUILD.hostedModule)), 'the build has the pinned module'); assert(!mine().length, 'nothing of it is loaded at the start: ' + mine());
    await openData(h.page); const box = h.page.locator('#hostedCopy'); for (const name of ['Set up', 'Join', 'Recover']) await box.getByRole('button', { name, exact: true }).waitFor();
    assert(asked.every((u) => new URL(u).origin === h.origin || !/^https?:/.test(u) || new URL(u).port === String(h.api.port)), 'nobody else was asked: ' + asked.join(' ')); assert(!h.errors.length, h.errors.join('; '));
    console.log('PASS the section offers Set up, Join and Recover; nothing of it is loaded before, and nobody is asked\nSKIP the rest: set PLC_PLATFORM_FOUNDATION and PLC_HOSTED_SCRATCH to run it');
  } finally { await h.close(); }
  process.exit(0);
}

const foundation = path.resolve(FOUNDATION), scratch = path.resolve(SCRATCH || 'hosted-scratch'); mkdirSync(scratch, { recursive: true });
const h = await launch({ port: 18491 }), secrets = new Set();
const accounts = ['damaged', 'turns', 'removal', 'recovery', 'locked', 'phone'], service = await startHostedService({ foundation, folder: scratch, origins: [h.origin], accounts });
const tokenOf = (name) => service.tokens[accounts.indexOf(name)];
const files = new Map(); let count = 0;

async function device(name, options = {}) {
  const context = await h.browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', acceptDownloads: true, ...options }), page = await context.newPage(), errors = [];
  page.setDefaultTimeout(60000); page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|webgpu|Viewport argument/i.test(m.text())) errors.push(m.text()); });
  await page.addInitScript((endpoint) => {
    if (!sessionStorage.getItem('chatConfig')) sessionStorage.setItem('chatConfig', JSON.stringify({ endpoint, token: '', model: 'fake-model', theme: 'light' }));
    sessionStorage.setItem('chatModels', JSON.stringify(['fake-model'])); if (!localStorage.getItem('plc.vault.v1')) { localStorage.setItem('plc.inferenceMode.v1', 'api'); localStorage.setItem('plc.lockSplash.v1', 'off'); }
  }, `http://127.0.0.1:${h.api.port}/v1`);
  const ready = () => page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell), null, { timeout: 60000 });
  await page.goto(h.origin); await ready();
  const box = page.locator('#hostedCopy'), dialog = page.locator('.app-dialog').last();
  const d = {
    name, page, context, box, dialog, errors, ready,
    async write(text, { fresh = false } = {}) {
      await d.leave(); if (fresh) await page.click('#newChatBtn'); await page.fill('#messageInput', text); await page.click('#sendBtn');
      await page.waitForFunction((t) => { const all = window.plcApp.threads().flatMap((x) => x.messages); const i = all.findIndex((m) => m.content === t); return i >= 0 && all[i + 1] && !['streaming', 'preparing'].includes(all[i + 1].status) && document.querySelector('#stopGeneration').hidden; }, text);
    },
    async leave() { if (await page.locator('#settingsPage').isVisible()) await page.click('button[aria-label="Close settings"]'); },
    async open() { await openData(page); await box.locator('.set-btn').first().waitFor(); },
    /** The status line after a button of the section. */
    async press(label, expected) {
      await box.getByRole('button', { name: label, exact: true }).click();
      await page.waitForFunction((re) => new RegExp(re).test(document.querySelector('#hostedCopyStatus').textContent) && !document.querySelector('#hostedCopy').hasAttribute('aria-busy'), expected.source).catch(async (e) => { throw new Error(`${name}: "${label}" ended with "${await d.said()}" ${e.message.slice(0, 80)}`); });
    },
    said: () => page.locator('#hostedCopyStatus').textContent(),
    async titled(text) { await page.locator(`.app-dialog h2:text-is("${text}")`).waitFor().catch(async () => { throw new Error(`${name}: no dialog "${text}", but: ${await page.locator('.app-dialog').allInnerTexts()} / ${await d.said()}`); }); return page.locator('.app-dialog', { has: page.locator(`h2:text-is("${text}")`) }); },
    async closed() { await page.waitForFunction(() => !document.querySelector('.app-dialog')); },
    async saveFile(button) { const [got] = await Promise.all([page.waitForEvent('download'), button.click()]), to = path.join(scratch, `${name}-${++count}-${got.suggestedFilename()}`); await got.saveAs(to); return to; },
    async shot(as) { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await page.screenshot({ path: path.join(SHOTS, as + '.png') }); } },
    chats: () => page.evaluate(() => window.plcApp.threads().map((t) => t.messages.filter((m) => m.role === 'user').map((m) => m.content))),
    onScreen: () => page.evaluate(() => document.querySelector('#messages, .messages')?.innerText ?? ''),
    async codes() { return (await box.locator('.hosted-device').allInnerTexts()).map((t) => t.replace(/\s+/g, ' ').trim()); },
    async noteSecrets() { for (const s of await page.evaluate(async () => { const { app } = await import(window.plcApp.moduleBase() + 'chat/vault/vault-store.mjs'); return Object.values(JSON.parse(app.local.getItem('plc.hostedCopy.v1')).seeds); })) secrets.add(s); },
  };
  return d;
}

// ---- what a person does ----
async function setUp(a, token) {
  await a.open(); await a.shot(a.name + '-1-off'); await a.box.getByRole('button', { name: 'Set up' }).click(); const form = await a.titled('Set up a hosted copy');
  assert(await form.locator('input[type=checkbox]').count() === 1, 'the only box is the one for documents'); await a.shot(a.name + '-2-set-up');
  await form.getByLabel('Address of the service').fill(service.address); await form.getByLabel('Token', { exact: true }).fill(token); await form.getByRole('button', { name: 'Save the first copy' }).click();
  const keep = await a.titled('Keep the recovery file'), key = await keep.locator('#hostedRecoveryKey').textContent(); secrets.add(key); await a.shot(a.name + '-3-recovery-file');
  const file = await a.saveFile(keep.getByRole('button', { name: 'Save the recovery file' })), kept = JSON.parse(readFileSync(file, 'utf8'));
  assert(kept.format === 'plc-hosted-copy/1' && kept.kind === 'recovery' && kept.address === service.address && kept.recoveryKey === key && kept.kit.library === kept.library && !JSON.stringify(kept).includes(token), 'the file has key, kit and address, and not the token');
  await a.noteSecrets(); files.set(a.name, file); return { keep, file, key };
}
async function testRecovery(a, file) {
  const ask = await a.titled('Test the recovery'); const before = await a.page.evaluate(() => JSON.stringify([window.plcApp.threads(), localStorage['plc.hostedCopy.v1']]));
  await ask.locator('input[type=file]').setInputFiles(file); await a.page.waitForFunction(() => /plc-hosted-copy/.test([...document.querySelectorAll('.app-dialog textarea')].at(-1).value)); await ask.getByRole('button', { name: 'Test', exact: true }).click();
  const view = await a.titled('What is in the hosted copy'), text = await view.innerText(); await a.shot(a.name + '-4-tested'); await view.getByRole('button', { name: 'Done' }).click(); await a.closed();
  assert(await a.page.evaluate(() => JSON.stringify([window.plcApp.threads(), localStorage['plc.hostedCopy.v1']])) === before, 'the test changed nothing here'); return text;
}
async function letIn(a, b, token) {
  await a.open(); await a.box.getByRole('button', { name: 'Add a device' }).click(); const add = await a.titled('Add a device'), invitation = await add.getByLabel('Invitation', { exact: true }).inputValue(); assert(!invitation.includes(token), 'no token in the invitation');
  await b.open(); await b.box.getByRole('button', { name: 'Join', exact: true }).click(); const join = await b.titled('Join a hosted copy'); await join.getByLabel('Invitation', { exact: true }).fill(invitation); await join.getByLabel('Token', { exact: true }).fill(token); await join.getByRole('button', { name: 'Make a request' }).click(); await b.closed();
  await b.page.reload(); await b.page.waitForFunction(() => window.__plcBooted === true || document.querySelector('#unlockPass')?.checkVisibility()); if (await b.page.locator('#unlockPass').isVisible()) await unlock(b); await b.ready(); await b.open();   // the request is still there after a reload
  const code = await b.box.locator('.hosted-code').first().textContent(), request = await b.box.getByLabel('Request', { exact: true }).inputValue(); await b.noteSecrets(); await b.shot(b.name + '-asking');
  await add.getByLabel('Request from the new device', { exact: true }).fill(request); await add.getByRole('button', { name: 'Go on' }).click();
  const same = await a.titled('Compare the code'); assert((await same.innerText()).includes(code), 'both screens show the same code'); await a.shot(a.name + '-compare'); await same.getByRole('button', { name: 'The codes are the same' }).click();
  const done = await a.titled('The device is let in'), answer = await done.getByLabel('Answer', { exact: true }).inputValue(); await done.getByRole('button', { name: 'OK' }).click(); await a.closed();
  await b.box.getByLabel('Answer from the managing device', { exact: true }).fill(answer); await b.press('Join now', /has joined/); return code;
}
async function lockUp(d) {
  await d.page.click('button[aria-label="This device menu"]'); await d.page.click('.shell-pop-row:has-text("Settings")'); await d.page.click('.settings-nav-item[data-section="security"]'); await d.page.click('.set-row:has-text("App lock") button');
  await d.page.check('#lockEncrypt'); await d.page.fill('#lockNew1', PASS); await d.page.fill('#lockNew2', PASS); await d.page.click('.app-dialog button:has-text("Lock the app")');
  await d.page.locator('.app-dialog:has-text("Remove the unencrypted copy")').waitFor(); await d.page.click('.app-dialog button:has-text("Remove it")'); await d.page.waitForFunction(() => !localStorage.getItem('chatThreads')); await d.leave();
}
async function unlock(d) { await d.page.fill('#unlockPass', PASS); await d.page.press('#unlockPass', 'Enter'); await d.page.waitForSelector('#lockScreen', { state: 'hidden' }); }

const results = []; let failed = 0;
async function part(name, fn) {
  if (!name.includes(ONLY)) return; const made = [], t = Date.now();
  try { const note = await fn(async (...a) => { const d = await device(...a); made.push(d); return d; }); for (const d of made) assert(!d.errors.length, d.name + ': ' + d.errors.join('; ')); results.push(`PASS ${name} (${((Date.now() - t) / 1000).toFixed(0)} s)${note ? ': ' + note : ''}`); }
  catch (e) { failed++; results.push(`FAIL ${name}: ${e.stack}`); for (const d of made) if (SHOTS) await d.shot('failed-' + d.name).catch(() => {}); }
  console.log(results.at(-1)); for (const d of made) await d.context.close();
}

try {
  await part('turns: set up, test the recovery, a second device, a chat goes on on the screen', async (device) => {
    const token = tokenOf('turns'), a = await device('turns-a'); await a.write('MARKED question one'); const { keep, file } = await setUp(a, token);
    await keep.getByRole('button', { name: 'Test the recovery' }).click(); const told = await testRecovery(a, file); assert(/The recovery file works/.test(told) && /Chats: 1\b/.test(told) && /Nothing was imported or changed/.test(told), told);
    await a.shot('turns-5-on'); const b = await device('turns-b'); await b.write('MARKED other chat'); await letIn(a, b, token);
    assert((await b.chats()).length === 2, 'the new device has its own chat and the one from the copy');
    // b opens the chat, a goes on with it, and b sees it on the screen without touching it
    await b.leave(); await b.page.locator('#threadList li[data-id]').filter({ hasText: 'question one' }).locator('.thread-name').click(); assert(/MARKED question one/.test(await b.onScreen()), 'the chat is open on b');
    await a.write('MARKED question two'); await a.open(); await a.press('Save now', /^Saved\./); await b.open(); await b.press('Restore', /1 chat went on/); await b.leave();
    assert(/MARKED question two/.test(await b.onScreen()), 'the chat on the screen went on: ' + (await b.onScreen()).slice(-200)); assert((await b.chats()).length === 2, 'no second copy of it');
    await b.write('MARKED question three'); await b.open(); await b.press('Save now', /^Saved\./); await a.open(); await a.press('Save now', /^Saved\. .*from another device first/);
    await a.leave(); assert(/MARKED question three/.test(await a.onScreen()), 'and back again'); assert(JSON.stringify((await a.chats()).map(String).sort()) === JSON.stringify((await b.chats()).map(String).sort()), 'both have the same chats');
    await a.open(); await a.press('Restore', /Nothing new/); const list = await a.codes(); assert(list.length === 2 && list.filter((t) => /this device, manages the copy/.test(t)).length === 1, list.join(' | '));
    await b.open(); assert(await b.box.getByRole('button', { name: 'Remove' }).count() === 0 && await b.box.getByRole('button', { name: 'Add a device' }).count() === 0, 'only the managing device changes devices');
    // the file is older than the devices now, and says so; it is renewed with itself
    assert(/Renew the file/.test(await a.box.innerText()), 'the file is told to be old'); await a.box.getByRole('button', { name: 'Renew the file' }).click(); const renew = await a.titled('Renew the recovery file'); await renew.locator('textarea').fill(readFileSync(file, 'utf8')); await renew.getByRole('button', { name: 'Go on' }).click();
    const again = await a.titled('Keep the recovery file'), newer = await a.saveFile(again.getByRole('button', { name: 'Save the recovery file' })); await again.getByRole('button', { name: 'Close' }).last().click(); await a.closed(); assert(!/Renew the file\./.test(await a.box.innerText()), 'and is not old any more');
    await b.box.getByRole('button', { name: 'Test the recovery' }).click(); assert(/Chats: 2\b/.test(await testRecovery(b, newer)), 'the other device can test it too');
  });

  await part('removal: a removed device is told, the token changes, older copies go', async (device) => {
    const token = tokenOf('removal'), a = await device('removal-a'); await a.write('MARKED before removal'); const { keep, file } = await setUp(a, token); await keep.getByRole('button', { name: 'Close' }).last().click(); await a.closed();
    const b = await device('removal-b'); await letIn(a, b, token); await a.open(); await a.box.getByRole('button', { name: 'Remove', exact: true }).click(); const sure = await a.titled('Remove this device?'); assert(/still open older copies/.test(await sure.innerText()), 'the limit is said'); await sure.getByRole('button', { name: 'Remove', exact: true }).click();
    const after = await a.titled('The device was removed'); await after.getByRole('button', { name: 'Check the newest copy' }).click(); await (await a.titled('Delete older copies?')).getByRole('button', { name: 'Delete older copies' }).click();
    await a.page.waitForFunction(() => /older cop/.test(document.querySelector('#hostedCopyStatus').textContent)); assert((await a.codes()).length === 1, 'one device left');
    await a.write('MARKED after removal'); await a.open(); await a.press('Save now', /^Saved\./); await b.open(); await b.press('Restore', /was removed from the hosted copy/); assert(!(await b.chats()).flat().includes('MARKED after removal'), 'b has nothing new');
    await b.box.getByRole('button', { name: 'Turn off here' }).click(); await (await b.titled('Turn off the hosted copy here?')).getByRole('button', { name: 'Turn off here' }).click(); await b.box.getByRole('button', { name: 'Set up' }).waitFor(); assert((await b.chats()).flat().includes('MARKED before removal'), 'its chats stay');
    assert(await b.page.evaluate(() => localStorage['plc.hostedCopy.v1'] === undefined), 'its keys are gone');
    // a wrong token is told and can be put right
    const set = async (value) => { await a.box.getByRole('button', { name: 'Enter a new token' }).click(); const ask = await a.titled('Enter the token'); await ask.getByLabel('Token', { exact: true }).fill(value); await ask.getByRole('button', { name: 'Save', exact: true }).click(); await a.closed(); };
    await set('wrong-token'); await a.press('Restore', /refused the token/); await set(token); await a.press('Restore', /Nothing new/);
    // a new recovery key: the old file is refused
    await a.box.getByRole('button', { name: 'Make a new key' }).click(); await (await a.titled('Make a new recovery key')).getByRole('button', { name: 'Make a new key' }).click(); const fresh = await a.titled('Keep the recovery file'); secrets.add(await fresh.locator('#hostedRecoveryKey').textContent()); const next = await a.saveFile(fresh.getByRole('button', { name: 'Save the recovery file' }));
    await fresh.getByRole('button', { name: 'Test the recovery' }).click(); const ask = await a.titled('Test the recovery'); await ask.locator('textarea').fill(readFileSync(file, 'utf8')); await ask.getByRole('button', { name: 'Test', exact: true }).click(); await ask.locator('[role=alert]').filter({ hasText: 'does not open the newest copy' }).waitFor();
    assert(/The recovery file works/.test(await testRecovery(a, next)), 'the new one works');
  });

  // The service damages the newest copy, which the other device saved.
  await part('damaged: the managing device goes back to the copy before, says so, deletes nothing, and can still remove the device and change the key', async (device) => {
    const token = tokenOf('damaged'), a = await device('damaged-a'), list = () => readdirSync(service.folder, { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && /blobs/.test(f.parentPath)).map((f) => path.join(f.parentPath, f.name));
    const spoil = (old) => { const fresh = list().filter((f) => !old.has(f)); assert(old.size && fresh.length, 'there are older copies and a new one'); for (const f of fresh) { const bytes = readFileSync(f); bytes[bytes.length >> 1] ^= 1; writeFileSync(f, bytes); } };
    await a.write('MARKED before the damage'); const { keep } = await setUp(a, token); await keep.getByRole('button', { name: 'Close' }).last().click(); await a.closed(); const b = await device('damaged-b'), code = await letIn(a, b, token);
    let old = new Set(list()); await b.write('MARKED in the broken copy', { fresh: true }); await b.open(); await b.press('Save now', /^Saved\./); spoil(old); let there = list().length;
    await b.press('Restore', /damaged at the service.*on the device that manages it/); assert(await b.page.locator('#hostedSkipped').count() === 0, 'only the managing device goes back');
    await a.open(); await a.press('Restore', /Nothing new/); const told = await a.page.locator('#hostedSkipped').innerText(); assert(told.includes(code) && /damaged at the service/.test(told) && /every device that still has them/.test(told), told); await a.shot('damaged-1-skipped');
    await a.press('Check the newest copy', /damaged at the service.*No copy at the service was changed or deleted/); await a.page.waitForTimeout(500); assert(await a.page.locator('.app-dialog').count() === 0 && list().length === there, 'deletion is not offered, and nothing changed');
    // the copy is made good again from both devices, and nothing is lost
    await a.press('Save now', /^Saved\./); await b.press('Save now', /^Saved\./); await a.press('Restore', /1 chat came in/); assert((await a.chats()).flat().includes('MARKED in the broken copy'), 'the chat of the broken copy is back');
    await a.box.getByRole('button', { name: 'I have read this' }).click(); await a.page.locator('#hostedSkipped').waitFor({ state: 'detached' });
    // once more, and now the device that saved it is removed at once, and the key is changed
    old = new Set(list()); await b.write('MARKED broken again', { fresh: true }); await b.open(); await b.press('Save now', /^Saved\./); spoil(old); there = list().length;
    await a.box.getByRole('button', { name: 'Remove', exact: true }).click(); await (await a.titled('Remove this device?')).getByRole('button', { name: 'Remove', exact: true }).click(); await (await a.titled('The device was removed')).getByRole('button', { name: 'Later' }).click(); await a.closed();
    await a.page.locator('#hostedSkipped').waitFor(); assert((await a.codes()).length === 1, 'one device left');
    await a.box.getByRole('button', { name: 'Make a new key' }).click(); await (await a.titled('Make a new recovery key')).getByRole('button', { name: 'Make a new key' }).click(); const next = await a.titled('Keep the recovery file'); secrets.add(await next.locator('#hostedRecoveryKey').textContent()); await next.getByRole('button', { name: 'Close' }).last().click(); await a.closed();
    assert([...old].every((f) => list().includes(f)) && list().length > there, 'every older copy is still at the service'); await a.box.getByRole('button', { name: 'Check the newest copy' }).click(); await (await a.titled('Delete older copies?')).getByRole('button', { name: 'Delete older copies' }).click();
    await a.page.waitForFunction(() => /^Deleted: /.test(document.querySelector('#hostedCopyStatus').textContent)); await a.press('Restore', /Nothing new/); await a.shot('damaged-2-after');
  });

  await part('recovery: every device is lost and the file brings the chats back', async (device) => {
    const token = tokenOf('recovery'), a = await device('recovery-a'); await a.write('MARKED to be recovered'); const { keep, file, key } = await setUp(a, token); await keep.getByRole('button', { name: 'Close' }).last().click(); await a.closed();
    const c = await device('recovery-c'); await c.open(); await c.box.getByRole('button', { name: 'Recover' }).click(); const ask = await c.titled('Recover with the recovery file'), go = ask.getByRole('button', { name: 'Recover', exact: true });
    await ask.locator('textarea').fill('{"format":"plc-hosted-copy/2"}'); await go.click(); await ask.locator('[role=alert]').filter({ hasText: 'newer version' }).waitFor();
    await ask.locator('textarea').fill('words'); await go.click(); await ask.locator('[role=alert]').filter({ hasText: 'not a file or text' }).waitFor();
    await ask.locator('input[type=file]').setInputFiles(file); await c.page.waitForFunction(() => /recoveryKey/.test(document.querySelector('.app-dialog textarea').value)); await ask.getByLabel('Token', { exact: true }).fill(token); await go.click();
    const again = await c.titled('Keep the recovery file'); assert(await again.locator('#hostedRecoveryKey').textContent() === key, 'the same key'); await c.saveFile(again.getByRole('button', { name: 'Save the recovery file' })); await again.getByRole('button', { name: 'Close' }).last().click(); await c.closed(); await c.noteSecrets();
    assert(/^Recovered\. 1 chat came in/.test(await c.said()), await c.said()); assert((await c.chats()).flat().includes('MARKED to be recovered'), 'the chat is back'); assert(/this device, manages the copy/.test((await c.codes()).join()), 'c manages the copy now');
    await a.open(); await a.press('Save now', /was removed from the hosted copy/);
  });

  await part('locked: with the vault on, nothing of it is readable, and it goes on after unlocking', async (device) => {
    const token = tokenOf('locked'), a = await device('locked-a'); await a.write('MARKED in the vault'); await a.open(); await a.box.getByRole('button', { name: 'Set up' }).click(); const open = await a.titled('Set up a hosted copy'); assert(/can then be read in this browser/.test(await open.innerText()), 'without a passcode it is said'); await open.getByRole('button', { name: 'Cancel' }).click(); await a.leave();
    await lockUp(a); const { keep, file } = await setUp(a, token); await keep.getByRole('button', { name: 'Test the recovery' }).click(); await testRecovery(a, file); assert(/encrypted with your passcode/.test(await a.box.innerText()), 'and with one, that');
    const stored = await a.page.evaluate(async () => { let all = JSON.stringify({ ...localStorage, ...sessionStorage }); for (const { name } of await indexedDB.databases()) { const db = await new Promise((r) => { const q = indexedDB.open(name); q.onsuccess = () => r(q.result); }); for (const s of db.objectStoreNames) all += JSON.stringify(await new Promise((r) => { const q = db.transaction(s).objectStore(s).getAll(); q.onsuccess = () => r(q.result); })); db.close(); } return all; });
    for (const s of [...secrets, token]) assert(!stored.includes(s), 'a secret is readable in the storage'); assert(!('plc.hostedCopy.v1' in await a.page.evaluate(() => ({ ...localStorage }))), 'the record is in the vault');
    const b = await device('locked-b'); await lockUp(b); await letIn(a, b, token); await b.write('MARKED from the other vault', { fresh: true }); await b.open(); await b.press('Save now', /^Saved\./);
    await a.page.reload(); await a.page.waitForSelector('#unlockPass'); await unlock(a); await a.ready(); await a.open(); if (/Enter the token/.test(await a.box.innerText())) { await a.box.getByRole('button', { name: 'Enter the token' }).first().click(); const ask = await a.titled('Enter the token'); await ask.getByLabel('Token', { exact: true }).fill(token); await ask.getByRole('button', { name: 'Save', exact: true }).click(); await a.closed(); }
    await a.press('Restore', /1 chat came in/); assert((await a.chats()).flat().includes('MARKED from the other vault'), 'the chat came through both vaults');
  });

  await part('phone: everything fits a small screen', async (device) => {
    const a = await device('phone-a', { viewport: { width: 375, height: 667 }, isMobile: true, hasTouch: true }), fits = async (what) => { const [wide, room] = await a.page.evaluate(() => { const box = [...document.querySelectorAll('.app-dialog .sheet, #hostedCopy')].at(-1); return [Math.max(...[...box.querySelectorAll('*')].map((n) => n.getBoundingClientRect().right)), innerWidth]; }); assert(wide <= room + 1, `${what} is ${Math.round(wide)} wide on a screen of ${room}`); };
    await a.write('MARKED on a phone'); const { keep } = await setUp(a, tokenOf('phone')); await fits('the recovery file dialog'); await keep.getByRole('button', { name: 'Close' }).last().click(); await a.closed(); await fits('the section'); await a.box.scrollIntoViewIfNeeded(); await a.shot('phone-section');
    await a.box.getByRole('button', { name: 'Add a device' }).click(); await a.titled('Add a device'); await fits('the dialog for a device'); await a.shot('phone-add'); await a.dialog.getByRole('button', { name: 'Cancel' }).click();
  });
} finally { service.stop(); await h.close(); }
console.log('\n' + results.map((r) => r.split('\n')[0]).join('\n')); process.exit(failed || !results.length ? 1 : 0);
