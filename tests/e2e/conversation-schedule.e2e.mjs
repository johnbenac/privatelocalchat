// The visible queue pins providers, advances in order, and keeps each answer
// scoped to its addressed agent and the person. The provider runs on loopback.
import { EventEmitter, once } from 'node:events';
import { createServer } from 'node:http';
import { assert, launch } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const models = { rin: 'rin-model', sol: 'sol-model', ordinary: 'ordinary-model' };
const replies = {
  rin: 'Only Rin saw the amber beacon.',
  sol: 'Only Sol saw the silver beacon.',
  ordinary: 'This is the ordinary response.'
};
const requests = [];
const arrivals = new EventEmitter();
const server = createServer(async (request, response) => {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  };
  const [, provider, operation] = /^\/(rin|sol|ordinary)\/v1\/(models|chat\/completions)$/.exec(request.url) || [];
  if (request.method === 'OPTIONS') {
    response.writeHead(204, cors).end();
  } else if (request.method === 'GET' && operation === 'models') {
    response.writeHead(200, { ...cors, 'Content-Type': 'application/json' })
      .end(JSON.stringify({ data: [{ id: models[provider] }] }));
  } else if (request.method === 'POST' && operation === 'chat/completions') {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const call = {
      provider, body: JSON.parse(raw), authenticated: Boolean(request.headers.authorization),
      finish() {
        response.writeHead(200, { ...cors, 'Content-Type': 'text/event-stream' });
        response.write('data: ' + JSON.stringify({ choices: [{ delta: { content: replies[provider] } }] }) + '\n\n');
        response.write('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\n');
        response.end('data: [DONE]\n\n');
      }
    };
    response.once('close', () => { call.closed = true; });
    requests.push(call);
    arrivals.emit('call');
  } else {
    response.writeHead(404, cors).end();
  }
});

