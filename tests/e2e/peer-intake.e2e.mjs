// Character packages offered by a chosen peer (T1643), in a real browser, through visible controls only.
// The operator's receive command publishes complete entries into a store directory (Platform T805 layout: <key>.ready/{bytes,receipt.json},
// <key>.peer.json); the app server's same-origin bridge only reads it. Proven here: nothing is requested until the person chooses "Add from a
// chosen peer…"; the offers list shows the peer name from the operator's own sidecar (never a name inside an offer); choosing Review opens the same
// review as a chosen file; nothing is saved until Save; incomplete, oversized, hash-mismatched, later-tampered and non-package offers add nothing
// and leave the saved characters byte-for-byte unchanged.
//   node scripts/e2e.mjs peer-intake
// Live mode (a store written by Platform's real receive command; see docs/EXPERIENCE-EXCHANGE.md):
//   PLC_PEER_LIVE_STORE=<store dir> PLC_PEER_LIVE_SHA256=<sha256 of the package> node tests/e2e/peer-intake.e2e.mjs
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { assert } from './harness.mjs';
import { serveExperienceExchange } from '../../scripts/experience-exchange-serve.mjs';
import { startFakeApi } from './fake-api.mjs';
import { devSite } from '../helpers/dev-site.mjs';
import { prepareExchangePage } from '../helpers/experience-exchange-browser.mjs';
import { newProfileDir } from './profile-root.mjs';

const ok = (n) => console.log('PASS ' + n);
const fx = new URL('../fixtures/characters/examples/', import.meta.url);
const neri = await readFile(new URL('neri.bundle.json', fx));
const pip = await readFile(new URL('minimal.bundle.json', fx));
const laterPackage = Buffer.concat([pip, Buffer.from('\n')]); // the same package with one more byte, so it has a fingerprint of its own
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const liveStore = process.env.PLC_PEER_LIVE_STORE || null;
const liveSha = process.env.PLC_PEER_LIVE_SHA256 || null;

async function publish(root, key, { bytes, name, peer, receipt, mutate }) {
  const dir = join(root, key + '.ready');
  await mkdir(dir);
  await writeFile(join(dir, 'bytes'), mutate ? mutate(bytes) : bytes);
  await writeFile(join(dir, 'receipt.json'), JSON.stringify(receipt ?? {
    artifact: { id: 'res:' + name, revision: 'r1', name, bytes: bytes.length, sha256: sha(bytes) }, routes: ['direct-peer'], failures: [] }));
  if (peer) await writeFile(join(root, key + '.peer.json'), JSON.stringify(peer));
}

