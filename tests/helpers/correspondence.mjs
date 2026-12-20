import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { profile, TYPES } from '../../vendor/identity/issuer-verifier/issuer.mjs';

export const vectors = JSON.parse(readFileSync(new URL('../fixtures/correspondence/fixtures/vectors.json', import.meta.url)));

// Platform T1634 fixture roots sign the additional T32 discovery documents.
export function fixture() {
  const now = vectors.now * 1000;
  const bundle = structuredClone(vectors.valid.bundle);
  const providers = Object.entries(vectors.trust.issuers).map(([issuer, trust], i) => ({
    id: 'issuer-' + i, label: 'Fixture ' + i, issuer, clientId: vectors.audience, ...trust
  }));
  const links = providers.map(({id, issuer}, i) => ({
    id: 'link-' + i, issuer: id, linkedAt: now - 10000, via: 'handoff',
    subject: bundle.halves.find(h => h.record.local.issuer === issuer).record.local.subject
  }));
  const entries = providers.map(({issuer, id}, i) => {
    const seed = name => createHash('sha256').update('cosmoshot/t1634-fixtures/' + (i ? 'b' : 'a') + '-' + name).digest();
    const root = profile.signingKeys('L1', { ed25519: seed('ed'), mldsa65: seed('ml') });
    const {keySet} = vectors.cache[issuer];
    const discovery = profile.sign({
      type: TYPES.discovery, suite: 'L1', kid: 'root-1', subject: issuer,
      created: vectors.now - 100, expires: vectors.now + 86400,
      keySetId: profile.recordId(keySet.record), keySetVersion: keySet.record.version,
      suites: ['S1', 'L1'], endpoints: {
        authorization: issuer + '/', token: issuer + '/identity/exchange',
        keys: issuer + '/identity/keys', service: issuer + '/identity/account'
      }
    }, root);
    return {id, issuer, fetchedAt: now - 50000, expiresAt: now + 86400000,
      keySet: JSON.stringify(keySet), discovery: JSON.stringify(discovery)};
  });
  return {providers, links, entries, bundle, now};
}
