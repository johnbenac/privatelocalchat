import assert from 'node:assert/strict';
import { verifyIdentityHandoff } from '../../chat/connections/identity-flow.mjs';
import { createIdentityLinkStore } from '../../chat/connections/link-store.mjs';
import { now, provider, signDiscovery, signHandoff, signKeySet } from './fixture-issuer.mjs';

export const fixtureLinkTime = now;
const keys = signKeySet();
const keySet = JSON.stringify(keys);
const discovery = JSON.stringify(signDiscovery(keys));
const proofs = new Map();

export function fixtureLinkProof({ issuer, subject, linkedAt, name }) {
  const key = JSON.stringify([issuer, subject, linkedAt, name]);
  if (!proofs.has(key)) {
    const proof = verifyIdentityHandoff({
      provider: { ...provider, id: issuer }, discovery, keySet, now: linkedAt,
      handoff: signHandoff({ sub: subject, ...(name ? { name } : {}) })
    }).then(result => { assert.equal(result.ok, true, JSON.stringify(result)); return result; });
    proofs.set(key, proof);
  }
  return proofs.get(key);
}

// Preserve the test fixture's convenient candidate construction. The real
// store only sees a proof minted by the production verifier.
export function createFixtureIdentityLinkStore(options) {
  const store = createIdentityLinkStore({ now: () => fixtureLinkTime + 1, ...options });
  return { ...store, add: async candidate => store.add(await fixtureLinkProof(candidate)) };
}
