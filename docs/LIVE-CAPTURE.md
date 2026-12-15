# Live speech capture (`chat/voice/live-capture.mjs`)

One entry point for "listen to the microphone and give me text", used by dictation, the voice call, voice notes and Roberta, and written so that
another page can use it too. The person chooses how speech is recognised (task T1977); this module follows that choice and never overrides it.

## The two recognisers

| Mode (`plc.speechInput.v1`) | What runs | Where the audio goes |
| --- | --- | --- |
| `browser` (default) | the Web Speech API through `runtime/voice-loop/recognition.mjs` | wherever the browser sends it (Apple's service on an iPhone, Google's in Chrome) |
| `local` | `runtime/voice-loop/cpu-recognition.mjs` (microphone, voice detection, 16 kHz) and the downloaded Whisper model (`runtime/providers/speech-whisper.mjs`, through `runtime/transcription/local-transcription.mjs`) | nowhere: held in memory, recognised in the model worker on this device, dropped. The module makes no request. |

Rules, each covered by a test:

* The mode is the person's, set in Settings > Models > Speech input. Default `browser`. Nothing is switched for them, and choosing `local` downloads nothing: the files come only from the Download button.
* **No silent fallback, either way.** `browser` mode with no browser recogniser is refused (`browser-absent`); the local one is not tried. `local` mode with the files absent, or a browser that cannot capture, is refused (`local-not-ready`, `local-unsupported`) before the microphone opens; the browser recogniser is not tried.
* With no browser recogniser and the default mode, the Dictate and Voice call buttons are not drawn (as before) and Settings says the browser has none and offers "On this device" as a choice.
* Local clips are bounded to 0.3 to 30 seconds of 16 kHz mono (the model's contract): a sound shorter than 0.3 s is "nothing heard", a longer turn is cut into equal pieces of at most 30 s and the texts joined. Samples are made finite and clamped to [-1, 1].
* One utterance per `start` (it ends at about 1.4 s of silence, or at 30 s). The voice call listens again by itself; dictation ends after the phrase.
* Memory: while a clip is recognised the model registers as the resident `whisper-recognition` with the memory manager (so "One model at a time" unloads the others), and is released afterwards. It is loaded again for the next clip.

## Interface

```js
import { createLiveCapture } from "./chat/voice/live-capture.mjs";
const capture = createLiveCapture({ getMode, local, browser?, cpu?, win? });
```

* `getMode() -> "browser" | "local"`: read at every start.
* `local = { ready() -> boolean, transcribe({ samples: Float32Array, sampleRate: 16000 }, { signal, onPhase }) -> Promise<{ text, finishReason }> }`. `ready()` says the files are on this device. In the app this is `window.localModels.transcribeRecording`.
* `browser`, `cpu`, `win` default to the pinned voice-loop recognition, `startCpuDictation` and `globalThis`; tests replace them.

`capture.availability(mode?) -> { ok: true } | { ok: false, code, message }`: whether that mode could listen now. Opens nothing.

`capture.start({ lang, onText, onState, onEnd, onError, mode? }) -> handle`. Call it directly from a tap (WebKit shows the microphone prompt only for a request made inside the gesture).

| Callback | Called with |
| --- | --- |
| `onText({ final, interim })` | words as they arrive (local: one `final`, no `interim`) |
| `onState(state, { recogniser })` | `listening` (as soon as the microphone is requested; a refusal then arrives as `failed`), `preparing` (local: loading the model), `transcribing` (local), then exactly one of `ended`, `failed`, `cancelled` |
| `onEnd()` | the turn finished normally |
| `onError(error)` | `error.code`, `error.message` (plain words), `error.recogniser` (`"browser"` or `"local"`). Never after `cancel`. A refusal is delivered asynchronously. |

`handle`:

* `handle.stop()`: finish. What was heard so far is recognised and delivered, then `onEnd`.
* `handle.cancel()` (alias `abort()`): drop everything. The microphone is released, a running recognition is aborted, and nothing more is delivered (the one `cancelled` state excepted).
* `handle.recogniser`: which recogniser actually ran, `"browser"`, `"local"`, or `null` when the start was refused and nothing listened. `handle.requested` is the mode asked for; `handle.state` the last state.

`capture.startDictation({ lang, onText, onEnd, onError, onState }) -> { stop, abort }` has the shape of voice-loop's `startDictation`, so the voice call, the recorder and Roberta use it unchanged; `chat/voice/speech.mjs` exports it as `startDictation` once the page has given it the capture (`setLiveCapture`).

Error codes: `browser-absent`, `local-unsupported`, `local-not-ready`, `not-allowed`, `audio-capture`, `local-memory`, `local-files-invalid`, `local-timeout`, `local-failed`; the plain-word text of each is `CAPTURE_MESSAGES`. Browser-mode errors keep the Web Speech codes (`not-allowed`, `service-not-allowed`, `network`, ...).

## Using it from another page

The module has no page dependencies. `createSpeechInput({ choice, localModels, win })` (`chat/voice/speech-input.mjs`) builds the capture from the person's stored choice and `window.localModels`, and gives Settings its snapshot and the Download, Cancel and Remove actions; a page that only needs listening can call `createLiveCapture` with its own `getMode` and `local`. The choice key `plc.speechInput.v1` has one owner, `chat/voice/speech-input-choice.mjs`.

## What is and is not proven

* Proven in real Chromium (`node scripts/e2e.mjs live-capture`, fake microphone playing a synthetic sentence, the real Whisper model from the project CDN): on-device recognition of the sentence, with every request during recognition a bodyless GET to the page's own origin; refusal with the files absent (nothing downloaded, microphone not opened, browser recogniser not started); cancel mid-clip (microphone released, nothing delivered); browser mode never touching the local path; removal returning local mode to a refusal.
* Unit tests with fakes (`tests/live-capture.test.mjs`, `tests/local-transcription.test.mjs`): routing, bounds, typed errors, cancellation, the controller's download rules.
* **Not proven: Safari and iPhone.** `getUserMedia`, AudioWorklet and WebAssembly in iOS Safari, the microphone prompt inside the tap, background suspension, memory limits and the speed of Whisper tiny on a phone have not been tried. Roberta reads whether speech input exists once, when the page loads, so a change of mode reaches Roberta's listening on the next load; the microphone buttons follow at once.
