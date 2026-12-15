// SPDX-License-Identifier: AGPL-3.0-only
// "Is your phone on silent?" On an iPhone the side switch can mute a page's sound, and no web interface reports it, so the page asks: a dialog that plays a test tone
// when the person taps, asks "Did you hear it?", and stays (it comes back, ask() returns the same promise) until the person presses "Sound is on".
// The tone must go through the SAME route as the real voice (player.mjs), started inside the tap: `play` is given by the page.
// Everything the DOM needs is injected (`document`), and every text is set with textContent.

export const DEFAULT_TEXTS = Object.freeze({
  title: "Check your phone's sound",
  body: "If your phone is on silent you will not hear the voice. Flip the switch on the side of the phone so the orange is hidden, turn the volume up, then press the button.",
  play: "Play a test sound",
  playing: "Playing…",
  question: "Did you hear it?",
  yes: "Sound is on",
  again: "Play it again",
  failed: "The test sound could not be played. Check the volume and the switch on the side of the phone, then try again."
});

/** A short soft tone with a fade in and out (no click), mono Float32 at `sampleRate`. */
export function makeTestTone({ sampleRate = 24000, ms = 700, hz = 440, gain = 0.2 } = {}) {
  const n = Math.round(sampleRate * ms / 1000), out = new Float32Array(n), edge = Math.max(1, Math.round(sampleRate * 0.04));
  for (let i = 0; i < n; i++) out[i] = Math.sin(2 * Math.PI * hz * i / sampleRate) * gain * Math.min(1, i / edge, (n - 1 - i) / edge);
  return out;
}

/** The page's `play`: plays the tone through a player made by createPlayer() (createGaplessPlayer from player.mjs). Call it inside the tap. */
export const toneThrough = (createPlayer, tone = {}) => async () => { const p = createPlayer(); const samples = makeTestTone(tone); p.push(samples, tone.sampleRate || 24000); await p.finish(); };

export function createSoundCheck({ document, play, texts = {}, root = null }) {
  if (!document || typeof play !== "function") throw new TypeError("createSoundCheck needs a document and play()");
  const t = { ...DEFAULT_TEXTS, ...texts };
  let open = null, pending = null;
  const doc = document;
  const el = (tag, text, attrs = {}) => { const e = doc.createElement(tag); if (text != null) e.textContent = text; for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
  function build() {
    const overlay = el("div", null, { class: "soundcheck", role: "dialog", "aria-modal": "true", "aria-labelledby": "soundcheck-title" });
    const title = el("h2", t.title, { id: "soundcheck-title" }), body = el("p", t.body), status = el("p", "", { role: "status", "aria-live": "polite" });
    const playBtn = el("button", t.play, { type: "button" }), yes = el("button", t.yes, { type: "button" }); yes.hidden = true;
    const row = el("p", null, { class: "soundcheck-q" }); const question = el("span", t.question); row.append(question); row.hidden = true;
    overlay.append(title, body, playBtn, status, row, yes);
    playBtn.addEventListener("click", async () => {
      playBtn.disabled = true; status.textContent = t.playing;
      try { await play(); status.textContent = ""; row.hidden = false; yes.hidden = false; playBtn.textContent = t.again; yes.focus?.(); }
      catch { status.textContent = t.failed; }
      playBtn.disabled = false;
    });
    yes.addEventListener("click", () => { const done = open; open = null; overlay.remove(); const r = pending; pending = null; r?.(); void done; });
    // the dialog cannot be dismissed by Escape or a tap outside: only the button ends it
    overlay.addEventListener("keydown", (e) => { if (e.key === "Escape") e.preventDefault(); });
    (root || doc.body).append(overlay); playBtn.focus?.();
    return overlay;
  }
  return {
    /** Shows the dialog (once) and resolves when the person has pressed "Sound is on". Calling it again while it is open returns the same promise. */
    ask() { if (open) return open.promise; const promise = new Promise((resolve) => { pending = resolve; }); open = { promise, node: build() }; return promise; },
    get isOpen() { return Boolean(open); }
  };
}
