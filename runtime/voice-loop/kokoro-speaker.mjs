// SPDX-License-Identifier: AGPL-3.0-only
// Adapter code only: a speakOne for createVoiceSession that speaks with a Kokoro engine (the standalone engine package `kokoro-engine`, or any object with the
// same speak(text, { onChunk, signal, speed }) shape). The model, its voices and the worker are NOT part of this package.
//
//   const speakOne = createKokoroSpeaker({ engine, voice: "af_heart", speed: 1, player });   // player: { push(samples, sampleRate), finish(): Promise, stop() }
//   createVoiceSession({ ..., speakOne, onSentence: ({ playing }) => playing.subscribe((chunk) => face.feed(chunk)) });
//
// The returned object is { done, stop, chunks, sampleRate, ipa, subscribe(fn) }: every chunk is { samples (mono Float32Array), sampleRate, text, ipa, index, count };
// `chunks` and `ipa` fill in as the engine produces them and subscribe(fn) replays the ones already there, so a late listener misses nothing.
// ipa is the phoneme text of the sentence, not a timing track. For lip sync: playing.onPlay(fn) gives { index, startsAt, duration, clock } as each chunk is scheduled on the audio clock (the position in a chunk is
// clock() - startsAt, and clock() already has the output latency taken off: never subtract it again); playing.onStop(fn) gives { index } for every scheduled chunk not yet played out when the sentence is stopped.

export function createKokoroSpeaker({ engine, voice, speed = 1, player = null, clock = null, firstChunkSplit = undefined }) {
  if (!engine || typeof engine.speak !== "function") throw new TypeError("createKokoroSpeaker needs an engine with speak()");
  return function speakOne(text) {
    const ac = new AbortController(), listeners = new Set(), playListeners = new Set(), stopListeners = new Set(), plays = [];
    let lastAt = Date.now();   // per-chunk synthesis time: chunks come one after another, so the time since the previous one (or since the request) is what this chunk took to make
    const tell = (set, e) => { for (const fn of [...set]) { try { fn(e); } catch { /* a listener never breaks speaking */ } } };
    const playing = { chunks: [], plays, sampleRate: null, ipa: "", clock: clock || (() => player?.clock?.() ?? null),
      /** Each chunk, when its sound has been scheduled on the audio clock: { index, startsAt, duration, clock }. Replays the ones already scheduled. */
      onPlay(fn) { for (const p of plays) { try { fn(p); } catch { /* ignore */ } } playListeners.add(fn); return () => playListeners.delete(fn); },
      /** Called with { index } for EVERY chunk of this sentence that was scheduled and has not finished playing, when the sentence is stopped. */
      onStop(fn) { stopListeners.add(fn); return () => stopListeners.delete(fn); },
      stop() { const now = playing.clock(); ac.abort(); try { player?.stop(); } catch { /* nothing playing */ } for (const p of plays) if (!p.stopped && (now == null || now < p.startsAt + p.duration)) { p.stopped = true; tell(stopListeners, { index: p.index }); } },
      subscribe(fn) { for (const c of playing.chunks) { try { fn(c); } catch { /* a listener never breaks speaking */ } } listeners.add(fn); return () => listeners.delete(fn); } };
    playing.done = (async () => {
      await engine.speak(text, { voice, speed, ...(firstChunkSplit ? { firstChunkSplit } : {}), signal: ac.signal, onChunk: (chunk) => {
        if (ac.signal.aborted) return;
        const { samples, sampleRate = 24000 } = chunk;
        const nowAt = Date.now(), synthMs = nowAt - lastAt; lastAt = nowAt;
        const c = { samples, sampleRate, text: chunk.text ?? text, ipa: chunk.ipa ?? "", index: chunk.index ?? playing.chunks.length, count: chunk.count ?? null, synthMs, audioSeconds: samples.length / sampleRate };
        playing.chunks.push(c); playing.sampleRate = sampleRate; playing.ipa = playing.ipa ? playing.ipa + " " + c.ipa : c.ipa;
        tell(listeners, c);   // the chunk (samples, phonemes) first: whoever animates it can prepare before the sound is scheduled
        const when = player?.push(samples, sampleRate);
        if (when) { const p = { index: c.index, startsAt: when.startsAt, duration: when.duration, clock: playing.clock }; plays.push(p); tell(playListeners, p); }
      } });
      if (!ac.signal.aborted) await player?.finish();
    })();
    return playing;
  };
}
