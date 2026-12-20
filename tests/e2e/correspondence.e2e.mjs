// Two T32 sign-ins and cached discovery are synthetic. Exercise the settings
// controls, actual encrypted vault and offline T1634 verifier in a built site.
import './no-reminder.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium, firefox, webkit } from 'playwright';
import { startServer } from '../../scripts/serve.mjs';
import { fixture, vectors } from '../helpers/correspondence.mjs';

const {providers, links, entries, bundle, now} = fixture();
await mkdir('work', {recursive: true});
const scratch = await mkdtemp(path.resolve('work/correspondence-'));
let server, browser;
try {
  const dir = path.join(scratch, 'site');
  const config = path.join(scratch, 'config.json');
  await writeFile(config, JSON.stringify({identityProviders:providers}));
  execFileSync(process.execPath, ['scripts/build.mjs'], {
    env: {...process.env, BUILD_OUT_DIR:dir, SITE_CONFIG_PATH:config, SITE_DIR:'tests/fixtures/site',
      TARGET:'site', DEPLOY_BRANCH:process.env.PLC_E2E_BRANCH || 'main'}
  });
  const served = await startServer({dir, quiet:true});
  server = served.server;
  const origin = 'http://127.0.0.1:' + served.port;
  browser = await ({chromium, firefox, webkit})[process.env.PLC_E2E_ENGINE || 'chromium'].launch();
  const context = await browser.newContext({serviceWorkers:'block'});
  const remote = [];
  await context.route(url => url.origin !== origin, route => {
    remote.push(route.request().url());
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  page.on('pageerror', e => console.error(e.message));
  await page.clock.setFixedTime(now);
  await page.goto(origin + '/version.json');
  await page.evaluate(({links, entries}) => {
    localStorage.setItem('plc.identityLinks.v1', JSON.stringify({format:1, links}));
    localStorage.setItem('plc.identityDiscovery.v1', JSON.stringify({format:1, entries}));
  }, {links, entries});
  await page.goto(origin);
  async function settings() {
    await page.waitForFunction(() => window.__plcBooted && Boolean(window.plcShell));
    await page.click('button[aria-label="This device menu"]');
    await page.click('.shell-pop-row:has-text("Settings")');
    await page.click('.settings-nav-item[data-section="connections"]');
    await page.getByText('Linked on this device', {exact:false}).first().waitFor();
  }
  await settings();
  const choose = page.getByRole('button',{name:'Choose statement'});
  const receipt = page.getByText('You confirmed both sign-ins are yours',{exact:true});
  const current = () => page.evaluate(async () => (await window.plcApp.identityConnections.read()).links);
  assert.deepEqual(await current(),links);
  assert.equal(await choose.count(),0);
  await page.click('.settings-nav-item[data-section="security"]');
  await page.click('.set-row:has-text("App lock") button');
  await page.check('#lockEncrypt');
  await page.fill('#lockNew1','fixture vault');
  await page.fill('#lockNew2','fixture vault');
  await page.click('.app-dialog button:has-text("Lock the app")');
  await page.click('.app-dialog button:has-text("Remove it")');
  await page.waitForFunction(() => !localStorage.getItem('plc.identityLinks.v1'));
  await page.click('.settings-nav-item[data-section="connections"]');
  const upload = async data => {
    await choose.waitFor();
    const [picker] = await Promise.all([page.waitForEvent('filechooser'), choose.click()]);
    await picker.setFiles({name:'statement.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(data))});
  };
  const dialog = page.getByRole('dialog',{name:'Confirm both sign-ins?'});
  async function refuse(data) {
    const previous = await choose.elementHandle();
    await upload(data);
    await previous.waitForElementState('hidden');
    await page.getByText('Statement not saved.',{exact:false}).waitFor();
    assert.equal(await dialog.count(),0);
    assert.deepEqual(await current(),links);
  }
  await upload(bundle);
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.getByText('Confirmation cancelled.').waitFor();
  assert.equal(await receipt.count(),0);
  for (const {bundle:bad} of vectors.refusals.filter(v=>!v.opts)) {
    await refuse(bad);
    assert.equal(await receipt.count(),0);
  }
  const wrongIssuer = structuredClone(bundle);
  wrongIssuer.halves[0].record.issuer = 'https://unlisted.invalid';
  await refuse(wrongIssuer);
  await refuse({padding:'z'.repeat(65536)});
  await page.clock.setFixedTime(now + 8*86400000);
  await refuse(bundle);
  await page.clock.setFixedTime(now);
  await upload(bundle);
  await dialog.getByRole('button',{name:'Confirm',exact:true}).click();
  await receipt.waitFor();
  await refuse(bundle);
  await receipt.waitFor();
  await page.reload();
  await page.fill('#unlockPass','fixture vault');
  await page.press('#unlockPass','Enter');
  await settings();
  await receipt.waitFor();
  assert.deepEqual(await current(),links);
  await page.getByRole('button',{name:'Unlink',exact:true}).first().click();
  await page.getByRole('dialog',{name:'Remove this connection?'}).getByRole('button',{name:'Unlink'}).click();
  await page.getByText('Connection removed.').waitFor();
  assert.equal(await receipt.count(),0);
  assert.deepEqual(await current(),links.slice(1));
  assert.deepEqual(remote,[]);
  console.log('PASS vault-only confirmation, cancellation, refusals, replay, reload and unlink without issuer requests');
} finally {
  await browser?.close();
  if (server) await new Promise(resolve=>server.close(resolve));
  await rm(scratch,{recursive:true,force:true});
}
