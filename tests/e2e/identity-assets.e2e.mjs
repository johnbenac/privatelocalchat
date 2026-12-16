// Load the two packaged browser entry points from a configured local site.
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { startServer } from '../../scripts/serve.mjs';
import { identitySiteConfig } from '../helpers/identity-site.mjs';
import { now, provider, signDiscovery, signHandoff, signKeySet } from '../helpers/fixture-issuer.mjs';

const work = path.resolve('work');
await mkdir(work, { recursive: true });
const scratch = await mkdtemp(path.join(work, 'identity-browser-'));
let server, browser;
try {
  const out = path.join(scratch, 'build');
  const siteConfig = await identitySiteConfig(scratch, { ...provider, label: 'Identity fixture' });
  const commit = '1'.repeat(40);
  execFileSync(process.execPath, ['scripts/build.mjs'], {
    env: {
      ...process.env, TARGET: 'site', DEPLOY_BRANCH: process.env.PLC_E2E_BRANCH || 'main',
      GITHUB_SHA: commit, BUILD_OUT_DIR: out, SITE_DIR: 'tests/fixtures/site', SITE_CONFIG_PATH: siteConfig
    },
    stdio: 'pipe'
  });
  const served = await startServer({ dir: out, quiet: true });
  server = served.server;
  const origin = 'http://127.0.0.1:' + served.port;
  const base = origin + '/releases/' + commit + '/vendor/identity/';

  const engine = process.env.PLC_E2E_ENGINE || 'chromium';
  const browserType = { chromium, firefox, webkit }[engine];
  assert.ok(browserType, 'Expected chromium, firefox or webkit');
  browser = await browserType.launch();
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const remote = [];
  await context.route('**/*', async route => {
    const url = route.request().url();
    if (new URL(url).origin === origin) return route.continue();
    remote.push(url);
    await route.abort();
  });
  const page = await context.newPage();
  const loaded = new Set();
  page.on('request', request => {
    if (request.url().startsWith(base)) loaded.add(request.url());
  });
  await page.goto(origin + '/');
  assert.equal(loaded.size, 0, 'the configured page leaves identity modules idle');
  const exports = await page.evaluate(async url => {
    const [verifier, client] = await Promise.all([
      import(url + 'issuer-verifier/issuer.mjs'),
      import(url + 'issuer-client/client.mjs')
    ]);
    return {
      contract: verifier.CONTRACT,
      verifier: typeof verifier.verifyDiscovery,
      succession: typeof verifier.applySuccession,
      handoff: typeof client.beginHandoff
    };
  }, base);
  assert.deepEqual(exports, {
    contract: 'cosmoshot/issuer/0.1.0-draft.1',
    verifier: 'function', succession: 'function', handoff: 'function'
  });
  assert.equal(loaded.size, 31, 'the browser loads every module in the release-local closure');
  const keySet = signKeySet();
  const proof = await page.evaluate(async ({ flowUrl, data }) => {
    const { verifyIdentityHandoff } = await import(flowUrl);
    return verifyIdentityHandoff({ ...data, provider: window.SITE_CONFIG.identityProviders[0] });
  }, {
    flowUrl: origin + '/releases/' + commit + '/chat/connections/identity-flow.mjs',
    data: { now, keySet: JSON.stringify(keySet), discovery: JSON.stringify(signDiscovery(keySet)), handoff: signHandoff() }
  });
  assert.deepEqual(proof.link, {
    issuer: provider.id, subject: 'fixture-subject', linkedAt: now, via: 'handoff'
  });
  assert.deepEqual(remote, [], 'the configured page and module load use only the loopback site');
  console.log('PASS identity recognition verifies synthetic signed documents on the configured local site');

  const callback = await context.newPage();
  const requests = [];
  callback.on('request', request => {
    if (!request.isNavigationRequest()) requests.push(request);
  });
  const response = await callback.goto(origin + '/connect/return?code=synthetic-return-code');
  assert.equal(response.status(), 200);
  assert.equal(response.request().redirectedFrom(), null);
  assert.equal(response.headers()['cache-control'], 'no-store');
  assert.equal(response.headers()['referrer-policy'], 'no-referrer');
  await callback.waitForFunction(() => window.__plcBooted);
  assert.ok(requests.length > 0);
  const entry = requests.find(request => request.url().endsWith('/local-models.js'));
  assert.equal((await entry.allHeaders()).referer, undefined);
  for (const request of requests) {
    const referrer = (await request.allHeaders()).referer ?? '';
    assert.doesNotMatch(referrer, /connect\/return|synthetic-return-code/);
  }
  assert.deepEqual(remote, [], 'opening the return shell does not contact an issuer');
  console.log('PASS the configured return shell is no-store and its URL never appears in asset referrers');

  const saved = await callback.evaluate(async ({ modules, signed }) => {
    const [{ receiveIdentityReturn }, { createIdentityLinkStore }, { createIdentityDiscoveryCache }, { app, appLocal }] = await Promise.all([
      import(modules + 'chat/connections/identity-return.mjs'),
      import(modules + 'chat/connections/link-store.mjs'),
      import(modules + 'chat/connections/identity-discovery-cache.mjs'),
      import(modules + 'chat/vault/vault-store.mjs')
    ]);
    const [provider] = window.SITE_CONFIG.identityProviders;
    const url = new URL('/connect/return', location.origin);
    url.search = new URLSearchParams({ code: 'c'.repeat(43), state: 's'.repeat(43), iss: provider.issuer });
    const links = createIdentityLinkStore({ storage: appLocal, vault: app, now: () => signed.now });
    const cache = createIdentityDiscoveryCache({ storage: appLocal, vault: app, providers: [provider], now: () => signed.now });
    const received = await receiveIdentityReturn({
      url, providers: [provider], cache, now: () => signed.now,
      finishHandoff: async () => {
        history.replaceState(null, '', '/');
        return signed.handoff;
      },
      clearReturn: () => history.replaceState(null, '', '/'),
      fetchDocument: async address => new Response(
        address.endsWith('/identity/keys') ? signed.keySet : signed.discovery
      )
    });
    if (!received.ok) return received;
    return {
      before: await links.read(),
      write: await received.save(links),
      after: await links.read(),
      cached: Boolean(await cache.read(provider)),
      second: await received.save(links)
    };
  }, {
    modules: origin + '/releases/' + commit + '/',
    signed: { now, keySet: JSON.stringify(keySet), discovery: JSON.stringify(signDiscovery(keySet)), handoff: signHandoff() }
  });
  assert.deepEqual(saved.before, { ok: true, links: [] });
  assert.equal(saved.write.status, 'linked');
  assert.deepEqual(saved.after, { ok: true, links: [saved.write.link] });
  assert.equal(saved.write.link.subject, 'fixture-subject');
  assert.equal(saved.cached, true);
  assert.deepEqual(saved.second, { ok: false, code: 'no-pending-link' });
  assert.deepEqual(remote, [], 'the injected exchange and trust-document transport made no remote requests');
  console.log('PASS synthetic return saves one verified link through the real browser store');

  await callback.waitForFunction(() => Boolean(window.plcShell));
  await callback.evaluate(() => window.plcShell.openSettings('general'));
  const settings = callback.getByRole('dialog', { name: 'Settings', exact: true });
  await settings.getByRole('button', { name: 'Connections', exact: true }).click();
  await settings.getByText('Linked on this device · fixture-', { exact: true }).waitFor();
  await settings.getByRole('button', { name: 'Unlink', exact: true }).click();
  await callback.getByRole('dialog', { name: 'Remove this connection?' })
    .getByRole('button', { name: 'Unlink', exact: true }).click();
  await settings.getByText('Connection removed.', { exact: true }).waitFor();
  assert.deepEqual(await callback.evaluate(() => window.plcApp.identityConnections.read()), { ok: true, links: [] });
  assert.deepEqual(await callback.evaluate(() => JSON.parse(localStorage.getItem('plc.identityDiscovery.v1')).entries), []);
  assert.deepEqual(remote, [], 'displaying and unlinking a connection require no issuer request');
  console.log('PASS Settings shows and unlinks a saved connection without an issuer request');

  assert.equal(new URL(callback.url()).pathname, '/');
  assert.equal(new URL(callback.url()).search, '', 'an unmatched callback still clears the return query');
  const validReturn = new URL('/connect/return', origin);
  validReturn.search = new URLSearchParams({ code: 'c'.repeat(43), state: 's'.repeat(43), iss: provider.issuer });
  await context.route(validReturn.href, async route => {
    const original = await route.fetch();
    const html = await original.text();
    const testClient = 'const identityClientModule = "fixture-identity-client.mjs";';
    const liveClient = "const identityClientModule = 'vendor/identity/issuer-client/client.mjs';";
    assert.ok(html.includes(liveClient));
    await route.fulfill({ response: original, body: html.replace(liveClient, testClient) });
  });
  const fixtureResult = JSON.stringify(signHandoff());
  await context.route(origin + '/releases/' + commit + '/fixture-identity-client.mjs', route =>
    route.fulfill({ contentType: 'application/javascript', body: [
      'export async function logoutApplication() {',
      '  sessionStorage.removeItem("cosmoshot.identity.flow." + "a".repeat(43));',
      '}',
      'export function beginHandoff(config) {',
      '  if (sessionStorage.getItem("cosmoshot.identity.flow." + "a".repeat(43))) throw Error("old flow still present");',
      '  document.body.dataset.fixtureIdentityScope = config.scopes.join();',
      '  document.body.dataset.fixtureIdentityIssuer = config.identityOrigin;',
      '}',
      'export async function finishHandoff(config, { callbackUrl }) {',
      '  if (location.search || location.pathname !== "/connect/return" || callbackUrl !== ' + JSON.stringify(validReturn.href) + ') throw Error("callback ordering");',
      '  if (config.scopes.join() !== "recognise") throw Error("wrong scope");',
      '  return ' + fixtureResult + ';',
      '}'
    ].join('\n') }));
  for (const [path, document] of [
    ['/.well-known/cosmoshot-issuer', signDiscovery(keySet)], ['/identity/keys', keySet]
  ]) await context.route(provider.issuer + path, route =>
    route.fulfill({ json: document, headers: { 'access-control-allow-origin': origin } }));
  const startup = await context.newPage();
  await startup.clock.setFixedTime(new Date(now));
  await startup.goto(validReturn.href);
  await startup.getByText('Identity linked on this device.', { exact: true }).waitFor();
  assert.equal(new URL(startup.url()).search, '');
  const linked = await startup.evaluate(() => window.plcApp.identityConnections.read());
  assert.equal(linked.links.length, 1);
  assert.equal(linked.links[0].subject, 'fixture-subject');
  console.log('PASS startup strips the return query before fixture exchange and saves the verified link');
  await startup.waitForFunction(() => Boolean(window.plcShell));
  await startup.evaluate(() => window.plcShell.openSettings('general'));
  const flowSettings = startup.getByRole('dialog', { name: 'Settings', exact: true });
  await flowSettings.getByRole('button', { name: 'Connections', exact: true }).click();
  await startup.evaluate(() => sessionStorage.setItem('cosmoshot.identity.flow.' + 'a'.repeat(43), 'prior fixture attempt'));
  await flowSettings.getByRole('button', { name: 'Connect', exact: true }).click();
  await startup.waitForFunction(() => document.body.dataset.fixtureIdentityScope === 'recognise');
  assert.equal(await startup.locator('body').getAttribute('data-fixture-identity-issuer'), provider.issuer);
  console.log('PASS visible Connect starts the selected recognition-only fixture');
} finally {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}
