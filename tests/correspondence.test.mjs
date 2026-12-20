import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { runVectors } from './fixtures/correspondence/check.mjs';
import { fixture, vectors } from './helpers/correspondence.mjs';
import { verifyCorrespondence, isVerifiedCorrespondence } from '../chat/connections/correspondence.mjs';

test('Platform T1634 e634aba3 pins and offline vectors', () => {
  for (const [path, hash] of [
    ['CONTRACT.md', '49bf5b5646fe5baddbeec7b9714a5761376c17bea2a38e6f5409620cd9f58c18'],
    ['check.mjs', '8127bf0b0a11a7c7cec0890cfbcc24616b39c87230da63565dccda3ad5b8bf62'],
    ['fixtures/vectors.json', '6fd6c70bfd886557e3769aa721ab0966e85f231d12e555be5124655395d9bc2f']
  ]) {
    let data = readFileSync('tests/fixtures/correspondence/' + path, 'utf8');
    if (path === 'check.mjs') data = data.replace('../../../chat/connections/correspondence-draft.mjs', './correspondence.mjs');
    assert.equal(createHash('sha256').update(data).digest('hex'), hash);
  }
  assert.deepEqual(runVectors().filter(r => !r.pass), []);
});

test('offline receipt needs the exact pair and current signed discovery under site trust', async () => {
  const f = fixture();
  const verify = (extra = {}) => verifyCorrespondence({...f, cache: {read: p => f.entries.find(e => e.id === p.id)},
    text: JSON.stringify(f.bundle), ...extra});
  const proof = await verify();
  assert.ok(isVerifiedCorrespondence(proof));
  assert.ok(!isVerifiedCorrespondence(structuredClone(proof)));
  assert.ok(Object.isFrozen(proof.bundle.halves[0].record));
  assert.deepEqual(proof.links, f.links);
  assert.equal((await verify({text:JSON.stringify(vectors.textForm.bundle)})).id, proof.id);
  assert.equal(await verify({text:JSON.stringify(f.bundle).replace('{','{"version":1,')}), null);
  assert.equal(await verify({cache:{read:()=>null}}), null);
  assert.equal(await verify({links:f.links.slice(1)}), null);
  assert.equal(await verify({links:[{...f.links[0],subject:f.links[1].subject},f.links[1]]}), null);
  assert.equal(await verify({providers:f.providers.map(p=>({...p,clientId:'other'}))}), null);
  f.entries[0].discovery = f.entries[1].discovery;
  assert.equal(await verify(), null);
});
