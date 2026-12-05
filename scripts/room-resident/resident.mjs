// SPDX-License-Identifier: AGPL-3.0-only
// The room resident adapter (T2088, docs/ROOM-RESIDENT.md): a PLC group room's AI individual can be a Sonalon resident reached over the message handoff
// (chat/channel/client.mjs over the HTTP binding or a relay), instead of a model. It is Node-side and operator-held: the page never holds a token, a resident
// id or an address of the host (the bridge pattern of docs/MANAGED-GUEST-RECEIVER.md). Opt-in only: a room that does not configure it keeps the model agents.
//
// What it does: asks the resident ONE message per room cause (the message id is made from the cause, so the same cause is always the same id),
// waits for her public reply to that cause, and hands the DELIVERED words (exactly as delivered) back to the room, which posts them as a public message
// attributed to her. What it never does: answer in her place, retry by sending a new id, or show a reply from anyone but the configured resident.
//
//   parseResidentConfig(value, { env }) -> { ok, config } | { ok:false, problem }
//   createResidentAgent(config, { transport?, fetch?, WebSocket?, env?, now? }) -> { id, label, individualId, recoverable: true, reply({ text, cause, signal, recovery }), close() }
//   reply() resolves the delivered reply { text, status, occ } or { state: 'silent' }, or throws an error whose `.state` is one of
//   unavailable | unreachable | refused | unconfirmed (no reply was posted; the outcome of the message is said as it is, never guessed)
import { createHash } from 'node:crypto';
import { createChannelClient } from '../../chat/channel/client.mjs';
import { createHttpTransport } from '../../chat/channel/http-transport.mjs';
import { createRelayTransport, relayUrl } from '../../chat/channel/relay-transport.mjs';
import { replyMarkOf } from '../../chat/mind/mind-model.mjs';

const ID = /^[A-Za-z0-9_-]{8,80}$/;
const text = (v, max = 200) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f]/.test(v);

/** Validate an operator's resident configuration. The relay token is NAMED here (`relay.tokenEnv`), never held: it is read from the operator's environment when the relay is opened. */
export function parseResidentConfig(value) {
  const bad = (problem) => ({ ok: false, problem });
  if (!value || typeof value !== 'object') return bad('The resident configuration must be an object.');
  const { id, label, resident, encounter, participant, address, tokenEnv, relay, replyWaitMs = 60000, pollMs } = value;
  if (!ID.test(id ?? '')) return bad('id: 8 to 80 letters, digits, underscores or hyphens (the room slot of the resident).');
  if (!text(label, 80)) return bad('label: the name the room shows for the resident.');
  if (!text(resident?.individualId)) return bad('resident.individualId: the host-held resident id.');
  if (!text(encounter)) return bad('encounter: the encounter id the host admits.');
  if (!text(participant?.id)) return bad('participant.id: the admitted participant id the room speaks as.');
  if ((address === undefined) === (relay === undefined)) return bad('Give exactly one of address (the HTTP binding on this computer) or relay.');
  if (address !== undefined) {
    let url;
    try { url = new URL(address); } catch { return bad('address: not a web address.'); }
    if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return bad('address: the HTTP binding is only for this computer (loopback).');
    if (tokenEnv !== undefined && (!text(tokenEnv, 100) || !/^[A-Z_][A-Z0-9_]*$/.test(tokenEnv))) return bad('tokenEnv: the NAME of the environment variable that holds the host bearer.');
  } else {
    if (tokenEnv !== undefined) return bad('tokenEnv is for address; a relay names relay.tokenEnv.');
    if (!relayUrl({ address: relay?.address, channel: relay?.channel })) return bad('relay.address and relay.channel: not a relay channel address.');
    if (!text(relay.tokenEnv, 100) || !/^[A-Z_][A-Z0-9_]*$/.test(relay.tokenEnv)) return bad('relay.tokenEnv: the NAME of the environment variable that holds the relay token.');
  }
  if (!Number.isInteger(replyWaitMs) || replyWaitMs < 1000 || replyWaitMs > 75000) return bad('replyWaitMs: 1000 to 75000.');
  const wait = pollMs === undefined ? undefined : pollMs;
  if (wait !== undefined && (!Number.isInteger(wait) || wait < 50 || wait > 15000)) return bad('pollMs: 50 to 15000.');
  return { ok: true, config: { id, label: label.trim(), resident: { individualId: resident.individualId, ...(resident.host ? { host: resident.host } : {}) }, encounter,
    participant: { id: participant.id, kind: 'human', name: text(participant.name, 100) ? participant.name : 'Room', standing: 'guest', individualId: null },
    ...(address !== undefined ? { address: new URL(address).origin, ...(tokenEnv ? { tokenEnv } : {}) } : { relay: { address: relay.address, channel: relay.channel, tokenEnv: relay.tokenEnv } }), replyWaitMs, ...(wait ? { pollMs: wait } : {}) } };
}

