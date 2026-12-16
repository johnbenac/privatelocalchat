// Send chosen chats, memory and presets as a sealed file; receive them in another profile, row by row (T846).
// A workflow sealed by the operator is checked, shown and offered only as a file; one the validator refuses is refused whole.
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { selectMemory, selectResource, sealTransfer } from '../../vendor/private-exchange/index.mjs';
import { serveExperienceExchange } from '../../scripts/experience-exchange-serve.mjs';
import { startFakeApi } from './fake-api.mjs';
import { devSite } from '../helpers/dev-site.mjs';
import { prepareExchangePage } from '../helpers/experience-exchange-browser.mjs';

const CHAT_ID = 'sx-chat-1';
const chat = { id: CHAT_ID, title: 'Lantern notes', systemPrompt: '', createdAt: 1000, updatedAt: 2000, futureField: { keep: true },
  messages: [{ id: 'm1', role: 'user', content: 'Where is the lantern?', at: 1000 }, { id: 'm2', role: 'assistant', content: 'On the harbour wall.', at: 1500 }] };
const memoryItems = [{ id: 'mem-1', text: 'Prefers tea in the evening', at: 1 }];
const presetList = [{ id: 'preset-1', name: 'Harbour guide', prompt: 'Answer as a harbour guide.' }];
const backup = { format: 'plc-backup/1', memory: { items: memoryItems.map(m => ({ text: m.text })) }, presets: presetList.map(p => ({ name: p.name, prompt: p.prompt })) };
const memoryEntry = selectMemory(backup, { memory: [0], presets: ['Harbour guide'] });
const WORKFLOWS = new URL('../../vendor/authored-profiles/tests/fixtures/workflow-resource/', import.meta.url);
const workflowBytes = await readFile(new URL('accepted.json', WORKFLOWS));
const workflowEntry = selectResource('workflow', 'wf:review-note', workflowBytes);
const refusedEntry = selectResource('workflow', 'wf:refused', await readFile(new URL('refused-newer-package.json', WORKFLOWS)));
const sender = 'installation:source';
const recipient = 'recipient:fixture';
const grant = { sender, recipient, epoch: 1, active: true, expiresAt: Date.now() + 3_600_000, actions: ['send', 'receive'], resources: [
  { id: 'plc-thread:' + CHAT_ID, kind: 'history', version: '1', sourceSystem: 'plc:selected-thread' },
  { id: memoryEntry.id, kind: 'memory', version: '1', sourceSystem: 'plc:selected-thread' },
  ...[workflowEntry, refusedEntry].map(e => ({ id: e.id, kind: e.kind, version: e.version, sourceSystem: e.source.system }))] };
const pairKey = randomBytes(32);

const scratch = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot', 'scratch-t846-browser-'));
const work = join(process.cwd(), 'work');
const closes = [];
const closeServer = server => new Promise((resolve, reject) => { server.close(e => e ? reject(e) : resolve()); server.closeAllConnections?.(); });

