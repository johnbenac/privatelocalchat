// SPDX-License-Identifier: AGPL-3.0-only
// Live speech capture: one entry point for "listen to the microphone and give me text", with the recogniser the person chose.
// Documented in docs/LIVE-CAPTURE.md; the dictation button, the voice call, voice notes and Roberta all start listening here.
//
//   const capture = createLiveCapture({ getMode, local });
//   const handle = capture.start({ lang, onText, onState, onEnd, onError });   // call it directly from a tap
//   handle.stop();    // finish: what was heard so far is recognised and delivered, then onEnd
//   handle.cancel();  // drop everything: nothing more is delivered (handle.abort() is the same)
//   handle.recogniser // "browser" | "local" | null (null: refused, nothing listened)
//
// Two recognisers, chosen by the person and never swapped for each other:
//   "browser"  runtime/voice-loop/recognition.mjs (the Web Speech API). Absent: refused with "browser-absent"; local is not tried.
//   "local"    runtime/voice-loop/cpu-recognition.mjs (microphone, voice detection, 16 kHz) and the downloaded Whisper model through
//              `local.transcribe`. Not downloaded: refused with "local-not-ready" before the microphone opens; the browser is not tried.
// The audio of the local path is held in memory, handed to the model on this device and dropped. This module makes no request.
import { startDictation as startBrowserRecognition, speechSupport } from "../../runtime/voice-loop/recognition.mjs";
import { startCpuDictation } from "../../runtime/voice-loop/cpu-recognition.mjs";

export const CLIP_MIN_SAMPLES = 4800;     // 0.3 s at 16 kHz: shorter is "nothing heard"
export const CLIP_MAX_SAMPLES = 480000;   // 30 s: a longer turn is recognised in equal pieces of at most 30 s

export const CAPTURE_MESSAGES = Object.freeze({
  "browser-absent": "This browser has no speech recognition, so dictation and voice calls are off. In Settings > Models > Speech input you can choose to recognise speech on this device instead.",
  "local-unsupported": "This browser cannot record and recognise speech on this device. It needs the microphone, audio processing and WebAssembly.",
  "local-not-ready": "The speech recognition files are not on this device yet. Download them in Settings > Models > Speech input, or choose the browser's recognition there.",
  "not-allowed": "This browser did not allow the microphone. Allow it for this site in your browser settings and try again.",
  "audio-capture": "The microphone could not be opened.",
  "local-memory": "There is not enough memory to recognise speech on this device. Unload a model in Settings > Models and try again.",
  "local-files-invalid": "The saved speech recognition files could not be read or did not pass their check. Download them again in Settings > Models > Speech input.",
  "local-timeout": "Recognising on this device took too long and was stopped. Try a shorter phrase.",
  "local-failed": "Speech could not be recognised on this device.",
});

const typed = (code, recogniser, cause) => Object.assign(new Error(CAPTURE_MESSAGES[code] || CAPTURE_MESSAGES["local-failed"], cause ? { cause } : undefined), { code, recogniser });

/** Why the local recogniser failed, in the typed codes above. `error` is what voice-loop's cpu-recognition reported. */
export function localFailure(error) {
  const code = error?.code, cause = error?.cause, inner = cause?.code;
  if (code === "not-allowed" || code === "audio-capture") return typed(code, "local", error);
  if (inner === "memory-over-budget") return typed("local-memory", "local", error);
  if (inner === "whisper-resource-invalid") return typed("local-files-invalid", "local", error);
  if (code === "engine-failed" && !cause) return typed("local-timeout", "local", error);
  return typed("local-failed", "local", error);
}

const localSupported = (win) => Boolean(win.navigator?.mediaDevices?.getUserMedia && (win.AudioContext || win.webkitAudioContext) && win.AudioWorkletNode && typeof win.WebAssembly === "object");

/** Cut a recorded turn into clips the model accepts: [] when shorter than 0.3 s, equal pieces of at most 30 s otherwise. Samples are made finite and within [-1, 1]. */
export function clipsOf(samples) {
  if (!samples || samples.length < CLIP_MIN_SAMPLES) return [];
  const pieces = Math.ceil(samples.length / CLIP_MAX_SAMPLES), size = Math.ceil(samples.length / pieces);
  const clips = [];
  for (let p = 0; p < pieces; p++) {
    const clip = new Float32Array(samples.subarray(p * size, Math.min(samples.length, (p + 1) * size)));
    for (let i = 0; i < clip.length; i++) { const v = clip[i]; clip[i] = Number.isFinite(v) ? Math.max(-1, Math.min(1, v)) : 0; }
    clips.push(clip);
  }
  return clips;
}

