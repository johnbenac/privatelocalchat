// Character packages a chosen peer delivered (T1643, Platform T805 store).
// The operator runs Platform's receive CLI on this host; it publishes complete
// entries into a store directory. This bridge only READS that store, and only
// entries marked ready. It shows the peer name from the operator's own peers
// map (never a name inside an offer), re-hashes the bytes before it lists or
// hands them over, and never writes, fetches or admits anything.
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open, readdir, readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { exactLocalOrigin } from './experience-exchange-bridge.mjs';

export const PEER_BRIDGE_PATH = '/plc-experience/v1/peer/';
const READY = /^([0-9a-f]{64})\.ready$/u;
const MAX_ENTRIES = 64;
const MAX_BYTES = 8 * 1024 * 1024;
const noCache = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const send = (res, status, value) => res.writeHead(status, { ...noCache, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
const text = (value, limit = 200) => typeof value === 'string' && value.length > 0 && value.length <= limit;

async function readJson(file, limit = 16 * 1024) {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > limit) throw new Error('refused');
    return JSON.parse(await handle.readFile({ encoding: 'utf8' }));
  } finally { await handle.close(); }
}

async function entryOf(root, name) {
  const key = READY.exec(name)?.[1];
  if (!key) return null;
  try {
    const dir = path.join(root, name);
    const receipt = await readJson(path.join(dir, 'receipt.json'));
    const artifact = receipt?.artifact;
    if (!artifact || !text(artifact.id) || !text(artifact.revision) || !text(artifact.name) ||
        !Number.isSafeInteger(artifact.bytes) || artifact.bytes < 1 || artifact.bytes > MAX_BYTES ||
        !/^[0-9a-f]{64}$/u.test(artifact.sha256 ?? '')) return null;
    const file = path.join(dir, 'bytes');
    const info = await stat(file);
    if (!info.isFile() || info.size !== artifact.bytes) return null;
    // The name of the peer comes only from the operator-written sidecar.
    let peer = null;
    try {
      const sidecar = await readJson(path.join(root, key + '.peer.json'), 2048);
      if (text(sidecar?.peer, 100) && text(sidecar?.name, 100)) peer = { id: sidecar.peer, name: sidecar.name };
    } catch { /* it may be absent for a moment after publication: show no name, never guess one */ }
    return { key, file, artifact, peer, routes: Array.isArray(receipt.routes) ? receipt.routes.filter(r => text(r, 40)).slice(0, 4) : [] };
  } catch { return null; }
}

export function createPeerIntakeBridge({ storeDir } = {}) {
  if (typeof storeDir !== 'string' || !storeDir) throw new TypeError('A peer intake needs a store directory.');

  async function listed() {
    const root = await realpath(storeDir);
    const names = (await readdir(root)).filter(n => READY.test(n)).sort().slice(0, MAX_ENTRIES);
    const found = [];
    for (const name of names) {
      const entry = await entryOf(root, name);
      if (!entry) continue;
      // Re-hash before listing: a changed or substituted file is simply absent.
      const bytes = await readFile(entry.file);
      if (createHash('sha256').update(bytes).digest('hex') !== entry.artifact.sha256) continue;
      found.push({ ...entry, bytes });
    }
    return found;
  }

  async function handle(req, res) {
    if (!req.url.startsWith(PEER_BRIDGE_PATH)) return false;
    if (!exactLocalOrigin(req)) { send(res, 403, { code: 'bridge-origin-refused' }); return true; }
    const action = req.url.slice(PEER_BRIDGE_PATH.length);
    if (!['list', 'read'].includes(action)) { send(res, 404, { code: 'bridge-action-refused' }); return true; }
    if (req.method !== 'POST' || req.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json' ||
        req.headers.authorization || req.headers.cookie) { send(res, 400, { code: 'bridge-request-refused' }); return true; }
    const chunks = []; let length = 0;
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      length += chunk.length;
      if (length > 2048) { res.setHeader('Connection', 'close'); send(res, 400, { code: 'bridge-body-refused' }); return true; }
      chunks.push(chunk);
    }
    let body;
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); } catch { body = null; }
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : null;
    if (!keys || (action === 'list' ? keys.length : keys.length !== 1 || keys[0] !== 'sha256' || !/^[0-9a-f]{64}$/u.test(body.sha256))) {
      send(res, 400, { code: 'bridge-body-refused' }); return true;
    }
    let entries;
    try { entries = await listed(); } catch { send(res, 404, { code: 'peer-intake-unavailable' }); return true; }
    if (action === 'list') {
      send(res, 200, { offers: entries.map(({ artifact, peer, routes }) => ({ id: artifact.id, revision: artifact.revision,
        name: artifact.name, bytes: artifact.bytes, sha256: artifact.sha256, peer, routes })) });
    } else {
      const entry = entries.find(item => item.artifact.sha256 === body.sha256);
      if (!entry) { send(res, 404, { code: 'offer-unavailable' }); return true; }
      res.writeHead(200, { ...noCache, 'Content-Type': 'application/octet-stream', 'Content-Length': entry.bytes.length }).end(entry.bytes);
    }
    return true;
  }
  return Object.freeze({ handle });
}
