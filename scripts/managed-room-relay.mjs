import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { chmodSync, openSync, closeSync } from 'node:fs';

export const managedRoomPath = '/v1/plc-room';
const actions = new Set(['room-join', 'room-read', 'room-post', 'asset-read']);
const maxBytes = 16384;
const validString = (value, limit) => typeof value === 'string' && value.trim() && value.length <= limit;
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(value);
const validOrigin = value => new URL(value).protocol === 'https:' && new URL(value).origin === value;
const validIdentity = result => result?.ok === true && validString(result.participantId, 200) &&
  Number.isSafeInteger(result.epoch) && result.epoch >= 0 && Number.isSafeInteger(result.expires);
const response = (body, status = 200) => Response.json(body, {
  status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
});
const refused = () => response({ ok: false, state: 'closed' }, 403);
const matches = (left, right) => right && left.participantId === right.participantId && left.epoch === right.epoch;

export function createManagedRoomAuthority({ bridgeOrigin, receiverOrigin, fetchRequest = fetch }) {
  if (![bridgeOrigin, receiverOrigin].every(validOrigin)) throw new TypeError('Expected exact HTTPS origins');
  return async ({ session, operation, scope, origin, signal }) => {
    if (origin !== receiverOrigin || !actions.has(operation)) return null;
    const result = await fetchRequest(bridgeOrigin + '/v1/managed-guests/room-check', {
      method: 'POST',
      headers: { Origin: receiverOrigin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session, ...scope, action: operation }),
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
    });
    if (result.status !== 200) return null;
    const value = await result.json();
    if (!validIdentity(value) || value.action !== operation ||
        !Object.entries(scope).every(([key, expected]) => value[key] === expected)) return null;
    return value;
  };
}

