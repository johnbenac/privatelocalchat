import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { serveExperienceExchange } from '../../scripts/experience-exchange-serve.mjs';
import { startFakeApi } from './fake-api.mjs';
import { devSite } from '../helpers/dev-site.mjs';
import { PINNED_ARCHIVE, startExchangeFixture } from '../helpers/experience-exchange-fixture.mjs';
import {
  acceptExchangeReport, attachExchangeRecipient, openExchangeDialog, prepareExchangePage, previewExchangeReport,
  registerExchangeRecipient, sendExchangeOrdinaryText,
} from '../helpers/experience-exchange-browser.mjs';

const archive = process.env.PLC_T1922_ARCHIVE || PINNED_ARCHIVE;
try { await access(archive); }
catch (error) {
  if (error.code !== 'ENOENT' || process.env.PLC_T1922_ARCHIVE) throw error;
  console.log('SKIP experience-exchange browser witness: supply exact T1922 archive via PLC_T1922_ARCHIVE');
  process.exit(0);
}

const realModel = process.env.PLC_T446_REAL_MODEL === '1';
let preparingWeights = false;
const selectedText = 'The selected experience beacon is violet.';
const privateText = 'Undisclosed event: keep the green beacon private.';
const scratch = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot', 'scratch-t446-browser-'));
const work = join(process.cwd(), 'work');
let profile, context, fixture, app, api;
const closes = [];
const closeServer = server => new Promise((resolve, reject) => {
  server.close(error => error ? reject(error) : resolve());
  server.closeAllConnections?.();
});

