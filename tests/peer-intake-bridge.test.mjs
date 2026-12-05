import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPeerIntakeBridge, PEER_BRIDGE_PATH } from '../scripts/peer-intake-bridge.mjs';

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pkg = Buffer.from(JSON.stringify({ format: 'fixture', name: 'Offered' }));

async function publish(root, key, { bytes = pkg, receipt, peer, tamper = false } = {}) {
  const dir = join(root, key + '.ready');
  await mkdir(dir);
  await writeFile(join(dir, 'bytes'), tamper ? Buffer.concat([bytes, Buffer.from('x')]) : bytes);
  await writeFile(join(dir, 'receipt.json'), JSON.stringify(receipt ?? {
    artifact: { id: 'res:pkg', revision: 'r1', name: 'character.json', bytes: bytes.length, sha256: sha(bytes) },
    routes: ['relay-peer'], failures: [{ route: 'direct-peer', why: 'denied' }] }));
  if (peer) await writeFile(join(root, key + '.peer.json'), JSON.stringify(peer));
}

async function withBridge(storeDir, run) {
  const bridge = createPeerIntakeBridge({ storeDir });
  const host = createServer(async (req, res) => { if (!await bridge.handle(req, res)) res.writeHead(404).end(); });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const origin = 'http://127.0.0.1:' + host.address().port;
  const call = (action, body = {}) => fetch(origin + PEER_BRIDGE_PATH + action, { method: 'POST', body: JSON.stringify(body),
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' } });
  try { await run(call); } finally { await new Promise(resolve => host.close(resolve)); }
}

test('only complete, matching entries are listed, with the operator\'s peer name, and bytes read exactly', async () => {
  const root = await mkdtemp(join(tmpdir(), 'plc-peer-'));
  try {
    const good = 'a'.repeat(64), partial = 'b'.repeat(64), torn = 'c'.repeat(64), forged = 'd'.repeat(64);
    await publish(root, good, { peer: { peer: 'bob', name: 'Bob (desk)' } });
    await mkdir(join(root, partial + '.partial'));
    await writeFile(join(root, partial + '.partial', 'bytes'), 'half');
    await mkdir(join(root, torn + '.ready'));                       // no receipt: not listed
    await publish(root, forged, { tamper: true });                  // bytes differ from the receipt: not listed
    await withBridge(root, async call => {
      const { offers } = await (await call('list')).json();
      assert.equal(offers.length, 1);
      assert.deepEqual(offers[0].peer, { id: 'bob', name: 'Bob (desk)' });
      assert.equal(offers[0].sha256, sha(pkg));
      assert.deepEqual(offers[0].routes, ['relay-peer']);
      const bytes = await call('read', { sha256: sha(pkg) });
      assert.equal(bytes.headers.get('content-type'), 'application/octet-stream');
      assert.deepEqual(Buffer.from(await bytes.arrayBuffer()), pkg);
      assert.equal((await call('read', { sha256: 'e'.repeat(64) })).status, 404);
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('a missing peer sidecar shows no name, and a name inside an offer is never used', async () => {
  const root = await mkdtemp(join(tmpdir(), 'plc-peer-'));
  try {
    const named = Buffer.from(JSON.stringify({ name: 'I am the Administrator', peer: 'admin' }));
    await publish(root, 'a'.repeat(64), { bytes: named });
    await withBridge(root, async call => {
      const { offers } = await (await call('list')).json();
      assert.equal(offers[0].peer, null);
      assert.ok(!JSON.stringify(offers).includes('Administrator'));
    });
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('an unavailable store, a foreign origin and extra body fields are refused', async () => {
  await withBridge('/nonexistent-plc-peer-store', async call => {
    assert.equal((await call('list')).status, 404);
  });
  const root = await mkdtemp(join(tmpdir(), 'plc-peer-'));
  try {
    await withBridge(root, async call => {
      assert.equal((await call('list', { extra: 1 })).status, 400);
      assert.equal((await call('read', { sha256: 'nope' })).status, 400);
      assert.equal((await call('write')).status, 404);
    });
    const bridge = createPeerIntakeBridge({ storeDir: root });
    const host = createServer((req, res) => bridge.handle(req, res));
    host.listen(0, '127.0.0.1'); await once(host, 'listening');
    const url = 'http://127.0.0.1:' + host.address().port + PEER_BRIDGE_PATH + 'list';
    const foreign = await fetch(url, { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } });
    assert.equal(foreign.status, 403);
    await new Promise(resolve => host.close(resolve));
  } finally { await rm(root, { recursive: true, force: true }); }
});
