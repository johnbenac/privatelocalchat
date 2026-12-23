// Bringing the chats of a hosted copy together with the chats here (T3426, docs/HOSTED-COPY.md, "The same chat on several devices"). Pure: no storage, no page.
// Only the hosted copy uses it. A file that a person imports keeps the rule of chat/threads.mjs mergeThreads: nothing already here is changed.
//
//   joinChats(here, incoming, { marks, live }) -> { added: [thread], updated: [{ id, next }] }   `here` is not changed; throws { waiting: true } when a chat in which a reply is being written would change
//   marksOf(threads) -> { id: text }           short digests of the title, folder and so on, as they were in one copy: what tells afterwards on which side one of them was changed
//
// A LINE is one run of messages. Of two lines one covers the other when it only goes on from it; then the longer one is kept, in place. When neither covers the other, both are kept: the one from
// the copy gets an id made from the first one's (`<id>~<12 hex digits>`). The chats that share the part before the `~` are a family, and an arriving line is compared with every line of its
// family. So a line that is here already is found again under whatever id it has on another device: it never arrives a second time, and it can be continued in place too.
import { CONTINUABLE, hasDefaultTitle } from '../threads.mjs';
import { mergeRequests } from '../core/request-record.mjs';
import { sigOf, tupleDigest } from '../encounters/records.mjs';

const BRANCH = /~[0-9a-f]{12}$/, rootOf = (id) => id.replace(BRANCH, '');
const text = (value) => (value === undefined ? '' : JSON.stringify(value));

// ---- messages --------------------------------------------------------------------------------------------------------------------
const essence = (m) => JSON.stringify([m.id, m.role, m.content, m.status ?? null, (m.versions || []).map((v) => [v.content, v.status ?? null])]);
const answers = (m) => m.versions || [{ content: m.content, status: m.status }];
/** The same reply later: every answer of the first is in the second at the same place, whole or, when it had stopped early, gone on. A regenerated reply keeps its earlier answers, so it is one. */
const wentOn = (a, b) => a.id === b.id && a.role === 'assistant' && b.role === 'assistant' && answers(a).length <= answers(b).length
  && answers(a).every((v, i) => { const w = answers(b)[i]; return w.content === v.content || (CONTINUABLE.has(v.status) && w.content.startsWith(v.content)); });
const covers = (long, short) => short.length <= long.length && short.every((m, i) => essence(m) === essence(long[i]) || wentOn(m, long[i]));

/** What was sent to a provider, joined. A record whose answer was seen is not replaced by the same record from before the answer. */
function withRequests(message, a, b) {
  const settled = new Set((a.requests || []).filter((r) => r.state !== 'unknown').map((r) => r.id)), known = new Set((a.requests || []).map((r) => r.id));
  const requests = mergeRequests(a.requests, [], (b.requests || []).filter((r) => !known.has(r.id) || (!settled.has(r.id) && r.state !== 'unknown')));
  const { requests: old, ...rest } = message; return requests.length ? { ...rest, requests } : rest;
}

// ---- the other fields -------------------------------------------------------------------------------------------------------------
const FIELDS = ['title', 'systemPrompt', 'folderId', 'pinned', 'archived', 'deletedAt', 'summary', 'presetId', 'canvas'];   // the order is the order in a mark: only add at the end
const WRITTEN = ['systemPrompt', 'canvas'];   // a text the person wrote: two different ones are both kept
const leftOut = (messages) => messages.filter((m) => m.excluded).map((m) => m.id);
const sign = (value) => (value === undefined || value === '' ? '' : sigOf(value));
export const marksOf = (threads) => Object.fromEntries(threads.map((t) => [t.id, [...FIELDS.map((k) => sign(t[k])), sign(leftOut(t.messages).join('\n'))].join(' ')]));

/** Which side's value of a field is kept: the side that changed it since the copy both know; when both did, or that is not known, the chat used last. */
function sideOf(mark, at, mine, theirs, my, their) {
  if (text(mine) === text(theirs)) return 'same';
  const was = mark?.split(' ')[at];
  if (was !== undefined && sign(theirs) === was) return 'mine';
  if (was !== undefined && sign(mine) === was) return 'theirs';
  return (their.updatedAt > my.updatedAt ? 'theirs' : 'mine') + (was === undefined ? '' : ', both changed');
}
const wordsIn = (value) => (typeof value === 'object' && value ? value.text : value) || '';
/** Two texts of the person's own that cannot both stay in one chat. */
const clash = (mark, my, their) => WRITTEN.some((k) => {
  const [a, b] = [wordsIn(my[k]), wordsIn(their[k])]; if (!a || !b || a === b) return false;
  return !mark || sideOf(mark, FIELDS.indexOf(k), my[k], their[k], my, their).endsWith('both changed');
});

