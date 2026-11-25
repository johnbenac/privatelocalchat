import assert from 'node:assert/strict';
import test from 'node:test';
import { ownerModelTermsKey } from '../chat/models/owner-model-terms.mjs';

const descriptor = {
  resource:{id:'resource:model/owner-fixture', revision:'r1'},
  artifacts:[{name:'weights.gguf', bytes:24, sha256:'0'.repeat(64)}],
  rights:{
    licence:'Fixture terms', ownerUrl:'https://owner.example/', redistribution:'forbidden',
    gated:true, acceptance:{required:true, termsUrl:'https://owner.example/terms', summaryText:'Fixture only.'},
  },
};

test('owner acceptance is bound to the exact model revision, bytes and terms', async () => {
  const original = await ownerModelTermsKey(descriptor);
  assert.equal(await ownerModelTermsKey(structuredClone(descriptor)), original);
  for (const mutate of [
    d => { d.resource.revision = 'r2'; },
    d => { d.artifacts[0].sha256 = '1'.repeat(64); },
    d => { d.rights.acceptance.summaryText = 'Updated terms.'; },
    d => { d.rights.redistribution = 'user-supplied-only'; },
  ]) {
    const modified = structuredClone(descriptor);
    mutate(modified);
    assert.notEqual(await ownerModelTermsKey(modified), original);
  }
});
