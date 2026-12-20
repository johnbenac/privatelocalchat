// The coordinated writer for identity links. The caller supplies the app storage
// wrapper and vault status. Link verification has a separate entry point.
import { createCoordination, idbBackend } from '../encounters/coordination.mjs';
import { createSingleKeyWriteScope } from '../vault/single-key-write-scope.mjs';
import { createIndexedDbAdapter } from '../vault/vault-db.mjs';
import { VAULT_WRITER_LOCK } from '../vault/vault-store.mjs';

export const IDENTITY_LINKS_KEY = 'plc.identityLinks.v1';
export const IDENTITY_LINKS_FORMAT = 1;
const FEATURE_LOCK = 'plc-connections';
const MAX_LINKS = 8;
const MAX_BYTES = 16 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._~:-]{0,127}$/;
const encoder = new TextEncoder();

const refuse = code => ({ ok: false, code });
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const isId = value => typeof value === 'string' && ID.test(value);
const keyFor = ({ issuer, subject }) => JSON.stringify([issuer, subject]);
const isCandidate = link => isObject(link) && isId(link.issuer) && isId(link.subject)
  && Number.isSafeInteger(link.linkedAt) && link.linkedAt >= 0 && link.via === 'handoff';
const fieldsOf = ({ id, issuer, subject, linkedAt, via }) => ({ id, issuer, subject, linkedAt, via });
const exceedsLimit = raw => raw.length > MAX_BYTES || encoder.encode(raw).length > MAX_BYTES;

export function decodeIdentityLinks(raw) {
  if (raw === null) return { ok: true, document: { format: IDENTITY_LINKS_FORMAT, links: [] } };
  if (typeof raw !== 'string') return refuse('malformed');
  if (exceedsLimit(raw)) return refuse('too-large');
  let document;
  try {
    document = JSON.parse(raw);
  } catch {
    return refuse('malformed');
  }
  if (!isObject(document)) return refuse('malformed');
  if (Number.isSafeInteger(document.format) && document.format > IDENTITY_LINKS_FORMAT) {
    return refuse('newer-format');
  }
  if (document.format !== IDENTITY_LINKS_FORMAT || !Array.isArray(document.links)
      || document.links.length > MAX_LINKS) return refuse('malformed');

  const ids = new Set();
  const pairs = new Set();
  for (const link of document.links) {
    if (!isCandidate(link) || !isId(link.id) || ids.has(link.id)) return refuse('malformed');
    const pair = keyFor(link);
    if (pairs.has(pair)) return refuse('malformed');
    ids.add(link.id);
    pairs.add(pair);
  }
  return { ok: true, document };
}

export function createIdentityLinkCoordination(storage, idb = globalThis.indexedDB) {
  if (!idb || !globalThis.crypto?.subtle) return null;
  return createCoordination({
    backend: idbBackend(idb, { name: 'plc-connections-coord' }),
    keys: [IDENTITY_LINKS_KEY],
    read: key => storage.getItem(key)
  });
}

export function withIdentityLinkFeatureLock(locks, run, options = {}) {
  return locks.request(FEATURE_LOCK, options, run);
}

