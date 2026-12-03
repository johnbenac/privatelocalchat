import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { assert, launch } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const bundle = readFileSync(new URL('../../vendor/authored-profiles/authored-profiles/examples/bex.bundle.json', import.meta.url), 'utf8');
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;

function missingCue(required) {
  const copy = JSON.parse(bundle);
  delete copy.assets[0].data;
  copy.assets[0].status = 'missing';
  copy.content.subjects.find(item => item.id === 'subject:bex').aspects
    .find(item => item.id === 'aspect:bex-media').value.resources[0].required = required;
  const { root, assets, ...rest } = copy;
  copy.root = hash(JSON.stringify(canonical({ ...rest, assets: assets.map(({ data, ...metadata }) => metadata) })));
  return JSON.stringify(copy);
}

const app = await launch({
  port: 18497,
  profileDir: newProfileDir('prepared-interaction'),
  init: () => {
    window.preparedAudioBuffers = [];
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function (...args) {
      if (this.buffer) window.preparedAudioBuffers.push({
        frames: this.buffer.length, rate: this.buffer.sampleRate
      });
      return start.apply(this, args);
    };
  }
});
const { page } = app;
const dialogs = page.locator('.app-dialog');
const dialog = page.getByRole('dialog', { name: 'Prepared interaction', exact: true });
const button = name => dialog.getByRole('button', { name, exact: true });
const field = name => dialog.getByLabel(name, { exact: true });
const status = dialog.getByRole('status');
const requests = () => fetch('http://127.0.0.1:' + app.api.port + '/__requests').then(result => result.json());
const close = async () => { await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'hidden' }); };

async function chooseFile(text) {
  if (!await page.locator('#importCharacterBtn').isVisible()) {
    await page.click('#shellPlus');
    await page.locator('.shell-pop-row').filter({ hasText: 'Instructions for this chat' }).click();
  }
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('#importCharacterBtn')]);
  await chooser.setFiles({ name: 'bex.bundle.json', mimeType: 'application/json', buffer: Buffer.from(text) });
}

async function save(text) {
  await chooseFile(text);
  await dialogs.filter({ hasText: 'Review character' }).waitFor();
  await dialogs.locator('.dialog-actions .primary').click();
  await dialogs.waitFor({ state: 'hidden' });
}

async function openPrepared() {
  await page.getByRole('button', { name: 'Add files and more' }).click();
  await page.locator('.shell-pop-row').getByText('Prepared interaction', { exact: true }).click();
}

async function begin({ character = 'Bex', choice = 'play' } = {}) {
  await openPrepared();
  await field('Saved character').waitFor({ timeout: 5000 }).catch(async error => {
    throw new Error(await dialog.innerText(), { cause: error });
  });
  if (typeof character === 'number') await field('Saved character').selectOption({ index: character });
  else await field('Saved character').selectOption({ label: character });
  await button('Open prepared profile').click();
  await field('Prepared profile').selectOption('aspect:bex-prepared');
  await button('Choose profile').click();
  await field('choice').selectOption(choice);
  await button('Begin interaction').click();
}

async function sendOrdinary(prompt) {
  await page.locator('#messageInput').fill(prompt);
  await page.locator('#sendBtn').click();
  await page.locator('#stopGeneration').waitFor({ state: 'visible' });
  await page.locator('#stopGeneration').waitFor({ state: 'hidden' });
}
const durableReplies = threadId => page.evaluate(id => window.plcApp.encounters.events({
  thread: id || window.plcApp.currentThreadId()
}).filter(event => ['plc:conversation-queue', 'plc:admitted-context-reply'].includes(event.occ.source)), threadId);
async function waitForRequest(before) {
  const until = Date.now() + 10000;
  while ((await requests()).length === before && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 25));
  const received = await requests();
  assert(received.length === before + 1, 'one selected provider request: ' + await status.innerText());
  return received.at(-1);
}

async function chooseDoors() {
  await field('Input').selectOption('input:begin');
  await field('Variant').selectOption('variant:doors');
  await button('Use prepared reply').click();
  await dialog.getByText('Bex · Three doors, one paper moon. Which would you open?', { exact: true }).waitFor();
}

