// A page load waits for the network a limited time, then shows the saved copy: a network that answers nothing (Wi-Fi up, no way out) held the
// page blank for a minute on a real iPhone (T2470). Without a saved copy it keeps waiting; a network that answers in time or fails is as before.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const origin = 'https://privatelocal.chat';
const template = await readFile('scripts/service-worker.js', 'utf8');
function worker(network, saved) {
  const handlers = new Map(), waits = [];
  const self = { addEventListener(type, fn) { if (!handlers.has(type)) handlers.set(type, []); handlers.get(type).push(fn); } };
  const store = new Map(Object.entries(saved || {}).map(([k, v]) => [new URL(k, origin).href, v]));
  const caches = { async open() { return { async match(r) { const v = store.get(new URL(r.url || r, origin).href); return v === undefined ? undefined : new Response(v); }, async put() {} }; }, async match() {} };
  const source = template.replace('__CACHE_NAME__', '"plc-shell-fixture"').replace('__DEVELOPMENT_NATIVE__', 'false').replace('__SHELL_FILES__', '[]').replace('__PUBLIC_PAGES__', '["help"]').replace('__DEV_OFFLINE_FAULT__', '');
  // the wait is recorded and fires at once, so the test does not sleep
  vm.runInNewContext(source, { self, caches, location: new URL(origin), URL, Response, fetch: network, setTimeout: (fn, ms, ...a) => { waits.push(ms); return setTimeout(fn, 0, ...a); } });
  const navigate = async (url) => { let result; for (const fn of handlers.get('fetch')) fn({ request: { url, method: 'GET', mode: 'navigate' }, respondWith: (p) => { result = p; } }); return await result; };
  return { navigate, waits };
}
const hanging = () => new Promise(() => {});

test('a network that answers nothing gives way to the saved copy after a few seconds', async () => {
  const w = worker(hanging, { '/index.html': 'saved app', '/help/index.html': 'saved help' });
  assert.equal(await (await w.navigate(origin + '/')).text(), 'saved app');
  assert.equal(await (await w.navigate(origin + '/help/')).text(), 'saved help');
  assert.ok(w.waits.length && w.waits.every((ms) => ms >= 3000 && ms <= 8000), 'waits a few seconds: ' + w.waits);
});

test('a network that answers in time is used, and a failed one falls back to the saved copy at once', async () => {
  assert.equal(await (await worker(async () => new Response('fresh'), { '/index.html': 'saved app' }).navigate(origin + '/')).text(), 'fresh');
  assert.equal(await (await worker(async () => { throw new TypeError('offline'); }, { '/index.html': 'saved app' }).navigate(origin + '/')).text(), 'saved app');
});

test('with nothing saved a slow network is still waited for, and a failure is an error', async () => {
  let answer; const slow = () => new Promise((r) => { answer = r; });
  const pending = worker(slow, {}).navigate(origin + '/');
  await new Promise((r) => setTimeout(r, 20));
  answer(new Response('late but here'));
  assert.equal(await (await pending).text(), 'late but here');
  assert.equal((await worker(async () => { throw new TypeError('offline'); }, {}).navigate(origin + '/')).type, 'error');
});
