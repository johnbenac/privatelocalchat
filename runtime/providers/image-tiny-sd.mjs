import {generate, makeTokenizer} from './tiny-sd-pipeline.mjs';

const graphs = [
  ['text', 'text_encoder/model.onnx'],
  ['unet', 'unet/model.onnx'],
  ['vae', 'vae_decoder/model.onnx'],
];
const sampler = 'ddim-tiny-sd/1';

function invalid(message) {
  return Object.assign(new Error(message), {name: 'ConfigError', code: 'bad-config'});
}

// The repo's own refusal for a stored file that is not what the manifest pins (code cache-corrupt: the host offers Repair).
function corrupt(message) {
  return Object.assign(new Error(message), {name: 'SourceError', code: 'cache-corrupt'});
}

/**
 * Reads one graph. A graph stored whole is one verified read. A graph stored as PARTS (manifest.view.joins) is read part by part through the same verified
 * reader, laid end to end in the order the join names into ONE buffer (onnxruntime-web opens a graph from one buffer), and the whole is checked against the join's size and
 * SHA-256 by the consumer's hash function. Each part is dropped as soon as it is copied, so at most the whole and one part are alive together. Any size or digest that is not
 * the pinned one is refused as cache-corrupt and nothing is returned.
 */
export async function readGraph(path, {artifacts, joins, readVerified, hashBytes, signal}) {
  const join = joins.get(path);
  if (!join) return readVerified(artifacts.get(path), {signal});
  const out = new Uint8Array(join.bytes);
  let offset = 0;
  for (const name of join.parts) {
    signal?.throwIfAborted();
    const artifact = artifacts.get(name);
    let part = await readVerified(artifact, {signal});
    if (!(part instanceof Uint8Array) || part.length !== artifact.bytes) {
      throw corrupt(`size mismatch for ${name}: got ${part?.length} bytes, the manifest says ${artifact.bytes}`);
    }
    if (offset + part.length > out.length) throw corrupt(`size mismatch for ${path}: its parts are longer than the ${join.bytes} bytes the manifest says`);
    out.set(part, offset);
    offset += part.length;
    part = null;
  }
  if (offset !== join.bytes) throw corrupt(`size mismatch for ${path}: got ${offset} bytes, the manifest says ${join.bytes}`);
  signal?.throwIfAborted();
  const got = await hashBytes(out);
  if (got !== join.sha256) throw corrupt(`checksum mismatch for ${path}: sha256 ${got}, the manifest says ${join.sha256}`);
  return out;
}

async function pngOf({rgba, w, h}) {
  const canvas = new OffscreenCanvas(w, h);
  canvas.getContext('2d').putImageData(new ImageData(rgba, w, h), 0, 0);
  return new Uint8Array(await (await canvas.convertToBlob({type: 'image/png'})).arrayBuffer());
}

async function openGraph(ort, bytes) {
  return ort.InferenceSession.create(bytes, {
    executionProviders: [{name: 'webgpu', preferredLayout: 'NCHW'}],
    graphOptimizationLevel: 'all',
  });
}

async function generateStaged({ort, read, signal, reportStage, ...options}) {
  let stage;
  let session;
  const sessions = {idType: 'int32', tsType: 'float32'};
  const release = async () => {
    if (!session) return;
    const held = session;
    session = null;
    await held.release();
    reportStage?.(stage, "released");
  };
  for (const [name, path] of graphs) {
    sessions[name] = {
      async run(inputs) {
        signal?.throwIfAborted();
        if (stage !== name) {
          await release();
          signal?.throwIfAborted();
          reportStage?.(name, "reading");
          const bytes = await read(path);
          reportStage?.(name, "verified");
          signal?.throwIfAborted();
          session = await openGraph(ort, bytes);
          stage = name;
          reportStage?.(name, "ready");
          signal?.throwIfAborted();
        }
        const outputs = await session.run(inputs);
        if (name !== 'text') return outputs;
        const embedding = outputs.last_hidden_state;
        try {
          const dims = embedding?.dims;
          if (embedding?.type !== 'float32' || !dims || dims.length !== 3 ||
              dims[0] !== 1 || dims[1] !== 77 || dims[2] !== 768) {
            throw invalid('Tiny SD returned unexpected text conditioning.');
          }
          const data = embedding.location === 'cpu' ? embedding.data : await embedding.getData();
          signal?.throwIfAborted();
          return {last_hidden_state: new ort.Tensor('float32', Float32Array.from(data), [1, 77, 768])};
        } finally {
          for (const output of new Set(Object.values(outputs))) output.dispose();
        }
      },
    };
  }
  try {
    return await generate({ort, sessions, signal, ...options});
  } finally {
    await release();
  }
}

