// Selected-thread sharing adapter (T846): turns chosen PLC chats (plc-history/1) and chosen
// memory/preset fields (plc-backup/1) into private-exchange entries, and turns a received transfer
// into a preview and a merge plan. The preview, apply and render functions live in thread-core.mjs (also
// the browser entry); this Node half builds entries (Buffer, node:crypto). Nothing here writes state. The
// receiver applies a plan only after naming a decision for every row (add, skip, copy, replace).
import {objectIdentity} from './transfer.mjs';
import {
  BACKUP, ExchangeRefusal, HISTORY, SYSTEM, applyDecisions, checkThread, checkedFormat, plain, previewTransfer,
  renderThread, text,
} from './thread-core.mjs';

export {ExchangeRefusal, applyDecisions, previewTransfer, renderThread};

const encode = value => Buffer.from(JSON.stringify(value), 'utf8');
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function entry(id, kind, bytes, record) {
  return {
    id, kind, version: '1', source: {system: SYSTEM, record, revision: 1},
    change: {kind: 'put', previous: null}, object: objectIdentity(bytes), bytes, reference: null,
  };
}

/** One entry per selected non-temporary chat; each carries a complete one-chat plc-history/1 file. */
export function selectThreads(historyFile, threadIds, {app = null, now = 0} = {}) {
  const file = checkedFormat(historyFile, HISTORY, 'chat history file');
  const threads = Array.isArray(file.threads) ? file.threads : [];
  const out = [];
  for (const wanted of new Set(threadIds)) {
    const thread = threads.find(t => t?.id === wanted);
    if (!thread || thread.temporary) throw new ExchangeRefusal('not-selectable', `Chat ${wanted} is missing or temporary.`);
    checkThread(thread);
    const bytes = encode({format: `${HISTORY}/1`, exportedAt: now,
      app: {version: app?.version ?? null, commit: app?.commit ?? null}, threads: [thread]});
    out.push(entry(`plc-thread:${thread.id}`, 'history', bytes, thread.id));
  }
  return out.sort(byId);
}

/** Selected memory items (by index) and custom presets (by name) of a backup, as one memory entry. */
export function selectMemory(backup, {memory = [], presets = []} = {}) {
  const file = checkedFormat(backup, BACKUP, 'backup');
  const items = (file.memory?.items ?? []).filter((_, index) => memory.includes(index));
  const chosen = (file.presets ?? []).filter(p => presets.includes(p?.name));
  if (items.some(i => !text(i?.text)) || chosen.some(p => !plain(p) || !text(p.name))) {
    throw new ExchangeRefusal('invalid-memory', 'A selected memory item or preset is not readable.');
  }
  if (!items.length && !chosen.length) throw new ExchangeRefusal('not-selectable', 'Nothing was selected.');
  const bytes = encode({format: `${BACKUP}/1`, memory: {items}, presets: chosen});
  const id = `plc-memory:${objectIdentity(bytes).sha256.slice(7, 23)}`;
  return entry(id, 'memory', bytes, 'selected-fields');
}

/** Workflow and plain-character resources travel as their exact bytes. */
export function selectResource(kind, id, bytes, record = id) {
  if (kind !== 'workflow' && kind !== 'character') throw new ExchangeRefusal('not-selectable', 'Unsupported kind.');
  return entry(id, kind, Buffer.from(bytes), record);
}

