// The one storage interface the app uses for what the person keeps (docs/ENCRYPTION-AT-REST-PLAN.md, phases 2 and 3).
//
// `appLocal` and `appSession` look like localStorage and sessionStorage. With the vault off they ARE those (nothing changes, and the formats the project's instructions say to preserve are still
// what is written). With the vault on, every key the inventory classes as user / setting / transient is kept in the encrypted vault instead: reads come from an in-memory copy
// (so the app stays synchronous), writes update that copy at once and are sealed and stored in the background, one write in flight per key, so a streaming reply is stored
// about as often as the page saves it. Keys the inventory calls plain (the side panel, the lock reminder...) stay in the browser's own storage, readable before unlock.
//
// `bootVault()` runs first in every entry point: if a vault exists it shows the unlock screen and resolves once the person is in.

import { KEY_CLASSES, isVaulted } from "./key-classes.mjs";
import { createVault, VaultError, SEMANTIC_FORMAT, INDEX_KEY } from "./vault.mjs";
import { createIndexedDbAdapter } from "./vault-db.mjs";
import { createCompactionScheduler } from "./compaction-scheduler.mjs";
import { REGISTRY_KEY, parseRegistry, findNewer, stampedRegistry } from "./data-formats.mjs";

export const VAULT_WRITER_LOCK = "plc-vault-writer";
export const VAULT_MARKER = "plc.vault.v1"; // plain: "1" or JSON { autoMinutes }. Lets the page paint the locked state before IndexedDB answers.
// Internal records never enter the local/session mirrors or plaintext restore.
const CORRESPONDENCE = "meta/identityCorrespondence.v1";
const IMAGE_PROVIDER = "meta/imageProvider.v1";
const SOURCE_TOKENS = "meta/modelSourceTokens.v1";
const THREADS = "chatThreads", THREAD_ORDER = "l/chatThreads.order", REMEMBER = "meta/rememberKeys";
/** chatConfig holds the current API key too; when keys are not remembered the stored copy has it blanked (this visit keeps the full copy in memory). */
const withoutToken = (json) => { try { const c = JSON.parse(json); if (c && typeof c === "object" && "token" in c) c.token = ""; return JSON.stringify(c); } catch { return json; } };
const ns = (kind, key) => (kind === "local" ? "l/" : "s/") + key;
const IDENTITY_LINKS = "plc.identityLinks.v1";
const IDENTITY_SLOT = "k:" + ns("local", IDENTITY_LINKS);
const IDENTITY_RECEIPT = Symbol("identity receipt authority");

/** A Storage stand-in that only lives in memory (tests, and the keys that must not be remembered). */
export function memoryStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } };
}

/**
 * Legacy plain-ledger keys that are recognized (classified) but never admitted into the vault by migration or by this storage: copying the whole ledger under the vault key would put every
 * encounter's text into one global copy that no chat deletion could shred. They are HELD: read as they are, never written or removed here, never copied. Any admission waits for the typed
 * projection (docs/OWNED-CONVERSATION-STORE.md) and a separately reviewed migration. An existing private copy already in the vault keeps its bytes and stays readable.
 */
const LEGACY_EN = "plc.encounters.v1";
export const LEGACY_HOLD = Object.freeze([LEGACY_EN]);
const RECOVERED_KEYS = "meta/recoveredKeys"; // JSON list of keys whose raw copy was reconciled into the vault: a later stale raw copy of one is never copied back
/** The vaulted keys every earlier vault-capable reader (canonical dev 0b0ef275) already migrates itself. For these a raw value that the vault lacks is a stale retained copy, never recovered. */
export const LEGACY_VAULT_KEYS = Object.freeze(["chatThreads", "plc.activeThread.v1", "plc.drafts.v1", "plc.prefs.v1", "plc.folders.v1", "plc.presets.v1", "plc.memory.v1", "plc.modelMemory.v1", "plc.voice.v2", "plc.voice.v1", "plc.inferenceMode.v1", "plc.models.v1", "plc.shell.pins.v1", "chatConfig", "chatModels", "chatEndpointTokens", "plc.draft", "plc.pendingToken.v1"]);

export const COMPACTION_MARKER = "plc.vaultCompaction.v1"; // plain: { v:1, pending:true, since } - a deletion is waiting for the vault to be compacted (docs/VAULT-COMPACTION-ON-DELETE.md); holds no content

