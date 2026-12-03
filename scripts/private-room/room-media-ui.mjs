import { createRoomPcm } from './room-pcm.mjs';

const FRAME_SAMPLES = 320;
const RATE = 16000;
const GRANT_WAIT_MS = 8000;

export function mountRoomMedia({ send, admitted }) {
  const element = id => document.getElementById(id);
  const panel = element('media');
  const status = element('mediaStatus');
  const output = element('mediaFrames');
  const play = element('sendMediaSample');
  const join = element('joinMedia');
  const leave = element('leaveMedia');
  const reconnect = element('reconnectMedia');
  const names = new Map();
  const tracks = new Map();
  let audio, connection, pending, grantTimer;

  function clear(track) {
    for (const node of track.nodes) node.stop();
    track.nodes.clear();
  }

  function clearPending() {
    clearTimeout(grantTimer);
    grantTimer = undefined;
    pending = undefined;
  }

  function reset() {
    clearPending();
    connection?.disconnect();
    connection = undefined;
    for (const track of tracks.values()) clear(track);
    tracks.clear();
    output.replaceChildren();
    play.disabled = true;
    reconnect.disabled = true;
    status.textContent = 'Audio disconnected.';
    for (const key of ['stream', 'epoch', 'principal']) delete status.dataset[key];
  }

  function render({ principal, epoch, stream, seq, pcm, reset: resetStream }) {
    if (audio?.state !== 'running') return;
    let track = tracks.get(principal);
    if (!track) {
      track = { nodes: new Set(), row: document.createElement('li'), next: 0 };
      tracks.set(principal, track);
      output.append(track.row);
    }
    if (resetStream) {
      clear(track);
      track.next = 0;
    }
    const current = audio.currentTime;
    if (track.next > current + 0.12) return;
    const buffer = audio.createBuffer(1, FRAME_SAMPLES, RATE);
    const samples = buffer.getChannelData(0);
    const bytes = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
    for (let i = 0; i < FRAME_SAMPLES; i++) samples[i] = bytes.getInt16(i * 2, true) / 32768;
    const node = audio.createBufferSource();
    node.buffer = buffer;
    node.connect(audio.destination);
    track.nodes.add(node);
    node.onended = () => track.nodes.delete(node);
    const start = Math.max(current + 0.01, track.next);
    node.start(start);
    track.next = start + buffer.duration;
    Object.assign(track.row.dataset, { principal, epoch, stream, seq, samples: FRAME_SAMPLES });
    track.row.textContent = (names.get(principal) ?? principal) + ' · audio received';
  }

  function changed(state) {
    play.disabled = state !== 'connected';
    reconnect.disabled = !connection || state === 'connecting';
    status.textContent = ({
      connected: 'Audio connected.',
      connecting: 'Connecting audio…',
      disconnected: 'Audio disconnected.',
      withdrawn: 'Audio authorization ended.',
      refused: 'Audio authorization refused.',
    })[state] ?? 'Audio unavailable. Text is still available.';
    if (state !== 'connected' && state !== 'connecting') {
      for (const track of tracks.values()) clear(track);
      tracks.clear();
      output.replaceChildren();
    }
  }

  join.onclick = async () => {
    if (!admitted() || pending || connection?.state() === 'connected') return;
    pending = crypto.randomUUID();
    const id = pending;
    grantTimer = setTimeout(() => {
      clearPending();
      changed('unavailable');
    }, GRANT_WAIT_MS);
    try {
      audio ??= new AudioContext();
      await audio.resume();
      if (pending !== id) return;
      if (!admitted() || !send({ type: 'media-grant', requestId: id })) {
        clearPending();
        changed('unavailable');
      }
    } catch {
      if (pending === id) {
        clearPending();
        changed('unavailable');
      }
    }
  };
  function connect(current) {
    void current.connect().then(ready => {
      if (connection === current && current.state() === 'connected') {
        Object.assign(status.dataset, { stream: ready.stream, epoch: ready.epoch, principal: ready.principal });
      }
    }).catch(() => {});
  }

  leave.onclick = () => {
    if (pending) return reset();
    connection?.disconnect();
  };
  reconnect.onclick = () => {
    if (!admitted() || !connection) return;
    connection.disconnect();
    connect(connection);
  };
  play.onclick = () => {
    const frame = new Uint8Array(FRAME_SAMPLES * 2);
    const bytes = new DataView(frame.buffer);
    for (let i = 0; i < FRAME_SAMPLES; i++) {
      bytes.setInt16(i * 2, Math.round(3200 * Math.sin(2 * Math.PI * 440 * i / RATE)), true);
    }
    connection?.send(frame);
  };

  panel.hidden = false;
  return {
    reset,
    members(rows) {
      names.clear();
      for (const row of rows) names.set(row.id, row.label);
    },
    accept(grant) {
      if (!pending || grant.requestId !== pending) return;
      clearPending();
      if (grant.type !== 'media-grant' || grant.principal !== admitted()) {
        changed('refused');
        return;
      }
      connection?.disconnect();
      const { room, principal, epoch, capability } = grant;
      try {
        connection = createRoomPcm({ origin: location.origin, room, principal, epoch, capability,
          onFrame: render, onState: changed });
        connect(connection);
      } catch {
        changed('refused');
      }
    },
  };
}
