// The page as the hosted copy sees it, without its screens: the real backup, import and merge code over a storage that is handed in. Runs in Node (tests/hosted-copy.test.mjs) and in a
// browser page (tests/e2e/hosted-copy.e2e.mjs). `store` is a vault store (createAppStorage): the chats lie in it under their usual key.
import * as model from '../../chat/threads.mjs';
import * as docs from '../../chat/documents/documents.mjs';
import { createBackups } from '../../chat/transfer/backups.mjs';
import { createHistoryIo } from '../../chat/history/history-io.mjs';
import { createHostedContent } from '../../chat/recovery/hosted-copy.mjs';

const KEY = 'chatThreads', MEMORY = 'plc.memory.v1';
export function hostedHost(store, { refuse = () => false, documents = new Map() } = {}) {
  const get = (key, or) => JSON.parse(store.local.getItem(key) ?? or), stored = () => get(KEY, '[]');
  let threads = stored().map((t) => model.normalizeThread(t)), folders = [];
  const memory = get(MEMORY, '{"enabled":true,"items":[]}');
  // this tab's chats are put onto the stored ones, as the page's own writer does
  async function persistThreads() {
    if (refuse('threads')) return { saved: false };
    const mine = new Map(threads.map((t) => [t.id, t])), list = stored();
    store.local.setItem(KEY, JSON.stringify([...list.map((t) => mine.get(t.id) ?? t), ...threads.filter((t) => !list.some((s) => s.id === t.id))]));
    return { saved: true };
  }
  const nothing = () => {};
  const host = {
    el: nothing, moduleBase: () => new URL('../../', import.meta.url).href, M: () => ({ model }), prefs: {}, savePrefs: nothing, threads: () => threads, setThreads: (list) => { threads = list; },
    folders: () => folders, saveFolders: () => true, promptDialog: nothing, showToast: nothing, openAppDialog: nothing, renderThreadList: nothing, THREAD_KEY: KEY, persistThreads,
    assistant: {
      memory, customPresets: [], looksForBackup: () => ({}), restorePresets: async () => ({ ok: true, added: 0 }),
      restoreMemory(texts) { const fresh = texts.filter((t) => !memory.items.some((i) => i.text === t)); memory.items.push(...fresh.map((text) => ({ id: text, text }))); store.local.setItem(MEMORY, JSON.stringify(memory)); return { added: fresh.length, failed: [] }; },
    },
    prefsStore: { restore: async () => ({ ok: true, added: [] }) },
    loadDocModules: async () => ({ docs, store: { all: async () => [...documents.values()], get: async (id) => documents.get(id), put: async (d) => { if (refuse('docs')) throw new Error('full'); documents.set(d.id, d); } } }),
  };
  const backups = createBackups(host), io = createHistoryIo(Object.assign(host, backups));
  return {
    content: createHostedContent({ ...backups, ...io, persistThreads, threads: () => threads, storedThreads: stored, model }),
    host, backups, documents, memory,
    async write(id, ...said) { const old = threads.find((t) => t.id === id); if (old) old.messages.push(...said.map((c) => model.makeMessage('user', c))); else threads.push(model.normalizeThread({ id, title: id, messages: said.map((content) => ({ role: 'user', content })) })); await persistThreads(); },
    said: () => stored().flatMap((t) => t.messages.map((m) => m.content)),
    chats: () => stored().map((t) => ({ id: t.id, title: t.title, said: t.messages.map((m) => m.content) })),
  };
}
