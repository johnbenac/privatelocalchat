import { readFileSync } from 'node:fs';
import { assert, launch } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const bundle = readFileSync(new URL('../../vendor/authored-profiles/authored-profiles/examples/bex.bundle.json', import.meta.url));
const reportMarker = 'Unverified package report (standing: synthetic-report)';
const documentMarker = 'A blue test token in a synthetic text document.';
const app = await launch({
  port: 18499, profileDir: process.env.T901_MODEL_PROFILE ?? newProfileDir('package-reports'),
  init: () => {
    window.packageReportCacheFlags = [];
    for (const prototype of [Worker.prototype, MessagePort.prototype]) {
      const post = prototype.postMessage;
      prototype.postMessage = function (message, ...args) {
        if (message?.op === 'generate') window.packageReportCacheFlags.push(message.request?.cachePrompt);
        return post.call(this, message, ...args);
      };
    }
  }
});
const { page } = app;
const settings = page.getByRole('dialog', { name: 'Settings' });
const policy = settings.locator('#receiverPolicy');
const feeds = settings.getByRole('region', { name: 'Private report feeds' });
const queue = page.getByRole('dialog', { name: 'Conversation queue' });

async function plus(text) {
  await page.getByRole('button', { name: 'Add files and more' }).click();
  await page.locator('.shell-pop-row').getByText(text, { exact: true }).click();
}

async function chooseFile(trigger, name, mimeType, buffer) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger()]);
  await chooser.setFiles({ name, mimeType, buffer });
}

async function openSettings() {
  await page.getByRole('button', { name: 'This device menu' }).click();
  await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click();
  await settings.locator('[data-section=data]').click();
  await policy.waitFor();
}

const closeSettings = () => settings.getByRole('button', { name: 'Close settings' }).click();
async function sendFor(name, label, attach = false) {
  console.log('Checking', label);
  await page.getByRole('button', { name: 'Reply sequence' }).click();
  await queue.getByLabel('Participant', { exact: true }).selectOption({ label: name });
  await queue.getByRole('button', { name: 'Add participant with current model' }).click();
  await queue.getByRole('button', { name: 'Arm for next message' }).click();
  await queue.waitFor({ state: 'hidden' });
  if (attach) await chooseFile(() => plus('Add photos & files'), 'synthetic.txt', 'text/plain', Buffer.from(documentMarker));
  const text = label + ' Reply with only the word Blue.';
  await page.locator('#messageInput').fill(text);
  await page.locator('#sendBtn').click();
  try {
    await page.waitForFunction(label => window.packageReportModelCalls.some(call => call.request.includes(label) && (call.finished || call.error)), label, { timeout: 120000 });
  } catch (cause) {
    await page.getByRole('button', { name: 'Reply sequence' }).click();
    const calls = await page.evaluate(() => window.packageReportModelCalls.map(({ characters, tokens, finished, error }) => ({ characters, tokens, finished, error })));
    throw new Error('No finished CPU reply for ' + label + '. ' + await queue.innerText() + ' ' + JSON.stringify(calls), { cause });
  }
  await page.waitForFunction(() => !document.querySelector('#stopGeneration')?.offsetHeight);
  const result = await page.evaluate(label => window.packageReportModelCalls.find(call => call.request.includes(label)), label);
  assert(result.finished && !result.error, 'the selected CPU runtime completed: ' + JSON.stringify(result.error));
  if (attach) assert(result.characters > 0 && result.tokens > 0, 'the positive case generated a nonblank answer');
  return result.request;
}

