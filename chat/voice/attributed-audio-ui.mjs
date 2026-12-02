// SPDX-License-Identifier: AGPL-3.0-only

export function attributedAudioControls({ el, playback, entry, current }) {
  const root = el('section', 'char-audio');
  root.setAttribute('aria-label', entry.kind + ' for ' + entry.speaker);
  const status = el('p', null);
  status.setAttribute('role', 'status');
  function action(label, run) {
    const button = el('button', 'secondary', label);
    button.type = 'button';
    button.addEventListener('click', run);
    return button;
  }
  let run;
  const report = (message, busy = false, system = false) => {
    status.textContent = message;
    play.disabled = busy;
    stop.disabled = !busy;
    fallback.hidden = !system;
  };
  const start = (system = false) => { run = playback.play(entry, report, { system, current }); };
  const play = action('Play', () => start());
  play.setAttribute('aria-label', 'Play ' + entry.kind.toLowerCase() + ' for ' + entry.speaker);
  const stop = action('Stop', () => run?.stop());
  stop.setAttribute('aria-label', 'Stop audio for ' + entry.speaker);
  const fallback = action('Read with system voice instead', () => start(true));
  fallback.hidden = true;
  stop.disabled = true;
  root.append(el('p', null, entry.speaker + ' — ' + entry.kind),
    el('p', 'muted', entry.origin));
  if (entry.author || entry.license) root.append(el('p', 'muted', [entry.author, entry.license].filter(Boolean).join(' · ')));
  if (entry.alt) root.append(el('p', null, entry.alt));
  if (entry.text) root.append(el('p', null, entry.text));
  else if (entry.transcript) root.append(el('p', null, 'Supplied transcript: ' + entry.transcript));
  else root.append(el('p', 'muted', 'No transcript was supplied.'));
  root.append(play, stop, fallback, status);
  return { root, stop: () => run?.stop() };
}
