// "Save model file" (chat/models/model-file-export.mjs): which models are offered, under which name, and that wrong bytes are never handed over.
import './helpers/install-app-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { savableModel, saveModelFile, storedFileName, readInstalledFile, tierForSelection, SHIPPED_LICENCES } from '../chat/models/model-file-export.mjs';
import { LICENCE_TEXTS } from '../runtime/providers/catalog-tiers.mjs';
import { legacyCatalog } from '../runtime/providers/catalog.mjs';

const read = (file) => readFileSync(new URL('../' + file, import.meta.url));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const hash = async (blob) => sha(Buffer.from(await blob.arrayBuffer()));
const catalog = legacyCatalog(), { sources } = catalog.resolveSources();
const offered = (tier) => savableModel({ tier, info: catalog.tiers[tier], files: catalog.tierFiles(tier, sources, catalog.defaultVariant) });

test('only the one-file models are offered, under their published names; a model of several files is not', () => {
  assert.deepEqual(catalog.order.filter((tier) => offered(tier)), ['mini', 'nano']);
  assert.equal(offered('nano').name, 'SmolLM2-135M-Instruct-Q4_K_M.gguf');
  assert.equal(offered('mini').name, 'granite-4.0-h-350m-Q4_K_M.gguf');
  for (const tier of ['default', 'light', 'granite']) assert.ok(catalog.tierFiles(tier, sources, catalog.defaultVariant).length > 1, tier + ' has several files');
});

test('a licence that travels with the file is shipped and is the pinned text; without the text, or with an unreviewed licence, saving is not offered', () => {
  for (const [tier, file] of Object.entries(SHIPPED_LICENCES)) {
    const text = read('ops/cloudflare/licenses/' + file);
    assert.deepEqual({ sha256: sha(text), bytes: text.length }, { ...LICENCE_TEXTS[tier] });
    assert.match(offered(tier).licenceLine, /^Licence: Apache-2\.0\. Its text is saved/);
  }
  const { info, files } = { info: catalog.tiers.nano, files: catalog.tierFiles('nano', sources) };
  assert.equal(savableModel({ tier: 'another', info, files }), null, 'no shipped text');
  assert.equal(savableModel({ tier: 'nano', info: { ...info, license: 'Unknown' }, files }), null, 'not reviewed');
});

test('the person\'s own GGUF keeps its name; an owner\'s gated model is not offered', () => {
  const files = [{ path: 'weights.gguf', bytes: 30, sha256: 'a'.repeat(64), url: 'https://app.example/x/weights.gguf', scope: 'opfs' }];
  const own = (label, provenance = 'user-supplied-unverified') => savableModel({ tier: 'user-gguf-1', info: { label, provenance }, files, own: true });
  assert.equal(own('My model.Q4.gguf').name, 'My model.Q4.gguf');
  assert.equal(own('../a/b').name, '_a_b.gguf');
  assert.equal(own('My model.gguf').licence, null);
  assert.equal(own('Theirs.gguf', 'owner-supplied-pinned'), null);
});

test('the checked file and its licence are handed over; wrong bytes, a wrong size, a missing file or a wrong licence hand over nothing', async () => {
  const good = new Blob(['model bytes']), text = read('ops/cloudflare/licenses/' + SHIPPED_LICENCES.nano);
  const model = { ...offered('nano'), bytes: good.size, sha256: await hash(good) };
  const run = async (file, licence = text) => {
    const given = [];
    const done = saveModelFile(model, { read: async () => file, hash, fetchFile: async () => new Response(licence), handOver: async (blob, name) => given.push([name, blob]) });
    return { given, error: await done.then(() => null, (e) => e.code) };
  };
  const ok = await run(good);
  assert.equal(ok.error, null);
  assert.deepEqual(ok.given.map(([name]) => name), ['SmolLM2-135M-Instruct-Q4_K_M-LICENSE.txt', 'SmolLM2-135M-Instruct-Q4_K_M.gguf']);
  assert.equal(ok.given[1][1], good, 'the stored file itself, not a copy read into memory');
  assert.deepEqual(await run(new Blob(['Model bytes'])), { given: [], error: 'wrong-bytes' });
  assert.deepEqual(await run(new Blob(['model'])), { given: [], error: 'wrong-bytes' });
  assert.deepEqual(await run(null), { given: [], error: 'not-installed' });
  assert.deepEqual(await run(good, 'another text'), { given: [], error: 'licence-unavailable' });
});

test('the stored name follows the vendored engine\'s own rule and folder', async () => {
  const source = read('runtime/providers/vendor/wllama/v1q/wllama.js').toString();
  const part = (start) => { const from = source.indexOf(start), to = source.indexOf('\n}', from); assert.ok(from >= 0 && to > from, start + ' is in the vendored file'); return source.slice(from, to + 2); };
  const helper = part('var __async = ') + ';\n';
  const vendored = new Function(helper + part('function urlToFileName(') + '\nreturn urlToFileName;')();
  for (const tier of ['mini', 'nano']) { const { url } = offered(tier); assert.equal(await storedFileName(url), await vendored(url, '')); }
  assert.match(source, /getNameFromURL\(url\) \{\s+return __async\(this, null, function\* \(\) \{\s+return urlToFileName\(url, ""\);/, 'the cache key has no prefix');
  assert.match(read('runtime/providers/opfs-write-worker.mjs').toString(), /getDirectoryHandle\(data\.directory\|\|'cache'/, 'the folder the files are written to');
  assert.match(source, /opfsRoot\.getDirectoryHandle\("cache"/, 'the folder the engine reads');
});

test('the file is read from OPFS, else from the Cache API store', async () => {
  const { url } = offered('nano'), key = await storedFileName(url), file = new Blob(['x']);
  const missing = () => Promise.reject(new Error('not found'));
  const storage = (names) => ({ getDirectory: async () => ({ getDirectoryHandle: async (folder) => (folder === 'cache' ? { getFileHandle: (name) => (names.includes(name) ? Promise.resolve({ getFile: async () => file }) : missing()) } : missing()) }) });
  const fallback = { isSupported: () => true, read: async (name) => (name === key ? 'from the cache' : null) };
  assert.equal(await readInstalledFile(url, { storage: storage([key]), fallback }), file);
  assert.equal(await readInstalledFile(url, { storage: storage([]), fallback }), 'from the cache');
  assert.equal(await readInstalledFile(url, { storage: { getDirectory: missing }, fallback }), 'from the cache');
});

test('the selected files choose their model', () => {
  const candidates = [{ tier: 'light', files: [{ path: 'a-1.gguf' }, { path: 'a-2.gguf' }] }, { tier: 'nano', files: [{ path: 'n.gguf', rel: 'N/1/n.gguf' }] }];
  const pick = (names, current = 'light') => tierForSelection(new Map(names.map((n) => [n, 1])), candidates, current);
  assert.equal(pick(['n.gguf', 'n-LICENSE.txt']), 'nano');
  assert.equal(pick(['N/1/n.gguf']), 'nano');
  assert.equal(pick(['a-1.gguf']), null, 'an incomplete selection chooses nothing');
  assert.equal(pick(['n.gguf', 'a-1.gguf', 'a-2.gguf']), 'light', 'the current model stays when its files are there');
  assert.equal(pick(['n.gguf', 'a-1.gguf', 'a-2.gguf'], 'mini'), null, 'two answers: the person chooses');
});