try {
  await mkdir(work, { recursive: true });
  const build = await mkdtemp(join(work, 't446-browser-build-'));
  closes.push(() => rm(build, { recursive: true, force: true }));
  profile = await mkdtemp(join(process.env.PLC_E2E_PROFILE_ROOT || '/media/Vivarium', 't446-browser-'));
  closes.push(() => rm(profile, { recursive: true, force: true }));
  const branch = process.env.PLC_E2E_BRANCH || 'local';
  const env = { ...process.env, BUILD_OUT_DIR: build, DEPLOY_BRANCH: branch, ...devSite(branch) };
  execFileSync(process.execPath, ['scripts/build.mjs'], { env, stdio: 'pipe' });

  fixture = await startExchangeFixture(scratch, archive, { selectedText, privateText });
  closes.unshift(() => fixture.close());
  app = await serveExperienceExchange({ dir: build, configFile: fixture.configFile });
  closes.unshift(() => closeServer(app.server));
  api = await startFakeApi();
  closes.unshift(() => api.close());

  context = await chromium.launchPersistentContext(profile, { serviceWorkers: 'block' });
  closes.unshift(() => context.close());
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(15_000);
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  const requests = [];
  const origin = 'http://127.0.0.1:' + app.port;
  const providerOrigin = 'http://127.0.0.1:' + api.port;
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.pathname.startsWith('/plc-experience/v1/')) {
      requests.push({ origin: url.origin, action: url.pathname.split('/').at(-1), auth: request.headers().authorization });
    }
    if (url.origin === origin || url.origin === providerOrigin ||
        (preparingWeights && url.origin === 'https://cdn.aiofourown.com' && url.pathname.startsWith('/models/'))) {
      return route.continue();
    }
    return route.abort('internetdisconnected');
  });
  await prepareExchangePage(page, api.port);
  await page.goto(origin);
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  await sendExchangeOrdinaryText(page, 'Ordinary text before mailbox approval');
  const assigned = await registerExchangeRecipient(page, 'Selected receiver', 'individual:exchange-selected');
  const other = await registerExchangeRecipient(page, 'Other receiver', 'individual:exchange-other');
  assert.notEqual(assigned, other);
  assert.deepEqual(requests, [], 'Opening the app and sending text never contacts a mailbox');

  let dialog = await openExchangeDialog(page);
  await attachExchangeRecipient(dialog, assigned);
  await previewExchangeReport(dialog, {
    reportId: fixture.report.id, revision: fixture.report.revision, sourceSystem: fixture.report.source.system, text: selectedText,
  });
  assert.equal(await dialog.getByText(privateText, { exact: true }).count(), 0);
  assert.equal(await dialog.getByRole('button', { name: 'Ask on-device model' }).count(), 0);
  assert.equal((await fixture.request('open', {})).checkpoint.position, 0);
  assert.equal((await fixture.request('reconcile', { receipt: fixture.receipt })).kind,
    'receiver-outcome-unconfirmed');
  assert.ok(!requests.some(r => r.action === 'admit' || r.action === 'checkpoint'));

  await acceptExchangeReport(dialog);
  assert.equal((await fixture.request('open', {})).checkpoint.position, 1);
  assert.equal((await fixture.request('reconcile', { receipt: fixture.receipt })).decision, 'accepted');
  assert.ok(!JSON.stringify(api.requests).includes(selectedText), 'Ordinary API request excludes the report');
  assert.equal(await page.evaluate(text => JSON.stringify(window.plcApp.currentThread().messages).includes(text), selectedText), false);

  // Reload with the same profile and prove its local decision survived. Replace
  // only the model boundary for a deterministic inspection of actual app inputs.
  await page.reload();
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  if (realModel) {
    preparingWeights = true;
    try {
      const load = page.evaluate(async () => {
        window.localModels.setMode('local');
        await window.localModels.switchTier('nano');
        await window.localModels.ensureReady();
      });
      const prompt = page.getByRole('dialog').filter({ hasText: 'Where the models come from' });
      await Promise.all([load, prompt.getByRole('button', { name: 'Download', exact: true }).click({ timeout: 30_000 })]);
      assert.equal(await page.evaluate(() => window.localModels.state.load.info?.capabilities?.kind), 'local-cpu');
    } finally { preparingWeights = false; }
  }
  dialog = await openExchangeDialog(page);
  await dialog.getByLabel('Mail recipient').selectOption(other);
  await dialog.getByRole('button', { name: 'Attach selected mailbox' }).click();
  await dialog.getByText('This mailbox is already attached to another conversation or recipient.', { exact: true }).waitFor();
  assert.equal(await dialog.getByRole('button', { name: 'Ask on-device model' }).count(), 0);
  assert.equal(await dialog.getByText(selectedText, { exact: true }).count(), 0);
  await attachExchangeRecipient(dialog, assigned);
  await dialog.getByRole('button', { name: 'Retry pending decision' }).click();
  await dialog.getByText('The mailbox is up to date with its saved decisions.', { exact: true }).waitFor();
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await dialog.getByText('There are no pending reports.', { exact: true }).waitFor();

  await page.evaluate(useReal => {
    const runtime = window.localModels;
    const generate = runtime.generate;
    const calls = [], failures = [];
    if (useReal) {
      runtime.generate = async function (messages, options) {
        calls.push({ messages: structuredClone(messages), binding: structuredClone(options?.binding) });
        try { return await generate.call(this, messages, options); }
        catch (error) {
          failures.push(error?.code || error?.name || 'generation-failed');
          throw error;
        }
      };
    } else {
      window.localModels = {
        ...runtime,
        mode: 'local', ready: true, selectedTier: 'nano',
        state: { load: { state: 'ready', tier: 'nano', info: { modelId: 'fixture-nano', capabilities: { kind: 'local-cpu' } } } },
        artifactFor: () => 'fixture-artifact',
        async generate(messages, options) {
          calls.push({ messages: structuredClone(messages), binding: structuredClone(options?.binding) });
          return 'Scoped local-boundary fixture reply';
        },
      };
    }
    window.exchangeModelProbe = {
      calls, failures,
      restore() {
        runtime.generate = generate;
        window.localModels = runtime;
        runtime.setMode('api');
      },
    };
  }, realModel);
  await dialog.getByLabel('Question for the on-device model').fill('What is the selected beacon color?');
  await dialog.getByRole('button', { name: 'Ask on-device model' }).click();
  if (realModel) {
    try {
      await dialog.locator('p[aria-live=polite]').filter({ hasText: /\S/ }).waitFor({ timeout: 90_000 });
    } catch (cause) {
      const status = await dialog.getByRole('status').textContent();
      const probe = await page.evaluate(() => ({
        requests: window.exchangeModelProbe.calls.length,
        failures: window.exchangeModelProbe.failures,
      }));
      throw new Error('Real local-model witness did not receive a reply. ' + status + ' ' + JSON.stringify(probe), { cause });
    }
    assert.notEqual(await dialog.locator('p[aria-live=polite]').textContent(), 'The on-device model returned no reply.');
  } else {
    await dialog.getByText('Scoped local-boundary fixture reply', { exact: true }).waitFor();
  }
  const calls = await page.evaluate(() => window.exchangeModelProbe.calls);
  assert.equal(calls.length, 1);
  if (realModel) {
    assert.equal(calls[0].binding.tier, 'nano');
    assert.ok(calls[0].binding.model && calls[0].binding.artifact);
  } else {
    assert.deepEqual(calls[0].binding, { tier: 'nano', model: 'fixture-nano', artifact: 'fixture-artifact' });
  }
  assert.ok(JSON.stringify(calls).includes(selectedText));
  assert.ok(!JSON.stringify(calls).includes(privateText));
  assert.ok(!JSON.stringify(calls).includes('Ordinary text before mailbox approval'));
  await page.evaluate(() => window.exchangeModelProbe.restore());

  // Tombstone removes the confirmed report and advances via an explicit local action.
  await fixture.withdraw();
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await dialog.getByText('The publisher withdrew this report. No report text is available.', { exact: true }).waitFor();
  assert.equal((await fixture.request('open', {})).checkpoint.position, 1);
  await dialog.getByRole('button', { name: 'Acknowledge withdrawal' }).click();
  await dialog.getByText('Withdrawal acknowledged.', { exact: true }).waitFor();
  assert.equal((await fixture.request('open', {})).checkpoint.position, 2);
  assert.equal(await dialog.getByRole('button', { name: 'Ask on-device model' }).count(), 0);

  await dialog.getByRole('button', { name: 'Disconnect mailbox' }).click();
  await dialog.getByText('Close', { exact: true }).click();
  const settings = page.getByRole('dialog', { name: 'Settings' });
  if (await settings.isVisible()) await settings.getByRole('button', { name: 'Close settings' }).click();
  await sendExchangeOrdinaryText(page, 'Ordinary text after withdrawal and disconnect');
  assert.ok(!JSON.stringify(api.requests).includes(selectedText));
  assert.ok(requests.length > 0 && requests.every(request => request.origin === origin && !request.auth));
  assert.deepEqual(pageErrors, []);

  console.log('PASS T446 selected scratch T1922 mailbox, same-origin bridge, explicit preview/admit, durable reload, withdrawal and isolated text; ' +
    (realModel ? 'real on-device nano CPU generation' : 'deterministic local-model boundary fixture'));
} finally {
  for (const close of closes) await close();
  await rm(scratch, { recursive: true, force: true });
}
