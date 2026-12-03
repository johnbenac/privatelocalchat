import { managedRoomActions } from './managed-guest.mjs';

// Managed host invitation controls. A fresh host recognition proof comes
// from the selected operator connection and stays inside this transport.
export function createManagedRoomHost(profile, { hostOrigin, authorize, fetchRequest = fetch }) {
  const { bridgeOrigin, receiverOrigin, audience, encounter, resource, sponsorId, actions = ['work', 'read'], guestPath = '/' } = profile;
  const bridge = new URL(bridgeOrigin);
  const receiver = new URL(receiverOrigin);
  if (bridge.origin !== bridgeOrigin || bridge.protocol !== 'https:' || ![bridgeOrigin, receiverOrigin].includes(hostOrigin) ||
      !/^\/(?:[a-z0-9-]+\/)*[a-z0-9-]*$/.test(guestPath) ||
      !Array.isArray(actions) || !actions.length || new Set(actions).size !== actions.length ||
      !(actions.every(action => ['work', 'read'].includes(action)) ||
        actions.every(action => managedRoomActions.includes(action))) ||
      receiver.origin !== receiverOrigin || receiver.protocol !== 'https:' ||
      ![audience, encounter, resource, sponsorId].every(value => typeof value === 'string' && value.length) ||
      typeof authorize !== 'function') {
    throw new TypeError('Invalid managed host profile');
  }
  const lifetime = new AbortController();
  const scopes = { audience, encounter, resource };

  async function post(operation, data) {
    const signal = AbortSignal.any([lifetime.signal, AbortSignal.timeout(10000)]);
    if (signal.aborted) return { ok: false };
    try {
      const authorization = await authorize({ signal });
      if (signal.aborted || typeof authorization !== 'string' || !/^Bearer [A-Za-z0-9_-]+$/.test(authorization)) {
        return { ok: false };
      }
      const response = await fetchRequest(bridge.origin + '/v1/managed-guests/' + operation, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: authorization },
        body: JSON.stringify(data),
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal,
      });
      const reply = await response.json();
      if (signal.aborted || !response.ok || reply?.ok !== true ||
          typeof reply.participantId !== 'string' || !reply.participantId.trim() ||
          !Number.isSafeInteger(reply.epoch) || reply.epoch < 0) {
        return { ok: false };
      }
      if (data.participantId && (reply.participantId !== data.participantId || reply.epoch !== data.expectedEpoch + 1)) {
        return { ok: false };
      }
      const result = { ok: true, participantId: reply.participantId, epoch: reply.epoch };
      if (operation === 'issue' || operation === 'rotate') {
        if (typeof reply.bearer !== 'string' || !/^[a-f0-9]{64}$/.test(reply.bearer)) return { ok: false };
        const invitation = new URL(guestPath, receiver.origin);
        invitation.hash = new URLSearchParams({ invite: reply.bearer }).toString();
        result.invitation = invitation.href;
      }
      return result;
    } catch { return { ok: false }; }
  }

  const participant = ({ participantId, epoch }) => ({ participantId, expectedEpoch: epoch });
  return {
    issue(label, expires, fromParticipantId) {
      return post('issue', { ...scopes, origin: receiver.origin, sponsorId, expires, label,
        actions: ['join', ...['work', 'read', ...managedRoomActions].filter(action => actions.includes(action))], ...(fromParticipantId ? { fromParticipantId } : {}) });
    },
    rotate: (row, expires) => post('rotate', { ...participant(row), expires }),
    revoke: row => post('revoke', participant(row)),
    close: row => post('close', participant(row)),
    disconnect: () => lifetime.abort(),
  };
}

export function mountManagedRoomHost(root, host, { existing = [], invitationSeconds = 90, now = Date.now } = {}) {
  const { ownerDocument: document } = root;
  const people = new Map(existing.map(({ participantId, epoch, label }) =>
    [participantId, { participantId, epoch, label, active: true }]));
  const element = (tag, text) => {
    const result = document.createElement(tag);
    result.textContent = text ?? '';
    return result;
  };
  const heading = element('h1', 'Manage room access');
  const explanation = element('p', 'A forwarded invitation gives access as the same guest.');
  const status = element('p');
  status.setAttribute('role', 'status');
  const inviteRow = element('p');
  const roster = element('ul');
  roster.setAttribute('aria-label', 'Managed invitations');
  const form = element('form');
  const label = element('label', 'Guest name');
  const input = element('input');
  input.required = true;
  input.maxLength = 200;
  label.append(input);
  const invite = element('button', 'Invite');
  form.append(label, invite);
  const expires = () => Math.floor(now() / 1000) + invitationSeconds;
  let busy = false;
  let disconnected = false;

  async function perform(action, previous, apply) {
    if (busy || disconnected) return;
    busy = true;
    invite.disabled = true;
    inviteRow.replaceChildren();
    render();
    status.textContent = 'Updating room access…';
    try {
      const result = await apply();
      if (disconnected) return;
      if (!result.ok) {
        status.textContent = 'The access update is unconfirmed. Check the current grant before retrying.';
        return;
      }
      people.set(result.participantId, { participantId: result.participantId, epoch: result.epoch,
        label: previous.label, active: action === 'issue' || action === 'rotate' });
      if (result.invitation) {
        const link = element('a', 'Open the guest invitation');
        link.href = result.invitation;
        link.rel = 'noreferrer';
        inviteRow.append(link);
      }
      status.textContent = action === 'issue' || action === 'rotate' ? 'Invitation ready.' : 'Room access ended.';
    } finally {
      busy = false;
      if (!disconnected) {
        invite.disabled = false;
        render();
      }
    }
  }

  function render() {
    roster.replaceChildren();
    for (const row of people.values()) {
      const item = element('li', row.label + (row.active ? ' · Access granted' : ' · Access ended'));
      if (row.active) {
        for (const [text, action] of [['Replace invitation', 'rotate'], ['Revoke access', 'revoke'],
          ['End participation', 'close'], ['Invite linked guest', 'later']]) {
          const button = element('button', text);
          button.type = 'button';
          button.disabled = busy;
          button.addEventListener('click', () => {
            if (action === 'later') {
              if (!input.reportValidity()) return;
              void perform('issue', { label: input.value }, () => host.issue(input.value, expires(), row.participantId));
            } else void perform(action, row, () => host[action](row, expires()));
          });
          item.append(' ', button);
        }
      }
      roster.append(item);
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (input.value.trim()) void perform('issue', { label: input.value }, () => host.issue(input.value, expires()));
  });
  root.replaceChildren(heading, explanation, status, form, inviteRow, roster);
  render();
  const disconnect = () => {
    disconnected = true;
    host.disconnect();
    people.clear();
    root.replaceChildren();
  };
  root.ownerDocument.defaultView?.addEventListener('pagehide', disconnect, { once: true });
  return disconnect;
}
