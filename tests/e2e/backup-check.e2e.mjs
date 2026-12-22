// "Check a saved backup" and what a restore says afterwards, through visible controls in the real app.
//   check    Settings > Transfer chats and backups > Check a saved backup: a wrong password, then the right one; the counts, the damaged and the missing items are named, and everything the
//            browser stores (localStorage, sessionStorage, every IndexedDB record) is the same text before and after
//   restore  the same file through Import: the damaged document is named in one message and the others arrive; an undamaged file is imported with no message
//   node scripts/e2e.mjs backup-check
import assert from 'node:assert/strict';
import { launch } from './harness.mjs';
import { encryptString } from '../../chat/crypto.mjs';

const PASS = 'synthetic-check-passphrase';
const thread = (id, title, files) => ({ id, title, createdAt: 1, updatedAt: 1, messages: [{ id: 'm-' + id, role: 'user', content: 'Synthetic question ' + id, at: 1, attachments: files.map(([docId, name]) => ({ id: docId, name, kind: 'text' })) }] });
const text = (id, name, body) => ({ id, name, kind: 'text', size: 5, addedAt: 1, text: body });
const backup = {
  format: 'plc-backup/1', exportedAt: Date.UTC(2026, 10, 5, 12), app: {},
  threads: [thread('check-1', 'Synthetic holiday', [['doc-1', 'packing.txt'], ['doc-2', 'broken.txt'], ['doc-9', 'left-behind.csv']])],
  folders: [{ id: 'folder-1', name: 'Synthetic garden' }], memory: { enabled: true, items: [{ id: 'i', text: 'Synthetic memory' }] },
  presets: [{ id: 'preset-1', name: 'Synthetic pirate', prompt: 'Arr' }], prefs: { instructions: '', enterSends: null },
  docs: [text('doc-1', 'packing.txt', 'socks'), text('doc-2', 'broken.txt', undefined)]
};
const undamaged = { ...backup, threads: [thread('check-2', 'Synthetic second', [['doc-3', 'second.txt']])], docs: [text('doc-3', 'second.txt', 'fine')] };
const seal = async data => ({ name: 'saved.encrypted.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(await encryptString(JSON.stringify(data), PASS, { meta: { exportedAt: data.exportedAt } }))) });

const run = await launch({ port: 18691 });
const { page } = run;
page.setDefaultTimeout(20000);
const everythingStored = () => page.evaluate(async () => {
  const ask = r => new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
  const out = { local: Object.entries(localStorage).sort(), session: Object.entries(sessionStorage).sort(), databases: {} };
  for (const { name } of (await indexedDB.databases()).sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const db = await ask(indexedDB.open(name)); out.databases[name] = {};
    for (const store of db.objectStoreNames) { const s = db.transaction(store).objectStore(store); const [keys, values] = await Promise.all([ask(s.getAllKeys()), ask(s.getAll())]); out.databases[name][store] = [keys, values]; }
    db.close();
  }
  return JSON.stringify(out);
});
const documents = () => page.evaluate(async () => {
  const { docStore } = await import(window.plcApp.moduleBase() + 'chat/documents/doc-store.mjs');
  return (await docStore.all()).map(d => d.name).sort();
});
const dialog = title => page.locator(`.app-dialog:has(h2:text-is("${title}"))`);
async function openTransfer() {
  if (!await page.locator('#settingsPage').isVisible()) {
    await page.getByRole('button', { name: 'This device menu' }).click();
    await page.locator('.shell-pop-row:has-text("Settings")').click();
  }
  await page.locator('.settings-nav-item[data-section="data"]').click();
  await page.locator('#settingsPage #transferChatsBtn').click();
  await page.locator('#checkBackupBtn').waitFor();
}
async function choose(button, file) {
  await openTransfer();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('.app-dialog').getByRole('button', { name: button, exact: true }).click()]);
  await chooser.setFiles(file);
}
async function unlock(password) {
  const box = dialog('Encrypted backup');
  await box.getByLabel('Passphrase', { exact: true }).fill(password);
  await box.getByRole('button', { name: 'Unlock backup' }).click();
}

try {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell && !document.querySelector('#messageInput').disabled);
  const file = await seal(backup);
  // Start-up and Settings create their own (empty) databases a moment after they are drawn. Open the same dialog once without choosing anything, and start from when that has settled.
  await openTransfer();
  await page.keyboard.press('Escape');
  let before = await everythingStored();
  for (let calm = 0, tries = 0; calm < 3 && tries < 40; tries++) { await page.waitForTimeout(500); const now = await everythingStored(); calm = now === before ? calm + 1 : 0; before = now; }
  const unchanged = async why => { const now = await everythingStored(); if (now !== before) { let i = 0; while (now[i] === before[i]) i++; assert.fail(why + ': …' + now.slice(Math.max(0, i - 80), i + 200)); } };

  await choose('Check a saved backup', file);
  await unlock('not the password');
  await page.locator('#toast').filter({ hasText: 'did not unlock the backup' }).waitFor();
  await unchanged('a wrong password changed something');
  await unlock(PASS);
  const result = dialog('What is in this backup');
  await result.waitFor();
  const said = await result.innerText();
  for (const line of [/Saved: .*2026/, /Chats: 1/, /Documents: 1/, /Presets: 1/, /Remembered items: 1/, /Projects: 1/, /Characters: not in this file/, /Document “broken\.txt”: it is damaged/, /File used in a chat: left-behind\.csv/]) assert.match(said, line);
  await result.getByRole('button', { name: 'Done' }).click();
  await result.waitFor({ state: 'detached' });
  await unchanged('checking a backup changed something');
  assert.equal(await page.locator('#threadList li[data-id="check-1"]').count(), 0);
  console.log('PASS a saved backup is checked: counts, damage and missing files are shown, a wrong password opens nothing, and nothing stored changes');

  await choose('Import chats or backup', file);
  await unlock(PASS);
  await dialog('Import 1 conversation').getByRole('button', { name: 'Import', exact: true }).click();
  const told = dialog('Not everything was restored');
  await told.waitFor();
  assert.deepEqual(await told.locator('li').allInnerTexts(), ['Document “broken.txt”: it is damaged']);
  await told.getByRole('button', { name: 'OK' }).click();
  assert.deepEqual(await documents(), ['packing.txt']);
  console.log('PASS a restore names the document that did not come back and restores the rest');

  await choose('Import chats or backup', await seal(undamaged));
  await unlock(PASS);
  await dialog('Import 1 conversation').getByRole('button', { name: 'Import', exact: true }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('chatThreads') || '[]').some(t => t.id === 'check-2'));
  for (let i = 0; i < 40 && (await documents()).length < 2; i++) await page.waitForTimeout(100);
  await page.waitForTimeout(500);
  assert.deepEqual(await documents(), ['packing.txt', 'second.txt']);
  assert.equal(await page.locator('.app-dialog').count(), 0, 'a complete restore says nothing more');
  console.log('PASS a complete restore shows no message');
  assert.deepEqual(run.errors, []);
} finally {
  await run.close();
}
