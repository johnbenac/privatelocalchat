// Model services: the three things that put a model in memory, created once for the page.
//   memoryManager()   runtime/memory-manager.mjs: one place that knows what is loaded; the chat model registers here
//   sharedEmbedder()  the small matching model used by Roberta and by search (one instance, a resident of the manager)
//   loadVoiceChoice() chat/voice/voice-choice.mjs: the system voice or a downloaded one; registers as a resident and offers "One model at a time" after a failure
//   voiceOpts()       engine options for anything that speaks: the chosen voice, or nothing for the system voice
// createModelServices({ moduleBase, isGenerating, testVoiceHook }): moduleBase() is where the app's modules live, isGenerating() says whether a reply is being
// written (so a swap message does not hide the reply's status line), testVoiceHook() returns a stand-in voice factory in development builds and null otherwise.
//   loadImageModel()  chat/models/image-model.mjs: the on-device image model's files (choose, download, check, remove); a resident of the memory manager (chat/models/image-resident.mjs, T1595).
//   loadDiscovery()   chat/models/discovery-controller.mjs: the opt-in 'More models' list from the CDN catalogue (docs/MODEL-DISCOVERY.md).
//                     testImageHook() returns { manifest, source, env, files } stand-ins in development builds and null otherwise.

export function createModelServices({ moduleBase, isGenerating = () => false, testVoiceHook = null, testImageHook = null }) {
  // The voice choice (chat/voice/voice-choice.mjs): the system voice or a downloaded one, picked from the voice pill. Development builds also honour a test hook (see the markers below).
  // Model memory (runtime/memory-manager.mjs): one logical place that knows what is in memory. With "One model at a time" on (Settings > Models) using a model first
  // unloads the others; with it off nothing is unloaded for another model and the app tries whatever is asked. Each model kind registers itself.
  let memoryPromise = null, sharedEmbedderPromise = null;
  const memoryManager = () => (memoryPromise ||= import(moduleBase() + 'runtime/memory-manager.mjs').then(async mod => {
    const m = mod.createMemoryManager({});
    const sync = s => { window.plcOneAtATime = s.policy === 'one-at-a-time'; };
    m.subscribe(sync); sync(m.snapshot());
    // what the swap is doing, in words, on the status line (never an unexplained pause)
    let lastText = '';
    m.subscribe(snap => {
      const g = document.getElementById('generationStatus'); if (!g) return;
      if (snap.activity) { lastText = snap.activity.text; g.hidden = false; g.textContent = lastText; }
      else if (lastText) { if (g.textContent === lastText) { g.textContent = ''; if (!isGenerating()) g.hidden = true; } lastText = ''; }
    });
    const registerChat = () => {
      const lm = window.localModels; if (!lm) return false;
      const tierInfo = () => lm.state?.tiers?.[lm.state.selection.tier]?.info;
      m.register({ id: 'chat-llm', kind: 'chat', label: () => 'the chat model' + (tierInfo()?.label || tierInfo()?.modelId ? ' ' + (tierInfo().label || tierInfo().modelId) : ''),
        state: () => { const st = lm.state?.load?.state; return st === 'ready' ? 'loaded' : st === 'loading' ? 'loading' : st === 'unloading' ? 'unloading' : st === 'faulted' ? 'faulted' : 'unloaded'; },
        isBusy: () => lm.generating || lm.state?.load?.state === 'loading', estimateBytes: () => tierInfo()?.memory?.steadyBytes ?? null,
        unload: () => lm.unloadForMemory() });
      window.addEventListener('local-model-state', () => m.notify());
      return true;
    };
    if (!registerChat()) { const once = () => { if (registerChat()) window.removeEventListener('local-model-state', once); }; window.addEventListener('local-model-state', once); }
    // the offer to turn on "One model at a time" after a model fails; it never turns it on by itself
    await import(moduleBase() + 'chat/models/memory-offer.mjs').then(om => {
      const o = om.createMemoryOffer({ memory: m }); m.offerFailure = (kind, what) => o.offer(kind, what);
      let lastErr = null;
      // only a failure of the model itself (loading it, or writing a reply) counts: a storage check that failed at start-up is not the chat model failing
      window.addEventListener('local-model-state', () => { const e = window.localModels?.state?.load?.lastError; if (e && e !== lastErr && ['out-of-memory', 'load-failed'].includes(e.class)) { lastErr = e; o.offer('chat', 'the chat model'); } });
    }).catch(() => {});
    return m;
  }));
  // One matching/embedding model for the page (Roberta and the search overlay used to start one each); it is a resident of the memory manager like any other model.
  const sharedEmbedder = () => (sharedEmbedderPromise ||= import(moduleBase() + 'chat/embedding/embedder.mjs').then(async mod => {
    const e = mod.createEmbedder({}), m = await memoryManager();
    m.register({ id: 'matching', kind: 'embedding', label: 'the embedding model', state: () => ({ loading: 'loading', ready: 'loaded' }[e.state] || 'unloaded'), isBusy: () => e.state === 'loading', estimateBytes: () => null, unload: async () => e.terminate() });
    e.onState(() => m.notify());
    // using the embedding model asks the memory manager for the device like any other model (with "One model at a time" on, the others unload first)
    for (const name of ['ready', 'embedQuery', 'embedDocuments']) {
      const inner = e[name].bind(e);
      e[name] = async (...args) => { const lease = await m.acquire('matching'); try { return await inner(...args); } finally { lease.release(); } };
    }
    return e;
  }));
  let voiceChoicePromise = null, voiceCtl = null;
  const loadVoiceChoice = () => (voiceChoicePromise ||= (async () => {
    const mod = await import(moduleBase() + 'chat/voice/voice-choice.mjs');
    const hook = testVoiceHook?.() || null; // development builds only: a test page may stand in for the voice engines (the page decides, see index.html)
    const env = async () => {
      let webgpu = { available: false };
      try { const a = await navigator.gpu?.requestAdapter(); if (a) webgpu = { available: true, isFallbackAdapter: Boolean(a.isFallbackAdapter) }; } catch { /* no WebGPU */ }
      return { deviceMemoryGB: navigator.deviceMemory, cores: navigator.hardwareConcurrency, webgpu };
    };
    const factory = hook || (async id => {
      if (id !== 'kitten' && id !== 'kokoro') throw new Error('No engine for ' + id);
      const kokoro = id === 'kokoro';
      const [eng, man] = await Promise.all([import(moduleBase() + 'chat/voice/voice-engine.mjs'), import(moduleBase() + (kokoro ? 'chat/voice/voice-manifest-kokoro.mjs' : 'chat/voice/voice-manifest.mjs'))]);
      return eng.createVoiceEngine({ engine: id, baseUrl: kokoro ? man.KOKORO_Q8_BASE_URL : man.KITTEN_NANO_BASE_URL, workerUrl: moduleBase() + (kokoro ? 'chat/vendor/voice/worker-kokoro.js' : 'chat/vendor/voice/worker.js') });
    });
    const mm = await memoryManager();
    const ctl = mod.createVoiceChoice({ factory, env, acquireMemory: () => mm.acquire('voice'), ...(hook?.inputs || {}) });
    await ctl.init();
    mm.register({ id: 'voice', kind: 'voice', label: () => ctl.memoryState().label, state: () => ctl.memoryState().state, isBusy: () => ctl.memoryState().busy, estimateBytes: () => ctl.memoryState().estimateBytes, unload: () => ctl.release('memory') });
    ctl.subscribe(() => mm.notify());
    let lastNotice = 0;
    const offerOnFailure = snap => { const n = snap.notice; if (n && n.kind === 'error' && n.memory && !n.stale && n.at !== lastNotice) { lastNotice = n.at; mm.offerFailure?.('voice', ctl.memoryState().label); } };
    ctl.subscribe(offerOnFailure); setTimeout(() => offerOnFailure(ctl.snapshot()), 0); // a failure found at start (the page was killed last time) is offered too
    voiceCtl = ctl;
    return ctl;
  })().catch(() => null));
  // Engine options for anything that speaks (read aloud, voice calls, Roberta): the chosen voice, or nothing for the system voice. A single sentence has no lead-in.
  const voiceOpts = () => { const r = voiceCtl?.route(); return r ? { engine: r.engine, ...r.options, startDelayMs: 0 } : {}; };
  // The image model's files (Tiny SD): its own OPFS folder and the configured model source. The download request it keeps is plc.imageDownloadIntent.v1 (plain, about the device).
  let imagePromise = null;
  const loadImageModel = () => (imagePromise ||= (async () => {
    const [mod, store, man, probe] = await Promise.all([import(moduleBase() + 'chat/models/image-model.mjs'), import(moduleBase() + 'chat/models/image-files.mjs'), import(moduleBase() + 'chat/models/image-manifest.mjs'), import(moduleBase() + 'runtime/providers/capability-probe.mjs')]);
    let hook = testImageHook?.() || null; // development builds only (see index.html); a function is called with what it needs to build a shrunk set
    if (typeof hook === 'function') hook = await hook({ tinySdManifest: man.tinySdManifest });
    const getEnv = hook?.env ? async () => hook.env : async () => (window.localModels?.state?.device || await probe.gatherEnv(navigator, { identity: false }));
    const files = hook?.files || store.createOpfsFileSetStore();
    const source = hook?.source || store.createHttpSource({ base: man.tinySdBaseUrl });
    const ctl = mod.createImageModel({ manifest: hook?.manifest || man.tinySdManifest(), files, source, getEnv, storage: localStorage, getLoadState: () => ({ loaded: 'ready', loading: 'loading', faulted: 'faulted' }[ctl.resident?.state()] || 'unloaded'), filesAvailable: () => hook?.files ? true : store.storeAvailable(),
      ask: (title, message, label) => (window.plcDialogs ? window.plcDialogs.confirm(title, message, label) : Promise.resolve(false)) });
    window.addEventListener('online', () => ctl.wake());
    window.addEventListener('pageshow', () => ctl.synchronize());
    window.addEventListener('storage', e => { if (e.key === mod.IMAGE_INTENT_KEY) ctl.synchronize(); });
    await ctl.init();
    // a resident of the memory manager: the engine (T1596) is given to ctl.resident.setEngineLoader(); until then nothing is ever in memory
    const mm = await memoryManager();
    let engineLoader = null;
    const resident = (await import(moduleBase() + 'chat/models/image-resident.mjs')).createImageResident({ memory: mm, label: 'the image model', loadEngine: () => { if (!engineLoader) throw new Error('The image engine is not available in this version'); return engineLoader(); } });
    ctl.resident = Object.assign(resident, { setEngineLoader: f => { engineLoader = f; } });
    if (typeof hook?.engine === 'function') ctl.testEngine = hook.engine; // development builds only: a fixture engine that draws without a graphics card
    // "A drawing is under way", kept in the image model's own folder from just before a drawing until it ends in this page (runtime/providers/load-marker.mjs,
    // docs/PREPARE-DEVICE.md): one found when the next drawing starts means the browser ended the last one (memory), so the page asks before trying again.
    // Every tab sees the same folder and takes the same Web Lock. Without Web Locks there is no marker and nothing is asked.
    if (globalThis.navigator?.locks?.request) {
      const { createLoadMarker } = await import(moduleBase() + 'runtime/providers/load-marker.mjs');
      const SET = 'plc-drawing-state', FILE = 'unfinished-drawing.txt';
      ctl.drawMarker = createLoadMarker({ key: 'plc-image-unfinished-drawing', locks: navigator.locks, storage: {
        getItem: async () => { const b = await files.read(SET, FILE).catch(() => null); return b ? new TextDecoder().decode(b) : null; },
        setItem: (_key, value) => files.write(SET, FILE, new TextEncoder().encode(value)),
        removeItem: () => files.remove(SET, FILE) } });
    }
    mm.subscribe(() => ctl.notifyState());
    return ctl;
  })().catch(() => null));
  // The opt-in "More models" list (chat/models/discovery-controller.mjs, docs/MODEL-DISCOVERY.md): read from the catalogue of the configured model source, each model verified by its own
  // manifest. Its files have their own private folder. Nothing is requested until the person opts in (Settings > Models). Models the app already ships are left out of the list.
  // The chat engine as the discovery list sees it (docs/MODEL-DISCOVERY.md, "Loading"): window.localModels adds the tier to the running host, chooses and loads it under the memory
  // manager's 'chat-llm' lease (the one resident of the language-model slot, see registerChat above), and frees it. Nothing here names a model.
  const DISCOVERED_DIR = 'plc-discovered-models';
  const chat = {
    add: entry => window.localModels.addDiscoveredTier(entry),
    use: tier => window.localModels.useDiscoveredTier(tier),
    unload: tier => window.localModels.unloadDiscoveredTier(tier),
    state: () => { const s = window.localModels?.state, l = s?.load; return { selected: s?.selection?.tier ?? null, loaded: l?.state === 'ready' ? l.tier : null, loading: l?.state === 'loading' ? l.tier : null, error: l?.lastError ? (l.lastError.message || String(l.lastError)) : null }; },
    subscribe: fn => { window.addEventListener('local-model-state', fn); return () => window.removeEventListener('local-model-state', fn); },
  };
  let discoveryPromise = null;
  const loadDiscovery = () => (discoveryPromise ||= (async () => {
    const [mod, store, cfg, vault, data] = await Promise.all([import(moduleBase() + 'chat/models/discovery-controller.mjs'), import(moduleBase() + 'chat/models/image-files.mjs'), import(moduleBase() + 'runtime/providers/app-config.mjs'),
      import(moduleBase() + 'chat/vault/vault-store.mjs'), import(moduleBase() + 'runtime/providers/catalog-data.mjs')]);
    const dirs = new Set(); const walk = o => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (k === 'dir' && typeof v === 'string') dirs.add('models/' + v); else walk(v); } }; walk(data.CATALOG_DATA);
    const env = async () => { let free = null; try { const e = await navigator.storage?.estimate?.(); if (e?.quota) free = e.quota - (e.usage || 0); } catch { /* unknown */ } return { storageFreeBytes: free, deviceMemoryGB: navigator.deviceMemory }; };
    const ctl = mod.createModelDiscovery({ getRoot: () => cfg.appConfig().modelRoot(), storage: vault.appLocal, files: store.createOpfsFileSetStore({ dirName: DISCOVERED_DIR }), sha256Hex: store.sha256Hex, hasher: store.hasher,
      createHttpSource: store.createHttpSource, filesAvailable: () => store.storeAvailable(), env, shipped: dir => dirs.has(dir), chat, directoryOf: setId => [DISCOVERED_DIR, store.setFolderOf(setId)],
      ask: (title, message, label) => (window.plcDialogs ? window.plcDialogs.confirm(title, message, label) : Promise.resolve(false)) });
    window.addEventListener('online', () => ctl.wake());
    await ctl.init();
    return ctl;
  })().catch(() => null));
  return { memoryManager, sharedEmbedder, loadVoiceChoice, voiceOpts, loadImageModel, loadDiscovery, get voiceCtl() { return voiceCtl; } };
}