/** The message id for a room cause: a UUID-shaped digest, so the same cause is always the same message (the host deduplicates by it). */
export function messageIdFor(cause, encounter) {
  const h = createHash('sha256').update(JSON.stringify(['plc-room-resident', encounter, String(cause)])).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const fail = (state, message) => Object.assign(new Error(message), { state });

export function createResidentAgent(config, { transport, fetch: fetchImpl = globalThis.fetch, WebSocket: WS = globalThis.WebSocket, env = process.env, timers } = {}) {
  const checked = parseResidentConfig(config);
  if (!checked.ok) throw new TypeError(checked.problem);
  config = checked.config;
  const base = transport ?? (config.address
    ? createHttpTransport({ url: config.address + '/message-handoff', fetch: fetchImpl, pollMs: config.pollMs ?? 1500, doc: null, ...(config.tokenEnv ? { getHeaders: () => (env[config.tokenEnv] ? { Authorization: 'Bearer ' + env[config.tokenEnv] } : {}) } : {}), ...(timers ? { timers } : {}) })
    : createRelayTransport({ url: relayUrl({ address: config.relay.address, channel: config.relay.channel }), getToken: () => env[config.relay.tokenEnv] || null, WebSocket: WS, doc: null, ...(timers ? { timers } : {}) }));
  // Every reply frame passes here first: only the configured resident's own words are ever accepted.
  const wrapped = { ...base,
    request: (frame) => base.request(frame),
    subscribe: (opts, onFrame, onClose, onRecord) => base.subscribe(opts, (frame, seq) => {
      if (frame?.kind === 'reply' && frame.speaker?.individualId !== config.resident.individualId) return;   // someone else's words are not hers
      onFrame(frame, seq);
    }, onClose, onRecord) };
  const ids = [];
  const replies = new Map();   // cause -> reply
  const waiters = new Set();
  const hostOf = config.address ? { kind: 'own-computer', address: config.address + '/message-handoff' } : { kind: 'relay', address: config.relay.address };
  const client = createChannelClient({ transport: wrapped, resident: { ...config.resident, host: config.resident.host ?? hostOf }, encounter: config.encounter, participant: config.participant,
    source: 'plc:room-resident', newId: () => ids.shift(), onReply: (reply) => { for (const cause of reply.causes ?? []) if (!replies.has(cause)) replies.set(cause, reply); for (const w of [...waiters]) w(); } });
  const inflight = new Map();

  function waitFor(id, signal, ms) {
    return new Promise((resolve) => {
      let timer;
      const done = (value) => { clearTimeout(timer); waiters.delete(check); signal?.removeEventListener('abort', onAbort); resolve(value); };
      const check = () => { if (replies.has(id)) done('reply'); };
      const onAbort = () => done('aborted');
      waiters.add(check); signal?.addEventListener('abort', onAbort, { once: true });
      timer = setTimeout(() => done('timeout'), ms);
      check();
    });
  }
  const mine = (id) => client.view().messages.find((m) => m.id === id);

  async function ask({ words, id, signal, recovery }) {
    base.track?.(id);
    client.connect();   // the stream/poll is opened once and resumed from its cursor
    let message = mine(id);
    if (!message) {
      if (recovery) {   // the adapter does not remember it (a restart, or another actor): it asks the host, never assumes
        client.adopt({ id, words });
        const outcome = await client.checkStatus(id);
        if (outcome === 'resend') await client.retry(id);
        else if (outcome === 'unavailable') throw fail('unavailable', 'The resident is not running.');
        else if (outcome === 'unreachable') throw fail('unreachable', 'No answer from the host.');
        else if (outcome === 'unknown') throw fail('unconfirmed', 'The host gave no explicit outcome.');
      } else { ids.push(id); await client.send(words); }
    } else if (!replies.has(id)) {
      const outcome = await client.checkStatus(id);
      if (outcome === 'resend') await client.retry(id);   // the SAME id and occurrence, unchanged
      else if (outcome === 'unavailable') throw fail('unavailable', 'The resident is not running.');
      else if (outcome === 'unreachable') throw fail('unreachable', 'No answer from the host.');
    }
    base.nudge?.();
    message = mine(id);
    if (message?.state === 'refused') throw fail('refused', 'The host did not admit this room: ' + (message.refusal?.class ?? 'refused'));
    if (message?.state === 'unavailable' || client.view().availability.state === 'unavailable') { if (!replies.has(id)) throw fail('unavailable', 'The resident is not running.'); }
    if (!replies.has(id)) {
      const how = await waitFor(id, signal, config.replyWaitMs);
      if (how === 'aborted') throw fail('unconfirmed', 'The wait ended before an answer.');
      message = mine(id);
      if (how === 'timeout') {
        if (message?.states?.includes('delivered')) return { state: 'silent' };   // delivered, no spoken reply: silence is a valid outcome
        if (client.view().availability.state === 'unreachable') throw fail('unreachable', 'No answer from the host.');
        throw fail('unconfirmed', 'The host did not confirm the message.');
      }
    }
    const reply = replies.get(id);
    return { text: reply.text, status: reply.status, occ: reply.occ, mark: replyMarkOf(reply.status, config.label) };
  }

  return {
    id: config.id, label: config.label, individualId: config.resident.individualId, recoverable: true,
    config: () => structuredClone({ ...config, relay: config.relay && { address: config.relay.address, channel: config.relay.channel } }),
    /** One message to the resident per cause; the same cause in flight is one ask. */
    reply({ text: words, cause, signal, recovery = false }) {
      if (typeof words !== 'string' || !words.trim()) return Promise.reject(fail('refused', 'Nothing to say.'));
      const id = messageIdFor(cause, config.encounter);
      if (!inflight.has(id)) {
        const run = ask({ words, id, signal, recovery }).finally(() => inflight.delete(id));
        inflight.set(id, run);
      }
      return inflight.get(id);
    },
    close() { try { client.disconnect(); } catch { /* closed */ } try { base.stop?.(); } catch { /* closed */ } },
    view: () => client.view(),
  };
}