/** The consumer supplies its shared ORT and a verifier for the pinned artifact bytes. */
export function registerTinySd(registry, {manifest, loadOrt, readVerified, hashBytes, encodePng = pngOf} = {}) {
  const artifacts = new Map(manifest?.descriptor?.artifacts?.map(artifact => [artifact.name, artifact]));
  const joins = new Map((manifest?.view?.joins ?? []).map(join => [join.name, join]));
  const needed = [...graphs.map(([, path]) => path), 'tokenizer/vocab.json', 'tokenizer/merges.txt'];
  if (manifest?.view?.engine?.name !== 'tiny-sd' ||
      needed.some(path => !artifacts.has(path) && !joins.has(path)) ||
      [...joins.values()].some(join => join.parts.some(part => !artifacts.has(part))) ||
      typeof loadOrt !== 'function' || typeof readVerified !== 'function') {
    throw invalid('Tiny SD requires its pinned manifest, ONNX loader and verified file reader.');
  }
  if (joins.size && typeof hashBytes !== 'function') {
    throw invalid('Tiny SD stores a graph in parts: it also requires a hash function for the joined file.');
  }
  const sizeOf = path => joins.get(path)?.bytes ?? artifacts.get(path).bytes;
  return registry.register('tiny-sd', {
    kind: 'image',
    group: 'image-gen',
    ops: ['generate-image'],
    engineVersions: ['onnxruntime-web/1.31.1'],
    license: 'AGPL-3.0-only',
    createAdapter() {
      let sessions = null;
      let tokenizer = null;
      let ort = null;
      let loading = null;
      let staged = false;
      let reportStages = false;
      let active = null;
      let retainedWeights = null;
      async function release() {
        const held = sessions;
        sessions = null;
        tokenizer = null;
        ort = null;
        retainedWeights = null;
        await Promise.allSettled(graphs.map(([name]) => held?.[name]?.release()));
      }
      return {
        async load(config = {}, {onProgress} = {}) {
          if (config.retainWeightCopies !== undefined && typeof config.retainWeightCopies !== 'boolean') {
            throw invalid('retainWeightCopies must be a boolean.');
          }
          if (config.stagedSessions !== undefined && typeof config.stagedSessions !== 'boolean') {
            throw invalid('stagedSessions must be a boolean.');
          }
          if (config.stagedSessions && config.retainWeightCopies) {
            throw invalid('Staged Tiny SD cannot retain graph bytes.');
          }
          staged = config.stagedSessions === true;
          reportStages = config.reportStages === true;
          retainedWeights = config.retainWeightCopies ? [] : null;
          loading = new AbortController();
          const signal = loading.signal;
          const read = (path) => readGraph(path, {artifacts, joins, readVerified, hashBytes, signal});
          try {
            ort = await loadOrt(manifest, {signal});
            const decoder = new TextDecoder('utf-8', {fatal: true});
            tokenizer = makeTokenizer(JSON.parse(decoder.decode(await read('tokenizer/vocab.json'))),
              decoder.decode(await read('tokenizer/merges.txt')));
            sessions = {idType: 'int32', tsType: 'float32'};
            for (const [name, path] of staged ? [] : graphs) {
              signal.throwIfAborted();
              // No array of graph bytes is retained while the later sessions load.
              const bytes = await read(path);
              sessions[name] = await openGraph(ort, bytes);
              retainedWeights?.push(bytes);
              signal.throwIfAborted();
              onProgress?.({phase: 'load', path, loaded: sizeOf(path), total: sizeOf(path)});
            }
            return {modelId: manifest.descriptor.resource.id, capabilities: {kind: 'image', sampler, retainWeightCopies: Boolean(retainedWeights), stagedSessions: staged}};
          } catch (error) {
            await release();
            throw error;
          } finally { loading = null; }
        },
        async invoke(name, request, signal, emit) {
          if (name !== 'generate-image' || !sessions) throw invalid('Load Tiny SD before generating an image.');
          const {prompt, negative = '', steps = 8, seed = 1234, guidance = 7.5, vaeTileSize = 0} = request ?? {};
          if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 1000 ||
              typeof negative !== 'string' || negative.length > 1000 ||
              !Number.isInteger(steps) || steps < 1 || steps > 50 ||
              !Number.isInteger(seed) || seed < 0 || seed > 0xffffffff ||
              ![0, 32].includes(vaeTileSize) || !Number.isFinite(guidance) || guidance < 0 || guidance > 20 ||
              Object.keys(request).some(key => !['invocationId','prompt','negative','steps','seed','guidance','vaeTileSize'].includes(key))) {
            throw invalid('Tiny SD requires a bounded text prompt, seed, step count and guidance.');
          }
          if (active) throw invalid('Tiny SD already has an active invocation.');
          const controller = new AbortController();
          const invocationSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
          const run = async () => {
            const options = {ort, tokenizer, prompt, negative, steps, seed, guidance, vaeTileSize,
              signal: invocationSignal, onStep: (completed, total) => emit({kind: 'progress', completed, total})};
            const image = staged
              ? await generateStaged({
                ...options,
                read: path => readGraph(path, {artifacts, joins, readVerified, hashBytes, signal: invocationSignal}),
                reportStage: reportStages ? (stage, phase) => emit({kind: 'progress', stage, phase}) : undefined,
              })
              : await generate({...options, sessions});
            invocationSignal.throwIfAborted();
            const png = await encodePng(image);
            invocationSignal.throwIfAborted();
            emit({kind: 'image', mimeType: 'image/png', bytes: png}, [png.buffer]);
            return {width: image.w, height: image.h, sampler, seed, steps, vaeTileSize, timings: image.timings};
          };
          const done = run();
          active = {controller, done};
          try {
            return await done;
          } finally {
            active = null;
          }
        },
        async unload() {
          loading?.abort();
          active?.controller.abort();
          await active?.done.catch(() => {});
          await release();
        },
      };
    },
  });
}
