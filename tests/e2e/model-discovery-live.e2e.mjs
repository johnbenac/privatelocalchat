// Live witness for run-time model discovery (T2898, docs/MODEL-DISCOVERY.md "Proven and not proven"). Skipped unless PLC_LIVE_CDN=1, so CI never reaches the network.
// The app is built with its SHIPPED model source (the live data CDN, no override). In real Chromium, with the real wllama engine (no stub, no fake CDN):
//   Settings > Models > Show more models  -> the SmolLM2-360M row published by Infra appears (no code names it)
//   Download (digest checked by the installer) -> Load -> a real reply to a short prompt, with every request to the model host REFUSED after the download.
// The evidence (JSON) goes to PLC_LIVE_OUT (default: work/t2898-live.json). Usage:
//   PLC_LIVE_CDN=1 PLC_LIVE_OUT=/path/evidence.json node tests/e2e/model-discovery-live.e2e.mjs
// Optional: PLC_LIVE_FAMILY (default SmolLM2-360M-Instruct-Q4_0), PLC_LIVE_NAME (row title, default SmolLM2-360M Instruct), PLC_LIVE_PROFILE (a folder for the private browser profile).
if (process.env.PLC_LIVE_CDN !== '1') {
  console.log('SKIP model-discovery-live: set PLC_LIVE_CDN=1 to run against the live data CDN');
  process.exit(0);
}
import {readFileSync,writeFileSync,mkdirSync} from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
process.env.PLC_E2E_BRANCH ??= 'local';
const {launch,assert} = await import('./harness.mjs');
const {newProfileDir} = await import('./profile-root.mjs');
const FAMILY = process.env.PLC_LIVE_FAMILY || 'SmolLM2-360M-Instruct-Q4_0';
const NAME = process.env.PLC_LIVE_NAME || 'SmolLM2-360M Instruct';
const OUT = process.env.PLC_LIVE_OUT || 'work/t2898-live.json';
const HOST = 'cdn.aiofourown.com';
assert(!readFileSync('runtime/providers/catalog-data.mjs','utf8').includes(FAMILY) && !readFileSync('chat/models/services.mjs','utf8').includes(FAMILY), 'the app names no such model: it is data only');
const ev = {witness: 'T2898 live model discovery', startedAt: new Date().toISOString(), failures: [], steps: {}};
ev.build = {commit: execFileSync('git', ['rev-parse', 'HEAD']).toString().trim(), node: process.version};
const profileDir = process.env.PLC_LIVE_PROFILE || newProfileDir('t2898-live');
const h = await launch({port: 19471, profileDir});
const {page, context} = h;
ev.build.browser = 'chromium ' + (context.browser()?.version() || await page.evaluate(() => navigator.userAgent));
ev.build.userAgent = await page.evaluate(() => navigator.userAgent);
ev.build.crossOriginIsolated = await page.evaluate(() => crossOriginIsolated);
ev.build.hardwareConcurrency = await page.evaluate(() => navigator.hardwareConcurrency);
ev.build.deviceMemory = await page.evaluate(() => navigator.deviceMemory ?? null);
const t0 = Date.now(), since = () => Math.round((Date.now() - t0) / 100) / 10;
let offline = false;
const cdnRequests = [], refused = [];
page.on('dialog', d => { console.error('NATIVE DIALOG (not allowed):', d.message()); d.dismiss(); process.exitCode = 1; });
page.on('console', m => { if (m.type() === 'error') (ev.consoleErrors ??= []).push(m.text().slice(0, 300)); });
page.on('pageerror', e => (ev.pageErrors ??= []).push((e.stack || e.message).slice(0, 900)));
page.on('requestfinished', async r => { if (new URL(r.url()).host === HOST && r.method() === 'GET') { try { const s = await r.sizes(); const u = new URL(r.url()); cdnRequests.push({t: since(), path: u.pathname, status: (await r.response())?.status(), bodyBytes: s.responseBodySize}); } catch {} } });
await page.route(`https://${HOST}/**`, async route => {
  const u = new URL(route.request().url());
  if (offline) { refused.push({t: since(), method: route.request().method(), path: u.pathname}); await route.abort('internetdisconnected'); return; }
  await route.continue();
});
const ok = n => console.log('PASS', n);
const card = () => page.locator('#moreModels');
const row = () => card().locator('.model-row', {hasText: NAME});
const dialog = async label => { await page.waitForSelector('.app-dialog'); const t = await page.locator('.app-dialog').innerText(); await page.locator('.app-dialog button', {hasText: label}).last().click(); await page.waitForSelector('.app-dialog', {state: 'detached'}); return t; };
const stateOf = () => page.evaluate(n => [...document.querySelectorAll('#moreModels .model-row')].find(r => r.textContent.includes(n))?.dataset.state, NAME);
const opfs = () => page.evaluate(async () => { const out = []; const walk = async (d, p) => { for await (const [n, hd] of d.entries()) { if (hd.kind === 'directory') await walk(hd, p + n + '/'); else out.push({name: p + n, size: (await hd.getFile()).size}); } }; try { await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('plc-discovered-models'), ''); } catch {} return out; });
const save = () => { mkdirSync(path.dirname(OUT), {recursive: true}); writeFileSync(OUT, JSON.stringify(ev, null, 1)); };
try {
  await page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell), null, {timeout: 30000});
  ev.steps.modelSource = await page.evaluate(() => JSON.stringify(window.APP_CONFIG?.modelSources || null));
  await page.evaluate(() => window.plcShell.openSettings('models'));
  await page.waitForSelector('#moreModels', {timeout: 15000});
  assert(cdnRequests.filter(r => r.path.endsWith('catalog.json')).length === 0, 'nothing asked of the model source before opting in');
  await card().getByRole('button', {name: 'Show more models'}).click();
  await row().waitFor({timeout: 60000});
  ev.steps.rowText = ((await row().textContent()) || '').replace(/\s+/g, ' ').trim();
  ev.steps.discoveredAt = since();
  assert(await row().getAttribute('data-state') === 'none', 'the row starts not downloaded: ' + ev.steps.rowText);
  const cat = await (await fetch(`https://${HOST}/catalog.json`)).json();
  const rec = cat.families.find(f => f.family === FAMILY);
  ev.steps.catalogue = {origin: cat.origin, published: cat.published, manifest: rec.manifest, manifestSha256: rec.discovery.trust.manifestSha256, revision: rec.revision, bytes: rec.bytes, files: rec.files};
  const mres = await fetch(`https://${HOST}/${rec.manifest}`); const mbytes = Buffer.from(await mres.arrayBuffer());
  ev.steps.manifestSha256Computed = createHash('sha256').update(mbytes).digest('hex');
  const man = JSON.parse(mbytes.toString());
  ev.steps.manifestFiles = (man.files || []).map(f => ({path: f.path, bytes: f.bytes ?? f.size, sha256: f.sha256}));
  assert(ev.steps.manifestSha256Computed === rec.discovery.trust.manifestSha256, 'the live manifest hashes to the catalogue pin');
  ok('the live catalogue row appears with no code change: ' + ev.steps.rowText.slice(0, 160));

  await row().getByRole('button', {name: 'Download', exact: true}).click();
  ev.steps.askedText = (await dialog('Download')).slice(0, 600);
  const dl0 = Date.now();
  await page.waitForFunction(n => [...document.querySelectorAll('#moreModels .model-row')].find(r => r.textContent.includes(n))?.dataset.state === 'downloaded', NAME, {timeout: 1200000});
  ev.steps.downloadSeconds = Math.round((Date.now() - dl0) / 100) / 10;
  ev.steps.opfsFiles = await opfs();
  const gguf = ev.steps.opfsFiles.find(f => /\.gguf$/.test(f.name));
  ev.steps.ggufBytesInOpfs = gguf?.size;
  ev.steps.digestCheck = 'the shared file-set installer checks size and SHA-256 of each file as written and keeps only verified files; the row reached "downloaded"';
  const want = ev.steps.manifestFiles.find(f => /\.gguf$/.test(f.path));
  assert(gguf && gguf.size === want.bytes, 'the GGUF in private storage has the pinned size: ' + JSON.stringify(gguf) + ' vs ' + want?.bytes);
  ev.steps.ggufSha256Pinned = want.sha256;
  // an independent re-hash of the bytes the browser stored
  ev.steps.ggufSha256InOpfs = await page.evaluate(async () => { let f; const walk = async d => { for await (const [n, hd] of d.entries()) { if (hd.kind === 'directory') await walk(hd); else if (/\.gguf$/.test(n)) f = await hd.getFile(); } }; await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('plc-discovered-models')); const buf = await crypto.subtle.digest('SHA-256', await f.arrayBuffer()); return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join(''); });
  assert(ev.steps.ggufSha256InOpfs === want.sha256, 'independent SHA-256 of the stored GGUF equals the pin: ' + ev.steps.ggufSha256InOpfs);
  ev.steps.downloadRequests = cdnRequests.filter(r => !/catalog\.json|MANIFEST|LICENSE/.test(r.path)).map(r => ({...r}));
  ev.steps.bytesDownloaded = ev.steps.downloadRequests.reduce((a, r) => a + (r.bodyBytes || 0), 0);
  ok('downloaded and verified: ' + gguf.size + ' bytes, sha256 ' + ev.steps.ggufSha256InOpfs.slice(0, 8));

  // the network to the model source is now cut
  offline = true;
  const offlineFrom = since();
  await row().getByRole('button', {name: 'Load', exact: true}).click();
  const ld0 = Date.now();
  await page.waitForFunction(n => [...document.querySelectorAll('#moreModels .model-row')].find(r => r.textContent.includes(n))?.dataset.state === 'loaded', NAME, {timeout: 600000});
  ev.steps.loadSeconds = Math.round((Date.now() - ld0) / 100) / 10;
  ev.steps.hostState = await page.evaluate(() => ({tier: window.localModels.state.selection.tier, load: window.localModels.state.load.state, mode: window.localModels.mode}));
  assert(ev.steps.hostState.load === 'ready' && ev.steps.hostState.tier.startsWith('more-'), 'the added tier is chosen and loaded: ' + JSON.stringify(ev.steps.hostState));
  ev.steps.engine = await page.evaluate(() => { try { return JSON.stringify(window.localModels.state.load).slice(0, 400); } catch { return null; } });
  ok('loaded into the real wllama engine in ' + ev.steps.loadSeconds + ' s');

  await page.evaluate(() => window.localModels.setMode('local'));
  await page.keyboard.press('Escape').catch(() => {});
  await page.evaluate(() => window.plcShell.openChat?.());
  if (!await page.locator('#messageInput').isVisible()) await page.evaluate(() => window.plcShell.closeSettings?.());
  const before = await page.locator('.message.assistant').count();
  const g0 = Date.now(), refusedBefore = refused.length;
  await page.fill('#messageInput', 'Say hello in one sentence.');
  await page.click('#sendBtn');
  // 1. the person's path: type and send. 2. if the app's sender cannot take the tier (observed: modelArtifact -> tierFiles throws for a "more-" tier), the engine is driven
  // through window.localModels.generate (the same host provider call the sender makes), and the evidence says which path produced the reply.
  let uiReply = null;
  try {
    await page.waitForFunction(n => { const a = [...document.querySelectorAll('.message.assistant')]; return a.length > n && !a[a.length - 1].classList.contains('streaming') && a[a.length - 1].innerText.trim().length > 0; }, before, {timeout: 25000});
    uiReply = (await page.locator('.message.assistant').last().innerText()).trim();
  } catch { ev.steps.uiSendFailed = {pageErrors: (ev.pageErrors || []).slice(), note: 'no assistant reply within 25 s of pressing send'}; }
  let reply = uiReply, path_ = 'ui-send';
  if (!reply) {
    const d0 = Date.now();
    const r = await page.evaluate(async () => { try { const out = await window.localModels.generate([{role: 'user', content: 'Say hello in one sentence.'}], {}); return {ok: true, out: typeof out === 'string' ? out : JSON.stringify(out)}; } catch (e) { return {ok: false, err: String(e && e.stack || e).slice(0, 600)}; } });
    ev.steps.directGenerate = {...r, seconds: Math.round((Date.now() - d0) / 100) / 10};
    if (r.ok) { reply = r.out.trim(); path_ = 'window.localModels.generate (bypasses the chat sender)'; }
  }
  ev.steps.generation = {path: path_, seconds: Math.round((Date.now() - g0) / 100) / 10, prompt: 'Say hello in one sentence.', reply, modeUsed: await page.evaluate(() => window.localModels.mode), tier: await page.evaluate(() => window.localModels.selectedTier)};
  ev.steps.offline = {cutAtSeconds: offlineFrom, requestsRefusedSinceCut: refused.slice(), requestsDuringGeneration: refused.length - refusedBefore, cdnRequestsLoggedAfterCut: cdnRequests.filter(r => r.t >= offlineFrom).length};
  assert(ev.steps.generation.reply && ev.steps.generation.reply.length > 0, 'a real reply');
  assert(path_ === 'ui-send', 'the reply came through the chat UI (it did not: see uiSendFailed)');
  assert(refused.length === 0, 'nothing tried to reach the model host once it was cut: ' + JSON.stringify(refused));
  ok('real reply: ' + JSON.stringify(ev.steps.generation.reply));
  const bad = [...(ev.pageErrors || []), ...(h.errors || [])].filter(e => !/Failed to load resource|net::/i.test(e));
  ev.steps.unexpectedErrors = bad;
  ev.result = 'PASS';
} catch (e) {
  ev.result = 'FAIL'; ev.failures.push(String(e.stack || e).slice(0, 1500)); process.exitCode = 1; console.error(e);
  ev.steps.cardText = await card().innerText().catch(() => '(no card)');
  ev.steps.refusedWhileOffline = refused;
} finally {
  ev.finishedAt = new Date().toISOString(); ev.cdnRequests = cdnRequests; ev.harnessErrors = h.errors;
  save(); console.log('evidence written to', OUT, 'result', ev.result);
  await h.close();
}
