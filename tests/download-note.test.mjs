import './helpers/install-app-config.mjs';
import './helpers/install-site-links.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadSentence, downloadHost } from '../chat/shell/download-note.mjs';

const lm = (o = {}) => ({ mode: 'local', supported: true, canPrepare: true, selectedTier: 'light', state: { busy: null, tiers: { light: { info: { label: 'Test-2B (light)' }, install: { ok: false } }, nano: { install: { ok: false } } } },
  prepareInfo: () => ({ tier: 'light', modelName: 'Test-2B', downloadBytes: 1.5e9 }), modelSources: () => [], ...o });
const operatorHost = () => 'models.example.org';

test('the first download is disclosed with its name, size and host', () => {
  assert.equal(downloadSentence(lm(), { operatorHost }), 'Sending a message first downloads the model Test-2B (light), 1.5 GB, from models.example.org, once. That host sees the download, not what you write.');
  assert.match(downloadSentence(lm(), { operatorHost: () => 'this host' }), /from this host, once\. What you write stays on this device\.$/);
});

test('the shipped source gives a real host', () => assert.match(downloadSentence(lm()), / from [a-z0-9.-]+\.[a-z]+, once\./));

test('a personal source is named instead of the operator’s, never with its path or query', () => {
  const own = lm({ modelSources: () => [{ base: 'https://mine.example.net/private/path?token=zebra', label: 'Mine' }] });
  assert.equal(downloadHost(own, operatorHost), 'mine.example.net');
  assert.doesNotMatch(downloadSentence(own, { operatorHost }), /zebra|private/);
});

test('nothing is said when no download would start or the answer is not known yet', () => {
  const tiers = (ok) => ({ busy: null, tiers: { light: { install: { ok } } } });
  for (const [name, model, options] of [
    ['a connected provider', lm({ mode: 'api' })], ['offline', lm(), { online: false }], ['already here', lm({ state: tiers(true) })],
    ['not checked yet', lm({ state: tiers(null) })], ['downloading', lm({ state: { ...tiers(false), busy: 'install' } })],
    ['this browser cannot run it', lm({ supported: false })], ['nothing can be prepared', lm({ canPrepare: false })], ['still starting', lm({ state: null })], ['no models at all', undefined],
  ]) assert.equal(downloadSentence(model, { operatorHost, ...options }), '', name);
});

test('the sentence follows the model a message would prepare, not only the one chosen', () => {
  const other = lm({ prepareInfo: () => ({ tier: 'nano', modelName: 'Tiny', downloadBytes: 105454432 }) });
  assert.match(downloadSentence(other, { operatorHost }), /the model Tiny, 105 MB, from/);
});
