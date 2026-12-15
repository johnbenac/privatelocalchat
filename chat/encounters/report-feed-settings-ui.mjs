// Settings view for saved report-feed approvals. The product assembly owns
// participant registration, scope validation, credential handling and sending.
// Optional choose(id, receiver) selects a feed for one message. Optional
// chooseRecipient(receiver) selects just a recipient for one message, and
// registerRecipient(name, {thread}) adds a named recipient in the current chat.
// api.read() -> { ok, feeds }; api.participants() -> { thread, participants }
// api.approve(draft, {token?}) and api.revoke(id) -> { ok, code? }
// A participant is {id, name, kind, individualId}. API methods can be asynchronous.

const failureText = result => {
  if (result?.code === 'draft-present') return 'Choose a recipient before writing a new draft.';
  switch (result?.code) {
    case 'invalid-feed': return 'Check the feed address, source ID, source audience and participants.';
    case 'invalid-participant': return 'Choose a speaker and recipient who are registered in this conversation.';
    case 'wrong-thread': return 'The conversation changed. Choose the speaker and recipient again.';
    case 'feed-not-approved': return 'This approval is no longer available for this recipient.';
    case 'feed-limit': return 'The saved feed limit has been reached.';
    case 'busy': return 'Feed approvals are busy. Try again in a moment.';
    case 'vault-protected': return 'Private report feeds are unavailable while the vault is on.';
    case 'read-only': return 'Feed approvals are read-only in this tab.';
    case 'unconfirmed': return 'The change could not be confirmed. Check the saved approvals before trying again.';
    default: return 'The change to feed approvals could not be saved.';
  }
};

const namedParticipant = ({ id, name }) => typeof id === 'string' && id
  && typeof name === 'string' && name.trim();
const receivingAgent = ({ kind, individualId }) => kind === 'agent'
  && typeof individualId === 'string' && individualId.trim();

