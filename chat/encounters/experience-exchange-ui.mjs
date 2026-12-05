// The dialog delegates scope, transport, storage and any on-device prompt to
// the injected session. It only renders the selected report and user actions.

const DECISIONS = [
  ['accepted', 'Accept report', 'Report accepted for this conversation and recipient.'],
  ['refused', 'Refuse report', 'Report refused.'],
  ['withdrawn', 'Acknowledge withdrawal', 'Withdrawal acknowledged.'],
];
const scopeFields = [
  ['stream', 'Stream'], ['publisher', 'Publisher'], ['recipient', 'Mailbox recipient'], ['epoch', 'Grant epoch'],
];

export function refusalText(error) {
  switch (error?.code) {
    case 'exchange-bound-elsewhere':
      return 'This mailbox is already attached to another conversation or recipient.';
    case 'receiver-approval-changed':
    case 'exchange-authority':
    case 'scope-refused':
      return 'The mailbox approval is unavailable for this conversation and recipient.';
    case 'checkpoint-diverged':
    case 'cursor-recovery-required':
    case 'exchange-operation-conflict':
    case 'receiver-outcome-conflict':
    case 'out-of-order':
      return 'The saved mailbox receipt differs from the service. The decision could not be confirmed.';
    case 'mailbox_full':
      return 'This mailbox is full, so nothing new can be added now. Your item is kept; try again later.';
    case 'stale_witness':
      return 'The shared mailbox cannot confirm its state right now, so nothing new is accepted. What you already received can still be read.';
    case 'bridge-unavailable':
      return 'The operator mailbox bridge is unavailable. This conversation can still be used locally.';
    case 'transfer-refused':
      return 'This file or transfer could not be verified for this recipient. Nothing was kept.';
    case 'transfer-conflict':
      return 'A different transfer with the same operation was already received. Nothing was changed.';
    case 'transfer-unavailable':
      return 'The private transfer is no longer authorised or was discarded.';
    case 'invalid-file':
      return 'Choose a sealed report file of at most 3 MiB.';
    case 'invalid-decision':
      return 'This review has changed. Preview the next report again.';
    default:
      return 'The mailbox action could not be confirmed. Check for a pending decision before continuing.';
  }
}

function eligibleRecipients(people) {
  return (Array.isArray(people) ? people : []).filter(person => person?.kind === 'agent'
    && typeof person.id === 'string' && person.id && typeof person.name === 'string' && person.name.trim()
    && typeof person.individualId === 'string' && person.individualId);
}

// currentThread() -> { id, title, temporary } | null
// participants(threadId) -> [{ id, name, kind, individualId }]
// createSession(threadId, recipientId) -> { scope, receiver: { preview, decide,
// recover }, disconnect?(), ask?(question) }. Mailbox responses stay in memory.
const COPY = {
  mailbox: { title: 'Private experience exchange', scope: 'Operator mailbox', attach: 'Attach selected mailbox',
    help: 'to receive the operator’s selected mailbox.', open: 'Open a saved conversation to attach a mailbox.',
    attached: 'Mailbox attached for ', disconnect: 'Disconnect mailbox', gone: 'Mailbox disconnected from this conversation.' },
  transfer: { title: 'Private report transfer', scope: 'Private transfer', attach: 'Attach private transfer',
    help: 'to receive reports sent to you as a sealed file or at your private endpoint.',
    open: 'Open a saved conversation to receive a private transfer.',
    attached: 'Private transfer attached for ', disconnect: 'Disconnect transfer', gone: 'Private transfer disconnected from this conversation.' },
};
const MAX_IMPORT = 3 * 1024 * 1024;

