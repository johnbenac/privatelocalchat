import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { loadPlatform } from './platform.mjs';
import { audienceWithin } from '../../chat/encounters/records.mjs';
import { openRoomStore } from './storage.mjs';
import { startRoomMedia } from './media.mjs';

const loopback = '127.0.0.1';
const idPattern = /^[A-Za-z0-9_-]{8,100}$/;
const now = () => new Date().toISOString().slice(0, 19) + 'Z';
const hash = input => createHash('sha256').update(input).digest('hex');
const failure = (code, requestId) => ({ type: 'refused', code, requestId });

function checkAgents(agents) {
  if (!Array.isArray(agents) || agents.length < 1 || agents.length > 12) throw new Error('Configure selected agents.');
  const ids = new Set();
  return agents.map(agent => {
    const { id, label, endpoint, instructions = '' } = agent;
    const url = new URL(endpoint);
    if (!idPattern.test(id) || ids.has(id) || typeof label !== 'string' || !label.trim() || label.length > 80
      || typeof instructions !== 'string' || instructions.length > 8192
      || url.origin !== 'http://' + loopback + ':' + url.port || !url.port || url.pathname !== '/v1/turn'
      || url.username || url.password || url.search || url.hash) throw new Error('Invalid selected agent binding.');
    ids.add(id);
    return { id, label, url: url.href, instructions };
  });
}

function createRoomPage({ bytes, carrierPort, ready, media }) {
  const assets = new Map(bytes);
  for (const [path, filename] of [['/', 'room.html'], ['/room.mjs', 'room.mjs'], ['/room.css', 'room.css']]) {
    assets.set(path, readFileSync(new URL(filename, import.meta.url)));
  }
  if (media) {
    assets.set('/room-pcm.mjs', readFileSync(new URL('../../chat/voice/room-pcm.mjs', import.meta.url)));
    assets.set('/room-media-ui.mjs', readFileSync(new URL('./room-media-ui.mjs', import.meta.url)));
  }
  assets.set('/room-config.json', JSON.stringify({ carrierPort, route: 'direct', media: Boolean(media) }));
  const http = createServer((req, res) => {
    if (!ready()) return res.writeHead(503).end();
    if (media?.forward(req, res, http.address().port)) return;
    const content = req.method === 'GET' && req.headers.host === loopback + ':' + http.address().port
      && assets.get(req.url);
    if (!content) return res.writeHead(404).end();
    const type = req.url === '/' ? 'text/html' : req.url.endsWith('.json') ? 'application/json'
      : req.url.endsWith('.css') ? 'text/css' : 'text/javascript';
    res.writeHead(200, {
      'Content-Type': type + '; charset=utf-8',
      'Content-Security-Policy': `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self' ws://127.0.0.1:${carrierPort}; frame-ancestors 'none'; base-uri 'none'`,
      'Cache-Control': 'no-store',
      'Permissions-Policy': 'microphone=(), camera=(), display-capture=()',
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
    }).end(content);
  });
  if (media) http.on('upgrade', (req, socket, head) => {
    if (!ready()) return socket.destroy();
    media.upgrade(req, socket, head, http.address().port);
  });
  return http;
}

