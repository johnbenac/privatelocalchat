import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import test from 'node:test';
import { objectIdentity, sealTransfer, sendDirectTransfer } from '../vendor/private-exchange/index.mjs';
import { createPrivateTransferBridge, TRANSFER_BRIDGE_PATH } from '../scripts/private-transfer-bridge.mjs';

const report = await readFile(new URL('../vendor/private-exchange/fixtures/report-v1.json', import.meta.url));
const parsed = JSON.parse(report);
const note = Buffer.from(JSON.stringify({ kind: 'selected-memory-note', text: 'synthetic' }));
const entry = (id, kind, bytes, system) => ({
  id, kind, version: '1', source: { system, record: id, revision: 1 },
  change: { kind: 'put', previous: null }, object: objectIdentity(bytes), bytes, reference: null,
});
const entries = [entry(parsed.id, 'selected-report', report, parsed.source.system), entry('zz:note', 'memory', note, 'workspace:source')]
  .sort((a, b) => (a.id < b.id ? -1 : 1));
const baseGrant = {
  sender: 'installation:source', recipient: parsed.audience[0], epoch: 1, active: true, expiresAt: 5000,
  actions: ['send', 'receive'],
  resources: entries.map(e => ({ id: e.id, kind: e.kind, version: e.version, sourceSystem: e.source.system })),
};

async function withBridge(state, run) {
  const bridge = createPrivateTransferBridge({ authority: async () => state.on === false ? null : state, now: () => state.now ?? 1000 });
  const host = createServer(async (req, res) => {
    if (req.url.startsWith('/v1/')) {
      const request = new Request('http://127.0.0.1' + req.url, { method: req.method, headers: req.headers, body: Readable.toWeb(req), duplex: 'half' });
      const response = await bridge.direct(request);
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } else if (!await bridge.handle(req, res)) res.writeHead(404).end();
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const origin = 'http://127.0.0.1:' + host.address().port;
  const call = (action, body, type = 'application/json') => fetch(origin + TRANSFER_BRIDGE_PATH + action, {
    method: 'POST', body: type === 'application/json' ? JSON.stringify(body ?? {}) : body,
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': type },
  });
  try { await run({ call, origin }); } finally { await new Promise(resolve => host.close(resolve)); }
}

test('a sealed file is verified, listed with what is not a report, and the report bytes read exactly', async () => {
  const key = randomBytes(32);
  const state = { grant: baseGrant, key, bearer: randomBytes(32).toString('base64url') };
  const { packet } = sealTransfer({ operationId: 'file:one', entries }, { grant: baseGrant, key, now: 1000 });
  await withBridge(state, async ({ call }) => {
    assert.deepEqual(await (await call('profile')).json(), { recipient: parsed.audience[0], sender: 'installation:source', epoch: 1, sourceSystem: parsed.source.system });
    const imported = await call('import', packet, 'application/octet-stream');
    assert.equal(imported.status, 200);
    const listing = await imported.json();
    assert.equal(listing.operationId, 'file:one');
    assert.deepEqual(listing.items.map(i => [i.kind, i.usable]).sort(), [['memory', false], ['selected-report', true]]);
    assert.equal(listing.items.find(i => !i.usable).exchange, true, 'a selected memory entry goes to the review, never as a report');
    const bytes = await call('read', { operationId: 'file:one', id: parsed.id });
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), report);
    assert.equal((await call('read', { operationId: 'file:one', id: 'zz:none' })).status, 404, 'an unknown id is not readable');
    assert.equal((await (await call('inbox')).json()).operations.length, 1);
    await call('discard', { operationId: 'file:one' });
    assert.equal((await (await call('inbox')).json()).operations.length, 0);
  });
});

test('every refusal looks the same: wrong key, wrong recipient, old epoch, expiry, tamper', async () => {
  const key = randomBytes(32);
  const { packet } = sealTransfer({ operationId: 'file:two', entries }, { grant: baseGrant, key, now: 1000 });
  const tampered = JSON.parse(packet);
  tampered[2] = (tampered[2][0] === 'A' ? 'B' : 'A') + tampered[2].slice(1);
  const cases = [
    [{ grant: baseGrant, key: randomBytes(32) }, packet],
    [{ grant: { ...baseGrant, recipient: 'other' }, key }, packet],
    [{ grant: { ...baseGrant, epoch: 2 }, key }, packet],
    [{ grant: baseGrant, key, now: 5000 }, packet],
    [{ grant: baseGrant, key }, Buffer.from(JSON.stringify(tampered))],
  ];
  for (const [state, bytes] of cases) {
    await withBridge(state, async ({ call }) => {
      const response = await call('import', bytes, 'application/octet-stream');
      assert.equal(response.status, 422);
      assert.deepEqual(await response.json(), { code: 'transfer-refused' });
    });
  }
});

