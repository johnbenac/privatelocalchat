// Sealed files and a private direct endpoint for selected reports (T820).
// The operator's grant and pair key stay in this Node process. The page sees
// only what was verified for its recipient, and only through its own loopback
// origin. Nothing here admits anything: the person decides in the app.
import { createHash, timingSafeEqual } from 'node:crypto';
import {
  MAX_PACKET_BYTES, MEDIA_TYPE, ExchangeRefusal, openTransfer, receiveDirectTransfer, sealTransfer, selectMemory, selectResource,
  selectThreads, sendDirectTransfer, transferStillAuthorized,
} from '../vendor/private-exchange/index.mjs';
import { exactLocalOrigin } from './experience-exchange-bridge.mjs';

export const TRANSFER_BRIDGE_PATH = '/plc-experience/v1/transfer/';
const JSON_LIMIT = 16 * 1024;
const INBOX_LIMIT = 32;
// Selected chats, memory, presets, workflow and character bytes (T846): described and served as bytes;
// the page checks and previews them with the pinned browser entry. Never `usable` as a report.
export const EXCHANGE_KINDS = Object.freeze(['history', 'memory', 'workflow', 'character']);
const noCache = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
const ACTIONS = new Map([
  ['profile', []], ['inbox', []], ['read', ['operationId', 'id']], ['discard', ['operationId']], ['import', null], ['prepare', null], ['send', null],
]);

function send(res, status, value) {
  res.writeHead(status, { ...noCache, 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value));
}

async function collect(req, limit) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) return null;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

function changeOf(item) {
  return item.change.kind === 'put' ? 'put' : item.change.kind === 'correct' ? 'correct' : 'tombstone';
}

function describe(opened) {
  return {
    operationId: opened.operationId,
    sender: opened.sender,
    items: opened.entries.map(item => item.kind === 'selected-report'
      ? { id: item.id, kind: item.kind, revision: item.source.revision, change: changeOf(item),
        previous: item.change.previous, byteCount: item.object?.byteCount ?? 0,
        sha256: item.object?.sha256 ?? null, usable: true }
      : EXCHANGE_KINDS.includes(item.kind) && item.bytes
        ? { id: item.id, kind: item.kind, usable: false, exchange: true, revision: item.source.revision,
          byteCount: item.object.byteCount, sha256: item.object.sha256 }
        : { id: item.id, kind: item.kind, usable: false, omitted: 'not-a-selected-report' }),
  };
}

const digestOf = opened => createHash('sha256').update(JSON.stringify(opened.entries.map(item =>
  [item.id, item.source.revision, item.object?.sha256 ?? null]))).digest('hex');

