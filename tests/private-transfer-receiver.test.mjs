import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { Readable } from 'node:stream';
import test from 'node:test';
import { objectIdentity, sealTransfer, sendDirectTransfer } from '../vendor/private-exchange/index.mjs';
import { createPrivateTransferBridge } from '../scripts/private-transfer-bridge.mjs';
import { createBrowserPrivateTransfer } from '../chat/encounters/private-transfer-browser.mjs';
import { createPrivateTransferReceiver } from '../chat/encounters/private-transfer-receiver.mjs';
import { createPrivateTransferStore } from '../chat/encounters/private-transfer-store.mjs';
import { encodeSelectedReport, FORMAT } from '../chat/encounters/selected-report-wire.mjs';
import { personId, digestOf } from '../chat/encounters/records.mjs';
import { fakeLocks, memStorage, openTab, thread } from './helpers/encounters-env.mjs';

const localThread = 'transfer-flow-chat';
const receiverId = personId(localThread);
const sender = 'installation:source';
const recipient = 'recipient:fixture';
const sourceSystem = 'source:fixture';
const source = { system: sourceSystem, encounter: 'source:encounter', revision: 'source:revision' };

async function artifact({ revision = 1, previous = null, text = 'first words' } = {}) {
  const report = { format: FORMAT, id: 'report:flow', revision, previous, source, audience: [recipient],
    participants: [{ id: recipient, kind: 'human', standing: 'asserted', individualId: null }],
    events: [{ id: 'event:flow', occ: { source: sourceSystem, id: 'occurrence:flow', digest: digestOf(text) },
      speaker: recipient, audience: [recipient], sourceAudience: 'list', standing: 'reported', expression: 'external',
      modality: 'text', outcome: 'received', content: { text, digest: digestOf(text) }, clock: { domain: 'fixture', position: 1 },
      corrects: null, supersedes: null, derivedFrom: [], causes: [] }], omissions: [] };
  return encodeSelectedReport(report, { recipient });
}
const digestIn = bytes => JSON.parse(new TextDecoder().decode(bytes)).integrity.digest;
const entry = (bytes, revision, previous) => ({
  id: 'report:flow', kind: 'selected-report', version: '1', source: { system: sourceSystem, record: 'report:flow', revision },
  change: { kind: bytes === null ? 'tombstone' : revision === 1 ? 'put' : 'correct', previous },
  object: bytes === null ? null : objectIdentity(bytes), bytes, reference: null,
});
const grant = { sender, recipient, epoch: 1, active: true, expiresAt: 10_000, actions: ['send', 'receive'],
  resources: [{ id: 'report:flow', kind: 'selected-report', version: '1', sourceSystem }] };

async function world() {
  const key = randomBytes(32), bearer = randomBytes(32).toString('base64url');
  const bridge = createPrivateTransferBridge({ authority: async () => ({ grant, key, bearer }), now: () => 1000 });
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
  const fetchImpl = (path, init) => fetch(origin + path, { ...init, headers: { ...init.headers, Origin: origin, 'Sec-Fetch-Site': 'same-origin' } });
  const storage = memStorage(), locks = fakeLocks();
  const tab = openTab({ storage, locks });
  tab.threads.push(thread(localThread));
  await tab.save();
  const remote = createBrowserPrivateTransfer({ fetchImpl });
  const store = createPrivateTransferStore({ mutateLedger: tab.commit.mutateLedger, snapshot: tab.store.read,
    thread: localThread, receiver: receiverId, scope: { sender, recipient, epoch: 1 }, sourceSystem, guard: () => true });
  const receiver = createPrivateTransferReceiver({ bridge: remote, store, recipient });
  const seal = (operationId, bytes, revision, previous) =>
    sealTransfer({ operationId, entries: [entry(bytes, revision, previous)] }, { grant, key, now: 1000 }).packet;
  return { remote, store, receiver, seal, origin, bearer, close: () => new Promise(resolve => host.close(resolve)) };
}

test('file, correction and withdrawal arrive, are decided by the person, and nothing is decided for them', async () => {
  const w = await world();
  try {
    const first = await artifact();
    assert.equal((await w.receiver.preview()).kind, 'empty');
    await w.remote.importFile(w.seal('file:1', first, 1, null));
    const review = await w.receiver.preview();
    assert.equal(review.kind, 'review');
    assert.equal(review.report.events[0].content.text, 'first words');
    assert.equal(w.store.visible().result.reports.length, 0, 'preview changes nothing');
    const accepted = await w.receiver.decide(review, 'accepted');
    assert.equal(accepted.decision, 'accepted');
    assert.equal(accepted.reports.length, 1);
    assert.equal((await w.receiver.preview()).kind, 'empty');
    assert.deepEqual((await w.remote.inbox()).operations, [], 'a fully decided operation is released');

    const fix = await artifact({ revision: 2, previous: digestIn(first), text: 'corrected words' });
    await w.remote.importFile(w.seal('file:2', fix, 2, digestIn(first)));
    const corrected = await w.receiver.decide(await w.receiver.preview(), 'accepted');
    assert.equal(corrected.reports[0].report.events[0].content.text, 'corrected words');

    await w.remote.importFile(w.seal('file:3', null, 3, digestIn(fix)));
    const gone = await w.receiver.preview();
    assert.equal(gone.unavailable, true);
    await assert.rejects(() => w.receiver.decide(gone, 'accepted'), { code: 'invalid-decision' });
    assert.equal((await w.receiver.decide(gone, 'withdrawn')).reports.length, 0);
  } finally { await w.close(); }
});

test('a report that arrives at the private endpoint is held for review and can be refused', async () => {
  const w = await world();
  try {
    const first = await artifact();
    assert.equal((await sendDirectTransfer(w.origin, w.seal('direct:1', first, 1, null), { bearer: w.bearer })).status, 200);
    const review = await w.receiver.preview();
    assert.equal(review.operationId, 'direct:1');
    const refused = await w.receiver.decide(review, 'refused');
    assert.equal(refused.reports.length, 0);
    assert.equal(refused.operations[0].decision, 'refused');
  } finally { await w.close(); }
});

test('two previews racing do not both run, and a decision cannot be replayed from an old review', async () => {
  const w = await world();
  try {
    await w.remote.importFile(w.seal('file:1', await artifact(), 1, null));
    const [a, b] = await Promise.allSettled([w.receiver.preview(), w.receiver.preview()]);
    assert.equal([a, b].filter(r => r.status === 'rejected' && r.reason.code === 'receiver-busy').length, 1);
    const review = [a, b].find(r => r.status === 'fulfilled').value;
    await w.receiver.decide(review, 'accepted');
    await assert.rejects(() => w.receiver.decide(review, 'accepted'), { code: 'invalid-decision' });
  } finally { await w.close(); }
});
