// What the person can do with their vault: turn it on (encrypting what is already saved), lock it, change the passphrase, add a passkey, turn it off.
// The Settings dialogs in chat/lock/lock.mjs call this; it has no DOM of its own. createVaultControl({ app, adapter, realLocal, realSession, docs, events, reload }).
import { createVault, VaultError, DEFAULT_ITERATIONS } from "./vault.mjs";
import { createIndexedDbAdapter } from "./vault-db.mjs";
import { VAULT_MARKER, VAULT_WRITER_LOCK, parseMarker, unfinishedTurnOn, createAndMigrate, removeVerifiedPlaintext, inspectPlaintext, reconcileRaw, plaintextRemains, restorePlaintext, claimWriter } from "./vault-store.mjs";
import { REGISTRY_KEY, parseRegistry, findNewer } from "./data-formats.mjs";
import { noteSetupStarted, noteSetupFinished, noteChoice } from "./first-run-offer.mjs";
import { recoverySecret as secretOf } from "./recovery.mjs";
import { FEED_REGISTRY_KEY, retireFeedRegistryAuthority } from "../encounters/feed-registry.mjs";
import { IDENTITY_LINKS_KEY, createIdentityLinkCoordination, decodeIdentityLinks, withIdentityLinkFeatureLock } from "../connections/link-store.mjs";

/** How long enable queues behind shared readers of the writer lock (a start-up read can hold it for seconds on a slow WebKit); longer than a feed read's own 10 s bound. */
export const ENABLE_WAIT_MS = 12000;
const changed = () => new VaultError("session-changed", "The vault was locked or replaced while this was running, so it was stopped before it changed anything more. Nothing was lost; try again.");
const honestPartial = () => new VaultError("session-changed", "The vault enable was interrupted; some setup data may already be saved; the original unencrypted data was kept.");
/** Multi-step migration, cleanup and turning off need a writer that nobody else can be: a real Web Lock held by this tab. A read-only tab, or no Web Locks at all, refuses before touching anything. */
const needExclusive = (app, what) => {
  if (app.readOnly) throw new VaultError("read-only", "This app is open in another tab, so " + what + " is not done here.");
  if (!app.exclusive) throw new VaultError("no-exclusive", "This browser cannot guarantee that only this tab is changing the encrypted vault (no Web Locks), so " + what + " is not done here. Your saved data is untouched.");
};

