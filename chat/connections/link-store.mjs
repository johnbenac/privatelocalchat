// The plain writer for identity links. The caller supplies the app storage
// wrapper and vault status. Link verification and future encrypted writes
// have separate entry points.
import { createCoordination, idbBackend } from '../encounters/coordination.mjs';
import { createSingleKeyWriteScope } from '../vault/single-key-write-scope.mjs';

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

function decode(raw) {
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

function makeCoordination(storage) {
  const idb = globalThis.indexedDB;
  if (!idb || !globalThis.crypto?.subtle) return null;
  return createCoordination({
    backend: idbBackend(idb, { name: 'plc-connections-coord' }),
    keys: [IDENTITY_LINKS_KEY],
    read: key => storage.getItem(key)
  });
}

export function createIdentityLinkStore({
  storage,
  vault,
  locks = globalThis.navigator?.locks,
  coordination = makeCoordination(storage),
  newId = () => globalThis.crypto.randomUUID(),
  waitMs = 10000
} = {}) {
  const key = IDENTITY_LINKS_KEY;
  const runWrite = createSingleKeyWriteScope({ storage, vault, key, feature: FEATURE_LOCK, coordination });

  function isPlain() {
    return vault?.active === false && vault?.protected === false;
  }

  function beforeWrite() {
    if (!isPlain()) return 'vault-protected';
    if (vault.readOnly || vault.blocked?.includes(key) || vault.held?.some(item => item.key === key)) {
      return 'read-only';
    }
    return null;
  }

  function read() {
    try {
      if (!isPlain()) return refuse('vault-protected');
      const result = decode(storage.getItem(key));
      return result.ok ? { ok: true, links: result.document.links.map(fieldsOf) } : result;
    } catch {
      return refuse('unreadable');
    }
  }

  async function mutate(plan) {
    if (!locks?.request) return refuse('unsupported');
    const controller = new AbortController();
    let attempted = false;
    const timer = setTimeout(() => controller.abort(), waitMs);
    try {
      const blocked = beforeWrite();
      if (blocked) return refuse(blocked);
      const epoch = vault.epoch;
      const guard = () => vault.epoch === epoch && beforeWrite() === null;
      return await runWrite(mode => locks.request(FEATURE_LOCK, { signal: controller.signal }, async () => {
        clearTimeout(timer);
        if (!guard()) return refuse(beforeWrite() || 'authority');
        const raw = (await mode.readDurable([key]))[key];
        if (!guard()) return refuse(beforeWrite() || 'authority');
        const current = decode(raw);
        if (!current.ok) return current;
        const { outcome, links } = plan(current.document.links);
        if (!links) return outcome;
        const next = JSON.stringify({ ...current.document, links });
        if (exceedsLimit(next)) return refuse('too-large');
        attempted = true;
        const receipt = await mode.putKV(key, raw, next);
        if (receipt.status === 'not-written') return refuse(beforeWrite() || receipt.reason || 'write-refused');
        if (receipt.status !== 'committed' || receipt.observed !== next || !guard()) return refuse('unconfirmed');
        return outcome;
      }), { guard });
    } catch (error) {
      if (error?.name === 'AbortError') return refuse('busy');
      return refuse(attempted ? 'unconfirmed' : error?.code || 'unreadable');
    } finally {
      clearTimeout(timer);
    }
  }

  function add(value) {
    if (!isCandidate(value)) return Promise.resolve(refuse('invalid-link'));
    // Project just the admitted fields. No handoff material or display data is
    // accepted for storage, even if a caller passed extra fields.
    const candidate = { issuer: value.issuer, subject: value.subject, linkedAt: value.linkedAt, via: 'handoff' };
    return mutate(links => {
      const existing = links.find(link => keyFor(link) === keyFor(candidate));
      if (existing) return { outcome: { ok: true, status: 'already-linked', link: fieldsOf(existing) } };
      if (links.length >= MAX_LINKS) return { outcome: refuse('link-limit') };

      let id;
      try { id = newId(); } catch { return { outcome: refuse('id-unavailable') }; }
      if (!isId(id) || links.some(link => link.id === id)) return { outcome: refuse('id-unavailable') };
      const link = { id, ...candidate };
      return { outcome: { ok: true, status: 'linked', link }, links: [...links, link] };
    });
  }

  function remove(id) {
    if (!isId(id)) return Promise.resolve(refuse('invalid-link'));
    return mutate(links => {
      const next = links.filter(link => link.id !== id);
      if (next.length === links.length) return { outcome: { ok: true, status: 'absent' } };
      return { outcome: { ok: true, status: 'removed' }, links: next };
    });
  }

  return { read, add, remove };
}
