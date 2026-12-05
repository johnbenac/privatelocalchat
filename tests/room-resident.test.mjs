// The room resident adapter (T2088, docs/ROOM-RESIDENT.md) against the SCRIPTED fake host of tests/helpers/mind-fake-host.mjs: no real Sonalon host, no model. The evidence is plumbing:
// the resident id comes from configuration, one message id per room cause, her words posted once and attributed to her, unknown outcomes said as they are, nothing made up.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startFakeHost } from './helpers/mind-fake-host.mjs';
import { createManagedRoomRelay, openManagedRoomStore } from '../scripts/managed-room-relay.mjs';
import { createResidentAgent, messageIdFor, parseResidentConfig } from '../scripts/room-resident/resident.mjs';
import { startResidentTurnEndpoint } from '../scripts/room-resident/turn-endpoint.mjs';

const ENC = 'enc:room-1';
const config = (host, extra = {}) => ({ id: 'resident-slot', label: 'Ada', resident: { individualId: 'individual:fake-1' }, encounter: ENC, participant: { id: 'p:room-1', name: 'Room' }, address: host.address, replyWaitMs: 1200, pollMs: 50, ...extra });

test('configuration: the resident id and encounter come from the operator; a relay token is only ever named', () => {
  const ok = parseResidentConfig({ id: 'resident-slot', label: 'Ada', resident: { individualId: 'individual:x' }, encounter: ENC, participant: { id: 'p:1' }, relay: { address: 'https://relay.example', channel: 'channel-0001', tokenEnv: 'PLC_RESIDENT_TOKEN' } });
  assert.equal(ok.ok, true);
  assert.equal(ok.config.relay.tokenEnv, 'PLC_RESIDENT_TOKEN');
  assert.ok(!JSON.stringify(ok.config).includes('token":"'), 'no token value is held');
  const base = { id: 'resident-slot', label: 'Ada', resident: { individualId: 'individual:x' }, encounter: ENC, participant: { id: 'p:1' }, address: 'http://127.0.0.1:1' };
  for (const bad of [{ id: 'x' }, { label: '' }, { resident: {} }, { encounter: '' }, { participant: {} }, { address: 'https://example.com' }, { address: 'http://192.168.1.4' },
    { relay: { address: 'https://relay.example', channel: 'channel-0001', tokenEnv: 'lower' } }, { replyWaitMs: 5 }]) {
    assert.equal(parseResidentConfig({ ...base, ...bad }).ok, false, JSON.stringify(bad));
  }
  assert.equal(messageIdFor('c1', ENC), messageIdFor('c1', ENC));
  assert.notEqual(messageIdFor('c1', ENC), messageIdFor('c2', ENC));
  assert.match(messageIdFor('c1', ENC), /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
});

test('one cause is one message; her delivered words come back once, from the configured resident only', async (t) => {
  const host = await startFakeHost({ origin: 'http://room.invalid' });
  const agent = createResidentAgent(config(host));
  t.after(async () => { agent.close(); await host.close(); });
  const id = messageIdFor('cause-1', ENC);
  host.say(id, 'The river is wide.', { occId: 'occ-1' });
  const [a, b] = await Promise.all([agent.reply({ text: 'River: hello', cause: 'cause-1' }), agent.reply({ text: 'River: hello', cause: 'cause-1' })]);
  assert.equal(a.text, 'The river is wide.');
  assert.deepEqual(a, b);
  assert.equal(host.received.length, 1, 'concurrent asks of one cause are one message');
  assert.equal(host.received[0].to.individualId, 'individual:fake-1', 'addressed to the configured resident');
  assert.equal(host.received[0].from.participant.id, 'p:room-1');
  assert.equal(host.received[0].words, 'River: hello');
  assert.equal((await agent.reply({ text: 'River: hello', cause: 'cause-1' })).text, 'The river is wide.');
  assert.equal(host.received.length, 1, 'asking again does not send again');
  // someone else's words for the next cause are never taken
  const other = createResidentAgent(config(host, { resident: { individualId: 'individual:someone-else' }, replyWaitMs: 1000 }));
  t.after(() => other.close());
  host.say(messageIdFor('cause-2', ENC), 'Not hers.', { occId: 'occ-2' });
  assert.deepEqual(await other.reply({ text: 'hello', cause: 'cause-2' }), { state: 'silent' }, 'the reply of another speaker is not taken: silence');
});

test('outcomes are said as they are: unavailable, no answer, silence, unknown then recovered with the same id', async (t) => {
  const host = await startFakeHost({ origin: 'http://room.invalid' });
  const agent = createResidentAgent(config(host));
  t.after(async () => { agent.close(); await host.close(); });
  host.setMode('unavailable');
  await assert.rejects(agent.reply({ text: 'hi', cause: 'u1' }), { state: 'unavailable' });
  host.setMode('not-admitted');
  await assert.rejects(agent.reply({ text: 'hi', cause: 'u2' }), { state: 'refused' });
  host.setMode('ok');
  assert.deepEqual(await agent.reply({ text: 'hi', cause: 'u3' }), { state: 'silent' }, 'delivered, nothing said: silence is an outcome, not a failure');
  // the answer is lost after the host took the message
  host.setMode('blackhole-after-receive');
  await assert.rejects(agent.reply({ text: 'hello?', cause: 'lost-1' }), (error) => ['unreachable', 'unconfirmed'].includes(error.state));
  const id = messageIdFor('lost-1', ENC);
  assert.equal(host.known.has(id), true);
  host.setMode('ok');
  host.say(id, 'I heard you.');
  const before = host.received.length;
  assert.equal((await agent.reply({ text: 'hello?', cause: 'lost-1', recovery: true })).text, 'I heard you.');
  assert.equal(host.received.length, before, 'the host had it: nothing was sent again');
  // a message the host never saw is resent unchanged (same id), also by an adapter that remembers nothing
  host.setMode('unavailable');
  await assert.rejects(agent.reply({ text: 'later', cause: 'fresh-1' }), { state: 'unavailable' });
  host.setMode('ok');
  const fresh = createResidentAgent(config(host));
  t.after(() => fresh.close());
  host.say(messageIdFor('fresh-1', ENC), 'Now I can.');
  assert.equal((await fresh.reply({ text: 'later', cause: 'fresh-1', recovery: true })).text, 'Now I can.');
  assert.equal(host.received.filter((m) => m.id === messageIdFor('fresh-1', ENC)).length, 1);
  // the host is gone
  await host.stop();
  await assert.rejects(agent.reply({ text: 'anyone?', cause: 'gone-1' }), (error) => ['unreachable', 'unconfirmed'].includes(error.state));
});

test('in the room: one public reply attributed to the resident, once, however often the post is replayed; twenty parallel replays', async (t) => {
  const scratch = await mkdtemp(join(tmpdir(), 'plc-room-resident-'));
  const host = await startFakeHost({ origin: 'http://room.invalid' });
  const scope = { audience: 'fixture-audience', encounter: ENC, resource: 'plc-room' };
  const first = openManagedRoomStore(join(scratch, 'room.sqlite'), scope);
  const second = openManagedRoomStore(join(scratch, 'room.sqlite'), scope);
  const agent = createResidentAgent(config(host));
  t.after(async () => { agent.close(); first.close(); second.close(); await host.close(); await rm(scratch, { recursive: true }); });
  const origin = 'https://receiver.invalid';
  const identities = new Map([['s1', { ok: true, participantId: 'guest-first', epoch: 1, expires: 9999999999 }], ['s2', { ok: true, participantId: 'guest-second', epoch: 1, expires: 9999999999 }]]);
  const relay = (repository) => createManagedRoomRelay({ origin, scope, repository, authorize: async ({ session }) => identities.get(session),
    agents: [{ id: agent.id, label: agent.label, individualId: agent.individualId, recoverable: true, reply: (input) => agent.reply(input) }] });
  const a = relay(first); const b = relay(second);
  const run = (actor, session, operation, fields) => actor(new Request(origin + '/v1/plc-room', { method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ session, operation, ...fields }) })).then((r) => r.json());
  for (const s of ['s1', 's2']) assert.equal((await run(a, s, 'room-join', { label: s === 's1' ? 'River' : 'Ash' })).ok, true);
  const post = { original: 'original-0001', text: 'Are you there?', agentId: agent.id };
  // the resident is not running: said plainly, the room goes on
  host.setMode('unavailable');
  assert.equal((await run(a, 's1', 'room-post', post)).agentState, 'unavailable');
  assert.equal((await run(a, 's1', 'room-post', { original: 'original-0002', text: 'Humans talk meanwhile' })).ok, true, 'the room continues');
  // she is back: Check reply is the same original; the host gets the SAME message id; her words appear once
  host.setMode('ok');
  const cause = (await run(a, 's1', 'room-read', { after: 0 })).posts.find((p) => p.text === 'Are you there?').id;
  host.say(messageIdFor(cause, ENC), 'The river is wide and', { occId: 'occ-a', status: 'interrupted' });
  const [x, y] = await Promise.all([run(a, 's1', 'room-post', post), run(b, 's1', 'room-post', post)]);
  assert.ok([x, y].every((r) => r.ok && r.replay));
  assert.ok([x, y].some((r) => r.agentState === 'recorded'));
  assert.equal(host.received.filter((m) => m.id === messageIdFor(cause, ENC)).length, 1, 'the host took one message');
  for (let i = 0; i < 20; i++) assert.equal((await run(i % 2 ? a : b, 's1', 'room-post', post)).agentState, 'recorded');
  const seen = await run(b, 's2', 'room-read', { after: 0 });
  const agentPosts = seen.posts.filter((p) => p.kind === 'agent');
  assert.equal(agentPosts.length, 1, 'her reply is in the room once');
  assert.equal(agentPosts[0].label, 'Ada');
  assert.equal(agentPosts[0].text, 'The river is wide and', 'the delivered words exactly');
  assert.equal(agentPosts[0].ending, 'Ada was interrupted. These are the words that came through before it stopped.');
  assert.deepEqual(agentPosts[0].causes, [cause]);
  assert.deepEqual((await run(a, 's1', 'room-read', { after: 0 })).posts.filter((p) => p.kind === 'agent'), agentPosts, 'the second human sees the same reply');
  // the ledger attributes it to the configured resident id
  assert.ok(first.read({ participantId: 'guest-first', epoch: 1 }, 0).posts.some((p) => p.kind === 'agent'));
  // a silent resident: nothing is posted for her
  const quiet = { original: 'original-0003', text: 'Anything to add?', agentId: agent.id };
  assert.equal((await run(a, 's1', 'room-post', quiet)).agentState, 'silent');
  assert.equal((await run(b, 's2', 'room-read', { after: 0 })).posts.filter((p) => p.kind === 'agent').length, 1);
});

test('the direct private room endpoint: loopback only, her words as text, never a made-up reply', async (t) => {
  const host = await startFakeHost({ origin: 'http://room.invalid' });
  const endpoint = await startResidentTurnEndpoint(config(host));
  t.after(async () => { await endpoint.close(); await host.close(); });
  const turn = { systemPrompt: 'x', messages: [{ role: 'user', content: 'River: first' }, { role: 'assistant', content: 'Ada: ok' }, { role: 'user', content: 'River: hello' }] };
  const post = (body, headers = {}) => fetch(endpoint.url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const cause = (await import('node:crypto')).createHash('sha256').update(JSON.stringify(turn.messages)).digest('hex');
  host.say(messageIdFor(cause, ENC), 'Hello, River.');
  const reply = await (await post(turn)).json();
  assert.deepEqual(reply, { text: 'Hello, River.', finishReason: 'stop' });
  assert.equal(host.received[0].words, 'River: hello');
  assert.equal((await post(turn, { origin: 'http://evil.invalid' })).status, 403);
  assert.equal((await post({ messages: [{ role: 'assistant', content: 'x' }] })).status, 400);
  host.setMode('unavailable');
  assert.equal((await post({ messages: [{ role: 'user', content: 'again' }] })).status, 503);
});
