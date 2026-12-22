// T3412: a person with no account makes their own agent in the ordinary interface and gets useful local work from it, by both ways of getting a model:
//   download : the chosen downloadable model, after the page has said its size and which host it comes from
//   own-file : a GGUF file the person already has (Settings > Models > Private GGUF); no model host is asked at all
// Each route starts from an empty browser, uses visible controls only, then goes offline, reloads and works again, exports, and restores into another empty browser.
//
// LIVE: it uses a deployed copy and a real model. It does nothing unless PLC_ORIGIN is set (CI never sets it):
//   PLC_ORIGIN=https://dev.privatelocal.chat PLC_WEIGHTS=<SmolLM2-135M-Instruct-Q4_K_M.gguf> [PLC_ROUTE=download|own-file] [PLC_MODEL=Qwen3.5-2B] [PLC_OUT=<folder>] node tests/e2e/accountless-agent.e2e.mjs
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ORIGIN = process.env.PLC_ORIGIN;
if (!ORIGIN) { console.log('SKIP accountless-agent: it needs a deployed copy and a real model; set PLC_ORIGIN to run it'); process.exit(0); }
const { chromium } = createRequire(import.meta.url)('playwright');
const OUT = process.env.PLC_OUT || mkdtempSync(path.join(tmpdir(), 'plc-accountless-')); mkdirSync(OUT, { recursive: true });
const home = new URL(ORIGIN).host, WEIGHTS = process.env.PLC_WEIGHTS;
const ROUTES = process.env.PLC_ROUTE ? [process.env.PLC_ROUTE] : ['download', 'own-file'];
const must = (c, m) => { if (!c) throw new Error('E2E assertion failed: ' + m); };
const MODEL = process.env.PLC_MODEL || 'SmolLM2';
const NAME = 'Harbour clerk', RULES = 'You are Harbour clerk. You help a small boat yard. Answer in one short sentence.', FACT = 'The yard closes at six.', PASS = 'accountless-proof-passphrase';

async function person(browser, log, state) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true });
  context.on('request', r => { const u = new URL(r.url()); if (/^http/.test(u.protocol)) log.push({ phase: state.phase, method: r.method(), host: u.host, path: u.pathname }); });
  const page = await context.newPage();
  page.setDefaultTimeout(30000);
  await page.goto(ORIGIN + '/'); await ready(page);
  return { context, page };
}
const ready = async page => {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell && !document.querySelector('#startupBanner'), null, { timeout: 60000 });
  // the not-locked reminder, answered the way a person who wants no passcode does
  const skip = page.getByText('Continue without a passcode');
  if (await skip.waitFor({ state: 'visible', timeout: 2000 }).then(() => true, () => false)) await skip.click({ timeout: 5000 }).catch(() => {}); // it also leaves by itself
  await skip.waitFor({ state: 'hidden' });
};
const plus = async (page, label) => { await page.locator('#shellPlus').click(); await page.locator('.shell-pop-row').filter({ hasText: label }).first().click(); };
const settings = async (page, section) => {
  if (!await page.locator('#settingsPage').isVisible()) { await page.getByRole('button', { name: 'This device menu' }).click(); await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click(); }
  await page.locator(`.settings-nav-item[data-section="${section}"]`).click();
};
const closeSettings = page => page.getByRole('button', { name: 'Close settings' }).click();
const save = async (page, selector) => { const [d] = await Promise.all([page.waitForEvent('download'), page.locator(selector).click()]); return readFileSync(await d.path(), 'utf8'); };
async function ask(page, text) {
  const n = await page.locator('.message.assistant').count();
  await page.locator('#messageInput').fill(text); await page.locator('#sendBtn').click();
  await page.waitForFunction(n => { const a = [...document.querySelectorAll('.message.assistant')], last = a.at(-1);
    return a.length > n && /^Response complete/.test(document.querySelector('#generationStatus')?.textContent || '') && !last.querySelector('.prep-card') && (last.querySelector('.message-body')?.innerText || '').trim(); }, n, { timeout: 240000 });
  return (await page.locator('.message.assistant .message-body').last().innerText()).trim();
}