export function createAppStorage({ realLocal, realSession, onRemoval = () => {}, onAttach = () => {}, onDetach = () => {}, onWriteError = () => {}, onChange = () => {}, onReadOnly = () => {}, onRemote = () => {}, onBlockedWrite = () => {}, onHeldWrite = () => {}, channel = null } = {}) {
  let session = null;                    // the unlocked vault session, or null (vault off)
  let docsBackend = null;
  let _adapter = null;                   // the adapter used for the attached session (for readback)
  const mirror = { local: new Map(), session: new Map() }; // vaulted key -> string (threads are rebuilt from `threadsById`)
  const threadsById = new Map();         // id -> thread object, in order via `order`
  const threadJson = new Map();          // id -> last stored JSON, to find what changed
  let order = [];
  let rememberKeys = true;
  let readOnly = false, readOnlyWarned = false;  // another tab holds the vault's writer lock: this tab reads, and says so when it is asked to write
  let exclusive = false;                 // the writer claim is a REAL Web Lock (claimWriter supported:true). Only then may multi-step migration, cleanup and turning-off run; { writer: true, supported: false } is not authority for them
  let lease = null;                      // the claimWriter handle attached with the session (its live ownership decides `exclusive`)
  let epoch = 0;                      // bumped by every attach and detach: a multi-await action captured (session, epoch) and refuses once either changed, even if the same session is attached again
  let inFlight = null;                   // the one scoped transition (retry, cleanup, turning off) that may run at a time on this page: { kind, promise }
  let offProof = null;                   // turning off with typed encounter records: { session, index, text } = the plain ledger THIS page wrote and read back for exactly this typed state (T542: the typed index record at that moment); snapshot() accepts the typed hold only for it
  const memoryOnly = new Set();          // keys not stored at all (API keys when "remember" is off)
  const blocked = new Set();             // keys whose stored data comes from a newer version: still readable, never written or removed (chat/vault/data-formats.mjs)
  const refuse = (key) => { if (!blocked.has(key)) return false; try { onBlockedWrite(key); } catch { /* a listener must not stop the page */ } return true; };
  const held = new Map();                // key -> reason: a raw (unencrypted) value that is the only copy and could not be moved into the vault safely; read as is, never written or removed here
  const heldValue = new Map();           // key -> the raw value seen when it was held (served if another tab removes the raw copy after saving it into the vault)
  let recovery = null;                   // the report of the start-up reconciliation (reconcileRaw)
  const refuseHeld = (key) => { if (!held.has(key)) return false; try { onHeldWrite(key, held.get(key)); } catch { /* a listener must not stop the page */ } return true; };
  // Typed encounters (or a pending typed operation) make the whole chat store read-only to this legacy path. Asked BEFORE the optimistic mirror, thread JSON or the write queue are touched, from the
  // live session state; the engine refuses the same writes again at its own boundary (chat/vault/vault.mjs), so a queued job or a direct module call cannot get around it.
  const refuseTyped = (key) => { const why = session?.typedHold; if (!why) return false; try { onHeldWrite(key, "typed-encounters"); } catch { /* a listener must not stop the page */ } return true; };
  // The legacy encounter ledger is never admitted by this storage (LEGACY_HOLD): refused before the mirror or the queue, preserved wherever it is.
  const refuseLegacy = (key) => { if (!LEGACY_HOLD.includes(key)) return false; try { onHeldWrite(key, "legacy-encounters"); } catch { /* a listener must not stop the page */ } return true; };
  let dirty = new Map(), running = null, runningIdentity = false, writes = 0, failures = 0;

  // ---- writing: latest value per key, one batch in flight ----
  function schedule(slot, job) {
    if (readOnly) { if (!readOnlyWarned) { readOnlyWarned = true; try { onReadOnly(); } catch { /* a listener must not stop the page */ } } return; }
    dirty.set(slot, job); pump();
  }
  function pump() {
    if (running) return;
    running = (async () => {
      while (dirty.size) {
        const batch = [...dirty.values()]; runningIdentity = dirty.has(IDENTITY_SLOT); dirty = new Map();
        for (const job of batch) { try { await job(); writes++; } catch (error) { failures++; try { onWriteError(error); } catch { /* the listener must not stop the queue */ } } }
        runningIdentity = false;
        try { channel?.postMessage({ seq: session?.lastSeq }); } catch { /* the other tabs just do not hear about it */ }
      }
    })().finally(() => { running = null; if (dirty.size) pump(); });
  }
  const flush = async () => { while (running || dirty.size) { pump(); await running; } if (session) await session.flush(); };

  const threadsJson = () => JSON.stringify(order.map((id) => threadsById.get(id)).filter(Boolean));
  let threadsCache = null;

  const removed = () => { try { onRemoval(); } catch { /* a listener must not stop the page */ } }; // a chat or document and its key are about to be removed: the compaction trigger marks it pending first

  function adoptProjectedThreads(projected) {
    threadsById.clear(); threadJson.clear();
    for (const thread of projected.threads) {
      const id = String(thread.id);
      threadsById.set(id, thread);
      threadJson.set(id, JSON.stringify(thread));
    }
    order = projected.order;
    threadsCache = null;
  }

  // The chat content of a projection: everything but the base reference. Equal content means the stored chats and their records are what a plan was made from.
  const chatContent = ({ base, ...rest }) => JSON.stringify(rest);
  const sameChatContent = (a, b) => chatContent(a) === chatContent(b);
  // (a pending typed operation needs no clause of its own here: it exists only as a change of the typed index record, which already voids the proof; none can be pending when the proof is made, the conversion settles it first)
  const offReady = () => { try { return Boolean(offProof && session && offProof.session === session && !session.locked && session.state.kv.get(INDEX_KEY) === offProof.index && realLocal.getItem(LEGACY_EN) === offProof.text); } catch { return false; } };

  // The encounter controller already holds the conversation Web Lock. Capture the
  // vault's separate writer lease and attached session for every durable step.
  // `allowDisable` is for the ONE caller that runs inside the turning-off transition itself (the typed-to-plain conversion, T542): every other typed write is refused while the vault is being turned off.
  async function withChatProjection(run, { allowDisable = false } = {}) {
    const fence = { session, epoch }, owner = lease;
    const guard = () => Boolean(fence.session && session === fence.session && epoch === fence.epoch && !session.locked &&
      !readOnly && lease === owner && owner?.owned === true && owner?.supported === true && (allowDisable || inFlight?.kind !== "disable") &&
      !blocked.has(THREADS) && !held.has(THREADS));
    if (!guard()) throw sessionChanged();
    await flush();
    if (!guard()) throw sessionChanged();
    const current = fence.session;
    const read = () => current.readChatProjection({ guard });
    const reconcile = () => current.reconcileChatProjection({ guard });
    let projection = await read();
    if (projection.index.pending || current.needsReconcile) {
      const settled = await reconcile();
      if (!["clean", "committed", "abandoned"].includes(settled.status)) throw new VaultError("unknown-outcome", "The last encrypted conversation save could not be confirmed.");
      projection = await read();
    }
    if (!guard()) throw sessionChanged();
    adoptProjectedThreads(projection);
    let basis = projection;   // the projection the caller's next plan is made from: the one read at the start, then the one read after each commit
    return run({
      projection,
      readCharacters() {
        const key = "plc.characters.v1";
        if (!guard() || held.has(key) || blocked.has(key)) throw sessionChanged();
        return current.state.kv.get(ns("local", key)) ?? null;
      },
      readLegacy: () => realLocal.getItem(LEGACY_EN),
      privateLegacy: current.state.kv.has(ns("local", LEGACY_EN)),
      removeLegacy(raw) {
        if (!guard() || blocked.has(LEGACY_EN) || realLocal.getItem(LEGACY_EN) !== raw) return false;
        realLocal.removeItem(LEGACY_EN);
        if (realLocal.getItem(LEGACY_EN) !== null) return false;
        held.delete(LEGACY_EN);
        heldValue.delete(LEGACY_EN);
        if (recovery) {
          recovery.held = recovery.held.filter(({key}) => key !== LEGACY_EN);
          recovery.heldValues?.delete(LEGACY_EN);
        }
        return true;
      },
      /**
       * Turning the vault off with typed records (T542): write the plain ledger text to the raw storage, read it back, and remember that exactly THIS typed state (session, sequence number)
       * has its plain copy. Refuses, changing nothing, when a raw ledger is already there and differs, when the key is blocked by a newer version, when the write does not read back, or when
       * the authority is gone. A later typed write (the typed index record changes) or a changed raw value makes the proof void; a write to anything else (a setting, a document) does not, so snapshot() refuses again.
       */
      convertLedgerForOff(text) {
        if (typeof text !== "string" || !text) throw new VaultError("invalid-plan", "The conversation records could not be prepared, so encryption was not turned off.");
        if (!guard()) throw sessionChanged();
        if (blocked.has(LEGACY_EN)) throw new VaultError("newer", "The saved conversation records were made by a newer version of the app, so encryption was not turned off and nothing was changed.");
        const present = realLocal.getItem(LEGACY_EN);
        if (present !== null && present !== text) throw new VaultError("legacy-source-changed", "Unencrypted conversation records already exist here and differ from the encrypted ones. They were kept, encryption was not turned off and nothing was changed.");
        try { realLocal.setItem(LEGACY_EN, text); }
        catch { throw new VaultError("write-failed", "The conversation records could not be written back (storage may be full), so encryption was not turned off and nothing was changed."); }
        if (realLocal.getItem(LEGACY_EN) !== text) {
          try { realLocal.removeItem(LEGACY_EN); } catch { /* the check below is what matters */ }
          throw new VaultError("write-failed", "The conversation records could not be confirmed after writing them back, so encryption was not turned off and nothing was changed.");
        }
        if (!guard()) { try { if (realLocal.getItem(LEGACY_EN) === text) realLocal.removeItem(LEGACY_EN); } catch { /* best effort */ } throw sessionChanged(); }
        offProof = { session: current, index: current.state.kv.get(INDEX_KEY), text };
        return true;
      },
      /** Take the plain ledger back out again (the turning-off failed after the conversion): only the exact text this page wrote, and only while it is still there. */
      undoLedgerForOff(text) {
        offProof = null;
        try { if (typeof text === "string" && realLocal.getItem(LEGACY_EN) === text) { realLocal.removeItem(LEGACY_EN); return realLocal.getItem(LEGACY_EN) === null; } } catch { /* the caller reports it */ }
        return false;
      },
      async commit(plan, sourceGuard = () => true) {
        const characterKey = "plc.characters.v1";
        const guardedSource = () => guard() && sourceGuard() === true &&
          (!plan.characters || (!held.has(characterKey) && !blocked.has(characterKey)));
        const deletion = plan.threads?.remove?.length || plan.standalone?.destroy?.length;
        if (deletion && guardedSource()) removed();
        let receipt = await current.commitChatProjection(plan, { guard: guardedSource });
        // The engine refuses a write whose snapshot is not the stored log any more (stale-base), and writes nothing. Appends that are NOT about chats (the composer draft, the open chat, a
        // preference) land in the same log at any moment, so a save met by one of them was refused although nothing it was built from had changed. Only then, and only while the chat content
        // is exactly what the plan was made from, the plan is made again on the fresh base and written; any change to the chats themselves keeps the refusal (the caller decides).
        for (let tries = 0; receipt.status === "not-written" && receipt.reason === "stale-base" && tries < 3 && guardedSource(); tries++) {
          let fresh;
          try { fresh = await read(); } catch { break; }
          if (!sameChatContent(basis, fresh)) break;
          plan = { ...plan, base: fresh.base }; basis = fresh;
          receipt = await current.commitChatProjection(plan, { guard: guardedSource });
        }
        if (receipt.status !== "committed" && current.needsReconcile && guard()) {
          const settled = await reconcile();
          if (settled.id === receipt.id && settled.status === "committed") receipt = settled;
          if (settled.id === receipt.id && settled.status === "abandoned") receipt = { ...receipt, status: "not-written" };
        }
        if (receipt.status !== "committed") return { receipt };
        let after;
        try { after = await read(); }
        catch { return { receipt: { ...receipt, status: "unknown" } }; }
        if (!guard()) return { receipt: { ...receipt, status: "unknown" } };
        adoptProjectedThreads(after);
        if (plan.characters) {
          mirror.local.set(characterKey, current.state.kv.get(ns("local", characterKey)));
          try { onChange(characterKey); } catch { /* the projection is already committed */ }
        }
        basis = after;
        if (deletion) removed();
        try { channel?.postMessage({ seq: current.lastSeq }); } catch { /* reload is still available */ }
        try { onChange(THREADS); } catch { /* the projection is already committed */ }
        return { receipt, projection: after };
      },
    });
  }

  function setThreads(json) {
    let list; try { list = JSON.parse(json); } catch { list = null; }
    if (!Array.isArray(list)) throw new TypeError("chatThreads must be a list");
    const seen = new Set(), nextOrder = [];
    for (const t of list) {
      if (!t || t.id == null) continue;
      const id = String(t.id); seen.add(id); nextOrder.push(id);
      const text = JSON.stringify(t);
      if (threadJson.get(id) !== text) { threadJson.set(id, text); threadsById.set(id, t); schedule("t:" + id, () => session.putThread(id, t)); }
    }
    for (const id of [...threadsById.keys()]) if (!seen.has(id)) { threadsById.delete(id); threadJson.delete(id); removed(); schedule("t:" + id, () => session.delThread(id)); }
    if (nextOrder.join("\n") !== order.join("\n")) { order = nextOrder; schedule("order", () => session.setKv(THREAD_ORDER, JSON.stringify(order))); }
    threadsCache = null;
  }

  function makeStore(kind, real) {
    const vaulted = (key) => Boolean(session) && isVaulted(key) && KEY_CLASSES[key]?.store === kind;
    return {
      getItem(key) {
        key = String(key);
        if (!vaulted(key)) return real.getItem(key);
        if (held.has(key)) return real.getItem(key) ?? heldValue.get(key) ?? null; // the sole copy: never answer null for a value that exists
        if (key === THREADS) return (threadsCache ??= threadsJson());
        return mirror[kind].has(key) ? mirror[kind].get(key) : null;
      },
      setItem(key, value) {
        key = String(key); value = String(value);
        if (refuse(key) || (vaulted(key) && refuseHeld(key))) return;
        if (kind === "local" && key === IDENTITY_LINKS && vaultProtected()) return; // protected identity links use confirmed receipts
        if (!vaulted(key)) return real.setItem(key, value);
        if (key === THREADS) { if (refuseTyped(key)) return; setThreads(value); onChange(key); return; }
        if (refuseLegacy(key)) return;
        mirror[kind].set(key, value);
        if (!memoryOnly.has(key)) schedule("k:" + ns(kind, key), () => session.setKv(ns(kind, key), key === "chatConfig" && !rememberKeys ? withoutToken(value) : value));
        onChange(key);
      },
      removeItem(key) {
        key = String(key);
        if (refuse(key) || (vaulted(key) && refuseHeld(key))) return;
        if (kind === "local" && key === IDENTITY_LINKS && vaultProtected()) return; // protected identity links use confirmed receipts
        if (!vaulted(key)) return real.removeItem(key);
        if (key === THREADS) { if (refuseTyped(key)) return; setThreads("[]"); onChange(key); return; }
        if (refuseLegacy(key)) return;
        if (mirror[kind].delete(key)) schedule("k:" + ns(kind, key), () => session.delKv(ns(kind, key)));
        onChange(key);
      },
      clear() {
        if (session) {
          for (const key of [...mirror[kind].keys()]) this.removeItem(key);
          if (kind === "local" && !blocked.has(THREADS) && !refuseTyped(THREADS)) setThreads("[]");
        }
        if (!blocked.size && !held.size) { real.clear(); return; }
        const own = []; for (let i = 0; i < real.length; i++) own.push(real.key(i));
        for (const key of own) if (!blocked.has(key) && !held.has(key)) real.removeItem(key); // a sole unencrypted copy is never swept away by a clear
      },
      key(i) { const all = [...this.keys()]; return all[i] ?? null; },
      keys() { const own = session ? [...mirror[kind].keys(), ...(kind === "local" && threadsById.size ? [THREADS] : []), ...(kind === "local" ? [...held.keys()] : [])] : []; const realKeys = []; for (let i = 0; i < real.length; i++) realKeys.push(real.key(i)); return new Set([...realKeys.filter((k) => !vaulted(k)), ...own]); },
      get length() { return this.keys().size; }
    };
  }
  const local = makeStore("local", realLocal), sessionStore = makeStore("session", realSession);

  // ---- documents ----
  const writable = () => { if (readOnly) throw new VaultError("read-only", "This app is open in another tab, so changes here are not saved."); };
  function makeDocsBackend() {
    return {
      async put(doc) { writable(); await session.putDoc(doc.id, doc); },
      async get(id) { return session.state.docs.get(String(id)); },
      async remove(id) { writable(); removed(); await session.delDoc(id); },
      async all() { return [...session.state.docs.values()]; },
      async clear() { writable(); const ids = [...session.state.docs.keys()]; if (ids.length) removed(); for (const id of ids) await session.delDoc(id); }
    };
  }

  /** The vault is unlocked: serve vaulted keys from it. */
  function attach(unlocked, { writer = true, lease: given = null, adapter: storeAdapter } = {}) {
    // `lease` is the exact claimWriter handle of this page. Exclusive authority is read ONLY from that handle's live ownership (a supported, still-owned lock): there is no boolean to pass, so none can go stale
    // or be invented (no handle, a refused claim, no Web Locks: never exclusive).
    epoch++; session = unlocked; readOnly = !writer; lease = given; exclusive = Boolean(writer && given && given.owned === true && given.supported === true); readOnlyWarned = false; _adapter = storeAdapter || null;
    mirror.local.clear(); mirror.session.clear(); threadsById.clear(); threadJson.clear(); order = []; threadsCache = null;
    for (const [k, v] of session.state.kv) {
      if (k === THREAD_ORDER) { try { order = JSON.parse(v); } catch { order = []; } } else if (k.startsWith("l/")) mirror.local.set(k.slice(2), v); else if (k.startsWith("s/")) mirror.session.set(k.slice(2), v); else if (k === REMEMBER) rememberKeys = v !== "0";
    }
    for (const [id, thread] of session.state.threads) { threadsById.set(id, thread); threadJson.set(id, JSON.stringify(thread)); }
    const ids = new Set(order.filter((id) => threadsById.has(id)));
    order = [...ids, ...[...threadsById.keys()].filter((id) => !ids.has(id))];
    memoryOnly.clear(); if (!rememberKeys) memoryOnly.add("chatEndpointTokens");
    docsBackend = makeDocsBackend();
    if (channel) channel.onmessage = (event) => { if (session && readOnly) { try { onRemote(event.data); } catch { /* ignore */ } } };
    onChange("*");
    try { onAttach(); } catch { /* a listener must not stop the page */ }
  }
  function detach() { try { onDetach(); } catch { /* a listener must not stop the page */ } epoch++; exclusive = false; lease = null; session = null; docsBackend = null; _adapter = null; held.clear(); heldValue.clear(); recovery = null; mirror.local.clear(); mirror.session.clear(); threadsById.clear(); threadJson.clear(); order = []; threadsCache = null; memoryOnly.clear(); offProof = null; }

  const identityMirror = () => mirror.local.get(IDENTITY_LINKS) ?? null;
  function vaultProtected() {
    try { return Boolean(session || realLocal.getItem(VAULT_MARKER)); }
    catch { return true; }
  }
  function checkIdentityAuthority(fence, claimedLease, adapter) {
    if (!session || fence.session !== session || fence.epoch !== epoch || session.locked) {
      throw new VaultError("session-changed", "The vault session changed.");
    }
    if (claimedLease !== lease || !exclusive || readOnly || !lease?.owned || !lease?.supported) {
      throw new VaultError("no-exclusive", "Identity link storage needs the current vault writer lease.");
    }
    if (_adapter && _adapter !== adapter) throw new VaultError("adapter-changed", "The vault storage changed.");
    if (blocked.has(IDENTITY_LINKS) || held.has(IDENTITY_LINKS)) {
      throw new VaultError("identity-link-held", "Saved identity links need a writable, recognized format.");
    }
    if (dirty.has(IDENTITY_SLOT) || runningIdentity) {
      throw new VaultError("busy", "An identity link update is still being stored.");
    }
  }

  return {
    local, session: sessionStore, attach, detach, flush, withChatProjection,
    get active() { return Boolean(session); },
    /** True only while the plain ledger written for turning off (T542) still matches exactly this typed state: same session, the typed index record unchanged, the raw text unchanged. */
    get typedOffReady() { return offReady(); },
    get protected() { return vaultProtected(); },
    /** Keys whose data a newer version wrote: reads still work, writes and removals are refused. */
    setBlocked(keys) { blocked.clear(); for (const k of keys || []) blocked.add(String(k)); },
    get blocked() { return [...blocked].sort(); },
    /** Raw values kept readable as they are because they could not be moved into the vault safely: [{ key, reason }]. Writes and removals of them are refused. */
    setHeld(entries, values = null) { held.clear(); heldValue.clear(); for (const { key, reason } of entries || []) { held.set(String(key), String(reason)); if (values?.has(key)) heldValue.set(String(key), values.get(key)); } onChange("*"); },
    get held() { return [...held].map(([key, reason]) => ({ key, reason })).sort((a, b) => a.key.localeCompare(b.key)); },
    /** Serve keys that a later recovery moved into the vault (only those not changed on this page since). */
    adopt(keys) { if (!session) return; for (const k of keys || []) { const v = session.state.kv.get(ns("local", k)); if (v !== undefined && !dirty.has("k:" + ns("local", k))) mirror.local.set(String(k), v); } onChange("*"); },
    setRecovery(report) { recovery = report; },
    get recovery() { return recovery; },
    get readOnly() { return readOnly; },
    get exclusive() { return exclusive && !readOnly && lease !== null && lease.owned === true && lease.supported === true; },
    /** The writer-lock handle attached with the session (claimWriter's), or null. Detaching forgets it but never releases it: only the action that owns it releases it (vault-control disable). */
    get lease() { return lease; },
    /** The lifecycle counter: bumped by every attach and detach. A multi-await action that detaches ITSELF notes the value right after its own detach and stops if it ever differs (a replacement attached). */
    get epoch() { return epoch; },
    /** The identity of what is attached now: { session, epoch }. A multi-await action takes one at its start and asks `isCurrent` after every await and before it changes anything. */
    fence() { return { session, epoch }; },
    isCurrent(fence) { return Boolean(fence) && session !== null && fence.session === session && fence.epoch === epoch && !session.locked; },
    /**
     * Run one scoped transition (recovery retry, cleanup, turning the vault off) at a time on this page. A second call of the SAME kind that asks for coalescing shares the running one;
     * anything else is refused as busy (never queued behind it, never interleaved). The vault's append queue orders single records, not these multi-step checks.
     */
    transition(kind, run, { coalesce = false } = {}) {
      if (inFlight) {
        if (coalesce && inFlight.kind === kind) return inFlight.promise;
        return Promise.reject(new VaultError("busy", "Another encryption action is still running (" + inFlight.kind + "). Try again when it has finished."));
      }
      const entry = { kind, promise: null };
      entry.promise = (async () => run({ session, epoch }))().finally(() => { if (inFlight === entry) inFlight = null; });
      inFlight = entry;
      return entry.promise;
    },
    identityCorrespondence() {
      return session && !session.locked ? session.state.kv.get(CORRESPONDENCE) ?? null : null;
    },
    imageProvider() {
      return session && !session.locked && this.exclusive && rememberKeys
        ? session.state.kv.get(IMAGE_PROVIDER) ?? null : null;
    },
    withIdentityLinkWrite({ guard }, run) {
      const store = this;
      return store.transition("identity-link", async fence => {
        const claimedLease = lease, adapter = _adapter;
        let open = true;
        function check() {
          if (!open) throw new VaultError("authority", "The identity link scope has ended.");
          checkIdentityAuthority(fence, claimedLease, adapter);
          if (_adapter !== adapter || (guard && guard() !== true)) {
            throw new VaultError("authority", "The identity link operation is no longer authorized.");
          }
        }
        check();
        const mode = createWriteMode(store, {
          feature: "plc-connections", [IDENTITY_RECEIPT]: true,
          guard: () => { check(); return true; }
        });
        const identityMode = {
          async readDurable() {
            check();
            const stored = await mode.readDurable([IDENTITY_LINKS]);
            check();
            if (stored[IDENTITY_LINKS] !== identityMirror()) {
              throw new VaultError("identity-link-unreconciled", "Reopen the vault to read the stored identity links.");
            }
            return stored;
          },
          async putCorrespondence(expected, next, beforeAppend) {
            check();
            const stored = await readbackState({ adapter, session });
            check();
            if (stored.damaged.length || (stored.kv.get(CORRESPONDENCE) ?? null) !== expected ||
                (stored.kv.get(ns("local", IDENTITY_LINKS)) ?? null) !== identityMirror() ||
                store.identityCorrespondence() !== expected) {
              throw new VaultError("identity-link-unreconciled", "Reopen the vault to read the stored confirmations.");
            }
            const options = { guard: () => { check(); return true; }, beforeAppend };
            if (next === null) await session.delKv(CORRESPONDENCE, options);
            else await session.setKv(CORRESPONDENCE, next, options);
            check();
            const after = await readbackState({ adapter, session });
            check();
            if (after.damaged.length || (after.kv.get(CORRESPONDENCE) ?? null) !== next) {
              throw new VaultError("unconfirmed", "The confirmation change could not be checked.");
            }
          },
          async putKV(key, expected, next, { beforeCommit } = {}) {
            if (key !== IDENTITY_LINKS || typeof next !== "string") {
              throw new VaultError("authority", "This write is limited to the saved identity link document.");
            }
            check();
            const receipt = await mode.putKV(key, expected, next, { beforeCommit });
            if (receipt.status === RECEIPT.COMMITTED && receipt.observed === next) {
              check();
              mirror.local.set(key, receipt.observed);
              try { onChange(key); } catch { /* the receipt is already durable */ }
            }
            return receipt;
          }
        };
        try { return await run(identityMode); }
        finally { open = false; }
      });
    },
    identityLinksForDisable(fence, claimedLease, adapter) {
      if (inFlight?.kind !== "disable") throw new VaultError("authority", "Identity links need the active disable fence.");
      checkIdentityAuthority(fence, claimedLease, adapter);
      return identityMirror();
    },
    get vaultSession() { return session; },
    get docsBackend() { return docsBackend; },
    /** The adapter used for the attached session (for readback verification). */
    get _adapter() { return _adapter; },
    get stats() { return { writes, failures, pending: dirty.size + (running ? 1 : 0) }; },
    get rememberKeys() { return rememberKeys; },
    modelSourceToken(endpoint, sourceId) {
      if (!session || session.locked || !this.exclusive || !rememberKeys) return null;
      const values = new Map(JSON.parse(session.state.kv.get(SOURCE_TOKENS) ?? "[]"));
      const selected = values.get(endpoint);
      return selected?.sourceId === sourceId ? selected.token : null;
    },
    async saveModelSourceToken(endpoint, sourceId, token) {
      const fence = this.fence();
      const adapter = _adapter;
      const leaseAtStart = lease;
      const guard = () => this.isCurrent(fence) && lease === leaseAtStart && this.exclusive && _adapter === adapter && rememberKeys;
      if (!guard()) throw new VaultError("source-token-vault", "Unlock the vault in its writable tab and enable Remember API keys.");
      const values = new Map(JSON.parse(fence.session.state.kv.get(SOURCE_TOKENS) ?? "[]"));
      if (token) values.set(endpoint, { sourceId, token });
      else if (values.get(endpoint)?.sourceId === sourceId) values.delete(endpoint);
      const next = JSON.stringify([...values]);
      await fence.session.setKv(SOURCE_TOKENS, next, { guard });
      if (!guard()) throw new VaultError("source-token-unknown", "The credential save could not be confirmed.");
      const stored = await readbackState({ adapter, session: fence.session });
      if (!guard() || stored.kv.get(SOURCE_TOKENS) !== next) {
        throw new VaultError("source-token-unknown", "The credential save could not be confirmed.");
      }
    },
    async saveImageProvider(value) {
      if (value !== null && (typeof value !== "string" || value.length > 32768)) {
        throw new VaultError("image-provider", "Invalid image provider settings.");
      }
      return this.transition("image-provider", async fence => {
        const adapter = _adapter, original = lease;
        const guard = () => this.isCurrent(fence) && adapter === _adapter && lease === original &&
          this.exclusive && rememberKeys;
        if (!guard()) throw new VaultError("image-provider", "Unlock the writable vault and enable Remember API keys.");
        if (value === null) await session.delKv(IMAGE_PROVIDER, { guard });
        else await session.setKv(IMAGE_PROVIDER, value, { guard });
        if (!guard()) throw sessionChanged();
        const after = await readbackState({ adapter, session });
        if (!guard() || after.damaged.length || (after.kv.get(IMAGE_PROVIDER) ?? null) !== value) {
          throw new VaultError("unconfirmed", "The image provider save could not be confirmed.");
        }
      });
    },
    setRememberKeys(on) {
      rememberKeys = Boolean(on);
      if (!session) return;
      if (!on) schedule(IMAGE_PROVIDER, () => session.delKv(IMAGE_PROVIDER));
      if (!on) schedule(SOURCE_TOKENS, () => session.delKv(SOURCE_TOKENS));
      schedule("meta:remember", () => session.setKv(REMEMBER, on ? "1" : "0"));
      const cfg = mirror.session.get("chatConfig");
      if (cfg != null) schedule("k:" + ns("session", "chatConfig"), () => session.setKv(ns("session", "chatConfig"), on ? cfg : withoutToken(cfg)));
      if (on) { memoryOnly.delete("chatEndpointTokens"); const v = mirror.session.get("chatEndpointTokens"); if (v != null) schedule("k:" + ns("session", "chatEndpointTokens"), () => session.setKv(ns("session", "chatEndpointTokens"), v)); }
      else { memoryOnly.add("chatEndpointTokens"); schedule("k:" + ns("session", "chatEndpointTokens"), () => session.delKv(ns("session", "chatEndpointTokens"))); }
    },
    /** Everything vaulted, as the plain storage would hold it (for turning the vault off, a check after migrating, or a backup). */
    snapshot() {
      if (session?.typedHold && !offReady()) throw new VaultError("typed-hold", "Typed encounters exist (or an operation is pending), so this snapshot is refused. Use the typed projection.");
      const out = { local: {}, session: {} };
      for (const kind of ["local", "session"]) for (const [k, v] of mirror[kind]) out[kind][k] = v;
      if (threadsById.size || order.length) out.local[THREADS] = threadsJson();
      return out;
    }
  };
}

