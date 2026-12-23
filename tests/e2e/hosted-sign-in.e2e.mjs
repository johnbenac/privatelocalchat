// T3426, T3643: the hosted copy with a sign-in, in the real page through the controls a person sees. Platform's own module and library service run on this machine. The identity provider and the exchange
// of its statement for a token are stand-ins at made-up addresses (nothing leaves this machine): who may sign in is Platform's to test. Synthetic chats only.
//   PLC_PLATFORM_FOUNDATION=<.../foundation> PLC_HOSTED_SCRATCH=<a new folder on a disk> [PLC_HOSTED_SHOTS=<folder>] node tests/e2e/hosted-sign-in.e2e.mjs      (Node 22: the service needs node:sqlite)
import http from 'node:http';
import path from 'node:path';
import { mkdirSync, readFileSync } from 'node:fs';
import { launch, assert } from './harness.mjs';
import { startHostedService } from '../helpers/hosted-service.mjs';
import { identityFixture, identitySiteConfig } from '../helpers/identity-site.mjs';

const FOUNDATION = process.env.PLC_PLATFORM_FOUNDATION, SHOTS = process.env.PLC_HOSTED_SHOTS, ISSUER = identityFixture.issuer, LIBRARY = 'https://library.example.test', PASS = 'correct horse';
if (!FOUNDATION) { console.log('SKIP hosted sign-in: set PLC_PLATFORM_FOUNDATION and PLC_HOSTED_SCRATCH to run it'); process.exit(0); }
const scratch = path.resolve(process.env.PLC_HOSTED_SCRATCH || 'hosted-scratch'); mkdirSync(scratch, { recursive: true });
Object.assign(process.env, { TARGET: 'site', SITE_DIR: 'tests/fixtures/site' });   // only a build for a site has identity providers
process.env.SITE_CONFIG_PATH = await identitySiteConfig(scratch, { ...identityFixture, libraryOrigin: LIBRARY });
const h = await launch({ port: 18497 });
const service = await startHostedService({ foundation: path.resolve(FOUNDATION), folder: scratch, origins: [h.origin], accounts: ['one'], publicOrigin: LIBRARY });
const world = { statements: 0, sessions: 0, used: new Set(), refuse: null, ended: false };

