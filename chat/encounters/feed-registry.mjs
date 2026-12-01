// Local feed approvals. No network, bearer material or automatic startup.
import { createCoordination, idbBackend } from './coordination.mjs';
import { isId } from './records.mjs';
import { createIndexedDbAdapter } from '../vault/vault-db.mjs';
import { withWriteMode as encryptedWriteMode } from '../vault/vault-store.mjs';
import { createSingleKeyWriteScope } from '../vault/single-key-write-scope.mjs';

export const FEED_REGISTRY_KEY = 'plc.feedRegistry.v1';
const LOCK = 'plc-feed-registry';
const WRITER_LOCK = 'plc-vault-writer';
const MAX_FEEDS = 32;
const MAX_BYTES = 64 * 1024;
const TOKEN = /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/;
const WORD = /^[a-z][a-z0-9-]{0,47}$/;
const SECRET_REF = /^secret:[A-Za-z0-9][A-Za-z0-9._:~-]{0,119}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const encoder = new TextEncoder();

const refuse = code => ({ ok: false, code });
const fits = raw => raw.length <= MAX_BYTES && encoder.encode(raw).length <= MAX_BYTES;
const matches = (re, value) => typeof value === 'string' && re.test(value);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOnly = (value, fields) => record(value) && Object.keys(value).every(key => fields.includes(key));
const revisionOf = value => Number.isSafeInteger(value) && value >= 0;

function canonicalBase(value) {
  if (typeof value !== 'string' || value.length > 1024) return false;
  let url;
  try { url = new URL(value); } catch { return false; }
  const loopback = /^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(url.hostname);
  return (url.protocol === 'https:' || (url.protocol === 'http:' && loopback))
    && value === url.href && !url.username && !url.password && !value.includes('?') && !value.includes('#')
    && !url.hostname.endsWith('.') && url.pathname.endsWith('/')
    && !/%(?:2f|5c)/i.test(url.pathname);
}

function projectFeed(value) {
  if (!hasOnly(value, ['id', 'label', 'baseUrl', 'secretRef', 'approval'])) return null;
  const { id, label, baseUrl, secretRef, approval } = value;
  if (!matches(TOKEN, id) || typeof label !== 'string' || !label.trim() || label.length > 80 || CONTROL.test(label)
      || !canonicalBase(baseUrl) || (secretRef !== undefined && !matches(SECRET_REF, secretRef))
      || !hasOnly(approval, ['sourceId', 'policyId', 'policyRevision', 'kind', 'sourceAudience', 'thread', 'speaker', 'audience'])) return null;
  const { sourceId, policyId, policyRevision, kind, sourceAudience, thread, speaker, audience } = approval;
  if (!matches(TOKEN, sourceId) || !matches(TOKEN, policyId) || !revisionOf(policyRevision) || !policyRevision
      || kind !== 'report' || !matches(WORD, sourceAudience) || !isId(thread) || !isId(speaker)
      || !Array.isArray(audience) || !audience.length || audience.length > 64
      || [...audience].some(id => !isId(id)) || new Set(audience).size !== audience.length) return null;
  return {
    id, label, baseUrl, ...(secretRef === undefined ? {} : { secretRef }),
    approval: { sourceId, policyId, policyRevision, kind, sourceAudience, thread, speaker, audience: [...audience] },
  };
}

function decode(raw) {
  if (raw === null) return { ok: true, revision: 0, feeds: [] };
  if (typeof raw !== 'string' || !fits(raw)) return refuse('malformed');
  let document;
  try { document = JSON.parse(raw); } catch { return refuse('malformed'); }
  if (Number.isSafeInteger(document?.format) && document.format > 1) return refuse('newer-format');
  if (!hasOnly(document, ['format', 'revision', 'feeds']) || document.format !== 1
      || !revisionOf(document.revision) || !Array.isArray(document.feeds) || document.feeds.length > MAX_FEEDS) return refuse('malformed');
  const feeds = document.feeds.map(projectFeed);
  if (feeds.some(feed => !feed) || new Set(feeds.map(feed => feed.id)).size !== feeds.length) return refuse('malformed');
  return { ok: true, revision: document.revision, feeds };
}

export function createFeedRegistryCoordination(storage, idb = globalThis.indexedDB) {
  if (!idb || !globalThis.crypto?.subtle) return null;
  return createCoordination({
    backend: idbBackend(idb, { name: 'plc-feeds-coord' }),
    keys: [FEED_REGISTRY_KEY],
    read: key => storage.getItem(key),
    // A nonempty saved registry can be a stale pre-vault view after disable.
    // Off-migration must stage a proof of the restored value before use.
    hasIntent: () => storage.getItem(FEED_REGISTRY_KEY) !== null,
  });
}