export function createExperienceExchangeUi({ el, openAppDialog, currentThread, participants, createSession, kind = 'mailbox' }) {
  const copy = COPY[kind] ?? COPY.mailbox;
  let active = null;

  function stop(value) {
    try { Promise.resolve(value?.disconnect?.()).catch(() => {}); }
    catch { /* Approval has been removed from this dialog. */ }
  }

  function close() {
    active?.close();
  }

  function open() {
    if (active) return active;
    const thread = currentThread();
    const saved = thread?.id && !thread.temporary;
    const localPeople = () => saved ? eligibleRecipients(participants(thread.id)) : [];
    const people = localPeople();
    const content = el('div');
    const status = el('p', 'hint-text');
    status.setAttribute('role', 'status');
    const controls = el('div', 'flow-actions');
    const scopeNotes = el('div');
    const reportCard = el('div');
    const help = saved
      ? 'Choose a named agent in ' + (thread.title || 'this conversation') + ' ' + copy.help
      : copy.open;
    content.append(el('p', null, help));

    let session = null;
    let chosen = null;
    let review = null;
    let busy = false;
    let hasReports = false;
    let generation = 0;
    const say = text => { status.textContent = text; };
    const button = (label, action) => {
      const node = el('button', 'secondary', label);
      node.type = 'button';
      node.addEventListener('click', action);
      return node;
    };

    const select = el('select');
    select.setAttribute('aria-label', 'Mail recipient');
    const placeholder = el('option', null, 'Choose a recipient');
    placeholder.value = '';
    select.append(placeholder);
    for (const person of people) {
      const disambiguation = people.some(other => other.id !== person.id && other.name === person.name);
      const option = el('option', null, disambiguation ? person.name + ' — ' + person.id : person.name);
      option.value = person.id;
      select.append(option);
    }

    function stillSelected(person) {
      const current = currentThread();
      return current?.id === thread.id && !current.temporary
        && localPeople().some(candidate => candidate.id === person.id && candidate.individualId === person.individualId);
    }

    function renderScope() {
      scopeNotes.replaceChildren();
      if (!session) return;
      const description = el('dl');
      for (const [field, name] of scopeFields) {
        const value = session.scope?.[field];
        if ((typeof value === 'string' && value.length <= 300) || Number.isSafeInteger(value)) {
          description.append(el('dt', null, name), el('dd', null, String(value)));
        }
      }
      scopeNotes.append(el('h3', null, copy.scope), description);
    }

    function renderReport() {
      reportCard.replaceChildren();
      if (!review) return;
      if (review.unavailable) {
        reportCard.append(el('p', null, 'The publisher withdrew this report. No report text is available.'));
        return;
      }
      const report = review.report;
      reportCard.append(
        el('h3', null, 'Report preview'),
        el('p', 'hint-text', 'Report ' + report.id + ', revision ' + report.revision + ' from ' + report.source.system)
      );
      for (const event of report.events) {
        const item = el('section', 'flow-card');
        item.append(el('h4', null, event.speaker),
          el('p', null, event.content?.text ?? 'This source event has no text.'));
        reportCard.append(item);
      }
      if (report.omissions?.length) {
        const omissions = el('ul');
        for (const omission of report.omissions) omissions.append(el('li', null, omission.reason + ' (' + omission.count + ')'));
        reportCard.append(el('h4', null, 'Omissions'), omissions);
      }
    }

    function sync() {
      select.disabled = busy || Boolean(session) || !people.length;
      attach.disabled = busy || Boolean(session) || !select.value;
      preview.disabled = retry.disabled = busy || !session;
      disconnect.disabled = !session && !busy;
      importButton.hidden = typeof session?.importFile !== 'function';
      importButton.disabled = busy || importButton.hidden;
      for (const [decision, node] of decisionButtons) {
        node.hidden = !review || (review.unavailable ? decision !== 'withdrawn' : decision === 'withdrawn');
        node.disabled = busy || node.hidden;
      }
      model.hidden = !hasReports || typeof session?.ask !== 'function';
      question.disabled = busy || model.hidden;
      ask.disabled = question.disabled || !question.value.trim();
    }

    function reset() {
      generation++;
      const retiring = session;
      session = chosen = review = null;
      busy = hasReports = false;
      question.value = answer.textContent = '';
      renderScope();
      renderReport();
      sync();
      stop(retiring);
    }

    async function run(action) {
      if (busy || !session) return;
      if (!stillSelected(chosen)) {
        reset();
        say('The conversation or recipient changed. Reopen this dialog to attach the mailbox.');
        return;
      }
      const stamp = generation;
      const current = () => generation === stamp && stillSelected(chosen);
      busy = true;
      sync();
      try { await action(session, current); }
      catch (error) { if (current()) say(refusalText(error)); }
      finally {
        if (generation === stamp) {
          if (!current()) {
            reset();
            say('The conversation or recipient changed. Reopen this dialog to attach the mailbox.');
          } else {
            busy = false;
            sync();
          }
        }
      }
    }

    function reflect(state) {
      hasReports = Array.isArray(state?.reports) && state.reports.length > 0;
      if (!hasReports) question.value = answer.textContent = '';
    }

    const attach = button(copy.attach, async () => {
      if (busy || session) return;
      const selected = people.find(person => person.id === select.value);
      if (!selected || !stillSelected(selected)) {
        say('Choose an eligible recipient in this conversation.');
        return;
      }
      const stamp = generation;
      busy = true;
      sync();
      try {
        const attached = await createSession(thread.id, selected.id);
        if (generation !== stamp || !stillSelected(selected)) { stop(attached); return; }
        if (!attached?.scope || !['preview', 'decide', 'recover'].every(key => typeof attached.receiver?.[key] === 'function')) {
          stop(attached);
          say('The selected mailbox could not be attached.');
          return;
        }
        chosen = selected;
        session = attached;
        renderScope();
        say(copy.attached + selected.name + '.');
      } catch (error) { if (generation === stamp) say(refusalText(error)); }
      finally { if (generation === stamp) { busy = false; sync(); } }
    });

    const preview = button('Preview next report', () => run(async (attached, current) => {
      review = null;
      renderReport();
      sync();
      const result = await attached.receiver.preview();
      if (!current()) return;
      if (result.kind === 'review') {
        review = result;
        renderReport();
        say(review.unavailable ? 'Review the withdrawal.' : 'Review this report before deciding.');
      } else {
        if (result.kind === 'pending') reflect(null);
        say(result.kind === 'pending' ? 'A saved decision is pending. Retry it before reviewing another report.' : 'There are no pending reports.');
      }
    }));
    const retry = button('Retry pending decision', () => run(async (attached, current) => {
      review = null;
      renderReport();
      const state = await attached.receiver.recover();
      if (!current()) return;
      reflect(state);
      say(state?.pending ? 'A decision is still pending.' : 'The mailbox is up to date with its saved decisions.');
    }));
    const decisionButtons = DECISIONS.map(([decision, label, success]) => [decision, button(label, () => run(async (attached, current) => {
      if (!review || (review.unavailable ? decision !== 'withdrawn' : decision === 'withdrawn')) return;
      const selected = review;
      review = null;
      hasReports = false;
      answer.textContent = '';
      renderReport();
      const state = await attached.receiver.decide(selected, decision);
      if (!current()) return;
      reflect(state);
      say(DECISIONS.find(([value]) => value === state?.decision)?.[2] || success);
    }))]);
    const file = el('input');
    file.type = 'file';
    file.hidden = true;
    file.setAttribute('aria-label', 'Sealed report file');
    const importButton = button('Import a sealed report file', () => file.click());
    file.addEventListener('change', () => run(async (attached, current) => {
      const chosenFile = file.files?.[0];
      file.value = '';
      if (!chosenFile || typeof attached.importFile !== 'function') return;
      if (chosenFile.size < 1 || chosenFile.size > MAX_IMPORT) throw Object.assign(new Error('invalid-file'), { code: 'invalid-file' });
      await attached.importFile(new Uint8Array(await chosenFile.arrayBuffer()));
      if (!current()) return;
      say('File verified. Preview the next report to review it.');
    }));
    const disconnect = button(copy.disconnect, () => {
      reset();
      say(copy.gone);
    });
    const model = el('section', 'flow-card');
    const question = el('textarea');
    question.setAttribute('aria-label', 'Question for the on-device model');
    question.maxLength = 4000;
    question.rows = 3;
    const answer = el('p');
    answer.setAttribute('aria-live', 'polite');
    const ask = button('Ask on-device model', () => run(async (attached, current) => {
      const text = question.value.trim();
      if (!hasReports || !text || typeof attached.ask !== 'function') return;
      answer.textContent = '';
      say('Waiting for the on-device model.');
      const reply = await attached.ask(text);
      if (!current()) return;
      const result = typeof reply === 'string' ? reply : reply?.text;
      answer.textContent = typeof result === 'string' ? result : 'The on-device model returned no reply.';
      say('');
    }));
    model.append(el('h3', null, 'Ask about accepted reports on this device'), question, ask, answer);
    select.addEventListener('change', sync);
    question.addEventListener('input', sync);
    if (people.length) controls.append(select, attach, importButton, file, preview, retry, disconnect);
    else if (saved) content.append(el('p', null, 'This conversation has no named agent available as a recipient.'));
    const decisions = el('div', 'flow-actions');
    decisions.append(...decisionButtons.map(([, node]) => node));
    content.append(scopeNotes, controls, status, reportCard, decisions, model);
    sync();

    const dialog = openAppDialog({ title: copy.title, content, actions: [{ label: 'Close', primary: true }] });
    dialog.onClose = () => {
      active = null;
      reset();
    };
    active = dialog;
    return dialog;
  }

  return { open, close };
}