export async function startPrivateRoom({ platformRoot, database, room, agents, carrierPort = 0, pagePort = 0, media = false }) {
  if (!idPattern.test(room)) throw new Error('Room ID must be 8 to 100 letters, digits, underscores or hyphens.');
  if (media && !/^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/.test(room)) {
    throw new Error('Room media IDs must start with a letter or digit and may be at most 64 characters.');
  }
  const selected = checkAgents(agents);
  const platform = await loadPlatform(platformRoot, { media });
  const { invitation: I } = platform;
  const store = openRoomStore(database);
  let issuer, issuerKey, session, relay, ready = false, stopping = false;
  const resource = { kind: 'session', id: room };
  const links = new Map();
  const work = new Map();
  const mediaDenied = new Set();
  const authorized = async (member, action) => {
    if (!ready || stopping || !store.current() || store.lookup(member.invitationId)?.revoked) return false;
    return (await session.authorize(member.invitationId, member.generation, action, now)).ok
      && !stopping && store.current() && !store.lookup(member.invitationId)?.revoked;
  };

  function send(link, frame) {
    if (!link.send('durable', frame).ok) link.close(1011);
  }

  async function show(link, member) {
    if (!await authorized(member, 'read')) return link.close(4005);
    const snapshot = store.snapshot(member.invitationId);
    if (!snapshot || !store.current()) return link.close(4005);
    send(link, { type: 'room', route: 'direct', ...snapshot,
      agents: selected.map(({ id, label }) => ({ id, label })),
    });
  }
  const broadcast = () => Promise.all([...links.values()].map(({ link, member }) => show(link, member)));

  function audienceFor(frame, me) {
    const allowed = new Set(store.members().map(row => row.id));
    const audience = frame.audience === 'room' ? [...allowed] : Array.isArray(frame.audience) ? frame.audience : [];
    if (!audience.length || audience.length > 64 || audience.some(id => !allowed.has(id))) return null;
    return [...new Set([me, ...audience])].sort();
  }

  async function post(frame, link, member) {
    const me = member.invitationId;
    const { requestId, text, agentId } = frame;
    if (typeof requestId !== 'string' || !idPattern.test(requestId) || !await authorized(member, 'speak')) {
      return send(link, failure('post-refused', requestId));
    }
    const selectedAgent = selected.find(agent => agent.id === agentId);
    if (typeof text !== 'string' || !text.trim() || text.length > 4000 || (agentId && !selectedAgent)) {
      return send(link, failure('invalid-turn', requestId));
    }
    const fingerprint = hash(JSON.stringify([text, frame.audience, agentId]));
    const original = store.original(me, requestId);
    if (!original || !store.current()) return link.close(4005);
    const { operation: prior } = original;
    if (prior) return send(link, prior.fingerprint === fingerprint ? { type: 'outcome', requestId, state: prior.state }
      : failure('changed-operation', requestId));
    const audience = audienceFor(frame, me);
    if (!audience) return send(link, failure('invalid-audience', requestId));
    if (selectedAgent && work.size >= 12) return send(link, failure('room-busy', requestId));
    const scope = participants => ({ scope: 'list', participants });
    const included = store.events().filter(event => audienceWithin(scope(audience), scope(event.audience)));
    const event = { id: randomUUID(), requestId, who: me, label: member.label, source: 'human', audience, text, at: now() };
    const state = selectedAgent ? 'pending' : 'recorded';
    if (!store.start(me, requestId, fingerprint, state, event)) return send(link, failure('operation-raced', requestId));
    send(link, { type: 'outcome', requestId, state });
    void broadcast().catch(() => {});
    if (!selectedAgent) return;
    const controller = new AbortController();
    const key = me + '/' + requestId;
    work.set(key, { controller, audience });
    let result;
    try {
      if (!await authorized(member, 'speak') || controller.signal.aborted) throw new Error('cutoff');
      const response = await fetch(selectedAgent.url, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        redirect: 'error', signal: AbortSignal.any([controller.signal, AbortSignal.timeout(120000)]),
        body: JSON.stringify({
          systemPrompt: selectedAgent.instructions,
          messages: [...included, event].map(item => ({
            role: item.who === selectedAgent.id && item.source === 'agent' ? 'assistant' : 'user',
            content: item.label + ': ' + item.text,
          })),
        }),
      });
      if (!response.ok) throw new Error('provider unavailable');
      const { text: answer } = await response.json();
      if (typeof answer !== 'string' || !answer.trim() || answer.length > 12000
        || !await authorized(member, 'speak') || controller.signal.aborted) throw new Error('result unavailable');
      result = { id: randomUUID(), requestId, who: selectedAgent.id, label: selectedAgent.label,
        source: 'agent', audience, text: answer, at: now(), runtime: selectedAgent.label,
        derivedFrom: [...included.map(item => item.id), event.id] };
    } catch {
      // A provider may have acted before a failed or cancelled response. Never redispatch.
    } finally {
      work.delete(key);
      if (!stopping && store.current()) {
        store.finish(me, requestId, result ? 'complete' : 'uncertain', result);
        if (await authorized(member, 'read')) send(link, { type: 'outcome', requestId, state: result ? 'complete' : 'uncertain' });
        await broadcast();
      }
    }
  }

  const carrier = platform.createCarrierServer({
    verifyToken(token) {
      if (!ready || stopping || !store.current()) return null;
      const id = store.token(hash(token));
      return id ? { principal: id } : null;
    },
    admit: ({ principal, binding }) => binding.startsWith(principal.principal + '-')
      && /^[a-f0-9]{12}$/.test(binding.slice(principal.principal.length + 1)),
    onLink(link) {
      let member, challenge, closed = false;
      link.onLost(() => {
        closed = true;
        if (member) {
          session.leave(member.invitationId, member.generation);
          if (links.get(member.invitationId)?.link === link) {
            links.delete(member.invitationId);
            relay?.revoke(member.invitationId);
          }
        }
      });
      link.onFrame(async frame => {
        if (!frame || typeof frame !== 'object') return link.close(4004);
        if (frame.type === 'join' && !member) {
          challenge = session.challenge();
          return send(link, { type: 'challenge', challenge });
        }
        if (frame.type === 'present' && challenge && !member) {
          const nonce = challenge;
          challenge = null;
          if (frame.presented?.body?.id !== link.principal.principal) return send(link, failure('invitation-mismatch'));
          const admission = await session.join(frame.presented, nonce, now());
          if (!admission.ok) return send(link, failure(admission.code));
          member = admission.member;
          if (!await authorized(member, 'join') || closed || !store.markAdmitted(member.invitationId)) {
            session.leave(member.invitationId, member.generation);
            return link.close(4005);
          }
          const prior = links.get(member.invitationId);
          links.set(member.invitationId, { link, member });
          if (prior && prior.link !== link) {
            relay?.revoke(member.invitationId);
            prior.link.close(4001);
          }
          send(link, { type: 'admitted', participantId: member.invitationId });
          return broadcast();
        }
        if (!member || !await authorized(member, 'read')) return link.close(4005);
        if (frame.type === 'leave') return link.close();
        if (frame.type === 'media-grant') {
          if (typeof frame.requestId !== 'string' || !idPattern.test(frame.requestId)) return link.close(4004);
          if (!relay || mediaDenied.has(member.invitationId) || links.get(member.invitationId)?.link !== link) {
            return send(link, failure('media-unavailable', frame.requestId));
          }
          const grant = relay.issue(member.invitationId);
          return send(link, grant.ok ? {
            type: 'media-grant', requestId: frame.requestId, room, principal: grant.principal, epoch: grant.epoch, capability: grant.capability,
          } : failure('media-unavailable', frame.requestId));
        }
        if (frame.type === 'read') return show(link, member);
        if (frame.type === 'status' && typeof frame.requestId === 'string' && idPattern.test(frame.requestId)) {
          const original = store.original(member.invitationId, frame.requestId);
          if (!original || !store.current()) return link.close(4005);
          return send(link, { type: 'outcome', requestId: frame.requestId, state: original.operation?.state ?? 'not-received' });
        }
        if (frame.type === 'post') return post(frame, link, member);
        return send(link, failure('unknown-operation'));
      });
    },
  });

  let page;
  try {
    const port = await carrier.listen(carrierPort, loopback);
    if (media) relay = await startRoomMedia(platform.createRoomMedia(), room, () => !stopping && store.current());
    page = createRoomPage({ bytes: platform.bytes, carrierPort: port, media: relay, ready: () => ready && !stopping && store.current() });
    await new Promise((resolve, reject) => {
      page.once('error', reject);
      page.listen(pagePort, loopback, resolve);
    });
    const key = await crypto.subtle.generateKey('Ed25519', true, ['sign', 'verify']);
    issuer = store.claim(JSON.stringify({ room, selected }), JSON.stringify(await crypto.subtle.exportKey('jwk', key.privateKey)));
    issuerKey = await crypto.subtle.importKey('jwk', issuer, 'Ed25519', true, ['sign']);
    session = platform.createSession({
      sessionId: room, encounter: room, resource, trustedIssuers: [issuer.x], makeChallenge: randomUUID,
      getRevocation: () => stopping ? { staleness: 'unknown', revoked: [] }
        : { staleness: store.current() ? 'current' : 'unknown', revoked: store.revocations() },
    });
    ready = true;
    return {
      url: 'http://' + loopback + ':' + page.address().port,
      async invite(label, holder) {
        if (typeof label !== 'string' || !label.trim() || label.length > 80 || typeof holder !== 'string'
          || !/^[A-Za-z0-9_-]{43}$/.test(holder)) throw new Error('Invalid invitation label or holder key.');
        const id = randomUUID(), token = randomBytes(32).toString('base64url');
        const result = await I.issue({ contract: I.CONTRACT, id, issuer: issuer.x, participant: { label },
          holder, resource, actions: ['join', 'read', 'speak'], encounter: room }, issuerKey);
        if (!result.ok) throw new Error(result.code);
        store.addGrant(id, hash(token), label);
        return { token, invitation: result.invitation };
      },
      revokeMedia(id) {
        if (!relay || !store.lookup(id)) return false;
        mediaDenied.add(id);
        relay.revoke(id);
        return true;
      },
      async revoke(id) {
        if (!store.lookup(id)) return false;
        const result = await I.revoke(id, issuer.x, issuerKey);
        if (!result.ok) throw new Error(result.code);
        store.revoke(id, result.revocation);
        session.remove(id, 'operator');
        relay?.revoke(id);
        for (const { controller, audience } of work.values()) if (audience.includes(id)) controller.abort();
        const linked = links.get(id);
        if (linked) {
          send(linked.link, { type: 'revoked' });
          linked.link.close(4005);
        }
        await broadcast();
        return true;
      },
      async close() {
        stopping = true;
        for (const { controller } of work.values()) controller.abort();
        await relay?.close();
        await new Promise(resolve => page.close(resolve));
        await carrier.close();
        store.close();
      },
    };
  } catch (error) {
    page?.close();
    await relay?.close();
    await carrier.close();
    store.close();
    throw error;
  }
}
