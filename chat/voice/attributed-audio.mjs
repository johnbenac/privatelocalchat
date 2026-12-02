// SPDX-License-Identifier: AGPL-3.0-only
import { createGaplessPlayer } from './voice-player.mjs';
import { speakSystem, whenVoicesReady } from '../../runtime/voice-loop/browser-voice.mjs';
import { stripMarkdown } from '../transfer/exports.mjs';

const MAX_BYTES = 12 * 1024 * 1024;
const MAX_SECONDS = 120;
const fail = message => { throw new Error(message); };

export function characterAudio({ candidate, record }) {
  return candidate.structured.media.filter(aspect => aspect.scope?.kind === 'subject').flatMap(aspect =>
    (aspect.value.resources ?? []).flatMap(declaration => {
      if (declaration.purpose !== 'prepared-audio') return [];
      const resource = candidate.resources.find(asset => asset.id === declaration.asset);
      return [{
        kind: 'Prepared audio', speaker: record.preview.name, author: declaration.author, license: declaration.license,
        alt: declaration.alt, required: declaration.required || aspect.required,
        origin: 'Character package ' + candidate.transport.root, resource,
        bytes: () => resource && candidate.resourceBytes(resource.sha256)
      }];
    }));
}

function parseWav(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tag = (at, value) => [...value].every((char, i) => bytes[at + i] === char.charCodeAt(0));
  const u16 = at => view.getUint16(at, true);
  const u32 = at => view.getUint32(at, true);
  const unsupported = () => fail('Only bounded, uncompressed mono PCM WAV audio can be played here.');
  if (bytes.length < 44 || !tag(0, 'RIFF') || !tag(8, 'WAVE') || u32(4) !== bytes.length - 8) unsupported();
  let format, data;
  for (let at = 12; at < bytes.length;) {
    if (at + 8 > bytes.length) unsupported();
    const size = u32(at + 4), payload = at + 8;
    if (payload + size + (size % 2) > bytes.length) unsupported();
    if (tag(at, 'fmt ')) {
      if (format || size < 16 || u16(payload) !== 1 || u16(payload + 14) !== 16) unsupported();
      const channels = u16(payload + 2), rate = u32(payload + 4), frame = u16(payload + 12);
      if (channels !== 1 || rate < 8000 || rate > 48000
          || frame !== 2 || u32(payload + 8) !== rate * frame) unsupported();
      format = { rate, frame };
    }
    if (tag(at, 'data')) {
      if (data) unsupported();
      data = { payload, size };
    }
    at = payload + size + (size % 2);
  }
  if (!format || !data || data.size % format.frame || !data.size
      || data.size / format.frame > format.rate * MAX_SECONDS) unsupported();
  const samples = new Float32Array(data.size / format.frame);
  for (let i = 0; i < samples.length; i++) {
    samples[i] = view.getInt16(data.payload + i * format.frame, true) / 32768;
  }
  return { samples, rate: format.rate };
}

export async function verifiedAudio(entry, crypto = globalThis.crypto) {
  const asset = entry.resource;
  if (!asset || !asset.retained) fail(entry.required ? 'Required audio is unavailable.' : 'This optional audio is unavailable.');
  if (asset.mediaType !== 'audio/wav') fail('This audio format cannot be played here.');
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_BYTES
      || !/^sha256:[a-f0-9]{64}$/.test(asset.sha256)) fail('This audio exceeds the playback limit or has invalid verification data.');
  const data = entry.bytes();
  if (!(data instanceof Uint8Array) || data.byteLength !== asset.size) fail('The audio does not match its declared size.');
  const bytes = new Uint8Array(data);
  const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
    .map(byte => byte.toString(16).padStart(2, '0')).join('');
  if ('sha256:' + digest !== asset.sha256) fail('The audio did not match its SHA-256.');
  return parseWav(bytes);
}