const work = join(process.cwd(), 'work');
const closes = [];
const closeServer = (server) => new Promise((resolve, reject) => { server.close((e) => e ? reject(e) : resolve()); server.closeAllConnections?.(); });
try {
  await mkdir(work, { recursive: true });
  const build = await mkdtemp(join(work, 'peer-intake-build-'));
  closes.push(() => rm(build, { recursive: true, force: true }));
  let scratch;
  try { scratch = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot', 'scratch-t1643-')); } catch { scratch = await mkdtemp(join(tmpdir(), 'scratch-t1643-')); }
  closes.push(() => rm(scratch, { recursive: true, force: true }));
  const branch = process.env.PLC_E2E_BRANCH || 'local';
  execFileSync(process.execPath, ['scripts/build.mjs'], { env: { ...process.env, BUILD_OUT_DIR: build, DEPLOY_BRANCH: branch, ...devSite(branch) }, stdio: 'pipe' });

  const store = liveStore || join(scratch, 'peer-store');
  const keys = { neri: 'a'.repeat(64), pip: 'b'.repeat(64), garbage: 'c'.repeat(64), oversize: 'd'.repeat(64), mismatch: 'e'.repeat(64), later: 'f'.repeat(64), partial: '1'.repeat(64), huge: '2'.repeat(64) };
  if (!liveStore) {
    await mkdir(store);
    await publish(store, keys.neri, { bytes: neri, name: 'neri.bundle.json', peer: { peer: 'bob', name: 'Bob (desk)' } });
    await publish(store, keys.pip, { bytes: pip, name: 'pip.bundle.json' });                                       // no sidecar: no name is shown
    await publish(store, keys.garbage, { bytes: Buffer.from('this is not a character package'), name: 'garbage.json', peer: { peer: 'bob', name: 'Bob (desk)' } });
    await publish(store, keys.later, { bytes: laterPackage, name: 'later-tampered.json', peer: { peer: 'bob', name: 'Bob (desk)' } });
    // an entry whose bytes differ from the receipt at the same size (a hash mismatch): never listed
    await publish(store, keys.mismatch, { bytes: pip, name: 'mismatch.json', mutate: (b) => { const c = Buffer.from(b); c[c.length - 3] ^= 1; return c; } });
    // a receipt that claims more than the bridge's bound: never listed; and a package-limit overrun that is listed but refused by the review
    await publish(store, keys.oversize, { bytes: Buffer.from('x'), name: 'oversize.json', receipt: { artifact: { id: 'res:o', revision: 'r1', name: 'oversize.json', bytes: 9 * 1024 * 1024, sha256: sha(Buffer.from('x')) }, routes: ['direct-peer'] } });
    const big = Buffer.alloc(6 * 1024 * 1024, 0x20);
    await publish(store, keys.huge, { bytes: big, name: 'six-megabytes.json', peer: { peer: 'bob', name: 'Bob (desk)' } });
    await mkdir(join(store, keys.partial + '.partial'));                                                          // in progress: ignored
    await writeFile(join(store, keys.partial + '.partial', 'bytes'), 'half');
  }
  await writeFile(join(scratch, 'config.json'), JSON.stringify({ peerIntake: { storeDir: store } }), { mode: 0o600 });
  const app = await serveExperienceExchange({ dir: build, configFile: join(scratch, 'config.json') });
  closes.unshift(() => closeServer(app.server));
  const api = await startFakeApi();
  closes.unshift(() => api.close());

  const context = await chromium.launchPersistentContext(newProfileDir('peer-intake'), { serviceWorkers: 'block' });
  closes.unshift(() => context.close());
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(Number(process.env.PLC_E2E_TIMEOUT || 45_000));
  const pageErrors = [];
  page.on('pageerror', (error) => { pageErrors.push(error.message); console.log('PAGEERROR', error.message); });
  const origin = 'http://127.0.0.1:' + app.port;
  const providerOrigin = 'http://127.0.0.1:' + api.port;
  const outside = []; const peerCalls = [];
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin && url.origin !== providerOrigin) { outside.push(url.href); return route.abort('internetdisconnected'); }
    if (url.pathname.startsWith('/plc-experience/v1/peer/')) peerCalls.push(url.pathname.split('/').pop() + (route.request().postData()?.includes('sha256') ? ':' + JSON.parse(route.request().postData()).sha256.slice(0, 8) : ''));
    return route.continue();
  });
  await prepareExchangePage(page, api.port);
  await page.goto(origin);
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);

  const KEY = 'plc.characters.v1';
  const stored = () => page.evaluate((k) => localStorage.getItem(k), KEY);
  const noDialog = () => page.waitForFunction(() => !document.querySelector('.app-dialog'));
  const review = page.locator('.app-dialog:has-text("Review character")');
  const openLibrary = async () => {
    if (!await page.locator('#systemPromptInput').isVisible()) { await page.click('#shellPlus'); await page.click('.shell-pop .shell-pop-row:has-text("Instructions for this chat")'); }
    await page.waitForSelector('#importCharacterBtn', { state: 'visible' });
    await page.click('#savedCharactersBtn');
    await page.waitForSelector('.app-dialog:has-text("Saved characters")');
  };
  const openOffers = async () => {
    await openLibrary();
    await page.getByRole('button', { name: 'Add from a chosen peer…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Offers from a chosen peer' });
    await dialog.waitFor();
    await dialog.getByRole('status').filter({ hasText: /\S/ }).waitFor();
    return dialog;
  };
  const offerRow = (dialog, name) => dialog.locator('li').filter({ hasText: name });
  const cancelReview = async () => {
    await page.click('.app-dialog button:has-text("Cancel")');
    // a review begun from a chosen file returns to Saved characters; one begun from a peer does not
    await page.waitForFunction(() => !document.querySelector('.app-dialog') || document.querySelector('.app-dialog')?.textContent.includes('Saved characters'));
    if (await page.locator('.app-dialog:has-text("Saved characters")').count()) await page.click('.app-dialog .dialog-actions .primary');
    await noDialog();
  };
  // Everything of the review except the line that says where it was read from.
  const reviewShape = () => page.evaluate(() => {
    const d = [...document.querySelectorAll('.app-dialog')].find((n) => n.textContent.includes('Review character'));
    const clone = d.cloneNode(true);
    for (const p of clone.querySelectorAll('p')) if (/^Read from /.test(p.textContent)) p.remove();
    return { text: clone.innerText, name: d.querySelector('#charReviewName').value, instructions: d.querySelector('#charReviewText').value,
      claims: [...d.querySelectorAll('.char-capability')].map((n) => n.dataset.capability + ':' + n.dataset.state), from: [...d.querySelectorAll('p')].find((p) => /^Read from /.test(p.textContent))?.textContent };
  });

  assert(await stored() === null, 'no saved characters to start with');
  await new Promise((r) => setTimeout(r, 500));
  assert(peerCalls.length === 0, 'nothing asks the peer store before the person chooses it: ' + peerCalls);
  await openLibrary();
  assert(peerCalls.length === 0, 'opening Saved characters does not ask the peer store either');

  if (liveStore) {
    // Live: a package Platform's receive command published. List, review, compare with the same bytes chosen as a file, then Save only on request.
    await page.getByRole('button', { name: 'Add from a chosen peer…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Offers from a chosen peer' });
    await dialog.getByRole('status').filter({ hasText: 'Choose one to review.' }).waitFor();
    const rows = await dialog.locator('li').allInnerTexts();
    console.log('  live offers: ' + JSON.stringify(rows));
    assert(rows.length >= 1, 'the live store lists the delivered package');
    const row = dialog.locator('li').first();
    assert(/from Bob \(desk\)/.test(await row.innerText()), 'the peer name comes from the operator map');
    await row.getByRole('button', { name: 'Review' }).click();
    await review.waitFor();
    const peerShape = await reviewShape();
    assert(peerShape.from === 'Read from a package a peer you chose delivered.', 'the review says it came from a peer');
    assert(await stored() === null, 'reviewing a live offer writes nothing');
    await cancelReview();
    assert(await stored() === null, 'cancel writes nothing');
    console.log('LIVE-REVIEW ' + JSON.stringify({ name: peerShape.name, claims: peerShape.claims, instructionsSha256: sha(Buffer.from(peerShape.instructions)), offerSha256: liveSha }));
    // The same bytes chosen as a file give the same review.
    const entry = (await readdir(liveStore)).filter((n) => n.endsWith('.ready')).map((n) => join(liveStore, n, 'bytes'));
    let bytes = null;
    for (const f of entry) { const b = await readFile(f); if (sha(b) === liveSha) bytes = b; }
    assert(bytes, 'the live package bytes are in the store');
    await openLibrary();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add from a file…' }).click()]);
    await chooser.setFiles({ name: 'live.bundle.json', mimeType: 'application/json', buffer: bytes });
    await review.waitFor();
    const viaFile = await reviewShape();
    for (const k of ['text', 'name', 'instructions', 'claims']) assert(JSON.stringify(peerShape[k]) === JSON.stringify(viaFile[k]), 'live review identical to the file review: ' + k);
    await cancelReview();
    assert(await stored() === null, 'nothing saved');
    ok('live: a package delivered by the real receive command is listed, reviewed and writes nothing until Save');
  } else {
    await page.getByRole('button', { name: 'Add from a chosen peer…' }).click();
    const dialog = page.getByRole('dialog', { name: 'Offers from a chosen peer' });
    await dialog.getByRole('status').filter({ hasText: 'Choose one to review.' }).waitFor();
    assert(JSON.stringify(peerCalls) === '["list"]', 'choosing the peer route lists once and reads nothing: ' + peerCalls);
    const listedText = await dialog.innerText();
    for (const shown of ['neri.bundle.json', 'pip.bundle.json', 'garbage.json', 'later-tampered.json', 'six-megabytes.json']) assert(listedText.includes(shown), shown + ' is listed');
    for (const hidden of ['mismatch.json', 'oversize.json']) assert(!listedText.includes(hidden), hidden + ' (hash mismatch / over the bound) is not listed');
    assert(/neri\.bundle\.json[^\n]*from Bob \(desk\)/.test(listedText), 'the peer name comes from the operator sidecar');
    assert(/pip\.bundle\.json[^\n]*from a peer you selected/.test(listedText), 'no sidecar: no name is made up');
    assert(await dialog.locator('li').count() === 5, 'only the five complete, matching entries are offered (partial, mismatch and oversize are not)');
    assert(await stored() === null, 'listing writes nothing');
    ok('choosing the peer route lists only complete matching offers, with the operator\'s peer name, and fetches nothing else');

    // Review identical to a chosen file, nothing saved until Save.
    await offerRow(dialog, 'neri.bundle.json').getByRole('button', { name: 'Review' }).click();
    await review.waitFor();
    assert(peerCalls.length === 2 && peerCalls[1].startsWith('read:'), 'only the chosen offer was read: ' + peerCalls);
    const viaPeer = await reviewShape();
    assert(viaPeer.from === 'Read from a package a peer you chose delivered.', 'the review says where it came from: ' + viaPeer.from);
    assert(await stored() === null, 'review writes nothing');
    await cancelReview();
    assert(await stored() === null, 'cancel writes nothing');
    await page.waitForFunction(() => !document.querySelector('.app-dialog'));
    await openLibrary();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Add from a file…' }).click()]);
    await chooser.setFiles({ name: 'neri.bundle.json', mimeType: 'application/json', buffer: neri });
    await review.waitFor();
    const viaFile = await reviewShape();
    assert(viaFile.from === 'Read from a file.', 'the file review says it is a file');
    for (const k of ['text', 'name', 'instructions', 'claims']) assert(JSON.stringify(viaPeer[k]) === JSON.stringify(viaFile[k]), 'the review of the same package is identical via peer and file: ' + k);
    await cancelReview();
    assert(await stored() === null, 'nothing saved after comparing');
    ok('Review via a peer is identical to a chosen file; nothing is saved until Save');

    // Refusals change nothing.
    const refuse = async (name, pattern, why) => {
      const before = await stored();
      const d = await openOffers();
      await offerRow(d, name).getByRole('button', { name: 'Review' }).click();
      await page.waitForSelector('.app-dialog:has-text("Character not added")');
      const said = await page.locator('.app-dialog').innerText();
      assert(pattern.test(said), why + ': ' + said);
      assert(await review.count() === 0, why + ': no review is offered');
      await page.click('.app-dialog button:has-text("OK")'); await noDialog();
      assert(await stored() === before, why + ': saved characters are unchanged');
      console.log('  refusal [' + why + ']: ' + said.replace(/\s+/g, ' ').slice(0, 160));
    };
    await refuse('garbage.json', /Character not added/, 'not a package');
    await refuse('six-megabytes.json', /too large|Nothing was added/i, 'over the package limit');
    ok('a non-package and an over-limit offer are refused with nothing saved');

    // Tampered after listing: the bridge re-hashes at read time, the page re-hashes again.
    const d = await openOffers();
    await writeFile(join(store, keys.later + '.ready', 'bytes'), (() => { const c = Buffer.from(laterPackage); c[c.length - 4] ^= 1; return c; })());
    await offerRow(d, 'later-tampered.json').getByRole('button', { name: 'Review' }).click();
    await d.getByRole('status').filter({ hasText: 'no longer available. Nothing was added.' }).waitFor();
    assert(await review.count() === 0 && await stored() === null, 'a tampered offer opens no review and saves nothing');
    await page.click('.app-dialog button:has-text("Close")'); await noDialog();
    // And it is gone from the list on the next look.
    const again = await openOffers();
    assert(!(await again.innerText()).includes('later-tampered.json'), 'a changed entry is no longer listed');
    await page.click('.app-dialog button:has-text("Close")'); await noDialog();
    ok('an offer changed after it was listed is refused and changes nothing');

    // Save is the only way in; the peer is not an authority.
    const d2 = await openOffers();
    await offerRow(d2, 'pip.bundle.json').getByRole('button', { name: 'Review' }).click();
    await review.waitFor();
    assert(await stored() === null, 'still nothing saved while reviewing');
    await page.click('.app-dialog .dialog-actions .primary'); await noDialog();
    const records = JSON.parse(await stored()).records;
    assert(records.length === 1 && records[0].preview.name === 'Pip', 'Save adds exactly one character');
    assert(!JSON.stringify(records[0]).includes('Bob') && !JSON.stringify(records[0]).includes('peer-store'), 'the peer is not recorded as an identity or authority');
    ok('Save adds one local character and nothing about the peer as authority');
    assert(peerCalls.filter((c) => c.startsWith('read:')).length === 5, 'only reads the person chose happened: ' + peerCalls);
  }
  assert(outside.length === 0, 'nothing left the origin: ' + outside);
  assert(!JSON.stringify((await (await fetch('http://127.0.0.1:' + api.port + '/__requests')).json())).includes('Neri'), 'no model was asked about it');
  assert(pageErrors.length === 0, 'no page errors: ' + pageErrors);
  console.log('peer-intake e2e passed');
} finally {
  for (const close of closes) await close().catch(() => {});
}
