// Decode bounded PCM WAV without a browser audio decoder or resampling.
const MAX_WAV_BYTES = 1024 * 1024;
const SAMPLE_RATE = 16000;
const fail = () => Object.assign(new Error('Choose a 16 kHz mono PCM WAV file, 0.3–30 seconds long.'), { code: 'invalid-wav' });

export async function readTranscriptionWav(file) {
  if (!file || file.size < 44 || file.size > MAX_WAV_BYTES) throw fail();
  const bytes = await file.arrayBuffer();
  if (bytes.byteLength !== file.size) throw fail();
  const view = new DataView(bytes);
  const tag = (at, name) => [...name].every((char, i) => view.getUint8(at + i) === char.charCodeAt(0));
  if (!tag(0, 'RIFF') || !tag(8, 'WAVE') || view.getUint32(4, true) !== bytes.byteLength - 8) throw fail();
  let hasFormat = false, data = null;
  for (let offset = 12; offset < bytes.byteLength;) {
    if (offset + 8 > bytes.byteLength) throw fail();
    const size = view.getUint32(offset + 4, true);
    const start = offset + 8;
    const next = start + size + size % 2;
    if (next > bytes.byteLength) throw fail();
    if (tag(offset, 'fmt ')) {
      if (hasFormat || size < 16 || view.getUint16(start, true) !== 1 ||
          view.getUint16(start + 2, true) !== 1 || view.getUint32(start + 4, true) !== SAMPLE_RATE ||
          view.getUint32(start + 8, true) !== SAMPLE_RATE * 2 || view.getUint16(start + 12, true) !== 2 ||
          view.getUint16(start + 14, true) !== 16) throw fail();
      hasFormat = true;
    } else if (tag(offset, 'data')) {
      if (data || size % 2 || size / 2 < SAMPLE_RATE * 0.3 || size / 2 > SAMPLE_RATE * 30) throw fail();
      data = { start, count: size / 2 };
    }
    offset = next;
  }
  if (!hasFormat || !data) throw fail();
  const samples = new Float32Array(data.count);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(data.start + i * 2, true) / 32768;
  return { samples, sampleRate: SAMPLE_RATE };
}
