// Chat history in and out: download it as JSON, import this app's export or a ChatGPT / Claude export (with a preview before anything changes), delete all of it.
// createHistoryIo(host) returns { exportHistory, importHistory, clearChatHistory }.
//
// host: el, M() (pure chat modules), moduleBase(), threads(), setThreads(list), currentThreadId(), clearCurrentThread(), prefs, savePrefs, saveThreads, getThread, ensureThreadExists,
// selectThread, renderThreadList, updateChatAvailability, loadCrypto, askPassphrase, restoreExtras, openAppDialog, confirmDialog, showToast, THREAD_KEY, ACTIVE_THREAD_KEY,
// importInput, threadTitleInput, systemPromptInput, messageInput, messagesEl
import { app as appStorage, appLocal } from "../vault/vault-store.mjs";
import { refuseIfNewer, buildHistoryFile } from "../transfer/file-formats.mjs";
import { outcomeOf, sentence } from "../encounters/save-outcome.mjs";
import { RICH_BACKUP_FORMAT, readRichBackup } from "../transfer/portable-backup.mjs";
import { FEED_REGISTRY_KEY, permitsPortableThreadRestore } from "../encounters/feed-registry.mjs";
import { validatePortableEncounters } from "../encounters/portable-encounters.mjs";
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

  /**
   * Import chat history. The file is read and checked first, nothing changes until the person confirms a preview.
   * Accepts this app's exports, and ChatGPT or Claude data exports (the .zip or its conversations.json).
   */
  async function importHistory(event) {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const text = await readImportFile(file);
      let data;
      try { data = JSON.parse(text); } catch { throw new Error('The file is not valid JSON.'); }
      refuseIfNewer(data);   // a file from a newer format is refused whole, before anything else is judged
      if (heldReadOnly([THREAD_KEY]).length) throw new Error('The chats in this browser were saved by a newer version of the app, so this version cannot add to them.');
      let extras = null;
      const protectedFile = (await loadCrypto()).isEncryptedBackup(data);
      if (protectedFile) { data = await askPassphrase(data); if (!data) return; refuseIfNewer(data); }
      if (data?.format === RICH_BACKUP_FORMAT) {
        if (!protectedFile) throw new Error('A rich backup must be opened from its protected backup file.');
        await previewRichBackup(data);
        return;
      }
      if (data && data.format === 'plc-backup/1') extras = data;
      const foreignModule = await import(host.moduleBase() + 'chat/transfer/foreign-import.mjs');
      const foreign = foreignModule.convertForeign(data);
      let incoming, note = '';
      if (foreign) { incoming = foreign.threads; note = foreignModule.describeForeign(foreign); }
      else {
        const checked = host.M().model.validateHistory(data);
        if (!checked.ok) throw new Error(checked.error);
        incoming = checked.threads;
        if (checked.skipped) note = checked.skipped + ' unusable entr' + (checked.skipped === 1 ? 'y was' : 'ies were') + ' left out.';
      }
      showImportPreview(incoming, note, extras);
    } catch (err) {
      openAppDialog({ title: 'Import failed', content: el('p', null, err.message + ' Nothing was changed.'), actions: [{ label: 'OK', primary: true }] });
    } finally {
      importInput.value = '';
    }
  }

  async function previewRichBackup(file) {
    const { threads, characters, encounters } = readRichBackup(file);
    const records = validatePortableEncounters(encounters, threads);
    const prepared = characters.length ? await host.characterStore.prepareRestore(characters) : null;
    if (prepared && !prepared.ok) throw new Error(prepared.message);

    const included = new Set(characters.map(character => character.individualId));
    const missing = [...new Set(Object.values(records.participants)
      .map(participant => participant.individualId)
      .filter(id => id?.startsWith('individual:') && !included.has(id)))];
    const content = el('div');
    content.append(el('p', null, threads.length + ' saved conversations and ' + characters.length + ' saved characters.'));
    const includedDocuments = new Set((Array.isArray(file.docs) ? file.docs : []).map(doc => doc?.id));
    const missingDocuments = new Set();
    for (const thread of threads) {
      for (const message of thread.messages) {
        for (const ref of message.attachments || []) if (!includedDocuments.has(ref.id)) missingDocuments.add(ref.name || ref.id);
        for (const ref of message.sources || []) if (!includedDocuments.has(ref.docId)) missingDocuments.add(ref.name || ref.docId);
        for (const ref of message.pictures || []) if (!includedDocuments.has(ref.docId)) missingDocuments.add('Picture: ' + (ref.prompt || ref.docId).slice(0, 80));
      }
    }
    const omittedLineage = Object.values(records.encounters).reduce((count, encounter) =>
      count + Object.keys(encounter.omittedLineage || {}).length, 0);
    if (omittedLineage) content.append(el('p', null, omittedLineage + ' branch sources are outside the backup.'));
    if (threads.some(thread => thread.presetId)) content.append(el('p', null, 'Imported presets receive new IDs. Restored chats keep their instructions and can select a preset again.'));
    for (const name of missingDocuments) content.append(el('p', null, 'Document outside this backup: ' + name));
    for (const id of missing) content.append(el('p', null, 'Character dependency outside this backup: ' + id));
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
      if (extras.checked) await restoreExtras(file, { skip: heldExtras() });
      showToast('Restored ' + result.addedThreads.length + ' conversations and ' + (result.addedCharacters ?? added) + ' characters.', 6000);
      return true;
    };
    const action = copy => async (dialog, button) => {
      if (applying) return;
      applying = true;
      button.setAttribute('aria-busy', 'true');
      try { if (await apply(copy)) dialog.close(); }
      catch (error) { showToast('The restore could not be confirmed. ' + error.message, 8000); }
      finally { applying = false; button.removeAttribute('aria-busy'); }
    };
    openAppDialog({ title: 'Restore protected backup', content, actions: [
      { label: 'Cancel' },
      { label: 'Copy conversations', close: false, run: action(true) },
      { label: 'Restore saved identities', primary: true, close: false, run: action(false) },
    ] });
  }

  function showImportPreview(incoming, note, extras = null) {
    const wrap = el('div');
    const extrasRow = el('label', 'list-row'); const extrasBox = el('input'); extrasBox.type = 'checkbox'; extrasBox.checked = true; extrasBox.id = 'importExtras';
    const hasExtras = Boolean(extras && (extras.memory?.items?.length || extras.presets?.length || extras.folders?.length || extras.docs?.length || extras.prefs?.instructions));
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
        const before = host.threads(), existingIds = new Set(before.map(t => t.id));
        const result = host.M().model.mergeThreads(before.filter(t => !t.temporary), incoming, { replace });
        // imported messages are legacy: they carry no attribution of their own, and nothing in the file (names, roles, ids) grants any (chat/encounters/)
        const importedIds = result.threads.filter(t => replace || !existingIds.has(t.id)).map(t => t.id);
        host.encounters?.markImported(importedIds);
        host.setThreads(result.threads);
        const outcome = await persistThreads(replace ? [...existingIds, ...importedIds] : importedIds, 'The import was not saved');
        if (!outcome.saved) {
          // refused or in conflict: the list is put back as it was in this tab's memory (storage is not written), the hints made for it are dropped, nothing else of the backup is restored
          host.setThreads(before);
          host.encounters?.unmarkImported(importedIds);
          renderThreadList();
          return;
        }
        const skip = heldExtras(), held = hasExtras && extrasBox.checked ? [...skip].filter(k => extras[k] !== undefined) : [];
        if (hasExtras && extrasBox.checked) restoreExtras(extras, { skip }).then(n => { if (n) showToast('Restored ' + n + ' more item' + (n === 1 ? '' : 's') + ' from the backup.'); });
        if (held.length) showToast('Not restored: ' + held.join(', ') + '. A newer version of the app saved those here, so this version leaves them as they are.', 8000);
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
  return { exportHistory, importHistory, clearChatHistory };
}