export function createFeedRegistryStore({
  storage, vault, locks = globalThis.navigator?.locks,
  coordination = createFeedRegistryCoordination(storage),
  vaultAdapter = createIndexedDbAdapter(), withWriteMode = encryptedWriteMode, waitMs = 10000, allowProtected = true,
} = {}) {
  const key = FEED_REGISTRY_KEY;
  const writeScope = createSingleKeyWriteScope({ storage, vault, withWriteMode, key, feature: LOCK, coordination });

  function access(encrypted) {
    if (encrypted && !allowProtected) return 'vault-protected';
    if (!vault || (encrypted
      ? vault.active !== true || storage !== vault.local
      : vault.active !== false || vault.protected !== false)) return 'vault-protected';
    if ((encrypted && !vault.exclusive) || vault.readOnly || vault.blocked?.includes(key)
        || vault.held?.some(item => item.key === key)) return 'read-only';
    return null;
  }

  async function underAuthority(run, { stable = false } = {}) {
    if (!locks?.request) return refuse('unsupported');
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const timer = setTimeout(() => controller.abort(), waitMs);
    let attempted = false;
    try {
      const encrypted = vault?.active === true;
      const why = access(encrypted);
      if (why) return refuse(why);
      const epoch = vault.epoch;
      const fence = encrypted ? vault.fence?.() : null;
      const guard = () => vault.epoch === epoch && !access(encrypted)
        && (!fence || vault.isCurrent?.(fence) === true);

      const withRegistry = mode => locks.request(LOCK, options, async () => {
        clearTimeout(timer);
        if (!guard()) return refuse('authority');
        if (!encrypted) {
          let header;
          try { header = await vaultAdapter.readHeader(); }
          catch { return refuse('vault-state-unconfirmed'); }
          if (header !== null) return refuse('vault-protected');
          if (!guard()) return refuse('authority');
        }
        if (stable && !encrypted) {
          if (!coordination) return refuse('no-coordination');
          const proof = await coordination.acquire();
          if (!proof.ok) return refuse(proof.code || 'stale-view');
          if (proof.pending) return refuse('recovery-unproven');
          if (!guard()) return refuse('authority');
        }
        const raw = (await mode.readDurable([key]))[key];
        if (!guard()) return refuse('authority');
        const state = decode(raw);
        if (!state.ok) return state;
        const save = async feeds => {
          if (state.revision === Number.MAX_SAFE_INTEGER) return refuse('revision-exhausted');
          const revision = state.revision + 1;
          const next = JSON.stringify({ format: 1, revision, feeds });
          if (!fits(next)) return refuse('too-large');
          attempted = true;
          const receipt = await mode.putKV(key, raw, next);
          if (receipt.status === 'not-written') return refuse(receipt.reason || 'write-refused');
          if (receipt.status !== 'committed' || receipt.observed !== next || !guard()) return refuse('unconfirmed');
          return { ok: true, revision };
        };
        return run(state, { guard, save });
      });

      if (encrypted) {
        if (typeof vault.transition !== 'function') return refuse('unsupported');
        return await vault.transition('feed-registry', () => writeScope(withRegistry, { guard }));
      }
      return await locks.request(WRITER_LOCK, { ...options, mode: 'shared' }, () =>
        writeScope(withRegistry, { guard }));
    } catch (error) {
      if (attempted) return refuse('unconfirmed');
      return refuse(error?.name === 'AbortError' ? 'busy' : error?.code || 'unreadable');
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    read: () => underAuthority(state => state, { stable: true }),
    approve(value) {
      const feed = projectFeed(value);
      if (!feed) return Promise.resolve(refuse('invalid-feed'));
      return underAuthority(({ revision, feeds }, { save }) => {
        const prior = feeds.find(item => item.id === feed.id);
        if (!prior && feeds.length >= MAX_FEEDS) return refuse('feed-limit');
        return prior && JSON.stringify(prior) === JSON.stringify(feed)
          ? { ok: true, revision }
          : save(prior ? feeds.map(item => item.id === feed.id ? feed : item) : [...feeds, feed]);
      });
    },
    revoke(id) {
      if (!matches(TOKEN, id)) return Promise.resolve(refuse('invalid-feed'));
      return underAuthority(({ revision, feeds }, { save }) => {
        const remaining = feeds.filter(feed => feed.id !== id);
        return remaining.length === feeds.length ? { ok: true, revision } : save(remaining);
      });
    },
    // Call only short, local admission here. Fetch and secret resolution belong
    // outside the lock. A queued revoke and a new admission share one order.
    withFeed(id, callback, { expectedRevision } = {}) {
      if (!matches(TOKEN, id) || typeof callback !== 'function'
          || (expectedRevision !== undefined && !revisionOf(expectedRevision))) return Promise.resolve(refuse('invalid-feed'));
      return underAuthority(async ({ revision, feeds }, { guard }) => {
        const feed = feeds.find(feed => feed.id === id);
        if (!feed || (expectedRevision !== undefined && expectedRevision !== revision)) return refuse('feed-not-approved');
        let open = true;
        try {
          const value = await callback(feed, { revision, guard: () => open && guard() });
          return guard() ? { ok: true, value } : refuse('authority');
        } finally {
          open = false;
        }
      }, { stable: true });
    },
  };
}
