// SPDX-License-Identifier: AGPL-3.0-only
// Gapless playback of synthesised audio: chunks (Float32Array + sample rate) are queued as AudioBuffers and each one starts exactly
// where the previous one ends. The AudioContext is injected so this can be tested without a browser.

// On iPhone and iPad a page's Web Audio is, by default, "ambient": the ringer switch (silent mode) mutes it and, after the microphone was used, it can go to the
// quiet earpiece instead of the speaker. The system voice is not affected, which made downloaded voices look silent unless headphones were plugged in.
// navigator.audioSession.type = "playback" (Safari 16.4+) says "this is media the person asked to hear": it plays through the speaker, ignoring the ringer switch.
// It is set while a player is playing and put back afterwards. A count keeps overlapping players from restoring it under each other.
// A second, independent route for the same promise: on iOS the sound is also sent through an <audio> element (a MediaStream from the page's audio graph). A media
// element plays as "media", which the ringer switch does not mute, and it works on iOS versions that have no audioSession. Used on iPhone and iPad only: other
// browsers play straight to the speakers as before.
export const isIOSDevice = (userAgent = "", maxTouchPoints = 0) => /iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
const onIOS = () => isIOSDevice(globalThis.navigator?.userAgent || "", globalThis.navigator?.maxTouchPoints || 0);
let sessionUsers = 0, sessionBefore = null;
function claimSpeaker(session) {
  try {
    if (!session) return () => {};
    if (sessionUsers++ === 0) { sessionBefore = session.type; if (session.type !== "playback") session.type = "playback"; }
    let done = false;
    return () => { if (done) return; done = true; if (--sessionUsers === 0) { try { if (sessionBefore != null && session.type === "playback") session.type = sessionBefore; } catch { /* leave it */ } sessionBefore = null; } };
  } catch { sessionUsers = Math.max(0, sessionUsers - 1); return () => {}; }
}

export function createGaplessPlayer({ createContext = () => new (globalThis.AudioContext || globalThis.webkitAudioContext)(), hold = false, audioSession = globalThis.navigator?.audioSession, viaMedia = onIOS(), createAudio = () => new globalThis.Audio(), trace: traceHook, lead = 0.02 } = {}) {
  let giveBackSpeaker = () => {};
  let sink = null, el = null, mediaFailed = false;
  // hold: chunks are kept (not played) until release(), so a voice slower than playback can build a lead and then play without stutter
  let held = hold; const queue = [];
  let ctx = null, next = 0, pending = 0, ended = false, stopped = false, waiter = null;
  const sources = new Set();
  let closed = false;
  // Where the sound is in time: every chunk is scheduled on the audio clock; `lead` is how far ahead of "now" the first one is put, so whoever animates the sound (a mouth) hears about it before it plays.
  const clock = () => (ctx ? ctx.currentTime - (Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0) : null);   // the audio-clock time of the sample coming out of the speakers now
    // `trace(kind, data)` is an optional listener for the audio graph's own state (an application's diagnostics); it can never disturb playback.
  const trace = (kind, data = {}) => { try { traceHook?.(kind, { outcome: ctx?.state || 'no-context', phase: audioSession?.type || 'no-audiosession', ...data }); } catch { /* never disturb playback */ } };
  const closeContext = () => { if (closed || !ctx) return; closed = true; giveBackSpeaker(); try { el?.pause?.(); if (el) el.srcObject = null; } catch { /* gone */ } try { Promise.resolve(ctx.close?.()).catch(() => {}); } catch { /* already closed */ } };
  const settle = () => { if (waiter && ended && pending === 0) { const w = waiter; waiter = null; w(); } };
  return {
    /** Queue one chunk. */
    push(samples, sampleRate) {
      if (stopped || !samples?.length) return null;
      if (held) { queue.push([samples, sampleRate]); return null; }
      if (!ctx) giveBackSpeaker = claimSpeaker(audioSession);
      ctx ||= createContext();
      try { ctx.resume?.(); } catch { /* already running */ }
      const buf = ctx.createBuffer(1, samples.length, sampleRate);
      if (buf.copyToChannel) buf.copyToChannel(samples, 0); else buf.getChannelData(0).set(samples);
      const src = ctx.createBufferSource();
      if (viaMedia && !sink && !mediaFailed && ctx.createMediaStreamDestination) {
        try {
          sink = ctx.createMediaStreamDestination(); el = createAudio(); el.srcObject = sink.stream; el.setAttribute?.("playsinline", "");
          Promise.resolve(el.play?.()).catch(() => { mediaFailed = true; sink = null; }); // no tap behind it: later chunks go straight to the speakers
        } catch { sink = null; mediaFailed = true; }
      }
      src.buffer = buf; src.connect(sink || ctx.destination);
            trace('player-push', { durationMs: Math.round(buf.duration * 1000), characters: pending, speaking: Boolean(sink), speechPending: Boolean(mediaFailed), sinceStartMs: Math.round(ctx.currentTime * 1000) });
            const at = Math.max(next, ctx.currentTime + lead);
      next = at + buf.duration;
      pending++; sources.add(src);
      src.onended = () => {
        sources.delete(src); pending--; settle();
                trace('player-ended', { characters: pending, sinceStartMs: Math.round((ctx?.currentTime || 0) * 1000) });
              };
      src.start(at);
      return { startsAt: at, duration: buf.duration };   // on the audio clock (the base of ctx.currentTime); the sound is heard when clock() reaches startsAt
    },
    /** Start playing what was held, and everything after it. */
    release() { held = false; const q = queue.splice(0); for (const [a, r] of q) this.push(a, r); },
    /** No more chunks are coming. Resolves when everything queued has been played (or the player was stopped). */
    finish() {
      if (held) this.release(); ended = true;
            trace('player-finish', { characters: pending, sinceStartMs: Math.round((ctx?.currentTime || 0) * 1000) });
      if (pending > 0) setTimeout(() => trace('player-finish-still', { characters: pending, sinceStartMs: Math.round((ctx?.currentTime || 0) * 1000) }), 6000);
            // the audio context is closed when playback is over, so repeated read-alouds do not pile up open contexts
      return (pending === 0 ? Promise.resolve() : new Promise((r) => { waiter = r; })).then(closeContext);
    },
    stop() {
      stopped = true; ended = true;
      for (const s of sources) { try { s.onended = null; s.stop(); } catch { /* not started */ } }
      sources.clear(); queue.length = 0; pending = 0; settle();
      closeContext();
    },
    /** The audio clock, corrected by the output latency, or null before the first sound. Position in a chunk = clock() - startsAt. */
    clock,
    get started() { return next > 0; }
  };
}
