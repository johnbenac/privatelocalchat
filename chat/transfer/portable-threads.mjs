import { normalizeThread } from '../threads.mjs';
import { normalizePictures } from '../pictures/pictures-model.mjs';
import { normalizeRequests, markRequestsCopied } from '../core/request-record.mjs';

// Rich files carry transcript data. Live bindings are kept in the source
// app and do not become usable when someone opens a portable file.
const THREAD_FIELDS = [
  'id', 'title', 'systemPrompt', 'messages', 'createdAt', 'updatedAt', 'pinned',
  'archived', 'deletedAt', 'folderId', 'summary', 'presetId', 'canvas',
];
const MESSAGE_FIELDS = [
  'id', 'role', 'content', 'at', 'notice', 'excluded', 'status', 'error', 'errorKind',
  'versions', 'versionIndex', 'model', 'tools', 'voiceNote', 'voice', 'local',
];

const ATTACHMENT_FIELDS = ['id', 'name', 'kind', 'size', 'pages', 'chars', 'note'];
const SOURCE_FIELDS = ['docId', 'chunkId', 'name', 'n', 'page'];

const pick = (record, keys) => Object.fromEntries(
  keys.filter(key => Object.hasOwn(record, key)).map(key => [key, record[key]]),
);

export function portableThread(thread) {
  if (!thread || thread.temporary || typeof thread.id !== 'string' || !thread.id ||
      !Array.isArray(thread.messages)) {
    throw new Error('A portable conversation needs a saved identity.');
  }
  const ids = new Set();
  const messages = thread.messages.map(message => {
    if (!message || typeof message.id !== 'string' || !message.id || ids.has(message.id)) {
      throw new Error('A portable conversation has a missing or duplicate message identity.');
    }
    ids.add(message.id);
    const kept = pick(message, MESSAGE_FIELDS);
    if (Array.isArray(message.attachments)) {
      kept.attachments = message.attachments.filter(ref => ref && typeof ref.id === 'string')
        .map(ref => pick(ref, ATTACHMENT_FIELDS));
    }
    if (Array.isArray(message.pictures)) {
      const pictures = normalizePictures(message.pictures);
      if (pictures.length) kept.pictures = pictures;
    }
    if (Array.isArray(message.requests)) {
      const requests = normalizeRequests(message.requests);
      if (requests.length) kept.requests = requests;
    }
    if (Array.isArray(message.sources)) {
      kept.sources = message.sources.filter(ref => ref && typeof ref.docId === 'string')
        .map(ref => pick(ref, SOURCE_FIELDS));
    }
    return kept;
  });
  const result = normalizeThread({ ...pick(thread, THREAD_FIELDS), messages }, 0);
  if (result.messages.length !== messages.length) throw new Error('A portable conversation has an unreadable message.');
  return result;
}

// Exact restore preserves identity. A differing object with the same ID
// needs a deliberate copy with a new identity and remapped encounter edges.
export function planPortableThreads(current, incoming, { copy = false, makeId } = {}) {
  const occupied = new Map(current.map(thread => [thread.id, thread]));
  const sourceIds = new Set();
  const added = [];
  const ids = new Map();
  const unchanged = [];
  for (const source of incoming) {
    let thread = portableThread(source);
    if (sourceIds.has(thread.id)) throw new Error('Duplicate portable conversation identity.');
    sourceIds.add(thread.id);
    const sourceId = thread.id;
    if (copy) {
      const id = makeId(sourceId);
      if (typeof id !== 'string' || !id || id === sourceId || sourceIds.has(id)) {
        throw new Error('Could not allocate a new conversation identity.');
      }
      thread = { ...markRequestsCopied(thread), id };
    }
    ids.set(sourceId, thread.id);
    const previous = occupied.get(thread.id);
    if (previous) {
      if (JSON.stringify(portableThread(previous)) !== JSON.stringify(thread)) {
        throw new Error('A different conversation already uses this identity.');
      }
      unchanged.push(thread.id);
      continue;
    }
    occupied.set(thread.id, thread);
    added.push(thread);
  }
  return { added, unchanged, ids };
}
