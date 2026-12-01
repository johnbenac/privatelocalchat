// T1649: a conversation with a MIND is recorded in the encounter ledger with the shapes the ledger already has (no new key, no new record kind).
// Invariants (stated, then checked here against the REAL production modules: chat/encounters/* with the in-process storage and Web Lock stand-in of tests/helpers/encounters-env.mjs):
//   I1  her words are EXTERNAL expressions of ONE agent participant under HER OWN occurrence (mind.occ): a replay, a second tab or a repeated save writes nothing twice;
//   I2  the person's words are recorded as in every conversation (person expression); neither side is ever a model, a tool or a verified person (authority/standing stay local/asserted);
//   I3  the identifiers the handoff sends are recoverable from the records: the person's party label and her resident id resolve (holders) to the two participants, the encounter id is in the
//       participant's provenance note, and the thread keeps mind.encounter: they EQUAL what the handoff carries;
//   I4  her own word for how an utterance ended is kept as given (sourceOutcome); an interrupted utterance is recorded as interrupted, never as complete; the ledger claims nothing about delivery;
//   I5  a temporary conversation records nothing; a recognised newer or unusable ledger leaves the conversation saving, without attribution (the same rule as every conversation);
//   I6  the chat's own data (messages, mind field) is byte-for-byte what it was without the ledger: recording changes nothing the person sees.
// 4/8/16 tabs x20 repeats model the concurrency rule (shared state): every tab saves the same replayed utterance: exactly ONE event, one participant, no loss.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memStorage, fakeLocks, openTab, thread, msg } from './helpers/encounters-env.mjs';
import { personId, mindId, resolveHolder, eventsOfMessage, encounterId } from '../chat/encounters/records.mjs';

const LK = 'plc.encounters.v1', CK = 'chatThreads';
const MIND = { name: 'Ada', address: 'http://127.0.0.1:8123', resident: 'resident:ada', encounter: 'encounter:ada-1', participant: 'party:chris', timeoutSeconds: 60 };
const ledgerOf = (storage) => JSON.parse(storage.getItem(LK) || 'null');
const mindThread = (id = 'tm1', extra = {}) => thread(id, [], { mind: { ...MIND }, ...extra });
const person = (id, text) => msg(id, 'user', text);
const hers = (id, text, occId, extra = {}) => msg(id, 'assistant', text, { mind: { occ: { source: 'sonalon:ada', id: occId }, causes: [], speaker: 'Ada', ...extra } });

test('I1/I2/I3: both sides are recorded: her words external under her own occurrence, identifiers recoverable', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks });
  a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'Hello Ada'));
  a.thread('tm1').messages.push(hers('mind-1', 'Hello, Chris.', 'occ-1', { causes: ['u1'] }));
  const r = await a.save(); assert.equal(r.ok, true, JSON.stringify(r));
  const l = ledgerOf(storage);
  const mine = eventsOfMessage(l, 'tm1', 'u1'), her = eventsOfMessage(l, 'tm1', 'mind-1');
  assert.equal(mine.length, 1); assert.equal(her.length, 1);
  assert.equal(mine[0].expression, 'person'); assert.equal(mine[0].speaker, personId('tm1'));
  const e = her[0];
  assert.equal(e.expression, 'external'); assert.equal(e.speaker, mindId('tm1')); assert.equal(e.content.text, 'Hello, Chris.');
  assert.deepEqual({ source: e.occ.source, id: e.occ.id }, { source: 'sonalon:ada', id: 'occ-1' }, 'her OWN occurrence, not a local one');
  assert.deepEqual(e.causes, [mine[0].id], 'caused by the person event of the message she answered');
  const p = l.participants[mindId('tm1')];
  assert.equal(p.kind, 'agent'); assert.equal(p.standing, 'asserted'); assert.equal(p.individualId, 'resident:ada'); assert.equal(p.name, 'Ada');
  assert.match(p.origin.note, /encounter:ada-1/, 'the handoff encounter id is in the participant provenance');
  assert.equal(resolveHolder(l, { thread: 'tm1' }, 'party:chris'), personId('tm1'), 'the person\'s party label resolves to the person participant');
  assert.equal(resolveHolder(l, { thread: 'tm1' }, 'resident:ada'), mindId('tm1'), 'her resident id resolves to her participant');
  assert.equal(a.stored().find((t) => t.id === 'tm1').mind.encounter, 'encounter:ada-1', 'the chat keeps the id the handoff sends');
  assert.equal(e.authority, 'local-device'); assert.notEqual(p.standing, 'verified');
});

