import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import {
  createManagedHostRecognition, managedHostClient, managedHostOrigin, managedHostReturn,
} from '../chat/connections/managed-host-recognition.mjs';
import { renderManagedHostPage } from '../scripts/managed-host-page.mjs';
import { now, provider, signDiscovery, signHandoff, signKeySet } from './helpers/fixture-issuer.mjs';

const selected = { ...provider, clientId: managedHostClient };
const handoff = { ...signHandoff({ aud: managedHostClient }), clientId: managedHostClient };

function rig({ exchanged = handoff, query, hold } = {}) {
  let clock = now;
  const browser = new EventTarget();
  const initial = new URL(managedHostReturn);
  initial.search = query ?? new URLSearchParams({
    code: 'c'.repeat(43), state: 's'.repeat(43), iss: provider.issuer,
  });
  browser.location = initial;
  browser.history = { replaceState: (_, title, url) => { browser.location = new URL(url); } };
  const calls = { start: 0, finish: 0 };
  const host = createManagedHostRecognition(selected, {
    browser,
    now: () => clock,
    async start(config) {
      calls.start++;
      assert.equal(config.redirectUri, managedHostReturn);
      assert.equal(config.clientId, managedHostClient);
      assert.equal(config.audience, managedHostClient);
      assert.deepEqual(config.scopes, ['recognise']);
    },
    async finish(config, { callbackUrl }) {
      calls.finish++;
      assert.equal(config.redirectUri, managedHostReturn);
      assert.equal(callbackUrl, initial.href);
      assert.equal(browser.location.href, managedHostReturn);
      if (hold) await hold;
      return exchanged;
    },
    async fetchDocument(url, options) {
      assert.equal(options.credentials, 'omit');
      assert.equal(options.cache, 'no-store');
      assert.equal(options.redirect, 'error');
      assert.equal(options.referrerPolicy, 'no-referrer');
      const doc = url.endsWith('/identity/keys') ? signKeySet() : signDiscovery();
      return new Response(JSON.stringify(doc));
    },
  });
  return { host, browser, calls, advance: ms => { clock += ms; } };
}

test('keeps only a verified and unexpired exact-audience assertion inside the operator instance', async () => {
  const { host, browser, calls, advance } = rig();
  assert.equal(host.authorize(), null);
  assert.equal(await host.complete(), true);
  assert.equal(calls.finish, 1);
  const bearer = host.authorize();
  assert.match(bearer, /^Bearer [A-Za-z0-9_-]+$/);
  assert.equal(Buffer.from(bearer.slice(7), 'base64url').toString(), handoff.assertion);
  assert.equal(browser.location.href, managedHostReturn);
  assert.equal(await host.complete(), false);
  assert.equal(calls.finish, 1);
  assert.equal(host.authorize({ signal: AbortSignal.abort() }), null);
  advance(101000);
  assert.equal(host.authorize(), null);
});

test('a second return or departure cannot publish proof while the exchange is held', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const { host, browser, calls } = rig({ hold: promise });
  const pending = host.complete();
  assert.equal(await host.complete(), false);
  browser.dispatchEvent(new Event('pagehide'));
  resolve();
  assert.equal(await pending, false);
  assert.equal(calls.finish, 1);
  assert.equal(host.authorize(), null);
});

test('refuses wrong audience and malformed callbacks and still scrubs navigation', async () => {
  const wrong = rig({ exchanged: { ...signHandoff(), clientId: managedHostClient } });
  assert.equal(await wrong.host.complete(), false);
  assert.equal(wrong.host.authorize(), null);
  const malformed = rig({ query: '?code=untrusted&code=duplicate' });
  assert.equal(await malformed.host.complete(), false);
  assert.equal(malformed.calls.finish, 0);
  assert.equal(malformed.browser.location.href, managedHostReturn);
});

test('starts only the selected recognition flow and closes current proof', async () => {
  const { host, browser, calls } = rig();
  assert.equal(await host.complete(), true);
  assert.equal(await host.begin(), true);
  assert.equal(calls.start, 1);
  assert.equal(host.authorize(), null);
  browser.dispatchEvent(new Event('pagehide'));
  assert.equal(await host.begin(), false);
  assert.throws(() => createManagedHostRecognition(provider, { browser, fetchDocument: fetch }));
  const other = { location: new URL('https://other.example.test/connect/return') };
  assert.throws(() =>
    createManagedHostRecognition(selected, { browser: other, fetchDocument: fetch }));
});

test('operator HTML contains only public pins and a same-origin adapter', () => {
  const adapterPath = '/operator/host-room.mjs';
  const bridgeOrigin = 'https://bridge.example.test';
  const render = overrides => renderManagedHostPage({
    provider: { ...selected, secret: 'forbidden-private-value' },
    bridgeOrigin, adapterPath, ...overrides,
  });
  const html = render();
  assert.ok(html.includes(managedHostClient));
  assert.ok(html.includes(adapterPath));
  assert.ok(html.includes('connect-src ' + selected.issuer + ' ' + bridgeOrigin));
  assert.ok(!html.includes('forbidden-private-value'));
  const map = /<script type="importmap">(.*?)<\/script>/s.exec(html)[1];
  const module = /<script type="module">(.*?)<\/script>/s.exec(html)[1];
  assert.ok(html.indexOf(map) < html.indexOf(module));
  const scope = '/vendor/identity/issuer-verifier/';
  const noble = scope + 'profile/vendor/noble/';
  assert.deepEqual(JSON.parse(map).scopes[scope], {
    '@noble/': noble, [scope + 'profile/vendor/node_modules/@noble/']: noble,
  });
  for (const script of [map, module]) {
    const hash = createHash('sha256').update(script).digest('base64');
    assert.ok(html.includes("'sha256-" + hash + "'"));
  }
  assert.throws(() => render({ adapterPath: '//example.test/host.mjs' }));
  assert.throws(() => render({ bridgeOrigin: managedHostOrigin + '/path' }));
});