export function openManagedRoomStore(filename, scope) {
  closeSync(openSync(filename, 'a', 0o600));
  chmodSync(filename, 0o600);
  const db = new DatabaseSync(filename);
  db.exec(`PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS members (
      room TEXT, id TEXT, epoch INTEGER, label TEXT, PRIMARY KEY(room, id)
    );
    CREATE TABLE IF NOT EXISTS posts (
      room TEXT, id TEXT, author TEXT, epoch INTEGER, original TEXT, fingerprint TEXT,
      payload TEXT NOT NULL, audience TEXT NOT NULL, sequence INTEGER PRIMARY KEY,
      UNIQUE(room, author, epoch, original), UNIQUE(room, id)
    );`);
  const room = JSON.stringify([scope.audience, scope.encounter, scope.resource]);
  const upsert = db.prepare(`INSERT INTO members VALUES (?, ?, ?, ?) ON CONFLICT(room, id)
    DO UPDATE SET epoch=excluded.epoch, label=excluded.label WHERE excluded.epoch >= members.epoch`);
  const member = db.prepare('SELECT id,epoch,label FROM members WHERE room=? AND id=?');
  const all = db.prepare('SELECT id,epoch,label FROM members WHERE room=? ORDER BY id LIMIT 101');
  const original = db.prepare('SELECT id,fingerprint FROM posts WHERE room=? AND author=? AND epoch=? AND original=?');
  const insert = db.prepare(`INSERT INTO posts(room,id,author,epoch,original,fingerprint,payload,audience)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
  const rows = db.prepare('SELECT id,payload,audience,sequence FROM posts WHERE room=? AND sequence>? ORDER BY sequence LIMIT 12');
  const byId = db.prepare('SELECT payload,audience FROM posts WHERE room=? AND id=?');
  function transaction(operation) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function admitted(identity) {
    return member.get(room, identity.participantId)?.epoch === identity.epoch;
  }
  function visible(record, identity) {
    return JSON.parse(record.audience).some(([id, epoch]) => id === identity.participantId && epoch === identity.epoch);
  }
  return {
    close: () => db.close(),
    join(identity, label) {
      return transaction(() => {
        const roster = all.all(room);
        if (roster.length >= 100 && !roster.some(row => row.id === identity.participantId)) return false;
        upsert.run(room, identity.participantId, identity.epoch, label);
        return admitted(identity);
      });
    },
    member: identity => admitted(identity),
    read(identity, after) {
      const posts = [];
      let bytes = 0;
      let cursor = after;
      for (const row of rows.all(room, after)) {
        if (visible(row, identity)) {
          const { attachment, ...post } = JSON.parse(row.payload);
          const projected = { id: row.id, ...post, ...(attachment && { attachmentName: attachment.name }) };
          bytes += Buffer.byteLength(JSON.stringify(projected));
          if (bytes > 48000) break;
          posts.push(projected);
        }
        cursor = row.sequence;
      }
      return { posts, cursor };
    },
    asset(identity, id) {
      const row = byId.get(room, id);
      return row && visible(row, identity) ? JSON.parse(row.payload).attachment : undefined;
    },
    post(identity, operation, active) {
      return transaction(() => {
        if (!admitted(identity)) return null;
        const { original: requestId, text, attachment, recipients, agentId } = operation;
        const fingerprint = createHash('sha256').update(JSON.stringify([text, attachment, recipients, agentId])).digest('hex');
        const existing = original.get(room, identity.participantId, identity.epoch, requestId);
        if (existing) return existing.fingerprint === fingerprint ? { id: existing.id, replay: true } : null;
        const { label } = member.get(room, identity.participantId);
        const audience = [[identity.participantId, identity.epoch]];
        for (const person of active) {
          if (person.id !== identity.participantId && (!recipients || recipients.includes(person.id))) {
            const current = member.get(room, person.id);
            if (current?.epoch === person.epoch) audience.push([person.id, person.epoch]);
          }
        }
        if (recipients?.some(id => !audience.some(([memberId]) => memberId === id))) return null;
        const id = randomUUID();
        insert.run(room, id, identity.participantId, identity.epoch, requestId, fingerprint,
          JSON.stringify({ kind: 'human', author: identity.participantId, label, text, attachment, agentId }), JSON.stringify(audience));
        return { id, replay: false };
      });
    },
    reply(identity, cause, agent, text) {
      return transaction(() => {
        if (!admitted(identity)) return false;
        const parent = byId.get(room, cause);
        if (!parent || JSON.parse(parent.payload).agentId !== agent.id) return false;
        insert.run(room, randomUUID(), agent.id, 0, cause, null,
          JSON.stringify({ kind: 'agent', author: agent.id, label: agent.label, text, causes: [cause] }),
          parent.audience);
        return true;
      });
    },
  };
}

async function readRequest(request) {
  const reader = request.body?.getReader();
  if (!reader) throw new TypeError('Missing room request');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      bytes += value.byteLength;
      if (bytes > maxBytes) throw new RangeError('Room request too large');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function validPost(body) {
  const { original, text, attachment, recipients } = body;
  return validId(original) && validString(text, 2000) &&
    (recipients === undefined || (Array.isArray(recipients) && recipients.length <= 20 &&
      new Set(recipients).size === recipients.length && recipients.every(id => validString(id, 200)))) &&
    (attachment === undefined || (validString(attachment?.name, 100) &&
      typeof attachment.text === 'string' && attachment.text.length <= 6000));
}

export function createManagedRoomRelay({ origin, scope, authorize, repository, agents = [], now = Date.now }) {
  if (!validOrigin(origin) || typeof authorize !== 'function' ||
      ![scope.audience, scope.encounter, scope.resource].every(value => validString(value, 200))) {
    throw new TypeError('Invalid managed room relay profile');
  }
  const roster = new Map();
  for (const agent of agents) {
    if (roster.size >= 20 || !validId(agent.id) || !validString(agent.label, 100) ||
        typeof agent.reply !== 'function' || roster.has(agent.id)) throw new TypeError('Invalid room agent');
    roster.set(agent.id, agent);
  }
  const presence = new Map();
  async function check(session, operation, signal) {
    try {
      const result = await authorize({ session, operation, scope, origin, signal });
      return !signal.aborted && validIdentity(result) && result.expires > Math.floor(now() / 1000) ? result : null;
    } catch { return null; }
  }
  function sweep() {
    for (const [id, person] of presence) {
      if (person.until <= now() || person.expires <= Math.floor(now() / 1000)) presence.delete(id);
    }
  }
  async function activePeople(signal) {
    sweep();
    const peers = await Promise.all([...presence.entries()].map(async ([id, entry]) => {
      const current = await check(entry.session, 'room-read', signal);
      if (!current || entry.until <= now() || !matches(entry, current) || !repository.member(current)) {
        if (presence.get(id) === entry && !signal.aborted) presence.delete(id);
        return null;
      }
      return { id, epoch: current.epoch, label: entry.label };
    }));
    return peers.filter(Boolean);
  }
  return async request => {
    const url = new URL(request.url);
    if (url.pathname !== managedRoomPath) return null;
    if (url.origin !== origin || request.headers.get('Origin') !== origin ||
        request.method !== 'POST' || request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') return refused();
    let body;
    try { body = await readRequest(request); } catch { return refused(); }
    const { operation, session } = body ?? {};
    if (!actions.has(operation) || !validString(session, 512)) return refused();
    const { signal } = request;
    const identity = await check(session, operation, signal);
    if (!identity) return refused();
    const recheck = async () => matches(identity, await check(session, operation, signal));
    let result;
    switch (operation) {
      case 'room-join': {
        if (!validString(body.label, 100) || !await recheck() || !repository.join(identity, body.label)) return refused();
        sweep();
        presence.set(identity.participantId, { ...identity, session, label: body.label, until: now() + 12000 });
        result = { participantId: identity.participantId };
        break;
      }
      case 'room-read': {
        if (!repository.member(identity) || !Number.isSafeInteger(body.after) || body.after < 0) return refused();
        const entry = presence.get(identity.participantId);
        if (entry && matches(identity, entry)) entry.until = now() + 12000;
        const people = await activePeople(signal);
        if (!await recheck()) return refused();
        result = { people: people.map(({ id, label }) => ({ id, label })), agents: [...roster.values()].map(({ id, label }) => ({ id, label })),
          ...repository.read(identity, body.after) };
        break;
      }
      case 'room-post': {
        if (!repository.member(identity) || !validPost(body) ||
            (body.agentId !== undefined && !roster.has(body.agentId))) return refused();
        const people = await activePeople(signal);
        if (!await recheck()) return refused();
        result = repository.post(identity, body, people);
        if (!result) return refused();
        const agent = roster.get(body.agentId);
        if (agent && !result.replay) {
          let text;
          try { text = await agent.reply({ text: body.text, cause: result.id, signal }); } catch { /* No fallback. */ }
          if (!await recheck()) return refused();
          result.agentState = validString(text, 4000) && repository.reply(identity, result.id, agent, text)
            ? 'recorded' : 'unconfirmed';
        }
        break;
      }
      case 'asset-read': {
        if (!repository.member(identity) || !validId(body.id) || !await recheck()) return refused();
        const attachment = repository.asset(identity, body.id);
        if (!attachment) return refused();
        result = { attachment };
        break;
      }
    }
    return response({ ok: true, ...result });
  };
}
