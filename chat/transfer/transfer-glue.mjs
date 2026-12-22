// Moving settings and chats in and out of this page: the lazy-loaded transfer dialogs (chat/transfer/transfer-ui.mjs), the app object they are given, a settings link or
// file opened here (reviewed before anything changes), a chat link (`#chat=`), and links from older versions, which are only read when pasted.
// createTransferGlue(host) returns { loadTransferUi, transferUiDiscardPending, applyConfigFromUrl, importConfig, openChatFromUrl, openOldLinkNotice }.
//
// host: provider (chat/provider/provider-settings.mjs), M(), moduleBase(), el, openAppDialog, showToast, loadRoberta(), importConfigInput, importInput, tokenInput, downloadText,
// exportHistory, checkBackup(file), updateBackupNudge, threads(), folders(), assistant, prefs, savePrefs, loadDocModules, loadCrypto, buildBackup, openAbout, openProviderSettings, createThread, getThread,
// setCurrentThreadId, renderThreadList, selectThread, updateChatAvailability, threadTitleInput, systemPromptInput, messageInput
import { encounterId } from "../encounters/records.mjs";
import { appSession } from "../vault/vault-store.mjs";
import { CHAT_FRAGMENT_KEY, readChatFragment, readPastedLink } from "./chat-link.mjs";
export function createTransferGlue(host) {
  const { provider, el, openAppDialog, showToast, importConfigInput, importInput, tokenInput, downloadText, exportHistory, updateBackupNudge,
    assistant, prefs, savePrefs, loadDocModules, loadCrypto, buildBackup, openAbout, openProviderSettings, createThread, getThread, renderThreadList,
    selectThread, updateChatAvailability, threadTitleInput, systemPromptInput, messageInput } = host;
  const { getTokenForEndpoint, setTokenForEndpoint, canonicalizeEndpoint, persistTokenValue, refreshModels, storeModels, persistConfig, renderModelOptions, updateAuthGuidance, resolveTheme } = provider;
  let transferUi = null, transferUiLoading = null;
  const settingsTransferModule = () => import(host.moduleBase() + 'chat/transfer/settings-transfer.mjs');
  function loadTransferUi() {
    transferUiLoading ||= import(host.moduleBase() + 'chat/transfer/transfer-ui.mjs').then(mod => {
      transferUi = mod.createTransferUi({
        app: transferApp, el, openAppDialog, showToast,
        icon: name => (host.M() && host.M().icons ? host.M().icons.iconNode(name) : null)
      });
      transferUi.mountPendingRow(document.getElementById('pendingTokenRow'));
      return transferUi;
    });
    return transferUiLoading;
  }
  function transferUiDiscardPending() {
    try { appSession.removeItem('plc.pendingToken.v1'); } catch (err) { /* nothing stored */ }
    transferUi?.renderPending();
  }
  function reportSelection() {
    const thread = host.currentThread?.();
    if (!thread || thread.temporary || document.documentElement.classList.contains("locked")) return null;
    const snapshot = host.encounters.snapshot();
    const id = encounterId(thread.id);
    return snapshot.ok && !snapshot.ledger.intent && snapshot.ledger.encounters[id]
      ? { thread, snapshot, id } : null;
  }

  const transferApp = {
    siteConfig: window.SITE_CONFIG || {},
    callRoberta: () => host.loadRoberta().then(r => r.openCall()),
    getConfig: () => ({ ...provider.config }),
    tokens: {
      get: endpoint => getTokenForEndpoint(endpoint),
      set: (endpoint, token) => {
        setTokenForEndpoint(endpoint, token);
        if (canonicalizeEndpoint(endpoint) === canonicalizeEndpoint(provider.config.endpoint)) { persistTokenValue(token, { refresh: false }); tokenInput.value = (token || '').trim(); }
      }
    },
    applySettings: provider.applyImportedSettings,
    // provider requests start only after the destination was reviewed and the token question is settled
    async credentialsResolved({ endpoint, changed = true, unlocked = false } = {}) {
      const ST = await settingsTransferModule();
      if (!provider.config.endpoint || (endpoint && !ST.sameDestination(endpoint, provider.config.endpoint))) return;
      const wanted = provider.config.model;
      if (changed || unlocked || (provider.config.model && !provider.models.includes(provider.config.model))) await refreshModels({ silent: true });
      // the model that came with the settings stays selected even if this provider's list does not show it (some providers accept more than they list)
      if (wanted && provider.config.model !== wanted) {
        storeModels([...provider.models, wanted]); provider.config.model = wanted; persistConfig(); renderModelOptions(provider.models, wanted);
        showToast('The model \u201C' + wanted + '\u201D is not in this provider\u2019s list. It was kept; choose another if requests fail.', 6000);
      }
      updateAuthGuidance();
      updateChatAvailability();
    },
    focusTokenField() {
      openProviderSettings(tokenInput);
    },
    checkPastedLink,
    openPastedLink,
    chooseSettingsFile: () => importConfigInput.click(),
    chooseChatFile: () => importInput.click(),
    /** A file to look into. Its own input, so it can never reach the import (chat/history/history-io.mjs checkBackup). */
    chooseBackupToCheck() {
      const input = el('input'); input.type = 'file'; input.accept = importInput.accept; input.hidden = true;
      input.addEventListener('change', () => { const file = input.files[0]; input.remove(); if (file) host.checkBackup(file); });
      input.addEventListener('cancel', () => input.remove());
      document.body.appendChild(input); input.click();
    },
    downloadText,
    exportHistory: () => { exportHistory(); updateBackupNudge(); },
    selectedReport() {
      const selected = reportSelection();
      if (!selected) return null;
      const { thread, snapshot, id } = selected;
      const participants = Object.values(snapshot.ledger.participants)
        .filter(person => person.encounter === id)
        .map(({ id, name, kind }) => ({ id, name, kind }));
      const stillSelected = () => {
        const current = reportSelection();
        return current?.thread.id === thread.id && current.snapshot === snapshot;
      };
      return { title: thread.title || "Current conversation", participants, async prepare(recipientIds) {
        if (!stillSelected()) return { ok: false, code: "source-changed" };
        const { exportSelectedReport } = await import(host.moduleBase() + "chat/encounters/selected-report.mjs");
        const result = await exportSelectedReport(snapshot.ledger, { encounterId: id, recipientIds });
        if (!result.ok) return result;
        if (!stillSelected()) return { ok: false, code: "source-changed" };
        const fileText = new TextDecoder().decode(result.bytes);
        return { ok: true, omissions: result.omissions, save() {
          if (!stillSelected()) return false;
          downloadText("selected-encounter-report.json", fileText, "application/json");
          return true;
        } };
      } };
    },
    chatCounts: () => ({
      conversations: host.threads().filter(t => !t.temporary).length, projects: host.folders().length, memory: assistant.memory.items.length,
      presets: assistant.customPresets.length, hasInstructions: Boolean((prefs.instructions || '').trim())
    }),
    async documentCount() { const { store } = await loadDocModules(); return (await store.all()).filter(d => !d.temporary).length; },
    async createProtectedBackup({ passphrase, includeDocs, rich, selected }) {
      const c = await loadCrypto();
      const current = selected ? host.currentThread() : null;
      if (selected && (!current || current.temporary)) throw new Error('Choose a saved conversation first.');
      const backup = await buildBackup(!selected && includeDocs, { rich, threadId: current?.id ?? null });
      const envelope = await c.encryptString(JSON.stringify(backup), passphrase, { meta: { exportedAt: backup.exportedAt, app: 'privatelocalchat' } });
      downloadText('private-local-chat-' + new Date().toISOString().slice(0, 10) + '.encrypted.json', JSON.stringify(envelope), 'application/json');
      prefs.lastExportAt = Date.now(); savePrefs(); updateBackupNudge();
    },
    qrColors: () => (resolveTheme(provider.config.theme) === 'dark' ? { dark: '#f8fafc', light: '#111827' } : { dark: '#000000', light: '#ffffff' }),
    openAboutModal: () => openAbout()
  };
  /** Take one part of this page's fragment out of the address bar once it has been read. */
  function clearFragment(key) {
    try {
      const url = new URL(window.location.href);
      const fragment = new URLSearchParams(url.hash.replace(/^#/, ''));
      fragment.delete(key);
      const rest = fragment.toString(); url.hash = rest ? '#' + rest : '';
      history.replaceState(null, document.title, url.pathname + url.search + url.hash);
    } catch (err) {
      console.warn('Unable to clear the link from the address:', err);
    }
  }
  /** A settings link opened here (`#settings=`). Reviewed before anything changes. Settings in a query string are never read from the address: see openOldLinkNotice. */
  async function applyConfigFromUrl() {
    const ST = await settingsTransferModule();
    const incoming = ST.readIncoming({ hash: window.location.hash, search: '' });
    if (!incoming) return;
    clearFragment('settings');
    (await loadTransferUi()).reviewIncoming(incoming, { origin: 'link' });
  }
  /** A settings file chosen here (version 2 or an earlier export), through the same review. */
  async function importConfig(event) {
    const file = event.target.files[0];
    if (!file) return;
    try {
      const ST = await settingsTransferModule();
      const result = file.size > 5 * 1024 * 1024 ? { ok: false, message: 'This file is too large to be a settings file.' } : ST.readConfigFile(await file.text());
      (await loadTransferUi()).reviewIncoming(result, { origin: 'file' });
    } catch (err) {
      (await loadTransferUi()).reviewIncoming({ ok: false, message: 'The file could not be read.' });
    } finally {
      importConfigInput.value = '';
    }
  }

  /** A new chat from a link's title, instructions and message. No existing chat is altered and nothing is sent: the message waits in the box. */
  function openLinkedChat({ title, system, prompt }) {
    const id = createThread({ title: title || 'New chat', systemPrompt: system });   // synchronous: the id is returned at once and is what is selected
    host.setCurrentThreadId(id);
    const thread = getThread(id);
    renderThreadList();
    selectThread(id);
    threadTitleInput.value = thread?.title ?? title;
    systemPromptInput.value = thread?.systemPrompt ?? system;
    if (prompt) messageInput.value = prompt;
    updateChatAvailability();
  }

  /** A chat link opened here (`#chat=`, chat/transfer/chat-link.mjs): a new chat is made from it. */
  async function openChatFromUrl() {
    const incoming = readChatFragment(window.location.hash);
    if (!incoming) return;
    clearFragment(CHAT_FRAGMENT_KEY);
    if (incoming.ok) openLinkedChat(incoming.chat);
    else showToast(incoming.message + ' Nothing was changed.', 6000);
  }

  /** Why a pasted link cannot be used, in words for the person, or null when it can. */
  function checkPastedLink(text) {
    const { chat, settings } = readPastedLink(text);
    if (!chat && !settings) return 'This is not a link this app can read. Paste the whole link.';
    return chat && !chat.ok ? chat.message : null;
  }
  /** A link pasted into the box and checked, read on the device: a chat opens as a new chat, settings go through their review. */
  async function openPastedLink(text) {
    const { chat, settings } = readPastedLink(text);
    if (chat?.ok) { window.plcShell?.closeSettings(); openLinkedChat(chat.chat); }
    if (settings) (await loadTransferUi()).reviewIncoming(settings, { origin: 'link' });
  }

  /** The first script of index.html took an older link's private text out of the address and only noted that it was there. Say so, and offer the box to paste it. */
  async function openOldLinkNotice() {
    if (!window.plcOldLink) return;
    window.plcOldLink = false;
    if (!document.querySelector('.app-dialog')) (await loadTransferUi()).openPasteLink({ opened: true });
  }
  return { loadTransferUi, transferUiDiscardPending, applyConfigFromUrl, importConfig, openChatFromUrl, openOldLinkNotice };
}
