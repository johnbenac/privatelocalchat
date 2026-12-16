// A small Stable Diffusion 1.x style pipeline for the tiny-sd ONNX graphs: CLIP tokenizer, DDIM sampler, UNet loop with classifier-free guidance, VAE decode.
// Derived from the T911 tiny-sd measurement pipeline.
export function bytesToUnicode() {
  const bs = [...Array(94).keys()].map(i => i + 33).concat([...Array(12).keys()].map(i => i + 161), [...Array(82).keys()].map(i => i + 174));
  const cs = bs.slice(); let n = 0;
  for (let b = 0; b < 256; b++) if (!bs.includes(b)) { bs.push(b); cs.push(256 + n++); }
  return new Map(bs.map((b, i) => [b, String.fromCharCode(cs[i])]));
}
export function makeTokenizer(vocab, mergesText) {
  const b2u = bytesToUnicode(); const ranks = new Map(); mergesText.split('\n').slice(1).filter(Boolean).forEach((l, i) => ranks.set(l, i));
  const pat = /<\|startoftext\|>|<\|endoftext\|>|'s|'t|'re|'ve|'m|'ll|'d|[\p{L}]+|[\p{N}]|[^\s\p{L}\p{N}]+/giu;
  const cache = new Map();
  function bpe(word) {
    if (cache.has(word)) return cache.get(word);
    let parts = [...word].slice(0, -1).concat([[...word].at(-1) + '</w>']);
    while (parts.length > 1) {
      let best = null, bi = -1;
      for (let i = 0; i < parts.length - 1; i++) { const r = ranks.get(parts[i] + ' ' + parts[i + 1]); if (r !== undefined && (best === null || r < best)) { best = r; bi = i; } }
      if (bi < 0) break; parts = [...parts.slice(0, bi), parts[bi] + parts[bi + 1], ...parts.slice(bi + 2)];
    }
    cache.set(word, parts); return parts;
  }
  const BOS = vocab['<|startoftext|>'], EOS = vocab['<|endoftext|>'];
  return {BOS, EOS, encode(text, length = 77) {
    const ids = [BOS]; const clean = text.replace(/\s+/g, ' ').trim().toLowerCase();
    for (const m of clean.matchAll(pat)) { const w = [...new TextEncoder().encode(m[0])].map(b => b2u.get(b)).join(''); for (const p of bpe(w)) ids.push(vocab[p] ?? EOS); }
    ids.length = Math.min(ids.length, length - 1); ids.push(EOS); while (ids.length < length) ids.push(EOS); return ids;
  }};
}
export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
export function randn(n, seed) { const r = rng(seed), out = new Float32Array(n); for (let i = 0; i < n; i += 2) { const u = Math.max(r(), 1e-12), v = r(), m = Math.sqrt(-2 * Math.log(u)); out[i] = m * Math.cos(2 * Math.PI * v); if (i + 1 < n) out[i + 1] = m * Math.sin(2 * Math.PI * v); } return out; }
export function schedule(steps) {
  const T = 1000, b0 = 0.00085, b1 = 0.012, ac = new Float64Array(T); let p = 1;
  for (let i = 0; i < T; i++) { const b = (Math.sqrt(b0) + (Math.sqrt(b1) - Math.sqrt(b0)) * i / (T - 1)) ** 2; p *= 1 - b; ac[i] = p; }
  const step = Math.floor(T / steps), ts = []; for (let i = steps - 1; i >= 0; i--) ts.push(i * step + 1);
  return {ac, ts, step};
}
const f32 = (ort, data, dims) => new ort.Tensor('float32', data, dims);
export async function generate({ort, sessions, tokenizer, prompt, negative = '', steps = 20, guidance = 7.5, seed = 1234, size = 512, vaeTileSize = 0, signal, onStep = () => {}}) {
  signal?.throwIfAborted();
  const t = {}; const tm = (k, t0) => { t[k] = Math.round(performance.now() - t0); };
  let t0 = performance.now();
  const ids = (txt) => new ort.Tensor(sessions.idType, sessions.idType === 'int64' ? BigInt64Array.from(tokenizer.encode(txt).map(BigInt)) : Int32Array.from(tokenizer.encode(txt)), [1, 77]);
  const encode = async text => {
    const input = ids(text);
    try { return (await sessions.text.run({input_ids: input})).last_hidden_state; }
    finally { input.dispose?.(); }
  };
  const lat = size / 8, n = 4 * lat * lat;
  let x = randn(n, seed);
  const {ac, ts, step} = schedule(steps);
  const stepMs = [];
  const cond = await encode(prompt);
  let uncond;
  try {
    signal?.throwIfAborted();
    uncond = await encode(negative);
    signal?.throwIfAborted();
    tm('textMs', t0);
    t0 = performance.now();
    for (const [i, tt] of ts.entries()) {
      signal?.throwIfAborted();
      const s0 = performance.now();
      let timestep, sample, eu, ec;
      try {
        timestep = sessions.tsType === 'int64'
          ? new ort.Tensor('int64', BigInt64Array.of(BigInt(tt)), [1])
          : f32(ort, Float32Array.of(tt), [1]);
        sample = f32(ort, x, [1, 4, lat, lat]);
        eu = (await sessions.unet.run({sample, timestep, encoder_hidden_states: uncond})).out_sample;
        signal?.throwIfAborted();
        const unconditional = Float32Array.from(eu.data);
        eu.dispose?.();
        eu = undefined;
        ec = (await sessions.unet.run({sample, timestep, encoder_hidden_states: cond})).out_sample;
        signal?.throwIfAborted();
        const conditional = ec.data;
        const at = ac[tt], ap = tt - step >= 0 ? ac[tt - step] : ac[0];
        const sa = Math.sqrt(at), sb = Math.sqrt(1 - at), pa = Math.sqrt(ap), pb = Math.sqrt(1 - ap);
        const nx = new Float32Array(n);
        for (let k = 0; k < n; k++) {
          const e = unconditional[k] + guidance * (conditional[k] - unconditional[k]);
          const x0 = (x[k] - sb * e) / sa;
          nx[k] = pa * x0 + pb * e;
        }
        x = nx;
      } finally {
        eu?.dispose?.();
        ec?.dispose?.();
        sample?.dispose?.();
        timestep?.dispose?.();
      }
      stepMs.push(Math.round(performance.now() - s0));
      onStep(i + 1, ts.length, stepMs.at(-1));
    }
  } finally {
    cond.dispose?.();
    uncond?.dispose?.();
  }
  tm('unetTotalMs', t0); t.stepMs = stepMs;
  signal?.throwIfAborted();
  t0 = performance.now();
  const image = await decodeLatents({ort, vae: sessions.vae, latents: x, side: lat, tileSize: vaeTileSize, signal});
  tm('vaeMs', t0);
  return {...image, timings: t};
}