server.listen(0, '127.0.0.1');
await once(server, 'listening');
const providerOrigin = 'http://127.0.0.1:' + server.address().port;
let app;
try {
  app = await launch({ port: 18479, profileDir: newProfileDir('conversation-schedule') });
  const { page } = app;
  const blocked = [];
  await page.route('**/*', route => {
    const origin = new URL(route.request().url()).origin;
    if (origin === app.origin || origin === providerOrigin) return route.continue();
    blocked.push(origin);
    return route.abort('internetdisconnected');
  });
  const settings = page.getByRole('dialog', { name: 'Settings' });
  const feeds = settings.getByRole('region', { name: 'Private report feeds' });
  const queue = page.getByRole('dialog', { name: 'Conversation queue' });
  const queueButton = name => queue.getByRole('button', { name, exact: true });
  const queueStatus = queue.getByRole('status');
  const namedReply = (name, text) => queue.getByRole('list', { name: 'Sequence replies' })
    .getByRole('listitem').filter({ hasText: text }).getByText(name, { exact: true });
  const openQueue = () => page.getByRole('button', { name: 'Reply sequence', exact: true }).click();
  const closeSettings = () => settings.getByRole('button', { name: 'Close settings' }).click();
  async function openSettings(section) {
    await page.getByRole('button', { name: 'This device menu' }).click();
    await page.locator('.shell-pop-row').filter({ hasText: 'Settings' }).click();
    await settings.locator('[data-section=' + section + ']').click();
  }
  async function configure(provider) {
    await openSettings('models');
    const endpoint = settings.getByLabel('API endpoint', { exact: true });
    await endpoint.fill(providerOrigin + '/' + provider + '/v1');
    await endpoint.press('Tab');
    await settings.locator('#modelSelect').selectOption({ value: models[provider] });
    await closeSettings();
  }
  async function add(name) {
    await queue.getByLabel('Participant', { exact: true }).selectOption({ label: name });
    await queueButton('Add participant with current model').click();
  }
  async function arm() {
    await queueButton('Arm for next message').click();
    await queue.waitFor({ state: 'hidden' });
  }
  async function nextRequest(index) {
    const signal = AbortSignal.timeout(15000);
    while (!requests[index]) await once(arrivals, 'call', { signal });
    return requests[index];
  }

  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  await openSettings('data');
  for (const name of ['Rin', 'Sol']) {
    const register = feeds.locator('button:enabled').filter({ hasText: 'Register recipient' });
    await register.waitFor();
    await feeds.getByLabel('New recipient name').fill(name);
    await register.click();
    try {
      await feeds.getByLabel('Approved recipient', { exact: true }).locator('option')
        .filter({ hasText: name }).waitFor({ state: 'attached', timeout: 8000 });
    } catch (error) {
      throw new Error('Registration did not reach the picker: ' + await feeds.getByRole('status').allTextContents(), { cause: error });
    }
  }
  await closeSettings();

  await configure('rin');
  await openQueue();
  await add('Rin');
  await queueButton('Done').click();
  await configure('sol');
  await openQueue();
  await add('Sol');
  await arm();

  // Changing the ordinary provider after arming must change neither binding.
  await configure('ordinary');
  assert(requests.length === 0, 'arming and changing provider send no prompts');
  const prompt = 'What color beacon did you see?';
  await page.locator('#messageInput').fill(prompt);
  await page.locator('#sendBtn').click();
  const rin = await nextRequest(0);
  assert(rin.provider === 'rin' && rin.body.model === models.rin && !rin.authenticated, 'the first request uses Rin’s pinned account-free provider');
  assert(JSON.stringify(rin.body.messages).includes(prompt), 'Rin received the submitted prompt');

  await openQueue();
  await queueButton('Pause queue').click();
  rin.finish();
  await namedReply('Rin', replies.rin).waitFor();
  await queueStatus.getByText(/The queue is paused/).waitFor();
  await queue.getByRole('list', { name: 'Reply outcomes' }).getByText('Rin — Completed').waitFor();
  assert(requests.length === 1, 'pausing let Rin finish without starting Sol');
  await queueButton('Done').click();
  const laterPrompt = 'Ordinary message sent during the pause.';
  await page.locator('#messageInput').fill(laterPrompt);
  await page.locator('#sendBtn').click();
  const later = await nextRequest(1);
  assert(later.provider === 'ordinary', 'the paused queue did not take the later prompt');
  later.finish();
  await page.locator('.message.assistant').getByText(replies.ordinary, { exact: true }).waitFor();
  await openQueue();
  await queueButton('Resume queue').click();

  const sol = await nextRequest(2);
  assert(sol.provider === 'sol' && sol.body.model === models.sol && !sol.authenticated, 'the second request uses Sol’s pinned account-free provider');
  const solContext = JSON.stringify(sol.body.messages);
  assert(solContext.includes(prompt), 'Sol received the submitted prompt');
  assert(!solContext.includes(replies.rin), 'Rin’s scoped answer was excluded from Sol’s request');
  assert(!solContext.includes(laterPrompt) && !solContext.includes(replies.ordinary), 'later ordinary messages cannot enter a resumed turn');
  sol.finish();
  await queue.getByRole('list', { name: 'Reply outcomes' }).getByText('Sol — Completed').waitFor();
  await namedReply('Sol', replies.sol).waitFor();
  await queueButton('Done').click();
  assert(await page.locator('.message.assistant').count() === 1, 'only the ordinary reply entered the transcript');
  assert(requests.length === 3, 'the first schedule sent only its two replies');
  console.log('PASS pinned providers, pause and resume, and scoped attribution');

  await configure('rin');
  await openQueue();
  await add('Rin');
  await queueButton('Done').click();
  await configure('sol');
  await openQueue();
  await add('Sol');
  await queue.getByLabel('Rounds', { exact: true }).selectOption('2');
  await arm();
  await page.locator('#messageInput').fill('Check the beacon again.');
  await page.locator('#sendBtn').click();
  const current = await nextRequest(3);
  assert(current.provider === 'rin', 'the second schedule started with Rin');
  await openQueue();
  await queueStatus.getByText(/3 replies pending/).waitFor();
  await queueButton('Stop pending replies').click();
  await queueStatus.getByText(/Pending replies were stopped.*Rin is replying/).waitFor();
  assert(!current.closed, 'stopping pending work left the active response connected');
  await queueButton('Cancel current reply').click();
  await queue.getByRole('list', { name: 'Reply outcomes' }).getByText('Rin — Outcome unknown').waitFor();
  await queueButton('Done').click();
  assert(await page.locator('.message.assistant').count() === 1,
    'the cancelled response added no ordinary assistant message');
  assert(requests.length === 4 && app.api.requests.length === 0 && blocked.length === 0,
    'there was no pending, fallback, or external request');
  console.log('PASS stop clears later rounds, cancel reports an unconfirmed provider outcome, and no fallback');

  await page.reload();
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  const recorded = await page.evaluate(() => {
    const app = window.plcApp;
    const thread = app.currentThreadId();
    const participants = app.encounters.participants({ thread });
    const names = new Map(participants.map(person => [person.id, person.name]));
    const person = participants.find(participant => participant.kind === 'human')?.id;
    return app.encounters.events({ thread })
      .filter(event => event.occ.source === 'plc:conversation-queue')
      .map(event => ({ ...event, name: names.get(event.speaker), person }));
  });
  assert(recorded.map(event => event.name).join(',') === 'Rin,Sol', 'the reloaded ledger attributes both replies in order');
  assert(recorded.every(event => !event.inTranscript && event.audience.participants.includes(event.speaker)
    && event.audience.participants.includes(event.person) && event.audience.participants.length === 2), 'saved answers name only their speaker and the person');
  assert(await page.locator('.message.assistant').count() === 1, 'reload leaves the ordinary transcript free of scheduled replies');

  await configure('ordinary');
  const followUp = 'This is a regular follow-up message.';
  await page.locator('#messageInput').fill(followUp);
  await page.locator('#sendBtn').click();
  const ordinary = await nextRequest(4);
  assert(ordinary.provider === 'ordinary' && ordinary.body.model === models.ordinary, 'the ordinary send uses its own provider');
  const ordinaryContext = JSON.stringify(ordinary.body.messages);
  assert(ordinaryContext.includes(followUp) && !ordinaryContext.includes(replies.rin)
    && !ordinaryContext.includes(replies.sol), 'ordinary context excludes both private scheduled answers');
  ordinary.finish();
  await page.locator('.message.assistant').last().getByText(replies.ordinary, { exact: true }).waitFor();
  assert(requests.length === 5 && app.api.requests.length === 0 && blocked.length === 0,
    'only the three scheduled requests and two explicit ordinary requests reached a provider');
  assert(app.errors.length === 0, 'no page errors: ' + app.errors.join(' | '));
  console.log('PASS durable named attribution and ordinary follow-up excludes both scheduled answers');
} finally {
  await app?.close();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
