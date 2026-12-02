import { IDENTITY_DOCUMENT_MAX_BYTES } from './identity-flow.mjs';
import { createIndexedDbAdapter } from '../vault/vault-db.mjs';
import { VAULT_WRITER_LOCK } from '../vault/vault-store.mjs';

export const IDENTITY_DISCOVERY_KEY = 'plc.identityDiscovery.v1';
const CACHE_LOCK = 'plc-identity-discovery';
const MAX_ISSUERS = 8;
const MAX_SERIALIZED_LENGTH = MAX_ISSUERS * (6 * IDENTITY_DOCUMENT_MAX_BYTES + 1024);
const encoder = new TextEncoder();

function validEntry(entry, known, time) {
  return entry && known.get(entry.id) === entry.issuer &&
    Number.isSafeInteger(entry.fetchedAt) && entry.fetchedAt <= time &&
    Number.isSafeInteger(entry.expiresAt) && entry.expiresAt > time &&
    typeof entry.discovery === 'string' && typeof entry.keySet === 'string' &&
    entry.discovery.length + entry.keySet.length <= IDENTITY_DOCUMENT_MAX_BYTES &&
    encoder.encode(entry.discovery).length + encoder.encode(entry.keySet).length <= IDENTITY_DOCUMENT_MAX_BYTES;
}

export function createIdentityDiscoveryCache({
  storage, vault, providers, locks = globalThis.navigator?.locks,
  vaultAdapter = createIndexedDbAdapter(), now = () => Date.now()
}) {
  const known = new Map(providers.map(({ id, issuer }) => [id, issuer]));
  function snapshot(time) {
    const raw = storage.getItem(IDENTITY_DISCOVERY_KEY);
    if (!raw) return [];
    // A malformed or newer entry is unavailable as a cache. Preserve its bytes.
    if (raw.length > MAX_SERIALIZED_LENGTH) return null;
    const doc = JSON.parse(raw);
    if (doc?.format !== 1 || !Array.isArray(doc.entries) || doc.entries.length > MAX_ISSUERS) return null;
    return doc.entries.filter(entry => validEntry(entry, known, time));
  }

  async function use(write, action) {
    if (!locks?.request) return null;
    const encrypted = vault.active === true;
    const epoch = vault.epoch;
    const current = () => vault.epoch === epoch && (encrypted
      ? vault.active && !vault.vaultSession?.locked && (!write || vault.exclusive)
      : vault.active === false && vault.protected === false);
    const signal = AbortSignal.timeout(5000);
    const underCacheLock = () => locks.request(CACHE_LOCK, { mode: write ? 'exclusive' : 'shared', signal }, async () => {
      if (!current()) return null;
      if (!encrypted && (await vaultAdapter.readHeader() !== null || !current())) return null;
      const time = now();
      if (!Number.isSafeInteger(time)) return null;
      const entries = snapshot(time);
      if (entries === null) return null;
      const result = action(entries, time);
      if (!write || result === null) return result;
      if (vault.blocked?.includes(IDENTITY_DISCOVERY_KEY) || vault.held?.some(row => row.key === IDENTITY_DISCOVERY_KEY)) return null;
      storage.setItem(IDENTITY_DISCOVERY_KEY, JSON.stringify({ format: 1, entries: result }));
      if (encrypted) await vault.flush();
      return true;
    });
    try {
      if (encrypted) return await (write ? vault.transition('identity-discovery', underCacheLock) : underCacheLock());
      return await locks.request(VAULT_WRITER_LOCK, { mode: 'shared', signal }, underCacheLock);
    } catch {
      return null;
    }
  }

  return {
    read: provider => use(false, entries => entries.find(entry => entry.id === provider.id && entry.issuer === provider.issuer) ?? null),
    write: (provider, { discovery, keySet, expiresAt }) => use(true, (entries, time) => {
      const entry = { id: provider.id, issuer: provider.issuer, fetchedAt: time, expiresAt, discovery, keySet };
      if (!validEntry(entry, known, time)) return null;
      return [entry, ...entries.filter(cached => cached.id !== entry.id)].slice(0, MAX_ISSUERS);
    }),
    remove: id => use(true, entries => entries.filter(entry => entry.id !== id))
  };
}
