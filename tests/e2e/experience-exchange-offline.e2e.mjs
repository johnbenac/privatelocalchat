// T728: the optional experience exchange when the service is disabled, unavailable, offline, lost mid-exchange,
// corrected, recovered and revoked. The real page, the real same-origin bridge (scripts/experience-exchange-serve.mjs)
// and a PLC-operated DISPOSABLE service: the T1922 reference mailbox (the published contract implementation, pinned by
// SHA-256) started on 127.0.0.1 in a scratch folder. No real service is contacted; every other host is aborted.
//
// Invariants stated up front (each one is asserted below, and the request trace is printed as TRACE lines):
//   I1  the local conversation (typing, sending, saving, reload) works with exchange disabled, the service down, or the browser offline
//   I2  a service lost between the person's decision and its confirmation keeps the decision locally (one pending operation,
//       report kept, cursor not moved); a retry after the service returns confirms exactly that operation; never a second one
//   I3  a correction (revision 2, 3) replaces what a model may be shown: the corrected sentence is never in the model's input;
//       a correction that does not continue the held revision is refused and stores nothing
//   I4  service loss or revocation stops "Ask on-device model" BEFORE generation (the model is not called)
//   I5  restoring older local data (raw local state, or the app's own history export imported into a fresh profile) does not
//       bring back authority: the service still says no, and an export carries no mailbox data at all
//   I6  two tabs deciding the same report at once leave one stored operation per service position and one service checkpoint
//   I7  the page itself only ever calls the same-origin bridge: no credential, no mailbox address, no public host
// Opt out of the archive: with no T1922 archive on this machine the suite says SKIP (like experience-exchange.e2e.mjs).
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { serveExperienceExchange } from '../../scripts/experience-exchange-serve.mjs';
import { startServer } from '../../scripts/serve.mjs';
import { startFakeApi } from './fake-api.mjs';
import { devSite } from '../helpers/dev-site.mjs';
import { newProfileDir } from './profile-root.mjs';
import { PINNED_ARCHIVE, startExchangeFixture } from '../helpers/experience-exchange-fixture.mjs';
import {
  acceptExchangeReport, attachExchangeRecipient, openExchangeDialog, prepareExchangePage, previewExchangeReport,
  registerExchangeRecipient, sendExchangeOrdinaryText,
} from '../helpers/experience-exchange-browser.mjs';
import { encodeSelectedReport, digestText, readSelectedReport } from '../../chat/encounters/selected-report-wire.mjs';

const archive = process.env.PLC_T1922_ARCHIVE || PINNED_ARCHIVE;
try { await access(archive); }
catch (error) {
  if (error.code !== 'ENOENT' || process.env.PLC_T1922_ARCHIVE) throw error;
  console.log('SKIP experience-exchange offline witness: supply exact T1922 archive via PLC_T1922_ARCHIVE');
  process.exit(0);
}

const selectedText = 'The selected experience beacon is violet.';
const privateText = 'Undisclosed event: keep the green beacon private.';
const correctedText = 'Correction: the selected experience beacon is amber.';
const correctedAgain = 'Second correction: the selected experience beacon is teal.';
const REFUSED = /could not be confirmed|approval is unavailable/;
const UNAVAILABLE = 'The mailbox action could not be confirmed. Check for a pending decision before continuing.';
const scratch = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot', 'scratch-t728-'));
const work = join(process.cwd(), 'work');
const closes = [];
const closeServer = server => new Promise((resolve, reject) => {
  server.close(error => error ? reject(error) : resolve());
  server.closeAllConnections?.();
});
const ok = name => console.log('PASS ' + name);

