import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import test from 'node:test';
import { startPrivateConversationHost } from '../scripts/private-conversation-host.mjs';

const userTurn = content => ({ messages: [{ role: 'user', content }] });
const base = server => `http://127.0.0.1:${server.address().port}`;
const close = server => new Promise(resolve => server.close(resolve));

async function fixture(t, handle = (response, body) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const content = body.messages.at(-1).content;
  response.write('data: ' + JSON.stringify({ choices: [{ delta: { content }, finish_reason: null }] }) + '\n\n');
  response.end('data: ' + JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] }) + '\n\ndata: [DONE]\n\n');
}) {
  const received = [];
  const upstream = createServer(async (request, response) => {
    let raw = '';
    for await (const chunk of request) raw += chunk;
    const body = JSON.parse(raw);
    received.push({ body, headers: request.headers, url: request.url });
    handle(response, body);
  });
  const listening = once(upstream, 'listening');
  upstream.listen(0, '127.0.0.1');
  await listening;
  const local = await startPrivateConversationHost({
    endpoint: base(upstream) + '/v1', model: 'selected-test-model', token: 'operator-only'
  }, { port: 0 });
  t.after(async () => {
    await Promise.all([close(local), close(upstream)]);
  });
  const url = base(local) + '/v1/turn';
  return {
    local, received, url,
    async turn(value, headers = {}) {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify(value)
      });
      return { status: response.status, body: await response.json() };
    }
  };
}

test('runs the selected provider through the same conversation composition and invocation', async t => {
  const f = await fixture(t);
  assert.equal(f.local.address().address, '127.0.0.1');
  const body = { systemPrompt: 'Answer plainly.', messages: [
    { role: 'user', content: 'Before' }, { role: 'assistant', content: 'Prior answer' },
    { role: 'user', content: 'Summarize this.', attachments: [{ name: 'note.txt', text: 'Draft text' }] }
  ] };
  const actual = await f.turn(body, { authorization: 'Bearer caller-input' });
  const context = '[Attached file: note.txt]\nDraft text\n[End of note.txt]\n\nSummarize this.';
  assert.deepEqual(actual, { status: 200, body: { text: context, finishReason: 'stop' } });
  assert.equal(f.received[0].url, '/v1/chat/completions');
  assert.equal(f.received[0].headers.authorization, 'Bearer operator-only');
  assert.deepEqual(f.received[0].body, { model: 'selected-test-model', stream: true, messages: [
    { role: 'system', content: 'Answer plainly.' }, { role: 'user', content: 'Before' },
    { role: 'assistant', content: 'Prior answer' }, { role: 'user', content: context }
  ] });
});

test('rejects nonlocal pages, wrong methods and unapproved turn fields before calling the provider', async t => {
  const f = await fixture(t);
  assert.equal((await f.turn(userTurn('good'), { origin: 'https://other.test' })).status, 403);
  assert.equal((await f.turn(userTurn('good'), { 'sec-fetch-site': 'same-origin' })).status, 403);
  assert.equal((await fetch(f.url)).status, 405);
  assert.equal((await f.turn(userTurn('good'), { 'content-type': 'text/plain' })).status, 415);
  const bad = [
    { ...userTurn('good'), endpoint: 'https://example.test' },
    { ...userTurn('good'), model: 'caller-model' },
    { ...userTurn('good'), token: 'caller-token' },
    { messages: [{ role: 'tool', content: 'unsupported' }] },
    { messages: [{ role: 'assistant', content: 'answer without user' }] },
    { messages: [{ role: 'user', content: '' }] },
    { messages: [{ role: 'user', content: 'test', attachments: [{ name: 'file', url: 'external' }] }] },
    { messages: Array(101).fill({ role: 'user', content: 'test' }) }
  ];
  for (const value of bad) assert.equal((await f.turn(value)).status, 400);
  assert.equal(f.received.length, 0);
});

async function rawTurn(url, { host, chunks }) {
  return new Promise((resolve, reject) => {
    const request = httpRequest(url, {
      method: 'POST', headers: { 'content-type': 'application/json', ...(host ? { host } : {}) }
    }, async response => {
      let body = '';
      for await (const chunk of response) body += chunk;
      resolve({ status: response.statusCode, body: JSON.parse(body) });
    });
    request.on('error', reject);
    for (const chunk of chunks) request.write(chunk);
    request.end();
  });
}

test('refuses a nonlocal hostname and bounds chunked requests', async t => {
  const f = await fixture(t);
  const untrusted = await rawTurn(f.url, { host: 'other.test', chunks: [JSON.stringify(userTurn('hello'))] });
  assert.equal(untrusted.status, 403);
  const oversized = await rawTurn(f.url, { chunks: Array(5).fill('x'.repeat(64 * 1024)) });
  assert.deepEqual(oversized, { status: 413, body: { error: 'turn-too-large' } });
  assert.equal(f.received.length, 0);
});

test('overlapping turns keep each caller’s text and response independent', async t => {
  const f = await fixture(t);
  for (let trial = 0; trial < 20; trial++) {
    const values = Array.from({ length: 4 }, (_, actor) => `trial-${trial}/actor-${actor}`);
    const results = await Promise.all(values.map(value => f.turn(userTurn(value))));
    assert.deepEqual(results.map(result => result.body.text), values);
  }
  assert.equal(new Set(f.received.map(({ body }) => body.messages.at(-1).content)).size, 80);
  assert.equal(f.received.length, 80);
});

test('provider refusal stays inside the local host and ambiguous fallback stays bounded', async t => {
  const f = await fixture(t, response => {
    response.writeHead(401, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ error: { message: 'upstream-private-data' } }));
  });
  assert.deepEqual(await f.turn(userTurn('hello')), { status: 502, body: { error: 'provider-unavailable' } });
  assert.equal(f.received.length, 1);
});

test('client disconnect cancels an in-flight provider request', async t => {
  let started;
  const providerStarted = new Promise(resolve => { started = resolve; });
  const f = await fixture(t, response => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.flushHeaders();
    started(response);
  });
  const client = new AbortController();
  const call = fetch(f.url, {
    method: 'POST', signal: client.signal, headers: { 'content-type': 'application/json' },
    body: JSON.stringify(userTurn('cancel this turn'))
  });
  const providerResponse = await providerStarted;
  const closed = once(providerResponse, 'close', { signal: AbortSignal.timeout(3_000) });
  client.abort();
  await assert.rejects(call, { name: 'AbortError' });
  await closed;
  assert.equal(f.received.length, 1);
});
