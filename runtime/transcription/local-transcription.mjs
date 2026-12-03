import { appConfig } from '../providers/app-config.mjs';
import { WHISPER_MODEL_ID, WHISPER_NEEDS, WHISPER_REVISION, whisperFiles } from '../providers/whisper-manifest.mjs';

const ENGINE = 'whisper';
const MB = Math.ceil(whisperFiles.reduce((bytes, file) => bytes + file.bytes, 0) / 1e6);

export function createLocalTranscription({ provider, memoryManager, config = appConfig }) {
  let active = false;
  function describe() {
    const source = config().activeSource();
    return source && { label: source.label, megabytes: MB };
  }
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
  return { describe, transcribe };
}
