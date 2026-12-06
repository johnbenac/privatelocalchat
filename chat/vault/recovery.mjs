// The recovery code: a one-time secret the person keeps somewhere safe, which opens the vault if the passphrase is forgotten.
// It is 160 random bits written as 8 groups of 4 letters and digits (Crockford base32: no I, L, O or U, so it is hard to misread). It is never stored:
// the vault keeps only a header wrap of the vault key sealed by a key derived from it (chat/vault/vault.mjs wrapRecovery). Pure: no DOM, no storage.

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const RECOVERY_BYTES = 20;
export const RECOVERY_CHARS = 32;

/** A new recovery code, shown to the person as XXXX-XXXX-... (8 groups of 4). */
export function generateRecoveryCode(random = (n) => crypto.getRandomValues(new Uint8Array(n))) {
  const bytes = random(RECOVERY_BYTES);
  let bits = 0, acc = 0, out = "";
  for (const b of bytes) { acc = (acc << 8) | b; bits += 8; while (bits >= 5) { out += ALPHABET[(acc >> (bits - 5)) & 31]; bits -= 5; } acc &= (1 << bits) - 1; }
  return out.match(/.{4}/g).join("-");
}

/** What was typed -> the 32 clean characters, or null if it cannot be a recovery code. Case, spaces and dashes do not matter; O reads as 0 and I or L as 1. */
export function normalizeRecoveryCode(text) {
  const clean = String(text ?? "").toUpperCase().replace(/[\s\-_.]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== RECOVERY_CHARS) return null;
  for (const ch of clean) if (!ALPHABET.includes(ch)) return null;
  return clean;
}

/** The 20 secret bytes behind a code (null for something that is not a code). */
export function recoverySecret(text) {
  const clean = normalizeRecoveryCode(text);
  if (!clean) return null;
  const out = new Uint8Array(RECOVERY_BYTES);
  let bits = 0, acc = 0, at = 0;
  for (const ch of clean) { acc = (acc << 5) | ALPHABET.indexOf(ch); bits += 5; if (bits >= 8) { out[at++] = (acc >> (bits - 8)) & 255; bits -= 8; acc &= (1 << bits) - 1; } }
  return out;
}

export const formatRecoveryCode = (text) => { const clean = normalizeRecoveryCode(text); return clean ? clean.match(/.{4}/g).join("-") : null; };
export const sameRecoveryCode = (a, b) => { const x = normalizeRecoveryCode(a), y = normalizeRecoveryCode(b); return Boolean(x && y && x === y); };