export function createIdentityLinkStore({
  storage,
  vault,
  locks = globalThis.navigator?.locks,
  coordination = createIdentityLinkCoordination(storage),
  vaultAdapter = createIndexedDbAdapter(),
  newId = () => globalThis.crypto.randomUUID(),
  waitMs = 10000,
  now = () => Date.now()
} = {}) {
  const key = IDENTITY_LINKS_KEY;
  const runPlainWrite = createSingleKeyWriteScope({ storage, vault, key, feature: FEATURE_LOCK, coordination });

  function isPlain() {
    return vault?.active === false && vault?.protected === false;
  }

  function isEncrypted() {
    return vault?.active === true && storage === vault.local && typeof vault.withIdentityLinkWrite === 'function';
  }

  function beforeWrite(encrypted) {
    if (encrypted ? !isEncrypted() : !isPlain()) return 'vault-protected';
    if (encrypted && vault.exclusive !== true) return 'read-only';
    if (vault.readOnly || vault.blocked?.includes(key) || vault.held?.some(item => item.key === key)) {
      return 'read-only';
    }
    return null;
  }

  async function read() {
    let timer;
    try {
      const encrypted = isEncrypted();
      if (!encrypted && !isPlain()) return refuse('vault-protected');
      const epoch = vault.epoch;
      const fence = encrypted ? vault.fence?.() : null;
      const stateChanged = () => {
        if (encrypted ? !isEncrypted() : !isPlain()) return 'vault-protected';
        if (fence && vault.isCurrent?.(fence) === false) return 'vault-protected';
        return vault.epoch === epoch ? null : 'authority';
      };
      const readValue = () => {
        const changed = stateChanged();
        if (changed) return refuse(changed);
        const raw = storage.getItem(key);
        const after = stateChanged();
        if (after) return refuse(after);
        const result = decodeIdentityLinks(raw);
        return result.ok ? { ok: true, links: result.document.links.map(fieldsOf) } : result;
      };

      // Unlocked readers use the vault's in-memory view, even without a writer
      // lease. The plain path must check durable authority before touching bytes.
      if (encrypted) return readValue();
      if (!locks?.request) return refuse('unsupported');

      const controller = new AbortController();
      timer = setTimeout(() => controller.abort(), waitMs);
      const options = { signal: controller.signal };
      return await locks.request(VAULT_WRITER_LOCK, { ...options, mode: 'shared' }, () =>
        withIdentityLinkFeatureLock(locks, async () => {
          clearTimeout(timer);
          const changed = stateChanged();
          if (changed) return refuse(changed);
          let header;
          try { header = await vaultAdapter.readHeader(); }
          catch { return refuse('vault-state-unconfirmed'); }
          if (header !== null) return refuse('vault-protected');
          return readValue();
        }, options));
    } catch (error) {
      return refuse(error?.name === 'AbortError' ? 'busy' : 'unreadable');
    } finally {
      clearTimeout(timer);
    }
  }

  // Link IDs identify this particular pair of local link records. If an
  // older build unlinks one, or a crash interrupts cleanup, a stale record
  // cannot attach to a later sign-in with the same issuer and subject.
  function evidence(raw) {
    if (raw === null) return { format: 1, records: [] };
    const doc = JSON.parse(raw);
    if (doc?.format !== 1 || !Array.isArray(doc.records) ||
        !doc.records.every(r => Array.isArray(r?.linkIds) && r.linkIds.length === 2 &&
          r.linkIds.every(isId) && r.linkIds[0] !== r.linkIds[1])) throw new Error('Unknown confirmation format');
    return doc;
  }

  function confirmations() {
    try {
      if (!isEncrypted()) return [];
      const current = decodeIdentityLinks(storage.getItem(key));
      if (!current.ok) return [];
      const ids = new Set(current.document.links.map(link => link.id));
      return evidence(vault.identityCorrespondence()).records.filter(r => r.linkIds.every(id => ids.has(id)));
    } catch { return []; }
  }

  async function confirm(proof) {
    if (!isEncrypted()) return refuse('vault-protected');
    const epoch = vault.epoch;
    try {
      const { isVerifiedCorrespondence } = await import('./correspondence.mjs');
      if (!isVerifiedCorrespondence(proof)) return refuse('invalid-confirmation');
    } catch { return refuse('invalid-confirmation'); }
    const current = () => {
      const time = now();
      return epoch === vault.epoch && isEncrypted() && Number.isSafeInteger(time) &&
        time >= 0 && time < proof.validUntil;
    };
    return mutate(links => {
      if (!proof.links.every(item => links.some(link =>
        link.id === item.id && keyFor(link) === keyFor(item) && link.linkedAt === item.linkedAt))) {
        return { outcome: refuse('link-changed') };
      }
      const previous = vault.identityCorrespondence();
      const doc = evidence(previous);
      const records = doc.records.filter(r => r.linkIds.every(id => links.some(link => link.id === id)));
      if (records.some(r => r.statementId === proof.statementId)) return { outcome: refuse('replayed') };
      const pair = records.findIndex(r => r.linkIds.every(id => proof.linkIds.includes(id)));
      if (pair !== -1) {
        if (!(records[pair].validUntil <= now())) return { outcome: refuse('already-confirmed') };
        records.splice(pair, 1);
      }
      const { id, statementId, linkIds, validUntil, bundle } = proof;
      records.push({ id, statementId, linkIds, validUntil, bundle });
      const next = JSON.stringify({ ...doc, records });
      return { outcome: { ok: true, status: 'confirmed' }, confirmation: { previous, next } };
    }, current);
  }

  async function mutate(plan, beforeCommit) {
    if (beforeCommit && !beforeCommit()) return refuse('handoff-expired');
    if (!locks?.request) return refuse('unsupported');
    const controller = new AbortController();
    let attempted = false;
    const timer = setTimeout(() => controller.abort(), waitMs);
    try {
      const encrypted = isEncrypted();
      const blocked = beforeWrite(encrypted);
      if (blocked) return refuse(blocked);
      const epoch = vault.epoch;
      const guard = () => vault.epoch === epoch && beforeWrite(encrypted) === null;
      const underFeatureLock = async mode => withIdentityLinkFeatureLock(locks, async () => {
        clearTimeout(timer);
        if (!guard()) return refuse(beforeWrite(encrypted) || 'authority');
        if (beforeCommit && !beforeCommit()) return refuse('handoff-expired');
        if (!encrypted) {
          let header;
          try { header = await vaultAdapter.readHeader(); }
          catch { return refuse('vault-state-unconfirmed'); }
          if (header !== null) return refuse('vault-protected');
          if (!guard()) return refuse(beforeWrite(encrypted) || 'authority');
        }
        const raw = (await mode.readDurable([key]))[key];
        if (!guard()) return refuse(beforeWrite(encrypted) || 'authority');
        if (beforeCommit && !beforeCommit()) return refuse('handoff-expired');
        const current = decodeIdentityLinks(raw);
        if (!current.ok) return current;
        const { outcome, links, confirmation } = plan(current.document.links);
        if (confirmation) {
          if (!encrypted || !beforeCommit()) return refuse('vault-protected');
          attempted = true;
          await mode.putCorrespondence(confirmation.previous, confirmation.next, beforeCommit);
          return guard() ? outcome : refuse('unconfirmed');
        }
        if (!links) return outcome;
        const next = JSON.stringify({ ...current.document, links });
        if (exceedsLimit(next)) return refuse('too-large');
        attempted = true;
        const receipt = await mode.putKV(key, raw, next, { beforeCommit });
        if (receipt.status === 'not-written') return refuse(beforeWrite(encrypted) || receipt.reason || 'write-refused');
        if (receipt.status !== 'committed' || receipt.observed !== next || !guard()) return refuse('unconfirmed');
        if (encrypted && outcome.status === 'removed') {
          const previous = vault.identityCorrespondence?.() ?? null;
          if (previous !== null) {
            const doc = evidence(previous);
            const ids = new Set(links.map(link => link.id));
            const records = doc.records.filter(r => r.linkIds.every(id => ids.has(id)));
            if (records.length !== doc.records.length) {
              await mode.putCorrespondence(previous, records.length ? JSON.stringify({ ...doc, records }) : null);
            }
          }
        }
        return outcome;
      }, { signal: controller.signal });
      if (encrypted) return await vault.withIdentityLinkWrite({ guard }, underFeatureLock);
      // The vault's exclusive writer claim fences both enable and disable. A
      // plain save holds a shared claim in the same lock order as transitions.
      return await locks.request(VAULT_WRITER_LOCK, { mode: 'shared', signal: controller.signal }, () =>
        runPlainWrite(underFeatureLock, { guard }));
    } catch (error) {
      if (error?.name === 'AbortError') return refuse('busy');
      return refuse(attempted ? 'unconfirmed' : error?.code || 'unreadable');
    } finally {
      clearTimeout(timer);
    }
  }

  async function add(proof) {
    // The verifier ships only in a configured site. Neutral builds can still
    // read and protect an existing document, but cannot verify or add a link.
    if (!isObject(proof)) return refuse('invalid-link');
    let verified;
    try { verified = (await import('./identity-flow.mjs')).isVerifiedIdentityHandoff(proof); }
    catch { return refuse('invalid-link'); }
    if (!verified || !isCandidate(proof.link)) return refuse('invalid-link');
    const { link: candidate, validUntil } = proof;
    let expired = false;
    const beforeCommit = () => {
      if (expired) return false;
      let time;
      try { time = now(); } catch { /* refuse an unavailable clock */ }
      expired = !Number.isSafeInteger(time) || time < candidate.linkedAt || time >= validUntil;
      return !expired;
    };
    return mutate(links => {
      const existing = links.find(link => keyFor(link) === keyFor(candidate));
      if (existing) return { outcome: { ok: true, status: 'already-linked', link: fieldsOf(existing) } };
      if (links.length >= MAX_LINKS) return { outcome: refuse('link-limit') };

      let id;
      try { id = newId(); } catch { return { outcome: refuse('id-unavailable') }; }
      if (!isId(id) || links.some(link => link.id === id)) return { outcome: refuse('id-unavailable') };
      const link = { id, ...candidate };
      return { outcome: { ok: true, status: 'linked', link }, links: [...links, link] };
    }, beforeCommit);
  }

  function remove(id) {
    if (!isId(id)) return Promise.resolve(refuse('invalid-link'));
    return mutate(links => {
      const next = links.filter(link => link.id !== id);
      if (next.length === links.length) return { outcome: { ok: true, status: 'absent' } };
      return { outcome: { ok: true, status: 'removed' }, links: next };
    });
  }

  return { read, add, remove, confirm, confirmations };
}
