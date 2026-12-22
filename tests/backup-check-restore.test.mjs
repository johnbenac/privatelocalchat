// A restore says by name what did not come back, and "Check a saved backup" reads the same file through the same code and writes nothing.
// The real history-io, backups and document code run here, with a small stand-in for the page; storage is a Map and an in-memory IndexedDB. The browser proof is tests/e2e/backup-check.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { memoryStorage } from '../chat/vault/vault-store.mjs';
import * as model from '../chat/threads.mjs';
import * as docs from '../chat/documents/documents.mjs';
import { encryptString } from '../chat/crypto.mjs';
import { createBackups } from '../chat/transfer/backups.mjs';
import { createHistoryIo } from '../chat/history/history-io.mjs';
import { buildRichBackup } from '../chat/transfer/portable-backup.mjs';
import { listFileFixtures, readFileFixture } from './data/files.mjs';

const root = new URL('../', import.meta.url).href;
const PASS = 'correct horse', TICKS = 40;

class Node {
  constructor(tag, text) { this.tag = tag; this.children = []; this.own = text ?? ''; this.classList = { add() {}, toggle() {} }; }
  get textContent() { return this.own + this.children.map(c => (typeof c === 'string' ? c : c.textContent)).join('\n'); }
  set textContent(v) { this.own = v; this.children = []; }
  append(...nodes) { this.children.push(...nodes); }
  appendChild(node) { this.children.push(node); return node; }
  setAttribute() {} removeAttribute() {} addEventListener() {}
}
const el = (tag, cls, text) => new Node(tag, text);

/** The page: what is stored, everything it was told to show, and the real import code on top. `refuse` names stores whose writes fail. */
function page({ passwords = [PASS], refuse = [], presets = [], characterStore } = {}) {
  const documents = new Map(), storage = memoryStorage({ mine: 'kept' }), said = [], dialogs = [], writes = [];
  let threads = [], folders = [];
  const write = (key, value) => { writes.push(key); if (refuse.includes(key)) return false; storage.setItem(key, JSON.stringify(value)); return true; };
  const show = dialog => { dialogs.push(dialog); said.push(dialog.title + '\n' + [].concat(dialog.content).map(c => c.textContent).join('\n')); };
  const memory = [];
  const host = {
    el, moduleBase: () => root, M: () => ({ model }), prefs: {}, savePrefs() {}, threads: () => threads, setThreads: list => { threads = list; },
    folders: () => folders, saveFolders: () => write('folders', folders),
    addMemory: text => { memory.push(text); return write('memory', memory); },
    assistant: {
      restoreMemory: texts => (write('memory', [...memory, ...texts]) ? (memory.push(...texts), { added: texts.length, failed: [] }) : { added: 0, failed: texts }),
      restorePresets: async items => {
        if (!items?.length) return { ok: true, added: 0 };
        if (!write('presets', items)) return { ok: false, added: 0, message: 'The presets could not be saved.' };
        return { ok: true, added: items.length, clashes: items.filter(p => presets.includes(p.name)).map(p => p.name), idMap: new Map() };
      }
    },
    prefsStore: { restore: async prefs => (write('prefs', prefs) ? { ok: true, added: Object.keys(prefs || {}) } : { ok: false, message: 'Your settings could not be saved.' }) },
    loadDocModules: async () => ({ docs, store: {
      get: async id => documents.get(id),
      put: async d => { writes.push('doc'); if (refuse.includes(d.name)) throw new Error('full'); documents.set(d.id, d); }
    } }),
    promptDialog: async () => (passwords.length ? passwords.shift() : null), showToast: m => said.push(m), openAppDialog: show, characterStore,
    persistThreads: async () => { write('threads', threads); return { saved: true }; }, currentThreadId: () => threads[0]?.id, getThread: id => threads.find(t => t.id === id),
    ensureThreadExists: () => null, selectThread() {}, renderThreadList() {}, updateChatAvailability() {}, importInput: { value: '' }
  };
  const backups = createBackups(host);
  const io = createHistoryIo(Object.assign(host, { loadCrypto: backups.loadCrypto, askPassphrase: backups.askPassphrase, restoreExtras: backups.restoreExtras }));
  const settle = async () => { for (let i = 0; i < TICKS; i++) await new Promise(r => setImmediate(r)); };
  return {
    io, host, passwords, said, dialogs, writes, documents, threads: () => threads, folders: () => folders, stored: () => JSON.stringify([...storage.keys?.() ?? []].map(k => [k, storage.getItem(k)])) + JSON.stringify([...documents]),
    async restore(file) {
      await io.importHistory({ target: { files: [file] } });
      const preview = dialogs.at(-1), action = preview.actions.find(a => a.label === 'Import');
      assert.ok(action, 'an import preview was shown: ' + said.join(' | '));
      await action.run(); await settle();
      return dialogs.slice(dialogs.indexOf(preview) + 1);
    }
  };
}
const asFile = data => ({ name: 'backup.json', type: 'application/json', text: async () => (typeof data === 'string' ? data : JSON.stringify(data)) });
const sealed = async data => asFile(await encryptString(JSON.stringify(data), PASS, { iterations: 1000, meta: { exportedAt: data.exportedAt } }));
const thread = (id, title, extra = {}) => ({ id, title, messages: [{ id: 'm-' + id, role: 'user', content: 'hello', ...extra }] });
const good = () => ({
  format: 'plc-backup/1', exportedAt: Date.UTC(2026, 10, 5, 12), threads: [thread('t1', 'Holiday plans', { attachments: [{ id: 'd1', name: 'notes.txt' }] })],
  folders: [{ id: 'f1', name: 'Garden' }], memory: { enabled: true, items: [{ id: 'i1', text: 'I like tea' }] }, presets: [{ id: 'p1', name: 'Pirate', prompt: 'Arr' }],
  prefs: { instructions: 'Be brief', enterSends: null, speechRate: 1.2 },
  docs: [{ id: 'd1', name: 'notes.txt', kind: 'text', size: 5, text: 'hello' }, { id: 'd2', name: 'plan.pdf', kind: 'pdf', size: 9, text: '[Page 1]\none\n\n[Page 2]\ntwo' }]
});