function joined(my, their, mark) {
  const base = covers(my.messages, their.messages) ? my : their, same = my.id === their.id;
  const shared = Math.min(my.messages.length, their.messages.length), next = { ...my, updatedAt: Math.max(my.updatedAt, their.updatedAt) };
  FIELDS.forEach((k, at) => {
    if (!same && !WRITTEN.includes(k)) return;   // the same line under another id: its title and its place are this device's own
    if (sideOf(mark, at, my[k], their[k], my, their).startsWith('theirs')) { if (their[k] === undefined) delete next[k]; else next[k] = their[k]; }
  });
  // a chat that was put in the trash on one device and went on on another is wanted
  if (same && next.deletedAt !== undefined && (my.deletedAt === undefined) !== (their.deletedAt === undefined)) {
    const [trashed, kept] = my.deletedAt === undefined ? [their, my] : [my, their]; if (!covers(trashed.messages, kept.messages)) delete next.deletedAt;
  }
  if (same) for (const k of Object.keys(their)) if (!(k in my) && !FIELDS.includes(k)) next[k] = their[k];   // a field of a newer version
  const [mine, theirs] = [my, their].map((t) => leftOut(t.messages.slice(0, shared)));
  const out = new Set(same && sideOf(mark, FIELDS.length, mine.join('\n'), theirs.join('\n'), my, their).startsWith('theirs') ? theirs : mine);
  next.messages = base.messages.map((m, i) => {
    if (i >= shared) return m;
    const a = my.messages[i], b = their.messages[i], { excluded, ...kept } = withRequests(essence(a) === essence(b) ? a : m, a, b);
    return out.has(m.id) ? { ...kept, excluded: true } : kept;
  });
  return next;
}

// ---- all chats --------------------------------------------------------------------------------------------------------------------
const sameWords = (t) => JSON.stringify([t.title, t.systemPrompt, t.messages.map((m) => [m.role, m.content])]);
const isBlank = (t) => !t.messages.length && !t.systemPrompt && !t.canvas?.text && hasDefaultTitle(t);

export function joinChats(here, incoming, { marks = {}, live = () => false } = {}) {
  const now = new Map(here.map((t) => [t.id, t])), families = new Map(), words = new Set(here.map(sameWords)), added = new Set(), changed = new Set();
  for (const t of here) families.set(rootOf(t.id), [...(families.get(rootOf(t.id)) || []), t.id]);
  const fits = (id, their) => { const my = now.get(id); return my && (covers(their.messages, my.messages) || covers(my.messages, their.messages)) && !clash(marks[their.id], my, their); };
  function join(id, their) {
    const my = now.get(id), next = joined(my, their, marks[their.id]);
    if (canonical(next) === canonical(my)) return;
    if (live(id)) throw Object.assign(new Error('a reply is being written'), { waiting: true });
    now.set(id, next); if (!added.has(id)) changed.add(id);
  }
  const rest = [];
  for (const their of incoming) if (fits(their.id, their)) join(their.id, their); else rest.push(their);
  for (const their of rest) {
    const root = rootOf(their.id), family = families.get(root) || [];
    const [found] = family.filter((id) => fits(id, their)).sort((a, b) => now.get(b).messages.length - now.get(a).messages.length || (a < b ? -1 : 1));
    if (found) { join(found, their); continue; }
    if (isBlank(their) || (!family.length && words.has(sameWords(their)))) continue;   // every new browser starts with an empty chat; and a chat imported here from a file under another id
    let id = their.id; for (let n = 0; now.has(id); n++) id = `${root}~${tupleDigest(their.messages.map(essence), their.systemPrompt, their.canvas?.text ?? '', n).slice(0, 12)}`;
    now.set(id, id === their.id ? their : { ...their, id, title: `${their.title} (imported)` }); added.add(id); families.set(root, [...family, id]);
  }
  return { added: [...added].map((id) => now.get(id)), updated: [...changed].map((id) => ({ id, next: now.get(id) })) };
}
const canonical = (v) => JSON.stringify(v, (_, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x));