async function openPage(origin, apiPort, profile, seed) {
  const context = await chromium.launchPersistentContext(profile, { serviceWorkers: 'block' });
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
  if (seed) await page.addInitScript(({ chat, memory, presets }) => {
    if (localStorage.getItem('chatThreads') === null) {
      localStorage.setItem('chatThreads', JSON.stringify([chat]));
      localStorage.setItem('plc.memory.v1', JSON.stringify({ enabled: true, items: memory }));
      localStorage.setItem('plc.presets.v1', JSON.stringify(presets));
    }
  }, { chat, memory: memoryItems, presets: presetList });
  await page.goto(origin);
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  return { page, errors, context };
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
  const build = await mkdtemp(join(work, 't846-browser-build-'));
  closes.push(() => rm(build, { recursive: true, force: true }));
  closes.push(() => rm(scratch, { recursive: true, force: true }));
  const branch = process.env.PLC_E2E_BRANCH || 'local';
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, BUILD_OUT_DIR: build, DEPLOY_BRANCH: branch, ...devSite(branch) }, stdio: 'pipe' });
  await writeFile(join(scratch, 'grant.json'), JSON.stringify(grant), { mode: 0o600 });
  await writeFile(join(scratch, 'pair.key'), pairKey.toString('base64url'), { mode: 0o600 });
  await writeFile(join(scratch, 'config.json'), JSON.stringify({ transfer: { grantFile: 'grant.json', keyFile: 'pair.key' } }), { mode: 0o600 });
  const app = await serveExperienceExchange({ dir: build, configFile: join(scratch, 'config.json') });
  closes.unshift(() => closeServer(app.server));
  const api = await startFakeApi();
  closes.unshift(() => api.close());
  const origin = 'http://127.0.0.1:' + app.port;
  const root = process.env.PLC_E2E_PROFILE_ROOT || '/media/Vivarium';
  const profileA = await mkdtemp(join(root, 't846-a-'));
  const profileB = await mkdtemp(join(root, 't846-b-'));
  closes.push(() => rm(profileA, { recursive: true, force: true }), () => rm(profileB, { recursive: true, force: true }));

  // Sender: tick one chat, one memory item and one preset; a sealed file is saved.
  const a = await openPage(origin, api.port, profileA, true);
  await openSettingsButton(a.page, 'Send chosen chats and items');
  const sendDialog = a.page.getByRole('dialog', { name: 'Send chats and items' });
  await sendDialog.getByRole('button', { name: 'Make sealed file' }).click();
  await sendDialog.getByText('Tick at least one item first.', { exact: true }).waitFor();
  await sendDialog.getByLabel('Chat: Lantern notes').check();
  await sendDialog.getByLabel('Memory: Prefers tea in the evening').check();
  await sendDialog.getByLabel('Preset: Harbour guide').check();
  const [download] = await Promise.all([a.page.waitForEvent('download'), sendDialog.getByRole('button', { name: 'Make sealed file' }).click()]);
  const sealedPath = join(scratch, 'chosen.sealed');
  await download.saveAs(sealedPath);
  await sendDialog.getByText('The sealed file was saved.', { exact: false }).waitFor();
  const sealedText = (await readFile(sealedPath)).toString();
  assert.ok(!sealedText.includes('harbour wall') && !sealedText.includes('tea in the evening'), 'the file does not hold readable text');
  assert.ok(!JSON.stringify(api.requests).includes('harbour wall'), 'nothing went to the provider');

  // Receiver in a fresh profile: nothing is written until every row has a choice.
  const b = await openPage(origin, api.port, profileB, false);
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const dialog = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await dialog.locator('input[type=file]').setInputFiles(sealedPath);
  await dialog.getByText('Choose what to do with each item.', { exact: false }).waitFor();
  const chatChoice = dialog.getByLabel('What to do with Lantern notes: 2 messages');
  const memoryChoice = dialog.getByLabel('What to do with Prefers tea in the evening');
  const presetChoice = dialog.getByLabel('What to do with preset Harbour guide');
  await chatChoice.selectOption('add');
  await dialog.getByRole('button', { name: 'Apply my choices' }).click();
  await dialog.getByText('Choose what to do with every item first. Nothing was changed.', { exact: true }).waitFor();
  assert.ok(!(await b.page.evaluate(() => localStorage.getItem('chatThreads') || '')).includes('sx-chat-1'), 'no chat was written yet');
  await dialog.getByRole('button', { name: 'Show chat' }).click();
  await b.page.getByText('assistant: On the harbour wall.', { exact: false }).waitFor();
  await b.page.getByRole('button', { name: 'Close' }).last().click();
  await memoryChoice.selectOption('add');
  await presetChoice.selectOption('add');
  await dialog.getByRole('button', { name: 'Apply my choices' }).click();
  await dialog.getByText('Done: 3 added', { exact: false }).waitFor();
  await b.page.waitForFunction(() => JSON.parse(localStorage.getItem('chatThreads') || '[]').some(t => t.id === 'sx-chat-1'));
  const kept = await b.page.evaluate(() => JSON.parse(localStorage.getItem('chatThreads')).find(t => t.id === 'sx-chat-1'));
  assert.deepEqual(kept.futureField, { keep: true }, 'fields this version does not know are kept');
  assert.equal(kept.messages[1].content, 'On the harbour wall.');
  assert.match(await b.page.evaluate(() => localStorage.getItem('plc.memory.v1')), /Prefers tea in the evening/);
  assert.match(await b.page.evaluate(() => localStorage.getItem('plc.presets.v1')), /Harbour guide/);

  // The same file again: everything is identical, so it can only be skipped, and applying changes nothing.
  await b.page.keyboard.press('Escape');
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const again = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await again.locator('input[type=file]').setInputFiles(sealedPath);
  await again.getByLabel('What to do with Lantern notes: 2 messages').waitFor();
  assert.deepEqual(await again.getByLabel('What to do with Lantern notes: 2 messages').locator('option').allTextContents(), ['Choose…', 'Skip it']);

  // A changed local copy offers copy and replace; replace asks once more.
  await b.page.evaluate(() => {
    window.plcApp.threads().find(t => t.id === 'sx-chat-1').title = 'Lantern notes (mine)';   // through the page's own save
    return window.plcApp.persistThreads(['sx-chat-1']);
  });
  await b.page.reload();
  await b.page.waitForFunction(() => window.__plcBooted && window.plcShell);
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const third = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await third.locator('input[type=file]').setInputFiles(sealedPath);
  const differs = third.getByLabel('What to do with Lantern notes: 2 messages');
  await differs.waitFor();
  assert.deepEqual(await differs.locator('option').allTextContents(), ['Choose…', 'Skip it', 'Add as a copy', 'Replace mine']);
  await differs.selectOption('replace');
  await third.getByLabel('What to do with Prefers tea in the evening').selectOption('skip');
  await third.getByLabel('What to do with preset Harbour guide').selectOption('skip');
  await third.getByRole('button', { name: 'Apply my choices' }).click();
  const confirmDialog = b.page.getByRole('dialog', { name: 'Replace what you have?' });
  await confirmDialog.waitFor();
  await confirmDialog.getByRole('button', { name: 'Cancel' }).click();
  await third.getByText('Nothing was replaced.', { exact: false }).waitFor();
  assert.match(await b.page.evaluate(() => localStorage.getItem('chatThreads')), /Lantern notes \(mine\)/);
  await third.getByRole('button', { name: 'Apply my choices' }).click();
  await b.page.getByRole('dialog', { name: 'Replace what you have?' }).getByRole('button', { name: 'Replace' }).click();
  await third.getByText('Done:', { exact: false }).waitFor();
  assert.match(await b.page.evaluate(() => localStorage.getItem('chatThreads')), /"title":"Lantern notes"/);

  // A workflow (sealed here as the operator would): checked, described, offered only as a file; nothing is kept in the app.
  const sealWorkflow = async (name, entry) => {
    const { packet } = sealTransfer({ operationId: 'file:' + name, entries: [entry] }, { grant, key: pairKey, now: Date.now() });
    await writeFile(join(scratch, name), packet);
    return join(scratch, name);
  };
  const keysBefore = await b.page.evaluate(() => Object.keys(localStorage).sort());
  await b.page.keyboard.press('Escape');
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const wf = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await wf.locator('input[type=file]').setInputFiles(await sealWorkflow('workflow.sealed', workflowEntry));
  const wfChoice = wf.getByLabel('What to do with workflow \u201cReview an edited note\u201d');
  await wfChoice.waitFor();
  assert.deepEqual(await wfChoice.locator('option').allTextContents(), ['Choose…', 'Save it as a file', 'Skip it'], 'a workflow is saved as a file or skipped');
  await wf.getByRole('button', { name: 'Show workflow' }).click();
  const shown = b.page.getByRole('dialog', { name: 'Received workflow' });
  await shown.waitFor();
  const described = await shown.innerText();
  for (const part of ['Review an edited note', 'Takes: note', 'Gives: text', 'Edit a note (fixture:edit-note 0)', 'does not run workflows'])
    assert.ok(described.includes(part), part + ' is shown');
  await shown.getByRole('button', { name: 'Close', exact: true }).last().click();
  await wfChoice.selectOption('add');
  const [saved] = await Promise.all([b.page.waitForEvent('download'), wf.getByRole('button', { name: 'Apply my choices' }).click()]);
  assert.equal(saved.suggestedFilename(), 'review-an-edited-note.workflow.json');
  await saved.saveAs(join(scratch, 'saved.workflow.json'));
  assert.deepEqual(await readFile(join(scratch, 'saved.workflow.json')), workflowBytes, 'the exact checked bytes are saved');
  await wf.getByText('1 saved as a file.', { exact: false }).waitFor();
  assert.deepEqual(await b.page.evaluate(() => Object.keys(localStorage).sort()), keysBefore, 'no storage key was added');

  // A workflow the pinned validator refuses (a newer package format) refuses the whole transfer.
  await b.page.keyboard.press('Escape');
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const wfBad = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await wfBad.locator('input[type=file]').setInputFiles(await sealWorkflow('refused.sealed', refusedEntry));
  await wfBad.getByText('is not one this version can read', { exact: false }).waitFor();
  assert.equal(await wfBad.getByRole('button', { name: 'Apply my choices' }).isVisible(), false);

  // A tampered file is refused with one plain sentence and nothing changes.
  const bad = JSON.parse(sealedText);
  bad[2] = (bad[2][0] === 'A' ? 'B' : 'A') + bad[2].slice(1);
  await writeFile(join(scratch, 'bad.sealed'), JSON.stringify(bad));
  await b.page.keyboard.press('Escape');
  await openSettingsButton(b.page, 'Receive chosen chats and items');
  const last = b.page.getByRole('dialog', { name: 'Receive chats and items' });
  await last.locator('input[type=file]').setInputFiles(join(scratch, 'bad.sealed'));
  await last.getByText('could not be opened here', { exact: false }).waitFor();
  assert.deepEqual([...a.errors, ...b.errors], []);
  console.log('thread-exchange e2e passed');
} finally {
  for (const close of closes) await close().catch(() => {});
}
