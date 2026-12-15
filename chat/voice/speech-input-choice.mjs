// SPDX-License-Identifier: AGPL-3.0-only
// How speech is recognised, as the person chose it (Settings > Models > Speech input). Two modes, never a fallback between them:
//   "browser"  the browser's or system's own recogniser (the default; the browser may send audio to its speech service)
//   "local"    downloaded Whisper on this device (the audio never leaves the page)
// The key `plc.speechInput.v1` has this module as its only owner. Anything unreadable or unknown means "browser", the default.
import { appLocal } from "../vault/vault-store.mjs";

export const SPEECH_INPUT_KEY = "plc.speechInput.v1";
export const SPEECH_INPUT_MODES = Object.freeze(["browser", "local"]);

export function createSpeechInputChoice({ storage = appLocal } = {}) {
  const listeners = new Set();
  const read = () => {
    try { const r = JSON.parse(storage?.getItem(SPEECH_INPUT_KEY)); return SPEECH_INPUT_MODES.includes(r?.mode) ? r.mode : "browser"; } catch { return "browser"; }
  };
  let mode = read();
  return {
    get mode() { return mode; },
    /** Choose a mode. The choice lasts this page even where storage is refused (private mode). */
    set(next) {
      if (!SPEECH_INPUT_MODES.includes(next)) throw new Error("unknown speech input mode: " + next);
      mode = next;
      try { storage?.setItem(SPEECH_INPUT_KEY, JSON.stringify({ mode })); } catch { /* kept for this page only */ }
      for (const fn of [...listeners]) { try { fn(mode); } catch { /* a listener must not break the choice */ } }
    },
    /** Read the stored choice again (the vault was opened or locked). */
    reload() { const before = mode; mode = read(); if (mode !== before) for (const fn of [...listeners]) { try { fn(mode); } catch { /* ignore */ } } },
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