test('a restore names each document that did not come back, and still restores the rest', async () => {
  const p = page({ refuse: ['big.txt'] }), data = good();
  data.docs.splice(1, 0, { id: 'd3', name: 'broken report.pdf', kind: 'pdf', size: 9 }, { id: 'd4', name: 'Drawn boat', kind: 'picture', dataUrl: 'data:text/html,x' }, { id: 'd5', name: 'big.txt', kind: 'text', text: 'x' });
  await p.restore(await sealed(data));
  const all = p.said.join('\n');
  for (const name of ['broken report.pdf', 'Drawn boat', 'big.txt']) assert.ok(all.includes(name), name + ' is not named in: ' + all);
  assert.deepEqual([...p.documents.keys()], ['d1', 'd2']);
  assert.equal(p.documents.get('d2').pages, 2);
});

test('everything that can fail in a restore is told in one message, by name', async () => {
  const p = page({ refuse: ['folders', 'memory'], presets: ['Pirate'] }), data = good();
  data.threads.push({ id: 't2', title: 'Half read', messages: [{ id: 'a', role: 'user', content: 'ok' }, { id: 'b', role: 'user', content: 7 }] }, { title: 'Gone' });
  data.presets.push({ id: 'p2', name: 'No text' }); data.prefs.speechRate = 90;
  const after = await p.restore(await sealed(data));
  assert.equal(after.length, 1, 'one message');
  assert.equal(after[0].title, 'Not everything was restored');
  const lines = after[0].content.children[1].children.map(li => li.textContent);
  assert.deepEqual(lines, [
    'Chat “Half read”: 1 message is damaged', 'Chat “Gone”: it is damaged', 'Preset “No text”: it is damaged', 'Preference “reading speed”: it is damaged',
    'Project “Garden”: it could not be saved on this device', 'Remembered item “I like tea”: it could not be saved on this device', 'Preset “Pirate”: a different preset with this name is already here'
  ]);
  assert.deepEqual(p.folders(), [], 'a project that was not saved is not shown as if it were');
});

test('a part of the backup that is not in the expected form does not stop the others', async () => {
  const p = page(), data = { ...good(), folders: 'nonsense' };
  const [message] = await p.restore(await sealed(data));
  assert.match(message.content.textContent, /Projects: this part of the backup is damaged/);
  assert.equal(p.documents.size, 2);
  const docsOnly = page(); const [told] = await docsOnly.restore(await sealed({ format: 'plc-backup/1', threads: [thread('t1', 'A')], docs: {} }));
  assert.match(told.content.textContent, /Documents: this part/);
});

test('a complete restore says nothing more', async () => {
  const p = page();
  assert.deepEqual(await p.restore(await sealed(good())), []);
  assert.equal(p.documents.size, 2); assert.equal(p.folders()[0].name, 'Garden');
  const again = page(); again.documents.set('d1', { id: 'd1' });
  assert.deepEqual(await again.restore(await sealed({ ...good(), docs: [{ id: 'd1', name: 'notes.txt', kind: 'text' }] })), [], 'a document that is already here is not lost');
});

