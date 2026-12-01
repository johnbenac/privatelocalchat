// The pinned verifier allows 256 characters in an issuer subject and 512 in
// a signed endpoint. Its endpoint grammar permits DNS and IPv4 hosts.
const ISSUER_SUBJECT_MAX_LENGTH = 256;
const SIGNED_ENDPOINT_MAX_LENGTH = 512;
export const IDENTITY_ACCOUNT_PATH = '/identity/account';

function canonicalUrl(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.origin === value ? url : null;
  } catch {
    return null;
  }
}

function isSignedHttpsOrigin(value, limit) {
  if (typeof value !== 'string' || value.length > limit) return false;
  const url = canonicalUrl(value);
  return url?.protocol === 'https:' && /^[A-Za-z0-9.-]+$/.test(url.hostname);
}

export const isIdentityIssuerOrigin = value => isSignedHttpsOrigin(value, ISSUER_SUBJECT_MAX_LENGTH);
export const isIdentityServiceOrigin = value =>
  isSignedHttpsOrigin(value, SIGNED_ENDPOINT_MAX_LENGTH - IDENTITY_ACCOUNT_PATH.length);

export function isIdentityAppOrigin(value) {
  const url = canonicalUrl(value);
  return url?.protocol === 'https:' || (url?.protocol === 'http:'
    && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname));
}
