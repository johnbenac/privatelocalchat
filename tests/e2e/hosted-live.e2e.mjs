// T3426, T3643: the hosted copy on a deployed copy of the app, against the real identity provider and the real library service, as one synthetic person (an AI agent visitor of Platform's). One browser is two
// devices, one after the other: set up and save, sign in again after a reload, recover in an empty browser, delete everything. Opt-in; synthetic chats only; prints no token, statement or key.
//   PLC_ORIGIN=https://dev.privatelocal.chat PLC_LIBRARY_PERSON=<Platform's file with the person's passkey (0600)> [PLC_LIBRARY_NAME=one] [PLC_HOSTED_SHOTS=<folder>] node tests/e2e/hosted-live.e2e.mjs
// One run at a time: the passkey's counter is written back after it. A run that stops in the middle can leave a library behind; a person has room for two.
import { readFileSync, renameSync, writeFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright';

const { PLC_ORIGIN: ORIGIN, PLC_LIBRARY_PERSON: FILE, PLC_LIBRARY_NAME: NAME = 'one', PLC_HOSTED_SHOTS: SHOTS } = process.env;
if (!ORIGIN || !FILE) { console.log('SKIP hosted copy, live: set PLC_ORIGIN and PLC_LIBRARY_PERSON to run it'); process.exit(0); }
const assert = (yes, what) => { if (!yes) throw new Error('failed: ' + what); }, pass = (text) => console.log('PASS ' + text), scratch = mkdtempSync(path.join(tmpdir(), 'plc-hosted-live-'));
const people = () => JSON.parse(readFileSync(FILE, 'utf8')); assert(people()[NAME]?.synthetic === true, 'the person is a synthetic one');
const browser = await chromium.launch(), WORDS = 'synthetic words ' + Date.now(), sent = [];

async function device(name) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, acceptDownloads: true, serviceWorkers: 'block' }), page = await context.newPage(), errors = [], cdp = await context.newCDPSession(page);
  page.setDefaultTimeout(60000); page.on('pageerror', (e) => errors.push(e.message)); context.on('request', (r) => { if (new URL(r.url()).origin !== ORIGIN) sent.push(r.url() + '\n' + (r.postDataBuffer()?.toString('latin1') ?? '')); });
  await cdp.send('WebAuthn.enable'); const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: people()[NAME].credential });
  const ready = () => page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell)); await page.goto(ORIGIN); await ready();
  const box = page.locator('#hostedCopy'), dialog = (text) => page.locator('.app-dialog').filter({ has: page.locator(`h2:text-is("${text}")`) }).last();
  const d = {
    page, box, dialog, ready,
    async open() { if (!await page.locator('#settingsPage').isVisible()) { await page.click('button[aria-label="This device menu"]'); await page.click('.shell-pop-row:has-text("Settings")'); } await page.click('.settings-nav-item[data-section="data"]'); await box.locator('.set-btn').first().waitFor(); },
    said: (re) => page.waitForFunction((r) => new RegExp(r).test(document.querySelector('#hostedCopyStatus')?.textContent) && !document.querySelector('#hostedCopy').hasAttribute('aria-busy'), re.source).catch(async () => { throw new Error(`${name}: expected ${re}, but the section says: ${await page.locator('#hostedCopyStatus').textContent().catch(() => 'nothing')} at ${new URL(page.url()).origin}`); }),
    press: (label) => box.getByRole('button', { name: label, exact: true }).first().click(),
    /** Sign in at the provider's own page with the passkey, when it asks, and come back. */
    async signIn() {
      await d.press('Sign in'); await page.waitForURL((u) => u.origin !== ORIGIN);
      for (let n = 0; n < 60 && new URL(page.url()).origin !== ORIGIN; n++) {
        for (const label of [/^sign in/i, /^not now$/i, /^(continue|allow)/i]) { const b = page.getByRole('button', { name: label }).first(); if (await b.isVisible().catch(() => false)) { await b.click({ timeout: 3000 }).catch(() => {}); break; } }
        await page.waitForTimeout(500);
      }
      assert(new URL(page.url()).origin === ORIGIN, 'the provider sends the person back; it says: ' + (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200)); await ready(); await d.said(/^Signed in\.$/); assert(!new URL(page.url()).search, 'a clean address');
      const { credentials } = await cdp.send('WebAuthn.getCredentials', { authenticatorId }), all = people(); all[NAME].credential = credentials[0]; writeFileSync(FILE + '.new', JSON.stringify(all), { mode: 0o600 }); renameSync(FILE + '.new', FILE);
    },
    async shot(as) { if (SHOTS) { mkdirSync(SHOTS, { recursive: true }); await box.scrollIntoViewIfNeeded(); await page.screenshot({ path: path.join(SHOTS, 'live-' + as + '.png') }); } },
    words: () => page.evaluate(() => JSON.stringify(window.plcApp.threads())),
    check: () => assert(!errors.length, name + ': ' + errors.join('; ')),
  };
  return d;
}
async function deleteAll(d) { await d.press('Delete it'); await d.page.locator('.app-dialog').getByRole('button', { name: 'Delete the hosted copy' }).click(); await d.said(/^The hosted copy is deleted\.$/); }

