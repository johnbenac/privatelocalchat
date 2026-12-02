// Test-only signing material. Every issuer, subject, client and key is synthetic.
import { profile, TYPES } from '../../vendor/identity/issuer-verifier/issuer.mjs';

export const now = 1796140100123;
const seconds = Math.floor(now / 1000);
const seed = value => new Uint8Array(32).fill(value);
const root = profile.signingKeys('L1', { ed25519: seed(10), mldsa65: seed(20) });
const otherRoot = profile.signingKeys('L1', { ed25519: seed(30), mldsa65: seed(40) });
const signer = profile.signingKeys('S1', { ed25519: seed(50) });
const otherSigner = profile.signingKeys('S1', { ed25519: seed(60) });
const pub = keys => Object.fromEntries(Object.entries(keys).map(([name, key]) =>
  [name, profile.b64u(key.publicKey)]));

export const provider = {
  id: 'fixture',
  issuer: 'https://issuer.example.test',
  clientId: 'fixture-client',
  rootKeys: [{ kid: 'fixture-root', ...pub(root) }],
  endpoints: { serviceOrigin: 'https://service.example.test' }
};

export const alternateRoots = [{ kid: 'fixture-root', ...pub(otherRoot) }];

export const advertisedEndpoints = {
  authorization: provider.issuer + '/',
  token: provider.issuer + '/identity/exchange',
  keys: provider.issuer + '/identity/keys',
  service: provider.endpoints.serviceOrigin + '/identity/account'
};

function signingRecord(type) {
  return {
    type, suite: 'L1', kid: 'fixture-root',
    created: seconds - 10, expires: seconds + 100
  };
}

export function signKeySet(overrides = {}, keyOverrides = {}) {
  return profile.sign({
    ...signingRecord(TYPES.keySet),
    subject: provider.issuer,
    version: 1,
    keys: [{
      id: 'fixture-signing-key', purpose: 'sign', suite: 'S1', status: 'active',
      created: seconds - 100, expires: seconds + 300, publicKey: pub(signer),
      ...keyOverrides
    }],
    ...overrides
  }, root);
}

export function signDiscovery(keySet = signKeySet(), overrides = {}) {
  return profile.sign({
    ...signingRecord(TYPES.discovery),
    subject: keySet.record.subject,
    endpoints: advertisedEndpoints,
    keySetId: profile.recordId(keySet.record),
    keySetVersion: keySet.record.version,
    suites: ['S1', 'L1'],
    ...overrides
  }, root);
}

export function signSuccession() {
  return profile.sign({
    ...signingRecord(TYPES.succession),
    subject: provider.issuer,
    new: 'fixture-next-root',
    newKey: pub(otherRoot),
    join: false
  }, root);
}

export function signHandoff(overrides = {}, { forged = false } = {}) {
  const signed = profile.sign({
    type: TYPES.assertion, suite: 'S1', kid: 'fixture-signing-key',
    created: seconds, expires: seconds + 300,
    iss: provider.issuer, aud: provider.clientId, sub: 'fixture-subject',
    scopes: ['recognise'], jti: 'fixture-assertion', kind: 'person',
    ...overrides
  }, forged ? otherSigner : signer);
  return {
    version: 1, subject: signed.record.sub, clientId: provider.clientId,
    expiresAt: now + 30 * 60 * 1000, assertion: JSON.stringify(signed)
  };
}
