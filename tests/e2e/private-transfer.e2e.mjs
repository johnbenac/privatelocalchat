import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright';
import { objectIdentity, sealTransfer, sendDirectTransfer } from '../../vendor/private-exchange/index.mjs';
import { serveExperienceExchange } from '../../scripts/experience-exchange-serve.mjs';
import { encodeSelectedReport, FORMAT } from '../../chat/encounters/selected-report-wire.mjs';
import { digestOf } from '../../chat/encounters/records.mjs';
import { startFakeApi } from './fake-api.mjs';
import { devSite } from '../helpers/dev-site.mjs';
import { prepareExchangePage, registerExchangeRecipient, sendExchangeOrdinaryText } from '../helpers/experience-exchange-browser.mjs';

const sender = 'installation:source';
const recipient = 'recipient:fixture';
const sourceSystem = 'source:fixture';
const source = { system: sourceSystem, encounter: 'source:encounter', revision: 'source:revision' };
const grant = { sender, recipient, epoch: 1, active: true, expiresAt: Date.now() + 3_600_000, actions: ['send', 'receive'],
  resources: ['report:file', 'report:wire'].map(id => ({ id, kind: 'selected-report', version: '1', sourceSystem })) };

async function artifact(id, text) {
  const report = { format: FORMAT, id, revision: 1, previous: null, source, audience: [recipient],
    participants: [{ id: recipient, kind: 'human', standing: 'asserted', individualId: null }],
    events: [{ id: 'event:' + id, occ: { source: sourceSystem, id: 'occurrence:' + id, digest: digestOf(text) },
      speaker: recipient, audience: [recipient], sourceAudience: 'list', standing: 'reported', expression: 'external',
      modality: 'text', outcome: 'received', content: { text, digest: digestOf(text) }, clock: { domain: 'fixture', position: 1 },
      corrects: null, supersedes: null, derivedFrom: [], causes: [] }], omissions: [] };
  return encodeSelectedReport(report, { recipient });
}
const entry = (id, bytes) => ({ id, kind: 'selected-report', version: '1', source: { system: sourceSystem, record: id, revision: 1 },
  change: { kind: 'put', previous: null }, object: objectIdentity(bytes), bytes, reference: null });

const fileText = 'The file report says the lantern is amber.';
const wireText = 'The endpoint report says the harbour is quiet.';
const scratch = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot', 'scratch-t820-browser-'));
const work = join(process.cwd(), 'work');
let profile, context, app, api;
const closes = [];
const closeServer = server => new Promise((resolve, reject) => { server.close(e => e ? reject(e) : resolve()); server.closeAllConnections?.(); });