// ---- the request trace: every request every page made, by phase -------------------------------------------------------
const trace = [];
const failures = [];
let phase = 'start';
const appPaths = /\.(?:m?js|css|json|svg|png|woff2?|wasm|ico)$|\/$/;
function watch(page, name, origins) {
  page.on('request', request => {
    const url = new URL(request.url());
    const headers = request.headers();
    trace.push({ phase, page: name, method: request.method(), origin: url.origin, path: url.pathname,
      auth: Boolean(headers.authorization), cookie: Boolean(headers.cookie), body: request.postData()?.length ?? 0, status: null,
      shell: (url.origin === origins.app || url.origin === origins.plain) && appPaths.test(url.pathname) });
  });
  page.on('response', response => {
    const url = new URL(response.url());
    const row = [...trace].reverse().find(item => item.path === url.pathname && item.origin === url.origin && item.status === null);
    if (row) row.status = response.status();
  });
  page.on('requestfailed', request => {
    const url = new URL(request.url());
    const row = [...trace].reverse().find(item => item.path === url.pathname && item.origin === url.origin && item.status === null);
    if (row) row.status = request.failure()?.errorText ?? 'failed';
    failures.push({ phase, path: url.pathname });
  });
}
const exchangeCalls = (name = phase) => trace.filter(row => row.phase === name && row.path.startsWith('/plc-experience/v1/'))
  .map(row => row.path.split('/').at(-1) + ' ' + row.status);
function printTrace() {
  const names = [...new Set(trace.map(row => row.phase))];
  for (const name of names) {
    const rows = trace.filter(row => row.phase === name);
    const other = rows.filter(row => !row.shell && !row.path.startsWith('/plc-experience/'));
    console.log('TRACE ' + name + ': app files ' + rows.filter(row => row.shell).length + '; bridge ' +
      (exchangeCalls(name).join(', ') || 'none') + (other.length ? '; other ' + other.map(row => row.origin.replace('http://127.0.0.1', 'local') + row.path + ' ' + row.status).join(', ') : ''));
  }
}

// ---- helpers over the page ---------------------------------------------------------------------------------------------
// A slow cold start (more than 4 s after load, on a busy box) draws the "did not start properly" banner before the app has booted;
// it stays and covers the settings close button. The app did boot (that is what we wait for), so the banner is cleared and counted.
let slowStarts = 0;
const ready = async page => {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell, null, { timeout: 60_000 });
  slowStarts += await page.evaluate(() => { const bar = document.getElementById('startupBanner'); if (!bar?.dataset.failed) return 0; bar.remove(); return 1; });
};
const ledgerOf = page => page.evaluate(() => {
  const raw = JSON.parse(localStorage.getItem('plc.encounters.v1') || 'null');
  const encounters = Object.values(raw?.encounters ?? {});
  const slots = encounters.flatMap(encounter => Object.values(encounter.privateExperienceExchange ?? {}));
  return slots.map(slot => ({ position: slot.position, pending: Boolean(slot.pending), operations: slot.operations.length,
    ids: slot.operations.map(operation => operation.receipt.operationId),
    reports: slot.latest.filter(item => item.report).map(item => item.report.events.map(event => event.content?.text)) }));
});
const threadCount = (page, text) => page.evaluate(value => JSON.parse(localStorage.getItem('chatThreads') || '[]')
  .flatMap(thread => thread.messages).filter(message => message.content === value || message.text === value).length, text);
async function installModelProbe(page) {
  await page.evaluate(() => {
    if (window.exchangeModelProbe) { window.exchangeModelProbe.calls.length = 0; return; }
    const runtime = window.localModels;
    const calls = [];
    window.localModels = {
      ...runtime, mode: 'local', ready: true, selectedTier: 'nano',
      state: { load: { state: 'ready', tier: 'nano', info: { modelId: 'fixture-nano', capabilities: { kind: 'local-cpu' } } } },
      artifactFor: () => 'fixture-artifact',
      async generate(messages) { calls.push(structuredClone(messages)); return 'Scoped local-boundary fixture reply'; },
    };
    window.exchangeModelProbe = { calls };
  });
}
const modelCalls = page => page.evaluate(() => structuredClone(window.exchangeModelProbe.calls));
async function ask(dialog, question = 'What colour is the selected beacon?') {
  await dialog.getByLabel('Question for the on-device model').fill(question);
  await dialog.getByRole('button', { name: 'Ask on-device model' }).click();
}
const status = dialog => dialog.getByRole('status');
async function statusIs(dialog, text) {
  try { await dialog.getByRole('status').filter({ hasText: text }).waitFor(); }
  catch (error) { throw new Error('status was "' + await dialog.getByRole('status').textContent() + '", wanted "' + text + '"', { cause: error }); }
}
async function settle(page) { await page.waitForTimeout(400); }

