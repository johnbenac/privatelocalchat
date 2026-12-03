import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { assert, launch } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const source = readFileSync(new URL('../../vendor/authored-profiles/authored-profiles/examples/bex.bundle.json', import.meta.url));
const canonical = value => Array.isArray(value) ? value.map(canonical)
  : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])])) : value;
const sharedLabel = 'Bex';
const design = suffix => 'A fictional puzzle host from the synthetic ' + suffix + ' fair.';
const lore = suffix => 'The synthetic ' + suffix + ' fair closes at dusk.';

function packageFor(suffix) {
  const bundle = JSON.parse(source);
  const subject = bundle.content.subjects.find(item => item.id === 'subject:bex');
  subject.summary = design(suffix);
  const entries = subject.aspects.find(aspect => aspect.id === 'aspect:bex-lore').value.entries;
  entries[0].text = lore(suffix);
  delete entries[0].eligibleInputs;
  entries.push({ id: 'lore:private', text: 'Synthetic barred audience marker.', audience: ['participant:unmapped'] });
  const { root, assets, ...rest } = bundle;
  const text = JSON.stringify(canonical({ ...rest, assets: assets.map(({ data, ...metadata }) => metadata) }));
  bundle.root = 'sha256:' + createHash('sha256').update(text).digest('hex');
  return Buffer.from(JSON.stringify(bundle));
}

const app = await launch({ port: 18498, profileDir: newProfileDir('character-context') });
const { page } = app;
page.setDefaultTimeout(30000);
const dialogs = page.locator('.app-dialog');
const prepared = page.getByRole('dialog', { name: 'Prepared interaction', exact: true });
const button = (name) => prepared.getByRole('button', { name, exact: true });
const field = name => prepared.getByLabel(name, { exact: true });

