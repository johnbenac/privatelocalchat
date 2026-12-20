// The recognition flow consumes the browser client's completed handoff and
// signed document text. The caller owns transport, callback replay protection,
// and the eventual write of a verified link.
import {
  IDENTITY_ACCOUNT_PATH, isIdentityAppOrigin, isIdentityIssuerOrigin, isIdentityServiceOrigin
} from './identity-origins.mjs';

const OPAQUE_ID = /^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$/;
const RECOGNITION_SCOPE = 'recognise';
const HANDOFF_FIELDS = ['version', 'subject', 'clientId', 'expiresAt', 'assertion'];
export const IDENTITY_DOCUMENT_MAX_BYTES = 32 * 1024;

const verifiedHandoffs = new WeakSet();
const encoder = new TextEncoder();
const isId = value => typeof value === 'string' && OPAQUE_ID.test(value);
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const refused = (stage, code) => ({ ok: false, stage, code });

function selectedIssuer(provider) {
  if (!isObject(provider) || !isId(provider.id) || !isId(provider.clientId)
      || !isIdentityIssuerOrigin(provider.issuer)) return null;
  const serviceOrigin = provider.endpoints === undefined ? provider.issuer : provider.endpoints?.serviceOrigin;
  if (!isIdentityServiceOrigin(serviceOrigin)) return null;
  return { identityOrigin: provider.issuer, serviceOrigin, clientId: provider.clientId };
}

/**
 * Prepare the browser client configuration for the app's own origin. The local
 * HTTP origins are for the secure loopback context supported by browsers.
 */
export function identityHandoffConfig(provider, appOrigin) {
  const issuer = selectedIssuer(provider);
  if (!issuer || !isIdentityAppOrigin(appOrigin)) {
    return refused('configuration', 'invalid-origin-or-provider');
  }
  return {
    ok: true,
    config: {
      ...issuer,
      redirectUri: appOrigin + '/connect/return',
      audience: issuer.clientId,
      scopes: [RECOGNITION_SCOPE]
    }
  };
}

export function identityDocumentUrls(provider) {
  const issuer = selectedIssuer(provider);
  if (!issuer) return refused('configuration', 'invalid-origin-or-provider');
  return {
    ok: true,
    discovery: issuer.identityOrigin + '/.well-known/cosmoshot-issuer',
    keySet: issuer.identityOrigin + '/identity/keys'
  };
}

function boundedText(value) {
  if (typeof value !== 'string' || value.length === 0) return 'invalid-document';
  if (value.length > IDENTITY_DOCUMENT_MAX_BYTES) return 'document-too-large';
  if (!value.isWellFormed()) return 'invalid-document';
  if (encoder.encode(value).length > IDENTITY_DOCUMENT_MAX_BYTES) return 'document-too-large';
  return null;
}

function readDraft1Handoff(value, clientId, now) {
  // The pinned browser client returns this projection after PKCE and state
  // checks. Keep version-specific client fields here for the next contract.
  if (!isObject(value) || Object.keys(value).length !== HANDOFF_FIELDS.length
      || !HANDOFF_FIELDS.every(field => Object.hasOwn(value, field))) return null;
  const { version, subject, clientId: actualClient, expiresAt, assertion } = value;
  if (version !== 1 || actualClient !== clientId || !isId(subject)
      || !Number.isSafeInteger(expiresAt) || expiresAt <= now) return null;
  return { subject, expiresAt, assertion };
}

export function allowedEndpoints(endpoints, issuer) {
  // These are the endpoints used by the pinned browser client and the document
  // reader. A signed endpoint for some other flow cannot change their authority.
  return endpoints.authorization === issuer.identityOrigin + '/'
    && endpoints.token === issuer.identityOrigin + '/identity/exchange'
    && endpoints.keys === issuer.identityOrigin + '/identity/keys'
    && endpoints.service === issuer.serviceOrigin + IDENTITY_ACCOUNT_PATH;
}

/**
 * Verify one completed recognition handoff. `now` is a wall-clock value in
 * milliseconds supplied by the caller. The two trust documents may come from
 * the issuer or a cache and pass the same checks in either case.
 */
export async function verifyIdentityHandoff({ provider, discovery, keySet, handoff, now } = {}) {
  const issuer = selectedIssuer(provider);
  if (!issuer || !Number.isSafeInteger(now) || now < 0) {
    return refused('configuration', 'invalid-provider-or-time');
  }
  if (typeof String.prototype.isWellFormed !== 'function') {
    return refused('configuration', 'unsupported-browser');
  }
  const exchange = readDraft1Handoff(handoff, issuer.clientId, now);
  if (!exchange) return refused('handoff', 'invalid-handoff');
  for (const [stage, text] of [['discovery', discovery], ['key-set', keySet], ['assertion', exchange.assertion]]) {
    const code = boundedText(text);
    if (code) return refused(stage, code);
  }

  const { verifyAssertion, verifyDiscovery, verifyKeySet, profile } =
    await import('../../vendor/identity/issuer-verifier/issuer.mjs');
  const policy = { rootKeys: provider.rootKeys, now: Math.floor(now / 1000), skew: 0 };
  const verifiedKeys = verifyKeySet(keySet, policy);
  if (!verifiedKeys.ok) return refused('key-set', verifiedKeys.code);
  if (verifiedKeys.subject !== issuer.identityOrigin) return refused('key-set', 'wrong-issuer');

  const verifiedDiscovery = verifyDiscovery(discovery, { ...policy, keySet: verifiedKeys });
  if (!verifiedDiscovery.ok) return refused('discovery', verifiedDiscovery.code);
  if (!allowedEndpoints(verifiedDiscovery.endpoints, issuer)) return refused('discovery', 'wrong-endpoints');
  if (!verifiedDiscovery.suites.includes('S1')) return refused('discovery', 'recognition-suite-unavailable');

  const verified = verifyAssertion(exchange.assertion, {
    keySet: verifiedKeys, now: policy.now, skew: policy.skew, audience: issuer.clientId, accepted: ['S1']
  });
  if (!verified.ok) return refused('assertion', verified.code);
  if (verified.scopes.length !== 1 || verified.scopes[0] !== RECOGNITION_SCOPE) {
    return refused('assertion', 'wrong-scope');
  }
  if (verified.subject !== exchange.subject) return refused('handoff', 'subject-mismatch');

  // The branded results omit the trust-document deadlines. Read them from
  // the very same immutable text, after the vendor verifies both signatures.
  const keySetExpiry = profile.parseSigned(keySet).record.expires;
  const discoveryExpiry = profile.parseSigned(discovery).record.expires;
  const link = Object.freeze({
    issuer: provider.id, subject: verified.subject, linkedAt: now, via: 'handoff'
  });
  const proof = Object.freeze({
    ok: true, link,
    validUntil: Math.min(exchange.expiresAt, 1000 * Math.min(verified.expires, keySetExpiry, discoveryExpiry)),
    documentsValidUntil: 1000 * Math.min(keySetExpiry, discoveryExpiry)
  });
  verifiedHandoffs.add(proof);
  return proof;
}

/** Validate the exact in-memory proof, with no way to brand a caller-created value. */
export function isVerifiedIdentityHandoff(proof) {
  return verifiedHandoffs.has(proof);
}