export function createVaultControl({ app, adapter = null, realLocal = globalThis.localStorage, realSession = globalThis.sessionStorage, docs, events = null, reload = () => location.reload(), iterations = DEFAULT_ITERATIONS, dropDocsDb = defaultDropDocsDb, now = () => Date.now(), locks = undefined, enableWaitMs = ENABLE_WAIT_MS, feedIndexedDB = globalThis.indexedDB, identityIndexedDB = globalThis.indexedDB, withPlainChatSource = (run) => run(), prepareEncryptedChats = null, withTypedChatsOff = (run, options) => run() } = {}) {
  const store = () => (adapter ||= createIndexedDbAdapter());
  // Plain-mode features briefly share the writer gate while inspecting their authority.
  // Queue behind those reads instead of polling. A live exclusive owner still refuses.
  // `sharedOnly` tells the caller that the claim was refused while only shared readers held the lock (this tab's own start-up
  // reads, or another tab's), not a live exclusive owner: the refusal must not blame another tab.
  const claimForEnable = async () => {
    const manager = locks ?? globalThis.navigator?.locks;
    const claim = await claimWriter({ locks: manager });
    if (claim.writer || !manager?.query) return claim;
    let state;
    try { state = await manager.query(); } catch { return claim; }
    if (state.held.some(lock => lock.name === VAULT_WRITER_LOCK && lock.mode === 'exclusive')) return claim;
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), enableWaitMs);
    try {
      const queued = await claimWriter({ locks: manager, signal: controller.signal });
      if (!queued.writer) queued.sharedOnly = true;
      return queued;
    }
    finally { clearTimeout(timeout); }
  };
  const retireFeeds = async (guard) => {
    const result = await retireFeedRegistryAuthority({
      storage: realLocal, locks: locks ?? globalThis.navigator?.locks, idb: feedIndexedDB, guard
    });
    if (!result.ok) throw new VaultError(result.code, "Report feed approvals could not be suspended. Encryption was not changed.");
  };
  const marker = () => { try { return parseMarker(realLocal.getItem(VAULT_MARKER)); } catch { return {}; } };
  const writeMarker = (patch) => { try { realLocal.setItem(VAULT_MARKER, JSON.stringify({ ...marker(), ...patch })); } catch { /* the marker is an optimisation */ } };
  const emit = (name, ...args) => { try { events?.emit(name, ...args); } catch { /* a listener must not stop this */ } };

  const api = {
    get supported() { return Boolean(globalThis.indexedDB) && Boolean(globalThis.crypto?.subtle); },
    get active() { return app.active; },
    get autoMinutes() { return Number(marker().autoMinutes) || 0; },
    get lockOnHide() { return Boolean(marker().lockOnHide); },
    setLockOnHide(on) { writeMarker({ lockOnHide: Boolean(on) }); },
    get readOnly() { return app.readOnly; },
    setAutoMinutes(minutes) { writeMarker({ autoMinutes: Number(minutes) || 0 }); },
    get rememberKeys() { return app.rememberKeys; },
    setRememberKeys(on) { app.setRememberKeys(on); },
    get stats() { return app.stats; },
    get header() { return app.vaultSession?.header || null; },
    /** What is still readable in the browser's own storage after turning the vault on. */
    plaintextRemaining() { return plaintextRemains(realLocal, realSession); },

    /** Encrypt everything that is saved now with this passphrase, check it by reading it back, and start using the vault. The unencrypted copy stays until `removePlaintext`. */
    async enable(passphrase, { autoMinutes = 0, recoveryCode = null } = {}) {
      if (app.active) throw new VaultError("exists", "The vault is already on.");
      if (!api.supported) throw new VaultError("unsupported", "This browser cannot keep an encrypted vault.");
      // A recovery code is optional (the person is told what no code means before they get here); one that is given must be a real code, or nothing is started.
      const recoverySecret = recoveryCode ? secretOf(recoveryCode) : null;
      if (recoveryCode && !recoverySecret) throw new VaultError("bad-recovery", "That is not a recovery code. Nothing was changed.");
      // One scoped transition (overlap with turning off, cleanup or retry is refused as busy). It starts from an INACTIVE app and captures that epoch: if anything attaches or detaches while it waits,
      // it stops before it persists anything more and gives back only the claim it made itself.
      return app.transition("enable", async (fence) => {
        const same = () => !app.active && app.epoch === fence.epoch;
        if (!same()) throw changed();
        // The real writer claim comes BEFORE any vault is created: another tab that owns it makes this refuse with nothing written, and no Web Locks means no new multi-step migration here.
        const claim = await claimForEnable();
        let kept = false;
        let result = null, attached = null;
        try {
          if (!claim.writer && claim.sharedOnly) throw new VaultError("busy", "This app is still finishing a check of its saved settings, so encryption was not turned on. Nothing was changed; try again in a moment.");
          if (!claim.writer) throw new VaultError("read-only", "The vault writer lock is busy. Close another tab using the vault or try again.");
          if (!claim.supported) throw new VaultError("no-exclusive", "This browser cannot guarantee that only this tab is changing the encrypted vault (no Web Locks), so turning encryption on is not done here. Your saved data is untouched.");
          if (!same()) throw changed();
          // The lease may have been queued behind a different enable. Recheck
          // durable state before suspending any existing feed authority.
          // A header with no marker is OUR half-made (or marker-less complete) vault: local storage reaches the disk late, so the setup note and the marker can be lost to a kill while the vault's
          // own IndexedDB records are durable. The same passphrase finishes it (createAndMigrate resume); the unencrypted copy was never touched. A header WITH a marker is a vault that is on.
          let resume = false;
          const stored = await store().readHeader();
          if (stored) {
            if (unfinishedTurnOn({ header: stored, markerText: realLocal.getItem(VAULT_MARKER) })) resume = true;
            else throw new VaultError("exists", "The encrypted vault is already on. Reload this tab to open it.");
          }
          if (!same()) throw changed();
          const documents = docs ? await docs.all() : [];
          if (!same()) throw changed();
          // The guard is the LIVE lease plus the inactive lifecycle captured at the start: it is asked where each record (header, every append, the marker) is actually written, so a stale enable stores nothing more.
          const guard = () => same() && claim.owned === true;
          await retireFeeds(guard);
          if (!guard()) throw changed();
          // Lock order is vault writer claim, chat feature, then identity feature.
          // The identity lock spans the raw snapshot and vault marker publication.
          noteSetupStarted(realLocal); // before the vault header exists: if the page dies from here on, the next turn-on knows to finish it
          try {
            result = await withPlainChatSource(() => withIdentityLinkFeatureLock(locks ?? globalThis.navigator.locks, () => {
              if (!guard()) throw changed();
              return createAndMigrate({ passphrase, adapter: store(), realLocal, realSession, documents, iterations, autoMinutes, guard, recoverySecret, resume });
            }));
          } catch (error) {
            // A failed first attempt removes its own half-made vault: then there is nothing to finish and the record goes. If any vault is left (a resume, or a clear that failed) the record stays.
            let left = true; try { left = Boolean(await store().readHeader()); } catch { /* unknown: keep the record */ }
            if (!left) noteSetupFinished(realLocal);
            throw error;
          }
          noteSetupFinished(realLocal);
          if (!same()) { try { result.session.lock(); } catch { /* the replacement owns the vault now: nothing of it is touched */ } throw honestPartial(); }
          app.attach(result.session, { writer: true, lease: claim, adapter: store() }); kept = true;
          attached = app.fence(); // the ATTACHED session + epoch, taken right after our own attach (no await in between)
        } finally { if (!kept) await claim.release(); } // only THIS action's own handle; a refused or unsupported claim releases nothing
        await prepareEncryptedChats?.();
        // After the encrypted copy is durable, the advisory storage.persist() is asked. If the session was locked, detached, replaced or the lease lost while it awaited,
        // do not publish success or vault:unlocked: the attached session is no longer valid for this page.
        try { await globalThis.navigator?.storage?.persist?.(); } catch { /* the browser decides; asking makes it less likely to clear the vault under storage pressure */ }
        // Still the attached session at the attached epoch, unlocked, with this page's own live writer lease: only then is success real. Nothing is locked, detached or rolled back otherwise:
        // a replacement (or the same object attached again, which changes the epoch) belongs to whoever attached it, and what was durably stored stays.
        if (app.isCurrent(attached) && app.lease === claim && claim.owned === true && claim.supported === true) {
          noteChoice(realLocal, "on");
          emit("vault:unlocked", { fresh: true });
          return { remaining: api.plaintextRemaining() };
        }
        throw honestPartial();
      });
    },
    /** What start-up found: { recovered, verified, conflicts, stale, held, blocked, unreadable, failed } (chat/vault/vault-store.mjs reconcileRaw), or null with the vault off. */
    get recovery() { return app.recovery; },
    /** Each unencrypted copy that is still stored, checked against the STORED vault: [{ key, kind, status }] with status equal | conflict | sole | stale | unreadable | blocked. */
    async plaintextReport() {
      if (!app.active) return [];
      return (await inspectPlaintext({ session: app.vaultSession, adapter: store(), realLocal, realSession })).map(({ raw, ...rest }) => rest);
    },
    /**
     * Delete the unencrypted copies the stored vault verifiably holds, and the old screen-lock record. Call only after the person confirmed. Anything else is kept and listed:
     * -> { removed: [key], kept: [{ key, reason }] }. discardDiffering (a second confirmation) also removes copies that differ from, or are stale against, the encrypted value.
     */
    async removePlaintext({ discardDiffering = false } = {}) {
      if (!app.active) throw new VaultError("inactive", "The vault is not on.");
      needExclusive(app, "removing the unencrypted copy");
      return app.transition("cleanup", async (fence) => {
        const result = await removeVerifiedPlaintext({ session: fence.session, adapter: store(), realLocal, realSession, discardDiffering, writer: true, exclusive: true, fence: () => app.isCurrent(fence) });
        if (app.isCurrent(fence)) await dropDocsDb(); // after a lock or a swap the replacement session decides; the old document database is only dropped by the action that still owns the vault
        return result;
      });
    },
    /**
     * Try again to move unencrypted values that were only held. Judged against the STORED vault read back fresh (never memory); a key whose history is ambiguous stays held. Needs the exclusive writer
     * (a read-only tab or a browser without Web Locks refuses and changes nothing). Two overlapping calls share one run; a cleanup or turning off running refuses it as busy. Never removes anything.
     */
    async retryRecovery() {
      if (!app.active) return null;
      needExclusive(app, "saving the unencrypted items");
      return app.transition("retry", async (fence) => {
        await app.flush();
        if (!app.isCurrent(fence)) throw changed();
        const report = await reconcileRaw({ session: fence.session, adapter: store(), realLocal, writer: true, exclusive: true, fence: () => app.isCurrent(fence) });
        if (!app.isCurrent(fence)) throw changed();
        app.adopt(report.recovered); app.setHeld(report.held, report.heldValues); app.setRecovery(report);
        return report;
      }, { coalesce: true });
    },

    /** Lock now: finish writing, forget the key, and reload so nothing the page built from the data survives. */
    async lockNow() {
      if (!app.active) return;
      await app.flush().catch(() => {});
      app.vaultSession.lock(); app.detach();
      emit("vault:locked");
      reload();
    },
    /** Is a recovery code set for this vault, and since when (the code itself is never kept). */
    get hasRecoveryCode() { return (app.vaultSession?.header?.wraps || []).some((w) => w.type === "recovery"); },
    get recoveryCodeMadeAt() { return (app.vaultSession?.header?.wraps || []).find((w) => w.type === "recovery")?.createdAt || null; },
    /** Set a new recovery code (or `null` to remove it). The earlier code stops working. The session must be unlocked and be the writer. */
    async setRecoveryCode(code) {
      if (!app.active) throw new VaultError("inactive", "The vault is not on.");
      needExclusive(app, "changing the recovery code");
      const secret = code ? secretOf(code) : null;
      if (code && !secret) throw new VaultError("bad-recovery", "That is not a recovery code.");
      await app.vaultSession.setRecovery(secret);
    },
    async changePassphrase(current, next) { await app.vaultSession.changePassphrase(current, next, { iterations }); },

    /**
     * Turn the vault off: check the passphrase, write everything back as plain storage holds it, then remove the vault.
     * An unencrypted copy that differs from the encrypted value is never overwritten by default: the call throws code "conflict" (keys listed) and changes nothing. The SEPARATE, explicit
     * choice { replaceDiffering: true } (the person was told those items are replaced for good) replaces exactly the differing text that was seen; it never touches a value the vault does not
     * hold, an unreadable list or a newer-format value, and a raw value that changed after it was checked still refuses.
     */
    async disable(passphrase, { replaceDiffering = false } = {}) {
      if (!app.active) return;
      needExclusive(app, "turning encryption off"); // before the adapter, the raw storage, the marker or the documents are touched
      return app.transition("disable", async (fence) => {
        const lease = app.lease; // THIS page's own writer-lock handle, captured with the fence: the only lock this action may ever release (never looked up again, never another page's)
        const current = () => { if (!app.isCurrent(fence)) throw changed(); };
        await createVault({ adapter: store() }).unlock(passphrase).then((s) => s.lock()); // throws bad-passphrase
        current();
        await app.flush(); current();
        // Current enable has already retired any prior witness. A visible
        // retained copy also gets retired here. Unrelated vault-off work
        // needs no connection to the feed coordination database.
        if (app.local.getItem(FEED_REGISTRY_KEY) !== null || realLocal.getItem(FEED_REGISTRY_KEY) !== null) {
          await retireFeeds(() => app.isCurrent(fence) && app.lease === lease && lease?.owned && lease.supported);
          current();
        }
        // Typed conversation records (T542): they are written back into the plain ledger first, in one verified step (chat/encounters/encounters.mjs withTypedRecordsOff), and only that exact converted
        // state lets the rest of this action go on. Without the wrapper, or when the conversion did not happen, the hold still refuses and nothing is changed.
        const rest = async () => {
          if (fence.session.typedHold && !app.typedOffReady) throw new VaultError("typed-hold", "Encryption stays on while there are encrypted conversation records. Keep the vault on to preserve them.");
          // Writing the encrypted values back overwrites the plain copy. A raw value EQUAL to the stored one is simply replaced by the newer live one. A raw value that DIFFERS is never replaced
          // by default, whatever the key is called (there is no key-name exception: nothing here knows why a differing copy exists, and it could be the only record of something the person
          // wrote). Only the separate explicit choice replaces those, naming exactly the text that was seen. Everything else that restoring would overwrite is kept and refuses: a newer-format
          // value, an unreadable list, and any raw value that changed after it was checked.
          const adapterAtDisable = store();
          const identityAdapter = app._adapter ?? adapterAtDisable;
          const expectedIdentityLinks = app.identityLinksForDisable(fence, lease, identityAdapter);
          const entries = await inspectPlaintext({
            session: fence.session, adapter: adapterAtDisable, realLocal, realSession, expectedIdentityLinks, identityAdapter
          });
          current();
          const allow = { local: {}, session: {} };
          for (const e of entries) if (e.status === "equal" || (replaceDiffering && e.status === "conflict")) allow[e.kind][e.key] = e.raw;
          // documents: read until what was read is what the vault holds now (a document saved during the wait must not be lost)
          let documents = null;
          for (let attempt = 0; attempt < 4 && !documents; attempt++) {
            const read = app.docsBackend ? await app.docsBackend.all() : []; current();
            await app.flush(); current();
            const live = fence.session.state.docs, same = read.length === live.size && read.every((d) => JSON.stringify(live.get(String(d.id))) === JSON.stringify(d));
            if (same) documents = read;
          }
          if (!documents) throw new VaultError("busy", "Documents kept changing, so encryption was not turned off. Try again.");
          const restore = async () => {
            function blockedNow() {
              let blocked = [];
              try {
                const keys = [];
                for (let i = 0; i < realLocal.length; i++) keys.push(realLocal.key(i));
                blocked = findNewer({ registry: parseRegistry(realLocal.getItem(REGISTRY_KEY)), storedKeys: keys }).blocked;
              } catch (error) {
                if (expectedIdentityLinks !== null) throw new VaultError("identity-link-held", "The identity link format could not be checked.");
              }
              if (expectedIdentityLinks !== null && blocked.includes(IDENTITY_LINKS_KEY)) {
                throw new VaultError("identity-link-held", "This version cannot restore newer identity links.");
              }
              return blocked;
            }
            const check = () => {
              current();
              if (app.identityLinksForDisable(fence, lease, identityAdapter) !== expectedIdentityLinks) throw changed();
              return blockedNow();
            };

            check();
            if (expectedIdentityLinks !== null) {
              if (!decodeIdentityLinks(expectedIdentityLinks).ok) {
                throw new VaultError("identity-link-held", "This version cannot read the identity links to restore them.");
              }
              const coordination = createIdentityLinkCoordination(realLocal, identityIndexedDB);
              const guard = () => { check(); return true; };
              const staged = await coordination?.stageRestore({ [IDENTITY_LINKS_KEY]: expectedIdentityLinks }, guard);
              if (!staged?.ok) {
                check(); // preserve a newer-format or lost-authority refusal
                throw new VaultError(staged?.code || "coordination-unavailable", "The plain identity link restore could not be prepared. Encryption stays on.");
              }
            }

            // Check raw copies and ownership again, then restore and verify synchronously.
            const blocked = check();
            const snapshot = app.snapshot();
            restorePlaintext(snapshot, realLocal, realSession, { allow, blocked });
            app.detach();
            // The detach starts a new epoch. Its own handle must survive until a
            // restored identity copy and vault clear are both durable.
            const detachedEpoch = app.epoch;
            const ownsDetachedScope = () => !app.active && app.epoch === detachedEpoch &&
              (expectedIdentityLinks === null || (lease.owned && lease.supported));
            const stillOurs = () => {
              if (!ownsDetachedScope()) return false;
              if (expectedIdentityLinks === null) return true;
              try {
                blockedNow();
                return realLocal.getItem(IDENTITY_LINKS_KEY) === expectedIdentityLinks;
              } catch { return false; }
            };
            const afterDetach = () => { if (!stillOurs()) throw changed(); };
            try {
              for (const d of documents) { await docs.put(d); afterDetach(); }
              afterDetach();
              await store().clear({ guard: stillOurs }); // checked again by the adapter after ITS open / at its transaction's activity
              afterDetach();
              try { realLocal.removeItem(VAULT_MARKER); } catch { /* ignore */ }
            } catch (error) {
              // Keep the original session attached when this same writer can
              // still prove the encrypted vault exists.
              if (ownsDetachedScope() && lease?.owned && !fence.session.locked) {
                let header = null; try { header = await store().readHeader(); } catch { header = null; }
                if (header && ownsDetachedScope()) app.attach(fence.session, { writer: true, lease, adapter: store() });
              }
              throw error;
            }
            if (lease) await lease.release();
          };
          if (expectedIdentityLinks === null) await restore();
          else {
            const featureLocks = locks ?? globalThis.navigator?.locks;
            if (!featureLocks?.request) throw new VaultError("no-exclusive", "Identity link restore needs Web Locks.");
            await withIdentityLinkFeatureLock(featureLocks, restore);
          }
        };
        // vaultStillExists: asked only after a failure, to decide whether the plain ledger written for the conversion may be taken out again: it may only while the stored vault is confirmed to be there.
        const vaultStillExists = async () => { try { return Boolean(await store().readHeader()); } catch { return false; } };
        if (fence.session.typedHold) await withTypedChatsOff(rest, { vaultStillExists }); else await rest();
        noteChoice(realLocal, "off"); // the person turned it off themselves: never offered again
        emit("vault:locked", { off: true });
      });
    },
    /** Make a passkey a second way in. `make` comes from chat/vault/passkey.mjs. */
    async addPasskey(make) { const wrap = await make({ dekBytes: app.vaultSession.dekBytes(), wrapWithSecret: createVault({ adapter: store() }).wrapWithSecret }); await app.vaultSession.addWrap(wrap); return wrap; },
    async removePasskey(id) { await app.vaultSession.removeWrap(id); },
    get passkeys() { return (app.vaultSession?.header?.wraps || []).filter((w) => w.type === "passkey"); }
  };
  return api;
}

async function defaultDropDocsDb() {
  await new Promise((resolve) => { try { const q = globalThis.indexedDB.deleteDatabase("plc-docs"); q.onsuccess = q.onerror = q.onblocked = () => resolve(); } catch { resolve(); } });
}