try {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  assert(hash(bundle).endsWith('96090b1ae3ba3fb717fed5de4529d4726ee6ad09e7c4f92a062b0777228a31c4'), 'the Bex pin matches T455');
  await page.click('#newChatBtn');
  await openPrepared();
  await status.getByText('Save a character with a prepared profile first.').waitFor();
  await close();
  await chooseFile(missingCue(true));
  await dialogs.filter({ hasText: 'Character not added' }).waitFor();
  await dialogs.getByRole('button', { name: 'OK' }).click();
  await save(bundle);
  await begin();
  assert(await field('Input').locator('option[value="input:answer"]').count() === 0, 'answer is unavailable before begin');
  await field('Variant').selectOption('variant:doors');
  await button('Use prepared reply').click();
  await status.getByText('That input is unavailable in this state.').waitFor();
  await chooseDoors();
  assert(await button('Use prepared reply').count() === 0, 'the consumed transition cannot be replayed');
  assert(await dialog.getByText(/Three doors/).count() === 1, 'one prepared reply is displayed');
  assert((await requests()).length === 0, 'prepared input made no model requests');
  const cue = dialog.getByRole('region', { name: 'Prepared audio for Bex' });
  await cue.getByText(/contains no spoken words/).waitFor();
  await cue.getByText('No transcript was supplied.', { exact: true }).waitFor();
  assert(await cue.getByText(/Three doors/).count() === 0, 'variant dialogue is separate from cue attribution');
  assert(await page.evaluate(() => window.preparedAudioBuffers.length === 0), 'the cue does not autoplay');
  await cue.getByRole('button', { name: 'Play prepared audio for Bex' }).click();
  await cue.getByRole('status').filter({ hasText: /Playback finished/ }).waitFor();
  const played = await page.evaluate(() => window.preparedAudioBuffers);
  assert(played.length === 1 && played[0].frames / played[0].rate === 0.1,
    'one admitted, user-requested 0.1-second cue reached Web Audio');
  await close();
  await save(missingCue(false));
  await begin({ character: 2 });
  await chooseDoors();
  assert(await cue.count() === 0, 'the missing optional cue leaves the reply text usable');
  await close();
  await page.reload();
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  await begin({ character: 1 });
  await field('Input').locator('option[value="input:begin"]').waitFor({ state: 'attached' });
  assert(await dialog.getByText(/Three doors/).count() === 0, 'reload does not replay any turn');
  await close();
  console.log('PASS admitted Bex, missing required and optional resources, ordering, single turn, and reload');

  await sendOrdinary('Which door would you open?');
  let before = (await requests()).length;
  await begin({ character: 1 });
  await chooseDoors();
  await field('Input').selectOption('input:answer');
  await button('Request model reply').click();
  const call = await waitForRequest(before);
  assert(call.body.model === 'fake-model' && !call.headers.authorization, 'the selected account-free binding reaches the provider');
  assert(JSON.stringify(call.body.messages).includes('Which door would you open?'), 'the latest authorized prompt is sent');
  await status.getByText('Model reply completed.').waitFor();
  const persisted = await durableReplies();
  assert(persisted.length === 1 && persisted[0].speaker.startsWith('p:prepared:')
    && persisted[0].audience.participants.length === 2 && !persisted[0].inTranscript, 'one scoped, ledger-only character reply');
  await close();

  await sendOrdinary('slow reply for cancellation');
  before = (await requests()).length;
  await begin({ character: 1, choice: 'pass' });
  await button('Request model reply').click();
  await waitForRequest(before);
  await button('Interrupt model reply').click();
  await status.getByText(/could not be confirmed|interrupted/).waitFor();
  await close();
  assert((await durableReplies()).length === 1, 'interruption does not save a reply');

  before = (await requests()).length;
  await begin({ character: 1, choice: 'pass' });
  await button('Request model reply').click();
  await waitForRequest(before);
  await close();
  await page.locator('#stopGeneration').waitFor({ state: 'hidden' });
  await begin({ character: 1, choice: 'pass' });
  assert(await dialog.getByText(/word0|Model reply completed/).count() === 0, 'closed run has no output in the new dialog');
  assert((await durableReplies()).length === 1, 'closed run cannot persist a stale result');
  await close();
  assert(app.errors.length === 0, app.errors.join('\n'));
  console.log('PASS selected loopback provider, interruption, and stale completion');

  const savedThread = await page.evaluate(() => window.plcApp.currentThreadId());
  await page.click('button[aria-label="Temporary chat"], button[title="Temporary chat"]');
  await page.waitForFunction(() => document.body.classList.contains('view-temp'));
  await openPrepared();
  await status.getByText('Save a character with a prepared profile first.').waitFor();
  await close();
  await save(bundle);
  await begin();
  await chooseDoors();
  await dialog.getByText('Model replies from this profile need a saved conversation.').waitFor();
  await close();
  await page.click('button[aria-label="Leave temporary chat"], button[title="Leave temporary chat"]');
  await page.waitForFunction(() => !document.body.classList.contains('view-temp'));
  assert((await durableReplies(savedThread)).length === 1, 'temporary interaction did not write a reply to the saved encounter');
  console.log('PASS temporary admissions and prepared turns remain session-local');
} finally { await app.close(); }