try {
  await page.waitForFunction(() => window.__plcBooted && window.localModels?.state?.device);
  const preparation = page.evaluate(async () => {
    window.localModels.setMode('local');
    await window.localModels.switchTier('mini');
    await window.localModels.ensureReady();
  });
  const notice = page.getByRole('dialog', { name: 'Where the models come from' });
  console.log('Preparing selected Granite mini CPU model');
  const needsConsent = await Promise.race([preparation.then(() => false),
    notice.waitFor({ timeout: 30000 }).then(() => true, () => false)]);
  if (needsConsent) await notice.getByRole('button', { name: 'Download', exact: true }).click();
  await preparation;
  const runtimeInfo = await page.evaluate(() => {
    const models = window.localModels;
    const generate = models.generate;
    window.packageReportModelCalls = [];
    models.generate = async function (messages, options) {
      const call = { request: JSON.stringify(messages), characters: 0, tokens: 0 };
      window.packageReportModelCalls.push(call);
      try {
        const reply = await generate.call(this, messages, { ...options,
          onToken(...args) { call.tokens++; options.onToken?.(...args); } });
        call.characters = reply.trim().length;
        if (window.holdPackageResult && call.request.includes(window.holdPackageResult)) {
          window.holdPackageResult = null;
          await new Promise(resolve => { window.releasePackageResult = resolve; });
        }
        call.finished = true;
        return reply;
      } catch (error) {
        call.error = { code: error.code, message: error.message };
        throw error;
      }
    };
    return { kind: models.state.load.info.capabilities.kind, model: models.state.load.info.modelId };
  });
  assert(runtimeInfo.kind === 'local-cpu', 'real selected CPU runtime');
  console.log('Selected model ready', JSON.stringify(runtimeInfo));

  await page.locator('#newChatBtn').click();
  await plus('Instructions for this chat');
  await chooseFile(() => page.locator('#importCharacterBtn').click(), 'bex.bundle.json', 'application/json', bundle);
  const review = page.locator('.app-dialog').filter({ hasText: 'Review character' });
  await review.locator('.dialog-actions .primary').click();
  await review.waitFor({ state: 'hidden' });

  await openSettings();
  for (const name of ['Rin', 'Sol']) {
    await feeds.getByLabel('New recipient name').fill(name);
    await feeds.getByRole('button', { name: 'Register recipient' }).click();
    await feeds.getByLabel('Approved recipient').locator('option').filter({ hasText: name }).waitFor({ state: 'attached' });
  }
  await closeSettings();
  console.log('Admitted Bex and registered both receiving individuals');
  assert(!(await sendFor('Rin', 'Unmapped route')).includes(reportMarker), 'package report needs explicit permission');

  await openSettings();
  await policy.getByLabel('Name as the report spells it').fill('participant:fixture-guest');
  await policy.getByLabel('Who that name stands for').selectOption({ label: 'Rin' });
  await policy.getByRole('button', { name: 'Add name' }).click();
  await policy.getByRole('button', { name: 'Remove the name participant:fixture-guest' }).waitFor();
  await closeSettings();
  const allowed = await sendFor('Rin', 'Mapped route', true);
  assert(allowed.includes(reportMarker) && allowed.includes(documentMarker), 'Rin received the report and allowed attachment');
  assert(allowed.includes('Unverified package report (standing: derived)'), 'permitted source permits the derived report');
  assert(!(await sendFor('Sol', 'Wrong recipient')).includes(reportMarker), 'Sol cannot inherit Rin’s mapped report');

  const savedReports = () => page.evaluate(() => window.plcApp.encounters.events({
    thread: window.plcApp.currentThreadId()
  }).filter(event => event.occ.source === 'plc:package-report-reply').length);
  const beforeRevocation = await savedReports();
  assert(beforeRevocation === 1, 'the authorized reply was saved only to the named scope');
  await page.evaluate(() => { window.holdPackageResult = 'In flight route'; });
  const inFlight = sendFor('Rin', 'In flight route');
  await page.waitForFunction(() => typeof window.releasePackageResult === 'function');
  await openSettings();
  await policy.getByRole('button', { name: 'Remove the name participant:fixture-guest' }).click();
  await policy.getByRole('button', { name: 'Remove the name participant:fixture-guest' }).waitFor({ state: 'hidden' });
  await policy.getByLabel('Name as the report spells it').fill('participant:fixture-guest');
  await policy.getByLabel('Who that name stands for').selectOption({ label: 'Rin' });
  await policy.getByRole('button', { name: 'Add name' }).click();
  await policy.getByRole('button', { name: 'Remove the name participant:fixture-guest' }).waitFor();
  await closeSettings();
  await page.evaluate(() => window.releasePackageResult());
  assert((await inFlight).includes(reportMarker), 'the in-flight request used its earlier permitted scope');
  await page.waitForFunction(() => !document.querySelector('#stopGeneration')?.offsetHeight);
  assert(await savedReports() === beforeRevocation, 'the stale in-flight answer was withheld even after restoring the same map');
  await openSettings();
  await policy.getByRole('button', { name: 'Remove the name participant:fixture-guest' }).click();
  await policy.getByRole('button', { name: 'Remove the name participant:fixture-guest' }).waitFor({ state: 'hidden' });
  await closeSettings();
  const revoked = await sendFor('Rin', 'Revoked route');
  assert(!revoked.includes(reportMarker) && !revoked.includes('passing is an available interaction path'),
    'a later request cannot recover the revoked report');
  for (const label of ['Ordinary first', 'Ordinary second']) {
    await page.locator('#messageInput').fill(label + ' Reply with only the word Blue.');
    await page.locator('#sendBtn').click();
    await page.waitForFunction(label => window.packageReportModelCalls.some(call =>
      call.request.includes(label) && (call.finished || call.error)), label);
    await page.waitForFunction(() => !document.querySelector('#stopGeneration')?.offsetHeight);
    const call = await page.evaluate(label => window.packageReportModelCalls.find(call => call.request.includes(label)), label);
    assert(call.finished && !call.error && !call.request.includes(reportMarker), 'ordinary follow-up stays ordinary');
  }
  const cache = await page.evaluate(() => window.packageReportCacheFlags);
  assert(cache.length === 7 && cache.slice(0, -1).every(value => value === false) && cache.at(-1) === true,
    'bound turns and the first ordinary turn start fresh, then ordinary prompt caching resumes: ' + JSON.stringify(cache));
  assert(app.api.requests.length === 0, 'nothing fell back to an API');
  console.log('PASS actual CPU package report, document, absent map, wrong recipient and revocation', JSON.stringify(runtimeInfo));
  console.log('PASS live cache choices at the model worker', JSON.stringify(cache));
} finally {
  await app.close();
}