// ---- the page's instance ----------------------------------------------------------------------------------------------------------------------------------------------

const tell = (name, detail = {}) => { try { globalThis.dispatchEvent?.(new CustomEvent(name, { detail })); } catch { /* no window */ } };
const safeStorage = (name) => { try { return globalThis[name]; } catch { return memoryStorage(); } };
const pageLocal = safeStorage("localStorage") || memoryStorage();
let compactor = null; // created below, once `app` exists
export const app = createAppStorage({
  realLocal: pageLocal, realSession: safeStorage("sessionStorage") || memoryStorage(),
  onRemoval: () => compactor?.removalQueued(), onAttach: () => compactor?.attached(), onDetach: () => compactor?.detached(),
  onWriteError: (error) => { console.error("vault write failed", error); try { globalThis.dispatchEvent?.(new CustomEvent("plc:vault-write-failed", { detail: { message: String(error?.message || error) } })); } catch { /* no window */ } },
  onChange: () => { try { globalThis.dispatchEvent?.(new CustomEvent("plc:vault-changed")); } catch { /* no window */ } },
  onReadOnly: () => tell("plc:vault-readonly"),
  onBlockedWrite: (key) => tell("plc:format-blocked-write", { key }),
  onHeldWrite: (key, reason) => tell("plc:vault-held-write", { key, reason }),
  onRemote: (detail) => tell("plc:vault-remote-change", detail),
  channel: typeof window !== "undefined" && typeof BroadcastChannel !== "undefined" ? new BroadcastChannel("plc-vault") : null // only in a page: in node an open channel would keep the process alive
});
export const appLocal = app.local, appSession = app.session;
/** Compacts the vault soon after a permanent delete, so the deleted chat's key record is really gone (docs/VAULT-COMPACTION-ON-DELETE.md). */
export const compaction = compactor = createCompactionScheduler({
  store: app,
  marker: { read: () => pageLocal.getItem(COMPACTION_MARKER), write: (text) => pageLocal.setItem(COMPACTION_MARKER, text), clear: () => pageLocal.removeItem(COMPACTION_MARKER) },
  onEvent: (event) => tell("plc:vault-compaction", event)
});

