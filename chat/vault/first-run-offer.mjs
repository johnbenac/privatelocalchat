// The first-run offer of encryption (T1075, docs/ENCRYPTION-AT-REST-PLAN.md step 6.2). Pure: every storage is passed in.
//
// Policy (recorded on the board for T1075, 2026-12-05): encryption stays OFF unless the person chooses it. Only a genuinely NEW profile is OFFERED it, on its first visit,
// and an offer is a question with three plain answers: set it up, not now (asked again later, a few times at most) or no thanks (never asked again). Existing data is never moved
// without a yes. Doubt always means "existing": a profile that cannot be proven new is never offered anything on its own, and the Settings dialog is always there.
//
// One plain key, `plc.encryptionOffer.v1`, holds the record. It is written by the first start of a profile, BEFORE the app saves anything of its own, so "new" means what it says.
import { REGISTRY_KEY } from "./data-formats.mjs";
export const OFFER_KEY = "plc.encryptionOffer.v1";
export const MAX_OFFERS = 3;
export const REOFFER_MS = 7 * 24 * 3600 * 1000;

/** Keys the app writes by itself on every start, which therefore say nothing about whether a person has used it. */
const NOT_EVIDENCE = new Set([OFFER_KEY, REGISTRY_KEY]);

const keysOf = (storage) => { const keys = []; for (let i = 0; i < storage.length; i++) keys.push(storage.key(i)); return keys; };

/** Parse the stored record; anything unreadable is "no record". */
export function parseOffer(text) {
  try {
    const v = JSON.parse(text);
    if (!v || typeof v !== "object" || v.v !== 1) return null;
    return v;
  } catch { return null; }
}
export const readOffer = (storage) => { try { return parseOffer(storage.getItem(OFFER_KEY)); } catch { return null; } };
const writeOffer = (storage, record) => { try { storage.setItem(OFFER_KEY, JSON.stringify(record)); return true; } catch { return false; } };

/**
 * First start of a profile: write the record once. "new" only if the browser's storage holds nothing at all (but this record and the format record) and no document or vault
 * database exists; anything else, or anything that cannot be checked, is "existing". `databases` is the browser's listing of its databases (absent in a browser: then nothing is provably new).
 * Never throws; returns the record, or null if it could not be written (then no offer is ever made).
 */
export async function stampProfile({ realLocal, databases = null, now = Date.now() } = {}) {
  try {
    if (!realLocal) return null;
    const existing = readOffer(realLocal);
    if (existing) return existing;
    let isNew = keysOf(realLocal).every((key) => NOT_EVIDENCE.has(key));
    if (isNew) {
      if (typeof databases !== "function") isNew = false; // no way to list the databases: not provably new
      else {
        try { isNew = !(await databases()).some((d) => d?.name === "plc-docs" || d?.name === "plc-vault"); }
        catch { isNew = false; /* cannot check: not provably new */ }
      }
    }
    const record = { v: 1, profile: isNew ? "new" : "existing", firstSeen: now, state: isNew ? "pending" : "none", offers: 0, lastOffer: 0 };
    return writeOffer(realLocal, record) ? record : null;
  } catch { return null; }
}

/** Is the offer due on this start? Only for a profile stamped new, with no passcode, no vault, no earlier "no thanks", fewer than MAX_OFFERS asks and a week since the last one. */
export function offerDue({ record, vaultActive = false, lockConfigured = false, now = Date.now() } = {}) {
  if (!record || record.profile !== "new" || vaultActive || lockConfigured) return false;
  if (record.state === "pending") return true;
  if (record.state === "skipped") return (record.offers || 0) < MAX_OFFERS && now - (record.lastOffer || 0) >= REOFFER_MS;
  return false; // "never", "on", "off" and anything unknown: not asked
}

/** The offer was shown: count it (a page killed before an answer still counts, so it cannot nag on every start). */
export function noteShown(realLocal, now = Date.now()) {
  const record = readOffer(realLocal); if (!record) return null;
  const next = { ...record, offers: (record.offers || 0) + 1, lastOffer: now, state: record.state === "pending" ? "skipped" : record.state };
  return writeOffer(realLocal, next) ? next : record;
}
/** The person answered "no thanks": never offered again (Settings still has everything). */
export const noteNever = (realLocal) => setState(realLocal, "never");
/** The person turned encryption on (or off again themselves): never offered. */
export const noteChoice = (realLocal, state) => setState(realLocal, state === "off" ? "off" : "on");
function setState(realLocal, state) {
  const record = readOffer(realLocal); if (!record) return null;
  const next = { ...record, state }; delete next.setup;
  return writeOffer(realLocal, next) ? next : record;
}

/** A turn-on has started and has not finished: written BEFORE the vault header, cleared when the marker is written or a failed attempt removed its own vault. */
export function noteSetupStarted(realLocal, now = Date.now()) {
  const record = readOffer(realLocal) || { v: 1, profile: "existing", firstSeen: now, state: "none", offers: 0, lastOffer: 0 };
  return writeOffer(realLocal, { ...record, setup: { startedAt: now } });
}
export function noteSetupFinished(realLocal) {
  const record = readOffer(realLocal); if (!record || !record.setup) return;
  const next = { ...record }; delete next.setup; writeOffer(realLocal, next);
}
/** Did an earlier turn-on stop half way? Then a vault may already exist without its marker, and the same passphrase finishes the job (chat/vault/vault-store.mjs createAndMigrate resume). */
export const setupInterrupted = (realLocal) => Boolean(readOffer(realLocal)?.setup);