// authority() -> { grant, key, bearer? } for the recipient now, or null.
// sendTarget() -> { origin, bearer } of the one private endpoint the operator configured, or null.
export function createPrivateTransferBridge({ authority, now = Date.now, sendTarget = null } = {}) {
  if (typeof authority !== 'function') throw new TypeError('A transfer bridge needs a current authority.');
  const inbox = new Map();

  function keep(opened, via) {
    const held = inbox.get(opened.operationId);
    if (held) return held.digest === digestOf(opened);
    if (inbox.size >= INBOX_LIMIT) inbox.delete(inbox.keys().next().value);
    inbox.set(opened.operationId, { opened, via, digest: digestOf(opened) });
    return true;
  }

  async function current() {
    const bound = await authority();
    return bound?.grant && bound.key instanceof Uint8Array ? bound : null;
  }

  async function stillGood(held) {
    const bound = await current();
    return Boolean(bound) && transferStillAuthorized(held.opened, bound.grant, now());
  }

  // Direct endpoint: authenticate the bearer against the configured one, then
  // verify. A sender's relay or introducer never holds the pair key.
  function direct(request) {
    return receiveDirectTransfer(request, {
      now,
      async authorize(incoming) {
        const bound = await current();
        const given = /^Bearer ([A-Za-z0-9_-]{32,128})$/u.exec(incoming.headers.get('Authorization') ?? '')?.[1];
        if (!bound || typeof bound.bearer !== 'string' || !given) return null;
        const a = Buffer.from(given);
        const b = Buffer.from(bound.bearer);
        return a.length === b.length && timingSafeEqual(a, b) ? bound : null;
      },
      onVerified(opened) { keep(opened, 'endpoint'); },
    });
  }

  async function handle(req, res) {
    if (!req.url.startsWith(TRANSFER_BRIDGE_PATH)) return false;
    if (!exactLocalOrigin(req)) { send(res, 403, { code: 'bridge-origin-refused' }); return true; }
    const action = req.url.slice(TRANSFER_BRIDGE_PATH.length);
    if (!ACTIONS.has(action)) { send(res, 404, { code: 'bridge-action-refused' }); return true; }
    const type = req.headers['content-type']?.split(';', 1)[0].trim();
    if (req.method !== 'POST' || req.headers.authorization || req.headers.cookie ||
        type !== (action === 'import' || action === 'prepare' || action === 'send' ? 'application/octet-stream' : 'application/json')) {
      send(res, 400, { code: 'bridge-request-refused' });
      return true;
    }
    const raw = await collect(req, action === 'import' || action === 'prepare' || action === 'send' ? MAX_PACKET_BYTES : JSON_LIMIT);
    if (!raw) { res.setHeader('Connection', 'close'); send(res, 400, { code: 'bridge-body-refused' }); return true; }
    let body = {};
    if (action !== 'import' && action !== 'prepare' && action !== 'send') {
      try { body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); }
      catch { body = null; }
      const required = ACTIONS.get(action);
      if (!body || typeof body !== 'object' || Array.isArray(body) ||
          Object.keys(body).length !== required.length || required.some(k => typeof body[k] !== 'string')) {
        send(res, 400, { code: 'bridge-body-refused' });
        return true;
      }
    }
    const bound = await current();
    if (!bound) { send(res, 404, { code: 'transfer-unavailable' }); return true; }
    if (action === 'profile') {
      // One source system for reports, or none: a grant naming several is not attached silently.
      const systems = [...new Set((bound.grant.resources ?? []).filter(r => r.kind === 'selected-report').map(r => r.sourceSystem))];
      send(res, 200, { recipient: bound.grant.recipient, sender: bound.grant.sender, epoch: bound.grant.epoch,
        sourceSystem: systems.length === 1 ? systems[0] : null,
        ...(typeof sendTarget === 'function' && await sendTarget() ? { directSend: true } : {}) });
    } else if (action === 'prepare' || action === 'send') {
      // Sending: the page names what the person chose; this process seals it under the operator's grant,
      // so only items the grant already covers can leave. The page never holds the key. `send` hands the
      // sealed packet to the one private endpoint the operator configured; the page never names an address.
      let choice;
      try { choice = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw)); } catch { choice = null; }
      if (!choice || typeof choice !== 'object' || Array.isArray(choice)) { send(res, 400, { code: 'bridge-body-refused' }); return true; }
      try {
        const entries = [];
        if (Array.isArray(choice.threadIds) && choice.threadIds.length) entries.push(...selectThreads(choice.history, choice.threadIds, { app: choice.app, now: now() }));
        if ((choice.memory?.length || choice.presets?.length)) entries.push(selectMemory(choice.backup, { memory: choice.memory ?? [], presets: choice.presets ?? [] }));
        for (const item of Array.isArray(choice.resources) ? choice.resources : []) {
          if (typeof item?.id !== 'string' || typeof item.text !== 'string') throw new ExchangeRefusal('not-selectable', 'A selected item is not readable.');
          entries.push(selectResource(item.kind, item.id, Buffer.from(item.text, 'utf8')));
        }
        if (!entries.length) throw new ExchangeRefusal('not-selectable', 'Nothing was selected.');
        entries.sort((a, b) => (a.id < b.id ? -1 : 1));
        const operationId = (action === 'send' ? 'endpoint:' : 'file:') + createHash('sha256').update(JSON.stringify(entries.map(e => e.object.sha256))).digest('hex').slice(0, 24);
        const sealed = sealTransfer({ operationId, entries }, { grant: bound.grant, key: bound.key, now: now() });
        if (!sealed.ok) send(res, 422, { code: 'transfer-refused' });
        else if (action === 'prepare') res.writeHead(200, { ...noCache, 'Content-Type': 'application/octet-stream', 'Content-Length': sealed.packet.byteLength }).end(Buffer.from(sealed.packet));
        else {
          const target = typeof sendTarget === 'function' ? await sendTarget() : null;
          if (!target) { send(res, 404, { code: 'send-unavailable' }); return true; }
          let delivered = false;
          try {
            const answer = await sendDirectTransfer(target.origin, sealed.packet, { bearer: target.bearer, signal: AbortSignal.timeout(15000) });
            const body = await answer.json();
            delivered = answer.ok && body?.ok === true && body.operationId === operationId;
          } catch { delivered = false; }
          // one answer for every failure: an unreachable, refusing or wrong endpoint is not told apart
          if (delivered) send(res, 200, { ok: true, operationId }); else send(res, 502, { code: 'send-failed' });
        }
      } catch (error) {
        send(res, 422, { code: error instanceof ExchangeRefusal ? error.code : 'transfer-refused', message: error instanceof ExchangeRefusal ? error.message : undefined });
      }
    } else if (action === 'import') {
      const opened = await openTransfer(new Uint8Array(raw), { grant: bound.grant, key: bound.key, now: now() });
      // One answer for every cause: a wrong key, recipient, epoch or tamper must not be told apart.
      if (!opened.ok) send(res, 422, { code: 'transfer-refused' });
      else if (!keep(opened, 'file')) send(res, 409, { code: 'transfer-conflict' });
      else send(res, 200, describe(opened));
    } else if (action === 'inbox') {
      const live = [];
      for (const [id, held] of inbox) {
        if (await stillGood(held)) live.push(describe(held.opened)); else inbox.delete(id);
      }
      send(res, 200, { operations: live });
    } else if (action === 'discard') {
      inbox.delete(body.operationId);
      send(res, 200, { ok: true });
    } else {
      const held = inbox.get(body.operationId);
      const item = held?.opened.entries.find(entry => entry.id === body.id &&
        (entry.kind === 'selected-report' || EXCHANGE_KINDS.includes(entry.kind)));
      if (!held || !item?.bytes || !await stillGood(held)) { send(res, 404, { code: 'transfer-unavailable' }); return true; }
      res.writeHead(200, { ...noCache, 'Content-Type': 'application/octet-stream',
        'Content-Length': item.bytes.byteLength }).end(Buffer.from(item.bytes));
    }
    return true;
  }

  return Object.freeze({ handle, direct, MEDIA_TYPE });
}
