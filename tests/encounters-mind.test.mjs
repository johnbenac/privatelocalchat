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
import { personId, mindId, assistantId, resolveHolder, eventsOfMessage, encounterId } from '../chat/encounters/records.mjs';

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
  assert.equal(e.expression, 'external'); assert.equal(e.speaker, mindId('tm1', MIND)); assert.equal(e.content.text, 'Hello, Chris.');
  assert.deepEqual({ source: e.occ.source, id: e.occ.id }, { source: 'sonalon:ada', id: 'occ-1' }, 'her OWN occurrence, not a local one');
  assert.deepEqual(e.causes, [mine[0].id], 'caused by the person event of the message she answered');
  const p = l.participants[mindId('tm1', MIND)];
  assert.equal(p.kind, 'agent'); assert.equal(p.standing, 'asserted'); assert.equal(p.individualId, 'resident:ada'); assert.equal(p.name, 'Ada');
  assert.equal(p.origin.note, 'encounter:ada-1', 'the handoff encounter id is the participant provenance note, EXACTLY');
  assert.equal(resolveHolder(l, { thread: 'tm1' }, 'party:chris'), personId('tm1'), 'the person\'s party label resolves to the person participant');
  assert.equal(resolveHolder(l, { thread: 'tm1' }, 'resident:ada'), mindId('tm1', MIND), 'her resident id resolves to her participant');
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
  assert.equal(l.participants[mindId('tm1', MIND)].encounter, encounterId('tm1')); assert.equal(l.participants[mindId('tm2', MIND)].encounter, encounterId('tm2'));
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
      assert.equal(Object.values(l.participants).filter((p) => p.id === mindId('tm1', MIND)).length, 1);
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


// ---- the review's findings (T1649 review: F2 F3 F4 F5 F6 F7) -----------------------------------------------------------------------------------------
test('F7: her event carries standing reported and modality text, and an occurrence with no usable source is not recorded as hers', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'hi'));
  a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1', { causes: ['u1'] }));
  a.thread('tm1').messages.push(msg('nosrc', 'assistant', 'no source', { mind: { occ: { id: 'occ-x' }, causes: [], speaker: 'Ada' } }));
  a.thread('tm1').messages.push(msg('noid', 'assistant', 'no id', { mind: { occ: { source: 'sonalon:ada' }, causes: [], speaker: 'Ada' } }));
  assert.equal((await a.save()).ok, true);
  const l = ledgerOf(storage), e = eventsOfMessage(l, 'tm1', 'mind-1')[0];
  assert.equal(e.standing, 'reported'); assert.equal(e.modality, 'text');
  for (const m of ['nosrc', 'noid']) { const ev = eventsOfMessage(l, 'tm1', m)[0]; assert.notEqual(ev.expression, 'external', `${m}: an occurrence without both source and id is never recorded as her external words`); assert.notEqual(ev.speaker, mindId('tm1', MIND)); }
});

test('F3: her ending "unavailable" (could not finish replying) is interrupted, never the whole-utterance outcome; her own word stays', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'tell me'));
  for (const [i, w] of ['interrupted', 'unavailable', 'stopped', 'failed', 'length', 'completed'].entries()) a.thread('tm1').messages.push(hers('mind-' + i, 'w' + i, 'occ-' + i, { status: w }));
  assert.equal((await a.save()).ok, true);
  const l = ledgerOf(storage), got = Object.fromEntries(['interrupted', 'unavailable', 'stopped', 'failed', 'length', 'completed'].map((w, i) => [w, eventsOfMessage(l, 'tm1', 'mind-' + i)[0]]));
  assert.deepEqual(Object.fromEntries(Object.entries(got).map(([w, e]) => [w, e.outcome])), { interrupted: 'interrupted', unavailable: 'interrupted', stopped: 'stopped', failed: 'failed', length: 'length', completed: 'received' });
  assert.equal(got.unavailable.sourceOutcome, 'unavailable', 'her own word is kept as given');
});