const VAE_SCALE = 8;
const LATENT_SCALE = 0.18215;
const TILE_HALO = 8;

/** How much one tile counts at a pixel along one axis. Where a neighbour overlaps (a band of
 * 2 * halo latents centred on the boundary) it falls linearly from 1 to 0, and the neighbour's
 * rises from 0 to 1, so the two always add up to 1; elsewhere, and at the frame's own edges, 1.
 * The VAE normalises each tile by its own statistics, so a hard crop leaves a visible seam. */
function axisWeight(pixel, own0, own1, dec0, dec1, halo) {
  const u = (pixel + 0.5) / VAE_SCALE;
  let w = 1;
  if (dec0 < own0) w = Math.min(w, Math.max(0, (u - (own0 - halo)) / (2 * halo)));
  if (dec1 > own1) w = Math.min(w, Math.max(0, ((own1 + halo) - u) / (2 * halo)));
  return w;
}

/** Decode one full frame, or overlapped tiles blended across their overlap. */
export async function decodeLatents({ort, vae, latents, side, tileSize = 0, signal}) {
  if (tileSize !== 0 && tileSize !== 32) throw new RangeError('Unsupported VAE tile size.');
  const tile = tileSize || side;
  const halo = tileSize ? TILE_HALO : 0;
  const width = side * VAE_SCALE;
  const sum = new Float64Array(width * width * 3), weight = new Float64Array(width * width);
  for (let y = 0; y < side; y += tile) {
    for (let x = 0; x < side; x += tile) {
      signal?.throwIfAborted();
      const left = Math.max(0, x - halo);
      const top = Math.max(0, y - halo);
      const right = Math.min(side, x + tile + halo);
      const bottom = Math.min(side, y + tile + halo);
      const w = right - left, h = bottom - top;
      const input = new Float32Array(4 * w * h);
      for (let channel = 0; channel < 4; channel++) {
        for (let row = 0; row < h; row++) {
          for (let col = 0; col < w; col++) {
            input[(channel * h + row) * w + col] =
              latents[(channel * side + top + row) * side + left + col] / LATENT_SCALE;
          }
        }
      }
      const tensor = f32(ort, input, [1, 4, h, w]);
      let sample;
      try {
        sample = (await vae.run({latent_sample: tensor})).sample;
        signal?.throwIfAborted();
        const dw = w * VAE_SCALE, dh = h * VAE_SCALE;
        if (sample.dims.length !== 4 || sample.dims[0] !== 1 || sample.dims[1] !== 3 ||
            sample.dims[2] !== dh || sample.dims[3] !== dw) throw new Error('Unexpected VAE output shape.');
        const pixels = sample.data;
        if (pixels.length !== 3 * dh * dw) throw new Error('Unexpected VAE output length.');
        const ownRight = Math.min(x + tile, side), ownBottom = Math.min(y + tile, side);
        const wx = new Float32Array(dw);
        for (let col = 0; col < dw; col++) wx[col] = axisWeight(left * VAE_SCALE + col, x, ownRight, left, right, halo);
        for (let row = 0; row < dh; row++) {
          const wy = axisWeight(top * VAE_SCALE + row, y, ownBottom, top, bottom, halo);
          if (wy === 0) continue;
          for (let col = 0; col < dw; col++) {
            const wt = wy * wx[col];
            if (wt === 0) continue;
            const target = (top * VAE_SCALE + row) * width + left * VAE_SCALE + col, source = row * dw + col;
            for (let channel = 0; channel < 3; channel++) {
              sum[target * 3 + channel] += wt * (pixels[channel * dh * dw + source] / 2 + 0.5) * 255;
            }
            weight[target] += wt;
          }
        }
      } finally {
        sample?.dispose?.();
        tensor.dispose?.();
      }
    }
  }
  const rgba = new Uint8ClampedArray(width * width * 4);
  for (let i = 0; i < width * width; i++) {
    for (let channel = 0; channel < 3; channel++) rgba[i * 4 + channel] = Math.round(sum[i * 3 + channel] / weight[i]);
    rgba[i * 4 + 3] = 255;
  }
  return {rgba, w: width, h: width};
}
