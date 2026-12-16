// The page's side of run-time model discovery (docs/MODEL-DISCOVERY.md): the opt-in "More models" list, read from the CDN catalogue of the configured model source.
// It joins three things and adds no model of its own:
//   chat/models/discovery.mjs                         the closed schema, the manifest pin check, the device-fit words (pure)
//   runtime/providers/file-set-installer.mjs          every file's size and SHA-256 checked as it is downloaded, kept in the private file system (as chat/models/image-model.mjs)
//   chat/models/image-files.mjs                       the private-storage store and the ranged HTTP source (generic; the name is historical)
// A discovered model is never mixed into the shipped tiers and is never the default. Nothing is requested until the person opts in; the list is kept for offline use.
// A language model that is downloaded and verified can be loaded into the chat engine (`use`): its tier is added to the running model host (model-runtime 1.17.0 host.addTier) from the
// catalogue row and manifest alone, and the engine reads the very files kept here (docs/MODEL-DISCOVERY.md, section "Loading"). The chat engine is passed in as `chat`; without it a row has no Use.
//
//   const d = createModelDiscovery({ getRoot, fetchImpl, storage, files, sha256Hex, hasher, createHttpSource, ask, env, shipped });
//   await d.init();                    // read the saved list (no network)
//   await d.optIn(); await d.refresh() // opt in (saves the choice), then fetch the catalogue and every offered manifest
//   d.snapshot(); d.subscribe(fn);     // { optIn, status, stale, savedAt, message, rows }
//   await d.download(key); d.cancel(key); await d.remove(key); await d.readLicence(key)
//   await d.use(key); await d.unload(key)    load it into the chat engine (and choose it) / free it from memory
//
// `chat` (optional) is the page's chat engine:
//   { add(entry) -> Promise     register the tier with the running host (idempotent: a tier already there is fine)
//     use(tier) -> Promise      choose the tier and load it (the page takes the memory manager's lease first)
//     unload(tier) -> Promise   free it if it is the one in memory
//     state() -> { selected, loaded, loading, error }   the tier keys, from the host's state
//     subscribe(fn) -> off }
// `directoryOf(setId)` gives the private-storage folder names a file set is kept under, so the engine reads what was verified here.
import { createFileSetHost, setIdOf } from "../../runtime/providers/file-set-installer.mjs";
import { sourceRootOf, readCatalogue, checkManifestBytes, installerManifest, deviceFit, bytesOfText, urlUnder, folderOf, languageEntry, tierKeyFor, CATALOGUE_SCHEMA } from "./discovery.mjs";

/** The one storage key (classified plain in chat/vault/key-classes.mjs): the opt-in, and the last verified list so the list works offline. Public data and one choice; nothing of the person's. */
export const DISCOVERY_KEY = "plc.moreModels.v1";
export const DISCOVERY_FORMAT = 1;
const REF = "model";
const INSTALLER_KIND = "language"; // the shared installer's kind (model-runtime 1.17.0)
const MAX_CATALOGUE = 2 * 1024 * 1024, MAX_MANIFEST = 262144, MAX_LICENCE = 262144;
const GB = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : Math.max(1, Math.round(n / 1e6)) + " MB");

/** What the person is told before the first byte: what it is, the size, where it goes, that nothing leaves the device, the fit, then the licence in full. */
export function consentText({ label, licence, downloadBytes, remainingBytes, fitLines, licenceText }) {
  const left = remainingBytes > 0 && remainingBytes < downloadBytes ? `${GB(remainingBytes)} still to download (${GB(downloadBytes)} in all)` : `The download is ${GB(downloadBytes)}`;
  return `${label} is not one of the models that come with this app: it is read from the model list of the model source this app is set to use. ${left}, and it is saved in this browser. ` +
    `Every file is checked against the size and checksum the list states, and a file that does not match is refused. Your messages are not sent anywhere.\n\n${fitLines.join("\n")}\n\n` +
    `${label} is licensed under ${licence}. The licence text follows. By downloading you accept it.\n\n${licenceText}`;
}

