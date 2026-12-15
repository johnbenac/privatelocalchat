import { appConfig } from '../providers/app-config.mjs';
import { createWhisperResourceReader, whisperSaved, whisperSave, whisperForget } from './whisper-artifacts.mjs';
import { WHISPER_MODEL_ID, WHISPER_NEEDS, WHISPER_REVISION, whisperFiles } from '../providers/whisper-manifest.mjs';

const ENGINE = 'whisper';
const MB = Math.ceil(whisperFiles.reduce((bytes, file) => bytes + file.bytes, 0) / 1e6);

export function createLocalTranscription({ provider, memoryManager, config = appConfig }) {
  let active = false;
  function describe() {
    const source = config().activeSource();
    return source && { label: source.label, megabytes: MB };
  }
  const baseUrl = () => new URL(`Whisper-tiny.en-ONNX-q8/${WHISPER_REVISION}/`, config().modelRoot()).href;
  /** What is saved on this device: { source, megabytes, bytes, installed }. Reads no model file. */
  async function status({ cacheStorage } = {}) {
    const source = describe();
    if (!source) return { source: null, megabytes: MB, bytes: 0, installed: false };
    const saved = await whisperSaved(whisperFiles, baseUrl(), { cacheStorage });
    return { source: source.label, megabytes: MB, bytes: saved.bytes, installed: saved.complete };
  }
  /** Download and verify the files so a later use needs no connection. Only the person's own action calls this. */
  async function install({ signal, onProgress, readVerified, cacheStorage } = {}) {
    if (!describe()) throw Object.assign(new Error('There is no configured source for the recognition files.'), { code: 'no-source' });
    await whisperSave(whisperFiles, baseUrl(), { signal, onProgress, readVerified: readVerified || createWhisperResourceReader({ cacheStorage }) });
  }
  async function remove({ cacheStorage } = {}) { await whisperForget(whisperFiles, baseUrl(), { cacheStorage }); }
  async function transcribe(audio, { signal, onPhase } = {}) {
    if (active) throw new Error('Transcription is already running.');
    active = true;
    let client, lease, unregister, phase = 'unloaded';
    try {
      const base = new URL(`Whisper-tiny.en-ONNX-q8/${WHISPER_REVISION}/`, config().modelRoot()).href;
      signal?.throwIfAborted();
      const memory = await memoryManager();
      unregister = memory?.register({
        id: 'whisper-recognition', kind: 'speech', label: 'Local transcription',
        state: () => phase, isBusy: () => phase === 'busy' || phase === 'loading',
        unload: async () => { if (phase === 'busy') await client?.unloadEngine(ENGINE); },
        estimateBytes: () => WHISPER_NEEDS.steadyBytes,
      });
      lease = await memory?.acquire('whisper-recognition', { signal });
      signal?.throwIfAborted();
      client = await provider();
      signal?.throwIfAborted();
      phase = 'loading';
      memory?.notify();
      onPhase?.('load');
      await client.loadEngine(ENGINE, { modelId: WHISPER_MODEL_ID, modelBase: base }, { needs: WHISPER_NEEDS });
      phase = 'busy';
      memory?.notify();
      signal?.throwIfAborted();
      onPhase?.('invoke');
      const request = { ...audio, invocationId: crypto.randomUUID() };
      const terminal = await client.invoke(ENGINE, 'transcribe', request, { signal, transfer: [audio.samples.buffer] }).done;
      signal?.throwIfAborted();
      if (terminal.type === 'invoke-aborted') throw new DOMException('Transcription stopped.', 'AbortError');
      if (terminal.type !== 'invoke-completed') {
        throw Object.assign(new Error(terminal.error?.message || 'Transcription failed.'), terminal.error);
      }
      return terminal.result;
    } finally {
      try { if (phase === 'busy') await client.unloadEngine(ENGINE); }
      finally { lease?.release(); unregister?.(); active = false; }
    }
  }
  return { describe, status, install, remove, transcribe };
}