async function route(browser, kind) {
  const log = [], state = { phase: 'arrive' }, result = { route: kind };
  const shot = name => me.page.screenshot({ path: path.join(OUT, kind + '-' + name + '.png') });
  const outside = phase => [...new Set(log.filter(r => r.phase === phase && r.host !== home).map(r => r.method + ' ' + r.host))];
  const me = await person(browser, log, state), { page, context } = me;
  try {
    await page.waitForTimeout(3000);
    result.build = await page.evaluate(() => window.APP_BUILD?.commit);
    const note = page.locator('#downloadNote'); await note.waitFor({ state: 'visible' });
    result.disclosure = (await note.innerText()).trim();
    const host = / from (\S+), once\./.exec(result.disclosure)?.[1];
    must(host && /, [\d.]+ [GM]B, /.test(result.disclosure), 'the page names size and host before any download: ' + result.disclosure);
    must(!outside('arrive').some(r => r.endsWith(' ' + host)), 'the model host is not asked before the person acts: ' + outside('arrive'));
    result.askedOnArrival = outside('arrive'); await shot('1-arrival');

    state.phase = 'create';
    await plus(page, 'Instructions for this chat');
    await page.locator('#systemPromptInput').fill(RULES);
    await page.locator('#savePresetBtn').click();
    const naming = page.locator('.app-dialog'); await naming.locator('input').fill(NAME); await naming.getByRole('button', { name: 'Save preset' }).click(); await naming.waitFor({ state: 'hidden' });
    await page.locator('#messageInput').fill('/remember ' + FACT); await page.locator('#sendBtn').click();
    await page.locator('.message.assistant').getByText('Remembered:').waitFor();
    must(!outside('create').some(r => r.endsWith(' ' + host)), 'making the agent asks the model host for nothing');
    await shot('2-agent');

    state.phase = 'model';
    if (kind === 'download') {
      await page.locator('#modelPill').click();
      await page.locator('.shell-pop-row').filter({ hasText: MODEL }).first().click();
      // a copy that is not our site asks once where models come from; our own site has only the note
      await page.waitForFunction(() => window.localModels.state.busy === 'install' || window.localModels.state.load.state === 'ready' || [...document.querySelectorAll('.app-dialog')].some(d => /Where the models come from/.test(d.innerText)), null, { timeout: 60000 });
      const asks = page.locator('.app-dialog').filter({ hasText: 'Where the models come from' }); result.askedOnce = await asks.isVisible();
      if (result.askedOnce) { must(!outside('model').includes('GET ' + host), 'nothing is downloaded before the answer'); await asks.getByRole('button', { name: 'Download' }).click(); }
      await page.waitForFunction(() => window.localModels.state.load.state === 'ready', null, { timeout: 600000 });
      must(outside('model').includes('GET ' + host), 'the download came from the host the page named: ' + outside('model'));
    } else {
      await settings(page, 'models');
      await page.getByLabel('Private GGUF').setInputFiles(WEIGHTS);
      await page.getByRole('button', { name: 'Import private GGUF' }).click();
      await page.getByRole('button', { name: 'Reload to use private model' }).click({ timeout: 120000 });
      await page.waitForLoadState('load'); await ready(page);
      if (await page.locator('#settingsPage').isVisible()) await closeSettings(page);
      await page.locator('#modelPill').click();
      const rows = page.locator('.shell-pop-row').filter({ hasText: /private|SmolLM2-135M-Instruct/i });
      result.modelRows = await page.locator('.shell-pop-row').allInnerTexts();
      await rows.last().click();
      await page.waitForFunction(() => window.localModels.state.load.state === 'ready', null, { timeout: 120000 });
      result.modelShown = await page.locator('#modelPill').innerText();
    }
    if (await page.locator('.shell-pop-row').first().isVisible()) await page.keyboard.press('Escape');
    result.firstReply = await ask(page, 'When does the yard close?');
    if (kind === 'own-file') must(!outside('model').some(r => r.endsWith(' ' + host)), 'the own file is used without asking the model host: ' + outside('model'));
    result.askedForModel = outside('model'); await shot('3-reply');

    // the app must hold its saved copy before the cut
    await page.waitForFunction(() => navigator.serviceWorker?.controller, null, { timeout: 60000 }).catch(async () => { await page.reload(); await ready(page); });
    await page.waitForTimeout(3000);
    state.phase = 'offline'; await context.setOffline(true);
    await page.reload(); await ready(page);
    await page.evaluate(() => { // every wording of the waiting card from here on
      window.cardSaid = new Set();
      new MutationObserver(() => { const card = document.querySelector('.prep-card'); if (card) window.cardSaid.add(card.innerText.replace(/\s+/g, ' ')); }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    must((await page.locator('#messages, #chatMessages, main').first().innerText()).includes('When does the yard close?'), 'the chat is there after an offline reload');
    result.offlineReply = await ask(page, 'Say when the yard closes once more.');
    result.cardAfterReload = await page.evaluate(() => [...window.cardSaid]);
    must(!result.cardAfterReload.some(said => said.includes('downloads once')), 'a saved model is not described as a download after a reload: ' + result.cardAfterReload.join(' | '));
    must(!result.cardAfterReload.some(said => said.includes('resource:')), 'an own model file is shown by its name: ' + result.cardAfterReload.join(' | '));
    await shot('4-offline');

    state.phase = 'export';
    await settings(page, 'data'); await page.locator('#transferChatsBtn').click();
    const chats = await save(page, '#exportChatsBtn');
    await page.locator('#bkPass1').fill(PASS); await page.locator('#bkPass2').fill(PASS);
    const backup = await save(page, '#createBackupBtn');
    must(chats.includes('When does the yard close?') && !backup.includes(FACT), 'chats export readable; the protected backup shows nothing');
    result.exports = { chatsBytes: chats.length, backupBytes: backup.length, backupSha256: createHash('sha256').update(backup).digest('hex') };

    const state2 = { phase: 'restore' }, other = await person(browser, log, state2);
    try {
      await settings(other.page, 'data');
      await other.page.locator('#importInput').setInputFiles({ name: 'backup.encrypted.json', mimeType: 'application/json', buffer: Buffer.from(backup) });
      const dialog = other.page.locator('.app-dialog');
      await dialog.locator('input').first().fill(PASS); await dialog.getByRole('button', { name: 'Unlock backup' }).click();
      await other.page.locator('#importSummary').waitFor(); await dialog.getByRole('button', { name: /^Import/ }).last().click();
      await other.page.waitForFunction(([n, f, q]) => (localStorage.getItem('plc.presets.v1') || '').includes(n) && (localStorage.getItem('plc.memory.v1') || '').includes(f) && (localStorage.getItem('chatThreads') || '').includes(q),
        [NAME, FACT, 'When does the yard close?'], { timeout: 30000 });
      result.restored = 'agent, memory and chat are in another empty browser';
    } finally { await other.context.close(); }
    result.signIn = log.filter(r => /login|signin|signup|oauth|account|session/i.test(r.path) && r.host === home && !/\/releases\//.test(r.path)).map(r => r.path);
    must(!result.signIn.length, 'no account or sign-in address was asked: ' + result.signIn);
    result.pass = true;
  } catch (error) { result.pass = false; result.error = error.message; result.at = state.phase; await shot('failed').catch(() => {}); }
  finally { await context.close(); }
  result.outsideHosts = [...new Set(log.filter(r => r.host !== home).map(r => r.phase + ': ' + r.method + ' ' + r.host))];
  return result;
}

const browser = await chromium.launch();
const results = await Promise.all(ROUTES.map(kind => route(browser, kind)));
await browser.close();
writeFileSync(path.join(OUT, 'result-' + ROUTES.join('+') + '.json'), JSON.stringify(results, null, 1));
for (const r of results) console.log((r.pass ? 'ok - ' : 'FAIL - ') + r.route + '\n' + JSON.stringify(r, null, 1));
process.exit(results.every(r => r.pass) ? 0 : 1);
