import { readTranscriptionWav } from './local-transcription-wav.mjs';

export async function openLocalTranscription({ el, dialogs, describe, transcribe }) {
  const picker = el('input');
  picker.type = 'file';
  picker.accept = 'audio/wav,audio/x-wav,.wav';
  const label = el('label', null, 'WAV recording');
  label.append(picker);
  const source = await describe();
  const hint = el('p', 'hint-text', 'Choose a 16 kHz mono PCM WAV file, 0.3–30 seconds long. Your recording stays on this device.');
  const model = el('p', 'hint-text', source ? `First use may download ${source.megabytes} MB of English recognition files from ${source.label}.` : 'There is no configured source for the recognition files.');
  const status = el('p');
  status.setAttribute('role', 'status');
  const result = el('textarea');
  result.hidden = true;
  result.rows = 6;
  result.style.width = '100%';
  result.setAttribute('aria-label', 'Transcript');
  const start = el('button', 'primary', 'Transcribe');
  start.type = 'button';
  start.disabled = true;
  const stop = el('button', 'secondary', 'Stop');
  stop.type = 'button';
  stop.hidden = true;
  const copy = el('button', 'secondary', 'Copy transcript');
  copy.type = 'button';
  copy.hidden = true;

  const dialog = dialogs.open({ title: 'Transcribe on this device', content: [hint, model, label, start, stop, status, result, copy] });
  let task = null;
  stop.addEventListener('click', () => {
    task?.abort();
    stop.disabled = true;
    status.textContent = 'Stopping transcription…';
  });
  dialog.onClose = () => { task?.abort(); picker.value = ''; result.value = ''; };
  picker.addEventListener('change', () => {
    start.disabled = !source || !picker.files?.length || Boolean(task);
    result.value = '';
    result.hidden = copy.hidden = true;
    status.textContent = '';
  });
  start.addEventListener('click', async () => {
    if (task || !picker.files?.length) return;
    task = new AbortController();
    const { signal } = task;
    const file = picker.files[0];
    start.disabled = picker.disabled = true;
    stop.hidden = stop.disabled = false;
    result.hidden = copy.hidden = true;
    result.value = '';
    status.textContent = 'Checking the audio file…';
    try {
      const audio = await readTranscriptionWav(file);
      signal.throwIfAborted();
      const transcript = await transcribe(audio, { signal, onPhase: phase => {
        if (!signal.aborted && !dialog.closed) status.textContent = phase === 'load'
          ? 'Preparing recognition on this device…' : 'Transcribing…';
      } });
      if (signal.aborted || dialog.closed) return;
      result.value = transcript.text;
      result.hidden = copy.hidden = !transcript.text;
      status.textContent = !transcript.text ? 'No speech was recognized.' : transcript.finishReason === 'length'
        ? 'Transcript reached the model’s length limit. Try a shorter recording.' : 'Transcript ready. You can edit it before copying.';
    } catch (error) {
      if (dialog.closed) return;
      status.textContent = signal.aborted || error.name === 'AbortError' ? 'Transcription stopped.'
        : error.code === 'invalid-wav' ? error.message
        : error.code === 'memory-over-budget' ? 'There is not enough memory for transcription. Unload a model and try again.'
        : 'Transcription could not run on this device. Check the model source and try again.';
    } finally {
      task = null;
      picker.disabled = false;
      start.disabled = !source || !picker.files?.length;
      stop.hidden = true;
    }
  });
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(result.value); status.textContent = 'Transcript copied.'; }
    catch { result.focus(); result.select(); }
  });
  return dialog;
}