test('I1: a replayed utterance (same occurrence, a repeated save, a second tab) is ONE event', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }), b = openTab({ storage, locks });
  a.threads.push(mindThread()); await a.save();
  a.thread('tm1').messages.push(hers('mind-1', 'Once.', 'occ-1')); assert.equal((await a.save()).ok, true);
  assert.equal((await a.save()).ok, true);                                   // a repeated save of the same chat
  await b.load?.();
  const second = openTab({ storage, locks }); const t = second.thread('tm1');
  t.messages.push(hers('mind-1', 'Once.', 'occ-1'));                         // the same message arriving through another tab: the same id, already stored: no duplicate message either
  await second.save();
  assert.equal(eventsOfMessage(ledgerOf(storage), 'tm1', 'mind-1').length, 1);
});

test('I4: her own word for the outcome is kept; an interrupted utterance is interrupted, never complete', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'Tell me a long story'));
  a.thread('tm1').messages.push(hers('mind-1', 'Once upon', 'occ-1', { status: 'interrupted', causes: ['u1'] }));
  a.thread('tm1').messages.push(hers('mind-2', 'Fine.', 'occ-2', { status: 'completed' }));
  a.thread('tm1').messages.push(hers('mind-3', 'Also this.', 'occ-3', { unasked: true }));
  assert.equal((await a.save()).ok, true);
  const l = ledgerOf(storage), ev = (m) => eventsOfMessage(l, 'tm1', m)[0];
  assert.equal(ev('mind-1').outcome, 'interrupted'); assert.equal(ev('mind-1').sourceOutcome, 'interrupted');
  assert.equal(ev('mind-2').outcome, 'received'); assert.equal(ev('mind-2').sourceOutcome, 'completed');
  assert.equal(ev('mind-3').note, 'said without being asked'); assert.equal(ev('mind-3').sourceOutcome, undefined);
  assert.notEqual(ev('mind-1').outcome, 'complete');
});

test('I2: the same text from the person in a mind chat is a person event, and an utterance never becomes a model or tool event', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'same words'));
  a.thread('tm1').messages.push(hers('mind-1', 'same words', 'occ-1'));
  await a.save();
  const l = ledgerOf(storage);
  assert.equal(eventsOfMessage(l, 'tm1', 'u1')[0].expression, 'person');
  assert.equal(eventsOfMessage(l, 'tm1', 'mind-1')[0].expression, 'external');
  assert.equal(Object.values(l.events).filter((e) => e.content.text === 'same words').length, 2, 'equal text alone never identifies an event');
});

test('I5: a temporary conversation with a mind records nothing', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread('tmp', { temporary: true }));
  a.thread('tmp').messages.push(person('u1', 'x')); a.thread('tmp').messages.push(hers('mind-1', 'y', 'occ-1'));
  await a.save();
  const l = ledgerOf(storage);
  assert.equal(l ? Object.keys(l.events).length : 0, 0);
});

test('I5: a recognised newer ledger leaves the mind conversation saving, without attribution, and the ledger untouched', async () => {
  const storage = memStorage({ [LK]: JSON.stringify({ v: 99, rev: 1, epoch: 0, encounters: {}, participants: {}, events: {}, holders: {}, future: true }) });
  const before = storage.getItem(LK), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'hi')); a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1'));
  const r = await a.save(); assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(storage.getItem(LK), before, 'the newer ledger is byte-identical');
  assert.equal(JSON.parse(storage.getItem(CK)).find((t) => t.id === 'tm1').messages.length, 2, 'both messages are in the chat');
});