let holder = null;   // the device that can delete the library, for the end of a run that failed
try {
  const a = await device('first');
  await a.page.evaluate((text) => { const t = window.plcApp.createThread(), now = Date.now(); t.messages.push({ id: 'm-' + now, role: 'user', content: text, createdAt: now, status: 'complete' }); return window.plcApp.persistThreads(); }, WORDS);
  assert((await a.words()).includes(WORDS), 'the synthetic chat is there'); await a.open(); await a.shot('1-offered'); await a.signIn(); await a.shot('2-signed-in'); pass('signed in with a passkey at the real provider, and back in the section');
  await a.press('Set up'); await a.dialog('Set up a hosted copy').getByRole('button', { name: 'Save the first copy' }).click(); const keep = a.dialog('Keep the recovery file'); await keep.waitFor(); holder = a;
  const [got] = await Promise.all([a.page.waitForEvent('download'), keep.getByRole('button', { name: 'Save the recovery file' }).click()]), file = path.join(scratch, 'recovery.json'); await got.saveAs(file); await keep.locator('button.secondary:text-is("Close")').click(); await a.shot('3-on'); pass('the first copy is at the service');
  await a.page.reload(); await a.ready(); await a.open(); await a.signIn(); await a.press('Save now'); await a.said(/^Saved\./); pass('after a reload: signed in again and saved');

  const b = await device('second'); await b.open(); await b.signIn(); await b.press('Recover'); const back = b.dialog('Recover with the recovery file'); await back.locator('input[type=file]').setInputFiles(file);
  await b.page.waitForFunction(() => /plc-hosted-copy/.test(document.querySelector('.app-dialog textarea').value)); await back.getByRole('button', { name: 'Recover', exact: true }).click(); await b.dialog('Keep the recovery file').waitFor(); holder = b;
  assert((await b.words()).includes(WORDS), 'the chat came back'); await b.dialog('Keep the recovery file').locator('button.secondary:text-is("Close")').click(); pass('an empty browser has the chat again, with the recovery file and the sign-in');
  await deleteAll(b); holder = null; assert((await b.words()).includes(WORDS), 'the chats stay'); await a.press('Restore'); await a.said(/no such copy|was removed/); pass('deleted at the service; the chats stay on both devices');
  assert(sent.length > 10 && !sent.some((s) => s.includes(WORDS) || s.includes(Buffer.from(WORDS).toString('base64').slice(0, 20))), 'no word of the chat left the browser readable'); pass(`no word of the chat in ${sent.length} requests to others`); a.check(); b.check();
} finally {
  if (holder) await deleteAll(holder).then(() => console.log('the library of the failed run was deleted'), () => console.log('NOTE: a library of the failed run is left at the service'));
  rmSync(scratch, { recursive: true, force: true }); await browser.close();
}