try {
  await mkdir(work, { recursive: true });
  const build = await mkdtemp(join(work, 't820-browser-build-'));
  closes.push(() => rm(build, { recursive: true, force: true }));
  closes.push(() => rm(scratch, { recursive: true, force: true }));
  profile = await mkdtemp(join(process.env.PLC_E2E_PROFILE_ROOT || '/media/Vivarium', 't820-browser-'));
  closes.push(() => rm(profile, { recursive: true, force: true }));
  const branch = process.env.PLC_E2E_BRANCH || 'local';
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, BUILD_OUT_DIR: build, DEPLOY_BRANCH: branch, ...devSite(branch) }, stdio: 'pipe' });

  const key = randomBytes(32);
  const bearer = randomBytes(32).toString('base64url');
  await writeFile(join(scratch, 'grant.json'), JSON.stringify(grant), { mode: 0o600 });
  await writeFile(join(scratch, 'pair.key'), key.toString('base64url'), { mode: 0o600 });
  await writeFile(join(scratch, 'bearer'), bearer, { mode: 0o600 });
  const directPort = 20000 + Math.floor(Math.random() * 20000);
  await writeFile(join(scratch, 'config.json'), JSON.stringify({ transfer: { grantFile: 'grant.json', keyFile: 'pair.key', bearerFile: 'bearer',
    receive: { host: '127.0.0.1', port: directPort } } }), { mode: 0o600 });
  app = await serveExperienceExchange({ dir: build, configFile: join(scratch, 'config.json') });
  closes.unshift(() => closeServer(app.server));
  api = await startFakeApi();
  closes.unshift(() => api.close());

  const fileBytes = await artifact('report:file', fileText);
  const wireBytes = await artifact('report:wire', wireText);
  const seal = (operationId, id, bytes) => sealTransfer({ operationId, entries: [entry(id, bytes)] }, { grant, key, now: Date.now() }).packet;
  const sealedFile = join(scratch, 'report.sealed');
  await writeFile(sealedFile, seal('file:e2e', 'report:file', fileBytes));
  assert.ok(!(await readFile(sealedFile)).toString().includes(fileText), 'the file on disk does not hold the report text');

  context = await chromium.launchPersistentContext(profile, { serviceWorkers: 'block' });
  closes.unshift(() => context.close());
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(Number(process.env.PLC_E2E_TIMEOUT || 45_000));
  const pageErrors = [];
  page.on('pageerror', error => { pageErrors.push(error.message); console.log('PAGEERROR', error.message); });
  if (process.env.PLC_E2E_DEBUG) { page.on('console', m => console.log('CONSOLE', m.type(), m.text().slice(0, 300))); page.on('requestfailed', r => console.log('REQFAIL', r.url().slice(0, 150))); }
  const origin = 'http://127.0.0.1:' + app.port;
  const providerOrigin = 'http://127.0.0.1:' + api.port;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.origin === origin || url.origin === providerOrigin ? route.continue() : route.abort('internetdisconnected');
  });
  await prepareExchangePage(page, api.port);
  await page.goto(origin);
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  await sendExchangeOrdinaryText(page, 'Ordinary text before any transfer');
  const agent = await registerExchangeRecipient(page, 'Selected receiver', 'individual:transfer-selected');

  async function openDialog() {
    const settings = page.getByRole('dialog', { name: 'Settings' });
    if (!await settings.isVisible()) {
      await page.getByRole('button', { name: 'This device menu' }).click();
      await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click();
    }
    await settings.locator('[data-section=data]').click();
    await settings.getByRole('button', { name: 'Receive a private report file' }).click();
    const dialog = page.getByRole('dialog', { name: 'Private report transfer' });
    await dialog.waitFor();
    await dialog.getByLabel('Mail recipient').selectOption(agent);
    await dialog.getByRole('button', { name: 'Attach private transfer' }).click();
    await dialog.getByRole('status').filter({ hasText: 'Private transfer attached for' }).waitFor();
    return dialog;
  }

  let dialog = await openDialog();
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await dialog.getByText('There are no pending reports.', { exact: true }).waitFor();

  // A sealed file, chosen by the person.
  await dialog.locator('input[type=file]').setInputFiles(sealedFile);
  await dialog.getByText('File verified. Preview the next report to review it.', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await dialog.getByText(fileText, { exact: true }).waitFor();
  assert.equal(await page.evaluate(text => JSON.stringify(window.plcApp.currentThread().messages).includes(text), fileText), false);
  await dialog.getByRole('button', { name: 'Accept report', exact: true }).click();
  await dialog.getByText('Report accepted for this conversation and recipient.', { exact: true }).waitFor();

  // A report at the private endpoint: wrong credential is refused, the right one is held for review.
  const direct = 'http://127.0.0.1:' + directPort;
  assert.equal((await sendDirectTransfer(direct, seal('wire:e2e', 'report:wire', wireBytes), { bearer: randomBytes(32).toString('base64url') })).status, 404);
  assert.equal((await sendDirectTransfer(direct, seal('wire:e2e', 'report:wire', wireBytes), { bearer })).status, 200);
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await dialog.getByText(wireText, { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Refuse report', exact: true }).click();
  await dialog.getByText('Report refused.', { exact: true }).waitFor();

  // Nothing went to the provider, and the decisions survive a reload.
  assert.ok(!JSON.stringify(api.requests).includes(fileText) && !JSON.stringify(api.requests).includes(wireText));
  await page.reload();
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  dialog = await openDialog();
  await dialog.getByRole('button', { name: 'Retry pending decision' }).click();
  await dialog.getByText('The mailbox is up to date with its saved decisions.', { exact: true }).waitFor();
  assert.deepEqual(pageErrors, []);
  console.log('private-transfer e2e passed');
} finally {
  for (const close of closes) await close().catch(() => {});
}