test('F2: pointing the chat at another resident or encounter makes a NEW participant; her new words are never attributed to the old one', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'hi Ada')); a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1', { causes: ['u1'] }));
  assert.equal((await a.save()).ok, true);
  const BEA = { ...MIND, name: 'Bea', resident: 'resident:bea', encounter: 'encounter:bea-9' };
  a.thread('tm1').mind = { ...BEA };
  a.thread('tm1').messages.push(person('u2', 'hi Bea')); a.thread('tm1').messages.push(hers('mind-2', 'hello too', 'occ-2', { causes: ['u2'], speaker: 'Bea' }));
  const r = await a.save(); assert.equal(r.ok, true, JSON.stringify(r));
  const l = ledgerOf(storage), oldId = mindId('tm1', MIND), newId = mindId('tm1', BEA);
  assert.notEqual(oldId, newId);
  assert.equal(eventsOfMessage(l, 'tm1', 'mind-1')[0].speaker, oldId, 'her earlier words stay with the participant they were recorded under');
  assert.equal(eventsOfMessage(l, 'tm1', 'mind-2')[0].speaker, newId, 'her new words are under the NEW participant');
  assert.equal(l.participants[newId].individualId, 'resident:bea'); assert.equal(l.participants[newId].origin.note, 'encounter:bea-9'); assert.equal(l.participants[newId].name, 'Bea');
  assert.equal(l.participants[oldId].individualId, 'resident:ada'); assert.equal(l.participants[oldId].origin.note, 'encounter:ada-1');
  assert.equal(resolveHolder(l, { thread: 'tm1' }, 'resident:bea'), newId);
  assert.deepEqual(r.refused || [], [], 'a real reconfiguration is not a conflict');
});

test('F2: the same resident in ANOTHER encounter is a new participant and not a holder conflict; a rename alone adds nothing and conflicts with nothing', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(hers('mind-1', 'one', 'occ-1')); assert.equal((await a.save()).ok, true);
  a.thread('tm1').mind = { ...MIND, encounter: 'encounter:ada-2' };
  a.thread('tm1').messages.push(hers('mind-2', 'two', 'occ-2')); const r = await a.save(); assert.equal(r.ok, true);
  const l = ledgerOf(storage);
  assert.notEqual(eventsOfMessage(l, 'tm1', 'mind-1')[0].speaker, eventsOfMessage(l, 'tm1', 'mind-2')[0].speaker);
  assert.equal(resolveHolder(l, { thread: 'tm1' }, 'resident:ada'), mindId('tm1', MIND), 'the first mapping of the resident id stays');
  assert.deepEqual(r.refused || [], []);
  const n = Object.keys(l.participants).length;
  a.thread('tm1').mind = { ...MIND, encounter: 'encounter:ada-2', name: 'Ada Renamed' };
  a.thread('tm1').messages.push(hers('mind-3', 'three', 'occ-3')); const r2 = await a.save(); assert.equal(r2.ok, true);
  const l2 = ledgerOf(storage);
  assert.equal(Object.keys(l2.participants).length, n, 'a rename alone adds no participant'); assert.deepEqual(r2.refused || [], []);
  assert.equal(l2.participants[eventsOfMessage(l2, 'tm1', 'mind-3')[0].speaker].name, 'Ada', 'the label stays as first recorded');
});

test('F4: the encounter id is recoverable exactly, at the largest id the setup allows (200 characters); a longer one is kept as its digest', async () => {
  for (const [len, exact] of [[200, true], [199, true], [201, false]]) {
    const enc = 'e'.repeat(len), M = { ...MIND, encounter: enc };
    const storage = memStorage(), locks = fakeLocks();
    const a = openTab({ storage, locks }); a.threads.push(thread('tm1', [], { mind: M }));
    a.thread('tm1').messages.push(hers('mind-1', 'x', 'occ-1')); assert.equal((await a.save()).ok, true);
    const note = ledgerOf(storage).participants[mindId('tm1', M)].origin.note;
    if (exact) assert.equal(note, enc, `${len}: exact`); else assert.match(note, /^sha256:[0-9a-f]{64}$/, `${len}: its digest`);
  }
});

test('F5: a party label equal to the resident id is a real conflict and is REPORTED, not hidden', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const M = { ...MIND, participant: 'resident:ada' };
  const a = openTab({ storage, locks }); a.threads.push(thread('tm1', [], { mind: M }));
  a.thread('tm1').messages.push(person('u1', 'hi')); a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1'));
  const r = await a.save(); assert.equal(r.ok, true, 'the chat still saves');
  assert.ok((r.refused || []).some((x) => x.code === 'holder-mapped'), 'the clash is reported: ' + JSON.stringify(r.refused));
});

