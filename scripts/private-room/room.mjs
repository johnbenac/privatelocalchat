import { validateConfig } from '/contracts/addressing/0.1.0-draft.1/addressing.mjs';
import { connect } from '/contracts/carrier/0.1.0-draft.1/client.mjs';
import { prove } from '/contracts/invitation/0.1.0-draft.1/invitation.mjs';

const element = id => document.getElementById(id);
const { carrierPort, media } = await fetch('/room-config.json').then(response => response.json());
const key = await crypto.subtle.generateKey('Ed25519', false, ['sign', 'verify']);
const holder = (await crypto.subtle.exportKey('jwk', key.publicKey)).x;
element('holder').value = holder;
const status = text => { element('status').textContent = text; };
status('Share your holder key to request an invitation.');
let enrollment, link, me, generation = 0, last;
const roomMedia = media
  ? (await import('/room-media-ui.mjs')).mountRoomMedia({ send, admitted: () => link && me })
  : null;
function send(frame) {
  if (link?.send('durable', frame).ok) return true;
  status('The link could not send. Reconnect to check the original send.');
  return false;
}

function setChoices(select, values) {
  for (const option of [...select.options]) if (option.dataset.room) option.remove();
  for (const row of values) {
    const option = new Option(row.label, row.id);
    option.dataset.room = 'on';
    select.add(option);
  }
}
async function join() {
  const attempt = ++generation;
  roomMedia?.reset();
  me = undefined;
  link?.close();
  link = undefined;
  status('Connecting directly…');
  try {
    const direct = {
      url: 'ws://127.0.0.1:' + carrierPort + '/', tokenRef: 'ref:room-invitation',
      binding: enrollment.invitation.body.id + '-' + crypto.randomUUID().replaceAll('-', '').slice(0, 12),
      generation: attempt,
    };
    if (!validateConfig({ endpoints: { direct } }).ok) throw new Error('Invalid direct endpoint.');
    const { url, binding, generation: epoch } = direct;
    const connection = await connect({ url, binding, generation: epoch, token: enrollment.token });
    if (attempt !== generation) return connection.close();
    link = connection;
    connection.onLost(() => {
      if (link !== connection) return;
      link = undefined;
      me = undefined;
      roomMedia?.reset();
      status('Disconnected. Reconnect to resume this participant.');
      element('send').disabled = true;
    });
    connection.onFrame(async frame => {
      if (link !== connection) return;
      if (frame.type === 'challenge') {
        const proof = await prove(frame.challenge, enrollment.invitation, key.privateKey);
        if (link === connection) send({ type: 'present', presented: { ...enrollment.invitation, proof } });
      } else if (frame.type === 'admitted') {
        me = frame.participantId;
        element('admission').hidden = true;
        element('room').hidden = false;
        element('send').disabled = false;
        status('Connected directly.');
        if (last) send({ type: 'status', requestId: last.requestId });
      } else if (frame.type === 'media-grant' || (frame.type === 'refused' && frame.code === 'media-unavailable')) {
        roomMedia?.accept(frame);
      } else if (frame.type === 'room') {
        roomMedia?.members(frame.members);
        const audience = element('audience'), agent = element('agent');
        const audienceValue = audience.value, agentValue = agent.value;
        setChoices(audience, frame.members.filter(row => row.id !== me));
        setChoices(agent, frame.agents);
        audience.value = [...audience.options].some(option => option.value === audienceValue) ? audienceValue : 'self';
        agent.value = [...agent.options].some(option => option.value === agentValue) ? agentValue : '';
        element('events').replaceChildren(...frame.events.map(event => {
          const item = document.createElement('li');
          item.dataset.event = event.id;
          item.dataset.speaker = event.who;
          item.textContent = event.label + ' (' + event.source + ')\n' + event.text;
          return item;
        }));
      } else if (frame.type === 'outcome') {
        status('Original send: ' + frame.state + '.');
        element('resend').hidden = frame.requestId !== last?.requestId || frame.state !== 'not-received';
      } else if (frame.type === 'revoked') {
        roomMedia?.reset();
        me = undefined;
        link = undefined;
        enrollment = undefined;
        last = undefined;
        connection.close();
        element('room').hidden = true;
        element('events').replaceChildren();
        element('admission').hidden = false;
        status('Your invitation was revoked.');
      } else if (frame.type === 'refused') {
        status('Request refused. ' + frame.code);
      }
    });
    send({ type: 'join' });
  } catch {
    if (attempt === generation) status('The room is unavailable or the invitation was refused.');
  }
}
element('admit').addEventListener('submit', event => {
  event.preventDefault();
  try {
    const candidate = JSON.parse(element('invite').value);
    if (candidate.invitation?.body?.holder !== holder || typeof candidate.token !== 'string') throw new Error();
    enrollment = candidate;
    element('invite').value = '';
    void join();
  } catch {
    status('This invitation does not match your holder key.');
  }
});
element('reconnect').addEventListener('click', () => void join());
element('leave').addEventListener('click', () => {
  roomMedia?.reset();
  send({ type: 'leave' });
  link?.close();
});
element('recover').addEventListener('click', () => {
  if (last) send({ type: 'status', requestId: last.requestId });
});
element('resend').addEventListener('click', () => {
  if (last) send(last);
  element('resend').hidden = true;
});
element('post').addEventListener('submit', event => {
  event.preventDefault();
  const text = element('text').value;
  const audience = element('audience').value;
  if (!text.trim() || !link || !me) return;
  last = { type: 'post', text, requestId: crypto.randomUUID(), agentId: element('agent').value || undefined,
    audience: audience === 'room' ? audience : [audience === 'self' ? me : audience] };
  element('recover').hidden = false;
  send(last);
  element('text').value = '';
});