test('the backups that releases wrote restore without a problem and check without damage', async () => {
  for (const name of listFileFixtures()) {
    const fx = readFileFixture(name), p = page({ passwords: [fx.meta.passphrase] });
    // a plc-backup/2 is applied through the conversation records, which the browser suites file-import and rich-backup do; here it is only read
    if (fx.meta.files['encrypted-backup.json'].inner === 'plc-backup/1') assert.deepEqual((await p.restore(asFile(fx.text('encrypted-backup.json')))).map(d => d.content.textContent), [], name);
    const c = page({ passwords: [fx.meta.passphrase], characterStore: { prepareRestore: async () => ({ ok: true, omissions: [] }) } }); await c.io.checkBackup(asFile(fx.text('encrypted-backup.json')));
    assert.equal(c.dialogs.at(-1).title, 'What is in this backup', name); assert.doesNotMatch(c.said.at(-1), /Damaged/, name);
    assert.deepEqual(c.writes, []);
  }
});

test('checking a backup counts what opens, names what is damaged or missing, and changes nothing', async () => {
  const p = page(); p.documents.set('own', { id: 'own', name: 'own.txt' }); const before = p.stored();
  await p.io.checkBackup(await sealed(good()));
  assert.equal(p.dialogs.length, 1);
  for (const line of ['Chats: \n1', 'Documents: \n2', 'Presets: \n1', 'Remembered items: \n1', 'Projects: \n1', 'Characters: \nnot in this file', '2026', 'Nothing in it is damaged or missing.']) assert.ok(p.said[0].includes(line), line + ' in ' + p.said[0]);
  const data = good(); delete data.docs[0].text; data.threads.push(thread('t2', 'Other', { attachments: [{ id: 'dx', name: 'left-behind.csv' }] }));
  await p.io.checkBackup(await sealed(data)); // the password list is empty: cancelled
  assert.equal(p.dialogs.length, 1);
  const q = page(); await q.io.checkBackup(await sealed(data));
  assert.match(q.said[0], /Documents: \n1[\s\S]*Damaged\nDocument “notes.txt”: it is damaged\nNot in this file\nFile used in a chat: left-behind.csv/);
  assert.deepEqual([p.writes, q.writes, p.threads(), q.threads()], [[], [], [], []]);
  assert.equal(p.stored(), before);
});

test('a wrong password opens nothing and changes nothing', async () => {
  for (const run of ['checkBackup', 'import']) {
    const p = page({ passwords: ['wrong', 'also wrong'] }), before = p.stored(), file = await sealed(good());
    await (run === 'import' ? p.io.importHistory({ target: { files: [file] } }) : p.io.checkBackup(file));
    assert.equal(p.said.length, 2, run); assert.ok(p.said.every(m => /did not unlock the backup/.test(m)), run);
    assert.deepEqual([p.dialogs, p.writes, p.stored()], [[], [], before], run);
  }
});

test('a restore of a backup with characters and records names a damaged document too', async () => {
  const p = page(); p.host.encounters = { commit: { checkPortable: async () => ({ ok: true }), restorePortable: async threads => ({ ok: true, addedThreads: threads }) } };
  const data = good(); data.docs.push({ id: 'd9', name: 'lost.txt', kind: 'text' });
  const run = async source => {
    await p.io.importHistory({ target: { files: [await sealed(buildRichBackup(source, { characters: [], encounters: { encounters: {}, participants: {}, events: {} } }))] } });
    const preview = p.dialogs.at(-1); assert.equal(preview.title, 'Restore protected backup', p.said.join(' | '));
    let closed = 0; await preview.actions.find(a => a.label === 'Copy conversations').run({ close: () => { closed++; } }, el('button'));
    assert.equal(closed, 1); return p.dialogs.slice(p.dialogs.indexOf(preview) + 1);
  };
  const [told] = await run(data);
  assert.equal(told.content.children[1].textContent, 'Document “lost.txt”: it is damaged'); assert.deepEqual([...p.documents.keys()], ['d1', 'd2']);
  p.passwords.push(PASS); assert.deepEqual(await run(good()), [], 'nothing more is said when everything arrived');
});

test('a damaged character is named, by the check and by a refused import', async () => {
  const characterStore = { prepareRestore: async list => (list.some(c => c.bad) ? { ok: false, message: 'The saved character no longer verifies.' } : { ok: true, omissions: [] }) };
  const { closure, ...rest } = buildRichBackup({ ...good(), presets: [] }, { characters: [{ individualId: 'individual:a', preview: { name: 'Neri' } }, { individualId: 'individual:b', bad: true, preview: { name: 'Pip' } }],
    encounters: { encounters: {}, participants: {}, events: {} } });
  const file = await sealed({ ...rest, closure });
  const p = page({ characterStore }); await p.io.checkBackup(file);
  assert.match(p.said[0], /Characters: \n1[\s\S]*Character “Pip”: The saved character no longer verifies\.[\s\S]*cannot be restored as it is/);
  const q = page({ characterStore }); await q.io.importHistory({ target: { files: [file] } });
  assert.match(q.said[0], /^Import failed\n.*Character “Pip”\. Nothing was changed\.$/s);
  assert.deepEqual([p.writes, q.writes], [[], []]);
});
