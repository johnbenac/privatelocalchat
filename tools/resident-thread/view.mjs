// SPDX-License-Identifier: AGPL-3.0-only
import { createMindScreen } from '../../chat/mind/mind-screen.mjs';
import { replyMessageId } from '../../chat/mind/mind-model.mjs';

const screen = createMindScreen({ onConnection: () => poll(true) });
document.body.append(screen.root);
screen.form.remove();
const reconnect = document.querySelector('#mindConnection');
reconnect.textContent = 'Reconnect';
screen.show();
let items = new Map(),
  state = 'checking',
  announcement,
  timer,
  busy = false;
let running = [false, false];
let replay = true;
function draw() {
  const live = state === 'ok';
  const sentence = live
    ? running.map((on, i) => ['Theo', 'Lucia'][i] + (on ? ' is running.' : ' is unavailable.')).join(' ')
    : state === 'checking'
      ? 'Checking the private thread…'
      : state === 'refused'
        ? 'Access to the private thread was refused.'
        : 'The private thread is unavailable.';
  const ok = live && running.every(Boolean);
  screen.render({
    name: 'Theo and Lucia',
    reach: 'Private thread · Read only while this tab is open',
    status: {
      kind: state,
      sentence,
      actions: [],
      tone: ok ? 'good' : 'warn',
      shape: ok ? 'dot' : 'ring-dashed',
      assertive: !live && state !== 'checking',
    },
    items: [...items.values()],
    composer: { disabled: true, reason: '' },
    announce: announcement,
  });
}
async function poll(reset = false) {
  if (busy) return;
  busy = true;
  reconnect.disabled = true;
  clearTimeout(timer);
  try {
    const batch = await window.readThread(reset || replay);
    state = batch.state;
    replay = state !== 'ok';
    if (state === 'refused') {
      items.clear();
      announcement = null;
      document.querySelector('#mindAnnounce').textContent = '';
    }
    if (state === 'ok') {
      const next = new Map(items);
      for (const row of batch.rows) {
        const id = replyMessageId({
          source: 'planner-thread:' + batch.thread,
          id: row.id + ':thread-message:' + row.id + ':said',
        });
        const prior = next.get(row.id);
        if (prior) {
          if (
            prior.id !== id ||
            prior.speaker !== row.speaker ||
            prior.text !== row.text ||
            prior.parent !== row.parent ||
            prior.at !== row.at
          )
            throw Error();
          continue;
        }
        const unasked = row.speaker !== 'John' && next.get(row.parent)?.speaker !== 'John';
        next.set(row.id, { ...row, id, role: unasked ? 'unasked' : 'participant' });
      }
      if (next.size > items.size)
        announcement = { n: next.size, text: [...next.values()].at(-1).speaker + ' added a message.' };
      items = next;
    }
  } catch {
    state = 'unavailable';
    replay = true;
  } finally {
    busy = false;
    reconnect.disabled = false;
    draw();
    if (state !== 'refused') timer = setTimeout(() => poll(), 2500);
  }
}
async function checkHosts() {
  try {
    running = await window.hostStates();
  } catch {
    running = [false, false];
  }
  draw();
  setTimeout(checkHosts, 1000);
}
draw();
checkHosts();
poll();