test('a relay that holds only sealed bytes learns nothing and cannot import', async () => {
  const key = randomBytes(32);
  const { packet } = sealTransfer({ operationId: 'file:relay', entries }, { grant: baseGrant, key, now: 1000 });
  assert.ok(!packet.toString().includes(parsed.id));
  assert.ok(!packet.toString().includes('synthetic'));
  await withBridge({ grant: baseGrant, key: randomBytes(32) }, async ({ call }) => {
    assert.equal((await call('import', packet, 'application/octet-stream')).status, 422);
  });
});

test('the direct endpoint accepts only the configured bearer and the page can then read the report', async () => {
  const key = randomBytes(32);
  const bearer = randomBytes(32).toString('base64url');
  const state = { grant: baseGrant, key, bearer };
  const { packet } = sealTransfer({ operationId: 'direct:one', entries }, { grant: baseGrant, key, now: 1000 });
  await withBridge(state, async ({ call, origin }) => {
    const wrong = await sendDirectTransfer(origin, packet, { bearer: randomBytes(32).toString('base64url') });
    assert.equal(wrong.status, 404);
    assert.equal((await (await call('inbox')).json()).operations.length, 0);
    const ok = await sendDirectTransfer(origin, packet, { bearer });
    assert.deepEqual(await ok.json(), { ok: true, kind: 'transfer-verified', operationId: 'direct:one' });
    assert.equal((await (await call('inbox')).json()).operations[0].operationId, 'direct:one');
    const bytes = await call('read', { operationId: 'direct:one', id: parsed.id });
    assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), report);
  });
});

test('revoking the grant removes what was held and stops reading', async () => {
  const key = randomBytes(32);
  const state = { grant: baseGrant, key };
  const { packet } = sealTransfer({ operationId: 'file:revoke', entries }, { grant: baseGrant, key, now: 1000 });
  await withBridge(state, async ({ call }) => {
    assert.equal((await call('import', packet, 'application/octet-stream')).status, 200);
    state.grant = { ...baseGrant, active: false };
    assert.equal((await call('read', { operationId: 'file:revoke', id: parsed.id })).status, 404);
    assert.deepEqual((await (await call('inbox')).json()).operations, []);
  });
});

test('a repeated operation id with the same bytes is idempotent and with different bytes is refused', async () => {
  const key = randomBytes(32);
  const first = sealTransfer({ operationId: 'file:same', entries }, { grant: baseGrant, key, now: 1000 }).packet;
  const again = sealTransfer({ operationId: 'file:same', entries }, { grant: baseGrant, key, now: 1000 }).packet;
  const different = sealTransfer({ operationId: 'file:same', entries: [entries[0]] }, { grant: { ...baseGrant, resources: baseGrant.resources.filter(r => r.id === entries[0].id) }, key, now: 1000 }).packet;
  await withBridge({ grant: baseGrant, key }, async ({ call }) => {
    assert.equal((await call('import', first, 'application/octet-stream')).status, 200);
    assert.equal((await call('import', again, 'application/octet-stream')).status, 200);
    assert.equal((await call('import', different, 'application/octet-stream')).status, 409);
    assert.equal((await (await call('inbox')).json()).operations.length, 1);
  });
});

test('requests need the exact local origin, JSON or octet stream, and no credentials', async () => {
  await withBridge({ grant: baseGrant, key: randomBytes(32) }, async ({ origin }) => {
    const bare = await fetch(origin + TRANSFER_BRIDGE_PATH + 'inbox', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    assert.equal(bare.status, 403);
    const headers = { Origin: origin, 'Sec-Fetch-Site': 'same-origin' };
    const wrongType = await fetch(origin + TRANSFER_BRIDGE_PATH + 'inbox', { method: 'POST', body: '{}', headers: { ...headers, 'Content-Type': 'text/plain' } });
    assert.equal(wrongType.status, 400);
    const withAuth = await fetch(origin + TRANSFER_BRIDGE_PATH + 'inbox', { method: 'POST', body: '{}', headers: { ...headers, 'Content-Type': 'application/json', Authorization: 'Bearer x' } });
    assert.equal(withAuth.status, 400);
    const extra = await fetch(origin + TRANSFER_BRIDGE_PATH + 'read', { method: 'POST', body: '{"operationId":"a","id":"b","x":"c"}', headers: { ...headers, 'Content-Type': 'application/json' } });
    assert.equal(extra.status, 400);
    const unknown = await fetch(origin + TRANSFER_BRIDGE_PATH + 'nope', { method: 'POST', body: '{}', headers: { ...headers, 'Content-Type': 'application/json' } });
    assert.equal(unknown.status, 404);
  });
});
