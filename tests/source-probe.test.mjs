import './helpers/install-app-config.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { probeModelSource } from '../chat/models/source-probe.mjs';

const source = { id:'mirror', label:'Mirror', base:'https://mirror.example/models/' };
const posture = { mode:'open' };

test('a source probe refuses an unapproved destination before making a request', async () => {
  await assert.rejects(probeModelSource(source, {
    posture:{ mode:'curated', approve:() => false },
    fetcher:() => assert.fail('An unapproved source received a request'),
  }), { code:'source-not-approved' });
});

test('a source probe requires a range response and refuses same-size wrong bytes', async () => {
  await assert.rejects(probeModelSource(source, {
    posture, fetcher:() => new Response('range ignored'),
  }), { code:'source-range' });
  await assert.rejects(probeModelSource(source, {
    posture,
    fetcher(url, { headers, mode, redirect, credentials }) {
      assert.ok(url.startsWith(source.base));
      assert.ok(url.endsWith('/mlc-chat-config.json'));
      assert.deepEqual([mode, redirect, credentials], ['cors', 'error', 'omit']);
      const last = Number(headers.get('range').match(/^bytes=0-(\d+)$/)[1]);
      return new Response(new Uint8Array(last + 1), {
        status:206, headers:{ 'Content-Range':`bytes 0-${last}/${last + 1}` },
      });
    },
  }), { code:'cache-corrupt' });
});

test('a gated artifact requires acceptance before credential access or fetch', async () => {
  await assert.rejects(probeModelSource(source, {
    posture,
    terms:{ gated:true, acceptance:'owner-terms-v1' },
    acceptedTerms:'owner-terms-old',
    requestCredential:() => assert.fail('Read the credential before acceptance'),
    fetcher:() => assert.fail('Sent a request before acceptance'),
  }), { code:'model-terms-acceptance-required' });
});

test('accepted terms allow only the selected pinned artifact and exact source credential', async () => {
  const calls = [];
  const result = await probeModelSource({...source, credential:true}, {
    posture,
    artifact:{ path:'probe.bin', rel:'revision/probe.bin', bytes:3,
      sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
    terms:{ gated:true, acceptance:'owner-terms-v1' },
    acceptedTerms:'owner-terms-v1',
    requestCredential(endpoint) {
      calls.push(endpoint);
      return {headers:{Authorization:'Bearer fixture'}};
    },
    fetcher(url, options) {
      calls.push(url);
      assert.equal(options.headers.get('Authorization'), 'Bearer fixture');
      assert.equal(options.headers.get('Range'), 'bytes=0-2');
      assert.equal(options.redirect, 'error');
      return new Response('abc', {status:206, headers:{'Content-Range':'bytes 0-2/3'}});
    },
  });
  assert.deepEqual(calls, [source.base, source.base + 'revision/probe.bin']);
  assert.equal(result.bytes, 3);
});

test('an artifact outside the source path is refused before credential access', async () => {
  for (const rel of ['../other', '%2e%2e/other', 'revision\\..\\other', 'probe?next=other']) {
    await assert.rejects(probeModelSource({...source, credential:true}, {
      posture,
      artifact:{ path:'probe.bin', rel, bytes:3,
        sha256:'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' },
      requestCredential:() => assert.fail('Read the credential for an invalid artifact'),
      fetcher:() => assert.fail('Sent a request for an invalid artifact'),
    }), {code:'source-artifact-invalid'});
  }
});
