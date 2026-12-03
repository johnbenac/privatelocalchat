import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { startPrivateConversationHost } from '../private-conversation-host.mjs';
import { startPrivateRoom } from './host.mjs';

async function freePort() {
  const listener = createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise(resolve => listener.close(resolve));
  return port;
}
const runtimePort = await freePort();
const alias = 't823-smollm2';
const provider = spawn(process.env.PLC_ROOM_INFERENCE, [
  '--host', '127.0.0.1', '--port', String(runtimePort), '--alias', alias,
  '--model', process.env.PLC_ROOM_MODEL, '--threads', '2', '--ctx-size', '2048',
  '--parallel', '1', '--n-gpu-layers', '0', '--n-predict', '24', '--no-webui',
], { stdio: ['ignore', 'ignore', 'pipe'] });
let modelLog = '';
provider.stderr.on('data', data => { modelLog += data; });
const server = 'http://127.0.0.1:' + runtimePort;
const dir = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot', 'scratch-t823-browser-'));
const dbPath = join(dir, 'room.sqlite');
const profile = await mkdtemp(join(process.env.PLC_ROOM_TEST_PROFILES || '/media/Vivarium', 't823-browser-'));
const browsers = [];
const executors = [];
let room, db, forwarding;
const gates = new Map();
for (const marker of ['Hold through duplicate startup', 'Hold through revocation']) {
  gates.set(marker, {
    reached: Promise.withResolvers(), completed: Promise.withResolvers(), release: Promise.withResolvers(),
  });
}
function bounded(promise, ms = 20000) {
  let timeout;
  return Promise.race([promise, new Promise((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Qualification gate was not reached.')), ms);
  })]).finally(() => clearTimeout(timeout));
}
async function prepareHuman(name) {
  const browser = await chromium.launchPersistentContext(join(profile, String(browsers.length)));
  browsers.push(browser);
  await browser.addInitScript(() => {
    const send = WebSocket.prototype.send;
    let original;
    WebSocket.prototype.send = function (data) {
      if (typeof data === 'string') {
        const frame = JSON.parse(data);
        if (frame.body?.type === 'post') original = frame.body;
        if (frame.body?.type === 'status' && window.roomProofReplay && original) {
          const mode = window.roomProofReplay;
          window.roomProofReplay = null;
          frame.body = mode === 'conflict' ? { ...original, text: 'Changed original' } : original;
          data = JSON.stringify(frame);
        }
      }
      return send.call(this, data);
    };
  });
  const page = await browser.newPage();
  page.setDefaultTimeout(120000);
  await page.goto(room.url);
  await page.getByLabel('Your holder key').waitFor();
  await page.waitForFunction(() => document.querySelector('#holder').value.length === 43);
  const invite = await room.invite(name, await page.getByLabel('Your holder key').inputValue());
  return { page, invite, id: invite.invitation.body.id };
}
async function joinHuman({ page, invite }) {
  await page.getByLabel('Invitation').fill(JSON.stringify(invite));
  await page.getByRole('button', { name: 'Join', exact: true }).click();
  await page.getByText('Connected directly.', { exact: true }).waitFor();
}
async function post(page, text, audience = 'room', agent = '') {
  await page.getByLabel('Audience').selectOption(audience);
  await page.getByLabel('Reply from').selectOption(agent);
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}
const records = () => db.prepare('SELECT body FROM events ORDER BY seq').all().map(row => {
  const { record, ...event } = JSON.parse(row.body);
  return { ...event, who: record.speaker, audience: record.audience.participants,
    text: record.content.text, derivedFrom: record.derivedFrom };
});
try {
  for (let i = 0; i < 150; i++) {
    if (await fetch(server + '/health').then(response => response.ok).catch(() => false)) break;
    if (i === 149 || provider.exitCode !== null) throw new Error('The local compute server did not start.');
    await delay(100);
  }
  for (let i = 0; i < 2; i++) {
    executors.push(await startPrivateConversationHost({ endpoint: server + '/v1', model: alias }, { port: 0 }));
  }
  const endpoint = executor => 'http://127.0.0.1:' + executor.address().port + '/v1/turn';
  forwarding = createHttpServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = Buffer.concat(chunks);
      const submitted = JSON.parse(body);
      const gate = [...gates.entries()].find(([marker]) => submitted.messages.at(-1).content.endsWith(marker))?.[1];
      const upstream = fetch(endpoint(executors[1]), {
        method: 'POST', body, headers: { 'content-type': 'application/json' },
      });
      if (gate) gate.reached.resolve();
      const result = await upstream;
      const payload = await result.text();
      if (gate) {
        gate.completed.resolve(result.ok && Boolean(JSON.parse(payload).text?.trim()));
        await gate.release.promise;
      }
      if (!response.destroyed) response.writeHead(result.status, { 'content-type': 'application/json' }).end(payload);
    } catch {
      if (!response.destroyed) response.writeHead(502).end();
    }
  });
  forwarding.listen(0, '127.0.0.1');
  await once(forwarding, 'listening');
  const binding = executors.map((executor, i) => ({
    id: 'room-agent-' + i, label: i === 0 ? 'Observer' : 'Summarizer',
    endpoint: i ? endpoint(forwarding) : endpoint(executor),
    instructions: i === 0 ? 'Give one short observation.' : 'Give one short summary.',
  }));
  const config = { platformRoot: process.env.PLC_ROOM_PLATFORM, database: dbPath, room: 'proof-room',
    agents: binding, pagePort: await freePort(), carrierPort: await freePort() };
  room = await startPrivateRoom(config);
  const a = await prepareHuman('River');
  const b = await prepareHuman('River');
  assert.notEqual(a.id, b.id);
  db = new DatabaseSync(dbPath, { readOnly: true });
  await joinHuman(a);
  await post(a.page, 'Before the second participant joined');
  await a.page.getByText('Before the second participant joined', { exact: false }).waitFor();
  assert.deepEqual(records().find(event => event.text === 'Before the second participant joined').audience, [a.id]);
  await joinHuman(b);
  assert.equal(await b.page.getByText('Before the second participant joined', { exact: false }).count(), 0);
  await a.page.getByLabel('Audience').locator('option').filter({ hasText: 'River' }).waitFor({ state: 'attached' });
  await post(a.page, 'A private turn for one human', 'self');
  await a.page.getByText('A private turn for one human', { exact: false }).waitFor();
  assert.equal(await b.page.getByText('A private turn for one human', { exact: false }).count(), 0);

  for (let round = 0; round < 20; round++) {
    const aText = 'First participant, round ' + round;
    const bText = 'Second participant, round ' + round;
    await Promise.all([post(a.page, aText), post(b.page, bText)]);
    for (const { page } of [a, b]) {
      await page.getByText(aText, { exact: false }).waitFor();
      await page.getByText(bText, { exact: false }).waitFor();
    }
    await Promise.all([a, b].map(({ page }) => page.getByRole('button', { name: 'Check last send' }).click()));
    for (const text of [aText, bText]) assert.equal(records().filter(event => event.text === text).length, 1);
  }

  for (const [i, human] of [a, b].entries()) {
    const { id } = binding[i];
    await post(human.page, 'How do people keep a shared record?', 'room', id);
    for (const { page } of [a, b]) await page.locator('[data-speaker="' + id + '"]').waitFor();
    const [reply] = records().filter(event => event.source === 'agent' && event.who === id);
    assert.ok(reply?.text.trim());
    assert.ok(reply.derivedFrom.length > 0);
  }
  assert.ok((modelLog.match(/eval time\s+=/g) || []).length >= 4, 'two real inference calls');
  await a.page.getByRole('button', { name: 'Leave', exact: true }).click();
  await a.page.getByText('Disconnected. Reconnect to resume this participant.').waitFor();
  await a.page.getByRole('button', { name: 'Reconnect' }).click();
  await a.page.getByText('Original send: complete.').waitFor();
  await a.page.evaluate(() => { window.roomProofReplay = 'identical'; });
  await a.page.getByRole('button', { name: 'Check last send' }).click();
  await a.page.getByText('Original send: complete.').waitFor();
  await a.page.evaluate(() => { window.roomProofReplay = 'conflict'; });
  await a.page.getByRole('button', { name: 'Check last send' }).click();
  await a.page.getByText('Request refused. changed-operation').waitFor();
  assert.equal(records().filter(event => event.source === 'agent').length, 2);
  assert.equal(records().some(event => event.text === 'Changed original'), false);
  assert.equal(records().filter(event => event.text === 'How do people keep a shared record?' && event.who === a.id).length, 1);
  const duplicate = gates.get('Hold through duplicate startup');
  await post(a.page, 'Hold through duplicate startup', 'room', binding[1].id);
  await bounded(duplicate.reached.promise);
  await assert.rejects(() => startPrivateRoom(config), { code: 'EADDRINUSE' });
  duplicate.release.resolve();
  await a.page.getByText('Original send: complete.').waitFor();

  const revoked = gates.get('Hold through revocation');
  await post(b.page, 'Hold through revocation', 'room', binding[1].id);
  await bounded(revoked.reached.promise);
  const original = records().find(event => event.text === 'Hold through revocation').requestId;
  await room.revoke(b.id);
  revoked.release.resolve();
  await b.page.getByText('Your invitation was revoked.').waitFor();
  for (let attempt = 0; attempt < 100; attempt++) {
    if (db.prepare('SELECT state FROM operations WHERE member=? AND id=?').get(b.id, original)?.state === 'uncertain') break;
    if (attempt === 99) throw new Error('The revoked original remained pending.');
    await delay(20);
  }
  assert.equal(await bounded(revoked.completed.promise, 110000), true);
  assert.equal(records().some(event => event.source === 'agent' && event.requestId === original), false);
  await post(a.page, 'After the participant cutoff');
  await a.page.getByText('After the participant cutoff', { exact: false }).waitFor();
  assert.equal(await b.page.getByText('After the participant cutoff', { exact: false }).count(), 0);
  assert.deepEqual(records().find(event => event.text === 'After the participant cutoff').audience, [a.id]);
  db.close();
  db = undefined;
  await room.close();
  room = undefined;
  await a.page.getByText('Disconnected. Reconnect to resume this participant.').waitFor();
  room = await startPrivateRoom(config);
  db = new DatabaseSync(dbPath, { readOnly: true });
  await a.page.getByRole('button', { name: 'Reconnect' }).click();
  await a.page.getByText('Original send: recorded.').waitFor();
  await a.page.getByText('After the participant cutoff', { exact: false }).waitFor();
  assert.equal(records().filter(event => event.text === 'After the participant cutoff').length, 1);
  await room.close();
  room = undefined;
  const parallelStarts = await Promise.all([
    startPrivateRoom({ ...config, pagePort: 0, carrierPort: 0 }),
    startPrivateRoom({ ...config, pagePort: 0, carrierPort: 0 }),
  ]);
  try {
    const statuses = await Promise.all(parallelStarts.map(async host => {
      const response = await fetch(host.url);
      await response.text();
      return response.status;
    }));
    assert.deepEqual(statuses.sort(), [200, 503]);
  } finally {
    await Promise.all(parallelStarts.map(host => host.close()));
  }
  console.log(JSON.stringify({ route: 'direct', browser: 'Chromium', people: 2, agents: 2,
    runtime: alias, parallelRounds: 20, auditedRecords: records().length,
    checks: ['audience', 'reconnect', 'original-id', 'replay-conflict', 'revoke-in-flight', 'cold-host-reopen', 'duplicate-startup', 'parallel-owner-fence'] }));
} finally {
  for (const { release } of gates.values()) release.resolve();
  db?.close();
  if (forwarding) await new Promise(resolve => forwarding.close(resolve));
  for (const browser of browsers) await browser.close();
  await room?.close();
  for (const executor of executors) await new Promise(resolve => executor.close(resolve));
  if (provider.exitCode === null) {
    const exited = once(provider, 'exit');
    provider.kill('SIGTERM');
    await exited;
  }
  await rm(dir, { recursive: true, force: true });
  await rm(profile, { recursive: true, force: true });
}
