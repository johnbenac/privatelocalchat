// The page as the hosted copy sees it, without its screens: the real backup, import and merge code over a storage that is handed in. Runs in Node (tests/hosted-copy.test.mjs) and in a
// browser page (tests/e2e/hosted-copy.e2e.mjs). `store` is a vault store (createAppStorage): the chats lie in it under their usual key.
import * as model from '../../chat/threads.mjs';
import { applyDiff, clone, diffThread } from '../../chat/encounters/thread-patch.mjs';
import { outcomeOf } from '../../chat/encounters/save-outcome.mjs';
import * as docs from '../../chat/documents/documents.mjs';
import { createBackups } from '../../chat/transfer/backups.mjs';
import { createHistoryIo } from '../../chat/history/history-io.mjs';
import { createHostedContent } from '../../chat/recovery/hosted-copy.mjs';

const KEY = 'chatThreads', MEMORY = 'plc.memory.v1';
export function hostedHost(store, { refuse = () => false, documents = new Map(), records = null } = {}) {
  const get = (key, or) => JSON.parse(store.local.getItem(key) ?? or), stored = () => get(KEY, '[]');
  let threads = stored().map((t) => model.normalizeThread(t)), folders = [], base = new Map(threads.map((t) => [t.id, clone(t)]));
  const memory = get(MEMORY, '{"enabled":true,"items":[]}');
  // this tab's changes are put onto the stored chats by the page's own rules (chat/encounters/thread-commit.mjs, without its records)
  async function persistThreads(ids = null) {
    if (refuse('threads')) return { saved: false };
    if (encounters) return outcomeOf(await encounters.saveThreads(), ids);
    const list = stored(), refused = [];
    for (const t of threads) {
      const diff = diffThread(base.get(t.id), t); if (!diff) continue;
      const at = list.findIndex((s) => s.id === t.id), done = applyDiff(at < 0 ? null : list[at], diff); if (!done.ok) { refused.push(t.id); continue; }
      if (at < 0) list.push(done.thread); else list[at] = done.thread; base.set(t.id, clone(t));
    }
    for (const id of [...base.keys()]) if (!threads.some((t) => t.id === id)) { const at = list.findIndex((s) => s.id === id); if (at >= 0) list.splice(at, 1); base.delete(id); }
    store.local.setItem(KEY, JSON.stringify(list));
    return { saved: !refused.some((id) => !ids || ids.includes(id)) };
  }
  const nothing = () => {}, encounters = records?.(() => threads);   // the page's real writer with its conversation records, when a test hands it in
  const host = {
    encounters,
    el: nothing, moduleBase: () => new URL('../../', import.meta.url).href, M: () => ({ model }), prefs: {}, savePrefs: nothing, threads: () => threads, setThreads: (list) => { threads = list; }, getThread: (id) => threads.find((t) => t.id === id), currentThreadId: () => null,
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
    host, backups, documents, memory, stored,
    /** What a person does with a chat: `change(thread, model)`, then the save. */
    async edit(id, change) { change(threads.find((t) => t.id === id), model); await persistThreads(); },
    async remove(id) { threads = threads.filter((t) => t.id !== id); await persistThreads(); },
    async write(id, ...said) { const old = threads.find((t) => t.id === id); if (old) old.messages.push(...said.map((c) => model.makeMessage('user', c))); else threads.push(model.normalizeThread({ id, title: id, messages: said.map((content) => ({ role: 'user', content })) })); await persistThreads(); },
    said: () => stored().flatMap((t) => t.messages.map((m) => m.content)),
    chats: () => stored().map((t) => ({ id: t.id, title: t.title, said: t.messages.map((m) => m.content) })),
  };
}
