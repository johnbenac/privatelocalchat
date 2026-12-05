import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import test from 'node:test';
import { createPeerOffers } from '../chat/characters/peer-offers.mjs';

class Node {
  constructor(tag, cls, text) { this.tag = tag; this.className = cls; this.textContent = text ?? ''; this.children = []; this.listeners = {}; }
  append(...nodes) { this.children.push(...nodes); }
  setAttribute() {}
  addEventListener(type, fn) { this.listeners[type] = fn; }
  all() { return [this, ...this.children.flatMap(child => child.all?.() ?? [])]; }
}
const el = (tag, cls, text) => new Node(tag, cls, text);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const pkg = Buffer.from('{"name":"Offered"}');
const response = (body, type, ok = true) => ({ ok, headers: { get: () => type }, json: async () => body, arrayBuffer: async () => body });

function setup({ served = pkg, offers } = {}) {
  const reviewed = [], told = [];
  let dialog;
  const fetchImpl = async (url, init) => {
    if (url.endsWith('/list')) return response({ offers: offers ?? [{ id: 'r', revision: '1', name: 'c.json', bytes: pkg.length, sha256: sha(pkg), peer: { id: 'bob', name: 'Bob' }, routes: ['direct-peer'] }] }, 'application/json');
    return response(new Uint8Array(served).buffer, 'application/octet-stream');
  };
  const open = createPeerOffers({ el, tell: (...a) => told.push(a), review: async text => reviewed.push(text), crypto: webcrypto, fetchImpl,
    openAppDialog: ({ content }) => (dialog = { content, closed: false, close() { this.closed = true; } }) });
  return { open, reviewed, told, get dialog() { return dialog; } };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 20));

test('a verified offer opens the ordinary review and nothing is saved or reviewed before the click', async () => {
  const t = setup();
  t.open(); await settle();
  assert.deepEqual(t.reviewed, []);
  const button = t.dialog.content.all().find(n => n.tag === 'button');
  const row = t.dialog.content.all().find(n => n.tag === 'li');
  assert.ok(row.children[0].textContent.includes('from Bob'));
  await button.listeners.click(); await settle();
  assert.deepEqual(t.reviewed, ['{"name":"Offered"}']);
  assert.equal(t.dialog.closed, true);
});

test('bytes that differ from the recorded fingerprint are refused before review', async () => {
  const t = setup({ served: Buffer.from('{"name":"Swapped!!!"}'.padEnd(pkg.length, ' ').slice(0, pkg.length)) });
  t.open(); await settle();
  await t.dialog.content.all().find(n => n.tag === 'button').listeners.click(); await settle();
  assert.deepEqual(t.reviewed, []);
  assert.ok(t.dialog.content.all().some(n => /did not match its recorded fingerprint/.test(n.textContent)));
});

test('no offers, or no bridge, says so plainly and a second open reuses the dialog', async () => {
  const t = setup({ offers: [] });
  const first = t.open(); await settle();
  assert.ok(first.content.all().some(n => /No peer has delivered/.test(n.textContent)));
  assert.equal(t.open(), first);
});