export function createModelDiscovery({
  getRoot, fetchImpl = (...a) => globalThis.fetch(...a), storage, files, sha256Hex, hasher, createHttpSource, ask = async () => false, env = async () => ({}),
  shipped = () => false, filesAvailable = () => true, now = () => Date.now(), online = () => globalThis.navigator?.onLine !== false, chat = null, directoryOf = (setId) => [String(setId)],
} = {}) {
  for (const [n, v] of Object.entries({ getRoot, storage, files, sha256Hex, hasher, createHttpSource })) if (!v) throw new TypeError("createModelDiscovery needs " + n);
  const subs = new Set(), entries = new Map(); // key -> { row, manifest, host, setId, source, licenceText, error, cancelled }
  let optedIn = false, status = "off", stale = false, savedAt = null, message = null, published = null, cache = null, sourceRoot = null, activeKey = null, envNow = {}, removal = null, refreshing = null;
  const notify = () => { const s = snapshot(); for (const fn of [...subs]) { try { fn(s); } catch { /* a subscriber's failure is its own */ } } };

  chat?.subscribe?.(() => notify()); // the chat engine's own changes (loaded, unloaded, failed) repaint the rows

  // every request: this source's address only, no redirect, no credentials; a response that is not exactly the address asked for is refused
  const guardedFetch = (url, extra = {}) => fetchImpl(url, { redirect: "error", credentials: "omit", cache: "no-cache", ...extra });
  async function get(url, max) {
    let res;
    try { res = await guardedFetch(url); } catch (e) { throw Object.assign(new Error("The model source could not be reached."), { code: online() ? "unreachable" : "offline", cause: e }); }
    if (res.redirected || (typeof res.url === "string" && res.url && res.url !== url)) throw Object.assign(new Error("The model source sent the request elsewhere, which is refused."), { code: "redirect" });
    if (!res.ok) throw Object.assign(new Error("The model source answered " + res.status + "."), { code: "http-" + res.status });
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > max) throw Object.assign(new Error("The answer was larger than expected."), { code: "too-large" });
    return bytes;
  }
  const rootNow = () => (sourceRoot = sourceRootOf(getRoot()));

  // ---------------------------------------------------------------- the saved list
  function readSaved() {
    try {
      const raw = JSON.parse(storage.getItem(DISCOVERY_KEY) ?? "null");
      if (!raw || raw.format !== DISCOVERY_FORMAT) return null; // a newer format is left alone and unread (docs/DATA-COMPATIBILITY.md)
      return raw;
    } catch { return null; }
  }
  function save() {
    try {
      storage.setItem(DISCOVERY_KEY, JSON.stringify({ format: DISCOVERY_FORMAT, optIn: optedIn, root: sourceRoot, savedAt, ...(cache ? { catalogue: cache.catalogue, manifests: cache.manifests } : {}) }));
    } catch { /* storage full or unreadable: the list just is not kept */ }
  }

  // ---------------------------------------------------------------- building entries
  function makeHost(row, manifest) {
    const im = installerManifest(row, manifest), base = row.manifestUrl.slice(0, row.manifestUrl.lastIndexOf("/") + 1);
    const source = createHttpSource({ base: () => base, fetchImpl: guardedFetch });
    const host = createFileSetHost({ kind: INSTALLER_KIND, manifests: { [REF]: im }, files, source, sha256: sha256Hex, hasher });
    return { host, setId: setIdOf(im), source, base };
  }
  async function adopt(row, text) {
    const prior = entries.get(row.key);
    if (prior && prior.text === text) { prior.row = row; return prior; }
    let manifest;
    try { manifest = await checkManifestBytes(bytesOfText(text), row, sha256Hex); }
    catch (e) { const bad = { row: { ...row, status: "unavailable", code: e.code || "manifest" }, manifest: null, text, host: null, error: null }; entries.set(row.key, bad); return bad; }
    const built = makeHost(row, manifest), entry = { row, manifest, text, ...built, licenceText: null, error: null, cancelled: false };
    let wasBusy = null; // when a transfer ends read the saved files again (once), so the row shows what is really kept
    entry.host.subscribe((s) => { const ended = wasBusy === "install" && !s.busy; wasBusy = s.busy; if (ended) void entry.host.inspect(REF).catch(() => {}); else notify(); });
    await entry.host.selectTier(REF);
    await entry.host.inspect(REF).catch(() => {}); // a store that cannot be read leaves the set "not downloaded"
    entries.set(row.key, entry);
    return entry;
  }
  async function buildFrom(catalogueDoc, manifests) {
    const { published: pub, rows } = readCatalogue(catalogueDoc, { sourceRoot, shipped: (dir) => shipped(dir) });
    published = pub;
    const keep = new Set();
    for (const row of rows) {
      keep.add(row.key);
      if (row.status !== "offered") { entries.set(row.key, { row, manifest: null, host: null, error: null }); continue; }
      const text = manifests[row.key];
      if (typeof text !== "string") { entries.set(row.key, { row: { ...row, status: "unavailable", code: "manifest-missing" }, manifest: null, host: null, error: null }); continue; }
      await adopt(row, text);
    }
    for (const k of [...entries.keys()]) if (!keep.has(k) && k !== activeKey) entries.delete(k);
  }

  // ---------------------------------------------------------------- snapshot
  function rowSnapshot(e) {
    const r = e.row, d = r.discovery;
    const base = { key: r.key, label: r.label, family: r.family, licence: r.license, order: r.order, status: r.status, code: r.code, sizeBytes: Number.isSafeInteger(r.bytes) ? r.bytes : null, engine: d?.engine ?? null, format: d?.format ?? null };
    if (!e.host) return { ...base, state: "unavailable", installed: false, bytesOnDevice: 0, remainingBytes: 0, busy: null, transfer: null, error: null, fit: null };
    const s = e.host.getState(), tier = s.tiers[REF], present = Math.max(0, tier.info.downloadBytes - tier.info.remainingBytes), installed = tier.install.ok === true;
    const fit = deviceFit(r, envNow);
    const tierKey = r.status === "offered" ? tierKeyFor(r) : null, cs = chat ? chat.state() : null, usable = Boolean(chat) && r.status === "offered" && d?.kind === "language" && installed && !fit.missing.length;
    let state = installed ? "downloaded" : "none";
    if (s.busy === "install") state = "downloading"; else if (s.busy === "verify") state = "downloading";
    else if (e.error && !installed) state = "failed";
    if (fit.missing.length && state === "none") state = "unavailable";
    if (usable && s.busy == null && cs?.loaded === tierKey) state = "loaded"; else if (usable && s.busy == null && cs?.loading === tierKey) state = "loading";
    const chatError = usable && !e.error && cs?.selected === tierKey && cs?.error ? cs.error : null;
    if (chatError && state === "downloaded") state = "failed";
    return { ...base, tier: tierKey, canUse: usable, inUse: Boolean(usable && cs?.selected === tierKey), state, chatError, failedStage: state === "failed" ? (chatError ? "load" : "download") : null, installed, bytesOnDevice: present, remainingBytes: tier.info.remainingBytes, busy: s.busy, transfer: s.transfer, error: e.error ?? chatError, fit, filesAvailable: filesAvailable(), partial: !installed && present > 0 };
  }
  function snapshot() {
    const rows = [...entries.values()].map(rowSnapshot).sort((a, b) => a.order - b.order || (a.family < b.family ? -1 : 1));
    return { optIn: optedIn, status, stale, savedAt, published, message, rows, removal };
  }

  // ---------------------------------------------------------------- the list
  async function load() { try { envNow = await env(); } catch { envNow = {}; } }
  async function loadFromSaved() {
    const saved = readSaved();
    if (!saved) return false;
    optedIn = saved.optIn === true;
    savedAt = typeof saved.savedAt === "number" ? saved.savedAt : null;
    if (!optedIn) { status = "off"; return true; }
    status = "idle";
    try {
      rootNow();
      if (saved.catalogue && saved.root === sourceRoot) { await buildFrom(saved.catalogue, saved.manifests || {}); cache = { catalogue: saved.catalogue, manifests: saved.manifests || {} }; }
    } catch { /* an unreadable saved list is dropped; the next refresh makes a new one */ entries.clear(); cache = null; }
    return true;
  }
  async function doRefresh() {
    if (!optedIn) return snapshot();
    status = "loading"; message = null; notify();
    await load();
    try {
      rootNow();
      const doc = JSON.parse(new TextDecoder().decode(await get(sourceRoot + "catalog.json", MAX_CATALOGUE)));
      if (doc?.schema !== CATALOGUE_SCHEMA) throw Object.assign(new Error("This is not a model catalogue this version reads."), { code: "catalogue" });
      const { rows } = readCatalogue(doc, { sourceRoot, shipped });
      const manifests = {};
      await Promise.all(rows.filter((r) => r.status === "offered").map(async (r) => { // one bad or missing manifest makes that row unavailable, never the list
        try { manifests[r.key] = new TextDecoder().decode(await get(r.manifestUrl, MAX_MANIFEST)); } catch (e) { if (["offline", "unreachable"].includes(e.code)) throw e; }
      }));
      const slim = { schema: CATALOGUE_SCHEMA, ...(doc.origin ? { origin: doc.origin } : {}), ...(doc.published ? { published: doc.published } : {}), families: doc.families.filter((f) => f && typeof f === "object" && f.discovery !== undefined) };
      await buildFrom(slim, manifests);
      cache = { catalogue: slim, manifests }; savedAt = now(); stale = false; status = "ready"; save();
    } catch (e) {
      if (e.code === "offline" || e.code === "unreachable") { stale = entries.size > 0; status = "offline"; message = entries.size ? "You are offline, or the model source cannot be reached. This is the list saved earlier." : "The list of more models needs a connection the first time."; }
      else { status = "error"; stale = entries.size > 0; message = e.code === "redirect" ? "The model source sent the request somewhere else, so the list was not read." : "The list of more models could not be read from the model source."; }
    }
    notify();
    return snapshot();
  }

  const need = (key) => { const e = entries.get(key); if (!e) throw Object.assign(new RangeError("unknown model"), { code: "unknown" }); return e; };

  async function fetchLicence(e) {
    if (e.licenceText) return e.licenceText;
    const d = e.row.discovery, item = e.manifest.files.find((f) => f.path === d.licensePath);
    if (e.host.getState().tiers[REF].install.ok === true) { const kept = await files.read(e.setId, d.licensePath).catch(() => null); if (kept) return (e.licenceText = new TextDecoder().decode(kept)); }
    if (item.bytes > MAX_LICENCE) throw Object.assign(new Error("The licence is larger than expected."), { code: "too-large" });
    const bytes = await get(urlUnder(sourceRoot, folderOf(e.row.manifest) + d.licensePath) ?? "", MAX_LICENCE);
    if (bytes.length !== item.bytes || await sha256Hex(bytes) !== item.sha256) throw Object.assign(new Error("The licence text does not match the checksum in the list."), { code: "licence-mismatch" });
    return (e.licenceText = new TextDecoder().decode(bytes));
  }

  return {
    snapshot,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    /** Read what was saved; makes no request. */
    async init() { await load(); await loadFromSaved(); notify(); return snapshot(); },
    /** The person's choice to see the list. Saves it and reads the list. */
    async optIn() { optedIn = true; status = "idle"; save(); return doRefresh(); },
    /** Hide the list and forget the saved copy. Files already downloaded stay until they are removed. */
    async optOut() { optedIn = false; status = "off"; cache = null; stale = false; entries.forEach((e) => e.host?.cancelTransfer()); try { storage.removeItem(DISCOVERY_KEY); } catch { /* ignore */ } entries.clear(); notify(); },
    refresh() { return (refreshing ||= doRefresh().finally(() => { refreshing = null; })); },
    /** The licence text of a row (checked against the list's checksum), fetched if the files are not on this device. */
    async readLicence(key) { return fetchLicence(need(key)); },
    /** Ask first (size, fit, the whole licence), then fetch and verify every file. Resolves `{started}`; the row shows progress and the end. */
    async download(key) {
      const e = need(key);
      if (!e.host || e.row.status !== "offered") return { started: false, reason: "unavailable" };
      if (!filesAvailable()) return { started: false, reason: "no-storage" };
      if (activeKey && activeKey !== key) return { started: false, reason: "busy" };
      await load();
      const snap = rowSnapshot(e);
      if (snap.installed) return { started: false, reason: "installed" };
      if (snap.fit.missing.length) return { started: false, reason: "unavailable" };
      let licenceText;
      try { licenceText = await fetchLicence(e); } catch (err) { e.error = err.code === "offline" || err.code === "unreachable" ? "The licence could not be read, so nothing was downloaded. Try again when you are online." : "The licence could not be checked, so nothing was downloaded."; notify(); return { started: false, reason: "licence", error: e.error }; }
      const ok = await ask("Download " + e.row.label + "?", consentText({ label: e.row.label, licence: e.row.license, downloadBytes: snap.sizeBytes, remainingBytes: snap.remainingBytes, fitLines: snap.fit.lines, licenceText }), "Download");
      if (!ok) return { started: false, reason: "declined" };
      e.error = null; e.cancelled = false; removal = null; activeKey = key; notify();
      void e.host.install(REF).catch((err) => { if (!e.cancelled && err?.name !== "AbortError") e.error = String(err?.message || err); }).finally(async () => { activeKey = null; await e.host.inspect(REF).catch(() => {}); notify(); });
      return { started: true };
    },
    /** Stop a download. Files already verified are kept. */
    cancel(key) { const e = need(key); e.cancelled = true; e.host?.cancelTransfer(); },
    /** Read every saved file back against its pin; a damaged one is removed. */
    async check(key) { const e = need(key); await e.host.verify(REF); await e.host.inspect(REF).catch(() => {}); notify(); return rowSnapshot(e); },
    /** Free the storage of the model; says how much. */
    async remove(key) {
      const e = need(key), before = rowSnapshot(e).bytesOnDevice;
      e.cancelled = true;
      if (chat && e.row.status === "offered") await chat.unload(tierKeyFor(e.row)); // never delete the files of a model that is in memory
      await e.host.remove(REF);
      await e.host.inspect(REF).catch(() => {});
      e.error = null; removal = { key, freedBytes: before, at: now() }; notify();
      return { freedBytes: before };
    },
    /** Choose the model for the chat and load it. It must be downloaded and checked first. Says why when it did not start. */
    async use(key) {
      const e = need(key);
      if (!chat) return { started: false, reason: "no-engine" };
      if (!e.host || e.row.status !== "offered") return { started: false, reason: "unavailable" };
      await load();
      const snap = rowSnapshot(e);
      if (!snap.installed) return { started: false, reason: "not-downloaded" };
      if (!snap.canUse) return { started: false, reason: "unavailable" };
      let entry;
      try { entry = languageEntry(e.row, e.manifest, { directory: directoryOf(e.setId) }); } catch (err) { return { started: false, reason: "unavailable", error: String(err?.message || err) }; }
      try { await chat.add(entry); await chat.use(entry.key); } catch (err) { e.error = String(err?.message || err); notify(); return { started: false, reason: "failed", error: e.error }; }
      e.error = null; notify();
      return { started: true, tier: entry.key };
    },
    /** Free the model from memory (the files stay). */
    async unload(key) { const e = need(key); if (chat && e.row.status === "offered") await chat.unload(tierKeyFor(e.row)); notify(); },
    /** The page's signals: the connection came back (read the list again if it was stale). */
    wake() { if (optedIn && (status === "offline" || status === "error")) void this.refresh(); },
  };
}