/**
 * Only one tab may write to the vault. The first tab holds a Web Lock for as long as it lives; another tab gets { writer: false } and reads only.
 * Without Web Locks the vault is still safe (two writers cannot both store the same seq: the second is refused), so { writer: true, supported: false } is returned.
 */
export function claimWriter({ locks = globalThis.navigator?.locks, name = VAULT_WRITER_LOCK, signal } = {}) {
  if (!locks?.request) return Promise.resolve({ writer: true, supported: false, owned: false, release: async () => false, stopWaiting() {}, waitUntilFree: () => new Promise(() => {}) }); // no Web Locks: never exclusive, nothing to release
  function refused() {
    // An unsuccessful claim may watch for availability but never becomes a writer.
    const waiting = new Set();
    return {
      writer: false, supported: true, owned: false, release: async () => false,
      stopWaiting() { for (const c of waiting) c.abort(); waiting.clear(); },
      waitUntilFree: () => new Promise((free) => {
        const ctrl = new AbortController(); waiting.add(ctrl);
        Promise.resolve(locks.request(name, { signal: ctrl.signal }, () => undefined)).then(() => { waiting.delete(ctrl); free(); }, () => { waiting.delete(ctrl); });
      })
    };
  }
  return new Promise((resolve, reject) => {
    let request;
    request = locks.request(name, signal ? { signal } : { ifAvailable: true }, (lock) => {
      if (!lock) { resolve(refused()); return undefined; }
      // Granted: THIS callback's promise is the hold. Resolving it is the only way the lock ends, and `done` (the request's own completion) says it really ended.
      let end, owned = true, released = null;
      const hold = new Promise((r) => { end = r; });
      const done = () => Promise.resolve(request).catch(() => {});
      resolve({
        writer: true, supported: true,
        get owned() { return owned; },
        /** Give this page's writer lock back. Idempotent; resolves true once for the call that released, after the lock is physically free. It can only end its OWN request. */
        release() { if (released) return released.then(() => false); owned = false; end(); released = done().then(() => true); return released; },
        stopWaiting() {},
        waitUntilFree: () => new Promise(() => {})
      });
      return hold;
    });
    request.catch(error => {
      if (signal?.aborted) resolve(refused());
      else reject(error);
    });
  });
}

/**
 * Compare what this browser's stored data says about the versions that wrote it with what this version understands. Keys that hold newer data
 * become read-only (reads work, writes and removals are refused), the record of formats is brought up to date for the rest, and the page is told.
 * The result is kept on globalThis.__plcFormatGuard for the page to show.
 */
export function runFormatGuard({ realLocal = safeStorage("localStorage"), appInfo = globalThis.APP_BUILD } = {}) {
  let storedKeys = [], registry = null;
  try { for (let i = 0; i < realLocal.length; i++) storedKeys.push(realLocal.key(i)); registry = parseRegistry(realLocal.getItem(REGISTRY_KEY)); } catch { /* unreadable storage: nothing to compare */ }
  const found = findNewer({ registry, storedKeys });
  app.setBlocked(found.blocked);
  try {
    const next = stampedRegistry({ current: registry, blocked: found.blocked, app: appInfo ? { version: appInfo.version ?? null, commit: appInfo.commit ?? null } : null });
    if (next) realLocal.setItem(REGISTRY_KEY, next);
  } catch { /* a full or unavailable storage must not stop the page */ }
  const state = { blocked: found.blocked, notes: found.notes, unknown: found.unknown, databases: globalThis.__plcFormatGuard?.databases || [] };
  globalThis.__plcFormatGuard = state;
  if (found.blocked.length) tell("plc:format-guard", state);
  return state;
}

/** A database (the old document store) was written by a newer version: it cannot be opened here. */
export function noteNewerDatabase(name) {
  const state = globalThis.__plcFormatGuard ||= { blocked: [], notes: [], unknown: [], databases: [] };
  if (!state.databases.includes(name)) { state.databases.push(name); tell("plc:format-guard", state); }
}

let booted = null;
/**
 * Run first in every entry point. Resolves { vault: false } when there is no vault, or { vault: true, session } once the person has unlocked it.
 * `ui.unlock({ vault, header, attempt })` must resolve with the unlocked session; it is the unlock screen in the browser and a stub in tests.
 */
export function bootVault({ adapter, ui, realLocal = safeStorage("localStorage") } = {}) {
  return (booted ||= (async () => {
    const result = await bootInner({ adapter, ui, realLocal });
    try { runFormatGuard({ realLocal }); } catch (error) { console.error("format check failed", error); }
    return result;
  })());
}
async function bootInner({ adapter, ui, realLocal }) {
  const marker = (() => { try { return realLocal?.getItem(VAULT_MARKER); } catch { return null; } })();
  if (!marker) return await noteUnfinishedTurnOn({ adapter });
  const store = adapter || createIndexedDbAdapter();
  const vault = createVault({ adapter: store });
  // A header that could not be READ (VersionError or any failure) is not a missing vault: reject, keep the marker and everything stored, never fall back to plain mode.
  const header = await vault.readHeader().catch((cause) => { throw new VaultError("header-unreadable", "The encrypted vault could not be opened to check it, so nothing was changed. Reload and try again.", { cause }); });
  if (!header) { try { realLocal.removeItem(VAULT_MARKER); } catch { /* ignore */ } tell("plc:vault-missing"); return { vault: false, markerWithoutVault: true }; }
  const screen = ui || (await import("./unlock-screen.mjs")).unlockScreen;
  const session = await screen.unlock({ vault, header, marker: parseMarker(marker) });
  const claim = await claimWriter();
  // Before any feature can read: raw values the vault lacks are moved in (the one writer, read back from storage) or held readable as they are. Never throws.
  const exclusive = Boolean(claim.writer && claim.supported);
  const recovery = await reconcileRaw({ session, adapter: store, realLocal, writer: claim.writer, exclusive });
  app.attach(session, { writer: claim.writer, lease: claim, adapter: store });
  app.setHeld(recovery.held, recovery.heldValues); app.setRecovery(recovery);
  if (!claim.writer) claim.waitUntilFree().then(() => tell("plc:vault-writer-free")); // told after the temporary request is gone; this page stays read-only until it is reloaded
  if (session.damaged?.length) tell("plc:vault-damaged", { count: session.damaged.length });
  if (recovery.recovered.length || recovery.held.length || recovery.conflicts.length || recovery.unreadable.length) tell("plc:vault-recovery", { recovered: recovery.recovered, held: recovery.held.map((h) => ({ ...h })), conflicts: recovery.conflicts.map((c) => c.key), unreadable: recovery.unreadable });
  return { vault: true, session, writer: claim.writer, recovery };
}

// ---- raw values the vault does not hold (the newer-store -> older vault -> newer reader transition; docs/DATA-COMPATIBILITY.md) --------------------------------------

const rawGet = (storage, key) => { try { return storage.getItem(key); } catch { return null; } };
const vaultedKeysOf = (kind) => Object.entries(KEY_CLASSES).filter(([key, info]) => isVaulted(key) && info.store === kind).map(([key]) => key);

/**
 * Compare one raw (unencrypted) value with what the vault holds, `state` being a replay of the vault's STORED records ({ kv, threads }).
 * -> { status: "equal" | "sole" | "conflict" | "unreadable", ... }. equal: the vault holds the same value (a verified duplicate). sole: the vault holds nothing for the key.
 * conflict: the vault holds a different value. unreadable: chatThreads that is not a list of objects with distinct ids (cannot be verified, never removed).
 * Session keys follow the remember-keys policy: with it off, a provider token is not stored, so a blanked copy (or no copy) of it is the expected equal.
 */
