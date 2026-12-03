import { consumeManagedGuestInvitation, joinManagedGuest } from './managed-guest.mjs';

const messages = {
  queued: 'Message queued.',
  uncertain: 'Delivery is uncertain. Check the original message before sending again.',
  cancelled: 'The room cancelled this message before delivery.',
  expired: 'This invitation expired.',
  revoked: 'Access to this room was revoked.',
  denied: 'The room refused this request.',
  authority_unavailable: 'The room could not verify access.',
  unavailable: 'The room is unavailable.',
  closed: 'You left the room.',
  'stream-ended': 'The connection ended. You can check the original message again.',
};

export async function mountManagedGuestRoom(root, profile, browser = window) {
  const bearer = consumeManagedGuestInvitation(browser.location, browser.history);
  const lifetime = new AbortController();
  const { document } = browser;
  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  const heading = element('h1', 'Private room');
  const explanation = element('p', 'Anyone holding a forwarded invitation can join under the same guest identity.');
  const status = element('p', 'Joining the room…');
  status.setAttribute('role', 'status');
  const participants = element('ul');
  participants.setAttribute('aria-label', 'Known participants');
  const ownPresence = element('li', 'This browser: guest joining');
  const residentPresence = element('li', 'Resident: availability unconfirmed');
  participants.append(ownPresence, residentPresence);
  const form = element('form');
  const label = element('label', 'Message');
  const input = element('textarea');
  input.required = true;
  label.append(input);
  const send = element('button', 'Send');
  const check = element('button', 'Check delivery');
  const leave = element('button', 'Leave');
  const output = element('ol');
  output.setAttribute('aria-label', 'Room replies');
  check.type = 'button';
  leave.type = 'button';
  form.append(label, send, check, leave);
  form.hidden = true;
  root.replaceChildren(heading, explanation, status, participants, form, output);

  let original;
  let guest;
  let pending = false;
  let departed = false;
  const rendered = new Set();
  const onPageHide = () => close();
  browser.addEventListener('pagehide', onPageHide, { once: true });

  guest = bearer ? await joinManagedGuest(profile, {
    bearer,
    receiverOrigin: browser.location.origin,
    signal: lifetime.signal,
    fetchRequest: browser.fetch.bind(browser),
  }) : { ok: false, state: 'denied' };
  if (departed) return;
  if (!guest.ok) {
    browser.removeEventListener('pagehide', onPageHide);
    status.textContent = messages[guest.state] || messages.denied;
    ownPresence.textContent = 'This browser: guest not joined';
    return;
  }

  function setPending(value) {
    pending = value;
    check.disabled = pending || !original;
    send.disabled = pending || Boolean(original && !original.complete) || !profile.actions.includes('work');
    input.disabled = send.disabled;
  }
  function show(id, outcome) {
    if (departed || original?.id !== id) return;
    if (outcome.ok && outcome.runtime) {
      for (const reply of outcome.replies) {
        if (rendered.has(reply.id)) continue;
        rendered.add(reply.id);
        output.append(element('li', (reply.interrupted ? 'Resident (interrupted): ' : 'Resident: ') + reply.text));
      }
      if (outcome.receipts.includes('exposed')) {
        residentPresence.textContent = 'Resident: received this message in context';
        status.textContent = 'Resident context exposure confirmed.';
        original.complete = true;
      } else if (outcome.runtime === 'refused') {
        residentPresence.textContent = 'Resident: message refused';
        status.textContent = 'The resident refused this message.';
        original.complete = true;
      } else if (outcome.receipts.includes('delivered')) {
        status.textContent = 'Delivered to the resident. Context exposure is still unconfirmed.';
      } else if (outcome.receipts.includes('accepted')) {
        status.textContent = 'Accepted by the host. Resident delivery is still unconfirmed.';
      } else status.textContent = messages.uncertain;
    } else if (outcome.ok && outcome.state === 'terminal') {
      if (outcome.text !== undefined) output.append(element('li', outcome.text));
      status.textContent = outcome.text === undefined ? 'The original reply is no longer available.' : 'Reply received.';
      original = undefined;
    } else {
      status.textContent = messages[outcome.state] || messages.uncertain;
      if (outcome.state === 'cancelled') original = undefined;
      if (outcome.state === 'expired' || outcome.state === 'revoked' || outcome.state === 'denied') close(outcome.state);
    }
  }
  function close(reason = 'closed') {
    departed = true;
    original = undefined;
    lifetime.abort();
    guest?.close();
    browser.removeEventListener('pagehide', onPageHide);
    status.textContent = messages[reason];
    ownPresence.textContent = 'This browser: guest disconnected';
    residentPresence.textContent = 'Resident: availability unconfirmed';
    form.hidden = true;
    output.replaceChildren();
  }
  leave.addEventListener('click', () => close());

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (departed || pending || (original && !original.complete) || !input.value.trim() || !profile.actions.includes('work')) return;
    const id = browser.crypto.randomUUID();
    const text = input.value;
    original = { id };
    input.value = '';
    setPending(true);
    status.textContent = 'Sending…';
    show(id, await guest.work(id, text));
    setPending(false);
  });
  check.addEventListener('click', async () => {
    if (departed || pending || !original) return;
    const { id } = original;
    setPending(true);
    status.textContent = 'Checking the original message…';
    const reconnect = await guest.reconnect();
    if (reconnect.ok && !departed) {
      show(id, await guest.subscribe(id, frame => show(id, frame)));
    } else show(id, reconnect);
    setPending(false);
  });

  status.textContent = 'Joined as a guest.';
  ownPresence.textContent = 'This browser: guest joined';
  setPending(false);
  form.hidden = false;
  return close;
}
