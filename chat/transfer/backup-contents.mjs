// Reading what is inside a backup, without changing anything: which parts can be used, which are damaged (by name) and which files or characters the chats mention but the backup does not hold.
// Pure: no storage, no DOM. Restoring (chat/transfer/backups.mjs) and "Check a saved backup" (chat/history/history-io.mjs) both read through this file, so a check says what a restore would do.
//
// A problem is { part, kind, name, reason }: `part` is the section of the backup (folders, memory, presets, prefs, docs, chats, characters), `kind` and `name` are the words the person sees
// (a damaged entry of a list also has the `id` it had, when it had one).
import { mergeBackupPrefs } from './prefs-restore.mjs';
import { checkRecord } from '../presentation/record.mjs';

export const DAMAGED = 'it is damaged';
const KINDS = { folders: 'Project', memory: 'Remembered item', presets: 'Preset', looks: 'Character look', prefs: 'Preference', docs: 'Document', chats: 'Chat', characters: 'Character' };
const SECTIONS = { folders: 'Projects', memory: 'Memory', presets: 'Presets', looks: 'Character looks', prefs: 'Preferences', docs: 'Documents' };
const PREFS = { instructions: 'your instructions', enterSends: 'Enter sends the message', voiceURI: 'reading voice', speechRate: 'reading speed' };
const MAX_PICTURE_CHARS = 3 * 1024 * 1024;

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const shorten = (text) => { const clean = text.replace(/\s+/g, ' ').trim(); return clean.length > 80 ? clean.slice(0, 79) + '…' : clean; };

export const problem = (part, name, reason = DAMAGED) => ({ part, kind: KINDS[part], name: isText(name) ? shorten(name) : '', reason });
/** One line for the person: Document “notes.txt”: it is damaged */
export const problemLine = (p) => p.kind + (p.whole ? '' : p.name ? ' “' + p.name + '”' : ' without a name') + ': ' + p.reason;

/** A list section of the backup: the usable entries, and a problem for each other one (or for the section when it is not a list at all). */
function readList(part, value, usable, nameOf, problems) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) { problems.push({ part, kind: SECTIONS[part], whole: true, reason: 'this part of the backup is damaged' }); return []; }
  return value.filter((item) => { if (usable(item)) return true; problems.push({ ...problem(part, nameOf(item)), id: item?.id }); return false; });
}

/** Projects, memory, presets, looks and preferences of a backup. Documents are read on their own (readDocuments), because that needs the document code. */
export function readExtras(extras) {
  const problems = [], source = isObject(extras) ? extras : {};
  const folders = readList('folders', source.folders, (f) => Boolean(f?.id) && isText(f.name), (f) => f?.name, problems);
  const memoryItems = isObject(source.memory) ? source.memory.items : source.memory;
  const memory = readList('memory', memoryItems, (i) => isText(i?.text), () => '', problems);
  const presets = readList('presets', source.presets, (p) => isText(p?.name) && isText(p.prompt), (p) => p?.name, problems);
  const looks = {};
  if (source.looks !== undefined && !isObject(source.looks)) problems.push({ part: 'looks', kind: SECTIONS.looks, whole: true, reason: 'this part of the backup is damaged' });
  else for (const [id, record] of Object.entries(source.looks || {})) {
    if (checkRecord(record).ok) looks[id] = record;
    else problems.push(problem('looks', presets.find((p) => p.id === id)?.name));
  }
  const prefs = {};
  if (source.prefs !== undefined && source.prefs !== null && !isObject(source.prefs)) problems.push({ part: 'prefs', kind: SECTIONS.prefs, whole: true, reason: 'this part of the backup is damaged' });
  else {
    const usable = mergeBackupPrefs({}, source.prefs).added;
    for (const field of Object.keys(PREFS)) {
      const value = source.prefs?.[field];
      if (usable.includes(field)) prefs[field] = value;
      else if (value !== undefined && value !== null && !(typeof value === 'string' && !value.trim())) problems.push(problem('prefs', PREFS[field]));
    }
  }
  return { folders, memory, presets, looks, prefs, problems };
}

/** The document record to keep for one entry of a backup, or null when the entry is damaged. `docs` is chat/documents/documents.mjs. */
function readDocument(d, docs) {
  if (!d?.id) return null;
  // a drawn picture is kept only as a PNG of bounded size
  if (d.kind === 'picture') return typeof d.dataUrl === 'string' && d.dataUrl.startsWith('data:image/png;base64,') && d.dataUrl.length <= MAX_PICTURE_CHARS ? d : null;
  if (d.kind === 'image') return typeof d.dataUrl === 'string' && d.dataUrl.startsWith('data:image/') ? d : null;
  if (typeof d.text !== 'string') return null;
  let pages;
  if (d.kind === 'pdf') { // the saved text carries "[Page N]" markers: restore the pages so citations keep their page numbers
    const parts = d.text.split(/\[Page (\d+)\]\n/); pages = [];
    for (let i = 1; i < parts.length; i += 2) pages.push({ page: Number(parts[i]), text: (parts[i + 1] || '').trim() });
  }
  try { return { ...docs.buildDocument({ id: d.id, name: d.name, size: d.size, kind: d.kind, text: d.text, pages: pages?.length ? pages : undefined, now: d.addedAt }), library: d.library, scope: d.scope }; }
  catch { return null; }
}

export function readDocuments(list, docs) {
  const problems = [], records = [];
  readList('docs', list, (d) => { const record = readDocument(d, docs); if (record) records.push(record); return Boolean(record); }, (d) => d?.name, problems);
  return { records, problems };
}

/** What a newer version of the app owns here, item by item, so nothing left out goes unsaid. `skip` holds section names. */
export function heldProblems(extras, skip) {
  const reason = 'a newer version of the app saved yours here, so this version leaves them as they are';
  const names = {
    folders: () => (Array.isArray(extras.folders) ? extras.folders : []).map((f) => f?.name),
    memory: () => (Array.isArray(extras.memory?.items) ? extras.memory.items : []).map((i) => i?.text),
    presets: () => (Array.isArray(extras.presets) ? extras.presets : []).map((p) => p?.name),
    prefs: () => mergeBackupPrefs({}, extras.prefs).added.map((field) => PREFS[field]),
    docs: () => (Array.isArray(extras.docs) ? extras.docs : []).map((d) => d?.name)
  };
  return [...skip].flatMap((part) => (names[part]?.() || []).map((name) => problem(part, name, reason)));
}
export const prefProblems = (prefs, reason) => Object.keys(prefs).map((field) => problem('prefs', PREFS[field], reason));

/** validateHistory's `damaged` list (chat/threads.mjs) in words. */
export const chatProblems = (damaged) => (damaged || []).map(({ title, messages }) =>
  problem('chats', title, messages ? messages + (messages === 1 ? ' message is' : ' messages are') + ' damaged' : DAMAGED));

/** The names of the files and drawn pictures the chats mention that are not among the backup's documents. */
export function missingDocuments(threads, docs) {
  const held = new Set((Array.isArray(docs) ? docs : []).map((doc) => doc?.id)), missing = new Set();
  for (const thread of threads) for (const message of thread.messages) {
    for (const ref of message.attachments || []) if (!held.has(ref.id)) missing.add(ref.name || ref.id);
    for (const ref of message.sources || []) if (!held.has(ref.docId)) missing.add(ref.name || ref.docId);
    for (const ref of message.pictures || []) if (!held.has(ref.docId)) missing.add('Picture: ' + (ref.prompt || ref.docId).slice(0, 80));
  }
  return [...missing].filter(Boolean);
}
