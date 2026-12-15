import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveCapture, clipsOf, localFailure, CAPTURE_MESSAGES, CLIP_MIN_SAMPLES, CLIP_MAX_SAMPLES } from '../chat/voice/live-capture.mjs';
import { createSpeechInputChoice, SPEECH_INPUT_KEY } from '../chat/voice/speech-input-choice.mjs';
import { createSpeechInput } from '../chat/voice/speech-input.mjs';

// Everything here is a fake of the browser or of the model: these tests prove the routing, bounds, refusals and cancellation of
// chat/voice/live-capture.mjs, not recognition. Real recognition is tests/e2e/live-capture.e2e.mjs.
const win = { navigator: { mediaDevices: { getUserMedia() {} } }, AudioContext: class {}, AudioWorkletNode: class {}, WebAssembly };
const memory = (initial = {}) => { const m = new Map(Object.entries(initial)); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), m }; };
const tick = () => new Promise((r) => setTimeout(r, 0));

function fakes({ browserPresent = true, ready = true, mode = 'browser' } = {}) {
  const calls = { browser: [], cpu: [], transcribe: [], aborted: 0, stopped: 0 };
  const state = { mode, ready };
  const browser = {
    supported: () => browserPresent,
    start(h) { calls.browser.push(h); return { stop() { calls.stopped++; }, abort() { calls.aborted++; } }; },
  };
  const cpu = (h) => { calls.cpu.push(h); return { stop() { calls.stopped++; }, abort() { calls.aborted++; h.engine.signalAbort?.(); } }; };
  const local = { ready: () => state.ready, async transcribe(audio, options) { calls.transcribe.push(audio); options.onPhase?.('load'); options.onPhase?.('invoke'); return { text: ' hello there ', finishReason: 'stop' }; } };
  const capture = createLiveCapture({ getMode: () => state.mode, local, browser, cpu, win });
  return { capture, calls, state };
}

test('browser mode uses only the browser recogniser, reports it, and ends once', () => {
  const { capture, calls } = fakes();
  const log = [];
  const h = capture.start({ onText: (t) => log.push(['text', t]), onState: (s, i) => log.push(['state', s, i.recogniser]), onEnd: () => log.push(['end']), onError: (e) => log.push(['error', e.code]) });
  assert.equal(h.recogniser, 'browser');
  assert.equal(calls.cpu.length, 0);
  calls.browser[0].onText({ final: 'hi', interim: '' });
  calls.browser[0].onEnd(); calls.browser[0].onEnd();
  assert.deepEqual(log, [['state', 'listening', 'browser'], ['text', { final: 'hi', interim: '' }], ['state', 'ended', 'browser'], ['end']]);
});

test('an absent browser recogniser is refused with the honest message and local is not tried', async () => {
  const { capture, calls } = fakes({ browserPresent: false, ready: true });
  const errors = [];
  const h = capture.start({ onError: (e) => errors.push(e) });
  assert.equal(h.recogniser, null);
  await tick();
  assert.equal(errors.length, 1);
  assert.equal(errors[0].code, 'browser-absent');
  assert.equal(errors[0].message, CAPTURE_MESSAGES['browser-absent']);
  assert.match(errors[0].message, /no speech recognition/);
  assert.equal(calls.cpu.length, 0);
  assert.equal(calls.transcribe.length, 0);
  assert.equal(h.state, 'failed');
});

test('local mode with the files absent is refused before the microphone opens and the browser is not used', async () => {
  const { capture, calls } = fakes({ mode: 'local', ready: false });
  const errors = [];
  capture.start({ onError: (e) => errors.push(e) });
  await tick();
  assert.equal(errors[0].code, 'local-not-ready');
  assert.equal(errors[0].recogniser, 'local');
  assert.equal(calls.cpu.length, 0);
  assert.equal(calls.browser.length, 0);
});

test('local mode on a browser that cannot capture is refused, not handed to the browser recogniser', async () => {
  const calls = { browser: 0 };
  const capture = createLiveCapture({ getMode: () => 'local', local: { ready: () => true, transcribe() {} }, win: { navigator: {} }, browser: { supported: () => true, start() { calls.browser++; } }, cpu() { throw new Error('must not open'); } });
  const errors = [];
  capture.start({ onError: (e) => errors.push(e.code) });
  await tick();
  assert.deepEqual(errors, ['local-unsupported']);
  assert.equal(calls.browser, 0);
});

