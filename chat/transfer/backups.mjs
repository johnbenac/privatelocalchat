// Backups: what goes into a full backup (conversations, projects, memory, presets, preferences, optionally documents), asking for the passphrase of an encrypted one, and
// putting the extras back from a backup. The encryption is chat/crypto.mjs (loaded when first needed); passField is the passphrase input the lock and the backup dialogs share.
// createBackups(host) returns { loadCrypto, passField, buildBackup, askPassphrase, restoreExtras }.
//
// host: el, moduleBase(), threads(), folders(), saveFolders(), assistant (its restoreMemory, restorePresets and restoreLooks put those back), prefs, prefsStore (chat/assistant/prefs-store.mjs: the one writer of the preferences; its restore() puts a backup's preferences back), loadDocModules(), promptDialog, showToast
import { projectPortableEncounters } from '../encounters/portable-encounters.mjs';
import { buildRichBackup } from './portable-backup.mjs';
import { heldProblems, prefProblems, problem, readDocuments, readExtras } from './backup-contents.mjs';

const NOT_SAVED = 'it could not be saved on this device';

export function createBackups(host) {
  const { el, assistant, prefs, promptDialog, showToast, saveFolders } = host;
  let cryptoMod = null;
  const loadCrypto = async () => (cryptoMod ||= await import(host.moduleBase() + 'chat/crypto.mjs'));
  const passField = (label, id) => { const w = el('div'); const l = el('label', null, label); l.htmlFor = id; const i = el('input'); i.type = 'password'; i.id = id; i.autocomplete = 'new-password'; w.append(l, i); return [w, i]; };

  async function buildBackup(includeDocs, { rich = false, threadId = null, threads: chats = host.threads() } = {}) {
    const backup = {
      format: 'plc-backup/1', exportedAt: Date.now(), app: { version: window.APP_BUILD?.version, commit: window.APP_BUILD?.commit },
      threads: chats.filter(t => !t.temporary), folders: host.folders(), memory: assistant.memory, presets: assistant.customPresets,
      prefs: { instructions: prefs.instructions || '', enterSends: prefs.enterSends, voiceURI: prefs.voiceURI, speechRate: prefs.speechRate }
    };
    const looks = assistant.looksForBackup(); // kept character looks of the person's own presets; left out when there are none, so a backup without any is as it was
    if (Object.keys(looks).length) backup.looks = looks;
    if (includeDocs) {
      const { store } = await host.loadDocModules();
      backup.docs = (await store.all()).filter(d => !d.temporary).map(({ chunks, ...rest }) => rest);
    }
    if (!rich) return backup;
    const snap = host.encounters.snapshot();
    if (!snap.ok || snap.ledger.intent) throw new Error('Conversation records are unavailable. Try again after the current save.');
    const threads = structuredClone(threadId === null ? backup.threads : backup.threads.filter(thread => thread.id === threadId));
    if (threadId !== null && threads.length !== 1) throw new Error('Choose a saved conversation to export.');
    const records = projectPortableEncounters(snap.ledger, threads, { includeStandalone: threadId === null });
    const individualIds = threadId === null ? undefined : [...new Set(Object.values(records.participants)
      .map(participant => participant.individualId)
      .filter(id => /^individual:[A-Za-z0-9._-]{1,120}$/.test(id)))];
    const exported = await host.characterStore.snapshotForTransfer({ individualIds });
    if (!exported.ok) throw new Error(exported.message);
    if (host.encounters.snapshot().ledger !== snap.ledger) throw new Error('Conversation records changed while creating the backup. Try again.');
    const selected = threadId === null ? { ...backup, threads } : { exportedAt: backup.exportedAt, app: backup.app, threads };
    return buildRichBackup(selected, { characters: exported.records, encounters: records });
  }
  async function askPassphrase(envelope) {
    const c = await loadCrypto();
    for (;;) {
      const pass = await promptDialog('Encrypted backup', 'Passphrase', '', { confirmLabel: 'Unlock backup' });
      if (pass === null) return null;
      try { return JSON.parse(await c.decryptString(envelope, pass)); }
      catch (err) { if (err.code !== 'bad-passphrase') throw err; showToast(err.message, 5000); }
    }
  }
  // settings, memory, presets, projects and documents that travel with a full backup
  // `skip` names the parts a newer version of the app owns in this browser (folders, memory, presets, prefs, docs): they are left as they are.
  // Returns { added, problems }: every item that was in the backup and is not here afterwards is in `problems` by name (chat/transfer/backup-contents.mjs). What was already here is not a problem.
  // One part that fails does not stop the others.
  async function restoreExtras(extras, { skip = new Set() } = {}) {
    let added = 0;
    const read = readExtras(extras);
    const problems = [...heldProblems(extras, skip), ...read.problems.filter(p => !skip.has(p.part))];
    const failed = (part, items, nameOf, reason) => { for (const item of items) problems.push(problem(part, nameOf(item), reason)); };
    const why = error => error?.message || 'it could not be saved on this device';
    if (!skip.has('folders')) {
      const list = host.folders(), fresh = read.folders.filter((f, i, all) => !list.some(x => x.id === f.id) && all.findIndex(x => x.id === f.id) === i);
      if (fresh.length) {
        list.push(...fresh.map(f => ({ id: f.id, name: f.name, instructions: f.instructions || '' })));
        if (saveFolders() === false) { list.splice(list.length - fresh.length, fresh.length); failed('folders', fresh, f => f.name, NOT_SAVED); }
        else added += fresh.length;
      }
    }
    if (!skip.has('memory') && read.memory.length) {
      const r = assistant.restoreMemory(read.memory.map(i => i.text));
      added += r.added; failed('memory', r.failed, text => text, NOT_SAVED);
    }
    // presets are put back by the assistant under the same lock every other preset change takes (a name already among yours is skipped, each added one gets a new id)
    if (!skip.has('presets')) {
      try {
        const restored = await assistant.restorePresets(read.presets, { tell: false });
        added += restored.added;
        if (restored.ok === false) failed('presets', read.presets, p => p.name, restored.message || NOT_SAVED);
        failed('presets', restored.clashes || [], name => name, 'a different preset with this name is already here');
        // a kept look follows its preset to the id the restore gave it (a preset the person already had is never given a look)
        if (restored.idMap?.size) {
          const kept = await assistant.restoreLooks(read.looks, restored.idMap);
          added += kept.kept;
          for (const f of kept.failed) problems.push(problem('looks', f.name, f.reason || NOT_SAVED));
        }
      } catch (error) { failed('presets', read.presets, p => p.name, why(error)); }
    }
    // preferences (instructions, Enter sends, voice, reading speed): what is not set here is taken from the backup, what the person chose here is kept (chat/transfer/prefs-restore.mjs).
    // Written by the preferences store under its lock; when that cannot be done nothing is written and this says so. The page redraws what shows a changed preference when the store levels it.
    if (!skip.has('prefs') && Object.keys(read.prefs).length) {
      const r = await host.prefsStore.restore(read.prefs);
      if (r.ok) added += r.added.length;
      else problems.push(...prefProblems(read.prefs, r.message || NOT_SAVED));
    }
    if (extras.docs !== undefined && extras.docs !== null && !skip.has('docs')) {
      try {
        const { docs, store } = await host.loadDocModules();
        const found = readDocuments(extras.docs, docs);
        for (const p of found.problems) if (!p.id || !await store.get(p.id).catch(() => null)) problems.push(p); // a document that is already here is not lost
        for (const record of found.records) {
          try { if (!await store.get(record.id)) { await store.put(record); added++; } }
          catch { problems.push(problem('docs', record.name, NOT_SAVED)); }
        }
      } catch (error) { failed('docs', Array.isArray(extras.docs) ? extras.docs : [], d => d?.name, why(error)); }
    }
    return { added, problems };
  }
  return { loadCrypto, passField, buildBackup, askPassphrase, restoreExtras };
}
