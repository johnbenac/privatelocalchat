import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createExperienceExchangeBridge, EXPERIENCE_BRIDGE_PATH } from '../scripts/experience-exchange-bridge.mjs';

async function withBridge(client, run, profile) {
  const bridge = createExperienceExchangeBridge(client, profile);
  const host = createServer(async (req, res) => {
    if (!await bridge(req, res)) res.writeHead(404).end();
  });
  host.listen(0, '127.0.0.1');
  await once(host, 'listening');
  const origin = 'http://127.0.0.1:' + host.address().port;
  const request = (action, body = {}, headers = {}) => fetch(origin + EXPERIENCE_BRIDGE_PATH + action, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', ...headers },
  });
  try {
    await run(request);
  } finally {
    await new Promise(resolve => host.close(resolve));
  }
}

const pair = { entry: { id: 'entry' }, receipt: { fingerprint: 'sample' } };

test('bridge preserves bytes and binds accepted decisions to native verification', async () => {
  const verified = {};
  const bytes = new Uint8Array([0, 10, 128, 255]);
  const calls = [];
  const client = {
    async read(readPair) {
      assert.deepEqual(readPair, pair);
      calls.push('read');
      return { bytes, verified, report: { hiddenBridgeProof: true } };
    },
    async admit(admitPair, options) {
      assert.deepEqual(admitPair, pair);
      assert.equal(options.verified, verified);
      calls.push('admit');
      return { decision: options.decision };
    },
  };
  await withBridge(client, async request => {
    const decision = { ...pair, decision: 'accepted' };
    const missing = await request('admit', decision);
    assert.equal(missing.status, 409);
    assert.deepEqual(await missing.json(), { code: 'artifact-unverified' });

    const forged = await request('admit', { ...decision, bytesVerified: 'sample' });
    assert.equal(forged.status, 400);
    await forged.text();

    const artifact = await request('read', pair);
    assert.equal(artifact.headers.get('Content-Type'), 'application/octet-stream');
    assert.equal(artifact.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(new Uint8Array(await artifact.arrayBuffer()), bytes);

    const admitted = await request('admit', decision);
    assert.equal(admitted.status, 200);
    assert.deepEqual(await admitted.json(), { decision: 'accepted' });
    assert.deepEqual(calls, ['read', 'admit']);
  });
});

test('bridge refuses foreign origins, ambient credentials and publisher routes before upstream dispatch', async () => {
  await withBridge({
    open() { throw new Error('No dispatch expected.'); },
    store() { throw new Error('No publication expected.'); },
  }, async request => {
    for (const [action, body, headers, expected] of [
      ['open', {}, { Origin: 'http://localhost:8765' }, 403],
      ['open', {}, { 'Sec-Fetch-Site': 'cross-site' }, 403],
      ['open', {}, { Cookie: 'auth=local' }, 400],
      ['open', {}, { Authorization: 'Bearer fixture' }, 400],
      ['open', { origin: 'http://127.0.0.1:8765' }, {}, 400],
      ['open', { checkpoint: 'a'.repeat(65_536) }, {}, 400],
      ['store', {}, {}, 404],
      ['open?stream=fork', {}, {}, 404],
    ]) {
      const response = await request(action, body, headers);
      assert.equal(response.status, expected);
      assert.equal(response.headers.get('Cache-Control'), 'no-store');
      assert.equal(typeof (await response.json()).code, 'string');
    }
  });
});

test('bridge returns a typed upstream refusal without logging the exception or exposing its detail', async () => {
  await withBridge({
    open() { throw Object.assign(new Error('Private upstream details'), { status: 409, code: 'cursor-too-old' }); },
  }, async request => {
    const response = await request('open');
    assert.equal(response.status, 409);
    assert.deepEqual(await response.json(), { code: 'cursor-too-old' });
  });
});

test('profile is local and includes only the selected nonsecret fields', async () => {
  const scope = { stream: 's', publisher: 'p', recipient: 'r', epoch: 1 };
  await withBridge({
    open() { assert.fail('Profile must be read without dispatch.'); },
  }, async request => {
    const response = await request('profile');
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { scope, sourceSystem: 'source' });
  }, { ...scope, sourceSystem: 'source', bearer: 'not part of the profile' });
});
