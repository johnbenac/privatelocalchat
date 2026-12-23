// Save model file (chat/models/model-file-export.mjs), with a real model and visible controls only, and every host but the app's own blocked throughout:
// one browser saves an installed model to disk; another, empty one installs that file and answers with it; a copy with one byte changed is refused on both sides.
// The person's own GGUF is saved under its own name too. It does nothing unless PLC_WEIGHTS names the pinned file (105 MB, not in this repository):
//   PLC_WEIGHTS=<SmolLM2-135M-Instruct-Q4_K_M.gguf or granite-4.0-h-350m-Q4_K_M.gguf> [PLC_E2E_PROFILE_ROOT=<folder on a disk>] node tests/e2e/model-file-export.e2e.mjs
import { createHash } from 'node:crypto';
import { copyFileSync, createReadStream, openSync, readSync, writeSync, closeSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { newProfileDir } from './profile-root.mjs';

const WEIGHTS = process.env.PLC_WEIGHTS;
if (!WEIGHTS) { console.log('SKIP model-file-export: it needs a real model file; set PLC_WEIGHTS to run it'); process.exit(0); }
const { launch, assert } = await import('./harness.mjs');
// which of the one-file models the given file is
const MODELS = [
  { name: 'SmolLM2-135M-Instruct-Q4_K_M.gguf', row: 'SmolLM2', tier: 'nano', licence: 'smollm2-135m-instruct.txt' },
  { name: 'granite-4.0-h-350m-Q4_K_M.gguf', row: 'Granite 4.0 H 350M', tier: 'mini', licence: 'granite-4.0-h-350m.txt' },
];
const MODEL = MODELS.find((m) => m.name === path.basename(WEIGHTS));
if (!MODEL) throw new Error('PLC_WEIGHTS must be one of: ' + MODELS.map((m) => m.name).join(', '));
const NAME = MODEL.name, ok = (text) => console.log('ok   ' + text);
const sha = async (file) => { const hash = createHash('sha256'); for await (const chunk of createReadStream(file)) hash.update(chunk); return hash.digest('hex'); };
const work = newProfileDir('model-file'), changed = path.join(work, 'changed', NAME);
const h = await launch({ port: 18431 });

async function person() {
  const context = await h.browser.newContext({ viewport: { width: 1280, height: 860 }, acceptDownloads: true, serviceWorkers: 'block' }), outside = [];
  await context.route((url) => /^http/.test(url.protocol) && url.origin !== h.origin, (route) => { outside.push(route.request().url()); return route.abort(); });
  const page = await context.newPage(); page.setDefaultTimeout(60000);
  await page.goto(h.origin + '/'); await ready(page);
  return { context, page, outside };
}
async function ready(page) {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell && window.localModels?.state?.device, null, { timeout: 90000 });
  const skip = page.getByText('Continue without a passcode'); // the not-locked reminder, answered as a person who wants no passcode does
  if (await skip.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false)) await skip.click();
  await skip.waitFor({ state: 'hidden' });
}
async function openModels(page) {
  if (!await page.locator('#settingsPage').isVisible()) { await page.getByRole('button', { name: 'This device menu' }).click(); await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click(); }
  await page.locator('.settings-nav-item[data-section="models"]').click();
}
const row = (page, name) => page.locator('#installedModels .model-row').filter({ hasText: name });
const source = (page) => page.locator('#modelSourceSection');
async function install(page, files, outcome) {
  await source(page).getByLabel('Select local model files').setInputFiles(files);
  await source(page).getByText(/^Selected \d+ local files/).waitFor();
  await source(page).getByRole('button', { name: 'Install selected files' }).click();
  await source(page).getByText(outcome).waitFor({ timeout: 90000 });
}
/** Press Save model file and keep what the browser was given: [{name, file}]. */
async function save(page, label, count) {
  const got = [], all = new Promise((resolve) => { page.on('download', function take(d) { got.push(d); if (got.length === count) { page.off('download', take); resolve(); } }); });
  await row(page, label).getByRole('button', { name: 'Save model file' }).click();
  const says = () => page.locator('#modelFileStatus').innerText();
  await Promise.race([all, page.locator('#modelFileStatus[data-error="true"]').waitFor({ timeout: 240000 }).then(async () => { throw new Error(await says()); }, async () => { // hashing the file can take minutes on a busy machine
    if (got.length < count) throw new Error('only ' + got.length + ' of ' + count + ' files came within four minutes; the page says: ' + await says());
  })]);
  const saved = [];
  for (const d of got) { const name = d.suggestedFilename(), file = path.join(work, name); await d.saveAs(file); saved.push({ name, file }); }
  return saved;
}

