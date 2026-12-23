// The chats of a hosted copy and the chats here (chat/recovery/joined-chats.mjs): a chat that only went on is continued in place, two that went on differently are both kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { joinChats, marksOf } from '../chat/recovery/joined-chats.mjs';
import { normalizeThread, mergeThreads, selectVersion, syncActiveVersion } from '../chat/threads.mjs';

const msg = (id, content = id, more = {}) => ({ id, role: 'user', content, at: 1, ...more }), reply = (id, content, more) => msg(id, content, { role: 'assistant', ...more });
const chat = (id, messages, more = {}) => normalizeThread({ id, title: 'T', systemPrompt: '', messages: messages.map((m) => (typeof m === 'string' ? msg(m) : m)), createdAt: 1, updatedAt: 1, ...more });
/** The chats of a device after a join. The input must not be changed. */
function take(here, incoming, options) {
  const before = JSON.stringify([here, incoming]), { added, updated } = joinChats(here, incoming, options); assert.equal(JSON.stringify([here, incoming]), before, 'the input was changed');
  const next = new Map(updated.map((u) => [u.id, u.next])); return [...here.map((t) => next.get(t.id) ?? t), ...added];
}
const lines = (chats) => chats.map((t) => [t.id.replace(/~.*/, '~'), t.messages.map((m) => m.content).join(' ')]);

test('continued in place, kept when the one here is ahead, both kept when they differ', () => {
  assert.deepEqual(lines(take([chat('x', ['a'])], [chat('x', ['a', 'b', 'c'])])), [['x', 'a b c']]);
  assert.deepEqual(lines(take([chat('x', ['a', 'b'])], [chat('x', ['a'])])), [['x', 'a b']]);
  const both = take([chat('x', ['a', 'b'])], [chat('x', ['a', 'c'])]); assert.deepEqual(lines(both), [['x', 'a b'], ['x~', 'a c']]); assert.equal(both[1].title, 'T (imported)');
  assert.deepEqual(lines(take(both, [chat('x', ['a', 'c', 'd'])])), [['x', 'a b'], ['x~', 'a c d']], 'the second line goes on in place too');
  assert.deepEqual(lines(take([chat('x', ['a', 'b'])], [chat('x', [msg('a', 'edited'), 'b'])])), [['x', 'a b'], ['x~', 'edited b']]);
  const again = reply('r', 'two', { versions: [{ content: 'one', at: 1 }, { content: 'two', at: 1 }], versionIndex: 1 });
  const kept = take([chat('x', ['a', reply('r', 'one')])], [chat('x', ['a', again])]); assert.deepEqual(lines(kept), [['x', 'a two']]); assert.deepEqual(kept[0].messages[1].versions.map((v) => v.content), ['one', 'two']);
  assert.deepEqual(take(kept, [chat('x', ['a', reply('r', 'one')])]), kept); assert.equal(take([chat('x', ['a', reply('r', 'one'), 'b'])], [chat('x', ['a', again])]).length, 2, 'the chat went on after the old answer');
  const other = reply('r', 'three', { versions: [{ content: 'one', at: 1 }, { content: 'three', at: 1 }], versionIndex: 1 }); assert.equal(take(kept, [chat('x', ['a', other])]).length, 2, 'regenerated on both');
  const first = reply('r', 'one', { versions: again.versions, versionIndex: 0 }); assert.deepEqual(take(kept, [chat('x', ['a', first])]), kept, 'only another answer is shown there'); assert.equal(take([chat('x', ['a', first])], kept)[0].messages[1].content, 'one');
  // the import of a file keeps its own rule
  assert.deepEqual(mergeThreads([chat('x', ['a'])], [chat('x', ['a', 'b'])]).threads.map((t) => t.messages.length), [1, 2]);
});

