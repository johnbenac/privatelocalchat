// A plain character sent through the private endpoint and through a sealed file, received and reviewed (T2134).
// Nothing is saved on receipt: the ordinary character review opens and Save there is the decision.
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { serveExperienceExchange } from '../../scripts/experience-exchange-serve.mjs';
import { startFakeApi } from './fake-api.mjs';
import { devSite } from '../helpers/dev-site.mjs';
import { prepareExchangePage } from '../helpers/experience-exchange-browser.mjs';
import { newProfileDir } from './profile-root.mjs';

const bundle = await readFile(new URL('../fixtures/characters/examples/minimal.bundle.json', import.meta.url), 'utf8');
const KEY = 'plc.characters.v1';
const grant = { sender: 'installation:source', recipient: 'recipient:fixture', epoch: 1, active: true, expiresAt: Date.now() + 3_600_000, actions: ['send', 'receive'], resources: [] };
const work = join(process.cwd(), 'work');
const closes = [];
const closeServer = server => new Promise((resolve, reject) => { server.close(e => e ? reject(e) : resolve()); server.closeAllConnections?.(); });

async function openPage(origin, apiPort) {
  const context = await chromium.launchPersistentContext(newProfileDir('char-exchange'), { serviceWorkers: 'block' });
  closes.unshift(() => context.close());
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(Number(process.env.PLC_E2E_TIMEOUT || 45_000));
  const errors = [];
  page.on('pageerror', error => { errors.push(error.message); console.log('PAGEERROR', error.message); });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin || url.origin === 'http://127.0.0.1:' + apiPort ? route.continue() : route.abort('internetdisconnected');
  });
  await prepareExchangePage(page, apiPort);
  await page.goto(origin);
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  return { page, errors };
}

async function openSettingsButton(page, name) {
  const settings = page.getByRole('dialog', { name: 'Settings' });
  if (!await settings.isVisible()) {
    await page.getByRole('button', { name: 'This device menu' }).click();
    await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click();
  }
  await settings.locator('[data-section=data]').click();
  await settings.getByRole('button', { name }).click();
}

