// SPDX-License-Identifier: AGPL-3.0-only
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { availability, threadReader } from '../tools/resident-thread/reader.mjs';

const thread = 'th_' + '1'.repeat(32);
const config = { thread, base: 'https://example.invalid', session: () => 'test-only' };
const at = '2026-12-20T15:29:12-0500';
const m = { thread_id: thread, speaker: 't963-resident-a', id: 1, text: 'Hello', reply_to: null, at };
const ok = (messages, cursor = 'done', more = false) => Response.json({ messages, cursor, more });

test('host running requires fresh evidence and a live process, independently of thread access', () => {
  const now = Date.parse(at);
  const proof = { at, pid: 100, hosts: { 't963-resident-a': 'running', 't963-resident-b': 'unavailable' } };
  assert.deepEqual(
    availability(proof, (p) => p === 100, now + 9999),
    [true, false],
  );
  for (const t of [now - 1, now + 10000])
    assert.deepEqual(
      availability(proof, () => true, t),
      [false, false],
    );
  assert.deepEqual(
    availability(proof, () => false, now),
    [false, false],
  );
  assert.deepEqual(
    availability(null, () => true, now),
    [false, false],
  );
});

test('only GET the pinned thread, carry the opaque cursor and discard partial reads', async () => {
  const requests = [];
  const replies = [ok([m], 'x +&'), ok([m], 'temp', true), new Response('', { status: 503 }), ok([]), ok([m])];
  const read = threadReader({
    ...config,
    fetchPage: async (url, opts) => {
      requests.push([url, opts]);
      return replies.shift();
    },
  });
  assert.deepEqual((await read()).rows, [
    { id: 1, at: Date.parse(at), speaker: 'Theo', parent: null, text: 'Hello' },
  ]);
  assert.deepEqual(await read(), { state: 'unavailable' });
  assert.deepEqual((await read()).rows, []);
  assert.equal((await read(true)).rows.length, 1);
  assert.deepEqual(
    requests.map(([url]) => url.searchParams.get('since')),
    [null, 'x +&', 'temp', 'x +&', null],
  );
  for (const [url, opts] of requests) {
    assert.equal(url.origin + url.pathname, config.base + '/api/threads/' + thread + '/messages');
    assert.equal(opts.headers['X-Cosmo-Session'], 'test-only');
    assert.equal(opts.method, 'GET');
    assert.equal(opts.redirect, 'error');
  }
});

test('reject foreign threads, unknown speakers, malformed records and denied reads', async () => {
  for (const bad of [
    { thread_id: 'other' },
    { speaker: 'spoof' },
    { speaker: 'John' },
    { id: 0 },
    { reply_to: 1 },
    { at: 'bad' },
    { text: 2 },
  ]) {
    const read = threadReader({ ...config, fetchPage: async () => ok([m, { ...m, ...bad }]) });
    assert.deepEqual(await read(), { state: 'unavailable' });
  }
  for (const status of [401, 403])
    assert.deepEqual(await threadReader({ ...config, fetchPage: async () => new Response('', { status }) })(), {
      state: 'refused',
    });
  assert.throws(() => threadReader({ ...config, thread: '../other' }));
  assert.throws(() => threadReader({ ...config, base: 'http://example.invalid' }));
});

test('overlapping reads cannot move the cursor backwards', async () => {
  let finish;
  const read = threadReader({
    ...config,
    fetchPage: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  });
  const a = read();
  assert.deepEqual(await read(true), { state: 'unavailable' });
  finish(ok([m]));
  assert.equal((await a).rows.length, 1);
});