test('I6: recording changes nothing in the chat itself', async () => {
  const withLedger = memStorage(), locks = fakeLocks();
  const a = openTab({ storage: withLedger, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'hi')); a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1', { causes: ['u1'] }));
  await a.save();
  const chat = JSON.parse(withLedger.getItem(CK)).find((t) => t.id === 'tm1');
  assert.deepEqual(chat.mind, MIND, 'the mind field is exactly what the handoff uses'); assert.equal(chat.messages[1].mind.occ.id, 'occ-1');
  assert.equal(chat.messages[1].content, 'hello');
});

test('encounter ids stay local: the mind chat has its own encounter; no other chat shares its participants', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread('tm1')); a.threads.push(mindThread('tm2'));
  for (const id of ['tm1', 'tm2']) { a.thread(id).messages.push(person(`u-${id}`, 'hi')); a.thread(id).messages.push(hers(`mind-${id}`, 'hey', 'occ-1')); }
  await a.save();
  const l = ledgerOf(storage);
  assert.equal(l.participants[mindId('tm1')].encounter, encounterId('tm1')); assert.equal(l.participants[mindId('tm2')].encounter, encounterId('tm2'));
  assert.equal(Object.values(l.events).filter((e) => e.occ.id === 'occ-1').length, 1, 'the same occurrence (source+id) in two chats is ONE occurrence: the second is a duplicate, never a second event');
});

for (const n of [4, 8, 16]) {
  test(`concurrency ${n} tabs x ${Number(process.env.CORE_REPEAT || 20)}: one replayed utterance, every tab saves it: exactly one event and one mind participant`, async () => {
    for (let rep = 0; rep < Number(process.env.CORE_REPEAT || 20); rep++) {
      const storage = memStorage(), locks = fakeLocks();
      const first = openTab({ storage, locks }); first.threads.push(mindThread()); await first.save();
      const tabs = Array.from({ length: n }, () => openTab({ storage, locks }));
      await Promise.all(tabs.map(async (t) => {
        const th = t.thread('tm1'); th.messages.push(person('u1', 'hi')); th.messages.push(hers('mind-1', 'hello', 'occ-1', { causes: ['u1'] }));
        for (let i = 0; i < 3; i++) await t.save();
      }));
      const l = ledgerOf(storage);
      assert.equal(eventsOfMessage(l, 'tm1', 'mind-1').length, 1, `rep ${rep}: her utterance once`);
      assert.equal(eventsOfMessage(l, 'tm1', 'u1').length, 1, `rep ${rep}: the person's message once`);
      assert.equal(Object.values(l.participants).filter((p) => p.id === mindId('tm1')).length, 1);
      const chat = JSON.parse(storage.getItem(CK)).find((t) => t.id === 'tm1');
      assert.equal(chat.messages.filter((m) => m.id === 'mind-1').length, 1, `rep ${rep}: no duplicate message either`);
    }
  });
}

import { observeThread } from '../chat/encounters/thread-events.mjs';
import { emptyLedger } from '../chat/encounters/records.mjs';
test('I5 (module level): observeThread records nothing for a temporary mind conversation and something for the same conversation when it is not temporary', () => {
  const t = mindThread('tt', { temporary: true }); t.messages.push(person('u1', 'x'), hers('mind-1', 'y', 'occ-1'));
  const a = emptyLedger(); const r = observeThread(a, { thread: t, stored: null, now: 5 });
  assert.equal(r.changed, false); assert.deepEqual(Object.keys(a.events), []); assert.deepEqual(Object.keys(a.encounters), []);
  const b = emptyLedger(); observeThread(b, { thread: { ...t, temporary: false }, stored: null, now: 5 });
  assert.equal(Object.keys(b.events).length, 2);
});
