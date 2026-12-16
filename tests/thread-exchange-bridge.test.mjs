// The bridge hands selected chat, memory and workflow bytes to the page's review (T846).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import test from 'node:test';
import { objectIdentity, sealTransfer, selectThreads, selectMemory, selectResource } from '../vendor/private-exchange/index.mjs';
import * as browser from '../vendor/private-exchange/browser.mjs';
import { createPrivateTransferBridge, TRANSFER_BRIDGE_PATH } from '../scripts/private-transfer-bridge.mjs';
import { createThreadExchangeReview } from '../chat/encounters/thread-exchange-review.mjs';
import { readWorkflowResource } from '../vendor/authored-profiles/workflow-resource/index.mjs';
import { readFileSync } from 'node:fs';

const chat = id => ({ id, title: 'T' + id, systemPrompt: '', messages: [{ id: 'm', role: 'user', content: 'hi' }], createdAt: 1, updatedAt: 1 });
const history = { format: 'plc-history/1', threads: [chat('a'), chat('b')] };
const backup = { format: 'plc-backup/1', memory: { items: [{ text: 'likes tea' }] }, presets: [{ name: 'p1' }] };
const entries = [...selectThreads(history, ['a']), selectMemory(backup, { memory: [0], presets: ['p1'] }), selectResource('workflow', 'wf:1', readFileSync('vendor/authored-profiles/tests/fixtures/workflow-resource/accepted.json'))]
  .sort((a, b) => (a.id < b.id ? -1 : 1));
const grant = { sender: 'installation:source', recipient: 'recipient:r', epoch: 1, active: true, expiresAt: 5000, actions: ['send', 'receive'],
  resources: entries.map(e => ({ id: e.id, kind: e.kind, version: e.version, sourceSystem: e.source.system })) };

async function withBridge(state, run) {
  const bridge = createPrivateTransferBridge({ authority: async () => state, now: () => 1000 });
  const host = createServer(async (req, res) => { if (!await bridge.handle(req, res)) res.writeHead(404).end(); });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const origin = 'http://127.0.0.1:' + host.address().port;
  const call = (action, body, type = 'application/json') => fetch(origin + TRANSFER_BRIDGE_PATH + action, {
    method: 'POST', body: type === 'application/json' ? JSON.stringify(body ?? {}) : body,
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': type } });
  try { await run({ call }); } finally { await new Promise(r => host.close(r)); }
}

async function receive(call, packet, operationId) {
  const listing = await (await call('import', packet, 'application/octet-stream')).json();
  const out = [];
  for (const item of listing.items.filter(i => i.exchange)) {
    const bytes = new Uint8Array(await (await call('read', { operationId, id: item.id })).arrayBuffer());
    const object = await browser.objectIdentity(bytes);
    assert.equal(object.sha256, item.sha256, 'the page re-checks the digest the bridge verified');
    out.push({ id: item.id, kind: item.kind, bytes, object });
  }
  return { ok: true, entries: out };
}

test('selected chat, memory and workflow bytes cross the bridge and reach the review', async () => {
  const key = randomBytes(32);
  const { packet } = sealTransfer({ operationId: 'file:t', entries }, { grant, key, now: 1000 });
  await withBridge({ grant, key }, async ({ call }) => {
    const opened = await receive(call, packet, 'file:t');
    const log = [];
    const review = createThreadExchangeReview({ adapter: browser, local: () => ({}), newId: () => 'n', confirmReplace: async () => true, readWorkflow: readWorkflowResource,
      writers: { threads: { add: t => log.push('t ' + t.id) }, memory: { add: m => log.push('m ' + m.text) }, presets: { add: p => log.push('p ' + p.name) }, workflows: { add: r => log.push('w ' + r.id + ' ' + r.title) } } });
    const rows = review.open(opened);
    assert.deepEqual(rows.map(r => r.kind).sort(), ['history', 'memory', 'preset', 'workflow']);
    rows.forEach(r => review.decide(r.index, 'add'));
    await review.apply();
    assert.deepEqual(log.sort(), ['m likes tea', 'p p1', 't a', 'w wf:1 Review an edited note']);
  });
});

test('a newer or foreign history format refuses the whole transfer in the review', async () => {
  for (const format of ['plc-history/9', 'other/1']) {
    const bytes = Buffer.from(JSON.stringify({ format, threads: [chat('z')] }));
    const bad = [{ id: 'plc-thread:z', kind: 'history', version: '1', source: { system: 'plc:selected-thread', record: 'z', revision: 1 },
      change: { kind: 'put', previous: null }, object: objectIdentity(bytes), bytes, reference: null }];
    const g = { ...grant, resources: [{ id: 'plc-thread:z', kind: 'history', version: '1', sourceSystem: 'plc:selected-thread' }] };
    const key = randomBytes(32);
    const { packet } = sealTransfer({ operationId: 'file:bad', entries: bad }, { grant: g, key, now: 1000 });
    await withBridge({ grant: g, key }, async ({ call }) => {
      const opened = await receive(call, packet, 'file:bad');
      const review = createThreadExchangeReview({ adapter: browser, local: () => ({}), newId: () => 'n', writers: {}, confirmReplace: async () => true });
      assert.throws(() => review.open(opened), e => ['newer-format', 'unknown-format'].includes(e.code));
    });
  }
});

test('a tampered packet is refused by the bridge before the review sees anything', async () => {
  const key = randomBytes(32);
  const { packet } = sealTransfer({ operationId: 'file:x', entries }, { grant, key, now: 1000 });
  const tampered = JSON.parse(packet);
  tampered[2] = (tampered[2][0] === 'A' ? 'B' : 'A') + tampered[2].slice(1);
  await withBridge({ grant, key }, async ({ call }) => {
    assert.equal((await call('import', Buffer.from(JSON.stringify(tampered)), 'application/octet-stream')).status, 422);
  });
});

test('prepare seals only what the person chose and the grant covers; the result imports again', async () => {
  const key = randomBytes(32);
  const choice = { history, backup, threadIds: ['a'], memory: [0], presets: ['p1'], app: { version: 'x', commit: 'y' } };
  const body = Buffer.from(JSON.stringify(choice));
  await withBridge({ grant, key }, async ({ call }) => {
    const sealed = await call('prepare', body, 'application/octet-stream');
    assert.equal(sealed.status, 200);
    const packet = Buffer.from(await sealed.arrayBuffer());
    assert.ok(!packet.toString().includes('likes tea'), 'sealed, not readable by a relay');
    const opened = await receive(call, packet, (await (await call('inbox')).json()).operations[0]?.operationId ?? 'x').catch(() => null);
    assert.equal(opened, null, 'the operation is not held until imported');
    const listing = await (await call('import', packet, 'application/octet-stream')).json();
    assert.deepEqual(listing.items.map(i => i.kind).sort(), ['history', 'memory']);
    const chosen = await call('prepare', Buffer.from(JSON.stringify({ ...choice, threadIds: ['b'] })), 'application/octet-stream');
    assert.equal(chosen.status, 422, 'chat b is not covered by the grant');
    assert.equal((await call('prepare', Buffer.from(JSON.stringify({ history, threadIds: [] })), 'application/octet-stream')).status, 422);
    assert.equal((await call('prepare', Buffer.from('{"history":{"format":"plc-history/9","threads":[]},"threadIds":["a"]}'), 'application/octet-stream')).status, 422, 'newer format refused');
  });
});
