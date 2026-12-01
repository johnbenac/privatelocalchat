// All saved preset changes use the same Web Lock. The unencrypted path proves the current text and requires a durable receipt.
// createPresetStore({ storage, key, locks?, isReadOnly?, lockName?, waitMs?, vault?, runWriteScope? }) -> { read(), ready(), mutate(change) }
//   read()  -> { ok: true, list } | { ok: false, code: 'unreadable' | 'malformed', message }   (nothing stored is an empty list)
//   ready() -> { ok: true, list } | { ok: false, code: 'unreadable' | 'malformed' | 'read-only' | 'unsupported', message }   (can a change be made now: read, and the means to write)
//   change(list) -> { list, result? } to write a new list, or { result } to write nothing. It must not await.
//   mutate(change, { action?, retry? }) -> { ok: true, list, result } | { ok: false, code: 'unsupported' | 'read-only' | 'unreadable' | 'malformed' | 'busy' | 'write-failed' | 'changed' | 'not-fresh' | 'no-freshness', message }

// (The storage key is the owner's, chat/assistant/assistant.mjs, which passes it in: one key has one owner.)

import { createCoordination, idbBackend } from '../encounters/coordination.mjs';
import { createSingleKeyWriteScope } from '../vault/single-key-write-scope.mjs';

const fail = (code, message) => ({ ok: false, code, message });

const RETRYABLE = new Set(['stale-view', 'recovery-unproven', 'coordination-conflict', 'recover-failed']);
const UNAVAILABLE = new Set(['coordination-unavailable', 'coordination-newer', 'coordination-malformed', 'coordination-absent-journal', 'exhausted', 'no-coordination']);
const READ_ONLY = new Set(['read-only', 'blocked', 'held', 'no-exclusive', 'authority']);
const readOnly = () => fail('read-only', 'These presets are read-only in this tab. Nothing was changed.');
const unreadable = () => fail('unreadable', 'Your saved presets could not be read from this browser’s storage, so they were left alone and nothing can be added now.');
const changed = () => fail('changed', 'The saved presets changed while this was being saved, so the result could not be confirmed. Check your presets and try again.');
const writeFailed = () => fail('write-failed', 'The preset could not be saved on this device (its storage may be full). Nothing was changed.');

function beforeWriteFailure(code, fallback = writeFailed) {
  if (RETRYABLE.has(code)) return fail('not-fresh');
  if (UNAVAILABLE.has(code)) return fail('no-freshness');
  if (READ_ONLY.has(code)) return readOnly();
  if (code === 'unreadable') return unreadable();
  if (code === 'refused') return changed();
  return fallback();
}

const ACTION_OUTCOMES = {
  save: 'The preset wasn’t saved.',
  edit: 'Your changes weren’t saved.',
  import: 'The preset wasn’t imported.',
  remove: 'The preset wasn’t removed.',
  restore: 'The presets weren’t restored.',
};

function withFreshnessCopy(outcome, { action, retry }) {
  const prefix = ACTION_OUTCOMES[action] ?? ACTION_OUTCOMES.save;
  if (outcome.code === 'not-fresh') {
    const guidance = retry ? ' Try again in a few seconds.' : '';
    return { ...outcome, message: prefix + ' This tab couldn’t check for the latest preset changes.' + guidance };
  }
  if (outcome.code === 'no-freshness') {
    return { ...outcome, message: prefix + ' The app couldn’t verify which preset data is current.' };
  }
  return outcome;
}

function parseList(raw) {
  if (raw == null || raw === '') return { ok: true, list: [] };
  try {
    const list = JSON.parse(raw);
    if (Array.isArray(list)) return { ok: true, list };
  } catch { /* reported below */ }
  return fail('malformed', 'Your saved presets are not in a form this version can read, so they were left exactly as they are and nothing can be added now.');
}

function planChange(raw, change) {
  const current = parseList(raw);
  if (!current.ok) return { outcome: current };
  const made = change(current.list.slice()) || {};
  return {
    outcome: { ok: true, list: made.list ?? current.list, result: made.result },
    next: made.list ? JSON.stringify(made.list) : undefined,
  };
}

function makeCoordination(storage, key) {
  const idb = globalThis.indexedDB;
  return idb && globalThis.crypto?.subtle
    ? createCoordination({ backend: idbBackend(idb, { name: 'plc-presets-coord' }), keys: [key], read: (k) => storage.getItem(k) })
    : null;
}

