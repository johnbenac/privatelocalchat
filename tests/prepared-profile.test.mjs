import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { reviewCharacterPackageFile } from '../chat/characters/character-package.mjs';
import { createPreparedRun } from '../chat/characters/prepared-profile.mjs';

const bundle = readFileSync(new URL('../vendor/authored-profiles/authored-profiles/examples/bex.bundle.json', import.meta.url), 'utf8');
const reviewed = await reviewCharacterPackageFile(bundle);
assert.ok(reviewed.ok, reviewed.message);
const record = { individualId: 'individual:test-bex', preview: { name: 'Bex' } };
const aspect = 'aspect:bex-prepared';
const create = candidate => createPreparedRun({ record, candidate }, aspect);

test('conditions, input labels, variants and the explicit exit are independently enforced', () => {
  const run = create(reviewed.candidate);
  assert.equal(run.start({ choice: 'outside' }).code, 'choice');
  assert.ok(run.start({ choice: 'play' }).ok);
  assert.equal(run.step({ expectedTurn: 0, input: 'input:answer', variantId: 'variant:doors' }).code, 'input');
  assert.equal(run.step({ expectedTurn: 0, input: 'input:begin', generate: true }).code, 'exit');
  assert.equal(run.step({ expectedTurn: 0, input: 'input:begin', variantId: 'absent' }).code, 'variant');
  const action = { expectedTurn: 0, input: 'input:begin', variantId: 'variant:doors' };
  const reply = run.step(action);
  assert.equal(reply.text, 'Three doors, one paper moon. Which would you open?');
  assert.equal(reply.media[0].individualId, record.individualId);
  assert.equal(reply.media[0].speaker, 'Bex');
  assert.deepEqual(reply.media[0].bytes, reviewed.candidate.resourceBytes(reply.media[0].sha256));
  assert.equal(run.step(action).code, 'stale');
  assert.equal(run.view().state, 'state:answer');
  assert.equal(run.step({ expectedTurn: 1, input: 'input:begin', generate: true }).code, 'input');
  assert.deepEqual(run.step({ expectedTurn: 1, input: 'input:answer', generate: true }), { ok: true, kind: 'generative' });
  assert.equal(run.step({ expectedTurn: 1, input: 'input:answer', generate: true }).code, 'stale');
  const pass = create(reviewed.candidate);
  assert.ok(pass.start({ choice: 'pass' }).ok);
  assert.equal(pass.view().state, 'state:pass');
  assert.equal(pass.step({ expectedTurn: 0, generate: true }).kind, 'generative');
});

test('optional missing bytes retain the declared text and required missing bytes refuse without advancing', () => {
  for (const required of [false, true]) {
    const candidate = { ...reviewed.candidate,
      resources: reviewed.candidate.resources.map(resource => ({ ...resource, required, retained: false })),
      resourceBytes() { assert.fail('Missing bytes must never be opened'); }
    };
    const run = create(candidate);
    assert.ok(run.start({ choice: 'play' }).ok);
    const result = run.step({ input: 'input:begin', variantId: 'variant:doors', expectedTurn: 0 });
    assert.equal(result.ok, !required);
    if (required) {
      assert.equal(result.code, 'resource');
      assert.equal(run.view().turn, 0);
    } else {
      assert.match(result.text, /Three doors/);
      assert.deepEqual(result.media, []);
    }
  }
});

test('even a selected cyclic variant is restricted to a finite number of explicit turns', () => {
  const candidate = { ...reviewed.candidate, structured: structuredClone(reviewed.candidate.structured) };
  candidate.structured.prepared[0].value.states[0].variants[1].next = 'state:welcome';
  const run = create(candidate);
  assert.ok(run.start({ choice: 'play' }).ok);
  for (let i = 0; i < 16; i++) {
    const outcome = run.step({ input: 'input:begin', variantId: 'variant:key', expectedTurn: i });
    assert.ok(outcome.ok);
    assert.equal(outcome.limited, i === 15);
  }
  assert.equal(run.step({ input: 'input:begin', variantId: 'variant:key', expectedTurn: 16 }).code, 'stale');
});