test('local mode records through voice-loop, recognises on the device and reports local as the recogniser', async () => {
  const { capture, calls } = fakes({ mode: 'local' });
  const log = [];
  const h = capture.start({ onText: (t) => log.push(['text', t]), onState: (s) => log.push(['state', s]), onEnd: () => log.push(['end']), onError: (e) => log.push(['error', e.code]) });
  assert.equal(h.recogniser, 'local');
  assert.equal(calls.browser.length, 0);
  const samples = new Float32Array(16000).fill(0.1);
  const result = await calls.cpu[0].engine.transcribe(samples, { signal: new AbortController().signal });
  assert.equal(result.text, 'hello there');
  calls.cpu[0].onText({ final: result.text, interim: '' }); calls.cpu[0].onEnd();
  assert.deepEqual(log, [['state', 'listening'], ['state', 'transcribing'], ['state', 'preparing'], ['state', 'transcribing'], ['text', { final: 'hello there', interim: '' }], ['state', 'ended'], ['end']]);
  assert.equal(calls.transcribe[0].sampleRate, 16000);
  assert.equal(calls.transcribe[0].samples.length, 16000);
});

test('clips are bounded to 0.3 to 30 seconds: too short is nothing heard, too long is cut into equal pieces', async () => {
  assert.deepEqual(clipsOf(new Float32Array(CLIP_MIN_SAMPLES - 1)), []);
  assert.equal(clipsOf(new Float32Array(CLIP_MIN_SAMPLES)).length, 1);
  assert.equal(clipsOf(new Float32Array(CLIP_MAX_SAMPLES)).length, 1);
  const long = clipsOf(new Float32Array(CLIP_MAX_SAMPLES + 1));
  assert.equal(long.length, 2);
  assert.ok(long.every((c) => c.length >= CLIP_MIN_SAMPLES && c.length <= CLIP_MAX_SAMPLES));
  assert.equal(long[0].length + long[1].length, CLIP_MAX_SAMPLES + 1);
  const dirty = clipsOf(Float32Array.from({ length: CLIP_MIN_SAMPLES }, (_, i) => (i === 0 ? NaN : i === 1 ? 7 : -7)))[0];
  assert.equal(dirty[0], 0); assert.equal(dirty[1], 1); assert.equal(dirty[2], -1);

  const { capture, calls } = fakes({ mode: 'local' });
  capture.start({});
  const signal = new AbortController().signal;
  assert.equal((await calls.cpu[0].engine.transcribe(new Float32Array(100), { signal })).text, '');
  assert.equal(calls.transcribe.length, 0, 'a 6 ms sound is not sent to the model');
  const text = (await calls.cpu[0].engine.transcribe(new Float32Array(CLIP_MAX_SAMPLES + 10), { signal })).text;
  assert.equal(calls.transcribe.length, 2);
  assert.equal(text, 'hello there hello there');
  assert.ok(calls.transcribe.every((a) => a.samples.length <= CLIP_MAX_SAMPLES));
});

test('cancel drops everything: no text, no end, no error after it, and the recogniser is aborted', async () => {
  for (const mode of ['browser', 'local']) {
    const { capture, calls } = fakes({ mode });
    const log = [];
    const h = capture.start({ onText: () => log.push('text'), onState: (s) => log.push(s), onEnd: () => log.push('end'), onError: () => log.push('error') });
    h.cancel();
    const inner = (mode === 'browser' ? calls.browser : calls.cpu)[0];
    inner.onText?.({ final: 'late', interim: '' }); inner.onEnd?.(); inner.onError?.(Object.assign(new Error('late'), { code: 'engine-failed' }));
    assert.equal(calls.aborted, 1);
    assert.deepEqual(log, ['listening', 'cancelled']);
    assert.equal(h.state, 'cancelled');
    h.cancel(); h.abort();
    assert.equal(calls.aborted, 1, 'cancelling twice aborts once');
  }
});

test('the abort signal reaches the model call so a cancel mid-recognition stops it', async () => {
  const seen = [];
  const local = { ready: () => true, transcribe: (_a, { signal }) => new Promise((_, reject) => { seen.push(signal); signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))); }) };
  let cpuHandlers;
  const capture = createLiveCapture({ getMode: () => 'local', local, win, cpu: (h) => { cpuHandlers = h; return { stop() {}, abort() {} }; } });
  capture.start({});
  const controller = new AbortController();
  const pending = cpuHandlers.engine.transcribe(new Float32Array(16000), { signal: controller.signal });
  controller.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(seen[0], controller.signal);
});

