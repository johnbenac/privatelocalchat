import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readTranscriptionWav } from '../chat/voice/local-transcription-wav.mjs';
import { createWhisperResourceReader } from '../runtime/transcription/whisper-artifacts.mjs';

function wav({ samples = 4800, channels = 1, sampleRate = 16000 } = {}) {
  const result = Buffer.alloc(44 + samples * 2);
  result.write('RIFF', 0); result.writeUInt32LE(result.length - 8, 4);
  result.write('WAVEfmt ', 8); result.writeUInt32LE(16, 16);
  result.writeUInt16LE(1, 20); result.writeUInt16LE(channels, 22);
  result.writeUInt32LE(sampleRate, 24); result.writeUInt32LE(sampleRate * 2 * channels, 28);
  result.writeUInt16LE(2 * channels, 32); result.writeUInt16LE(16, 34);
  result.write('data', 36); result.writeUInt32LE(samples * 2, 40);
  result.writeInt16LE(-32768, 44); result.writeInt16LE(32767, 46);
  return result;
}

test('bounded WAV parser returns normalized 16 kHz mono PCM and refuses malformed input', async () => {
  const result = await readTranscriptionWav(new Blob([wav()]));
  assert.equal(result.sampleRate, 16000);
  assert.equal(result.samples.length, 4800);
  assert.equal(result.samples[0], -1);
  assert.equal(result.samples[1], 32767 / 32768);
  const duplicateData = Buffer.concat([wav(), wav().subarray(36)]);
  duplicateData.writeUInt32LE(duplicateData.length - 8, 4);
  for (const invalid of [wav({ samples: 4799 }), wav({ samples: 480001 }), wav({ channels: 2 }),
    wav({ sampleRate: 22050 }), wav().subarray(0, 48), duplicateData, Buffer.alloc(49)]) {
    await assert.rejects(readTranscriptionWav(new Blob([invalid])), { code: 'invalid-wav' });
  }
});

const base = 'https://qualified.example/models/whisper/';
const content = 'verified fixture';
const hash = async blob => createHash('sha256').update(Buffer.from(await blob.arrayBuffer())).digest('hex');
const file = { path: 'asset.onnx', bytes: content.length, sha256: await hash(new Blob([content])) };
const read = async (reader, signal = new AbortController().signal) => {
  const chunks = [];
  for await (const chunk of reader(file, { base, signal })) chunks.push(chunk);
  return Buffer.concat(chunks).toString();
};

test('four concurrent readers and an aborted fetch keep one complete verified cache entry across 20 repeats', async () => {
  for (let trial = 0; trial < 20; trial++) {
    const entries = new Map();
    const cacheStorage = { async open() {
      return {
        match: async key => entries.get(key)?.clone(),
        async put(key, response) {
          // Cache put only publishes the whole body, as in the browser.
          assert.equal(await response.clone().text(), content);
          entries.set(key, response);
        },
      };
    } };
    const killed = new AbortController();
    let arrivals = 0, release;
    const barrier = new Promise(resolve => { release = resolve; });
    const fetchFile = async (_, { signal }) => {
      if (++arrivals === 4) { killed.abort(); release(); }
      await barrier;
      signal.throwIfAborted();
      return new Response(content);
    };
    const create = fetchFile => createWhisperResourceReader({ cacheStorage, fetchFile, origin: 'https://app.example', digest: hash });
    const results = await Promise.allSettled(Array.from({ length: 4 }, (_, index) => read(create(fetchFile), index === 0 ? killed.signal : undefined)));
    assert.equal(results[0].reason.name, 'AbortError');
    assert.deepEqual(results.slice(1).map(result => result.value), [content, content, content]);
    assert.equal(entries.size, 1);
    assert.equal(await read(create(() => { throw new Error('Cache hit must stay offline.'); })), content);
  }
});

test('oversized or wrong model bytes never reach persistent cache', async () => {
  let writes = 0;
  const cacheStorage = { open: async () => ({ match: async () => null, put: async () => { writes++; } }) };
  for (const bad of [content + 'x', 'x'.repeat(content.length)]) {
    const reader = createWhisperResourceReader({ cacheStorage, fetchFile: async () => new Response(bad), digest: hash });
    await assert.rejects(read(reader));
  }
  assert.equal(writes, 0);
});

test('cancellation waiting for model preparation delivers no audio invocation and releases the lease', async () => {
  const { createLocalTranscription } = await import('../runtime/transcription/local-transcription.mjs');
  let ready, started, unloaded = 0, released = 0, invokes = 0;
  const preparing = new Promise(resolve => { started = resolve; });
  const controller = new AbortController();
  const engine = {
    loadEngine: () => new Promise(resolve => { ready = resolve; started(); }),
    unloadEngine: async () => { unloaded++; },
    invoke() { invokes++; assert.fail('cancelled recording must not be dispatched'); },
  };
  const model = createLocalTranscription({
    provider: async () => engine,
    memoryManager: async () => ({
      register: () => () => {},
      notify() {},
      acquire: async () => ({ release() { released++; } }),
    }),
    config: () => ({ modelRoot: () => 'https://qualified.example/models/' }),
  });
  const pending = model.transcribe({ samples: new Float32Array(4800), sampleRate: 16000 }, { signal: controller.signal });
  await preparing;
  controller.abort();
  ready();
  await assert.rejects(pending, { name: 'AbortError' });
  assert.deepEqual({ unloaded, released, invokes }, { unloaded: 1, released: 1, invokes: 0 });
});

test('saved-file status reads only the cache, saving verifies and stores each file, forgetting removes them', async () => {
  const { whisperSaved, whisperSave, whisperForget } = await import('../runtime/transcription/whisper-artifacts.mjs');
  const entries = new Map();
  const cacheStorage = { async open() {
    return { match: async key => entries.get(key)?.clone(), put: async (key, response) => { entries.set(key, response); }, delete: async key => entries.delete(key) };
  } };
  let fetches = 0;
  const fetchFile = async () => { fetches++; return new Response(content); };
  const root = 'https://qualified.example/models/whisper/';
  assert.deepEqual(await whisperSaved([file], root, { cacheStorage }), { bytes: 0, complete: false });
  assert.equal(fetches, 0, 'asking what is saved fetches nothing');
  const progress = [];
  await whisperSave([file], root, { readVerified: createWhisperResourceReader({ origin: 'https://qualified.example', cacheStorage, fetchFile, digest: hash }), onProgress: (done, total) => progress.push([done, total]) });
  assert.deepEqual(progress, [[content.length, content.length]]);
  assert.deepEqual(await whisperSaved([file], root, { cacheStorage }), { bytes: content.length, complete: true });
  await whisperForget([file], root, { cacheStorage });
  assert.equal((await whisperSaved([file], root, { cacheStorage })).complete, false);
  const stopped = new AbortController(); stopped.abort();
  await assert.rejects(whisperSave([file], root, { signal: stopped.signal, readVerified: createWhisperResourceReader({ cacheStorage, fetchFile, digest: hash }) }), { name: 'AbortError' });
});
