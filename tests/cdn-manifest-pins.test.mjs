// The pin files in ops/cloudflare/ against each other and against the app's own files (T1044). The live CDN is checked by the audit
// (docs/CDN-POPULATION.md, "Audit"), not by this test: nothing here touches the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';

const root = new URL('../', import.meta.url);
const read = (p) => JSON.parse(readFileSync(new URL(p, root), 'utf8'));
const manifest = read('ops/cloudflare/model-cdn-manifest.json');
const sets = {
  gguf: read('ops/cloudflare/gguf-models.json'),
  voice: read('ops/cloudflare/voice-models.json'),
  memory: read('ops/cloudflare/memory-models.json'),
};
const CDN = 'https://cdn.aiofourown.com/';
const RETIRED = 'assets.privatelocal.chat';

test('no pin file names the retired host as an address to fetch from', () => {
  // cdn-state.json, public-cdn-verification.json and cdn-inventory.json are records of the retired bucket and are not pins (docs/CDN-POPULATION.md).
  for (const f of ['model-cdn-manifest', 'gguf-models', 'voice-models', 'memory-models', 'pinned-model-catalog']) {
    const text = readFileSync(new URL(`ops/cloudflare/${f}.json`, root), 'utf8');
    assert.ok(!text.includes(RETIRED), `${f}.json names ${RETIRED}`);
  }
});

test('every manifest file is a CDN address equal to its key, or an app-served file whose bytes match the pin', () => {
  assert.equal(manifest.cdnOrigin, CDN.slice(0, -1));
  const seen = new Set();
  for (const f of manifest.files) {
    assert.ok(!seen.has(f.key), 'duplicate key ' + f.key);
    seen.add(f.key);
    assert.ok(Number.isInteger(f.bytes) && f.bytes > 0, f.key);
    assert.match(f.sha256, /^[0-9a-f]{64}$/, f.key);
    if (f.url.startsWith('app:')) {
      assert.ok(f.path.endsWith('.wasm'), 'only the WebLLM libraries are app-served: ' + f.key);
      const file = new URL(f.url.slice(4), root);
      assert.ok(existsSync(file), 'the app-served file is missing: ' + f.url);
      const bytes = readFileSync(file);
      assert.equal(bytes.length, f.bytes, f.url);
      assert.equal(createHash('sha256').update(bytes).digest('hex'), f.sha256, f.url);
    } else {
      assert.equal(f.url, CDN + f.key, 'the address is the origin plus the key');
    }
  }
  assert.equal(manifest.files.filter((f) => f.url.startsWith('app:')).length, 2);
  assert.equal(manifest.files.length - 2, 309, 'the manifest pins 309 files on the CDN (308 at T587, plus af_alloy.bin on 2026-11-20)');
});

test('each model entry names the folder its files are pinned in, and its size is the sum of those files', () => {
  for (const m of manifest.models) {
    assert.ok(m.baseUrl.startsWith(CDN), m.modelId);
    const prefix = m.baseUrl.slice(CDN.length);
    const own = manifest.files.filter((f) => f.key.startsWith(prefix));
    assert.ok(own.length > 0, `${m.modelId}: no file is pinned under ${prefix}`);
    assert.equal(own.reduce((n, f) => n + f.bytes, 0), m.bytes, `${m.modelId}: bytes differ from its files`);
    if (m.modelLibUrl) assert.ok(m.modelLibUrl.startsWith('app:'), `${m.modelId}: the library is app-served, not a host address`);
    if (m.firstShardUrl) assert.ok(manifest.files.some((f) => f.url === m.firstShardUrl), `${m.modelId}: the first shard is not pinned`);
  }
});

test('the pin files agree on every address that more than one of them pins', () => {
  const pins = new Map();   // address -> Set of "bytes sha256"
  const add = (url, bytes, sha) => { if (!pins.has(url)) pins.set(url, new Set()); pins.get(url).add(`${bytes} ${sha}`); };
  for (const f of manifest.files) if (f.url.startsWith(CDN)) add(f.url, f.bytes, f.sha256);
  const baseline = read('docs/evidence/split/model-urls-baseline.json');
  (function walk(x) {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === 'object') { if (x.url?.startsWith(CDN) && x.sha256) add(x.url, x.bytes, x.sha256); Object.values(x).forEach(walk); }
  })(baseline);
  let shared = 0;
  for (const set of Object.values(sets)) {
    for (const m of Object.values(set)) {
      if (!m.prefix || !m.files) continue;
      for (const f of m.files) add(CDN + m.prefix + f.path, f.bytes, f.sha256);
    }
  }
  for (const [url, values] of pins) {
    assert.equal(values.size, 1, `the pins disagree about ${url}: ${[...values].join(' | ')}`);
    shared++;
  }
  assert.ok(shared >= 315, 'the 309 download addresses plus the six search-model data files: ' + shared);
});

test('the search model pins its six data files on the CDN and its two runtime files as app-served', () => {
  const m = sets.memory.memory_search;
  const data = m.files.filter((f) => f.path.startsWith('embed/'));
  const runtime = m.files.filter((f) => f.path.startsWith('runtime/'));
  assert.equal(data.length, 6);
  assert.deepEqual(runtime.map((f) => f.path).sort(), ['runtime/ort-wasm-simd-threaded.mjs', 'runtime/ort-wasm-simd-threaded.wasm']);
});
