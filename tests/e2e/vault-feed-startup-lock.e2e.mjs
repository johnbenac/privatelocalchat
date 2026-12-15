// Same-tab start-up must not hold or queue on the vault writer gate; true cross-tab contention still refuses and recovers.
//   node scripts/e2e.mjs vault-feed-startup-lock        (PLC_E2E_ENGINE=webkit for Playwright WebKit: a Linux PROXY, not Mac Safari)
//   PLC_CONC_REPEATS=20 (default) rounds. The deploy gate sets 3.
// Invariants:
//  S1 (same tab): from page start until the person opens a settings page that needs it, nothing in the page requests `plc-vault-writer`
//     (the report feed read used to run at construction and took a shared hold on it), and no writer lock is held.
//  S2 (same tab): turning encryption on right after start succeeds with the cleanup offer, without the "still finishing a check" refusal.
//  S3: opening Data controls still reads the report feeds (the read is lazy, not removed) and shows the empty list.
//  C1 (cross tab): while another page holds the writer lock exclusively, a visible enable refuses with the writer-lock-busy text,
//     the plain chats are byte for byte unchanged, and the vault is not on.
//  C2 (abrupt recovery): closing that holder without any unload handler lets the same visible enable succeed; off restores the same bytes.
import { launch, assert } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const ok = (n) => console.log('PASS ' + n);
const REPEATS = Number(process.env.PLC_CONC_REPEATS || 20) || 20;
const PASS = 'correct horse';
const init = () => {
  window.__wl = [];
  const proto = globalThis.LockManager?.prototype;
  if (!proto) return;
  const original = proto.request;
  proto.request = function (name, ...rest) {
    if (name === 'plc-vault-writer') {
      const options = rest.length > 1 ? rest[0] : {};
      window.__wl.push({ mode: options?.mode || 'exclusive', ifAvailable: Boolean(options?.ifAvailable), t: Date.now() });
    }
    return original.call(this, name, ...rest);
  };
};
const h = await launch({ port: 18631, profileDir: newProfileDir('vault-feed-startup-lock'), init });
const { context, origin, page } = h;
const ready = async (p) => { await p.waitForSelector('#messageInput'); await p.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell), null, { timeout: 30000 }); };
const writerState = (p) => p.evaluate(async () => { const q = await navigator.locks.query(); return { held: q.held.filter(x => x.name === 'plc-vault-writer').length, pending: q.pending.filter(x => x.name === 'plc-vault-writer').length }; });
const requests = (p) => p.evaluate(() => window.__wl.length);
const rawThreads = (p) => p.evaluate(() => localStorage.getItem('chatThreads'));
const openSection = async (p, section) => {
  if (!await p.locator('#settingsPage').isVisible()) { await p.click('button[aria-label="This device menu"]'); await p.click('.shell-pop-row:has-text("Settings")'); }
  await p.click('.settings-nav-item[data-section="' + section + '"]');
};
const closeSettings = async (p) => { if (await p.locator('#settingsPage').isVisible()) await p.click('button[aria-label="Close settings"]'); };
const startEnable = async (p) => {
  await openSection(p, 'security'); await p.click('.set-row:has-text("App lock") button');
  await p.check('#lockEncrypt'); await p.fill('#lockNew1', PASS); await p.fill('#lockNew2', PASS);
  await p.click('.app-dialog button:has-text("Lock the app")');
};
const finishEnable = async (p) => {
  await p.waitForSelector('.app-dialog:has-text("Remove the unencrypted copy")', { timeout: 30000 });
  await p.click('.app-dialog button:has-text("Remove it")');
  await p.waitForFunction(() => !localStorage.getItem('chatThreads'), null, { timeout: 20000 });
  await closeSettings(p);
};
const turnOff = async (p) => {
  await openSection(p, 'security'); await p.click('.set-row:has-text("App lock") button'); await p.fill('#lockCurrent', PASS);
  await p.click('.app-dialog button:has-text("Turn encryption off")'); await p.waitForSelector('.app-dialog button:has-text("Turn it off")');
  await p.click('.app-dialog button:has-text("Turn it off")');
  await p.waitForFunction(() => !localStorage.getItem('plc.vault.v1') && /Encryption is off/.test(document.body.innerText), null, { timeout: 30000 });
  await closeSettings(p);
  await p.waitForFunction(async () => (await navigator.locks.query()).held.filter(x => x.name === 'plc-vault-writer').length === 0, null, { timeout: 5000 });
};
const holdExclusive = (p) => p.evaluate(() => new Promise((granted, reject) => {
  navigator.locks.request('plc-vault-writer', () => new Promise(() => { granted(); })).catch(reject);   // never released: only closing the page frees it
}));