async function instructions(tab) {
  if (await tab.locator('#importCharacterBtn').isVisible()) return;
  await tab.locator('#shellPlus').click();
  await tab.locator('.shell-pop-row').filter({ hasText: 'Instructions for this chat' }).click();
}
async function admit(suffix) {
  await instructions(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#importCharacterBtn').click()]);
  await chooser.setFiles({ name: suffix + '.bundle.json', mimeType: 'application/json', buffer: packageFor(suffix) });
  const review = dialogs.filter({ hasText: 'Review character' });
  await review.locator('.dialog-actions .primary').click();
  await review.waitFor({ state: 'hidden' });
}
async function ordinary(prompt) {
  await page.locator('#messageInput').fill(prompt);
  await page.locator('#sendBtn').click();
  await page.waitForFunction(label => window.characterContextCalls.some(call => !call.bound && call.finished && call.request.includes(label))
    && !document.querySelector('#stopGeneration')?.offsetHeight, prompt, { timeout: 120000 });
}
async function openPrepared(index) {
  await page.locator('#shellPlus').click();
  await page.locator('.shell-pop-row').getByText('Prepared interaction', { exact: true }).click();
  const [individualId] = await field('Saved character').selectOption({ index });
  await button('Open prepared profile').click();
  await field('Prepared profile').selectOption('aspect:bex-prepared');
  await button('Choose profile').click();
  await field('choice').selectOption('pass');
  await button('Begin interaction').click();
  return individualId;
}
async function closePrepared() {
  await page.keyboard.press('Escape');
  await prepared.waitFor({ state: 'hidden' });
}
function modelCall(label) {
  return page.evaluate(label => window.characterContextCalls.find(call => call.request.includes(label)), label);
}
try {
  await page.waitForFunction(() => window.__plcBooted && window.localModels?.state?.device);
  const preparation = page.evaluate(async () => {
    window.localModels.setMode('local');
    await window.localModels.switchTier('mini');
    await window.localModels.ensureReady();
  });
  const notice = page.getByRole('dialog', { name: 'Where the models come from' });
  if (await Promise.race([preparation.then(() => false), notice.waitFor({ timeout: 30000 }).then(() => true, () => false)])) {
    await notice.getByRole('button', { name: 'Download', exact: true }).click();
  }
  await preparation;
  console.log('Loaded Granite mini');
  const runtime = await page.evaluate(() => {
    const models = window.localModels;
    const generate = models.generate;
    window.characterContextCalls = [];
    models.generate = async function (messages, options) {
      const call = { request: JSON.stringify(messages), bound: Boolean(options.binding), tokens: 0 };
      window.characterContextCalls.push(call);
      const reply = await generate.call(this, messages, { ...options, onToken(...args) { call.tokens++; options.onToken?.(...args); } });
      if (call.bound && window.holdCharacterContext && call.request.includes('Delete during request')) {
        window.holdCharacterContext = false;
        await new Promise(resolve => { window.releaseCharacterContext = resolve; });
      }
      call.finished = true;
      return reply;
    };
    return { kind: models.state.load.info.capabilities.kind, model: models.state.load.info.modelId };
  });
  assert(runtime.kind === 'local-cpu', 'actual selected runtime');
  await page.locator('#newChatBtn').click();
  await admit('amber');
  await admit('silver');
  console.log('Admitted both same-name packages');
  const records = await page.evaluate(() => JSON.parse(localStorage.getItem('plc.characters.v1')).records);
  assert(records.length === 2 && records.every(record => record.preview.name === sharedLabel)
    && records[0].individualId !== records[1].individualId, 'two identical display names retain distinct individual IDs');
  for (const index of [1, 2]) {
    const label = 'Selected character ' + index;
    console.log(label);
    await ordinary(label + '. Say Blue.');
    console.log('Ordinary prompt saved');
    const selected = await openPrepared(index);
    console.log('Exact admitted character selected');
    const record = records.find(value => value.individualId === selected);
    assert(record, 'the selected option is the exact admitted individual');
    const expected = record.subject.summary.includes('amber') ? 'amber' : 'silver';
    await button('Request model reply').click();
    await prepared.getByRole('status').getByText('Model reply completed.').waitFor({ timeout: 120000 });
    const request = await page.evaluate(label => window.characterContextCalls.find(call => call.bound && call.request.includes(label)), label);
    assert(request.finished && request.tokens > 0, 'selected compute produced output');
    const other = expected === 'amber' ? 'silver' : 'amber';
    assert(request.request.includes(design(expected)) && request.request.includes(lore(expected)),
      'selected record contributed its own design and lore');
    assert(!request.request.includes(design(other)) && !request.request.includes(lore(other))
      && !request.request.includes('Synthetic barred audience marker.'), 'same-name twin and unmapped lore excluded');
    assert(!(await modelCall(label)).request.includes(expected + ' fair'), 'ordinary chat stayed unchanged');
    await closePrepared();
  }

  console.log('Testing stale result after character deletion');
  await ordinary('Delete during request. Say Blue.');
  await page.evaluate(() => { window.holdCharacterContext = true; });
  await openPrepared(1);
  await button('Request model reply').click();
  await page.waitForFunction(() => Boolean(window.releaseCharacterContext), null, { timeout: 120000 });
  const removed = await page.evaluate(() => {
    const call = window.characterContextCalls.find(call => call.bound && call.request.includes('Delete during request'));
    return JSON.parse(localStorage.getItem('plc.characters.v1')).records.find(record => call.request.includes(record.subject.summary)).individualId;
  });
  const otherTab = await app.context.newPage();
  otherTab.setDefaultTimeout(30000);
  await otherTab.goto(page.url());
  await otherTab.waitForFunction(() => window.__plcBooted && window.plcShell);
  await instructions(otherTab);
  await otherTab.locator('#savedCharactersBtn').click();
  await otherTab.locator(`[data-individual="${removed}"]`).getByRole('button', { name: 'Remove', exact: true }).click();
  await otherTab.getByRole('dialog', { name: 'Remove saved character' }).getByRole('button', { name: 'Remove', exact: true }).click();
  await otherTab.getByText(/^Removed /).waitFor();
  await page.evaluate(() => window.releaseCharacterContext());
  await page.waitForFunction(() => !document.querySelector('#stopGeneration')?.offsetHeight);
  const outgoing = await page.evaluate(() => plcApp.encounters.events({ thread: plcApp.currentThreadId() })
    .filter(event => event.occ.source === 'plc:admitted-context-reply'));
  assert(outgoing.length === 2, 'the previously computed stale result was not retained');
  await otherTab.close();
  await closePrepared();
  const recipient = await page.evaluate(id => plcApp.encounters.participants({ thread: plcApp.currentThreadId() })
    .find(participant => participant.individualId === id).id, removed);
  await page.getByRole('button', { name: 'Reply sequence' }).click();
  const sequence = page.getByRole('dialog', { name: 'Conversation queue' });
  await sequence.getByLabel('Participant', { exact: true }).selectOption(recipient);
  await sequence.getByRole('button', { name: 'Add participant with current model' }).click();
  await sequence.getByRole('button', { name: 'Arm for next message' }).click();
  await page.locator('#messageInput').fill('After deletion. Say Blue.');
  await page.locator('#sendBtn').click();
  await page.waitForFunction(() => window.characterContextCalls.some(call => call.bound && call.finished
    && call.request.includes('After deletion')), null, { timeout: 120000 });
  const after = await page.evaluate(() => window.characterContextCalls.find(call => call.bound && call.request.includes('After deletion')));
  assert(after.tokens > 0 && !after.request.includes('synthetic amber fair') && !after.request.includes('synthetic silver fair'),
    'the next bound request cannot reopen the removed record or its same-name twin');

  console.log('PASS admitted design and lore on real runtime', JSON.stringify(runtime),
    'with same-name isolation, ordinary request parity, and deletion fencing');
} finally { await app.close(); }
