// Load the two packaged browser entry points from a configured local site.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { startServer } from '../../scripts/serve.mjs';
import { identitySiteConfig } from '../helpers/identity-site.mjs';

const work = path.resolve('work');
await mkdir(work, { recursive: true });
const scratch = await mkdtemp(path.join(work, 'identity-browser-'));
let server, browser;
try {
  const out = path.join(scratch, 'build');
  const siteConfig = await identitySiteConfig(scratch);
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
  assert.deepEqual(remote, [], 'the configured page and module load use only the loopback site');
  console.log('PASS identity browser imports resolve on the configured local site');
} finally {
  if (browser) await browser.close();
  if (server) await new Promise(resolve => server.close(resolve));
  await rm(scratch, { recursive: true, force: true });
}