/**
 * The change for the Edit dialog: set a new prompt on the preset the person was looking at, but only if the stored record is still the one the dialog showed.
 * `expected` is that record ({ id, name, prompt }) as the editor read it. Inside the lock the fresh stored record is compared with it:
 *   gone  -> the preset was removed meanwhile; nothing is written
 *   stale -> its name or instructions were changed meanwhile (another tab's edit or import); nothing is written, `current` is the newer record, and the caller keeps the proposal for a retry
 *   saved -> written
 * Whoever commits first wins; the other editor is told and stores nothing.
 */
export function editPresetChange(expected, prompt) {
  return list => {
    const i = list.findIndex(x => x.id === expected.id);
    if (i < 0) return { result: { status: 'gone' } };
    const stored = list[i];
    if (stored.name !== expected.name || stored.prompt !== expected.prompt) return { result: { status: 'stale', current: stored } };
    list[i] = { ...stored, prompt };
    return { list, result: { status: 'saved' } };
  };
}

export function createPresetStore({ storage, locks = globalThis.navigator?.locks, isReadOnly = () => false, key,
  lockName = 'plc-presets', waitMs = 10000, vault, runWriteScope } = {}) {
  const coordination = runWriteScope ? null : makeCoordination(storage, key);
  const scope = runWriteScope ?? createSingleKeyWriteScope({ storage, key, vault, feature: lockName, coordination });
  let forgot = false;
  function read() {
    try { return parseList(storage.getItem(key)); }
    catch { return unreadable(); }
  }

  const writeBlock = () => {
    if (!locks?.request) return fail('unsupported', 'This browser cannot make preset changes safely when the app is open in more than one tab (it lacks Web Locks), so presets can be used here but not changed. Nothing was changed.');
    if (isReadOnly()) return fail('read-only', 'This app is open in another tab, so changes here are not saved.');
    return null;
  };
  const ready = () => writeBlock() || read();

  async function plainStep(change, mode, canWrite) {
    const blocked = writeBlock();
    if (blocked) return blocked;
    let raw;
    try { raw = (await mode.readDurable([key]))[key]; }
    catch (error) { return beforeWriteFailure(error?.code, unreadable); }
    if (!canWrite()) return readOnly();
    const { outcome, next } = planChange(raw, change);
    if (next === undefined) return outcome;

    let receipt;
    try { receipt = await mode.putKV(key, raw, next); }
    catch (error) { return READ_ONLY.has(error?.code) ? readOnly() : changed(); }
    if (receipt.status === 'not-written') return beforeWriteFailure(receipt.reason);
    if (receipt.status !== 'committed' || !canWrite()) return changed();
    return outcome;
  }

  async function encryptedStep(change, epoch) {
    // Keep the vault's existing appLocal mirror and queue. This read-back confirms that
    // the mirror accepted the change; an append settles asynchronously through flush().
    const canWrite = () => vault.active && vault.epoch === epoch && vault.exclusive && !isReadOnly();
    if (!canWrite()) return readOnly();
    if (coordination && !forgot) forgot = await coordination.forget();
    if (!canWrite()) return readOnly();
    let raw;
    try { raw = storage.getItem(key); } catch { return unreadable(); }
    const { outcome, next } = planChange(raw, change);
    if (next === undefined) return outcome;
    if (!canWrite()) return readOnly();
    try { storage.setItem(key, next); } catch { return writeFailed(); }
    try { return storage.getItem(key) === next ? outcome : changed(); }
    catch { return changed(); }
  }

  async function mutate(change, copy = {}) {
    const blocked = writeBlock(); if (blocked) return blocked;
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), waitMs) : null;
    try {
      const underLock = (run) => locks.request(lockName, controller ? { signal: controller.signal } : {}, () => {
        if (timer) clearTimeout(timer);
        return run();
      });
      const epoch = vault?.epoch;
      if (vault?.active) return await underLock(() => encryptedStep(change, epoch));
      forgot = false;
      const canWrite = () => vault?.epoch === epoch && !vault?.active && !isReadOnly();
      const outcome = await scope((mode) => underLock(() => plainStep(change, mode, canWrite)), { guard: canWrite });
      return outcome.ok && !canWrite() ? changed() : withFreshnessCopy(outcome, copy);
    } catch (error) {
      if (error?.name === 'AbortError') return fail('busy', 'Another tab is changing presets. Try again in a moment.');
      return withFreshnessCopy(beforeWriteFailure(error?.code), copy);
    } finally { if (timer) clearTimeout(timer); }
  }

  return { read, ready, mutate };
}
