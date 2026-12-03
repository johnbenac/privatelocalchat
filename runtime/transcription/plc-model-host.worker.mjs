// The PLC consumer entry registers speech input alongside its existing engines.
import { createBudget } from '../providers/budget.mjs';
import { defaultRegistry } from '../providers/registry-core.mjs';
import { registerWhisper, classifyWhisperError } from '../providers/speech-whisper.mjs';
import { startHostWorker } from '../providers/worker-entry.mjs';
import { createWhisperResourceReader } from './whisper-artifacts.mjs';

let ortInstance;
async function loadSharedOrt({ signal }) {
  signal.throwIfAborted();
  ortInstance ||= import('../../chat/vendor/voice/ort.wasm.min.mjs').then(ort => {
    const wasmDir = new URL('../../chat/vendor/voice/', import.meta.url);
    ort.env.wasm.wasmPaths = {
      mjs: new URL('ort-wasm-simd-threaded.mjs', wasmDir).href,
      wasm: new URL('ort-wasm-simd-threaded.wasm', wasmDir).href,
    };
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    return ort;
  }).catch(error => { ortInstance = undefined; throw error; });
  const ort = await ortInstance;
  signal.throwIfAborted();
  return ort;
}

const registry = registerWhisper(defaultRegistry(), { loadOrt: loadSharedOrt, readVerified: createWhisperResourceReader() });
startHostWorker(registry, {
  budget: createBudget({ env: { deviceMemoryGB: navigator.deviceMemory } }),
  diagnostics: new URL(import.meta.url).searchParams.get('diagnostics') !== '0',
  hooks: { classifyError: classifyWhisperError },
});
