// The real page against a live T435 mailbox. Opt in: PLC_LIVE_MAILBOX=<origin> with the receiver token file in
// PLC_LIVE_RECEIVER_TOKEN and the scope in PLC_LIVE_SCOPE (JSON). Prints statuses, ids and hashes, never report text.
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { serveExperienceExchange } from '../../scripts/experience-exchange-serve.mjs';
import { startFakeApi } from './fake-api.mjs';
import { devSite } from '../helpers/dev-site.mjs';
import { attachExchangeRecipient, openExchangeDialog, prepareExchangePage, registerExchangeRecipient, sendExchangeOrdinaryText } from '../helpers/experience-exchange-browser.mjs';

const mailbox = process.env.PLC_LIVE_MAILBOX;
if (!mailbox) { console.log('SKIP live mailbox witness: set PLC_LIVE_MAILBOX, PLC_LIVE_RECEIVER_TOKEN, PLC_LIVE_SCOPE'); process.exit(0); }
const tokenFile = process.env.PLC_LIVE_RECEIVER_TOKEN;
const scope = JSON.parse(process.env.PLC_LIVE_SCOPE);
const decline = process.env.PLC_LIVE_DECLINE === '1';
const scratch = await mkdtemp(join(process.env.PLC_LIVE_SCRATCH || '/media/Atelier', 't820-live-'));
const work = join(process.cwd(), 'work');
const closes = [];
const closeServer = server => new Promise((resolve, reject) => { server.close(e => e ? reject(e) : resolve()); server.closeAllConnections?.(); });
const log = (...a) => console.log('LIVE', ...a);

async function openLive() {
  const { readFile } = await import('node:fs/promises');
  const bearer = (await readFile(tokenFile, 'utf8')).trim();
  const r = await fetch(mailbox + '/experience-exchange/v1/streams/' + encodeURIComponent(scope.stream) + '/open',
    { method: 'POST', headers: { Authorization: 'Bearer ' + bearer, 'Content-Type': 'application/json' }, body: '{}' });
  return { status: r.status, body: await r.json() };
}

try {
  await mkdir(work, { recursive: true });
  const build = await mkdtemp(join(work, 't820-live-build-'));
  closes.push(() => rm(build, { recursive: true, force: true }));
  closes.push(() => rm(scratch, { recursive: true, force: true }));
  const profile = await mkdtemp(join(process.env.PLC_E2E_PROFILE_ROOT || '/media/Vivarium', 't820-live-'));
  closes.push(() => rm(profile, { recursive: true, force: true }));
  const branch = process.env.PLC_E2E_BRANCH || 'local';
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, BUILD_OUT_DIR: build, DEPLOY_BRANCH: branch, ...devSite(branch) }, stdio: 'pipe' });
  const configFile = join(scratch, 'config.json');
  await writeFile(configFile, JSON.stringify({ origin: mailbox, bearerFile: tokenFile, scope }), { mode: 0o600 });
  const app = await serveExperienceExchange({ dir: build, configFile });
  closes.unshift(() => closeServer(app.server));
  const api = await startFakeApi();
  closes.unshift(() => api.close());

  const before = await openLive();
  log('mailbox open before', before.status, 'position', before.body.checkpoint?.position, 'entries', before.body.entries?.length);
  assert.equal(before.status, 200);
  assert.ok(before.body.entries.length >= 1, 'a report must be delivered first');
  const context = await chromium.launchPersistentContext(profile, { serviceWorkers: 'block' });
  closes.unshift(() => context.close());
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(Number(process.env.PLC_E2E_TIMEOUT || 45_000));
  const pageErrors = [], seen = [];
  page.on('pageerror', e => pageErrors.push(e.message));
  const origin = 'http://127.0.0.1:' + app.port, providerOrigin = 'http://127.0.0.1:' + api.port;
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url());
    seen.push({ origin: url.origin, auth: request.headers().authorization });
    return url.origin === origin || url.origin === providerOrigin ? route.continue() : route.abort('internetdisconnected');
  });
  await prepareExchangePage(page, api.port);
  await page.goto(origin);
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  await sendExchangeOrdinaryText(page, 'Ordinary text before mailbox approval');
  const agent = await registerExchangeRecipient(page, 'Selected receiver', 'individual:t820-live');

  let dialog = await openExchangeDialog(page);
  await attachExchangeRecipient(dialog, agent);
  for (const [label] of [['Stream'], ['Publisher']]) await dialog.getByText(label, { exact: false }).first().waitFor();
  // One decision per delivered report, in order: accept the first, refuse the others (PLC_LIVE_DECLINE=1 refuses all).
  const expect = (process.env.PLC_LIVE_EXPECT || '').split(',').filter(Boolean);
  let position = before.body.checkpoint.position;
  for (const [index, { entry }] of before.body.entries.entries()) {
    if (expect[index]) assert.ok(entry.object.sha256.startsWith('sha256:' + expect[index]), 'delivered hash matches the one announced');
    await dialog.getByRole('button', { name: 'Preview next report' }).click();
    await dialog.getByRole('heading', { name: 'Report preview' }).waitFor();
    await dialog.getByText('Report ' + entry.reportId + ', revision ' + entry.revision + ' from ' + scope.sourceSystem, { exact: true }).waitFor();
    const mid = await openLive();
    assert.equal(mid.body.checkpoint.position, position, 'preview changes no decision');
    log('preview report', entry.reportId, 'position', entry.position, 'bytes', entry.object.byteCount, entry.object.sha256, 'checkpoint unchanged', position);
    const refuse = decline || index > 0;
    const choice = refuse ? ['Refuse report', 'Report refused.'] : ['Accept report', 'Report accepted for this conversation and recipient.'];
    await dialog.getByRole('button', { name: choice[0], exact: true }).click();
    await dialog.getByText(choice[1], { exact: true }).waitFor();
    const after = await openLive();
    assert.equal(after.body.checkpoint.position, position + 1);
    log(choice[0], entry.reportId, 'checkpoint', position, '->', after.body.checkpoint.position);
    position += 1;
  }
  const first = before.body.entries[0].entry;

  await page.reload();
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  dialog = await openExchangeDialog(page);
  await attachExchangeRecipient(dialog, agent);
  await dialog.getByRole('button', { name: 'Retry pending decision' }).click();
  await dialog.getByText('The mailbox is up to date with its saved decisions.', { exact: true }).waitFor();
  log('reload and retry: up to date');

  assert.ok(seen.every(r => !r.auth || r.origin === origin) && !seen.some(r => r.origin.includes('aiofourown')), 'the page never reaches or carries a credential to the mailbox');
  assert.ok(!JSON.stringify(api.requests).includes(first.reportId));
  const end = await openLive();
  log('final mailbox checkpoint', end.body.checkpoint.position, 'entries left', end.body.entries.length);
  assert.deepEqual(pageErrors, []);
  log('PASS real page against', mailbox);
} finally {
  for (const close of closes) await close().catch(() => {});
}
