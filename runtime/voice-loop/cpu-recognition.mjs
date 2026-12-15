// SPDX-License-Identifier: AGPL-3.0-only
const WORKLET = new URL("./vad-worklet.js", import.meta.url);
const OUTPUT_RATE = 16000;
const TRANSCRIBE_MS = 60000;

function resample(samples, rate) {
  if (rate === OUTPUT_RATE) return samples;
  const ratio = rate / OUTPUT_RATE;
  const result = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < result.length; i++) {
    const start = i * ratio;
    const end = Math.min(samples.length, (i + 1) * ratio);
    let sum = 0;
    for (let j = Math.floor(start); j < end; j++) {
      sum += samples[j] * (Math.min(j + 1, end) - Math.max(j, start));
    }
    result[i] = sum / (end - start);
  }
  return result;
}

const stopTracks = (stream) => stream?.getTracks().forEach((track) => track.stop());

/** Open one English dictation turn. Call directly from the user's tap. */
export function startCpuDictation({ engine, lang, onText, onEnd, onError, win = globalThis, silenceMs = 1400 }) {
  const controller = new AbortController();
  const setTimer = win.setTimeout?.bind(win) || setTimeout;
  const clearTimer = win.clearTimeout?.bind(win) || clearTimeout;
  let stream, context, source, node, timer;
  let phase = "opening";

  function release() {
    stopTracks(stream);
    stream = null;
    if (node) {
      node.port.onmessage = null;
      node.onprocessorerror = null;
      node.disconnect();
      node.port.close();
      node = null;
    }
    source?.disconnect();
    source = null;
    if (context) void context.close().catch(() => {});
    context = null;
  }

  function end() {
    if (phase === "ended") return;
    phase = "ended";
    clearTimer(timer);
    release();
    onEnd?.();
  }

  function fail(code, cause) {
    if (phase === "ended") return;
    phase = "ended";
    clearTimer(timer);
    release();
    controller.abort();
    const message = {
      "not-allowed": "This browser did not allow the microphone.",
      "audio-capture": "The microphone could not be opened.",
      "engine-failed": "The listening engine did not finish."
    }[code];
    onError?.(Object.assign(new Error(message, { cause }), { code }));
  }

  async function transcribe(samples) {
    if (phase !== "listening" && phase !== "stopping") return;
    clearTimer(timer);
    phase = "transcribing";
    const rate = context.sampleRate;
    release();
    if (!samples.length) { end(); return; }
    timer = setTimer(() => fail("engine-failed"), TRANSCRIBE_MS);
    let result;
    try {
      result = await engine.transcribe(resample(samples, rate), { signal: controller.signal });
      if (typeof result?.text !== "string") throw new TypeError("Expected transcription text");
    } catch (error) {
      fail("engine-failed", error);
      return;
    }
    if (phase === "ended") return;
    const final = result.text.trim();
    if (final) onText?.({ final, interim: "" });
    end();
  }

  async function open() {
    try {
      const pending = win.navigator.mediaDevices.getUserMedia({ audio: true });
      // Handle a context failure even if microphone permission is still pending.
      const ready = Promise.resolve(pending).then((mic) => {
        if (phase === "ended") { stopTracks(mic); return; }
        stream = mic;
      });
      const AC = win.AudioContext || win.webkitAudioContext;
      try {
        context = new AC();
        await Promise.all([ready, context.resume(), context.audioWorklet.addModule(WORKLET.href)]);
      } catch (error) {
        void ready.catch(() => {});
        throw error;
      }
      if (phase !== "opening") return;
      source = context.createMediaStreamSource(stream);
      node = new win.AudioWorkletNode(context, "utterance-detector", { processorOptions: { silenceMs } });
      node.port.onmessage = ({ data }) => { void transcribe(data); };
      node.onprocessorerror = (error) => fail("audio-capture", error);
      phase = "listening";
      source.connect(node);
      node.connect(context.destination); // the worklet writes only silence
    } catch (error) {
      const denied = ["NotAllowedError", "SecurityError"].includes(error?.name);
      fail(denied ? "not-allowed" : "audio-capture", error);
    }
  }

  void open();
  return {
    stop() {
      if (phase === "opening") { end(); return; }
      if (phase !== "listening") return;
      phase = "stopping";
      stopTracks(stream);
      stream = null;
      timer = setTimer(() => end(), 1000);
      node.port.postMessage("stop");
    },
    abort() {
      if (phase === "ended") return;
      phase = "ended";
      clearTimer(timer);
      release();
      controller.abort();
    }
  };
}