test('a reply that stopped early is the beginning of the same reply that went on; no chat is touched while a reply is written in it', () => {
  const cut = chat('x', ['a', reply('r', 'half', { status: 'interrupted' })]), whole = chat('x', ['a', reply('r', 'half and rest'), 'b']);
  assert.deepEqual(lines(take([cut], [whole])), [['x', 'a half and rest b']]); assert.deepEqual(take([whole], [cut]), [whole]);
  assert.equal(take([cut], [chat('x', ['a', reply('r', 'other')])]).length, 2);
  const live = (id) => id === 'x'; assert.throws(() => take([cut], [chat('y', ['z']), whole], { live }), (e) => e.waiting === true);
  assert.deepEqual(lines(take([whole], [cut, chat('y', ['z'])], { live })), [['x', 'a half and rest b'], ['y', 'z']], 'what does not touch that chat is taken in');
});

test('title, folder, pin: the side that changed it since the last copy wins, when both did the chat used last; an unsaved chat has no mark', () => {
  const base = chat('x', ['a']), marks = marksOf([base]), field = (here, there, m = marks) => take([chat('x', ['a'], here)], [chat('x', ['a'], there)], { marks: m })[0];
  assert.equal(field({}, { title: 'new' }).title, 'new'); assert.equal(field({ title: 'mine', updatedAt: 1 }, { updatedAt: 9 }).title, 'mine', 'a rename does not count as use, and still is the newer change');
  for (const [mine, theirs, want] of [[2, 3, 'theirs'], [3, 2, 'mine']]) assert.equal(field({ title: 'mine', updatedAt: mine }, { title: 'theirs', updatedAt: theirs }).title, want);
  assert.equal(field({ title: 'mine', updatedAt: 2 }, { title: 'theirs', updatedAt: 3 }, {}).title, 'theirs');
  const both = field({ folderId: 'f' }, { pinned: true }); assert.deepEqual([both.folderId, both.pinned], ['f', true]);
  const off = chat('x', ['a'], { pinned: true, folderId: 'f' }); const [undone] = take([off], [base], { marks: marksOf([off]) }); assert.ok(!('pinned' in undone) && !('folderId' in undone));
  const [left] = take([base], [chat('x', [msg('a', 'a', { excluded: true }), 'b'])], { marks }); assert.deepEqual(left.messages.map((m) => m.excluded), [true, undefined]);
  // in the trash there, continued here: it stays; only put in the trash there: it goes there here too
  assert.equal(take([chat('x', ['a', 'b'])], [chat('x', ['a'], { deletedAt: 5 })], { marks })[0].deletedAt, undefined); assert.equal(field({}, { deletedAt: 5 }).deletedAt, 5);
  assert.equal(take([chat('x', ['a'], { deletedAt: 5 })], [chat('x', ['a', 'b'])], { marks })[0].deletedAt, undefined);
  // two different texts of the person are both kept
  assert.equal(take([chat('x', ['a'], { systemPrompt: 'one' })], [chat('x', ['a'], { systemPrompt: 'two' })], { marks }).length, 2);
  assert.equal(take([chat('x', ['a'], { canvas: { text: 'one', updatedAt: 1 } })], [chat('x', ['a'], { canvas: { text: 'two', updatedAt: 2 } })], { marks }).length, 2);
});

test('what was sent to a provider is joined, by record, and an answer that was seen stays', () => {
  const r = (id, at, state = 'acknowledged') => ({ id, kind: 'chat', origin: 'https://a.example', at, data: { messages: 1 }, state, ...(state === 'acknowledged' && { status: 200 }) });
  const here = chat('x', [msg('a', 'a', { requests: [r('1', 1), r('3', 3, 'unknown')] })]), there = chat('x', [msg('a', 'a', { requests: [r('1', 1, 'unknown'), r('2', 2), r('3', 3)] }), msg('b', 'b', { requests: [r('4', 4)] })]);
  for (const [x, y] of [[here, there], [there, here]]) { const [t] = take([x], [y]); assert.deepEqual(t.messages.map((m) => m.requests.map((q) => q.id + q.state[0])), [['1a', '2a', '3a'], ['4a']]); assert.deepEqual(take([t], [x, y]), [t]); }
});