/** The library's address, answered by the service on this machine. */
const forward = (request) => new Promise((ok, no) => {
  const url = new URL(request.url()), headers = { ...request.headers(), host: url.host }; delete headers['content-length']; const body = request.postDataBuffer();
  const out = http.request(service.local + url.pathname + url.search, { method: request.method(), headers: { ...headers, ...(body && { 'content-length': body.length }) } }, (answer) => { const parts = []; answer.on('data', (d) => parts.push(d)); answer.on('end', () => ok({ status: answer.statusCode, headers: Object.fromEntries(Object.entries(answer.headers).map(([k, v]) => [k, String(v)])), body: Buffer.concat(parts) })); });
  out.on('error', no); out.end(body ?? undefined);
});
async function device(name) {
  const context = await h.browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block', acceptDownloads: true }), page = await context.newPage(), errors = [], allow = { 'access-control-allow-origin': h.origin, 'access-control-allow-headers': 'authorization, content-type' };
  page.setDefaultTimeout(60000); page.on('pageerror', (e) => errors.push(e.message));
  await context.route(ISSUER + '/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') { const back = new URL(url.searchParams.get('redirect_uri')); for (const [k, v] of [['code', 'c'.repeat(43)], ['state', url.searchParams.get('state')], ['iss', ISSUER]]) back.searchParams.set(k, v); return route.fulfill({ status: 200, contentType: 'text/html', body: `<h1>Provider</h1><a href="${back.href.replaceAll('&', '&amp;')}">Continue</a>` }); }
    if (url.pathname !== '/identity/exchange') return route.fulfill({ status: 503, headers: allow, body: '{}' });
    const expires = Math.floor(Date.now() / 1000) + 300, assertion = JSON.stringify({ record: { expires, n: ++world.statements } }), clientId = identityFixture.clientId;
    return route.fulfill({ status: 200, headers: allow, contentType: 'application/json', body: JSON.stringify({ version: 1, clientId, audience: clientId, scopes: ['recognise'], subject: 'synthetic', assertion, expiresAt: expires * 1000 }) });
  });
  await context.route(LIBRARY + '/**', async (route) => {
    const request = route.request(), sent = request.headers().authorization?.replace('Bearer ', '');
    const say = (status, body) => route.fulfill({ status, headers: allow, contentType: 'application/json', body: JSON.stringify(body) });
    if (new URL(request.url()).pathname === '/library/v1/session') {
      if (world.refuse) return say(...world.refuse); if (!JSON.parse(Buffer.from(sent, 'base64url')).record || world.used.has(sent)) return say(401, { error: { code: 'unauthorized' } });
      world.used.add(sent); world.sessions++; return say(200, { token: service.tokens[0], expiresAt: Date.now() + 12 * 3600e3 });
    }
    if (world.ended && sent) return say(401, { error: { code: 'unauthorized' } });
    return route.fulfill(await forward(request));
  });
  await page.addInitScript((endpoint) => {
    if (!sessionStorage.getItem('chatConfig')) sessionStorage.setItem('chatConfig', JSON.stringify({ endpoint, token: '', model: 'fake-model', theme: 'light' }));
    sessionStorage.setItem('chatModels', JSON.stringify(['fake-model'])); if (!localStorage.getItem('plc.vault.v1')) { localStorage.setItem('plc.inferenceMode.v1', 'api'); localStorage.setItem('plc.lockSplash.v1', 'off'); }
  }, `http://127.0.0.1:${h.api.port}/v1`);
  const ready = () => page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell)); await page.goto(h.origin); await ready();
  const box = page.locator('#hostedCopy'), dialog = (text) => page.locator('.app-dialog').filter({ has: page.locator(`h2:text-is("${text}")`) }).last();
  return {
    page, box, dialog, errors, ready,
    async write(text) { if (await page.locator('#settingsPage').isVisible()) await page.click('button[aria-label="Close settings"]'); await page.fill('#messageInput', text); await page.click('#sendBtn'); await page.waitForFunction((t) => { const all = window.plcApp.threads().flatMap((x) => x.messages), i = all.findIndex((m) => m.content === t); return i >= 0 && all[i + 1] && !['streaming', 'preparing'].includes(all[i + 1].status); }, text); },
    async open() { if (!await page.locator('#settingsPage').isVisible()) { await page.click('button[aria-label="This device menu"]'); await page.click('.shell-pop-row:has-text("Settings")'); } await page.click('.settings-nav-item[data-section="data"]'); await box.locator('.set-btn').first().waitFor(); },
    press: (label) => box.getByRole('button', { name: label, exact: true }).first().click(),
    said: (re) => page.waitForFunction((r) => new RegExp(r).test(document.querySelector('#hostedCopyStatus')?.textContent) && !document.querySelector('#hostedCopy').hasAttribute('aria-busy'), re.source).catch(async () => { throw new Error(`${name}: expected ${re}, but: ${await box.innerText().catch(() => 'no section')} / ${errors}`); }),
    /** Away to the provider and back, as a person does it. */
    async signIn(expected = /^Signed in\.$/, label = 'Sign in', unlock = null) { await this.press(label); await page.getByRole('link', { name: 'Continue' }).click(); if (unlock) await unlock(); await ready(); await this.said(expected); assert(new URL(page.url()).pathname === '/' && !new URL(page.url()).search, 'nothing of the return stays in the address'); },
    shot: async (as) => { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await box.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, as + '.png') }); } },
    kept: () => page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }])),
    record: () => page.evaluate(async () => { const { app } = await import(window.plcApp.moduleBase() + 'chat/vault/vault-store.mjs'); return JSON.parse(app.local.getItem('plc.hostedCopy.v1')); }),
    chats: () => page.evaluate(() => window.plcApp.threads().flatMap((t) => t.messages.filter((m) => m.role === 'user').map((m) => m.content))),
  };
}
const pass = (text) => console.log('PASS ' + text);
try {
  const a = await device('first'); await a.write('a chat to keep'); await a.open(); await a.shot('1-offered');
  assert(await a.box.getByRole('button', { name: 'Set up', exact: true }).count() === 0 && await a.box.getByText('A service of your own').isVisible(), 'a service of your own is there, folded'); assert(world.sessions === 0, 'nobody was asked');
  world.refuse = [403, { error: { code: 'not_admitted' } }]; await a.signIn(/not open to your account/); await a.shot('2-not-admitted'); world.refuse = null;
  await a.signIn(); await a.shot('3-signed-in'); assert(!(await a.kept()).includes(service.tokens[0]), 'the token is not in the storage'); assert((await a.page.evaluate(() => window.plcApp.identityConnections.read())).links.length === 0, 'no identity was linked');
  pass('sign in, refused and accepted: the page comes back to the section, the token is stored nowhere, no identity is linked');

  await a.press('Set up'); const form = a.dialog('Set up a hosted copy'); assert(await form.locator('input:not([type=checkbox])').count() === 0, 'no address and no token is asked for'); await a.shot('4-set-up'); await form.getByRole('button', { name: 'Save the first copy' }).click();
  const keep = a.dialog('Keep the recovery file'); await keep.waitFor(); assert(/your sign-in/.test(await keep.innerText()), 'the text is about the sign-in');
  const [got] = await Promise.all([a.page.waitForEvent('download'), keep.getByRole('button', { name: 'Save the recovery file' }).click()]), file = path.join(scratch, 'recovery.json'); await got.saveAs(file); await keep.locator('button.secondary:text-is("Close")').click();
  assert(!readFileSync(file, 'utf8').includes(service.tokens[0]) && !(await a.kept()).includes(service.tokens[0]), 'the token is in no file and no storage'); assert((await a.record()).token === null && (await a.record()).signIn === true); await a.shot('5-on');
  pass('the first copy is saved without an address or a token');

  await a.page.reload(); await a.ready(); await a.open(); await a.box.getByText('Sign in to save, restore or change the copy').waitFor(); await a.shot('6-after-reload'); await a.signIn(); await a.write('a second chat'); await a.open(); await a.press('Save now'); await a.said(/^Saved\./);
  world.ended = true; await a.press('Save now'); await a.said(/sign-in to the service has ended/); world.ended = false; await a.box.getByRole('button', { name: 'Sign in', exact: true }).waitFor(); await a.signIn(); await a.press('Save now'); await a.said(/^Saved\./);
  pass('after a reload, and when the service ends the sign-in, the app asks to sign in and goes on');

  const b = await device('second'); await b.open(); await b.signIn(); await a.press('Add a device'); const add = a.dialog('Add a device'), invitation = await add.getByRole('textbox', { name: 'Invitation' }).inputValue();
  await b.press('Join'); const join = b.dialog('Join a hosted copy'); assert(await join.locator('input[type=password]').count() === 0); await join.getByRole('textbox', { name: 'Invitation' }).fill(invitation.replace(LIBRARY, 'https://elsewhere.example.test')); await join.getByRole('button', { name: 'Make a request' }).click(); await join.getByText('belongs to another service').waitFor();
  await join.getByRole('textbox', { name: 'Invitation' }).fill(invitation); await join.getByRole('button', { name: 'Make a request' }).click(); await b.box.getByLabel('Request', { exact: true }).waitFor();
  await add.getByRole('textbox', { name: 'Request from the new device' }).fill(await b.box.getByLabel('Request', { exact: true }).inputValue()); await add.getByRole('button', { name: 'Go on' }).click(); await a.page.getByRole('button', { name: 'The codes are the same' }).click();
  const letIn = a.dialog('The device is let in'); await letIn.waitFor(); const answer = await letIn.getByLabel('Answer').inputValue(); await letIn.getByRole('button', { name: 'OK' }).click();
  await b.page.reload(); await b.ready(); await b.open(); await b.signIn(/^Signed in\.$/, 'Sign in to join'); await b.box.getByRole('textbox', { name: 'Answer from the managing device' }).fill(answer); await b.press('Join now'); await b.said(/has joined/); assert((await b.chats()).includes('a second chat'), 'the chats are here');
  pass('a second device joins with the same sign-in, also after a reload; an invitation of another service is refused');

  const c = await device('third'); await c.open(); await c.signIn(); await c.press('Recover'); const back = c.dialog('Recover with the recovery file'); await back.locator('input[type=file]').setInputFiles(file); await c.page.waitForFunction(() => /plc-hosted-copy/.test(document.querySelector('.app-dialog textarea').value)); await back.getByRole('button', { name: 'Recover', exact: true }).click();
  // the file is older than the second device: its code is shown, and the person vouches for it
  await Promise.race([c.dialog('Keep the recovery file').waitFor(), c.page.getByRole('button', { name: 'The codes are the same' }).click().then(() => c.dialog('Keep the recovery file').waitFor())]);
  assert((await c.chats()).includes('a chat to keep')); await c.dialog('Keep the recovery file').locator('button.secondary:text-is("Close")').click(); pass('a new device recovers with the file and the sign-in');

  await c.press('Delete it'); await c.page.locator('.app-dialog').getByRole('button', { name: 'Delete the hosted copy' }).click(); await c.said(/^The hosted copy is deleted\.$/); assert(await c.record() === null && (await c.chats()).includes('a chat to keep'), 'the record is gone and the chats stay');
  await b.press('Restore'); await b.said(/no such copy/); await b.shot('7-deleted-elsewhere'); pass('the whole copy is deleted; the chats stay, and another device says that there is none');
  // with a passcode: the app is locked when the page comes back, and everything goes on after it is unlocked
  const v = await device('locked'), unlock = async () => { await v.page.waitForSelector('#unlockPass'); await v.page.fill('#unlockPass', PASS); await v.page.press('#unlockPass', 'Enter'); await v.page.waitForSelector('#lockScreen', { state: 'hidden' }); };
  await v.write('MARKED in the vault'); await v.page.evaluate(() => window.plcApp.openLockSettings()); await v.page.check('#lockEncrypt'); await v.page.fill('#lockNew1', PASS); await v.page.fill('#lockNew2', PASS); await v.page.click('.app-dialog button:has-text("Lock the app")');
  await v.page.locator('.app-dialog:has-text("Remove the unencrypted copy")').waitFor(); await v.page.click('.app-dialog button:has-text("Remove it")'); await v.page.waitForFunction(() => !localStorage.getItem('chatThreads')); await v.open(); await v.signIn(/^Signed in\.$/, 'Sign in', unlock);
  await v.press('Set up'); await v.dialog('Set up a hosted copy').getByRole('button', { name: 'Save the first copy' }).click(); await v.dialog('Keep the recovery file').locator('button.secondary:text-is("Close")').click();
  const kept = await v.kept(); assert(!kept.includes(service.tokens[0]) && !kept.includes('MARKED') && !(await v.page.evaluate(() => ({ ...localStorage })))['plc.hostedCopy.v1'], 'nothing readable in the storage'); assert((await v.record()).signIn === true);
  await v.press('Delete it'); await v.page.locator('.app-dialog').getByRole('button', { name: 'Delete the hosted copy' }).click(); await v.said(/^The hosted copy is deleted\.$/); pass('with a passcode: unlocked at the return, signed in, saved, and nothing readable is stored');
  for (const d of [a, b, c, v]) assert(!d.errors.length, d.errors.join('; '));
} finally { service.stop(); await h.close(); }
process.exit(0);