try {
  await ready(page);
  await page.click('#newChatBtn'); await page.fill('#messageInput', 'Startup lock marker'); await page.click('#sendBtn');
  await page.waitForFunction(() => /^Response complete\./.test(document.querySelector('#generationStatus').textContent) && localStorage.getItem('chatThreads')?.includes('Startup lock marker'), null, { timeout: 30000 });
  await page.reload(); await ready(page); await page.waitForTimeout(500);   // one reload settles any start-up rewrite before the reference bytes are taken
  const plain = await rawThreads(page);

  for (let round = 1; round <= REPEATS; round++) {
    // Same tab: a fresh start, then the enable at once.
    await page.reload(); await ready(page);
    assert(await requests(page) === 0, `S1 round ${round}: start-up requested plc-vault-writer ${await requests(page)} time(s)`);
    const state = await writerState(page);
    assert(state.held === 0 && state.pending === 0, `S1 round ${round}: lock state after start ${JSON.stringify(state)}`);
    if (round === 1) {
      await openSection(page, 'data');
      await page.waitForSelector('text=No approved report feeds.', { timeout: 15000 });
      assert(await requests(page) >= 1, 'S3: the Data controls read takes the shared gate');
      await closeSettings(page);
      ok('S3. Data controls still reads the report feeds, on demand');
    }
    await startEnable(page);
    const refusal = await page.locator('.app-dialog:has-text("still finishing a check")').count();
    assert(refusal === 0, `S2 round ${round}: same-tab refusal appeared`);
    await finishEnable(page);
    await turnOff(page);
    { const now = await rawThreads(page); assert(now === plain, `S2 round ${round}: off restored different bytes: ${plain?.length} vs ${now?.length} ${(now || '').slice(0, 300)} // ${(plain || '').slice(0, 300)}`); }
  }
  ok(`S1+S2 x${REPEATS}: same-tab start never touches the gate; the enable right after start succeeds`);

  for (let round = 1; round <= REPEATS; round++) {
    const holder = await context.newPage(); await holder.goto(origin + '/version.json'); await holdExclusive(holder);
    await page.reload(); await ready(page);
    await startEnable(page);
    const dialog = page.locator('.app-dialog');
    await dialog.filter({ hasText: 'writer lock is busy' }).waitFor({ timeout: 30000 });
    assert(await dialog.filter({ hasText: 'still finishing a check' }).count() === 0, `C1 round ${round}: wrong (same-tab) wording`);
    assert(await rawThreads(page) === plain, `C1 round ${round}: plain chats changed while refused`);
    assert(await page.evaluate(() => !localStorage.getItem('plc.vault.v1')), `C1 round ${round}: a vault marker was written`);
    await page.keyboard.press('Escape'); await dialog.last().locator('button:has-text("Cancel"), button[aria-label="Close"]').first().click({ timeout: 2000 }).catch(() => {});
    await closeSettings(page);
    await holder.close({ runBeforeUnload: false });
    await page.reload(); await ready(page);
    await startEnable(page); await finishEnable(page);
    await turnOff(page);
    assert(await rawThreads(page) === plain, `C2 round ${round}: off restored different bytes`);
  }
  ok(`C1+C2 x${REPEATS}: a true foreign exclusive holder refuses with the lock-busy wording and changes nothing; abrupt close recovers`);
  assert(h.errors.length === 0, 'no page errors: ' + h.errors.join(' | '));
  console.log('vault-feed-startup-lock e2e: ok');
} catch (e) { console.error(e); console.error(await page.locator('.app-dialog').innerText().catch(() => '')); process.exitCode = 1; }
finally { await h.close(); }
