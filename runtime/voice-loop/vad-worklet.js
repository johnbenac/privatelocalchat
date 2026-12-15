// SPDX-License-Identifier: AGPL-3.0-only
class UtteranceDetector extends AudioWorkletProcessor {
  constructor({ processorOptions: { silenceMs } }) {
    super();
    this.pre = new Float32Array(Math.round(sampleRate * 0.3));
    this.cursor = 0;
    this.filled = 0;
    this.floor = 0.002;
    this.quiet = 0;
    this.hangover = Math.round(sampleRate * 0.45);
    this.cut = Math.max(this.hangover, Math.round(sampleRate * silenceMs / 1000));
    this.chunks = [];
    this.length = 0;
    this.done = false;
    this.port.onmessage = ({ data }) => { if (data === "stop") this.finish(); };
  }

  finish() {
    if (this.done) return;
    this.done = true;
    // Keep the hangover in the audio, but leave the rest of the detected pause out.
    const samples = new Float32Array(this.length - Math.max(0, this.quiet - this.hangover));
    let offset = 0;
    for (const chunk of this.chunks) {
      if (offset >= samples.length) break;
      const part = chunk.subarray(0, samples.length - offset);
      samples.set(part, offset);
      offset += part.length;
    }
    this.chunks = [];
    this.port.postMessage(samples, [samples.buffer]);
  }

  process(inputs) {
    if (this.done) return false;
    const channels = inputs[0];
    if (!channels?.length) return true;
    const mono = new Float32Array(channels[0].length);
    for (const channel of channels) {
      for (let i = 0; i < mono.length; i++) mono[i] += channel[i] / channels.length;
    }
    let energy = 0;
    for (const sample of mono) energy += sample * sample;
    const rms = Math.sqrt(energy / mono.length);
    const speech = rms > Math.max(0.008, this.floor * (this.length && this.quiet < this.hangover ? 2 : 3));
    if (!speech && (!this.length || this.quiet >= this.hangover)) this.floor += (rms - this.floor) * 0.02;
    if (!this.length && !speech) {
      for (const sample of mono) {
        this.pre[this.cursor] = sample;
        this.cursor = (this.cursor + 1) % this.pre.length;
        this.filled = Math.min(this.pre.length, this.filled + 1);
      }
      return true;
    }
    if (!this.length && this.filled) {
      const start = (this.cursor + this.pre.length - this.filled) % this.pre.length;
      this.chunks.push(this.pre.subarray(start, start + this.filled));
      if (start + this.filled > this.pre.length) this.chunks.push(this.pre.subarray(0, this.cursor));
      this.length = this.filled;
    }
    this.chunks.push(mono);
    this.length += mono.length;
    this.quiet = speech ? 0 : this.quiet + mono.length;
    if (this.quiet >= this.cut || this.length >= sampleRate * 30) this.finish();
    return !this.done;
  }
}

registerProcessor("utterance-detector", UtteranceDetector);