try {
  await mkdir(work, { recursive: true });
  const build = await mkdtemp(join(work, 't2134-build-'));
  const scratch = await mkdtemp(join(tmpdir(), 'scratch-t2134-'));
  closes.push(() => rm(build, { recursive: true, force: true }), () => rm(scratch, { recursive: true, force: true }));
  const branch = process.env.PLC_E2E_BRANCH || 'local';
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, BUILD_OUT_DIR: build, DEPLOY_BRANCH: branch, ...devSite(branch) }, stdio: 'pipe' });
  const key = randomBytes(32).toString('base64url');
  const bearer = randomBytes(32).toString('base64url');
  const write = (dir, name, value) => writeFile(join(dir, name), value, { mode: 0o600 });
  const dirs = { a: join(scratch, 'sender'), b: join(scratch, 'receiver') };
  for (const d of Object.values(dirs)) { await mkdir(d); await write(d, 'grant.json', JSON.stringify(grant)); await write(d, 'pair.key', key); }
  await write(dirs.b, 'bearer', bearer); await write(dirs.a, 'bearer', bearer);
  await write(dirs.b, 'config.json', JSON.stringify({ transfer: { grantFile: 'grant.json', keyFile: 'pair.key', bearerFile: 'bearer', receive: { host: '127.0.0.1', port: 0 } } }));
  const receiver = await serveExperienceExchange({ dir: build, configFile: join(dirs.b, 'config.json') });
  closes.unshift(() => closeServer(receiver.server));
  await write(dirs.a, 'config.json', JSON.stringify({ transfer: { grantFile: 'grant.json', keyFile: 'pair.key', send: { origin: 'http://127.0.0.1:' + receiver.directPort, bearerFile: 'bearer' } } }));
  const sender = await serveExperienceExchange({ dir: build, configFile: join(dirs.a, 'config.json') });
  closes.unshift(() => closeServer(sender.server));
  const api = await startFakeApi();
  closes.unshift(() => api.close());

  // Sender: keep the character through the ordinary review, then name it in the operator's grant.
  const a = await openPage('http://127.0.0.1:' + sender.port, api.port);
  if (!await a.page.locator('#systemPromptInput').isVisible()) { await a.page.click('#shellPlus'); await a.page.click('.shell-pop .shell-pop-row:has-text("Instructions for this chat")'); }
  const [chooser] = await Promise.all([a.page.waitForEvent('filechooser'), a.page.click('#importCharacterBtn')]);
  await chooser.setFiles({ name: 'minimal.bundle.json', mimeType: 'application/json', buffer: Buffer.from(bundle) });
  await a.page.waitForSelector('.app-dialog:has-text("Review character")');
  await a.page.click('.app-dialog .dialog-actions .primary');
  await a.page.waitForFunction(() => !document.querySelector('.app-dialog'));
  const sentId = await a.page.evaluate(async key => {
    const url = performance.getEntriesByType('resource').map(e => e.name).find(n => n.includes('character-package.mjs'));
    const { bundleTextFromSource } = await import(url);
    const state = JSON.parse(localStorage.getItem(key));
    const text = bundleTextFromSource((state.records ?? state)[0].source);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    return 'plc-character:' + Array.from(digest, b => b.toString(16).padStart(2, '0')).join('').slice(0, 16);
  }, KEY);
  for (const d of Object.values(dirs)) await write(d, 'grant.json', JSON.stringify({ ...grant, resources: [{ id: sentId, kind: 'character', version: '1', sourceSystem: 'plc:selected-thread' }] }));

  await openSettingsButton(a.page, 'Send chosen chats and items');
  const sendDialog = a.page.getByRole('dialog', { name: 'Send chats and items' });
  const box = sendDialog.getByLabel(/^Character: /);
  await box.waitFor();
  await sendDialog.getByRole('button', { name: 'Send to the private endpoint' }).click();
  await sendDialog.getByText('Tick at least one item first.', { exact: true }).waitFor();
  await box.check();
  await sendDialog.getByRole('button', { name: 'Send to the private endpoint' }).click();
  await sendDialog.getByText('Sent to the private endpoint.', { exact: false }).waitFor();

  // Receiver, a fresh profile: the character waits at the endpoint; nothing is saved until Save in the review.
  const b = await openPage('http://127.0.0.1:' + receiver.port, api.port);
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const dialog = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await dialog.getByRole('button', { name: 'Check the private endpoint' }).click();
  const choice = dialog.getByLabel('What to do with character ' + sentId);
  await choice.waitFor();
  assert.deepEqual(await choice.locator('option').allTextContents(), ['Choose…', 'Review it', 'Skip it'], 'a character is reviewed or skipped, never merged or replaced');
  await dialog.getByRole('button', { name: 'Apply my choices' }).click();
  await dialog.getByText('Choose what to do with every item first. Nothing was changed.', { exact: true }).waitFor();
  await choice.selectOption('add');
  await dialog.getByRole('button', { name: 'Apply my choices' }).click();
  await dialog.getByText('1 to review', { exact: false }).waitFor();
  assert.equal(await b.page.evaluate(k => localStorage.getItem(k), KEY), null, 'applying saved nothing');
  await dialog.getByRole('button', { name: /^Review received character/ }).click();
  await b.page.waitForSelector('.app-dialog:has-text("Review character")');
  assert.ok((await b.page.locator('#charReviewText').inputValue()).length > 0, 'the character instructions are shown for review');
  await b.page.click('.app-dialog:has-text("Review character") button:has-text("Save as new character")');
  await b.page.waitForFunction(k => localStorage.getItem(k) !== null, KEY);

  // The operation was discarded after applying; a sealed file of the same character is now identical: skip only.
  await b.page.keyboard.press('Escape');
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const again = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await again.getByRole('button', { name: 'Check the private endpoint' }).click();
  await again.getByText('Nothing has arrived at the private endpoint.', { exact: true }).waitFor();

  await a.page.keyboard.press('Escape');
  await openSettingsButton(a.page, 'Send chosen chats and items');
  const again2 = a.page.getByRole('dialog', { name: 'Send chats and items' });
  await again2.getByLabel(/^Character: /).check();
  const [download] = await Promise.all([a.page.waitForEvent('download'), again2.getByRole('button', { name: 'Make sealed file' }).click()]);
  const sealedPath = join(scratch, 'character.sealed');
  await download.saveAs(sealedPath);
  assert.ok(!(await readFile(sealedPath)).toString().includes('instructions'), 'the file holds no readable text');
  await again.locator('input[type=file]').setInputFiles(sealedPath);
  const identical = again.getByLabel('What to do with character ' + sentId);
  await identical.waitFor();
  assert.deepEqual(await identical.locator('option').allTextContents(), ['Choose…', 'Skip it'], 'a character already held can only be skipped');
  assert.deepEqual([...a.errors, ...b.errors], []);
  console.log('character-exchange e2e passed');
} finally {
  for (const close of closes) await close().catch(() => {});
}