/**
 * deps:
 *   getMode()  -> "browser" | "local", read at every start (the person's choice, chat/voice/speech-input-choice.mjs)
 *   local      { ready() -> boolean (the files are on this device), transcribe(audio:{samples,sampleRate:16000}, {signal, onPhase('load'|'invoke')}) -> {text, finishReason} }, or null
 *   browser    { start(handlers), supported(win) } (default: the pinned voice-loop recognition)
 *   cpu        the pinned voice-loop startCpuDictation (replaceable by a test)
 *   win        the window (replaceable by a test)
 */
export function createLiveCapture({
  getMode = () => "browser", local = null, win = globalThis,
  browser = { start: startBrowserRecognition, supported: (w) => speechSupport(w).recognition },
  cpu = startCpuDictation,
} = {}) {
  /** { ok: true } or { ok: false, code, message }: whether `mode` could listen right now. Opens nothing. */
  function availability(mode = getMode()) {
    if (mode === "browser") return browser.supported(win) ? { ok: true } : { ok: false, code: "browser-absent", message: CAPTURE_MESSAGES["browser-absent"] };
    if (mode === "local") {
      if (!local || !localSupported(win)) return { ok: false, code: "local-unsupported", message: CAPTURE_MESSAGES["local-unsupported"] };
      if (!local.ready()) return { ok: false, code: "local-not-ready", message: CAPTURE_MESSAGES["local-not-ready"] };
      return { ok: true };
    }
    return { ok: false, code: "local-unsupported", message: "Unknown speech input mode." };
  }

  function start({ lang, onText, onState, onEnd, onError, mode = getMode() } = {}) {
    let state = "opening", dead = false, inner = null, recogniser = null;
    const setState = (next) => { if (dead) return; state = next; try { onState?.(next, { recogniser }); } catch { /* a listener must not break listening */ } };
    const finish = (next) => { if (dead) return; setState(next); dead = true; };
    const handle = {
      get recogniser() { return recogniser; }, get state() { return state; }, requested: mode,
      stop() { if (!dead) inner?.stop(); },
      cancel() { if (dead) return; setState("cancelled"); dead = true; inner?.abort?.(); },
      abort() { handle.cancel(); },
    };
    const refuse = (code, who) => {
      queueMicrotask(() => { if (dead) return; const error = typed(code, who); setState("failed"); dead = true; onError?.(error); });
      return handle;
    };
    const verdict = availability(mode);
    if (!verdict.ok) return refuse(verdict.code, mode);

    recogniser = mode;
    if (mode === "browser") {
      setState("listening");
      inner = browser.start({
        lang, win,
        onText: (r) => { if (!dead) onText?.(r); },
        onEnd: () => { if (dead) return; finish("ended"); onEnd?.(); },
        onError: (e) => { if (dead) return; const error = Object.assign(e instanceof Error ? e : new Error(String(e)), { recogniser: "browser" }); finish("failed"); onError?.(error); },
      });
      return handle;
    }

    const engine = {
      async transcribe(samples, { signal }) {
        const clips = clipsOf(samples);
        if (!clips.length) return { text: "" };
        setState("transcribing");
        const texts = [];
        for (const clip of clips) {
          signal.throwIfAborted();
          const result = await local.transcribe({ samples: clip, sampleRate: 16000 }, { signal, onPhase: (phase) => setState(phase === "load" ? "preparing" : "transcribing") });
          if (typeof result?.text !== "string") throw new TypeError("Expected transcription text");
          if (result.text.trim()) texts.push(result.text.trim());
        }
        return { text: texts.join(" ") };
      },
    };
    setState("listening");
    inner = cpu({
      engine, lang, win,
      onText: (r) => { if (!dead) onText?.(r); },
      onEnd: () => { if (dead) return; finish("ended"); onEnd?.(); },
      onError: (e) => { if (dead) return; const error = localFailure(e); finish("failed"); onError?.(error); },
    });
    return handle;
  }

  /** The same call as voice-loop's startDictation({ lang, onText, onEnd, onError }) -> { stop, abort }, so the call, the recorder and Roberta use it unchanged. */
  function startDictation(handlers = {}) {
    const { lang, onText, onEnd, onError, onState } = handlers;
    return start({ lang, onText, onEnd, onError, onState });
  }

  return { availability, start, startDictation, get mode() { return getMode(); } };
}
