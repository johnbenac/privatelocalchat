// SPDX-License-Identifier: AGPL-3.0-only
// OPTIONAL route (a fallback): a speakOne that has each sentence spoken by a server and plays what comes back. The main route is kokoro-speaker.mjs (the voice is made on the person's own
// device). The wire format is in docs/SERVER-SPEECH.md: POST { text, voice, speed } -> application/x-ndjson, one chunk per line
// { index, count, text, ipa, sampleRate, pcm16 } with pcm16 the base64 of 16-bit little-endian mono samples.
// The result has the same shape as the Kokoro adapter's: { done, stop, chunks, sampleRate, ipa, subscribe(fn) }.

export function pcm16ToFloat32(base64) {
  const bin = (globalThis.atob || ((s) => Buffer.from(s, "base64").toString("binary")))(base64);
  const n = bin.length >> 1, out = new Float32Array(n);
  for (let i = 0; i < n; i++) { let v = bin.charCodeAt(2 * i) | (bin.charCodeAt(2 * i + 1) << 8); if (v & 0x8000) v -= 0x10000; out[i] = v / 32768; }
  return out;
}

export class ServerSpeechError extends Error { constructor(code, message) { super(message); this.name = "ServerSpeechError"; this.code = code; } }

export function createServerSpeaker({ url, headers = {}, voice, speed = 1, player = null, fetchImpl = globalThis.fetch?.bind(globalThis) }) {
  if (!url || typeof fetchImpl !== "function") throw new TypeError("createServerSpeaker needs a url and fetch");
  return function speakOne(text) {
    const ac = new AbortController(), listeners = new Set();
    const playing = { chunks: [], sampleRate: null, ipa: "", stop() { ac.abort(); try { player?.stop(); } catch { /* nothing playing */ } },
      subscribe(fn) { for (const c of playing.chunks) { try { fn(c); } catch { /* a listener never breaks speaking */ } } listeners.add(fn); return () => listeners.delete(fn); } };
    const take = (line) => {
      let m; try { m = JSON.parse(line); } catch { throw new ServerSpeechError("bad-stream", "The voice sent something that could not be read."); }
      if (typeof m.pcm16 !== "string") throw new ServerSpeechError("bad-stream", "The voice sent something that could not be read.");
      const samples = pcm16ToFloat32(m.pcm16), sampleRate = Number.isFinite(m.sampleRate) ? m.sampleRate : 24000;
      const c = { samples, sampleRate, text: m.text ?? text, ipa: m.ipa ?? "", index: m.index ?? playing.chunks.length, count: m.count ?? null };
      playing.chunks.push(c); playing.sampleRate = sampleRate; playing.ipa = playing.ipa ? playing.ipa + " " + c.ipa : c.ipa;
      for (const fn of [...listeners]) { try { fn(c); } catch { /* a listener never breaks speaking */ } }   // the chunk first, then its sound
      player?.push(samples, sampleRate);
    };
    playing.done = (async () => {
      let res;
      try { res = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/x-ndjson", ...headers }, body: JSON.stringify({ text, voice, speed }), signal: ac.signal, credentials: "omit" }); }
      catch (e) { if (ac.signal.aborted) return; throw new ServerSpeechError("unreachable", "The voice could not be reached."); }
      if (res.status === 429 || res.status === 503) throw new ServerSpeechError("busy", "The voice is busy right now.");
      if (!res.ok || !res.body) throw new ServerSpeechError("http", "The voice had a problem.");
      const reader = res.body.getReader(), dec = new TextDecoder(); let buf = "";
      try {
        for (;;) {
          const { value, done } = await reader.read(); if (ac.signal.aborted) return;
          if (value) buf += dec.decode(value, { stream: true });
          let i; while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) take(line); }
          if (done) break;
        }
        if (buf.trim()) take(buf.trim());
      } catch (e) { if (ac.signal.aborted) return; if (e instanceof ServerSpeechError) throw e; throw new ServerSpeechError("cut", "The voice was cut off."); }
      if (!playing.chunks.length) throw new ServerSpeechError("empty", "The voice sent no sound.");
      await player?.finish();
    })();
    return playing;
  };
}