test('local failures are typed and say what to do in plain words', async () => {
  assert.equal(localFailure({ code: 'not-allowed' }).code, 'not-allowed');
  assert.equal(localFailure({ code: 'audio-capture' }).code, 'audio-capture');
  assert.equal(localFailure({ code: 'engine-failed', cause: { code: 'memory-over-budget' } }).code, 'local-memory');
  assert.equal(localFailure({ code: 'engine-failed', cause: { code: 'whisper-resource-invalid' } }).code, 'local-files-invalid');
  assert.equal(localFailure({ code: 'engine-failed' }).code, 'local-timeout');
  assert.equal(localFailure({ code: 'engine-failed', cause: new Error('x') }).code, 'local-failed');
  for (const message of Object.values(CAPTURE_MESSAGES)) assert.ok(!/[A-Z][a-z]+Error|undefined|\[object/.test(message), message);
  const { capture, calls } = fakes({ mode: 'local' });
  const log = [];
  capture.start({ onState: (s) => log.push(s), onError: (e) => log.push(e.code + ':' + e.recogniser) });
  calls.cpu[0].onError(Object.assign(new Error('x'), { code: 'engine-failed', cause: { code: 'memory-over-budget' } }));
  calls.cpu[0].onEnd();
  assert.deepEqual(log, ['listening', 'failed', 'local-memory:local']);
});

test('startDictation has the voice-loop shape so the call, the recorder and Roberta use it unchanged', () => {
  const { capture, calls } = fakes({ mode: 'browser' });
  const handle = capture.startDictation({ lang: 'en-GB', onText() {} });
  assert.equal(calls.browser[0].lang, 'en-GB');
  assert.equal(typeof handle.stop, 'function'); assert.equal(typeof handle.abort, 'function');
});

test('the choice is stored through the given storage, defaults to the browser and ignores junk', () => {
  const store = memory();
  const choice = createSpeechInputChoice({ storage: store });
  assert.equal(choice.mode, 'browser');
  const seen = [];
  choice.subscribe((m) => seen.push(m));
  choice.set('local');
  assert.deepEqual(JSON.parse(store.m.get(SPEECH_INPUT_KEY)), { mode: 'local' });
  assert.equal(createSpeechInputChoice({ storage: store }).mode, 'local');
  assert.throws(() => choice.set('cloud'), /unknown speech input mode/);
  assert.deepEqual(seen, ['local']);
  for (const junk of ['not json', '{"mode":"cloud"}', 'null', '[]']) assert.equal(createSpeechInputChoice({ storage: memory({ [SPEECH_INPUT_KEY]: junk }) }).mode, 'browser');
  const refusing = createSpeechInputChoice({ storage: { getItem() { return null; }, setItem() { throw new Error('private mode'); } } });
  refusing.set('local'); assert.equal(refusing.mode, 'local');
});

test('the controller never downloads by itself, downloads on the button, cancels, and removes', async () => {
  const log = [];
  let installed = false, release;
  const localModels = {
    async transcriptionStatus() { return { installed, bytes: installed ? 41845680 : 0, megabytes: 42, source: 'Test source' }; },
    installTranscription({ signal, onProgress }) { log.push('install'); onProgress(1, 2); return new Promise((resolve, reject) => { release = () => { installed = true; resolve(); }; signal.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError'))); }); },
    async removeTranscription() { log.push('remove'); installed = false; },
    async transcribeRecording() { return { text: '' }; },
  };
  const input = createSpeechInput({ choice: createSpeechInputChoice({ storage: memory() }), localModels: () => localModels, win });
  await tick(); await tick();
  assert.equal(input.snapshot().local.state, 'none');
  input.setMode('local');
  await tick();
  assert.equal(input.snapshot().mode, 'local');
  assert.deepEqual(log, [], 'choosing local downloads nothing');
  assert.equal(input.ready(), false);
  assert.equal(input.available(), true, 'the button stays, and says what to do');
  assert.equal(input.capture.availability().code, 'local-not-ready');

  const states = [];
  input.subscribe((s) => states.push(s.local.state));
  const download = input.download();
  await tick();
  assert.equal(input.snapshot().local.state, 'downloading');
  assert.equal(input.snapshot().local.progress, 0.5);
  input.cancel(); await download;
  assert.equal(input.snapshot().local.state, 'none');
  const second = input.download(); await tick(); release(); await second;
  assert.equal(input.snapshot().local.state, 'downloaded');
  assert.equal(input.ready(), true);
  await input.remove();
  assert.deepEqual(log, ['install', 'install', 'remove']);
  assert.equal(input.snapshot().local.state, 'none');
  input.setMode('browser');
  assert.equal(input.capture.availability().ok, false, 'no browser recogniser in this test window: and local is still not used');
  assert.equal(input.capture.availability().code, 'browser-absent');
});
