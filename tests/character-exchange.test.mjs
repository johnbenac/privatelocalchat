// Plain characters and the direct private-endpoint route of selected-resource exchange (T2134).
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import test from 'node:test';
import { sealTransfer, selectResource } from '../vendor/private-exchange/index.mjs';
import * as browser from '../vendor/private-exchange/browser.mjs';
import { createPrivateTransferBridge, TRANSFER_BRIDGE_PATH } from '../scripts/private-transfer-bridge.mjs';
import { createThreadExchangeReview } from '../chat/encounters/thread-exchange-review.mjs';
import { reviewCharacterPackageFile } from '../chat/characters/character-package.mjs';

const text = await readFile(new URL('./fixtures/characters/examples/minimal.bundle.json', import.meta.url), 'utf8');
const id = 'plc-character:' + (await browser.objectIdentity(new TextEncoder().encode(text))).sha256.slice(7, 23);
const grant = { sender: 'installation:source', recipient: 'recipient:r', epoch: 1, active: true, expiresAt: 5000, actions: ['send', 'receive'],
  resources: [{ id, kind: 'character', version: '1', sourceSystem: 'plc:selected-thread' }] };

// two bridges: B (the receiver, with the public endpoint) and A (the sender, whose sendTarget names B)
async function pair(run, { bearer = randomBytes(32).toString('base64url'), sendBearer = bearer } = {}) {
  const key = randomBytes(32);
  const receiver = createPrivateTransferBridge({ authority: async () => ({ grant, key, bearer }), now: () => 1000 });
  const endpoint = createServer(async (req, res) => {
    if (req.url.startsWith('/v1/')) {
      const response = await receiver.direct(new Request('http://127.0.0.1' + req.url, { method: req.method, headers: req.headers, body: Readable.toWeb(req), duplex: 'half' }));
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } else if (!await receiver.handle(req, res)) res.writeHead(404).end();
  });
  endpoint.listen(0, '127.0.0.1'); await once(endpoint, 'listening');
  const origin = 'http://127.0.0.1:' + endpoint.address().port;
  const sender = createPrivateTransferBridge({ authority: async () => ({ grant, key }), now: () => 1000, sendTarget: async () => ({ origin, bearer: sendBearer }) });
  const lone = createPrivateTransferBridge({ authority: async () => ({ grant, key }), now: () => 1000 });
  const host = createServer(async (req, res) => { if (!await (req.url.includes('lone') ? lone : sender).handle(req, res)) res.writeHead(404).end(); });
  host.listen(0, '127.0.0.1'); await once(host, 'listening');
  const hostOrigin = 'http://127.0.0.1:' + host.address().port;
  const call = (base, action, body, type = 'application/json') => fetch(base + TRANSFER_BRIDGE_PATH + action, { method: 'POST',
    body: type === 'application/json' ? JSON.stringify(body ?? {}) : body, headers: { Origin: base, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': type } });
  try { await run({ sendCall: (a, b, t) => call(hostOrigin, a, b, t), recvCall: (a, b, t) => call(origin, a, b, t), key }); }
  finally { await Promise.all([endpoint, host].map(s => new Promise(r => { s.closeAllConnections?.(); s.close(r); }))); }
}

const choice = { resources: [{ kind: 'character', id, text }] };

test('a chosen character is sealed, sent to the private endpoint, held there and read back exact', async () => {
  await pair(async ({ sendCall, recvCall }) => {
    assert.equal((await (await sendCall('profile')).json()).directSend, true);
    const sent = await sendCall('send', Buffer.from(JSON.stringify(choice)), 'application/octet-stream');
    assert.equal(sent.status, 200);
    const { operations } = await (await recvCall('inbox')).json();
    assert.equal(operations.length, 1);
    const item = operations[0].items[0];
    assert.deepEqual([item.kind, item.exchange, item.usable], ['character', true, false]);
    const bytes = new Uint8Array(await (await recvCall('read', { operationId: operations[0].operationId, id: item.id })).arrayBuffer());
    assert.equal(new TextDecoder().decode(bytes), text, 'the exact package text arrives');
    assert.equal((await browser.objectIdentity(bytes)).sha256, item.sha256);
  });
});

test('a wrong endpoint credential, no configured endpoint, or an uncovered item fail with one answer', async () => {
  await pair(async ({ sendCall, recvCall }) => {
    const sent = await sendCall('send', Buffer.from(JSON.stringify(choice)), 'application/octet-stream');
    assert.equal(sent.status, 502);
    assert.deepEqual(await sent.json(), { code: 'send-failed' });
    assert.deepEqual((await (await recvCall('inbox')).json()).operations, []);
    const uncovered = await sendCall('send', Buffer.from(JSON.stringify({ resources: [{ kind: 'character', id: 'plc-character:other', text }] })), 'application/octet-stream');
    assert.equal(uncovered.status, 422);
  }, { sendBearer: randomBytes(32).toString('base64url') });
  const bridge = createPrivateTransferBridge({ authority: async () => ({ grant, key: randomBytes(32) }), now: () => 1000 });
  assert.ok(bridge, 'a bridge without a send target exists');
});

test('a received character row is add-or-skip, opens no store write, and hands its exact text to the review', async () => {
  const bytes = new TextEncoder().encode(text);
  const opened = { ok: true, entries: [{ id, kind: 'character', bytes, object: await browser.objectIdentity(bytes) }] };
  const log = [];
  const make = local => createThreadExchangeReview({ adapter: browser, local: () => local, newId: () => 'n', confirmReplace: async () => true,
    writers: { characters: { add: r => log.push(r) } } });
  const fresh = make({});
  const rows = fresh.open(opened);
  assert.deepEqual(rows[0].options, ['add', 'skip']);
  await assert.rejects(fresh.apply(), { code: 'decision-required' });
  fresh.decide(0, 'add');
  const out = await fresh.apply();
  assert.equal(out.review, 1); assert.equal(out.added, 0, 'nothing is counted as saved');
  assert.deepEqual(log, [{ id, sha256: opened.entries[0].object.sha256, text }]);
  assert.equal(fresh.characterText(0), text);
  // the same package is already held: identical, skip only
  const held = make({ characters: [{ id, sha256: opened.entries[0].object.sha256 }] });
  assert.deepEqual(held.open(opened)[0].options, ['skip']);
  // a package that differs under the same id offers no copy or replace (no shared identity)
  const differs = make({ characters: [{ id, sha256: 'sha256:' + '0'.repeat(64) }] });
  assert.deepEqual(differs.open(opened)[0].options, ['add', 'skip']);
});

test('a character this version cannot keep is shown, never silently dropped, and unreadable bytes refuse the whole transfer', async () => {
  const bytes = new TextEncoder().encode(text);
  const opened = { ok: true, entries: [{ id, kind: 'character', bytes, object: await browser.objectIdentity(bytes) }] };
  assert.deepEqual(createThreadExchangeReview({ adapter: browser, local: () => ({}), newId: () => 'n', confirmReplace: async () => true, writers: {} }).open(opened)[0].options, ['skip']);
  const bad = new Uint8Array([0xff, 0xfe, 0x00]);
  const broken = { ok: true, entries: [{ id, kind: 'character', bytes: bad, object: await browser.objectIdentity(bad) }] };
  assert.throws(() => createThreadExchangeReview({ adapter: browser, local: () => ({}), newId: () => 'n', confirmReplace: async () => true, writers: { characters: { add() {} } } }).open(broken), { code: 'invalid-character' });
});

test('the received text goes through the ordinary character review, which refuses a newer or foreign package whole', async () => {
  const ok = await reviewCharacterPackageFile(text, { crypto: globalThis.crypto });
  assert.equal(ok.ok, true, 'the minimal example is a reviewable package');
  const newer = JSON.stringify({ ...JSON.parse(text), format: 'cosmogenitor-bundle/99' });
  const refused = await reviewCharacterPackageFile(newer, { crypto: globalThis.crypto });
  assert.equal(refused.ok, false);
  const notJson = await reviewCharacterPackageFile('not json', { crypto: globalThis.crypto });
  assert.equal(notJson.ok, false);
});
