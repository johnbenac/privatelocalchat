// SPDX-License-Identifier: AGPL-3.0-only
import {hex} from './verify.mjs';
import {sha256} from './vendor/noble-hashes/2.4.0/sha2.js';
import {createDecoder, logMel} from './whisper-dsp.mjs';
import {WHISPER_MODEL_ID, WHISPER_REVISION, whisperFiles} from './whisper-manifest.mjs';
export {WHISPER_MODEL_ID, WHISPER_REVISION, WHISPER_NEEDS, whisperFiles} from './whisper-manifest.mjs';

const SAMPLE_RATE = 16000;
const MIN_SAMPLES = 4800;
const MAX_SAMPLES = 480000;
const ENCODER = 'onnx/encoder_model_quantized.onnx';
const DECODER = 'onnx/decoder_model_merged_quantized.onnx';
const SESSION_OPTIONS = {executionProviders: ['wasm']};
const typed = (code, message) => Object.assign(new Error(message), {name: 'WhisperError', code});

export function classifyWhisperError(error) {
  if (error?.name !== 'WhisperError') return undefined;
  const category = {
    'invalid-transcription-request': 'invalid-request',
    'whisper-model-unsupported': 'unsupported',
    'whisper-not-loaded': 'provider-unavailable',
    'whisper-busy': 'provider-unavailable',
    'whisper-resource-invalid': 'load-failed',
    'whisper-load-failed': 'load-failed',
    'whisper-inference-failed': 'runtime-fault'
  }[error.code];
  if (!category) return undefined;
  return {class: category, code: error.code, reason: error.code, advice: error.message,
    providerFault: category === 'runtime-fault', recoverable: false};
}

async function readExact(file, readVerified, signal, base) {
  try {
    const bytes = new Uint8Array(file.bytes);
    const hash = sha256.create();
    let offset = 0;
    try {
      const resource = await readVerified(file, {signal, base});
      for await (const part of resource) {
        signal.throwIfAborted();
        if (!(part instanceof Uint8Array) || part.length + offset > bytes.length) {
          throw new Error('Invalid resource chunk.');
        }
        bytes.set(part, offset);
        hash.update(part);
        offset += part.length;
      }
      if (offset !== bytes.length || hex(hash.digest()) !== file.sha256) {
        throw new Error('Unexpected resource digest.');
      }
    } finally {
      hash.destroy();
    }
    signal.throwIfAborted();
    return bytes;
  } catch {
    signal.throwIfAborted();
    throw typed('whisper-resource-invalid', 'A verified Whisper model file could not be read.');
  }
}

export function registerWhisper(registry, {loadOrt, readVerified} = {}) {
  if (typeof loadOrt !== 'function' || typeof readVerified !== 'function') {
    throw new TypeError('Whisper requires the shared ONNX loader and verified model reader.');
  }
  return registry.register('whisper', {
    kind: 'speech-recognition',
    group: 'speech-in',
    ops: ['transcribe'],
    engineVersions: ['whisper-tiny-en-q8/1'],
    license: 'AGPL-3.0-only',
    licenseNote: 'Optional Whisper tiny.en ONNX Q8 weights are Apache-2.0.',
    createAdapter() {
      let model, loading, active;

      return {
        async load(config = {}) {
          if (config.modelId !== WHISPER_MODEL_ID ||
              (config.modelBase !== undefined && typeof config.modelBase !== 'string')) {
            throw typed('whisper-model-unsupported', 'Select the explicitly configured Whisper revision.');
          }
          if (model || loading || active) throw typed('whisper-busy', 'Unload Whisper before loading again.');
          const controller = new AbortController();
          const {signal} = controller;
          const job = Promise.resolve().then(async () => {
            try {
              const ort = await loadOrt({signal, threads: 1});
              const files = new Map();
              for (const file of whisperFiles) files.set(file.path, await readExact(file, readVerified, signal, config.modelBase));
              const json = path => JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(files.get(path)));
              const decode = createDecoder(ort, json('config.json'), json('generation_config.json'), json('vocab.json'));
              const encoder = files.get(ENCODER);
              const decoder = files.get(DECODER);
              for (const graph of [encoder, decoder]) {
                signal.throwIfAborted();
                const session = await ort.InferenceSession.create(graph, SESSION_OPTIONS);
                await session.release();
              }
              signal.throwIfAborted();
              model = {ort, encoder, decoder, decode};
              return {modelId: WHISPER_MODEL_ID, capabilities: {kind: 'speech-recognition',
                operation: 'transcribe', sampleRate: SAMPLE_RATE, channels: 1, language: 'en',
                minSamples: MIN_SAMPLES, maxSamples: MAX_SAMPLES}};
            } catch (error) {
              signal.throwIfAborted();
              if (error?.name === 'WhisperError') throw error;
              throw typed('whisper-load-failed', 'Could not load the verified Whisper graphs.');
            }
          });
          loading = {controller, job};
          try { return await job; }
          finally { loading = undefined; }
        },

        async invoke(name, request, signal) {
          const {samples, sampleRate} = request ?? {};
          if (name !== 'transcribe' || sampleRate !== SAMPLE_RATE || !(samples instanceof Float32Array) ||
              samples.length < MIN_SAMPLES || samples.length > MAX_SAMPLES ||
              samples.some(sample => !Number.isFinite(sample) || Math.abs(sample) > 1) ||
              Object.keys(request).some(key => !['invocationId', 'samples', 'sampleRate'].includes(key))) {
            throw typed('invalid-transcription-request', 'Provide 0.3 to 30 seconds of normalized 16 kHz mono Float32 PCM.');
          }
          if (!model) throw typed('whisper-not-loaded', 'Load Whisper before transcribing.');
          if (active) throw typed('whisper-busy', 'Wait for the current transcription.');
          const controller = new AbortController();
          const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
          requestSignal.throwIfAborted();
          const {ort, encoder, decoder, decode} = model;
          const pcm = samples.slice();
          const job = Promise.resolve().then(async () => {
            let hidden;
            try {
              requestSignal.throwIfAborted();
              const encoderSession = await ort.InferenceSession.create(encoder, SESSION_OPTIONS);
              let features;
              try {
                requestSignal.throwIfAborted();
                features = new ort.Tensor('float32', logMel(pcm), [1, 80, 3000]);
                ({last_hidden_state: hidden} = await encoderSession.run({input_features: features}, ["last_hidden_state"]));
              } finally {
                features?.dispose();
                await encoderSession.release();
              }
              requestSignal.throwIfAborted();
              const decoderSession = await ort.InferenceSession.create(decoder, SESSION_OPTIONS);
              let result;
              try { result = await decode(decoderSession, hidden, requestSignal); }
              finally { await decoderSession.release(); }
              requestSignal.throwIfAborted();
              return result;
            } catch {
              requestSignal.throwIfAborted();
              throw typed('whisper-inference-failed', 'Local Whisper transcription failed.');
            } finally {
              hidden?.dispose();
            }
          });
          active = {controller, job};
          try { return await job; }
          finally { active = undefined; }
        },

        async unload() {
          model = undefined;
          const pending = [loading, active];
          for (const operation of pending) operation?.controller.abort();
          await Promise.allSettled(pending.map(operation => operation?.job));
        }
      };
    }
  });
}
