// Only immutable, verified public model files can be stored here. Audio and text
// never enter this reader or its cache. Concurrent puts have identical bytes.
import { candidatesFor, fetchVerified } from '../providers/sources-core.mjs';
import { sha256OfBlob } from '../providers/hash-blob.mjs';

export function createWhisperResourceReader({
  origin = globalThis.location?.origin,
  cacheStorage = globalThis.caches,
  fetchFile = globalThis.fetch,
  digest = sha256OfBlob,
} = {}) {
  return async function* readVerified(file, { signal, base }) {
    const root = new URL(base);
    if (!root.pathname.endsWith('/') || root.username || root.password || root.search || root.hash ||
        (root.protocol !== 'https:' && root.origin !== origin)) throw new Error('Invalid model source.');
    const address = new URL(file.path, root);
    if (address.origin !== root.origin || !address.pathname.startsWith(root.pathname)) throw new Error('Invalid model file path.');
    const url = address.href;
    const key = new URL(url);
    key.searchParams.set('plc-whisper-sha256', file.sha256);
    const hash = blob => digest(blob, { signal });
    const cache = await cacheStorage?.open('plc-whisper-models-v1').catch(() => null);
    const hit = await cache?.match(key.href).catch(() => null);
    let blob = await hit?.blob().catch(() => null);
    if (!blob || blob.size !== file.bytes || await hash(blob) !== file.sha256) {
      const spec = { ...file, url, rel: null };
      const fetched = await fetchVerified(spec, candidatesFor(spec), {
        async fetch(requested, options) {
          const response = await fetchFile(requested, { ...options, redirect: 'error' });
          if (!response.ok || !response.body) return response;
          let bytes = 0;
          const bounded = response.body.pipeThrough(new TransformStream({
            transform(chunk, controller) {
              bytes += chunk.byteLength;
              if (bytes > file.bytes) throw new Error('Oversized model file.');
              controller.enqueue(chunk);
            },
          }));
          return new Response(bounded, { status: response.status, headers: response.headers });
        },
      }, { hash, signal });
      blob = fetched.blob;
      signal.throwIfAborted();
      await cache?.put(key.href, new Response(blob)).catch(() => {});
    }
    signal.throwIfAborted();
    const reader = blob.stream().getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        signal.throwIfAborted();
        yield value;
      }
    } finally { await reader.cancel().catch(() => {}); }
  };
}

// What is saved on this device, without reading any model file into memory: the cache entry exists and has the pinned size.
// The digest is checked again whenever the files are read for use, so a damaged entry fails loudly there instead of passing here.
const cacheKey = (base, file) => {
  const key = new URL(file.path, base);
  key.searchParams.set('plc-whisper-sha256', file.sha256);
  return key.href;
};

export async function whisperSaved(files, base, { cacheStorage = globalThis.caches } = {}) {
  const cache = await cacheStorage?.open('plc-whisper-models-v1').catch(() => null);
  if (!cache) return { bytes: 0, complete: false };
  let bytes = 0, complete = true;
  for (const file of files) {
    const hit = await cache.match(cacheKey(base, file)).catch(() => null);
    const blob = await hit?.blob().catch(() => null);
    if (blob && blob.size === file.bytes) bytes += blob.size; else complete = false;
  }
  return { bytes, complete };
}

/** Fetch and verify every file (the reader saves each one); `onProgress(bytesDone, bytesTotal)` after each file. */
export async function whisperSave(files, base, { signal = new AbortController().signal, readVerified = createWhisperResourceReader(), onProgress } = {}) {
  const total = files.reduce((n, f) => n + f.bytes, 0);
  let done = 0;
  for (const file of files) {
    signal?.throwIfAborted();
    for await (const part of readVerified(file, { signal, base })) { void part; }
    done += file.bytes;
    onProgress?.(done, total);
  }
}

export async function whisperForget(files, base, { cacheStorage = globalThis.caches } = {}) {
  const cache = await cacheStorage?.open('plc-whisper-models-v1').catch(() => null);
  for (const file of files) await cache?.delete(cacheKey(base, file)).catch(() => {});
}