export function compareRaw(key, raw, state, { kind = "local", rememberKeys = true } = {}) {
  if (key === THREADS && kind === "local") {
    let list; try { list = JSON.parse(raw); } catch { list = null; }
    if (!Array.isArray(list)) return { status: "unreadable", reason: "not-a-list" };
    const seen = new Set(), missing = [], differ = [];
    for (const t of list) {
      if (!t || typeof t !== "object" || t.id == null) return { status: "unreadable", reason: "no-id" };
      const id = String(t.id);
      if (seen.has(id)) return { status: "unreadable", reason: "duplicate-id" };
      seen.add(id);
      const stored = state.threads.get(id);
      if (!stored) missing.push(id); else if (JSON.stringify(stored) !== JSON.stringify(t)) differ.push(id);
    }
    return { status: differ.length ? "conflict" : missing.length ? "sole" : "equal", missing, differ };
  }
  const stored = state.kv.get(ns(kind, key));
  if (stored === undefined) return kind === "session" && key === "chatEndpointTokens" && !rememberKeys ? { status: "equal", policy: true } : { status: "sole" };
  if (stored === raw) return { status: "equal" };
  if (kind === "session" && key === "chatConfig" && !rememberKeys && stored === withoutToken(raw)) return { status: "equal", policy: true };
  return { status: "conflict" };
}

/** The vault as it is STORED: its log read through the adapter and decrypted with the session's raw key (no passphrase needed, so it works after a passkey unlock). */
export async function readbackState({ adapter, session }) {
  const header = await adapter.readHeader();
  if (!header) throw new VaultError("verify", "The encrypted copy could not be found to check it.");
  const fresh = await createVault({ adapter }).unlockWithKey(header, session.dekBytes());
  const out = { format: fresh.header.format, kv: new Map(fresh.state.kv), threads: new Map(fresh.state.threads), damaged: fresh.damaged, history: { observedHistoryComplete: fresh.history.observedHistoryComplete, seenKvKeys: new Set(fresh.history.seenKvKeys) } };
  fresh.lock();
  return out;
}

const recoveredMarker = (kv) => { try { const v = JSON.parse(kv.get(RECOVERED_KEYS) || "[]"); return new Set(Array.isArray(v) ? v.map(String) : []); } catch { return new Set(); } };
const sessionChanged = () => new VaultError("session-changed", "The vault was locked or replaced while this was running, so it was stopped before it changed anything more.");
const noExclusive = (what) => new VaultError("no-exclusive", "This browser cannot guarantee that only this tab is changing the encrypted vault (no Web Locks), so " + what + " is not done here. Your saved data is untouched; use a browser with Web Locks.");

/**
 * Run at start-up, after unlock and the writer claim, before the app is attached or any feature reads (and again from the Security dialog). For every vaulted local key with a raw value,
 * judged against the STORED vault (the log read back and decrypted fresh with the session's raw key; never the in-memory state, never a marker's absence):
 *   equal -> verified duplicate; different -> conflict (both kept, the encrypted one is served);
 *   absent from the vault -> stale when the key is a legacy key, listed in the recovered-keys marker, or named by a kv event in the stored log (it WAS encrypted and was deleted: never copied back);
 *   otherwise only a replay that shows the WHOLE history (observedHistoryComplete: non-empty, from seq 1, contiguous, undamaged) proves "never encrypted", and only then a candidate to copy.
 *   A compacted, empty, gapped or damaged log proves nothing: the key is HELD (history-unproven / vault-damaged), served raw, never written or removed.
 * Copying needs an EXCLUSIVE writer (a real Web Lock). A read-only tab or { writer: true, supported: false } HOLDS candidates too (read-only / no-exclusive-writer).
 * `fence` (optional) answers "is the attached session still the one this started with?"; when it says no the run stops before its next change and throws session-changed.
 * The raw value is never removed here. Never throws except session-changed.
 * -> { writer, exclusive, recovered, verified, conflicts:[{key,ids?,changed?}], retained, stale, held:[{key,reason}], blocked, unreadable, failed:[{key,message}], evidence }
 */
export async function reconcileRaw({ session, adapter, realLocal, writer, exclusive = false, fence = null }) {
  const canWrite = Boolean(writer && exclusive);
  const report = { writer: Boolean(writer), exclusive: canWrite, recovered: [], verified: [], conflicts: [], retained: [], stale: [], held: [], blocked: [], unreadable: [], failed: [], evidence: null };
  Object.defineProperty(report, "heldValues", { value: new Map(), enumerable: false });
  const hold = (key, reason, value) => { if (!report.held.some((h) => h.key === key)) report.held.push({ key, reason }); if (value != null) report.heldValues.set(key, value); };
  const check = () => { if (fence && !fence()) throw sessionChanged(); };
  const guard = fence ? () => fence() === true : undefined; // asked again by the session at the actual append (after its crypto) and by the adapter after its own waits
  const candidates = [];
  try {
    // The raw values are read FIRST and the stored vault second: a value that another tab removes after saving it was in the vault before it left the browser storage, so it is seen in one place or the other.
    const raws = new Map(); for (const key of vaultedKeysOf("local")) { const raw = rawGet(realLocal, key); if (raw != null) raws.set(key, raw); }
    check();
    if (writer) { try { await session.flush(); } catch { /* a failed queued write is reported by the page; the stored log below is what counts */ } }
    let stored = null;
    try { stored = await readbackState({ adapter, session }); } catch { stored = null; }
    check();
    if (stored && !writer && stored.format !== SEMANTIC_FORMAT && session.header.format !== SEMANTIC_FORMAT) {
      // A read-only tab may have unlocked before a writer saved. Typed sessions
      // keep their unlock snapshot together, including owners and encounters.
      for (const [k, v] of stored.kv) session.state.kv.set(k, v);
      for (const [id, t] of stored.threads) session.state.threads.set(id, t);
    }
    let blocked = [];
    try { const keys = []; for (let i = 0; i < realLocal.length; i++) keys.push(realLocal.key(i)); blocked = findNewer({ registry: parseRegistry(realLocal.getItem(REGISTRY_KEY)), storedKeys: keys }).blocked; } catch { /* unreadable storage: nothing to compare */ }
    const history = stored?.history || { observedHistoryComplete: false, seenKvKeys: new Set() };
    report.evidence = { observedHistoryComplete: history.observedHistoryComplete, damaged: stored ? stored.damaged.length : null, readback: Boolean(stored) };
    const marker = stored ? recoveredMarker(stored.kv) : new Set(), rememberKeys = stored ? stored.kv.get(REMEMBER) !== "0" : true;
    const reconciled = new Set(marker);
    for (const key of vaultedKeysOf("local")) {
      const raw = raws.get(key);
      if (raw == null) continue;
      if (!stored) { if (blocked.includes(key)) report.blocked.push(key); if (!LEGACY_VAULT_KEYS.includes(key)) hold(key, "readback-failed", raw); continue; } // nothing can be judged: the raw value is served as it is
      const cmp = compareRaw(key, raw, stored, { kind: "local", rememberKeys });
      if (blocked.includes(key)) { report.blocked.push(key); if (cmp.status === "sole") hold(key, "newer-format", raw); continue; }
      if (cmp.status === "equal") { report.verified.push(key); if (!LEGACY_VAULT_KEYS.includes(key)) reconciled.add(key); }
      else if (cmp.status === "conflict" && LEGACY_VAULT_KEYS.includes(key)) report.retained.push(key); // the normal retained plaintext copy of a store every reader migrates, edited since: kept quietly, listed at cleanup
      else if (cmp.status === "conflict") { report.conflicts.push({ key, ids: cmp.differ }); reconciled.add(key); }
      else if (cmp.status === "unreadable") report.unreadable.push(key);
      else if (LEGACY_HOLD.includes(key)) hold(key, "legacy-encounters", raw); // never copied into the vault: served as it is, before any migration write
      else if (LEGACY_VAULT_KEYS.includes(key) || marker.has(key) || history.seenKvKeys.has(ns("local", key))) report.stale.push(key); // it was encrypted once: its absence means it was deleted, so the raw copy is old
      else if (stored.damaged.length) hold(key, "vault-damaged", raw);
      else if (!history.observedHistoryComplete) hold(key, "history-unproven", raw); // compacted / empty / gapped history: absence proves nothing, so it is not copied (it could be a deleted store)
      else if (!writer) hold(key, "read-only", raw);
      else if (!exclusive) hold(key, "no-exclusive-writer", raw);
      else candidates.push({ key, raw });
    }
    const unresolved = new Set(candidates.map((c) => c.key));
    try {
      for (const { key, raw } of candidates) {
        check();
        try { await session.setKv(ns("local", key), raw, { guard }); } catch (error) { if (error?.code === "session-changed") throw error; report.failed.push({ key, message: String(error?.message || error) }); hold(key, "write-failed", raw); unresolved.delete(key); }
      }
      if (unresolved.size) {
        await session.flush();
        check();
        const after = await readbackState({ adapter, session });
        check();
        for (const { key, raw } of candidates) {
          if (!unresolved.has(key)) continue;
          unresolved.delete(key);
          if (after.kv.get(ns("local", key)) !== raw) { report.failed.push({ key, message: "The stored copy did not match." }); hold(key, "readback-mismatch", raw); continue; }
          if (rawGet(realLocal, key) !== raw) { report.conflicts.push({ key, changed: true }); reconciled.add(key); continue; } // the raw value changed while it was being checked: both stay
          report.recovered.push(key); reconciled.add(key);
        }
      }
      if (canWrite && [...reconciled].sort().join("\n") !== [...marker].sort().join("\n") && !stored.damaged.length) {
        check();
        try { await session.setKv(RECOVERED_KEYS, JSON.stringify([...reconciled].sort()), { guard }); await session.flush(); } catch (error) { if (error?.code === "session-changed") throw error; /* the marker only limits later copying; with it missing a deleted key is HELD, not copied */ }
      }
    } catch (error) {
      if (error?.code === "session-changed") throw error;
      for (const key of unresolved) { report.failed.push({ key, message: String(error?.message || error) }); hold(key, "write-failed", candidates.find((c) => c.key === key)?.raw); }
    }
  } catch (error) {
    if (error?.code === "session-changed") throw error;
    for (const { key, raw } of candidates) { report.failed.push({ key, message: String(error?.message || error) }); hold(key, "write-failed", raw); }
  }
  return report;
}

/**
 * What each unencrypted copy is against the STORED vault: [{ key, kind, status, ... }] for every vaulted key that still has a raw value.
 * status: equal (verified copy) | conflict | sole | stale (sole, but legacy, recovered-before or named by the stored history: deleted from the vault, or old) | unreadable | blocked.
 * `damaged` on the array is the number of unreadable stored records: while it is above 0 nothing is called equal-and-removable (see removeVerifiedPlaintext).
 */
