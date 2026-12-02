// Real Web Audio buffers and the real Kitten model. The provider supplies text
// for an explicitly scheduled named agent; the browser makes the audio.
import { fileURLToPath } from 'node:url';
import { launch, assert } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const h = await launch({ port: 18485, profileDir: newProfileDir('attributed-audio'), init: () => {
  window.playedAudio = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) {
    const buffer = this.buffer, samples = buffer.getChannelData(0);
    let peak = 0;
    for (const sample of samples) peak = Math.max(peak, Math.abs(sample));
    window.playedAudio.push({ frames: samples.length, rate: buffer.sampleRate, peak });
    if (window.captureSpeech) window.suppliedPcm = { samples: new Float32Array(samples), rate: buffer.sampleRate };
    return start.apply(this, args);
  };
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  crypto.subtle.digest = async (algorithm, data) => {
    if (window.holdCue && data.byteLength === 1644) {
      await new Promise(resolve => { window.releaseCue = resolve; });
    }
    return digest(algorithm, data);
  };
  const RealContext = window.AudioContext;
  window.AudioContext = class extends RealContext {
    get state() { return window.blockPlayback ? 'suspended' : super.state; }
    resume() { return window.blockPlayback ? Promise.resolve() : super.resume(); }
  };
} });
const { page } = h;
const audio = name => page.getByRole('region', { name, exact: true });
const status = (region, pattern) => region.getByRole('status').getByText(pattern).waitFor();
const count = () => page.evaluate(() => window.playedAudio.length);
const close = title => page.getByRole('dialog', { name: title, exact: true }).getByRole('button', { name: 'Close', exact: true }).last().click();

