// The package's own tests. They check what a consumer relies on: the two accepted trees are intact (their own manifests verify), the entry point
// exports the registry, a registry works through it, and the accepted drafts' own contract checks still pass from this location.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as pkg from '../index.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const meta = JSON.parse(readFileSync(join(root, 'PACKAGE.json'), 'utf8'));

test('each accepted tree verifies against its own SHA256SUMS', () => {
  for (const s of meta.sources) {
    const dir = join(root, s.path);
    const lines = readFileSync(join(dir, 'SHA256SUMS'), 'utf8').trim().split('\n');
    assert.ok(lines.length >= 20, s.path + ' has a manifest');
    for (const line of lines) {
      const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line); assert.ok(m, 'manifest line: ' + line);
      assert.equal(createHash('sha256').update(readFileSync(join(dir, m[2]))).digest('hex'), m[1], s.path + '/' + m[2]);
    }
  }
});

test('PACKAGE.json names the package and pins its sources to full commits', () => {
  assert.equal(meta.name, 'connection-registry'); assert.match(meta.version, /^\d+\.\d+\.\d+$/); assert.equal(meta.owner, 'platform');
  for (const s of meta.sources) assert.match(s.commit, /^[0-9a-f]{40}$/);
});

test('the entry point exports the registry, the store and the T783 validator', () => {
  for (const name of ['createRegistry', 'apply', 'decide', 'decideCandidates', 'resolveSources', 'exportRegistry', 'importRegistry', 'endpointIdentity', 'createMemoryStore', 'mutate', 'createDirStore', 'validateProfile', 'checkClosure', 'fromCpDigest', 'toCpDigest']) assert.equal(typeof pkg[name], 'function', name);
  assert.equal(pkg.STATE_FORMAT, 'cosmoshot/connection-registry/0');
});

test('a registry built through the entry point answers a local call without a decision', () => {
  const state = pkg.createRegistry();
  const r = pkg.decide(state.state ?? state, {role: 'compute', operation: 'generate', categories: ['text']});
  assert.ok(r && typeof r.decision === 'string', JSON.stringify(r));
});

test('the accepted connections contract still passes its own checks from here', () => {
  const out = execFileSync(process.execPath, ['check.mjs'], {cwd: join(root, 'connections/0.1.0-draft.4'), encoding: 'utf8'});
  assert.match(out, /\d+ checks passed/);
});

test('the accepted resource-profile contract still passes its own checks from here', () => {
  const out = execFileSync(process.execPath, ['check.mjs'], {cwd: join(root, 'resource-profiles/0.1.0-draft.6'), encoding: 'utf8'});
  assert.match(out, /\d+ checks passed|checks? passed/);
});