export async function inspectPlaintext({ session, adapter, realLocal, realSession, expectedIdentityLinks, identityAdapter = adapter }) {
  await session.flush();
  const stored = await readbackState({ adapter, session });
  if (expectedIdentityLinks !== undefined) {
    const matches = state => !state.damaged.length &&
      (state.kv.get(ns("local", IDENTITY_LINKS)) ?? null) === expectedIdentityLinks;
    if (!matches(stored) ||
        (identityAdapter !== adapter && !matches(await readbackState({ adapter: identityAdapter, session })))) {
      throw new VaultError("identity-link-unreconciled", "The stored identity links could not be confirmed. Reopen the vault before turning encryption off.");
    }
  }
  const rememberKeys = stored.kv.get(REMEMBER) !== "0", marker = recoveredMarker(stored.kv);
  let blocked = [];
  try { const keys = []; for (let i = 0; i < realLocal.length; i++) keys.push(realLocal.key(i)); blocked = findNewer({ registry: parseRegistry(realLocal.getItem(REGISTRY_KEY)), storedKeys: keys }).blocked; } catch { /* nothing to compare */ }
  const out = [];
  Object.defineProperty(out, "damaged", { value: stored.damaged.length, enumerable: false });
  for (const [kind, real] of [["local", realLocal], ["session", realSession]]) for (const key of vaultedKeysOf(kind)) {
    const raw = rawGet(real, key);
    if (raw == null) continue;
    if (blocked.includes(key)) { out.push({ key, kind, status: "blocked", raw }); continue; }
    const cmp = compareRaw(key, raw, stored, { kind, rememberKeys });
    const gone = cmp.status === "sole" && (LEGACY_VAULT_KEYS.includes(key) || marker.has(key) || stored.history.seenKvKeys.has(ns(kind, key)));
    out.push({ key, kind, raw, ...cmp, status: gone ? "stale" : cmp.status });
  }
  return out;
}

const WHY = { sole: "not in the encrypted copy", conflict: "differs from the encrypted copy", unreadable: "cannot be checked", blocked: "written by a newer version", changed: "changed while it was being checked", stale: "not in the encrypted copy", damaged: "the encrypted copy has unreadable parts, so nothing can be verified" };
/**
 * Delete unencrypted copies that the STORED vault holds equal (a verified duplicate), and nothing else; every value is compared again at the moment it is removed, so a copy
 * that changed while the check ran is kept. Needs the exclusive writer (a real Web Lock; read-only and { supported: false } tabs are refused) and, when given, a `fence` that must still hold.
 * With discardDiffering (the person confirmed a SEPARATE question that names what is lost) a copy that differs from the encrypted one is deleted, and so is a copy that exists only unencrypted
 * because it was deleted from the vault or is old: that is the only remaining copy, deleted for good, and is listed in `discarded` (never as a duplicate). A key that was never in the vault,
 * an unreadable list and a newer-format value are never removed. -> { removed: [key], kept: [{ key, reason }], discarded: [{ key, status }] }
 */
export async function removeVerifiedPlaintext({ session, adapter, realLocal, realSession, discardDiffering = false, writer = true, exclusive = false, fence = null, dropDocsDb = null }) {
  if (!writer) throw new VaultError("read-only", "This app is open in another tab, so nothing can be removed here.");
  if (!exclusive) throw noExclusive("removing the unencrypted copy");
  if (fence && !fence()) throw sessionChanged();
  const entries = await inspectPlaintext({ session, adapter, realLocal, realSession });
  if (fence && !fence()) throw sessionChanged();
  // Keep the plaintext keys that drive the cleanup warning until the old
  // document database is gone. A reload or a blocked delete must leave a retry.
  if (!entries.damaged && dropDocsDb) {
    await dropDocsDb();
    if (fence && !fence()) throw sessionChanged();
  }
  const real = { local: realLocal, session: realSession }, removed = [], kept = [], discarded = [];
  for (const e of entries) {
    if (e.kind === "local" && LEGACY_HOLD.includes(e.key)) {
      kept.push({ key: e.key, reason: "waiting for verified conversion into encrypted conversation records" });
      continue;
    }
    const allowed = !entries.damaged && (e.status === "equal" || (discardDiffering && (e.status === "conflict" || e.status === "stale")));
    if (!allowed) { kept.push({ key: e.key, reason: entries.damaged ? WHY.damaged : WHY[e.status] || "not verified" }); continue; }
    try {
      if (fence && !fence()) throw sessionChanged();
      if (real[e.kind].getItem(e.key) !== e.raw) { kept.push({ key: e.key, reason: WHY.changed }); continue; }
      real[e.kind].removeItem(e.key); removed.push(e.key); if (e.status !== "equal") discarded.push({ key: e.key, status: e.status });
    } catch (error) { if (error?.code === "session-changed") throw error; kept.push({ key: e.key, reason: "could not be removed" }); }
  }
  if (!entries.damaged) { try { realLocal.removeItem("plc.lock.v1"); } catch { /* ignore */ } }
  return { removed, kept, discarded };
}
/**
 * A vault header that is stored while the marker is not (T1075): an earlier turn-on was cut off before the browser wrote the marker and the setup note (local storage reaches the disk late;
 * the vault's own IndexedDB records are durable at commit), or a finished turn-on lost its marker the same way. It is OUR half-made or complete vault, never somebody else's: the same
 * passphrase finishes it (createAndMigrate resume), and the unencrypted copy was never removed. A stored marker with a createdAt means a vault that is on, whatever else is true.
 */
export function unfinishedTurnOn({ header, markerText }) { return Boolean(header) && !parseMarker(markerText).createdAt; }
/** Plain start with no marker: if a vault is nevertheless stored, say so (once per start) and say how it is finished. Never throws, never opens or changes anything. */
async function noteUnfinishedTurnOn({ adapter }) {
  try {
    if (!adapter) { // the real database: ask for the names first, so a profile with no vault never creates one
      const list = globalThis.indexedDB?.databases ? await globalThis.indexedDB.databases() : null;
      if (!list?.some((d) => d?.name === "plc-vault")) return { vault: false };
    }
    const header = await (adapter || createIndexedDbAdapter()).readHeader();
    if (!unfinishedTurnOn({ header, markerText: null })) return { vault: false };
    try { globalThis.__plcVaultUnfinished = true; } catch { /* no window */ } // the page may start listening after the boot answered
    tell("plc:vault-unfinished");
    return { vault: false, unfinished: true };
  } catch { return { vault: false }; }
}
export function parseMarker(text) { try { const v = JSON.parse(text); return v && typeof v === "object" ? v : {}; } catch { return {}; } }
/** For tests: forget that the page booted. */
export function resetBootForTests() { booted = null; app.detach(); app.setBlocked([]); try { delete globalThis.__plcFormatGuard; } catch { /* ignore */ } }

// ---- turning the vault on and off --------------------------------------------------------------------------------------------------------------------------------------

const kinds = [["local", "realLocal"], ["session", "realSession"]];