export function createReportFeedSettingsView({ h, row, card, btn, api, allowToken = false }) {
  const element = h('section', { 'aria-label': 'Private report feeds' });
  const list = h('div', { 'aria-label': 'Saved feed approvals', tabindex: -1 });
  const status = h('p', { class: 'set-note', role: 'status', 'aria-live': 'polite' });
  const scopeNote = h('p', { class: 'set-note', role: 'status' });
  const field = (label, attrs = {}) =>
    h('input', { type: 'text', 'aria-label': label, required: true, autocomplete: 'off', ...attrs });
  const label = field('Feed name', { maxlength: 80 });
  const baseUrl = field('Feed address', { type: 'url', maxlength: 1024 });
  const sourceId = field('Source ID', { maxlength: 128 });
  const sourceAudience = field('Source audience', { maxlength: 48 });
  const selectControl = (label, attrs = {}, ...options) => h('select', {
    'aria-label': label, style: 'max-width:min(52vw,20rem)', ...attrs
  }, ...options);
  const speaker = selectControl('Reported speaker', { required: true });
  const recipient = selectControl('Approved recipient', { required: true });
  const token = allowToken
    ? field('Feed access token', { type: 'password', required: false, spellcheck: 'false' })
    : null;
  const nextRecipient = typeof api.chooseRecipient === 'function' ? selectControl('Recipient for next message') : null;
  const chooseRecipient = nextRecipient && btn('Use recipient only', () => {
    const receiver = nextRecipient.value;
    if (!recipients.some(person => person.id === receiver)) {
      say('Choose a registered recipient.');
      return;
    }
    void save(() => api.chooseRecipient(receiver), 'Recipient selected for the next message.', { reread: false });
  });
  const registerName = typeof api.registerRecipient === 'function' ? field('New recipient name', { maxlength: 120 }) : null;
  const registerButton = registerName && h('button', { type: 'submit', class: 'set-btn', text: 'Register recipient' });
  const formActions = (...items) => h('div', { class: 'set-control', style: 'flex-wrap:wrap;max-width:100%' }, ...items);
  const registerForm = registerName && h('form', {}, row('New recipient name',
    'Register a named individual in this conversation.', formActions(registerName, registerButton)));
  const submit = h('button', { type: 'submit', class: 'set-btn', text: 'Approve report text' });
  const form = h('form', {},
    row('Feed name', '', label),
    row('Feed address', 'Use the full base address, including its final slash.', baseUrl),
    row('Source ID', '', sourceId),
    row('Source audience', 'Use the audience label specified by the feed.', sourceAudience),
    row('Reported speaker', 'Associate the report with this participant in the current conversation.', speaker),
    row('Approved recipient', 'Only this registered individual may receive the report text.', recipient),
    token ? row('Feed access token', 'Optional. Enter a token for this session.', token) : null,
    row('Read report text', 'This approval is for the selected source and recipient in this conversation.', submit)
  );
  element.append(h('h3', { text: 'Private report feeds' }), list, scopeNote);
  if (nextRecipient) element.append(card(
    row('Recipient for next message', '', formActions(nextRecipient, chooseRecipient))
  ));
  if (registerForm) element.append(card(registerForm));
  element.append(card(form), status);
  let thread = '', speakers = [], recipients = [], buttons = [];
  let reading = true, saving = false, readable = false, retired = false, generation = 0;

  const say = text => { status.textContent = text; };
  const clearToken = () => { if (token) token.value = ''; };
  function controls() {
    submit.disabled = reading || saving || !readable || !thread || !recipients.length;
    speaker.disabled = reading || saving || !speakers.length;
    recipient.disabled = reading || saving || !recipients.length;
    if (nextRecipient) {
      nextRecipient.disabled = recipient.disabled;
      chooseRecipient.disabled = nextRecipient.disabled || !nextRecipient.value;
    }
    if (registerButton) registerButton.disabled = reading || saving || !thread;
    for (const button of buttons) button.disabled = reading || saving;
  }

  function nameOf(participant) {
    return speakers.filter(item => item.name === participant.name).length > 1
      ? participant.name + ' — ' + participant.id : participant.name;
  }

  function showScope(scope) {
    const nextThread = typeof scope?.thread === 'string' ? scope.thread : '';
    const sameThread = thread === nextThread;
    thread = nextThread;
    speakers = thread && Array.isArray(scope?.participants) ? scope.participants.filter(namedParticipant) : [];
    recipients = speakers.filter(receivingAgent);
    if (!sameThread) {
      clearToken();
      if (registerName) registerName.value = '';
    }
    function options(select, people, placeholder) {
      const selected = sameThread ? select.value : '';
      select.replaceChildren(h('option', { value: '', text: placeholder }),
        ...people.map(person => h('option', { value: person.id, text: nameOf(person) })));
      select.value = people.some(person => person.id === selected) ? selected : '';
    }
    options(speaker, speakers, speakers.length ? 'Choose a speaker' : 'No registered speakers');
    const recipientPlaceholder = recipients.length ? 'Choose a recipient' : 'No registered recipients';
    options(recipient, recipients, recipientPlaceholder);
    if (nextRecipient) options(nextRecipient, recipients, recipientPlaceholder);
    scopeNote.textContent = !thread ? 'Open a conversation to choose a speaker and recipient.'
      : !recipients.length ? 'This conversation has no registered individual eligible to receive reports.' : '';
  }

  function nextMessageControl(feed) {
    if (typeof api.choose !== 'function' || feed.approval.thread !== thread) return null;
    const allowed = recipients.filter(person => feed.approval.audience.includes(person.id));
    if (!allowed.length) return null;
    const select = allowed.length > 1 ? selectControl('Next recipient for ' + feed.label, {},
      ...allowed.map(person => h('option', { value: person.id, text: nameOf(person) }))) : null;
    const choose = btn('Use for next message', () => {
      const receiver = select?.value || allowed[0].id;
      void save(() => api.choose(feed.id, receiver), 'Feed selected for the next message.', { reread: false });
    });
    choose.setAttribute('aria-label', 'Use ' + feed.label + ' for the next message'
      + (select ? '' : ' to ' + nameOf(allowed[0])));
    buttons.push(choose);
    if (select) buttons.push(select);
    return [select, choose];
  }

  function showApprovals(result) {
    buttons = [];
    readable = result?.ok === true && Array.isArray(result.feeds);
    retired = readable && result.retired === true;
    submit.textContent = retired ? 'Approve only this feed' : 'Approve report text';
    if (!readable || !result.feeds.length) {
      list.replaceChildren(h('p', { class: 'set-note',
        text: retired ? 'Previous approvals are inactive. Approve a source again to read only its selected report text.'
          : readable ? 'No approved report feeds.' : 'Saved feed approvals cannot be read.' }));
      return;
    }
    const restoreFocus = list.contains(element.ownerDocument.activeElement);
    list.replaceChildren(card(...result.feeds.map(feed => {
      const displayPerson = id => {
        const person = feed.approval.thread === thread && speakers.find(item => item.id === id);
        return person ? nameOf(person) : id;
      };
      const revoke = btn('Revoke approval', () => save(() => api.revoke(feed.id), 'Approval revoked.'));
      revoke.setAttribute('aria-label', 'Revoke approval for ' + feed.label);
      buttons.push(revoke);
      return h('div', { class: 'set-row' },
        h('div', { class: 'set-text', style: 'overflow-wrap:anywhere;min-width:0' },
          h('div', { class: 'set-label', text: feed.label }),
          h('div', { class: 'set-desc', text: feed.baseUrl }),
          h('div', { class: 'set-desc', text: 'Source ID ' + feed.approval.sourceId }),
          h('div', { class: 'set-desc', text: 'Source audience ' + feed.approval.sourceAudience }),
          h('div', { class: 'set-desc', text: 'Reported speaker ' + displayPerson(feed.approval.speaker) }),
          h('div', { class: 'set-desc', text: 'Approved recipients ' + feed.approval.audience.map(displayPerson).join(', ') }),
          h('div', { class: 'set-desc', text: feed.approval.thread === thread
            ? 'Current conversation. Read access to report text.' : 'Conversation ' + feed.approval.thread + '. Read access to report text.' })),
        formActions(nextMessageControl(feed), revoke));
    })));
    if (restoreFocus) list.focus();
  }

  async function refresh() {
    const current = ++generation;
    reading = true;
    controls();
    const [approved, participants] = await Promise.allSettled([
      Promise.resolve().then(() => api.read()),
      Promise.resolve().then(() => api.participants())
    ]);
    if (current !== generation) return;
    showScope(participants.status === 'fulfilled' ? participants.value : null);
    showApprovals(approved.status === 'fulfilled' ? approved.value : null);
    reading = false;
    controls();
  }

  async function save(change, done, { reread = true } = {}) {
    if (reading || saving) return;
    saving = true;
    controls();
    try {
      const result = await change();
      say(result?.ok ? done : failureText(result));
    } catch {
      say(failureText());
    } finally {
      if (reread) await refresh();
      saving = false;
      controls();
    }
  }

  nextRecipient?.addEventListener('change', controls);
  registerForm?.addEventListener('submit', event => {
    event.preventDefault();
    if (registerButton.disabled) return;
    const name = registerName.value.trim();
    if (!name) { say('Enter a name for the recipient.'); return; }
    void save(async () => {
      const result = await api.registerRecipient(name, { thread });
      if (result?.ok) registerName.value = '';
      return result;
    }, 'Recipient registered.');
  });

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (submit.disabled) return;
    if (!speakers.some(person => person.id === speaker.value)
        || !recipients.some(person => person.id === recipient.value)) {
      say('Choose a registered speaker and recipient.');
      return;
    }
    const draft = {
      label: label.value.trim(), baseUrl: baseUrl.value.trim(), sourceId: sourceId.value.trim(),
      sourceAudience: sourceAudience.value.trim(), thread, speaker: speaker.value, recipient: recipient.value
    };
    const options = { replaceRetired: retired, ...(token?.value ? { token: token.value } : {}) };
    clearToken();
    void save(() => api.approve(draft, options), 'Report feed approved.');
  });

  // No read at construction. The shell builds every section once at start-up, and a read here takes the
  // shared vault writer gate (plc-vault-writer) in this same tab, which queues a person's first
  // "turn encryption on" behind it. The shell calls refresh() when Data controls is shown (shell-refresh).
  return { element, refresh, clearToken };
}
