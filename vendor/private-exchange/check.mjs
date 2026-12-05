// Self-contained check for the private-exchange package. Run:
//   node --test check.mjs     (from the package root; Node >= 22)
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {Readable} from 'node:stream';
import test from 'node:test';
import {
  MAX_PACKET_BYTES, MEDIA_TYPE, objectIdentity, openTransfer, receiveDirectTransfer,
  sealTransfer, sendDirectTransfer, transferStillAuthorized,
} from './index.mjs';

const report = await readFile(new URL('./fixtures/report-v1.json', import.meta.url));
const parsed = JSON.parse(report);
const memory = Buffer.from(JSON.stringify({kind: 'selected-memory-note', source: 'test', text: 'One synthetic note.'}));
const item = (id, kind, bytes, system) => ({
  id, kind, version: '1', source: {system, record: id, revision: 1},
  change: {kind: 'put', previous: null}, object: objectIdentity(bytes), bytes, reference: null,
});
const entries = [
  item(parsed.id, 'selected-report', report, parsed.source.system),
  item('zz:memory', 'memory', memory, 'workspace:source'),
].sort((a, b) => a.id < b.id ? -1 : 1);
const grant = {
  sender: 'installation:source', recipient: parsed.audience[0], epoch: 1, active: true,
  expiresAt: 2000, actions: ['send', 'receive'],
  resources: entries.map(e => ({id: e.id, kind: e.kind, version: e.version, sourceSystem: e.source.system})),
};

test('sealed file round trip, then refusal of every changed input', async () => {
  const key = randomBytes(32);
  const sealed = sealTransfer({operationId: 'file:one', entries}, {grant, key, now: 1000});
  assert.equal(sealed.kind, 'sealed-transfer');
  assert.ok(!Buffer.from(sealed.packet).toString().includes('One synthetic note'));
  const opened = await openTransfer(sealed.packet, {grant, key, now: 1001});
  assert.equal(opened.kind, 'verified-transfer');
  assert.deepEqual(opened.entries, entries);
  const refused = async (g, k, now) => (await openTransfer(sealed.packet, {grant: g, key: k, now})).ok;
  assert.equal(await refused({...grant, recipient: 'someone-else'}, key, 1001), false);
  assert.equal(await refused({...grant, epoch: 2}, key, 1001), false);
  assert.equal(await refused({...grant, active: false}, key, 1001), false);
  assert.equal(await refused(grant, key, grant.expiresAt), false);
  assert.equal(await refused(grant, randomBytes(32), 1001), false);
  const tampered = JSON.parse(sealed.packet);
  tampered[2] = (tampered[2][0] === 'A' ? 'B' : 'A') + tampered[2].slice(1);
  assert.equal((await openTransfer(Buffer.from(JSON.stringify(tampered)), {grant, key, now: 1001})).code, 'invalid-packet');
  assert.equal((await openTransfer(new Uint8Array(MAX_PACKET_BYTES + 1), {grant, key, now: 1001})).code, 'invalid-packet');
  assert.equal(sealTransfer({operationId: 'file:bad', entries: [{...entries[0], bytes: Buffer.from('altered')}]},
    {grant, key, now: 1000}).code, 'artifact-integrity');
  assert.equal(transferStillAuthorized(opened, grant, 1001), true);
  assert.equal(transferStillAuthorized(opened, {...grant, active: false}, 1001), false);
});

test('direct endpoint acknowledges exact bytes only and refuses revoked authority', async () => {
  const key = randomBytes(32);
  const bearer = randomBytes(32).toString('base64url');
  let current = grant;
  const arrivals = [];
  const handler = {
    authorize: async request => request.headers.get('Authorization') === 'Bearer ' + bearer
      ? {grant: current, key} : null,
    now: () => 1000,
    onVerified: opened => arrivals.push(opened),
  };
  const server = createServer(async (req, res) => {
    const request = new Request('http://127.0.0.1' + req.url, {method: req.method, headers: req.headers,
      body: Readable.toWeb(req), duplex: 'half'});
    const response = await receiveDirectTransfer(request, handler);
    res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
  });
  server.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const sealed = sealTransfer({operationId: 'direct:one', entries}, {grant, key, now: 999});
    const ok = await sendDirectTransfer(origin, sealed.packet, {bearer});
    assert.deepEqual(await ok.json(), {ok: true, kind: 'transfer-verified', operationId: 'direct:one'});
    assert.deepEqual(arrivals[0].entries, entries);
    const wrong = randomBytes(32).toString('base64url');
    assert.equal((await sendDirectTransfer(origin, sealed.packet, {bearer: wrong})).status, 404);
    current = {...grant, active: false};
    assert.equal((await sendDirectTransfer(origin, sealed.packet, {bearer})).status, 404);
    assert.equal(arrivals.length, 1);
    assert.equal(MEDIA_TYPE, 'application/vnd.cosmoshot.private-resource-exchange+json');
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
});

test('thread adapter: select, seal, open, preview and apply; browser entry has the same rows', async () => {
  const {selectResource, previewTransfer, applyDecisions} = await import('./index.mjs');
  const browser = await import('./browser.mjs');
  const wf = selectResource('workflow', 'plc-workflow:demo', Buffer.from('{"steps":[]}'));
  const g = {sender: 'installation:source', recipient: 'person:two', epoch: 1, active: true, expiresAt: 2000,
    actions: ['send', 'receive'], resources: [{id: wf.id, kind: wf.kind, version: wf.version, sourceSystem: wf.source.system}]};
  const key = randomBytes(32);
  const sealed = sealTransfer({operationId: 'thread:one', entries: [wf]}, {grant: g, key, now: 1000});
  const opened = await openTransfer(sealed.packet, {grant: g, key, now: 1001});
  const a = previewTransfer(opened, {});
  assert.deepEqual(a.rows.map(r => [r.kind, r.status, r.options]), [['workflow', 'new', ['add', 'skip']]]);
  assert.deepEqual(browser.previewTransfer(opened, {}), a);
  assert.deepEqual(applyDecisions(a, {0: 'add'}, {}).workflows.map(r => r.id), [wf.id]);
  assert.deepEqual(await browser.objectIdentity(wf.bytes), objectIdentity(wf.bytes));
});