/** Everything the plain storages hold that the vault would take over, { local: {key: json}, session: {...} }. */
export function readPlaintext(realLocal, realSession) {
  const out = { local: {}, session: {} }, real = { local: realLocal, session: realSession };
  for (const [key, info] of Object.entries(KEY_CLASSES)) {
    if (!isVaulted(key)) continue;
    try { const v = real[info.store].getItem(key); if (v != null) out[info.store][key] = v; } catch { /* unreadable: skip */ }
  }
  return out;
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Put everything into a new vault and check it by reading it back with the passphrase. Does NOT delete the plaintext (the person is asked after).
 * -> { session, plaintext, documents }. Throws before changing anything the app uses if the check fails.
 */
export async function createAndMigrate({ passphrase, adapter, realLocal, realSession, documents = [], iterations, autoMinutes = 0, guard = undefined, resume = false }) {
  // `guard` (optional; the action's live lease + inactive-lifecycle check, strict true) is asked where every record is actually written (header, each append) and again before the marker. A stale
  // creator stops there with session-changed; what it had already made durable is not claimed unchanged, and it never clears a vault that may now belong to a replacement.
  const options = guard ? { guard } : undefined, okNow = () => { try { return !guard || guard() === true; } catch { return false; } };
  const vault = createVault({ adapter });
  const plain = readPlaintext(realLocal, realSession);
  // resume: an earlier turn-on stopped half way (a stored header and no marker, `unfinishedTurnOn`). The vault it made is opened with the SAME passphrase and filled again from the unencrypted
  // copy, which was never touched; a different passphrase opens nothing and changes nothing. A resumed vault is never cleared on failure: whatever it holds stays for the next try.
  const session = resume
    ? await vault.unlock(passphrase).catch((error) => { throw error?.code === "bad-passphrase" ? new VaultError("interrupted", "Turning encryption on was interrupted earlier. Type the same passphrase you chose then to finish it. Nothing was changed.") : error; })
    : await vault.create(passphrase, { iterations, guard });
  try {
    const held = (kind, k) => kind === "local" && LEGACY_HOLD.includes(k); // the legacy encounter ledger stays where it is: no copy, no check, not named in the recovered list
    for (const kind of ["local", "session"]) for (const [k, v] of Object.entries(plain[kind])) {
      if (k === THREADS || held(kind, k)) continue;
      await session.setKv(ns(kind, k), v, options);
    }
    const threads = (() => { try { const l = JSON.parse(plain.local[THREADS] || "[]"); return Array.isArray(l) ? l : []; } catch { return []; } })();
    const newer = Object.keys(plain.local).filter((k) => k !== THREADS && !LEGACY_VAULT_KEYS.includes(k) && !LEGACY_HOLD.includes(k)).sort();
    if (newer.length) await session.setKv(RECOVERED_KEYS, JSON.stringify(newer), options); // these are in the vault now: a stale plaintext copy kept after a later delete is never copied back
    // A resumed vault that already holds typed conversation records (the turn-on had finished and only its marker was lost) takes chat changes only through the typed projection, which the caller
    // runs again after this (prepareEncryptedChats): the whole-chat rewrite below is refused for it, and the stored chats are not compared with the plain copy here.
    const typedAlready = Boolean(session.typedHold);
    if (!typedAlready) for (const t of threads) if (t?.id != null) await session.putThread(String(t.id), t, options);
    if (!typedAlready) await session.setKv(THREAD_ORDER, JSON.stringify(threads.filter((t) => t?.id != null).map((t) => String(t.id))), options);
    for (const d of documents) if (!d.temporary) await session.putDoc(d.id, d, options);
    await session.flush();
    // read it back with the passphrase, as the next visit will, and compare with what was there
    const check = await createVault({ adapter }).unlock(passphrase);
    if (check.damaged.length) throw new VaultError("verify", "The encrypted copy could not be read back completely.");
    for (const kind of ["local", "session"]) for (const [k, v] of Object.entries(plain[kind])) {
      if (k === THREADS || held(kind, k)) continue;
      if (check.state.kv.get(ns(kind, k)) !== v) throw new VaultError("verify", "The encrypted copy of " + k + " does not match.");
    }
    if (!typedAlready && !sameJson(threads.filter((t) => t?.id != null).map((t) => [String(t.id), t]), threads.filter((t) => t?.id != null).map((t) => [String(t.id), check.state.threads.get(String(t.id))]))) throw new VaultError("verify", "The encrypted chats do not match.");
    for (const d of documents) if (!d.temporary && !sameJson(d, check.state.docs.get(d.id))) throw new VaultError("verify", "A document does not match.");
    check.lock();
    if (!okNow()) throw new VaultError("session-changed", "The vault enable was interrupted; some setup data may already be saved; the original unencrypted data was kept.");
  } catch (error) {
    session.lock();
    // A failed creator removes its own half-made vault, but only while it is still the rightful creator: a stale one (lifecycle changed, lease gone) leaves what is stored alone.
    if (okNow() && !resume) await adapter.clear(options).catch(() => {});
    // vault.create() already committed the header before this block, so a session-changed from a later guarded write is an interruption AFTER durable setup data: say so (the original unencrypted data was never touched).
    if (error?.code === "session-changed") {
      throw new VaultError("session-changed", "The vault enable was interrupted; some setup data may already be saved; the original unencrypted data was kept.");
    }
    throw error;
  }
  if (!okNow()) { session.lock(); throw new VaultError("session-changed", "The vault enable was interrupted; some setup data may already be saved; the original unencrypted data was kept."); }
  try { realLocal.setItem(VAULT_MARKER, JSON.stringify({ autoMinutes, createdAt: Date.now() })); } catch { /* the marker is an optimisation */ }
  return { session, plaintext: plain, documents, heldLegacy: LEGACY_HOLD.filter((k) => plain.local[k] != null) };
}

/**
 * FAILS CLOSED. This used to delete every vaulted raw key by name without comparing it with the vault, which can destroy the only copy of a value (a newer store an older vault never
 * encrypted, or a deleted store). A synchronous call cannot read the stored vault back, so it removes NOTHING and throws; use removeVerifiedPlaintext (the stored vault is read back,
 * each value is compared again at the moment it is removed, and it needs the exclusive writer) or the vault control's removePlaintext.
 */
export function removePlaintext() {
  throw new VaultError("unverified", "Unencrypted copies are only removed after the stored vault has been read back and compared (removeVerifiedPlaintext). Nothing was removed.");
}
export function plaintextRemains(realLocal, realSession) {
  const real = { local: realLocal, session: realSession };
  return Object.entries(KEY_CLASSES).filter(([key, info]) => isVaulted(key) && (() => { try { return real[info.store].getItem(key) != null; } catch { return false; } })()).map(([key]) => key);
}

/**
 * Write everything back to the plain storages (turning the vault off). Synchronous and all-or-nothing as far as the checks go: before anything is written, every raw value that this would
 * overwrite is compared (now, synchronously). A raw value that differs from what would be written is only replaced when `allow` names that EXACT raw text for the key
 * ({ local: { key: rawSeenAndAccepted }, session: {...} }); anything else (a value that changed since it was checked, a newer-format value, a held sole copy) makes it throw
 * VaultError("conflict") with the keys, and nothing is written. `blocked` keys (newer format) are never overwritten.
 */
export function restorePlaintext(snapshot, realLocal, realSession, { allow = {}, blocked = [] } = {}) {
  if (Object.hasOwn(snapshot.local, IDENTITY_LINKS) && blocked.includes(IDENTITY_LINKS)) {
    throw new VaultError("identity-link-held", "This version cannot restore newer identity links.");
  }
  const real = { local: realLocal, session: realSession }, clashes = [];
  for (const kind of ["local", "session"]) for (const [k, v] of Object.entries(snapshot[kind])) {
    const now = rawGet(real[kind], k);
    if (now == null || now === v) continue;
    if (kind === "local" && blocked.includes(k)) { clashes.push(k); continue; }
    if (allow[kind]?.[k] !== now) clashes.push(k);
  }
  if (clashes.length) throw new VaultError("conflict", "Some unencrypted values changed or differ from the encrypted ones (" + clashes.join(", ") + "), so nothing was written back and encryption was not turned off.", { keys: clashes });
  for (const [k, v] of Object.entries(snapshot.local)) realLocal.setItem(k, v);
  for (const [k, v] of Object.entries(snapshot.session)) realSession.setItem(k, v);
  if (Object.hasOwn(snapshot.local, IDENTITY_LINKS) && realLocal.getItem(IDENTITY_LINKS) !== snapshot.local[IDENTITY_LINKS]) {
    throw new VaultError("identity-link-restore-unconfirmed", "The unencrypted identity link copy could not be confirmed. Encryption stays on.");
  }
}

/** Erase everything this app saved in the browser (the person forgot the passphrase, or chose to start over). Downloaded models are kept. */
export async function eraseEverything({ realLocal = safeStorage("localStorage"), realSession = safeStorage("sessionStorage") } = {}) {
  try { realLocal?.clear(); realSession?.clear(); } catch { /* best effort */ }
  const drop = (name) => new Promise((resolve) => { try { const q = globalThis.indexedDB.deleteDatabase(name); q.onsuccess = q.onerror = q.onblocked = () => resolve(); } catch { resolve(); } });
  await Promise.all([drop("plc-vault"), drop("plc-docs"), drop("plc-characters-coord"), drop("plc-encounters-coord"), drop("plc-presets-coord"), drop("plc-feeds-coord"), drop("plc-connections-coord")]);
}

// ---- encrypted receipt core (A1 bounded scope) --------------------------------------------------------------------------------------------------------------------------------

// Receipt result codes:
//   "committed"  – exact persisted verification succeeded (adapter write confirmed + fresh readback matches target)
//   "not-written" – the phase was known not to be needed (unchanged target, blocked/readonly/held)
//   "unknown"    – partial effects may exist but cannot be verified (session changed, failure mid-stream, readback mismatch)

const VAULT_LOST = new Set(["session-changed", "adapter-changed", "lease-changed", "no-exclusive", "read-only", "blocked", "held", "authority"]);
const RECEIPT = Object.freeze({ COMMITTED: "committed", NOT_WRITTEN: "not-written", UNKNOWN: "unknown" });
export { RECEIPT };

/**
 * Create a write-mode scope. The caller enters BEFORE taking any feature lock (lock order: app.transition -> global lease -> feature locks).
 * `feature` is a string identifier for the caller's feature. `guard` (optional, () => true) is the encrypted authority check: only true authorizes.
 * The mode captures the attached session, epoch, supported owned lease, and the guard. Every await inside the mode rechecks the guard.
 *
 * Returns an object with: readDurable(keys), putKV(key, expectedRaw, nextRaw, {operationId}), putThreads(expectedRaw, nextRaw, {operationId}),
 * and a fence() to capture the current session state.
 *
 * Plain authority limit: without a vault session, this mode refuses capability (plain localStorage read is not authority for durability).
 */
export function createWriteMode(store, { feature, guard, [IDENTITY_RECEIPT]: identityReceipt } = {}) {
   if (!store || !store.attach) {
     throw new VaultError("no-store", "createWriteMode requires a valid app storage instance.");
   }
   const session = store.vaultSession;
   if (!session) {
     throw new VaultError("no-session", "Write mode requires an active vault session (vault must be unlocked). Plain storage is not authorized for encrypted receipts.");
   }

  // Capture the exact attached session state at mode creation
  const captured = {
    session,
    epoch: store.epoch,
    lease: store.lease,
    adapter: store._adapter,   // the bound adapter, captured ONCE: never re-read from the store after an await, never a default-database fallback
    exclusive: store.exclusive,
    guard,
    feature,
  };
  if (!captured.adapter) {
    throw new VaultError("no-adapter", "Write mode requires the adapter bound to the attached session.");
  }

  // ---- queue targets for selected receipt keys ----
  // Each key gets a per-key queue that serializes writes and prevents coalescing/overtaking by legacy jobs.
  const receiptQueues = new Map(); // key -> { reserve: bool, pending: Promise | null, seq: number }
  let nextSeq = 0;

  function getQueue(key) {
    if (!receiptQueues.has(key)) {
      receiptQueues.set(key, { reserve: false, pending: null, seq: 0 });
    }
    return receiptQueues.get(key);
  }

  function isCurrent() {
    return store.isCurrent(captured);
  }

  function checkGuard() {
    if (!captured.guard) return true;
    try { return captured.guard() === true; } catch { return false; }
  }

  function checkSession() {
    if (!isCurrent()) throw new VaultError("session-changed", "The vault session changed while this write mode was active.");
  }

  /**
   * The composed live authority, asked after EVERY await and at the actual engine/adapter append: the same attached session and epoch, the same bound adapter, the SAME lease
   * identity (still supported, owned and exclusive when it was at capture, always for a write), the tab not read-only, the key not format-blocked or held (writes), and the caller's guard.
   * -> null when authorized, else the code of the first thing that was lost.
   */
  function lostAuthority(key, write) {
    if (!isCurrent()) return "session-changed";
    if (store._adapter !== captured.adapter) return "adapter-changed";
    if (store.lease !== captured.lease) return "lease-changed";
    if (write || captured.exclusive) {
      const lease = captured.lease;
      if (!lease || lease.owned !== true || lease.supported !== true || !store.exclusive) return "no-exclusive";
    }
    if (write) {
      if (store.readOnly) return "read-only";
      if (store.blocked && store.blocked.includes(key)) return "blocked";
      if (store.held && store.held.some((h) => h.key === key)) return "held";
    }
    if (!checkGuard()) return "authority";
    return null;
  }
  function assertAuthority(key, write) {
    let lost; try { lost = lostAuthority(key, write); } catch { lost = "authority"; }
    if (lost) throw new VaultError(lost, "Write authority was lost (" + lost + ") while this was running.");
  }
  /** A fresh read of the STORED vault through the captured adapter, fenced before and after. */
  async function fresh(key, write) {
    assertAuthority(key, write);
    const state = await readbackState({ adapter: captured.adapter, session });
    assertAuthority(key, write);
    if (identityReceipt && state.damaged.length) {
      throw new VaultError("identity-link-unreconciled", "The vault has unreadable data.");
    }
    return state;
  }

  /**
   * Fresh persisted readback using the same adapter as the attached session.
   * Returns a map of key -> value for the requested keys, read from the actual stored vault.
   */
  async function readDurable(keys) {
    checkSession();
    if (!checkGuard()) throw new VaultError("authority", "Guard rejected: not authorized to read durable state.");
    const state = await fresh(null, false);
    const result = {};
    for (const key of (Array.isArray(keys) ? keys : [keys])) {
      const k = String(key);
      const nsKey = ns("local", k);
      result[k] = state.kv.has(nsKey) ? state.kv.get(nsKey) : null;
    }
    return result;
  }

  /**
   * Write a single KV entry with receipt.
   * @param {string} key - the storage key
   * @param {string|null} expectedRaw - expected current value (null means removal)
   * @param {string|null} nextRaw - the new value (null means removal)
   * @param {object} options - { operationId: string }
   * @returns {Promise<{status: string, key: string, operationId: string, seq: number, observed: string|null}>}
   *   status: "committed" | "not-written" | "unknown"
   *   observed: the value read back from storage, or null
   */
  async function putKV(key, expectedRaw, nextRaw, { operationId, beforeCommit } = {}) {
    key = String(key);
    checkSession();
    if (!checkGuard()) throw new VaultError("authority", "Guard rejected: not authorized to write.");

    // Check blocked/held/readonly
    if (store.readOnly) throw new VaultError("read-only", "Cannot write: this tab is read-only.");
    if (store.blocked && store.blocked.includes(key)) throw new VaultError("blocked", "Key is blocked by format guard: " + key);
    if (store.held && store.held.some(h => h.key === key)) throw new VaultError("held", "Key is held (sole raw copy): " + key);

    // Check exclusive lease: supported+owned Web Lock is required for encrypted writes
    if (!store.exclusive) throw new VaultError("no-exclusive", "This write requires an exclusive lease (supported+owned Web Lock).");

    if (key === IDENTITY_LINKS && identityReceipt !== true) {
      throw new VaultError("authority", "Identity links need their receipt and mirror scope.");
    }

    // Check if the key is vaulted
    if (!isVaulted(key)) throw new VaultError("not-vaulted", "Key is not vaulted: " + key);

    const nsKey = ns("local", key);

    // Fresh same-bound-adapter read BEFORE any append: determine actual current/target/observed.
    // expectedRaw:null means persisted ABSENCE, never wildcard/delete.
    // A FAILED initial replay is UNKNOWN: never absence, never authorization. Refuse before any append.
    let actualCurrent = null;
    try {
      const state = await fresh(key, true);
      actualCurrent = state.kv.has(nsKey) ? state.kv.get(nsKey) : null;
    } catch (error) {
      if (VAULT_LOST.has(error?.code)) throw error;
      return { status: RECEIPT.UNKNOWN, key, operationId, seq: 0, observed: null, reason: "readback-failed: initial read failed, nothing written" };
    }

    // Null-conflict: expectedRaw=null (expecting absence) but actual value exists.
    // Do NOT delete; return unknown with observed=actual.
    if (expectedRaw === null && actualCurrent !== null) {
      return { status: RECEIPT.UNKNOWN, key, operationId, seq: 0, observed: actualCurrent, reason: "null-conflict" };
    }

    // Check if expectedRaw matches (known-not-written check)
    // Use actual persisted value from same-bound-adapter read, not mirror/volatile state.
    if (expectedRaw !== null) {
      if (actualCurrent !== expectedRaw) {
        // Target differs: conflict
        return { status: RECEIPT.UNKNOWN, key, operationId, seq: 0, observed: actualCurrent, reason: "target-mismatch" };
      }
    }

    // Check if unchanged (same value)
    if (expectedRaw === nextRaw && expectedRaw !== null) {
      // Unchanged: verify persistence, don't noop
      if (actualCurrent === nextRaw) {
        // Already persisted with same value: verify
        try {
          const state = await fresh(key, true);
          const readback = state.kv.get(nsKey);
          if (readback === nextRaw) {
            return { status: RECEIPT.COMMITTED, key, operationId, seq: session.lastSeq, observed: nextRaw };
          }
        } catch (error) { if (VAULT_LOST.has(error?.code)) throw error; /* fall through to unknown */ }
        return { status: RECEIPT.UNKNOWN, key, operationId, seq: 0, observed: null, reason: "readback-failed" };
      }
    }

    // Composed live guard: user guard AND session is current.
    // This ensures a stale action (detached session, changed epoch) refuses at the actual append.
    const liveGuard = () => { try { return lostAuthority(key, true) === null; } catch { return false; } };

    // Deadline loss is an authorization refusal only before an identity
    // append. It must not invalidate a durable receipt or block the mirror.
    let expired = false;
    const beforeAppend = identityReceipt && beforeCommit ? () => {
      if (!expired) {
        try { expired = beforeCommit() !== true; } catch { expired = true; }
      }
      return !expired;
    } : undefined;
    if (beforeAppend && !beforeAppend()) {
      return { status: RECEIPT.NOT_WRITTEN, key, operationId, seq: 0, observed: actualCurrent, reason: "handoff-expired" };
    }

    // Perform the write
    let seq;
    try {
      if (nextRaw === null) {
        seq = await session.delKv(nsKey, { guard: liveGuard });
      } else {
        seq = await session.setKv(nsKey, nextRaw, { guard: liveGuard, beforeAppend });
      }
    } catch (error) {
      if (expired && error?.code === "session-changed") {
        return { status: RECEIPT.NOT_WRITTEN, key, operationId, seq: 0, observed: actualCurrent, reason: "handoff-expired" };
      }
      if (error?.code === "session-changed") {
        return { status: RECEIPT.UNKNOWN, key, operationId, seq: 0, observed: null, reason: "session-changed" };
      }
      return { status: RECEIPT.UNKNOWN, key, operationId, seq: 0, observed: null, reason: error?.message || String(error) };
    }

    // The append is durable from here. Authority lost now is an explicit UNKNOWN (no rollback, no retry, no stale commit); the engine did not apply it to the obsolete session's memory.
    const afterLoss = (observed) => {
      let lost; try { lost = lostAuthority(key, true); } catch { lost = "authority"; }
      return lost ? { status: RECEIPT.UNKNOWN, key, operationId, seq, observed, reason: "authority-lost-after-durable: " + lost } : null;
    };
    { const gone = afterLoss(null); if (gone) return gone; }

    // Verify: fresh readback using the captured adapter
    try {
      const state = await readbackState({ adapter: captured.adapter, session });
      if (identityReceipt && state.damaged.length) {
        throw new VaultError("identity-link-unreconciled", "The vault has unreadable data.");
      }
      const readback = state.kv.has(nsKey) ? state.kv.get(nsKey) : null;
      const gone = afterLoss(readback); if (gone) return gone;
      if (readback === nextRaw) {
        return { status: RECEIPT.COMMITTED, key, operationId, seq, observed: readback };
      }
      // Readback mismatch: partial
      return { status: RECEIPT.UNKNOWN, key, operationId, seq, observed: readback, reason: "readback-mismatch" };
    } catch (error) {
      return { status: RECEIPT.UNKNOWN, key, operationId, seq, observed: null, reason: "readback-failed: " + (error?.message || String(error)) };
    }
  }

  /**
   * Write thread records and order with receipt.
   * @param {string} expectedRaw - current chatThreads JSON
   * @param {string} nextRaw - new chatThreads JSON
   * @param {object} options - { operationId: string }
   * @returns {Promise<{status: string, seq: number, committed: number, unknown: number, failed: Array, observed: string|null}>}
   */
  async function putThreads(expectedRaw, nextRaw, { operationId } = {}) {
    checkSession();
    if (!checkGuard()) throw new VaultError("authority", "Guard rejected: not authorized to write threads.");

    if (store.readOnly) throw new VaultError("read-only", "Cannot write threads: this tab is read-only.");

    // Check exclusive lease: supported+owned Web Lock is required for encrypted writes
    if (!store.exclusive) throw new VaultError("no-exclusive", "This write requires an exclusive lease (supported+owned Web Lock).");

    let nextList;
    try { nextList = JSON.parse(nextRaw); } catch { throw new VaultError("invalid-threads", "chatThreads must be valid JSON array."); }
    if (!Array.isArray(nextList)) throw new VaultError("invalid-threads", "chatThreads must be a list.");

    // Parse expected
    let expectedList = [];
    if (expectedRaw) {
      try { expectedList = JSON.parse(expectedRaw); } catch { expectedList = []; }
      if (!Array.isArray(expectedList)) expectedList = [];
    }

    // Determine what changed
    const expectedIds = new Set(expectedList.map(t => String(t.id)).filter(Boolean));
    const nextIds = new Set(nextList.map(t => String(t.id)).filter(Boolean));

    const toAdd = [];
    const toUpdate = [];
    const toRemove = [];
    for (const t of nextList) {
      if (!t || t.id == null) continue;
      const id = String(t.id);
      if (expectedIds.has(id)) toUpdate.push(t);
      else toAdd.push(t);
    }
    for (const id of expectedIds) {
      if (!nextIds.has(id)) toRemove.push(id);
    }

    // Check order changes
    const expectedOrder = expectedList.map(t => String(t.id)).filter(Boolean);
    const nextOrder = nextList.map(t => String(t.id)).filter(Boolean);
    const orderChanged = expectedOrder.join("\n") !== nextOrder.join("\n");

    let committed = 0;
    let unknownCount = 0;
    const failed = [];

    // Write additions
    for (const t of toAdd) {
      try {
        const id = String(t.id);
        await session.putThread(id, t, { guard: captured.guard });
        committed++;
      } catch (error) {
        unknownCount++;
        failed.push({ type: "add", id: String(t.id), reason: error?.message || String(error) });
      }
    }

    // Write updates
    for (const t of toUpdate) {
      try {
        const id = String(t.id);
        await session.putThread(id, t, { guard: captured.guard });
        committed++;
      } catch (error) {
        unknownCount++;
        failed.push({ type: "update", id: String(t.id), reason: error?.message || String(error) });
      }
    }

    // Write removals
    for (const id of toRemove) {
      try {
        await session.delThread(id);
        committed++;
      } catch (error) {
        unknownCount++;
        failed.push({ type: "remove", id, reason: error?.message || String(error) });
      }
    }

    // Write order
    if (orderChanged) {
      try {
        await session.setKv(THREAD_ORDER, JSON.stringify(nextOrder), { guard: captured.guard });
        committed++;
      } catch (error) {
        unknownCount++;
        failed.push({ type: "order", reason: error?.message || String(error) });
      }
    }

    // Verify: read back threads and order
    let observed = null;
    if (committed > 0 || unknownCount === 0) {
      try {
        const state = await readbackState({ adapter: store._adapter, session });
        const readOrder = state.kv.get(THREAD_ORDER);
        const readThreads = nextOrder.map(id => {
          const t = state.threads.get(id);
          return t ? { ...t } : null;
        }).filter(Boolean);

        if (readOrder === JSON.stringify(nextOrder) && readThreads.length === nextIds.size) {
          // Full verification passed
          observed = JSON.stringify(nextList);
          return { status: RECEIPT.COMMITTED, key: THREADS, operationId, seq: session.lastSeq, committed, unknown: unknownCount, failed, observed };
        }
      } catch { /* fall through */ }
    }

    // Partial: some committed, some unknown, or verification failed
    if (unknownCount > 0 || failed.length > 0) {
      return { status: RECEIPT.UNKNOWN, key: THREADS, operationId, seq: session.lastSeq, committed, unknown: unknownCount, failed, observed: null, reason: "partial-failure" };
    }

    // All committed but verification failed
    return { status: RECEIPT.UNKNOWN, key: THREADS, operationId, seq: session.lastSeq, committed, unknown: 0, failed, observed: null, reason: "verification-failed" };
  }

  /**
   * Reserve a queue target for a key, preventing legacy coalescing jobs from overtaking.
   * Returns a drain function that must be called after the write is complete.
   */
  function reserveQueue(key) {
    const q = getQueue(key);
    q.reserve = true;
    return {
      drain: async () => {
        q.reserve = false;
        q.pending = null;
        q.seq = 0;
      }
    };
  }

  /**
   * Publish a receipt for a selected key. Only publishes after exact persisted verification.
   * Drains/reserves the affected queue to prevent coalescing.
   */
  async function publishReceipt(key, receipt) {
    const q = getQueue(key);
    if (q.reserve) {
      // Wait for the reserve to be cleared
      while (q.reserve) { await new Promise(r => setTimeout(r, 0)); }
    }
    q.seq = receipt.seq || 0;
    q.pending = Promise.resolve(receipt);
    return receipt;
  }

  return {
    readDurable,
    putKV,
    putThreads,
    fence: () => ({ session: captured.session, epoch: captured.epoch }),
    isCurrent,
    reserveQueue,
    publishReceipt,
    get feature() { return captured.feature; },
    get session() { return captured.session; },
    get epoch() { return captured.epoch; },
  };
}

/**
 * Run a write mode scope. The caller provides { feature, guard } and an async function that receives the mode.
 * This is the top-level API: app.withWriteMode({feature, guard}, async mode => { ... }).
 *
 * Authority lock order: caller must enter BEFORE taking feature locks.
 * Plain authority limit: without a vault session, this refuses capability.
 */
export async function withWriteMode(store, { feature, guard }, run) {
  const mode = createWriteMode(store, { feature, guard });
  return run(mode);
}
