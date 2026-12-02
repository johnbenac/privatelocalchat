import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { characterAudio, createAttributedAudio, verifiedAudio } from '../chat/voice/attributed-audio.mjs';
import { reviewCharacterPackageFile } from '../chat/characters/character-package.mjs';

const bex = await readFile(new URL('../vendor/authored-profiles/authored-profiles/examples/bex.bundle.json', import.meta.url), 'utf8');
const opened = await reviewCharacterPackageFile(bex);
assert.equal(opened.ok, true);
const [cue] = characterAudio({ candidate: opened.candidate, record: { preview: { name: 'Bex' } } });

test('Bex cue retains the named artist, licence and literal no-words alternative', async () => {
  assert.equal(cue.kind, 'Prepared audio');
  assert.equal(cue.speaker, 'Bex');
  assert.equal(cue.author, 'T415 original synthetic fixture');
  assert.equal(cue.license, 'CC0-1.0');
  assert.match(cue.alt, /contains no spoken words/);
  assert.equal(cue.text, undefined);
  assert.equal(cue.resource.sha256, 'sha256:f7236308298644cf4a743afa71bd2019f62aca4b87a7f8343d0d534a9af7c266');
  const { samples, rate } = await verifiedAudio(cue);
  assert.equal(samples.length / rate, 0.1);
  assert.ok(samples.some(value => Math.abs(value) > 0.01));
});

test('refuses changed/missing/oversize/unsupported bytes and matching hash with arbitrary content', async () => {
  await assert.rejects(verifiedAudio({ ...cue, bytes: () => new Uint8Array(3) }), /declared size/);
  const bytes = cue.bytes();
  bytes[30] ^= 1;
  await assert.rejects(verifiedAudio({ ...cue, bytes: () => bytes }), /SHA-256/);
  const sha256 = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  await assert.rejects(verifiedAudio({ ...cue, resource: { ...cue.resource, sha256 }, bytes: () => bytes }), /PCM WAV/);
  await assert.rejects(verifiedAudio({ ...cue, required: true, resource: null }), /Required audio/);
  await assert.rejects(verifiedAudio({ ...cue, resource: { ...cue.resource, size: 15 * 1024 ** 2 } }), /limit/);
  await assert.rejects(verifiedAudio({ ...cue, resource: { ...cue.resource, mediaType: 'audio/ogg' } }), /format/);
});

const turn = () => new Promise(resolve => setImmediate(resolve));
function rig({ state = 'running', voiceWindow } = {}) {
  let chunks = 0, voice = 'kitten', hooks = new Set();
  const jobs = [];
  const notes = [];
  const ctl = {
    snapshot: () => ({ selected: voice }), subscribe: fn => { hooks.add(fn); return () => hooks.delete(fn); },
    route: () => ({ engine: { speak: (text, options) => new Promise(done => jobs.push({ options, done })) } })
  };
  const playback = createAttributedAudio({
    loadVoiceChoice: async () => ctl, voiceWindow,
    createContext: () => ({ state, resume() {}, async close() { this.state = 'closed'; } }),
    playerFor: () => ({ push: () => { chunks++; }, stop() {}, async finish() {} })
  });
  return {
    playback, jobs, notes, get chunks() { return chunks; },
    report: (...args) => notes.push(args),
    voice: next => { voice = next; for (const hook of [...hooks]) hook(); }
  };
}
const text = { kind: 'Generated speech', speaker: 'Bex', text: 'A scripted utterance.' };

test('a blocked audio context reports refusal and exposes deliberate system fallback', async () => {
  const r = rig({ state: 'suspended' });
  r.playback.play(text, r.report);
  await turn();
  assert.match(r.notes.at(-1)[0], /blocked/);
  assert.equal(r.notes.at(-1)[2], true);
  assert.equal(r.jobs.length, 0);
});

test('20 interleavings: superseded, scope-revoked and voice-changed jobs cannot play late chunks', async () => {
  for (let repeat = 0; repeat < 20; repeat++) {
    const r = rig();
    r.playback.play(text, r.report);
    await turn();
    let current = true;
    r.playback.play(text, r.report, { current: () => current });
    await turn();
    r.jobs[0].options.onChunk(new Float32Array([1]), 16000);
    r.jobs[0].done();
    current = false;
    r.jobs[1].options.onChunk(new Float32Array([1]), 16000);
    r.jobs[1].done();
    await turn();
    r.playback.play(text, r.report);
    await turn();
    r.voice('os');
    r.jobs[2].options.onChunk(new Float32Array([1]), 16000);
    r.jobs[2].done();
    await turn();
    assert.equal(r.chunks, 0);
    assert.match(r.notes.at(-1)[0], /stopped/);
  }
});

test('retargeting after a chunk has already started stops current playback', async () => {
  const r = rig();
  let current = true;
  r.playback.play(text, r.report, { current: () => current });
  await turn();
  r.jobs[0].options.onChunk(new Float32Array([0.25]), 16000);
  assert.equal(r.chunks, 1);
  current = false;
  await new Promise(resolve => r.jobs[0].options.signal.addEventListener('abort', resolve, { once: true }));
  r.jobs[0].options.onChunk(new Float32Array([0.25]), 16000);
  r.jobs[0].done();
  await turn();
  assert.equal(r.chunks, 1);
  assert.match(r.notes.at(-1)[0], /no longer available/);
});

test('explicit system fallback speaks the same text and stop during voice discovery cannot speak or cancel', async () => {
  let available = [];
  let cancels = 0;
  const words = [];
  const synth = Object.assign(new EventTarget(), {
    getVoices: () => available,
    speak(utterance) { words.push(utterance.text); utterance.onstart(); utterance.onend(); },
    cancel() { cancels++; }
  });
  const voiceWindow = {
    speechSynthesis: synth,
    SpeechSynthesisUtterance: class { constructor(text) { this.text = text; } }
  };
  const r = rig({ state: 'suspended', voiceWindow });
  r.playback.play(text, r.report);
  await turn();
  assert.equal(r.notes.at(-1)[2], true);
  const pending = r.playback.play(text, r.report, { system: true });
  await turn();
  pending.stop();
  available = [{ localService: true, lang: 'en', voiceURI: 'fixture' }];
  synth.dispatchEvent(new Event('voiceschanged'));
  await turn();
  assert.deepEqual(words, []);
  assert.equal(cancels, 0);
  r.playback.play(text, r.report, { system: true });
  await turn();
  assert.deepEqual(words, [text.text]);
  assert.match(r.notes.at(-1)[0], /finished/);
  assert.equal(r.chunks, 0);
});
