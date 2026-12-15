// SPDX-License-Identifier: AGPL-3.0-only
// Speech input, as one controller: the person's choice (browser or on this device), the state of the downloaded recognition files, and the
// live capture (chat/voice/live-capture.mjs) that follows both. Settings > Models > Speech input draws `snapshot()` and calls the actions;
// chat/voice/voice-ui.mjs starts listening through `capture`. Nothing is downloaded except by `download()`, which only a button calls.
import { createLiveCapture } from "./live-capture.mjs";
import { createSpeechInputChoice } from "./speech-input-choice.mjs";

export function createSpeechInput({ choice = createSpeechInputChoice(), localModels = () => globalThis.localModels, win = globalThis, browser } = {}) {
  const listeners = new Set();
  // the files on this device, in the model vocabulary: none · downloading · downloaded · failed
  let local = { state: "none", bytes: 0, megabytes: null, source: null, progress: null, error: null, known: false };
  let task = null;
  const emit = () => { const snap = api.snapshot(); for (const fn of [...listeners]) { try { fn(snap); } catch { /* a listener must not break the controller */ } } };

  const supported = () => Boolean(win.navigator?.mediaDevices?.getUserMedia && (win.AudioContext || win.webkitAudioContext) && win.AudioWorkletNode && typeof win.WebAssembly === "object");
  const ready = () => local.state === "downloaded" && supported();

  let waits = 0;
  async function refresh() {
    if (task) return;
    if (!localModels() && waits++ < 30) { setTimeout(refresh, 1000); return; } // the model controller starts a little after the page
    try {
      const status = await localModels()?.transcriptionStatus?.();
      if (!status) { local = { ...local, state: "none", known: true }; }
      else local = { state: status.installed ? "downloaded" : "none", bytes: status.bytes, megabytes: status.megabytes, source: status.source, progress: null, error: null, known: true };
    } catch (error) { local = { ...local, state: "failed", error: error?.message || "Could not check the recognition files.", known: true }; }
    emit();
  }

  const capture = createLiveCapture({
    win, ...(browser ? { browser } : {}),
    getMode: () => choice.mode,
    local: { ready, transcribe: (audio, options) => localModels().transcribeRecording(audio, options) },
  });

  const api = {
    capture, choice,
    get mode() { return choice.mode; },
    /** Whether the microphone buttons make sense now: what `capture.availability()` says for the chosen mode, with the files still to be downloaded counting as available (the button then says what to do). */
    available() {
      const mode = choice.mode, verdict = capture.availability(mode);
      return verdict.ok || (mode === "local" && verdict.code === "local-not-ready");
    },
    /** Whether this browser could ever listen with the local recogniser (the choice is offered only then). */
    localSupported: supported,
    ready,
    snapshot() {
      const verdict = capture.availability();
      return {
        mode: choice.mode, browserAvailable: capture.availability("browser").ok, localSupported: supported(),
        local: { ...local, label: "Speech recognition (Whisper tiny, English)", ready: ready() },
        problem: verdict.ok ? null : verdict.message,
      };
    },
    setMode(mode) { choice.set(mode); if (mode === "local") void refresh(); },
    async download() {
      if (task) return;
      const controller = task = new AbortController();
      local = { ...local, state: "downloading", progress: 0, error: null };
      emit();
      try {
        await localModels().installTranscription({ signal: controller.signal, onProgress: (done, total) => { local = { ...local, progress: done / Math.max(1, total) }; emit(); } });
        task = null; await refresh();
      } catch (error) {
        task = null;
        if (controller.signal.aborted || error?.name === "AbortError") await refresh();
        else { local = { ...local, state: "failed", progress: null, error: error?.code === "no-source" ? error.message : "The recognition files could not be downloaded or did not pass their check. Check the model source and try again." }; emit(); }
      }
    },
    cancel() { task?.abort(); },
    async remove() {
      task?.abort(); task = null;
      try { await localModels()?.removeTranscription?.(); } catch { /* shown by the refresh */ }
      await refresh();
    },
    refresh,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  choice.subscribe(() => emit());
  void refresh();
  return api;
}