test('F6: an assistant message with NO mind occurrence in a mind chat is the local model reply it was before the chat became a mind chat: never recorded as hers', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'earlier question')); a.thread('tm1').messages.push(msg('old', 'assistant', 'an older local answer'));
  assert.equal((await a.save()).ok, true);
  const e = eventsOfMessage(ledgerOf(storage), 'tm1', 'old')[0];
  assert.equal(e.expression, 'model'); assert.notEqual(e.speaker, mindId('tm1', MIND)); assert.notEqual(e.expression, 'external');
});

// ---- the six survivors of the first mutation run (R12, R19, R24, N02, N09, N13), each killed or shown equivalent ----

test('G1 (R19, N02): her participant id is in the mind namespace and depends on BOTH the resident id and the encounter id', () => {
  const T = 'tm1', base = { resident: 'resident:ada', encounter: 'encounter:ada-1' };
  assert.match(mindId(T, base), /^p:tm1:mind:[0-9a-f]{16}$/, 'the mind namespace, never the assistant projection\'s');
  assert.notEqual(mindId(T, base), assistantId(T), 'her id never collides with the local assistant projection');
  assert.notEqual(mindId(T, base), mindId(T, { ...base, resident: 'resident:bea' }), 'another resident is another participant');
  assert.notEqual(mindId(T, base), mindId(T, { ...base, encounter: 'encounter:ada-2' }), 'another encounter is another participant');
  assert.equal(mindId(T, base), mindId(T, { ...base, name: 'A rename', participant: 'party:other', address: 'http://x' }), 'a rename or another party label alone is the same participant');
});

test('G1: in a real conversation she and the local assistant projection are two participants (the assistant has no individual id, she has hers)', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1')); assert.equal((await a.save()).ok, true);
  const l = ledgerOf(storage), her = l.participants[mindId('tm1', MIND)], asst = l.participants[assistantId('tm1')];
  assert.ok(her && asst && her.id !== asst.id);
  assert.equal(her.individualId, 'resident:ada'); assert.equal(asst.individualId ?? null, null);
});

test('G2 (N09, N13): a party label that already stands for ANOTHER participant is a real conflict and is REPORTED (the earlier mapping stays; the chat still saves)', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(person('u1', 'hi')); a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1', { causes: ['u1'] }));
  assert.equal((await a.save()).ok, true);
  // reconfigure to ANOTHER resident whose person label is the FIRST resident's id: that label already stands for her first participant
  const BEA = { ...MIND, name: 'Bea', resident: 'resident:bea', encounter: 'encounter:bea-9', participant: 'resident:ada' };
  a.thread('tm1').mind = { ...BEA };
  a.thread('tm1').messages.push(hers('mind-2', 'hello too', 'occ-2'));
  const r = await a.save(); assert.equal(r.ok, true, 'the chat still saves');
  assert.ok((r.refused || []).some((x) => x.code === 'holder-mapped' && x.message === null), 'the clash is reported on the setup, not hidden: ' + JSON.stringify(r.refused));
  const l = ledgerOf(storage);
  assert.equal(resolveHolder(l, { thread: 'tm1' }, 'resident:ada'), mindId('tm1', MIND), 'the earlier mapping of that label stays with her first participant');
});

test('G3 (R12): her event is addressed to the whole encounter (the audience the handoff means), explicitly', async () => {
  const storage = memStorage(), locks = fakeLocks();
  const a = openTab({ storage, locks }); a.threads.push(mindThread());
  a.thread('tm1').messages.push(hers('mind-1', 'hello', 'occ-1')); assert.equal((await a.save()).ok, true);
  assert.deepEqual(eventsOfMessage(ledgerOf(storage), 'tm1', 'mind-1')[0].audience, { scope: 'encounter' });
  // NOTE (R12, shown equivalent): audience is omitted-or-explicit 'encounter' by records.mjs audienceOf(null) -> { scope: 'encounter' }, so dropping the explicit field cannot change a stored event.
});