try {
  mkdirSync(path.dirname(changed));
  copyFileSync(WEIGHTS, changed);
  { const fd = openSync(changed, 'r+'), byte = Buffer.alloc(1), at = 50_000_000; readSync(fd, byte, 0, 1, at); byte[0] ^= 1; writeSync(fd, byte, 0, 1, at); closeSync(fd); }

  const a = await person();
  await openModels(a.page);
  assert(await a.page.getByRole('button', { name: 'Save model file' }).count() === 0, 'nothing installed: nothing to save');
  await install(a.page, [WEIGHTS], 'Selected model files verified and installed.');
  await row(a.page, MODEL.row).getByText('Licence: Apache-2.0').waitFor();
  assert(await a.page.getByRole('button', { name: 'Save model file' }).count() === 1, 'only the installed one-file model has the button');
  const saved = await save(a.page, MODEL.row, 2);
  assert(saved.map((s) => s.name).sort().join() === [NAME, NAME.replace('.gguf', '-LICENSE.txt')].sort().join(), 'the original name and the licence: ' + saved.map((s) => s.name));
  const model = saved.find((s) => s.name === NAME).file, licence = saved.find((s) => s.name !== NAME).file;
  assert(await sha(model) === await sha(WEIGHTS), 'the saved file is the published file');
  assert(readFileSync(licence).equals(readFileSync('ops/cloudflare/licenses/' + MODEL.licence)), 'with the publisher\'s licence text');
  ok('browser A saved the model under its own name, with its licence text');

  const kept = await a.page.evaluate(async (modelName) => { // the browser's stored copy is damaged behind the app's back
    if (!navigator.storage?.getDirectory) { // no private file system here (the WebKit test build): the app keeps the model in Cache Storage
      const cache = await caches.open('plc-model-files-v1');
      for (const request of await cache.keys()) if (decodeURIComponent(request.url).endsWith('_' + modelName) && (await (await cache.match(request)).clone().blob()).size > 50_000_004) {
        const whole = await (await cache.match(request)).blob();
        await cache.put(request, new Response(new Blob([whole.slice(0, 50_000_000), new Uint8Array([1, 2, 3, 4]), whole.slice(50_000_004)]))); return 'Cache Storage';
      }
      throw new Error('the stored model was not found in Cache Storage');
    }
    const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('cache');
    for await (const [name, handle] of dir.entries()) if (name.endsWith('_' + modelName)) { const w = await handle.createWritable({ keepExistingData: true }); await w.write({ type: 'write', position: 50_000_000, data: new Uint8Array([1, 2, 3, 4]) }); await w.close(); }
    return 'the private file system';
  }, NAME);
  console.log('     the model was kept in ' + kept);
  let given = 0; a.page.on('download', () => given++);
  await row(a.page, MODEL.row).getByRole('button', { name: 'Save model file' }).click();
  await a.page.locator('#modelFileStatus').getByText(/does not match its checksum\. Nothing was saved/).waitFor({ timeout: 90000 });
  assert(given === 0, 'no download started');
  ok('a damaged copy in browser A is not saved');

  await a.page.getByLabel('Private GGUF').setInputFiles('tests/fixtures/tiny-llama.gguf');
  await a.page.getByRole('button', { name: 'Import private GGUF' }).click();
  if (kept === 'Cache Storage') { // an own model needs the private file system; without it the app must say so
    await a.page.getByText('Private GGUF import needs desktop CPU/WASM and browser file storage.').waitFor({ timeout: 90000 });
    ok('without the private file system an own GGUF is refused in plain words');
  } else {
    await a.page.getByRole('button', { name: 'Reload to use private model' }).click();
    await a.page.waitForLoadState('load'); await ready(a.page); await openModels(a.page);
    const [own] = await save(a.page, 'tiny-llama', 1);
    assert(own.name === 'tiny-llama.gguf' && await sha(own.file) === await sha('tests/fixtures/tiny-llama.gguf'), 'the person\'s own file: ' + own.name);
    ok('the person\'s own GGUF is saved under its own name');
  }
  assert(!a.outside.some((u) => /gguf/i.test(u)), 'browser A asked no model host: ' + a.outside);
  await a.context.close();

  const b = await person();
  await openModels(b.page);
  await install(b.page, [changed], /checksum mismatch/);
  assert(await b.page.getByRole('button', { name: 'Save model file' }).count() === 0, 'the changed copy was not installed');
  ok('browser B refuses a copy with one byte changed');
  await install(b.page, [model, licence], 'Selected model files verified and installed.');
  await b.page.getByRole('button', { name: 'Close settings' }).click();
  await b.page.locator('#messageInput').fill('What is the capital of France? One short sentence.');
  await b.page.locator('#sendBtn').click();
  await b.page.waitForFunction(() => { const last = [...document.querySelectorAll('.message.assistant')].at(-1); return /^Response complete/.test(document.querySelector('#generationStatus')?.textContent || '') && last && !last.querySelector('.prep-card') && last.querySelector('.message-body')?.innerText.trim(); }, null, { timeout: 240000 });
  const reply = (await b.page.locator('.message.assistant .message-body').last().innerText()).trim();
  const used = await b.page.evaluate(() => ({ mode: window.localModels.mode, tier: window.localModels.state.load.tier, load: window.localModels.state.load.state }));
  assert(used.mode === 'local' && used.tier === MODEL.tier && used.load === 'ready' && reply, 'the reply came from the installed file: ' + JSON.stringify(used));
  assert(!b.outside.some((u) => /gguf/i.test(u)), 'browser B asked no model host: ' + b.outside);
  ok('browser B, empty and with every outside host blocked, installed the saved file and answered: "' + reply.replace(/\s+/g, ' ').slice(0, 160) + '"');
  console.log('     blocked requests to other hosts: ' + ([...new Set([...a.outside, ...b.outside])].join(' ') || 'none'));
  await b.context.close();
} catch (error) { console.error(error); process.exitCode = 1; }
finally { await h.close(); rmSync(work, { recursive: true, force: true }); }