export function createAttributedAudio({
  loadVoiceChoice, canStart = () => true, stopOrdinarySpeech = () => {}, speechOptions = () => ({}), playerFor = createGaplessPlayer,
  createContext = () => new (globalThis.AudioContext || globalThis.webkitAudioContext)(),
  voiceWindow = globalThis
}) {
  let active = null;
  function stop() { active?.stop(); }
  function play(entry, report, { system = false, current = () => true } = {}) {
    if (!canStart()) {
      report('Finish the call or recording before playing this audio.');
      return null;
    }
    stop();
    stopOrdinarySpeech();
    const ac = new AbortController();
    let player, ctx, speech, unsubscribe, timer, scopeTimer;
    let disposed = false;
    const inScope = () => { try { return Boolean(current()); } catch { return false; } };
    const valid = () => !ac.signal.aborted && inScope();
    const dispose = () => {
      if (disposed) return;
      disposed = true;
      clearTimeout(timer);
      clearInterval(scopeTimer);
      unsubscribe?.();
      player?.stop();
      speech?.stop();
      if (ctx && ctx.state !== 'closed') void ctx.close().catch(() => {});
      if (active === handle) active = null;
    };
    const handle = {
      stop(message = 'Playback stopped.') {
        if (disposed) return;
        ac.abort();
        dispose();
        report(message);
      }
    };
    active = handle;
    if (!inScope()) {
      handle.stop('This audio is no longer available in this view.');
      return handle;
    }
    // Recheck while a buffer is already queued as well as before each chunk.
    scopeTimer = setInterval(() => {
      if (!inScope()) handle.stop('Playback stopped because this audio is no longer available.');
    }, 150);
    report(entry.text ? 'Preparing generated speech…' : 'Verifying the supplied audio…', true);
    void (async () => {
      // Resume inside the click, before hashing or loading the selected voice.
      let resumed;
      try { ctx = createContext(); resumed = Promise.resolve(ctx.resume()).catch(() => null); } catch { /* system voice can still work */ }
      let allowSystem = false;
      try {
        if (!valid()) return;
        if (entry.text && entry.text.length > 5000) fail('This utterance is too long to read aloud here.');
        const text = entry.text ? stripMarkdown(entry.text) : null;
        if (entry.text && !text?.trim()) fail('This utterance contains no text to read aloud.');
        const ctl = await loadVoiceChoice().catch(error => { if (entry.text) throw error; return null; });
        if (!valid()) return;
        const { selected, voices } = ctl?.snapshot() ?? {};
        allowSystem = Boolean(text && !system && selected !== 'os');
        const voice = voices?.find(item => item.id === selected)?.label;
        unsubscribe = ctl?.subscribe(() => { if (ctl.snapshot().selected !== selected) handle.stop(); });
        const settings = text ? speechOptions() : {};
        const useSystem = text && (system || selected === 'os');
        if (useSystem) {
          report(system ? 'Reading this text with the system voice instead…' : 'Reading this text with the system voice…', true);
          // Discover voices before starting the browser speaker. A stopped
          // fallback must never cancel or start someone else's later utterance.
          const voices = await whenVoicesReady(1500, voiceWindow);
          if (!valid()) return;
          if (!voices.length) fail('This browser has no voice installed for reading aloud.');
          let began = false;
          speech = speakSystem(text, { ...settings, win: voiceWindow, interrupt: false, onAudio: () => { began = true; } });
          await speech.done;
          if (valid() && !began) fail('The system voice could not begin playback.');
        } else {
          const route = entry.text && ctl.route();
          if (entry.text && !route) fail('The selected downloaded voice is unavailable.');
          if (!ctx) fail('This browser could not open audio playback.');
          await Promise.race([resumed, new Promise(resolve => { timer = setTimeout(resolve, 1500); })]);
          clearTimeout(timer);
          if (!valid()) return;
          if (ctx.state !== 'running') fail('The browser blocked audio playback. Press Play to try again.');
          player = playerFor({ createContext: () => ctx });
          let played = false;
          const write = (samples, rate) => {
            if (!valid()) return;
            if (!samples?.length) return;
            if (!played) report(entry.text ? 'Playing generated speech…' : 'Playing verified supplied audio…', true);
            player.push(samples, rate);
            played = true;
          };
          if (route) {
            report('Preparing speech with ' + (voice || 'the selected voice') + '…', true);
            timer = setTimeout(() => {
              handle.stop('The selected voice stopped responding.');
              report('The selected voice stopped responding.', false, true);
            }, 90000);
            await route.engine.speak(text, { onChunk: write, signal: ac.signal, speed: settings.rate || 1 });
            clearTimeout(timer);
          } else {
            const wave = await verifiedAudio(entry);
            write(wave.samples, wave.rate);
          }
          if (!valid()) return;
          if (!played) fail('No playable audio was produced.');
          await player.finish();
        }
        if (valid()) report('Playback finished. Press Play to repeat.');
      } catch (error) {
        if (valid()) report(error?.message || 'This audio could not be played.', false, allowSystem);
      } finally { dispose(); }
    })();
    return handle;
  }
  return { play, stop };
}
