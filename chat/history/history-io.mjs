// Chat history in and out: download it as JSON, import this app's export or a ChatGPT / Claude export (with a preview before anything changes), check a saved backup, delete all of it.
// createHistoryIo(host) returns { exportHistory, importHistory, checkBackup, clearChatHistory, openContents, describeContents, addContents }.
//
// Reading is apart from applying: parseFile and openContents read a file and change nothing. importHistory previews and applies what they return; checkBackup only shows it;
// addContents adds it without a screen (chat/recovery/hosted-copy.mjs).
// "Nothing already here is changed" is the rule of every file. Only the hosted copy hands addContents a `join`, which may also continue a chat that is here.
//
// host: el, M() (pure chat modules), moduleBase(), threads(), setThreads(list), currentThreadId(), clearCurrentThread(), prefs, savePrefs, saveThreads, getThread, ensureThreadExists,
// selectThread, renderThreadList, updateChatAvailability, loadCrypto, askPassphrase, restoreExtras, openAppDialog, confirmDialog, showToast, THREAD_KEY, ACTIVE_THREAD_KEY,
// importInput, threadTitleInput, systemPromptInput, messageInput, messagesEl, loadDocModules
import { app as appStorage, appLocal } from "../vault/vault-store.mjs";
import { refuseIfNewer, buildHistoryFile } from "../transfer/file-formats.mjs";
import { outcomeOf, sentence } from "../encounters/save-outcome.mjs";
import { RICH_BACKUP_FORMAT, readRichBackup } from "../transfer/portable-backup.mjs";
import { FEED_REGISTRY_KEY, permitsPortableThreadRestore } from "../encounters/feed-registry.mjs";
import { validatePortableEncounters } from "../encounters/portable-encounters.mjs";
import { chatProblems, missingDocuments, problem, problemLine, readDocuments, readExtras } from "../transfer/backup-contents.mjs";
export function createHistoryIo(host) {
  const { el, prefs, savePrefs, saveThreads, persistThreads, getThread, ensureThreadExists, selectThread, renderThreadList, updateChatAvailability, loadCrypto,
    askPassphrase, restoreExtras, openAppDialog, confirmDialog, showToast, THREAD_KEY, ACTIVE_THREAD_KEY, importInput, threadTitleInput,
    systemPromptInput, messageInput, messagesEl } = host;
  function exportHistory() {
    prefs.lastExportAt = Date.now(); savePrefs();
    const dataStr = JSON.stringify(buildHistoryFile(host.threads().filter(t => !t.temporary), { app: window.APP_BUILD }), null, 2);
    const blob = new Blob([dataStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'chat-history.json';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  // Stores that a newer version wrote are held read-only (stage 1): an import into one would say it worked and save nothing, so it says so first.
  const heldReadOnly = keys => keys.filter(k => appStorage.blocked.includes(k));
  // which of a backup's extras (projects, memory, presets, preferences) belong to a store held read-only; named by family, so the keys stay named only by their owners
  const heldExtras = () => {
    const held = new Set(appStorage.blocked.map(k => /^plc\.(folders|memory|presets|prefs)\./.exec(k)?.[1]).filter(Boolean));
    if ((globalThis.__plcFormatGuard?.databases || []).includes('plc-docs')) held.add('docs');   // the document database was written by a newer version
    return held;
  };

  async function readImportFile(file) {
    if (/\.zip$/i.test(file.name) || file.type === 'application/zip') {
      const zip = await import(host.moduleBase() + 'chat/transfer/zip.mjs');
      return zip.readConversationsJson(new Uint8Array(await file.arrayBuffer()));
    }
    return file.text();
  }

  /** The parsed file. A file from a newer format is refused whole, before anything else is judged. */
  async function parseFile(file) {
    const text = await readImportFile(file);
    let data;
    try { data = JSON.parse(text); } catch { throw new Error('The file is not valid JSON.'); }
    refuseIfNewer(data);
    return data;
  }

  /**
   * What a parsed file holds, after asking for its password when it has one. Changes nothing. null when the person gave no password.
   *   { rich: true, file, threads, characters, records, prepared, refusal, problems, exportedAt }   plc-backup/2; `refusal` says why its characters, and so the whole file, cannot be restored
   *   { rich: false, threads, note, extras, foreign, problems, exportedAt }                         every other file
   * `problems` are the chats and characters that cannot be read, by name.
   */
  async function openContents(data) {
    const sealed = (await loadCrypto()).isEncryptedBackup(data);
    let exportedAt = data?.exportedAt ?? data?.meta?.exportedAt;
    if (sealed) { data = await askPassphrase(data); if (!data) return null; refuseIfNewer(data); exportedAt = data.exportedAt ?? exportedAt; }
    if (data?.format === RICH_BACKUP_FORMAT) {
      if (!sealed) throw new Error('A rich backup must be opened from its protected backup file.');
      const { threads, characters, encounters } = readRichBackup(data);
      const records = validatePortableEncounters(encounters, threads);
      const prepared = characters.length ? await host.characterStore.prepareRestore(characters) : null;
      const problems = [];
      if (prepared && !prepared.ok) for (const character of characters) { // which of them it is
        const alone = await host.characterStore.prepareRestore([character]);
        if (!alone.ok) problems.push(problem('characters', character.preview?.name || character.individualId, alone.message));
      }
      return { rich: true, file: data, threads, characters, records, prepared, refusal: prepared && !prepared.ok ? prepared.message : '', problems, exportedAt };
    }
    const extras = data && data.format === 'plc-backup/1' ? data : null;
    const foreignModule = await import(host.moduleBase() + 'chat/transfer/foreign-import.mjs');
    const foreign = foreignModule.convertForeign(data);
    if (foreign) return { rich: false, threads: foreign.threads, note: foreignModule.describeForeign(foreign), extras, foreign: true, problems: [], exportedAt };
    const checked = host.M().model.validateHistory(data);
    if (!checked.ok) throw new Error(checked.error);
    const note = checked.skipped ? checked.skipped + ' unusable entr' + (checked.skipped === 1 ? 'y was' : 'ies were') + ' left out.' : '';
    return { rich: false, threads: checked.threads, note, extras, foreign: false, problems: chatProblems(checked.damaged), exportedAt };
  }

  const lines = list => { const ul = el('ul', 'flow-changes'); list.forEach(text => ul.append(el('li', null, text))); return ul; };
  /** After a restore: what was in the backup and is not here now, by name. Nothing is said when everything arrived. */
  function tellNotRestored(problems) {
    if (!problems.length) return;
    const content = el('div'); content.id = 'notRestored';
    content.append(el('p', null, problems.length === 1 ? 'This item is in the backup but was not restored:' : 'These items are in the backup but were not restored:'), lines(problems.map(problemLine)));
    openAppDialog({ title: 'Not everything was restored', content, actions: [{ label: 'OK', primary: true }] });
  }

  const missingCharacters = ({ records, characters }) => {
    const included = new Set(characters.map(character => character.individualId));
    return Object.values(records.participants).filter((participant, i, all) => participant.individualId?.startsWith('individual:') && !included.has(participant.individualId)
      && all.findIndex(other => other.individualId === participant.individualId) === i);
  };

  /** What openContents found, for the person: how much of each kind, and by name what is damaged or missing. */
  async function describeContents(found) {
    const source = found.rich ? found.file : found.extras, content = el('div'); content.id = 'backupCheck';
    const extras = readExtras(source);
    const documents = source?.docs === undefined ? null : readDocuments(source.docs, (await host.loadDocModules()).docs);
    const counts = el('ul', 'flow-included');
    const row = (label, value) => { const li = el('li'); li.append(el('strong', null, label + ': '), String(value)); counts.append(li); };
    const count = (key, list) => (source?.[key] === undefined ? 'not in this file' : list.length);
    const saved = new Date(found.exportedAt ?? NaN);
    if (!Number.isNaN(saved.getTime())) row('Saved', saved.toLocaleString());
    row('Chats', found.threads.length);
    row('Documents', documents ? documents.records.length : 'not in this file');
    row('Characters', found.rich ? found.characters.length - found.problems.length : 'not in this file');
    row('Presets', count('presets', extras.presets));
    row('Remembered items', count('memory', extras.memory));
    row('Projects', count('folders', extras.folders));
    content.append(el('p', null, 'The file opened. This is what can be read in it:'), counts);
    if (found.foreign && found.note) content.append(el('p', null, found.note));
    const damaged = [...found.problems, ...extras.problems, ...(documents?.problems || [])].map(problemLine);
    const missing = missingDocuments(found.threads, source?.docs).map(name => 'File used in a chat: ' + name);
    if (found.rich) {
      for (const participant of missingCharacters(found)) missing.push('Character used in a chat: ' + (participant.name || participant.individualId));
      for (const { individualId, omission } of found.prepared?.omissions || []) {
        missing.push('File of the character ' + (found.characters.find(character => character.individualId === individualId)?.preview?.name || individualId) + ': ' + (omission.id || omission.reason || 'unavailable'));
      }
    }
    if (damaged.length) content.append(el('h3', null, 'Damaged'), lines(damaged));
    if (missing.length) content.append(el('h3', null, 'Not in this file'), lines(missing));
    if (found.refusal) content.append(el('p', null, 'This backup cannot be restored as it is: ' + found.refusal));
    else if (!damaged.length && !missing.length) content.append(el('p', null, 'Nothing in it is damaged or missing.'));
    content.append(el('p', 'hint-text', 'This was only a check. Nothing was imported or changed.'));
    return content;
  }

  /** "Check a saved backup": opens a file and says what is in it. Reads only: nothing is stored and nothing is imported. */
  async function checkBackup(file) {
    try {
      const found = await openContents(await parseFile(file));
      if (!found) return;
      const content = await describeContents(found);
      openAppDialog({ title: 'What is in this backup', content, actions: [{ label: 'Done', primary: true }] });
    } catch (err) {
      openAppDialog({ title: 'This file cannot be restored', content: el('p', null, err.message + ' This was only a check.'), actions: [{ label: 'OK', primary: true }] });
    }
  }

  /**
   * Import chat history. The file is read and checked first, nothing changes until the person confirms a preview.
   * Accepts this app's exports, and ChatGPT or Claude data exports (the .zip or its conversations.json).
   */
  async function importHistory(event) {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const data = await parseFile(file);
      if (heldReadOnly([THREAD_KEY]).length) throw new Error('The chats in this browser were saved by a newer version of the app, so this version cannot add to them.');
      const found = await openContents(data);
      if (!found) return;
      if (!found.rich) showImportPreview(found);
      else if (found.refusal) throw new Error(found.refusal + (found.problems.length ? ' ' + found.problems.map(p => p.kind + ' “' + p.name + '”.').join(' ') : ''));
      else previewRichBackup(found);
    } catch (err) {
      openAppDialog({ title: 'Import failed', content: el('p', null, err.message + ' Nothing was changed.'), actions: [{ label: 'OK', primary: true }] });
    } finally {
      importInput.value = '';
    }
  }

  function previewRichBackup({ file, threads, characters, records, prepared }) {
    const content = el('div');
    content.append(el('p', null, threads.length + ' saved conversations and ' + characters.length + ' saved characters.'));
    const omittedLineage = Object.values(records.encounters).reduce((count, encounter) =>
      count + Object.keys(encounter.omittedLineage || {}).length, 0);
    if (omittedLineage) content.append(el('p', null, omittedLineage + ' branch sources are outside the backup.'));
    if (threads.some(thread => thread.presetId)) content.append(el('p', null, 'Imported presets receive new IDs. Restored chats keep their instructions and can select a preset again.'));
    for (const name of missingDocuments(threads, file.docs)) content.append(el('p', null, 'Document outside this backup: ' + name));
    for (const { individualId } of missingCharacters({ records, characters })) content.append(el('p', null, 'Character dependency outside this backup: ' + individualId));
    for (const { individualId, omission } of prepared?.omissions || []) {
      content.append(el('p', null, 'Omitted resource for ' + individualId + ': ' + (omission.id || omission.reason || 'unavailable')));
    }
    const extras = el('input');
    extras.type = 'checkbox';
    extras.checked = true;
    const label = el('label', 'list-row');
    label.append(extras, el('span', null, 'Also restore projects, memory, presets, preferences and included documents'));
    content.append(label);
    const sourceSession = appStorage.vaultSession;
    const sourceMode = appStorage.active;
    const stillCurrent = () => appStorage.vaultSession === sourceSession && appStorage.active === sourceMode;
    const ids = new Set(threads.map(thread => thread.id));
    const allowsRestore = () => !appStorage.blocked.includes(FEED_REGISTRY_KEY) && permitsPortableThreadRestore(appLocal, ids);
    let applying = false;
    let copyIds = null;
    const apply = async (copy) => {
      if (!stillCurrent()) { showToast('Encryption changed while reviewing this backup. Open the file again.', 7000); return; }
      if (!copy && !allowsRestore()) {
        showToast('Review existing private feed approvals before restoring these identities, or copy the conversations.', 8000);
        return;
      }
      const folders = new Set(extras.checked && Array.isArray(file.folders) ? file.folders.map(folder => folder?.id) : []);
      const submitted = threads.map(({ presetId, folderId, ...thread }) =>
        folders.has(folderId) ? { ...thread, folderId } : thread);
      const preview = await host.encounters.commit.checkPortable(submitted, records, { copy });
      if (!preview.ok) { showToast(preview.message, 7000); return; }
      let added = 0;
      if (prepared && !sourceMode) {
        const restored = await host.characterStore.restore(prepared.preparation, { fence: () => !stillCurrent() });
        if (!restored.ok) { showToast(restored.message, 7000); return; }
        added = restored.added;
      }
      const planCharacters = prepared && sourceMode
        ? raw => host.characterStore.planRestore(prepared.preparation, raw) : null;
      if (copy && !copyIds) copyIds = new Map(threads.map(thread => [thread.id, crypto.randomUUID()]));
      const result = await host.encounters.commit.restorePortable(submitted, records, { copy, copyIds, guard: () => stillCurrent() && (copy || allowsRestore()), planCharacters });
      if (!result.ok) {
        showToast((added ? 'Saved the character records. ' : '') + result.message, 8000);
        return;
      }
      const visible = host.threads();
      const visibleIds = new Set(visible.map(thread => thread.id));
      host.setThreads([...visible, ...result.addedThreads.filter(thread => !visibleIds.has(thread.id))]);
      renderThreadList();
      if (result.addedThreads?.length) selectThread(result.addedThreads[0].id);
      const problems = extras.checked ? (await restoreExtras(file, { skip: heldExtras() })).problems : [];
      showToast('Restored ' + result.addedThreads.length + ' conversations and ' + (result.addedCharacters ?? added) + ' characters.', 6000);
      return { problems };
    };
    const action = copy => async (dialog, button) => {
      if (applying) return;
      applying = true;
      button.setAttribute('aria-busy', 'true');
      try { const done = await apply(copy); if (done) { dialog.close(); tellNotRestored(done.problems); } }
      catch (error) { showToast('The restore could not be confirmed. ' + error.message, 8000); }
      finally { applying = false; button.removeAttribute('aria-busy'); }
    };
    openAppDialog({ title: 'Restore protected backup', content, actions: [
      { label: 'Cancel' },
      { label: 'Copy conversations', close: false, run: action(true) },
      { label: 'Restore saved identities', primary: true, close: false, run: action(false) },
    ] });
  }

  /** Add chats to the ones here, or replace them, and save. When the save is refused the list is put back as it was in this tab's memory (storage is not written). */
  async function mergeIn(incoming, { replace = false } = {}) {
    const before = host.threads(), existingIds = new Set(before.map(t => t.id));
    const result = host.M().model.mergeThreads(before.filter(t => !t.temporary), incoming, { replace });
    // imported messages are legacy: they carry no attribution of their own, and nothing in the file (names, roles, ids) grants any (chat/encounters/)
    const importedIds = result.threads.filter(t => replace || !existingIds.has(t.id)).map(t => t.id);
    host.encounters?.markImported(importedIds);
    host.setThreads(result.threads);
    const outcome = await persistThreads(replace ? [...existingIds, ...importedIds] : importedIds, 'The import was not saved');
    if (!outcome.saved) {
      host.setThreads(before);
      host.encounters?.unmarkImported(importedIds);
      renderThreadList();
    }
    return { ...result, saved: outcome.saved };
  }

  const become = (thread, next) => { for (const k of Object.keys(thread)) if (!(k in next)) delete thread[k]; Object.assign(thread, next); };   // the page holds on to the object
  /**
   * Bring chats together with the ones here by `join` = { stored(): the saved chats, plan(saved): { added, updated: [{ id, next }] } } (chat/recovery/joined-chats.mjs) and save.
   * It is decided on the saved chats, not on this tab's memory, which may be behind another tab; the save itself is refused when a chat was changed in between.
   */
  async function joinIn(join) {
    if (!(await persistThreads(null, 'The newer chats were not saved')).saved) return { saved: false };
    const missing = join.stored().filter(t => !getThread(t.id));   // saved by another tab: shown here from now on
    if (missing.length) {
      host.setThreads([...host.threads(), ...missing]);
      if (!(await persistThreads(missing.map(t => t.id), 'The newer chats were not saved')).saved) return { saved: false };
    }
    const { added, updated } = join.plan(join.stored());
    const undo = updated.map(({ id, next }) => { const thread = getThread(id), before = structuredClone(thread); become(thread, structuredClone(next)); return { thread, before, after: JSON.stringify(thread) }; });
    const ids = [...added, ...updated].map(t => t.id);
    host.encounters?.markImported(ids);   // what came from the copy carries no attribution of its own, as in every import
    host.setThreads([...host.threads(), ...added]);
    const { saved } = await persistThreads(ids, 'The newer chats were not saved');
    if (!saved) {
      for (const { thread, before, after } of undo) if (JSON.stringify(thread) === after) become(thread, before);
      host.setThreads(host.threads().filter(t => !added.includes(t)));
      host.encounters?.unmarkImported(ids);
    }
    if (updated.some(t => t.id === host.currentThreadId())) selectThread(host.currentThreadId());   // it is on the screen
    return { saved, added: added.length, updated: updated.length };
  }

  /** Add what openContents returned for a plc-backup/1, without a screen. Never replaces. -> { saved, added, updated, problems }: every item in the file that is not here afterwards is in `problems`. */
  async function addContents({ threads: incoming, extras, problems }, { join = null } = {}) {
    if (heldReadOnly([THREAD_KEY]).length) return { saved: false, added: 0, updated: 0, problems };
    const { saved, added = 0, updated = 0 } = join ? await joinIn(join) : await mergeIn(incoming);
    if (!saved) { renderThreadList(); return { saved, added: 0, updated: 0, problems }; }
    const lost = extras ? (await restoreExtras(extras, { skip: heldExtras() })).problems : [];
    renderThreadList();
    return { saved, added, updated, problems: [...problems, ...lost] };
  }

  function showImportPreview({ threads: incoming, note, extras, problems }) {
    const wrap = el('div');
    const extrasRow = el('label', 'list-row'); const extrasBox = el('input'); extrasBox.type = 'checkbox'; extrasBox.checked = true; extrasBox.id = 'importExtras';
    const parts = readExtras(extras);
    const hasExtras = Boolean((extras?.docs && extras.docs.length !== 0) || parts.folders.length || parts.memory.length || parts.presets.length || Object.keys(parts.prefs).length || parts.problems.length);
    if (note) wrap.appendChild(el('p', null, note));
    const mk = (id, text, checked) => {
      const row = el('label', 'list-row'); const r = el('input'); r.type = 'radio'; r.name = 'importMode'; r.id = id; r.checked = checked;
      row.append(r, el('span', null, text)); return [row, r];
    };
    const [mergeRow, mergeRadio] = mk('importMerge', 'Add to my current chats (recommended). Nothing already here is changed.', true);
    const [replaceRow, replaceRadio] = mk('importReplace', 'Replace all my current chats with the imported ones.', false);
    const backupRow = el('label', 'list-row'); const backup = el('input'); backup.type = 'checkbox'; backup.checked = true; backup.id = 'importBackup';
    backupRow.append(backup, el('span', null, 'Download a backup of my current chats first'));
    const summary = el('p', null); summary.id = 'importSummary'; summary.setAttribute('role', 'status');
    const update = () => {
      const preview = host.M().model.mergeThreads(host.threads().filter(t => !t.temporary), incoming, { replace: replaceRadio.checked });
      summary.textContent = host.M().model.describeImport(preview);
      backupRow.hidden = !replaceRadio.checked;
      summary.classList.toggle('danger', replaceRadio.checked);
    };
    mergeRadio.addEventListener('change', update); replaceRadio.addEventListener('change', update);
    extrasRow.append(extrasBox, el('span', null, 'Also restore memory, presets, projects, preferences' + (extras?.docs?.length ? ' and documents' : '') + ' from this backup'));
    wrap.append(mergeRow, replaceRow, backupRow, ...(hasExtras ? [extrasRow] : []), summary); update();
    openAppDialog({ title: 'Import ' + incoming.length + ' conversation' + (incoming.length === 1 ? '' : 's'), content: wrap, actions: [
      { label: 'Cancel' },
      { label: 'Import', primary: true, run: async () => {
        const replace = replaceRadio.checked;
        if (replace && backup.checked) exportHistory();
        const result = await mergeIn(incoming, { replace });
        if (!result.saved) return; // told by the save itself; nothing else of the backup is restored
        if (hasExtras && extrasBox.checked) {
          restoreExtras(extras, { skip: heldExtras() }).then(({ added: n, problems: lost }) => {
            if (n) showToast('Restored ' + n + ' more item' + (n === 1 ? '' : 's') + ' from the backup.');
            tellNotRestored([...problems, ...lost]);
          }).catch(error => openAppDialog({ title: 'Not everything was restored', content: el('p', null, 'The chats were imported, but the rest of the backup could not be restored. ' + error.message), actions: [{ label: 'OK', primary: true }] }));
        } else tellNotRestored(problems);
        const ensuredId = ensureThreadExists();
        const target = (replace ? host.M().model.listThreads(host.threads())[0] : getThread(host.currentThreadId())) || host.M().model.listThreads(host.threads())[0];
        renderThreadList();
        if (target) selectThread(target.id); else if (ensuredId) selectThread(ensuredId);
        const said = [];
        if (result.added) said.push('imported ' + result.added + ' conversation' + (result.added === 1 ? '' : 's') + (result.copies ? ' (' + result.copies + ' as copies)' : ''));
        if (result.duplicates) said.push(result.duplicates + ' already here and skipped');
        if (result.removed) said.push(result.removed + ' replaced');
        showToast(said.length ? said.join(', ').replace(/^./, c => c.toUpperCase()) + '.' : 'Nothing new to import.', 6000);
      } }
    ] });
  }

  async function clearChatHistory() {
    if (!Array.isArray(host.threads()) || host.threads().length === 0) {
      showToast('No chat history to clear.');
      return;
    }
    const confirmed = await confirmDialog('Delete all chat history?', 'This action cannot be undone.', 'Delete everything', { danger: true });
    if (!confirmed) {
      return;
    }
    const pictureDocs = host.threads().flatMap(t => t.messages.flatMap(m => (m.pictures || []).map(p => p?.docId)));   // the drawn pictures go with the chats
    if (host.encounters) {
      // one fenced step in the same lock as every conversation save: the records are cleared with the chats and no other tab can write the old history back
      const cleared = await host.encounters.clearAll();
      if (!cleared.ok) { showToast(sentence(outcomeOf(cleared), 'Chat history was not cleared'), 9000); return; }   // nothing was removed, the screen and the composer stay as they are
      host.setThreads([]);
      host.clearCurrentThread();
    } else {
      host.setThreads([]);
      host.clearCurrentThread();
      try {
        appLocal.removeItem(THREAD_KEY);
        appLocal.removeItem(ACTIVE_THREAD_KEY);
      } catch (err) {
        console.warn('Unable to remove chat history from storage:', err);
        await saveThreads();
      }
    }
    await host.forgetDocs?.(pictureDocs);
    threadTitleInput.value = '';
    systemPromptInput.value = '';
    if (messageInput) {
      messageInput.value = '';
    }
    if (messagesEl) {
      messagesEl.innerHTML = '';
    }
    renderThreadList();
    updateChatAvailability();
    showToast('Chat history cleared.');
  }
  return { exportHistory, importHistory, checkBackup, clearChatHistory, openContents, describeContents, addContents };
}