try {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell);
  await page.locator('#shellPlus').click();
  await page.locator('.shell-pop .shell-pop-row').filter({ hasText: 'Instructions for this chat' }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#importCharacterBtn').click()]);
  await chooser.setFiles(fileURLToPath(new URL('../../vendor/authored-profiles/authored-profiles/examples/bex.bundle.json', import.meta.url)));
  await page.locator('.app-dialog .dialog-actions .primary').click();
  await page.locator('#savedCharactersBtn').click();
  const library = page.getByRole('dialog', { name: 'Saved characters', exact: true });
  const saved = library.locator('.char-item').filter({ hasText: 'Bex' });
  const individualId = await saved.getAttribute('data-individual');
  await saved.getByRole('button', { name: 'Details' }).click();
  const cue = audio('Prepared audio for Bex');
  await cue.getByText(/contains no spoken words/).waitFor();
  assert((await cue.innerText()).includes('CC0-1.0') && (await cue.innerText()).includes('T415 original synthetic fixture'),
    'the cue shows its declared author, licence, and no-words alternative');
  assert(await count() === 0, 'nothing played by opening details');
  const cuePlay = cue.getByRole('button', { name: 'Play prepared audio for Bex' });
  await cuePlay.click();
  await status(cue, /Playback finished/);
  const [wave] = await page.evaluate(() => window.playedAudio);
  assert(wave.frames / wave.rate === 0.1 && wave.peak > 0.01, 'the exact Bex cue was scheduled as a nonzero 100 ms wave');
  await cuePlay.click();
  await status(cue, /Playback finished/);
  assert(await count() === 2, 'repeat is another deliberate playback');
  await page.evaluate(() => { window.holdCue = true; });
  await cuePlay.click();
  await page.waitForFunction(() => Boolean(window.releaseCue));
  await cue.getByRole('button', { name: 'Stop audio for Bex' }).click();
  await page.evaluate(() => { window.holdCue = false; window.releaseCue(); });
  await status(cue, /Playback stopped/);
  assert(await count() === 2, 'stop before the verification returns suppresses playback');
  console.log('PASS Bex cue, provenance, replay and cancellation', JSON.stringify(wave));
  await close('Bex');
  await close('Saved characters');

  // Direct admitted receiver fixture uses the real registration boundary. The
  // queue itself, generation, and all playback actions use visible controls.
  const registered = await page.evaluate(individualId => window.plcApp.encounters.registerParticipant({
    thread: window.plcApp.currentThreadId(), id: 'p:fixture:bex', storedCharacterId: individualId
  }), individualId);
  assert(registered.ok && registered.participant.individualId === individualId, 'the plan names the admitted Bex');
  await page.locator('#voicePill').click();
  await page.getByRole('menuitemradio').filter({ hasText: 'Kitten' }).click();
  await page.waitForFunction(() => document.querySelector('#voicePill').dataset.status === 'ready'
    && document.querySelector('#voicePill').innerText.includes('Kitten'), null, { timeout: 150000 });
  const before = await count();

  await page.getByRole('button', { name: 'Reply sequence' }).click();
  const queue = page.getByRole('dialog', { name: 'Conversation queue' });
  await queue.getByLabel('Participant', { exact: true }).selectOption({ label: 'Bex' });
  await queue.getByRole('button', { name: 'Add participant with current model' }).click();
  await queue.getByRole('button', { name: 'Arm for next message' }).click();
  await page.locator('#messageInput').fill('Here is a short sentence.');
  await page.locator('#sendBtn').click();
  await page.getByRole('button', { name: 'Reply sequence' }).click();
  await queue.getByRole('button', { name: 'Listen to Bex' }).click();
  const speech = audio('Generated speech for Bex');
  assert(await count() === before, 'opening the attributed text does not play generated speech');
  await page.evaluate(() => { window.blockPlayback = true; });
  await speech.getByRole('button', { name: 'Play generated speech for Bex' }).click();
  await status(speech, /blocked audio playback/);
  const fallback = speech.getByRole('button', { name: 'Read with system voice instead' });
  await fallback.waitFor();
  assert(await count() === before, 'blocked playback schedules no waveform');
  await fallback.click();
  await status(speech, /Playback finished|no voice installed|does not offer|could not|speech synthesis|stopped speaking/i);
  const fallbackResult = await speech.getByRole('status').textContent();
  assert(await count() === before, 'the explicit system fallback does not schedule downloaded audio');
  await page.evaluate(() => { window.blockPlayback = false; window.captureSpeech = true; });
  await speech.getByRole('button', { name: 'Play generated speech for Bex' }).click();
  await status(speech, /Playback finished/);
  const generated = await page.evaluate(index => window.playedAudio.slice(index), before);
  assert(generated.some(wave => wave.frames > 2000 && wave.peak > 0.01), 'real downloaded Kitten generated a nonzero waveform');
  assert(await page.locator('.message.assistant').count() === 0, 'reading an attributed reply does not put it in regular chat');
  console.log('PASS attributed generated speech, blocked output and deliberate fallback control', JSON.stringify({ generated, fallbackResult }));

  await page.evaluate(() => { window.captureSpeech = false; });
  await h.context.setOffline(true);
  const beforeOffline = await count();
  await speech.getByRole('button', { name: 'Play generated speech for Bex' }).click();
  await status(speech, /Playback finished/);
  assert(await count() > beforeOffline, 'the prepared downloaded voice still plays offline');
  await close('Listen to Bex');

  // Separate direct supplied-recording fixture. It packages the already
  // recorded PCM as a local PCM WAV and supplies its transcript independently.
  const suppliedFixture = await page.evaluate(async () => {
    const module = '/releases/' + window.APP_BUILD.commit + '/chat/voice/';
    const [{ createAttributedAudio }, { attributedAudioControls }] = await Promise.all([
      import(module + 'attributed-audio.mjs'), import(module + 'attributed-audio-ui.mjs')
    ]);
    const { samples, rate } = window.suppliedPcm;
    const bytes = new Uint8Array(44 + samples.length * 2);
    const wave = new DataView(bytes.buffer);
    const tag = (offset, value) => bytes.set(new TextEncoder().encode(value), offset);
    tag(0, 'RIFF'); wave.setUint32(4, bytes.length - 8, true); tag(8, 'WAVE');
    tag(12, 'fmt '); wave.setUint32(16, 16, true); wave.setUint16(20, 1, true);
    wave.setUint16(22, 1, true); wave.setUint32(24, rate, true); wave.setUint32(28, rate * 2, true);
    wave.setUint16(32, 2, true); wave.setUint16(34, 16, true); tag(36, 'data');
    wave.setUint32(40, samples.length * 2, true);
    samples.forEach((sample, i) => wave.setInt16(44 + 2 * i, Math.max(-1, Math.min(1, sample)) * 32767, true));
    const hash = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))]
      .map(b => b.toString(16).padStart(2, '0')).join('');
    const playback = createAttributedAudio({ loadVoiceChoice: async () => ({
      snapshot: () => ({ selected: 'kitten' }), subscribe: () => () => {},
      route() { throw new Error('Supplied speech must not invoke a synthesizer.'); }
    }) });
    const el = (type, cls, text) => Object.assign(document.createElement(type), {
      className: cls || '', textContent: text || ''
    });
    const recording = attributedAudioControls({ el, playback, entry: {
      kind: 'Supplied recording', speaker: 'Bex', author: 'Synthetic fixture', license: 'CC0-1.0',
      origin: 'Local qualification fixture', alt: 'A voice reading a short sentence.',
      transcript: 'Reply to: Here is a short sentence.',
      resource: { mediaType: 'audio/wav', size: bytes.length, sha256: 'sha256:' + hash, retained: true },
      bytes: () => bytes
    } });
    const dialog = window.plcDialogs.open({ title: 'Supplied speech fixture', content: recording.root });
    dialog.onClose = recording.stop;
    return { sha256: hash, bytes: bytes.length };
  });
  const recording = audio('Supplied recording for Bex');
  await recording.getByText('Supplied transcript: Reply to: Here is a short sentence.', { exact: true }).waitFor();
  const beforeRecording = await count();
  await recording.getByRole('button', { name: 'Play supplied recording for Bex' }).click();
  await status(recording, /Playback finished/);
  const supplied = await page.evaluate(() => window.playedAudio.at(-1));
  assert(await count() === beforeRecording + 1 && supplied.frames === generated[0].frames
    && Math.abs(supplied.peak - generated[0].peak) < 0.001, 'supplied speech replays verified PCM without synthesis');
  console.log('PASS offline-prepared generated speech and separate supplied speech with transcript', JSON.stringify({ ...supplied, ...suppliedFixture }));
} finally {
  await h.close();
}