test('an empty new chat and a chat imported here under another id do not arrive', () => {
  assert.equal(take([chat('x', ['a'])], [chat('n', [], { title: 'New chat' }), chat('z', ['a'])]).length, 1); assert.equal(take([], [chat('n', [], { title: 'Ideas' })]).length, 1);
});

// ---- random histories -------------------------------------------------------------------------------------------------------------
const random = (seed) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
// this file's own reading of the rule, apart from the code under test
const holds = (long, short) => short.length <= long.length && short.every((m, i) => { const n = long[i]; return m.id === n.id && (m.role === 'user' ? m.content === n.content : said(m).every(([words, cut], k) => said(n)[k] && (said(n)[k][0] === words || (cut && said(n)[k][0].startsWith(words))))); });
const said = (m) => (m.versions ? m.versions.map((v) => [v.content, v.status === 'interrupted']) : [[m.content, m.status === 'interrupted']]);
const sorted = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
const texts = (chats) => new Set(chats.flatMap((t) => t.messages.flatMap((m) => [m.content, ...(m.versions || []).map((v) => v.content)])));

function history(seed) {
  const rnd = random(seed), pick = (list) => list[Math.floor(rnd() * list.length)], service = { copy: null, n: 0 }; let clock = 10, n = 0, most = 0;
  const written = new Set(), taken = new Set(), requests = new Set();
  const devices = [0, 1, 2].map((d) => ({ d, chats: [], marks: {}, at: 0 }));
  const take_ = (dev) => {
    if (!service.copy || dev.at === service.n) return false;
    const before = dev.chats; dev.chats = take(before, service.copy, { marks: dev.marks }).map((t) => normalizeThread(JSON.parse(JSON.stringify(t))));
    for (const t of [...before, ...service.copy]) assert.ok(!t.messages.length || dev.chats.some((x) => holds(x.messages, t.messages)), `seed ${seed}: a line of ${t.id} is gone`);
    for (const t of before) assert.ok(holds(dev.chats.find((x) => x.id === t.id).messages, t.messages), `seed ${seed}: the chat ${t.id} here was cut`);
    assert.equal(new Set(dev.chats.map((t) => t.id)).size, dev.chats.length); dev.marks = marksOf(service.copy); dev.at = service.n; return JSON.stringify(before) !== JSON.stringify(dev.chats);
  };
  const save = (dev) => { take_(dev); service.copy = structuredClone(dev.chats); service.n++; dev.at = service.n; dev.marks = marksOf(dev.chats); };
  const actions = {
    begin(dev) { if (dev.chats.length < 6) dev.chats.push(chat(`c${dev.d}-${++n}`, [], { title: 'chat ' + n, updatedAt: ++clock })); },
    say(dev, t) { const id = `m${++n}`, words = `words ${n}`; t.messages.push(msg(id, words, { requests: [{ id: 'q' + n, kind: 'chat', origin: 'https://a.example', at: clock, data: { messages: 1 }, state: 'unknown' }] })); written.add(words); requests.add('q' + n); t.updatedAt = ++clock;
      if (rnd() < 0.7) { const cut = rnd() < 0.3; t.messages.push(reply(`r${n}`, `answer ${n}`, cut ? { status: 'interrupted' } : {})); written.add(`answer ${n}`); } },
    goOn(dev, t) { const m = t.messages.at(-1); if (m?.status === 'interrupted') { taken.add(m.content); m.content += ' and on ' + ++n; written.add(m.content); if (rnd() < 0.7) delete m.status; syncActiveVersion(m); } },
    edit(dev, t) { const i = t.messages.findIndex((m) => m.role === 'user' && rnd() < 0.5); if (i < 0) return; for (const m of t.messages.splice(i + 1)) texts([{ messages: [m] }]).forEach((x) => taken.add(x)); taken.add(t.messages[i].content); t.messages[i].content = `edited ${++n}`; written.add(`edited ${n}`); t.updatedAt = ++clock; },
    again(dev, t) { const m = t.messages.at(-1); if (m?.role !== 'assistant') return; m.versions ??= [{ content: m.content, ...(m.status && { status: m.status }), at: 1 }]; m.versions.push({ content: `again ${++n}`, at: 1 }); m.versionIndex = m.versions.length - 1; m.content = `again ${n}`; delete m.status; written.add(m.content); },
    show(dev, t) { const m = pick(t.messages.filter((x) => x.versions)); if (m) selectVersion(m, Math.floor(rnd() * m.versions.length)); },
    rename(dev, t) { t.title = 'name ' + ++n; }, pin(dev, t) { if (t.pinned) delete t.pinned; else t.pinned = true; }, move(dev, t) { t.folderId = pick(['f1', 'f2']); }, trash(dev, t) { if (t.deletedAt) delete t.deletedAt; else t.deletedAt = ++clock; },
    instruct(dev, t) { t.systemPrompt = 'be ' + ++n; }, leaveOut(dev, t) { const m = pick(t.messages); if (m) { if (m.excluded) delete m.excluded; else m.excluded = true; } },
  };
  const names = [...Object.keys(actions), 'say', 'say', 'say', 'begin'];
  for (let i = 0; i < 40; i++) {
    const dev = pick(devices); if (rnd() < 0.35) save(dev); else if (rnd() < 0.15) take_(dev);
    else { const t = pick(dev.chats), name = pick(names); if (t || name === 'begin') { if (process.env.JOIN_LOG) console.log(dev.d, name, t?.id, t && JSON.stringify(t.messages.map((m) => [m.id, m.content]))); actions[name](dev, t); dev.chats = dev.chats.map((x) => normalizeThread(x)); } }
  }
  // nobody writes any more: how many rounds until a save and a restore change nothing on any device
  let rounds = 0; for (let quiet = false; !quiet || rounds < 2; rounds++) { assert.ok(rounds < 5, `seed ${seed}: it does not settle`); quiet = true; for (const dev of devices) { const was = JSON.stringify(dev.chats); save(dev); if (JSON.stringify(dev.chats) !== was) quiet = false; } }
  for (const dev of devices) {
    const all = texts(dev.chats), sent = new Set(dev.chats.flatMap((t) => t.messages.flatMap((m) => (m.requests || []).map((q) => q.id))));
    for (const w of written) if (!taken.has(w)) assert.ok(all.has(w), `seed ${seed}: "${w}" is not on device ${dev.d}`);
    for (const t of dev.chats) for (const m of t.messages) if (m.role === 'user' && !m.content.startsWith('edited')) assert.ok(m.requests?.some((q) => q.id === 'q' + m.id.slice(1)), `seed ${seed}: the record of ${m.id} is gone`);
    assert.ok(sent.size <= requests.size); most = Math.max(most, dev.chats.length);
  }
  const state = (dev) => dev.chats.filter((t) => !dev.chats.some((x) => x !== t && x.id.replace(/~.*/, '') === t.id.replace(/~.*/, ''))).map((t) => sorted({ ...t, updatedAt: 0, messages: t.messages.map((m) => (m.versions ? { ...m, content: '', status: '', versionIndex: 0 } : m)) })).sort();
  assert.deepEqual(state(devices[1]), state(devices[0]), `seed ${seed}: chats with one line are the same everywhere`); assert.deepEqual(state(devices[2]), state(devices[0]), `seed ${seed}`);
  return { rounds, most, split: devices[0].chats.filter((t) => t.id.includes('~')).length };
}
test('random histories on three devices: no message and no version of an answer is lost, no chat here is cut, and it settles', () => {
  const N = Number(process.env.JOIN_HISTORIES || 1500), from = Number(process.env.JOIN_SEED || 1); let rounds = 0, split = 0, most = 0;
  for (let seed = from; seed < from + N; seed++) { const r = history(seed); rounds = Math.max(rounds, r.rounds); most = Math.max(most, r.most); split += r.split ? 1 : 0; }
  assert.ok(split > N / 20, `only ${split} histories went apart: the test does not reach the rule it is for`); console.log(`${N} histories, ${split} with chats that went apart, settled after at most ${rounds} rounds, at most ${most} chats`);
});
