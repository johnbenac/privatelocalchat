import { createServer } from 'node:http';
import { once } from 'node:events';
import { launch, assert } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const app = await launch({ port: 18476, profileDir: newProfileDir('report-feed') });
const { page } = app;
const requests = [];
const sourceId = 'source:fixture';
const report = 'The operator test beacon color is violet.';
const server = createServer((request, response) => {
  requests.push([request.method, request.url]);
  response.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': app.origin });
  response.end(JSON.stringify({
    type: 'snapshot', frontier: 'c1', head: 'c1', kinds: ['report'],
    records: [{ id: 'test-beacon', kind: 'report', revision: 1, data: { text: report } }]
  }));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const base = 'http://127.0.0.1:' + server.address().port + '/';
const settings = page.getByRole('dialog', { name:'Settings' });
const feeds = settings.getByRole('region', { name:'Private report feeds' });
async function openSettings() {
  await page.getByRole('button', { name:'This device menu' }).click();
  await page.locator('.shell-pop-row').filter({ hasText:'Settings' }).click();
  await settings.locator('[data-section=data]').click();
  await feeds.waitFor();
}
const closeSettings = () => settings.getByRole('button', { name:'Close settings' }).click();
const choose = async (label, name) => {
  const select = feeds.getByLabel(label, { exact:true });
  await select.locator('option').filter({ hasText:name }).waitFor({state:'attached'});
  await select.selectOption({ label:name });
};
const send = async text => {
  await page.locator('#messageInput').fill(text);
  await page.locator('#sendBtn').click();
};
const evidence = () => page.evaluate(() => {
  const app = window.plcApp;
  const id = app.currentThreadId();
  return {
    calls: window.reportFeedRequests,
    events: app.encounters.events({ thread:id }),
    transcript: app.currentThread()?.messages ?? []
  };
});
try {
  await page.waitForFunction(() => window.__plcBooted && window.localModels?.state?.device);
  const load = page.evaluate(async () => {
    window.localModels.setMode('local');
    await window.localModels.switchTier('mini');
    await window.localModels.ensureReady();
  });
  const notice = page.getByRole('dialog').filter({ hasText:'Where the models come from' });
  await Promise.all([load, notice.getByRole('button', { name:'Download', exact:true }).click({ timeout:30000 })]);
  assert(await page.evaluate(() => window.localModels.state.load.info?.capabilities?.kind === 'local-cpu'), 'real CPU model');
  await page.evaluate(() => {
    const runtime = window.localModels;
    const generate = runtime.generate;
    window.reportFeedRequests = [];
    runtime.generate = function(messages, options) {
      window.reportFeedRequests.push(messages.map(({ role, content }) => ({ role, content })));
      return generate.call(this, messages, options);
    };
  });
  const blocked = [];
  await app.context.route('**/*', route => {
    const request = new URL(route.request().url());
    if (request.origin === app.origin || request.origin === new URL(base).origin) return route.continue();
    blocked.push(request.origin);
    return route.abort('internetdisconnected');
  });
  console.log('PASS selected model is ready');
  await openSettings();
  for (const name of ['Rin', 'Sol']) {
    await page.waitForFunction(() => [...document.querySelectorAll('button')].some(button =>
      button.textContent === 'Register recipient' && !button.disabled));
    await feeds.getByLabel('New recipient name').fill(name);
    await feeds.getByRole('button', { name:'Register recipient' }).click();
    try {
      await feeds.getByLabel('Approved recipient').locator('option').filter({hasText:name})
        .waitFor({state:'attached', timeout:10000});
    } catch (error) {
      throw new Error('Recipient registration did not reach the picker. ' + await feeds.getByRole('status').allTextContents(), {cause:error});
    }
  }
  await feeds.getByLabel('Feed name').fill('Beacon report');
  await feeds.getByLabel('Feed address').fill(base);
  await feeds.getByLabel('Source ID').fill(sourceId);
  await feeds.getByLabel('Source audience').fill('participants');
  await choose('Reported speaker','Rin');
  await choose('Approved recipient','Rin');
  assert(requests.length === 0, 'before approval, no source request');
  await feeds.getByRole('button', { name:'Approve report text' }).click();
  await feeds.getByRole('button', { name:/Use Beacon report for the next message/ }).click();
  await closeSettings();
  const question = 'What is the operator test beacon color? Reply with only the color.';
  await page.evaluate(() => window.localModels.setMode('api'));
  await send(question);
  await page.locator('#sendBtn').click();
  assert(await page.locator('#messageInput').inputValue() === question, 'both API-mode clicks retain the local-only draft');
  assert(app.api.requests.length === 0 && requests.length === 0, 'both refused clicks do not contact a provider or a feed');
  await page.waitForFunction(text => sessionStorage.getItem('plc.privateReplyChoice.v1')?.includes(text), question);
  const anotherTab = await app.context.newPage();
  try {
    await anotherTab.goto(app.origin);
    await anotherTab.waitForFunction(() => window.__plcBooted);
    assert(await anotherTab.locator('#messageInput').inputValue() === '', 'a separate tab cannot restore the local-only draft');
    assert(app.api.requests.length === 0 && requests.length === 0, 'reopening elsewhere sends nothing');
  } finally { await anotherTab.close(); }

  await page.evaluate(async () => {
    window.localModels.setMode('local');
    await window.localModels.ensureReady();
  });
  await send(question);
  await page.waitForFunction(() => window.plcApp.encounters.events({thread:window.plcApp.currentThreadId()})
    .some(event => event.occ.source === 'plc:scoped-receiver-reply'), null, {timeout:60000});
  let state = await evidence();
  const reply = state.events.find(event => event.occ.source === 'plc:scoped-receiver-reply');
  assert(/\bviolet\b/i.test(reply.content.text),'selected local model read and answered from the feed');
  assert(reply.audience.participants.length === 1 && !reply.inTranscript, 'private reply is scoped and outside the shared transcript');
  assert(state.calls.length === 1 && JSON.stringify(state.calls[0]).includes(report),'selected report reached the real model');
  assert(!state.transcript.some(entry => entry.role === 'assistant'), 'no ordinary assistant reply was stored for the private send');

  console.log('PASS selected recipient received scoped local inference');
  await openSettings();
  await choose('Recipient for next message','Sol');
  await feeds.getByRole('button', { name:'Use recipient only' }).click();
  await closeSettings();
  await send('Answer with the word ready.');
  await page.waitForFunction(() => window.reportFeedRequests.length === 2 && document.querySelector('#stopGeneration').hidden, null, {timeout:60000});
  state = await evidence();
  assert(!/violet/i.test(JSON.stringify(state.calls[1])), 'later excluded ordinary request has neither private report nor the scoped answer');
  assert(requests.length === 1, 'only the selected send read the feed');

  await openSettings();
  const priorApproval = await page.evaluate(async () => {
    const { feeds } = await window.plcApp.privateReport.read();
    const entry = feeds.find(item => item.label === 'Beacon report');
    return {id:entry.id,receiver:entry.approval.audience[0]};
  });
  await feeds.getByRole('button', { name:'Revoke approval for Beacon report' }).click();
  await feeds.getByRole('button', { name:/Use Beacon report for the next message/ }).waitFor({state:'detached'});
  await page.reload();
  await page.waitForFunction(() => window.__plcBooted);
  await openSettings();
  assert(await feeds.getByRole('button', { name:/Use Beacon report for the next message/ }).count() === 0,
    'revocation remains in force after reload');
  const revoked = await page.evaluate(({id,receiver}) => window.plcApp.privateReport.choose(id,receiver), priorApproval);
  assert(!revoked.ok, 'stale selection cannot reuse a revoked grant');
  assert(requests.length === 1 && app.api.requests.length === 0 && blocked.length === 0,
    'no extra source request, external request or provider fallback');
  console.log('PASS ordinary selected and excluded sends through real local inference, scoped output, and persisted revocation');
} finally {
  await app.close();
  await new Promise(resolve => server.close(resolve));
}
