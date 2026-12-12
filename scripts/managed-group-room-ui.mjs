import { consumeManagedGuestInvitation, joinManagedGuest } from './managed-guest.mjs';

const AGENT_WORDS = {
  unconfirmed: 'Posted. Agent reply is unconfirmed.',
  pending: 'Posted. Delivered to the agent. No reply has been observed yet.',
  expired: 'Posted. No reply was observed before the check window ended.',
  'window-refused': 'Posted. The host refused this reply check.',
  'window-unknown': 'Posted. The reply outcome could not be confirmed within this host session.',
  silent: 'Posted. The agent did not reply.',
  unavailable: 'Posted. The agent is not running, so no reply is coming. Check the reply later.',
  unreachable: 'Posted. The agent could not be reached. Check the reply to ask what became of it.',
  refused: 'Posted. The agent does not accept this room, so no reply is coming.',
};

export async function mountManagedGroupRoom(root, profile, browser = root.ownerDocument.defaultView) {
  const { ownerDocument: document } = root;
  const node = (tag, words) => {
    const element = document.createElement(tag);
    element.textContent = words ?? '';
    return element;
  };
  const heading = node('h1', 'Private room');
  const status = node('p', 'Opening room access…');
  status.setAttribute('role', 'status');
  root.replaceChildren(heading, status);
  const lifetime = new AbortController();
  let access;
  let timer;
  function close(message) {
    lifetime.abort();
    browser.clearTimeout(timer);
    access?.close();
    root.replaceChildren(heading, status);
    status.textContent = message;
  }
  browser.addEventListener('pagehide', () => close('Room closed.'), { once: true });
  const bearer = consumeManagedGuestInvitation(browser.location, browser.history);
  access = await joinManagedGuest(profile, { bearer, receiverOrigin: browser.location.origin, signal: lifetime.signal });
  if (lifetime.signal.aborted) return;
  if (!access.ok) return close('Room access is unavailable.');

  const join = node('form');
  const nameLabel = node('label', 'Room name');
  const name = node('input');
  name.required = true;
  name.maxLength = 100;
  nameLabel.append(name);
  const enter = node('button', 'Enter room');
  join.append(nameLabel, enter);
  status.textContent = 'Choose the name other participants will see.';
  root.append(node('p', 'Anyone holding this invitation can enter with the same guest access.'), join);

  const peopleHeading = node('h2', 'Present');
  const people = node('ul');
  const historyHeading = node('h2', 'Messages');
  const history = node('ol');
  const form = node('form');
  const messageLabel = node('label', 'Message');
  const message = node('textarea');
  message.required = true;
  message.maxLength = 2000;
  messageLabel.append(message);
  const audienceLabel = node('label', 'Audience');
  const audience = node('select');
  audienceLabel.append(audience);
  const agentLabel = node('label', 'Ask a room agent');
  const agent = node('select');
  agentLabel.append(agent);
  const fileLabel = node('label', 'Attach text file');
  const file = node('input');
  file.type = 'file';
  file.accept = 'text/plain,.txt';
  fileLabel.append(file);
  const send = node('button', 'Post to room');
  const checkReply = node('button', 'Check reply');   // asks about the SAME message again; never sends a new one
  checkReply.type = 'button';
  checkReply.hidden = true;
  let checkable;
  form.append(messageLabel, audienceLabel, agentLabel, fileLabel, send, checkReply);
  let cursor = 0;

  function options(select, values, initial) {
    const previous = select.value;
    const defaultOption = node('option', initial);
    defaultOption.value = '';
    select.replaceChildren(defaultOption);
    for (const { id, label } of values) {
      const option = node('option', label);
      option.value = id;
      select.append(option);
    }
    if (values.some(({ id }) => id === previous)) select.value = previous;
  }

  function renderPost(post) {
    const line = node('li');
    line.append(node('strong', post.label + (post.kind === 'agent' ? ' (agent)' : '')), node('p', post.text));
    if (post.ending) line.append(node('p', post.ending));   // about the connection, never in her voice (docs/ROOM-RESIDENT.md)
    if (post.attachmentName) {
      const button = node('button', 'Open ' + post.attachmentName);
      button.addEventListener('click', async () => {
        const result = await access.room('asset-read', { id: post.id });
        if (lifetime.signal.aborted) return;
        if (!result?.ok) {
          if (result?.state === 'closed') return close('Room access ended.');
          status.textContent = 'This attachment is unavailable.';
          return;
        }
        const preview = node('pre', result.attachment.text);
        button.replaceWith(preview);
      });
      line.append(button);
    }
    history.append(line);
  }

  async function refresh() {
    if (lifetime.signal.aborted) return;
    const result = await access.room('room-read', { after: cursor });
    if (lifetime.signal.aborted) return;
    if (result?.state === 'closed') return close('Room access ended.');
    if (result?.ok) {
      cursor = result.cursor;
      people.replaceChildren(...result.people.map(({ label }) => node('li', label)));
      options(audience, result.people.filter(({ id }) => id !== access.participantId), 'Everyone present');
      options(agent, result.agents, 'No agent');
      for (const post of result.posts) renderPost(post);
    }
    timer = browser.setTimeout(refresh, 1500);
  }

  join.addEventListener('submit', async event => {
    event.preventDefault();
    if (enter.disabled) return;
    enter.disabled = true;
    const result = await access.room('room-join', { label: name.value });
    if (lifetime.signal.aborted) return;
    if (!result?.ok) {
      enter.disabled = false;
      status.textContent = 'Could not enter the room. Check your room access.';
      return;
    }
    root.replaceChildren(heading, status, peopleHeading, people, historyHeading, history, form);
    status.textContent = 'Room joined.';
    void refresh();
  });

  let pending;
  checkReply.addEventListener('click', () => {
    if (!checkable || send.disabled) return;
    pending = { ...checkable, checkReply: true };   // a check must find this original and never create a post
    form.noValidate = true;   // the draft was cleared when it was posted; the saved post is what is asked about
    form.requestSubmit();
    form.noValidate = false;
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled) return;
    send.disabled = true;
    try {
      if (!pending) {
        const selected = file.files[0];
        const draft = { original: browser.crypto.randomUUID(), text: message.value,
          ...(audience.value && { recipients: [audience.value] }),
          ...(agent.value && { agentId: agent.value }) };
        if (selected?.size > 6000) {
          status.textContent = 'This room accepts text files up to 6 KB.';
          return;
        }
        const attachment = selected && { name: selected.name, text: await selected.text() };
        if (lifetime.signal.aborted) return;
        pending = { ...draft, ...(attachment && { attachment }) };
      }
      const result = await access.room('room-post', pending);
      if (lifetime.signal.aborted) return;
      if (result?.state === 'closed') return close('Room access ended.');
      if (result?.state === 'audience_changed') {
        pending = undefined;
        status.textContent = 'A selected participant left. Choose an audience before posting.';
        return;
      }
      if (result?.state === 'original_conflict') {
        pending = undefined;
        status.textContent = 'The room already has different content for this message.';
        return;
      }
      if (!result?.ok) {
        status.textContent = 'Posting is unconfirmed. Retry to check the same message.';
        return;
      }
      const unresolved = pending && result.agentState && !['recorded', 'silent', 'expired', 'window-refused', 'window-unknown'].includes(result.agentState);
      if (unresolved) checkable = pending;
      else if (pending.agentId) checkable = undefined;
      checkReply.hidden = !checkable;
      if (!pending.checkReply) form.reset();
      pending = undefined;
      status.textContent = AGENT_WORDS[result.agentState] ?? 'Posted.';
    } catch {
      status.textContent = 'The message attachment could not be read.';
    } finally {
      send.disabled = false;
    }
  });
}
