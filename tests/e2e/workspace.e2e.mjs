// T1955 real Chromium with a disposable source-pinned Workspace and Platform catalog.
// Run with Node 22 after setting PLC_WORKSPACE_SOURCE and PLC_CATALOG_SOURCE if checkouts live elsewhere.
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {once} from 'node:events';
import {mkdir, mkdtemp, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright';
import {startServer} from '../../scripts/serve.mjs';
import {devSite} from '../helpers/dev-site.mjs';
import {prepareExchangePage, sendExchangeOrdinaryText} from '../helpers/experience-exchange-browser.mjs';
import {startFakeApi} from './fake-api.mjs';
import {newProfileDir} from './profile-root.mjs';
import {startWorkspaceFixture, workspaceFixturePins} from './workspace-fixture.mjs';

const work = join(process.cwd(), 'work');
await mkdir(work, {recursive: true});
const build = await mkdtemp(join(work, 't1955-build-'));
const cleanups = [() => rm(build, {recursive: true, force: true})];
const branch = process.env.PLC_E2E_BRANCH || 'main';
const clean = async () => {
  for (const close of cleanups.reverse()) await close();
};

try {
  execFileSync(process.execPath, ['scripts/build.mjs'], {stdio: 'pipe',
    env: {...process.env, DEPLOY_BRANCH: branch, BUILD_OUT_DIR: build, ...devSite(branch)}});
  const fixture = await startWorkspaceFixture();
  cleanups.push(() => fixture.close());
  const api = await startFakeApi();
  cleanups.push(() => api.close());
  const app = await startServer({dir: build, handleRequest: fixture.handleRequest, quiet: true});
  cleanups.push(async () => {
    const closed = once(app.server, 'close');
    app.server.close();
    app.server.closeAllConnections();
    await closed;
  });
  const profile = newProfileDir('t1955-workspace');
  cleanups.push(() => rm(profile, {recursive: true, force: true}));
  const context = await chromium.launchPersistentContext(profile, {serviceWorkers: 'block'});
  cleanups.push(() => context.close());
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(15_000);
  const origin = 'http://127.0.0.1:' + app.port;
  const appErrors = [];
  page.on('pageerror', error => appErrors.push(error.message));
  const provider = 'http://127.0.0.1:' + api.port;
  await context.route('**/*', route => [origin, provider].includes(new URL(route.request().url()).origin)
    ? route.continue() : route.abort('internetdisconnected'));
  await prepareExchangePage(page, api.port);
  await page.goto(origin, {waitUntil: 'domcontentloaded', timeout: 45_000});
  const ready = () => page.waitForFunction(() => window.__plcBooted && window.plcShell, null, {timeout: 30_000});
  await ready();
  const banner = page.locator('#startupBanner[data-failed="1"]');
  if (await banner.isVisible() && /The app files did not finish loading/.test(await banner.textContent())) {
    await Promise.all([
      page.waitForNavigation({waitUntil: 'domcontentloaded', timeout: 45_000}),
      banner.getByRole('button', {name: 'Update the app'}).click(),
    ]);
    await ready();
  }
  assert.equal(await banner.isVisible(), false, 'PLC started without a failure banner');

  await sendExchangeOrdinaryText(page, 'Ordinary chat before selecting Workspace');
  assert.equal(fixture.calls.length, 0);
  console.log('PASS ordinary chat before configuring the fixture');

  const settings = page.getByRole('dialog', {name: 'Settings'});
  await page.getByRole('button', {name: 'This device menu'}).click();
  await page.locator('.shell-pop-row').getByText('Settings', {exact: true}).click();
  await settings.locator('[data-section=data]').click();
  const feeds = settings.getByRole('region', {name: 'Private report feeds'});
  for (const name of ['Workspace selected receiver', 'Other receiver']) {
    await feeds.getByLabel('New recipient name').fill(name);
    await feeds.getByRole('button', {name: 'Register recipient', exact: true}).click();
    await feeds.getByLabel('Approved recipient', {exact: true}).getByRole('option', {name, exact: true})
      .waitFor({state: 'attached'});
  }
  await settings.getByRole('button', {name: 'Close settings'}).click();

  const dialog = page.getByRole('dialog', {name: 'Workspace', exact: true});
  const field = label => dialog.getByLabel(label, {exact: true});
  const button = name => dialog.getByRole('button', {name, exact: true});
  const status = pattern => dialog.getByRole('status').filter({hasText: pattern});
  const receipt = () => dialog.getByLabel('Workspace operation receipt', {exact: true});
  const providerCount = api.requests.length;

  async function configure(config = fixture.config) {
    for (const [label, property] of Object.entries({
      Installation: 'installation', Workspace: 'workspace', Audience: 'audience', 'Workspace grant': 'grant',
      'Workspace grant epoch': 'epoch', 'Catalog source': 'source', 'Catalog grant epoch': 'catalogEpoch',
      'Catalog access token': 'catalogBearer', 'Workspace access token': 'workspaceBearer',
    })) {
      await field(label).fill(String(config[property]));
    }
    await field('Receiving agent').selectOption({label: 'Workspace selected receiver'});
  }

  const requests = (predicate) => fixture.calls.filter(predicate);
  const writes = () => requests(call => call.backend === 'core' && call.method === 'POST'
    && /\/operations$/.test(call.path));
  const transfers = () => requests(call => call.backend === 'core' && call.method !== 'GET'
    && /\/transfers(?:\/|$)/.test(call.path));
  async function connectAndBrowse() {
    await button('Connect to Workspace').click();
    await button('Browse workspace').click();
  }
  async function review(action, {id, title, text} = {}) {
    await field('Workspace action').selectOption(action);
    if (id !== undefined) await field('Artifact ID').fill(id);
    if (title !== undefined) await field('Artifact title').fill(title);
    if (text !== undefined) await field('Operation text').fill(text);
    const before = [writes().length, transfers().length];
    await button('Review operation').click();
    const confirmation = page.getByRole('button', {name: 'Confirm operation', exact: true});
    await confirmation.waitFor();
    assert.deepEqual([writes().length, transfers().length], before, 'review does not mutate the selected service');
    return confirmation;
  }
  async function readReceipt(action) {
    const visible = receipt().filter({hasText: 'Outcome: committed'});
    await visible.waitFor();
    const rendered = await visible.textContent();
    const op = /^Operation ([^\n]+)\n/.exec(rendered)?.[1];
    assert.ok(op, 'receipt contains an original operation ID');
    const original = await fixture.supplier.request('GET', '/operations/' + op);
    assert.equal(original.status, 200);
    const result = original.value;
    assert.equal(result.outcome, 'committed');
    const resource = result.result.resource;
    for (const value of [result.principal, resource.resource.id, resource.revision, resource.digest]) {
      assert.ok(rendered.includes(value), action + ' renders exact provider receipt field ' + value);
    }
    return result;
  }

  async function attachSelection() {
    await button('Browse workspace').click();
    await field('Workspace record').selectOption(fixture.catalogRecord);
    await button('Attach exact revision').click();
    await status(/exact Workspace revision attached/i).waitFor();
  }

  await page.getByRole('button', {name: 'Add files and more'}).click();
  await page.locator('.shell-pop-row').getByText('Workspace', {exact: true}).click();
  await dialog.waitFor();
  await configure({...fixture.config, catalogBearer: fixture.hiddenCatalogBearer});
  assert.equal(fixture.calls.length, 0, 'opening and filling the Workspace dialog does not contact providers');
  await connectAndBrowse();
  await status(/not found|denied|not accessible|refused|not available/i).waitFor();
  assert.equal(await field('Workspace record').getByRole('option', {name: /Selected fixture document/}).count(), 0);
  await button('Disconnect').click();
  await configure();
  await button('Connect to Workspace').click();
  await attachSelection();
  assert.equal(await dialog.getByLabel('Workspace source preview').textContent(), fixture.original);
  const exactPath = '/resources/artifact/' + fixture.exact.resource.id + '/revisions/' + fixture.exact.revision;
  assert.equal(requests(call => call.backend === 'catalog' && call.path.endsWith('/records/' + fixture.catalogRecord)).length, 2);
  assert.equal(requests(call => call.backend === 'core' && decodeURIComponent(call.path)
    .endsWith(exactPath + '/bytes/' + fixture.exact.digest)).length, 1);
  assert.equal(api.requests.length, providerCount, 'attachment transfers no prompt to the chat provider');
  console.log('PASS current catalog grant and exact selected attachment at the real Workspace service');

  const cancelledWrites = writes().length;
  const cancelledTransfers = transfers().length;
  await review('create', {id: 'cancelled-document', title: 'Unapproved work', text: 'Do not send'});
  await page.getByRole('dialog', {name: 'Confirm Workspace operation'})
    .getByRole('button', {name: 'Cancel', exact: true}).click();
  assert.equal(writes().length, cancelledWrites, 'cancelled review never writes the operation');
  assert.equal(transfers().length, cancelledTransfers, 'cancelled review never stages artifact bytes');
  const create = await review('create', {id: 'browser-document', title: 'Browser created work', text: 'Browser body'});
  await create.click();
  await readReceipt('create');
  await button('Clear operation').click();

  // The reviewed exact revision is intentionally made stale before the first confirm.
  const stale = await review('revise', {text: 'Must not replace other edits'});
  const external = await fixture.advanceRevision();
  await stale.click();
  await status(/conflict|revision changed|different revision/i).waitFor();
  const afterConflict = await fixture.supplier.request('GET', '/resources/artifact/' + fixture.exact.resource.id);
  assert.deepEqual(afterConflict.value.reference, external);
  await button('Clear operation').click();
  fixture.publishSelection(external);
  await attachSelection();

  // The real supplier commits one comment and loses its first response. The same UI intent reconciles and retries exactly.
  const comment = await review('comment', {text: 'One browser comment'});
  fixture.dropNextOperation('artifact.comment');
  await comment.click();
  try {
    await receipt().filter({hasText: 'Outcome unconfirmed.'}).waitFor();
  } catch (error) {
    throw new Error('Lost-response evidence: receipt ' + JSON.stringify(await receipt().textContent())
      + ', latest route effects ' + JSON.stringify(fixture.calls.slice(-4)), {cause: error});
  }
  const lostOriginal = /^Operation ([^\n]+)\n/.exec(await receipt().textContent())?.[1];
  assert.ok(lostOriginal);
  const beforeRecovery = writes().length;
  await button('Retry exact operation').click();
  const retry = await readReceipt('comment replay');
  assert.equal(retry.operationId, lostOriginal);
  assert.equal(writes().length, beforeRecovery + 1);
  const receiptRead = page.waitForResponse(response => response.request().method() === 'GET'
    && response.url().endsWith('/operations/' + lostOriginal));
  await button('Check operation receipt').click();
  assert.equal((await receiptRead).status(), 200);
  const journal = await fixture.supplier.request('GET', '/resources/journal-entry');
  assert.equal(journal.value.items.filter(item => item.data.text === 'One browser comment').length, 1);
  await button('Clear operation').click();

  const revise = await review('revise', {text: 'Browser revised body'});
  await revise.click();
  const revised = await readReceipt('revise');
  assert.notEqual(revised.result.resource.revision, external.revision);
  await button('Clear operation').click();
  fixture.publishSelection(revised.result.resource);
  await attachSelection();

  const archive = await review('archive');
  await archive.click();
  await readReceipt('archive');
  await button('Clear operation').click();
  assert.equal((await fixture.supplier.request('GET', '/resources/artifact/' + fixture.exact.resource.id)).status, 404);

  const denied = await review('create', {id: 'denied-browser-document', title: 'Denied work', text: 'Never staged'});
  fixture.revokeSource();
  await denied.click();
  await status(/not found|denied|not accessible|refused|not available/i).waitFor();
  assert.equal(api.requests.length, providerCount, 'Workspace operations never invoke the chat provider');

  await button('Disconnect').click();
  if (await dialog.isVisible()) await button('Close').click();
  const beforeNormal = fixture.calls.length;
  await sendExchangeOrdinaryText(page, 'Ordinary chat after Workspace disconnect');
  assert.equal(fixture.calls.length, beforeNormal);
  assert.deepEqual(appErrors, []);
  assert.deepEqual(fixture.errors, []);
  console.log('PASS T1955 exact attachment, current denial, visible conflict, create/revise/comment/retire, lost reply and exact receipt replay');
  console.log('PASS ordinary chat did not contact Workspace and Workspace did not invoke chat');
  console.log('T1955 pins ' + JSON.stringify(workspaceFixturePins));
} finally {
  await clean();
}