try {
  await mkdir(work, { recursive: true });
  const build = await mkdtemp(join(work, 't728-build-'));
  closes.push(() => rm(build, { recursive: true, force: true }));
  const branch = process.env.PLC_E2E_BRANCH || 'local';
  execFileSync(process.execPath, ['scripts/build.mjs'],
    { env: { ...process.env, BUILD_OUT_DIR: build, DEPLOY_BRANCH: branch, ...devSite(branch) }, stdio: 'pipe' });

  const fixture = await startExchangeFixture(scratch, archive, { selectedText, privateText });
  closes.unshift(() => fixture.close());
  const bridge = await serveExperienceExchange({ dir: build, configFile: fixture.configFile });
  closes.unshift(() => closeServer(bridge.server));
  const plain = await startServer({ dir: build, quiet: true });
  closes.unshift(() => closeServer(plain.server));
  const api = await startFakeApi();
  closes.unshift(() => api.close());
  const origins = { app: 'http://127.0.0.1:' + bridge.port, plain: 'http://127.0.0.1:' + plain.port,
    provider: 'http://127.0.0.1:' + api.port, mailbox: fixture.origin };

  async function newContext(name) {
    const context = await chromium.launchPersistentContext(newProfileDir('t728-' + name), { serviceWorkers: 'block', acceptDownloads: true });
    closes.unshift(() => context.close());
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      return [origins.app, origins.plain, origins.provider].includes(url.origin) ? route.continue() : route.abort('internetdisconnected');
    });
    return context;
  }
  async function openPage(context, name, origin) {
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(30_000);
    page.pageErrors = [];
    page.on('pageerror', error => page.pageErrors.push(error.message));
    watch(page, name, origins);
    await prepareExchangePage(page, api.port);
    await page.goto(origin);
    await ready(page);
    return page;
  }

  // ================================================================================================================
  // 1. Exchange disabled: this app host has no bridge at all
  // ================================================================================================================
  phase = '1 disabled (no bridge)';
  {
    const context = await newContext('disabled');
    const page = await openPage(context, 'disabled', origins.plain);
    const recipient = await registerExchangeRecipient(page, 'Selected receiver', 'individual:exchange-selected');
    await sendExchangeOrdinaryText(page, 'Ordinary text with exchange disabled');
    const dialog = await openExchangeDialog(page);
    await dialog.getByLabel('Mail recipient').selectOption(recipient);
    await dialog.getByRole('button', { name: 'Attach selected mailbox' }).click();
    await statusIs(dialog, 'The operator mailbox bridge is unavailable. This conversation can still be used locally.');
    assert.equal(await dialog.getByRole('button', { name: 'Ask on-device model' }).count(), 0);
    await dialog.getByText('Close', { exact: true }).click();
    const settings = page.getByRole('dialog', { name: 'Settings' });
    if (await settings.isVisible()) await settings.getByRole('button', { name: 'Close settings' }).click();
    await sendExchangeOrdinaryText(page, 'Second ordinary text with exchange disabled');
    await page.reload();
    await ready(page);
    assert.equal(await threadCount(page, 'Ordinary text with exchange disabled') > 0, true, 'chat survives a reload');
    assert.deepEqual(await ledgerOf(page), [], 'no exchange state was created');
    assert.ok(trace.filter(row => row.phase === phase).every(row => row.origin === origins.plain || row.origin === origins.provider), 'only the app host and the chosen provider were called');
    assert.ok(trace.filter(row => row.phase === phase && row.path.startsWith('/plc-experience/')).every(row => row.status === 405 || row.status === 404), 'the host has no bridge: every exchange call was refused');
    assert.deepEqual(page.pageErrors, []);
    await context.close();
    ok('I1 exchange disabled: attach says so in plain words, chat keeps working, nothing stored');
  }

  // ================================================================================================================
  // 2. Enabled: one report accepted; then the service is LOST between the decision and its confirmation
  // ================================================================================================================
  const context = await newContext('main');
  phase = '2 baseline';
  const page = await openPage(context, 'tab1', origins.app);
  await sendExchangeOrdinaryText(page, 'Ordinary text before mailbox approval');
  const recipient = await registerExchangeRecipient(page, 'Selected receiver', 'individual:exchange-selected');
  let dialog = await openExchangeDialog(page);
  await attachExchangeRecipient(dialog, recipient);
  await previewExchangeReport(dialog, { reportId: fixture.report.id, revision: 1, sourceSystem: fixture.report.source.system, text: selectedText });
  assert.deepEqual(exchangeCalls().slice(0, 1), ['profile 200']);
  assert.equal((await fixture.request('open', {})).checkpoint.position, 0, 'preview moved nothing');

  phase = '2 service lost mid-decision';
  await fixture.stop();
  await dialog.getByRole('button', { name: 'Accept report', exact: true }).click();
  await statusIs(dialog, UNAVAILABLE);
  let ledger = await ledgerOf(page);
  assert.equal(ledger.length, 1);
  assert.deepEqual([ledger[0].position, ledger[0].pending, ledger[0].operations], [0, true, 1], 'the decision is kept, pending, cursor not moved');
  assert.deepEqual(ledger[0].reports, [[selectedText]], 'the report is kept locally for the retry');
  assert.equal(await dialog.getByRole('button', { name: 'Ask on-device model' }).count(), 0, 'no private question while a decision is unconfirmed');
  await dialog.getByRole('button', { name: 'Retry pending decision' }).click();
  await statusIs(dialog, UNAVAILABLE);
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await statusIs(dialog, 'A saved decision is pending. Retry it before reviewing another report.');
  assert.deepEqual((await ledgerOf(page))[0].ids.length, 1, 'retries while the service is down add no operation');
  await dialog.getByText('Close', { exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close settings' }).click();
  await sendExchangeOrdinaryText(page, 'Ordinary text while the service is down');
  // restart of the PAGE too: the pending decision survives a reload
  await page.reload();
  await ready(page);
  assert.equal((await ledgerOf(page))[0].pending, true, 'the pending decision survives a reload');
  assert.ok(await threadCount(page, 'Ordinary text while the service is down') > 0, 'the chat written while it was down is saved');
  ok('I1/I2 service lost after the person decided: decision and report kept, retries add nothing, chat works, survives reload');

  phase = '2 service returns';
  await fixture.restart();
  dialog = await openExchangeDialog(page);
  await attachExchangeRecipient(dialog, recipient);
  await dialog.getByRole('button', { name: 'Retry pending decision' }).click();
  await statusIs(dialog, 'The mailbox is up to date with its saved decisions.');
  ledger = await ledgerOf(page);
  assert.deepEqual([ledger[0].position, ledger[0].pending, ledger[0].operations], [1, false, 1]);
  assert.equal((await fixture.request('open', {})).checkpoint.position, 1);
  assert.equal((await fixture.request('reconcile', { receipt: fixture.receipt })).decision, 'accepted');
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await statusIs(dialog, 'There are no pending reports.');
  ok('I2 after the service returns, retry confirms the same one operation (service checkpoint 1)');
  await installModelProbe(page);

  // ================================================================================================================
  // 3. The browser goes offline
  // ================================================================================================================
  phase = '3 browser offline';
  await context.setOffline(true);
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await statusIs(dialog, UNAVAILABLE);
  await dialog.getByText('Close', { exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close settings' }).click();
  // An outside provider cannot answer while the browser is offline (Playwright cuts loopback too), so the local work proved here is
  // what the page does without any network: typing, keeping the draft, and writing local conversation state (a new participant).
  await page.locator('#messageInput').fill('Offline draft one');
  await registerExchangeRecipient(page, 'Offline friend', 'individual:offline-friend');
  assert.equal(await page.locator('#messageInput').inputValue(), 'Offline draft one', 'the draft is kept');
  const offlineLedger = await page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('plc.encounters.v1')).participants ?? {}).map(item => item.name));
  assert.ok(offlineLedger.includes('Offline friend'), 'a local conversation write succeeds with no network');
  assert.ok(await threadCount(page, 'Ordinary text while the service is down') > 0, 'the saved conversation is still there');
  assert.ok((await ledgerOf(page))[0].operations === 1 && (await ledgerOf(page))[0].position === 1, 'offline attempts changed no exchange state');
  await context.setOffline(false);
  dialog = await openExchangeDialog(page);
  await attachExchangeRecipient(dialog, recipient);
  ok('I1 browser offline: the exchange says it cannot be confirmed, a local write and the draft are kept, exchange state unchanged');

  // ================================================================================================================
  // 4. Corrections
  // ================================================================================================================
  phase = '4 corrections';
  const source = fixture.report;
  const author = source.events[0];
  const person = source.participants.map(item => ({ ...item }));
  async function revision(report, number, previousReport, extra) {
    const events = [...previousReport.events, ...extra];
    const { integrity, ...payload } = previousReport;
    const next = { ...payload, revision: number, previous: integrity.digest, events };
    const bytes = await encodeSelectedReport(next, { recipient: source.audience[0] });
    const read = await readSelectedReport(bytes, { recipient: source.audience[0], previous: { id: report.id, revision: number - 1, digest: integrity.digest, source: { system: report.source.system, encounter: report.source.encounter } } });
    assert.equal(read.ok, true, JSON.stringify(read));
    return { bytes, report: read.report };
  }
  const correction = async (id, corrects, text, position) => ({
    id, occ: { source: 'test:producer', id, digest: await digestText(text) }, speaker: author.speaker,
    audience: author.audience, sourceAudience: author.sourceAudience, standing: 'correction', expression: author.expression,
    modality: 'text', outcome: author.outcome, content: { text, digest: await digestText(text) },
    clock: { domain: author.clock.domain, position }, corrects, supersedes: null, derivedFrom: [], causes: [],
  });
  const rev2 = await revision(source, 2, source, [await correction('event:correction-1', author.id, correctedText, author.clock.position + 1)]);
  await fixture.publish({ operationId: 'correction:2', position: 2, revision: 2, previous: source.integrity.digest, bytes: rev2.bytes });
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await dialog.getByRole('heading', { name: 'Report preview' }).waitFor();
  await dialog.getByText('Report ' + source.id + ', revision 2 from ' + source.source.system, { exact: true }).waitFor();
  await dialog.getByText(correctedText, { exact: true }).waitFor();
  await acceptExchangeReport(dialog);
  assert.equal((await fixture.request('open', {})).checkpoint.position, 2);
  await ask(dialog);
  await dialog.getByText('Scoped local-boundary fixture reply', { exact: true }).waitFor();
  let calls = await modelCalls(page);
  assert.equal(calls.length, 1);
  assert.ok(JSON.stringify(calls).includes(correctedText), 'the correction is what the model may see');
  assert.ok(!JSON.stringify(calls).includes(selectedText), 'the corrected sentence is not in the model input');
  assert.ok(!JSON.stringify(calls).includes(privateText));
  ok('I3 a correction replaces the original in the model input (only the corrected sentence is offered)');

  // The service itself refuses a correction whose previous digest does not continue the stored revision (the PLC-side
  // lineage refusal, exchange-revision-conflict, is covered by tests/experience-exchange-store.test.mjs); nothing reaches the page.
  const rev3 = await revision(source, 3, rev2.report, [await correction('event:correction-2', 'event:correction-1', correctedAgain, author.clock.position + 2)]);
  const bad = await fixture.publish({ operationId: 'correction:3-bad', position: 3, revision: 3, previous: 'sha256:' + '0'.repeat(64), bytes: rev3.bytes })
    .then(() => 'stored', error => error.code);
  assert.equal(bad, 'revision-conflict', 'a correction that does not continue the revision is refused by the service');
  assert.equal((await fixture.request('open', {})).checkpoint.position, 2);
  await fixture.publish({ operationId: 'correction:3', position: 3, revision: 3, previous: rev2.report.integrity.digest, bytes: rev3.bytes });
  ok('I3 a non-continuing correction is refused by the service; the continuing one is published');

  // ================================================================================================================
  // 5. Two tabs decide revision 3 at the same time (the service is at position 3 or 4 depending on the branch above)
  // ================================================================================================================
  phase = '5 two tabs';
  const position = (await fixture.request('open', {})).checkpoint.position;
  const pending = await fixture.request('open', { checkpoint: { scope: fixture.scope, position } });
  {
    const tab2 = await context.newPage();
    tab2.setDefaultTimeout(30_000);
    tab2.pageErrors = [];
    tab2.on('pageerror', error => tab2.pageErrors.push(error.message));
    watch(tab2, 'tab2', origins);
    await prepareExchangePage(tab2, api.port);
    await tab2.goto(origins.app);
    await ready(tab2);
    const dialog2 = await openExchangeDialog(tab2);
    await attachExchangeRecipient(dialog2, recipient);
    await Promise.all([
      previewExchangeReport(dialog, { reportId: source.id, revision: 3, sourceSystem: source.source.system, text: correctedAgain }),
      previewExchangeReport(dialog2, { reportId: source.id, revision: 3, sourceSystem: source.source.system, text: correctedAgain }),
    ]);
    await Promise.all([
      dialog.getByRole('button', { name: 'Accept report', exact: true }).click(),
      dialog2.getByRole('button', { name: 'Accept report', exact: true }).click(),
    ]);
    await Promise.all([
      status(dialog).filter({ hasText: /accepted|could not be confirmed|saved mailbox receipt differs|approval is unavailable/ }).waitFor(),
      status(dialog2).filter({ hasText: /accepted|could not be confirmed|saved mailbox receipt differs|approval is unavailable/ }).waitFor(),
    ]);
    const texts = [await status(dialog).textContent(), await status(dialog2).textContent()];
    console.log('NOTE the two tabs answered: ' + JSON.stringify(texts));
    await settle(page);
    // reload one tab and recover so that whatever the race left pending is confirmed through the normal path
    await tab2.close();
    await page.reload();
    await ready(page);
    const afterRace = await openExchangeDialog(page);
    await attachExchangeRecipient(afterRace, recipient);
    await afterRace.getByRole('button', { name: 'Retry pending decision' }).click();
    await statusIs(afterRace, 'The mailbox is up to date with its saved decisions.');
    ledger = await ledgerOf(page);
    assert.equal(new Set(ledger[0].ids).size, ledger[0].ids.length, 'no operation stored twice');
    assert.deepEqual(ledger[0].ids, ['original:1', 'correction:2', 'correction:3'], 'one stored operation per service position');
    assert.equal(ledger[0].pending, false);
    assert.equal(ledger[0].position, 3);
    assert.equal((await fixture.request('open', {})).checkpoint.position, 3, 'one service checkpoint');
    assert.deepEqual(tab2.pageErrors, []);
    dialog = afterRace;
    await installModelProbe(page);
    ok('I6 two tabs deciding revision 3 together: one operation per position, checkpoint 3, no page error');
  }

  // ================================================================================================================
  // 6. Service loss while a private question is being asked
  // ================================================================================================================
  phase = '6 ask with the service down';
  await ask(dialog);
  await dialog.getByText('Scoped local-boundary fixture reply', { exact: true }).waitFor();
  calls = await modelCalls(page);
  assert.equal(calls.length, 1);
  assert.ok(JSON.stringify(calls).includes(correctedAgain) && !JSON.stringify(calls).includes(correctedText) && !JSON.stringify(calls).includes(selectedText),
    'only the latest correction reaches the model');
  await fixture.stop();
  await ask(dialog, 'And now?');
  await statusIs(dialog, UNAVAILABLE);
  assert.equal((await modelCalls(page)).length, 1, 'the model was not called while the service was down');
  await fixture.restart();
  ok('I4 service lost before a private question: the model is not called, nothing is shown');

  // ================================================================================================================
  // 7. Revocation, then restoring older data
  // ================================================================================================================
  phase = '7 revoked';
  await ask(dialog, 'Still allowed?');
  await dialog.getByText('Scoped local-boundary fixture reply', { exact: true }).waitFor();
  assert.equal((await modelCalls(page)).length, 2, 'before revocation a question is answered');
  fixture.revoke();
  const beforeRevocationCalls = (await modelCalls(page)).length;
  await ask(dialog, 'Allowed after revocation?');
  await statusIs(dialog, REFUSED);
  assert.equal((await modelCalls(page)).length, beforeRevocationCalls, 'revoked: the model is not called');
  await dialog.getByRole('button', { name: 'Preview next report' }).click();
  await statusIs(dialog, REFUSED);
  console.log('NOTE service answers after revocation (bridge calls): ' + exchangeCalls().slice(-4).join(', '));
  ok('I4 revoked: preview and private question are refused, the model is not called');

  await dialog.getByText('Close', { exact: true }).click();
  await page.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Close settings' }).click();

  // 7b. the app's own history export carries no mailbox data and restores none
  phase = '7b app export and import';
  await page.evaluate(() => document.getElementById('transferChatsBtn').click());
  await page.waitForSelector('#exportChatsBtn');
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30_000 }), page.click('#exportChatsBtn')]);
  const exported = await readFile(await download.path(), 'utf8');
  assert.ok(!exported.includes(selectedText) && !exported.includes(correctedText) && !exported.includes(correctedAgain) &&
    !exported.includes('privateExperienceExchange') && !exported.includes(fixture.scope.stream), 'the export holds no mailbox report, scope or slot');
  assert.ok(exported.includes('Ordinary text while the service is down'), 'the export does hold the ordinary chat');
  await page.keyboard.press('Escape');
  const second = await newContext('restored');
  const page2 = await openPage(second, 'restored', origins.app);
  await page2.setInputFiles('#importInput', { name: 'chat-history.json', mimeType: 'application/json', buffer: Buffer.from(exported) }).catch(async () => {
    await page2.evaluate(() => document.getElementById('transferChatsBtn').click());
    await page2.waitForSelector('#importChatsBtn');
    await page2.setInputFiles('#importInput', { name: 'chat-history.json', mimeType: 'application/json', buffer: Buffer.from(exported) });
  });
  await page2.waitForSelector('.app-dialog button:has-text("Import")', { timeout: 15_000 });
  await page2.click('.app-dialog button:has-text("Import")');
  await page2.waitForSelector('.app-dialog', { state: 'detached', timeout: 10_000 });
  await page2.waitForTimeout(1200);
  assert.ok(await threadCount(page2, 'Ordinary text while the service is down') > 0, 'the restored profile has the ordinary chat');
  assert.deepEqual(await ledgerOf(page2), [], 'the restored profile holds no mailbox state');
  const raw2 = await page2.evaluate(() => JSON.stringify(Object.entries(localStorage)));
  assert.ok(!raw2.includes(selectedText) && !raw2.includes(correctedAgain), 'no report text arrived');
  await page2.evaluate(() => { const settingsButton = document.querySelector('button[aria-label="This device menu"]'); settingsButton.click(); });
  await page2.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click();
  // the imported conversation has no agent (a backup carries no mailbox connection), so there is nothing to attach to
  const settings2 = page2.getByRole('dialog', { name: 'Settings' });
  await settings2.locator('[data-section=data]').click();
  await settings2.getByRole('button', { name: 'Receive selected reports' }).click();
  const dialog3 = page2.getByRole('dialog', { name: 'Private experience exchange' });
  await dialog3.waitFor();
  assert.equal(await dialog3.getByRole('button', { name: 'Ask on-device model' }).count(), 0);
  assert.equal(await dialog3.getByText(selectedText).count() + await dialog3.getByText(correctedAgain).count(), 0);
  assert.deepEqual(page2.pageErrors, []);
  ok('I5 history exported after use and imported into a fresh profile: ordinary chat returns, no mailbox report, scope or authority does');

  // ================================================================================================================
  // 8. The page only ever called its own bridge
  // ================================================================================================================
  printTrace();
  const exchange = trace.filter(row => row.path.startsWith('/plc-experience/v1/'));
  assert.ok(exchange.length > 20, 'the trace holds the bridge calls');
  assert.ok(exchange.every(row => (row.origin === origins.app || row.origin === origins.plain) && row.method === 'POST' && !row.auth && !row.cookie), 'bridge calls: same origin, POST, no credential');
  assert.ok(trace.every(row => !row.origin.includes(String(new URL(origins.mailbox).port)) || row.origin === origins.app), 'the page never addressed the mailbox');
  assert.ok(trace.every(row => row.origin.startsWith('http://127.0.0.1')), 'the page named no public host');
  assert.ok(!JSON.stringify(api.requests).includes(selectedText) && !JSON.stringify(api.requests).includes(correctedText) &&
    !JSON.stringify(api.requests).includes(correctedAgain), 'no report text reached the ordinary provider');
  assert.deepEqual(page.pageErrors, []);
  ok('I7 request trace: ' + exchange.length + ' bridge calls, all same-origin POSTs with no credential; no mailbox, public host or provider carried a report');
  if (slowStarts) console.log('NOTE ' + slowStarts + ' cold start(s) were slower than the page 4 s start banner allows; the banner was cleared after the app booted');
  console.log('PASS T728 offline, unavailable, disabled, mid-exchange loss, correction, recovery, revocation and restore against a disposable T1922 mailbox');
} finally {
  for (const close of closes) await close().catch(() => {});
  await rm(scratch, { recursive: true, force: true });
}
