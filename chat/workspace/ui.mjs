import { createWorkspaceClient, WorkspaceError } from './client.mjs';

const FIELDS = [
  ['installation', 'Installation'], ['workspace', 'Workspace'], ['audience', 'Audience'],
  ['grant', 'Workspace grant'], ['epoch', 'Workspace grant epoch', 'number'],
  ['source', 'Catalog source'], ['catalogEpoch', 'Catalog grant epoch', 'number'],
  ['catalogBearer', 'Catalog access token', 'password'],
  ['workspaceBearer', 'Workspace access token', 'password'],
];

const LABELS = { create: 'Create', revise: 'Revise', comment: 'Comment', archive: 'Archive' };

function eligible(participants) {
  return participants.filter(person => person.kind === 'agent' && person.individualId);
}

function userError(error) {
  if (error?.code === 'revision_conflict') {
    return 'Revision conflict. The document changed. Choose a newly authorized revision before proposing a new edit.';
  }
  if (error?.code === 'selection_changed' || error?.code === 'integrity_mismatch') {
    return 'This exact revision could not be verified. Nothing was attached.';
  }
  if (error?.code === 'attachment_changed' || error?.code === 'receiver_changed') {
    return 'The selected conversation or receiving agent changed. The request could not continue.';
  }
  if (error?.code === 'idempotency_conflict') {
    return 'The service reports an operation ID conflict. No new operation was sent.';
  }
  if ([401, 403, 404].includes(error?.status)) {
    return 'Access denied or the requested item is unavailable under the current grant.';
  }
  if (error?.code === 'installation_mismatch' || error?.code === 'catalog_mismatch') {
    return 'The selected Workspace or catalog does not match its configured identity.';
  }
  if (error?.code === 'extension_unavailable') return 'This installation does not offer the selected Workspace core profile.';
  if (error?.code === 'limit_exceeded') return 'The selected content is too large.';
  if (error?.status >= 400 && error.status < 500) return 'Workspace refused this request.';
  if (error instanceof TypeError && !(error instanceof WorkspaceError)) {
    return 'Check the selected Workspace details and scoped credentials, or try the connection again.';
  }
  return 'Workspace could not confirm the request.';
}

export function openWorkspace(host) {
  const { el, openAppDialog, participants, confirm } = host;
  const initial = participants();
  const roster = eligible(initial.participants);
  const root = el('div');
  if (!initial.thread || !roster.length) {
    root.append(el('p', null, initial.thread
      ? 'Register a named recipient in Settings → Data controls → Private report feeds, then reopen Workspace.'
      : 'Open a saved conversation with a named agent before connecting Workspace.'));
    return openAppDialog({ title: 'Workspace', content: root });
  }

  function labelField(parent, label, input) {
    const wrap = el('div');
    const labelEl = el('label', null, label);
    const id = 'plc-workspace-' + crypto.randomUUID();
    input.id = id;
    labelEl.htmlFor = id;
    wrap.append(labelEl, input);
    parent.append(wrap);
    return input;
  }

  function input(parent, label, type = 'text') {
    const control = el('input');
    control.type = type;
    control.autocomplete = type === 'password' ? 'new-password' : 'off';
    if (type === 'number') control.min = '0';
    return labelField(parent, label, control);
  }

  function option(select, value, label) {
    const item = el('option', null, label);
    item.value = value;
    select.append(item);
  }

  const status = el('p', 'hint-text');
  status.setAttribute('role', 'status');
  const connection = el('fieldset');
  connection.append(el('legend', null, 'Connect to a selected self-run Workspace'));
  const configFields = FIELDS.map(([key, label, type]) => [key, input(connection, label, type)]);
  const recipient = labelField(connection, 'Receiving agent', el('select'));
  option(recipient, '', 'Choose an agent');
  for (const person of roster) option(recipient, person.id, person.name);

  const connected = el('section');
  const recordPicker = labelField(connected, 'Workspace record', el('select'));
  const catalogDetail = el('p', 'hint-text');
  const source = el('p');
  const preview = el('pre');
  preview.setAttribute('aria-label', 'Workspace source preview');
  const operations = el('fieldset');
  operations.append(el('legend', null, 'Workspace operation'));
  const action = labelField(operations, 'Workspace action', el('select'));
  for (const [key, label] of Object.entries(LABELS)) option(action, key, label);
  const artifact = input(operations, 'Artifact ID');
  const title = input(operations, 'Artifact title');
  const operationText = labelField(operations, 'Operation text', el('textarea'));
  operationText.rows = 4;
  const receipt = el('pre');
  receipt.setAttribute('aria-label', 'Workspace operation receipt');
  source.style.overflowWrap = 'anywhere';
  for (const block of [preview, receipt]) {
    block.style.whiteSpace = 'pre-wrap';
    block.style.overflowWrap = 'anywhere';
  }

  const controls = el('div', 'flow-actions');
  const operationControls = el('div', 'flow-actions');
  const connectionControls = el('div', 'flow-actions');
  function button(parent, label, run) {
    const control = el('button', 'secondary', label);
    control.type = 'button';
    control.addEventListener('click', run);
    parent.append(control);
    return control;
  }

  let client = null;
  let controller = null;
  let selected = null;
  let items = [];
  let attachment = null;
  let operation = null;
  let reviewOpen = false;
  let busy = false;
  let closed = false;
  let generation = 0;

  const bound = () => {
    const current = participants();
    return !closed && Boolean(selected) && current.thread === initial.thread
      && eligible(current.participants).some(person => person.id === selected.id
        && person.individualId === selected.individualId);
  };

  function say(message) {
    status.textContent = message;
  }

  function update() {
    const active = Boolean(client);
    connection.hidden = active || closed;
    connected.hidden = !active || closed;
    connection.disabled = busy;
    browse.disabled = busy || Boolean(operation);
    recordPicker.disabled = busy || Boolean(operation) || !items.length;
    const record = items.find(item => item.id === recordPicker.value);
    attach.disabled = busy || Boolean(operation) || !record?.source;
    catalogDetail.textContent = record ? [
      typeof record.provenance?.source === 'string' && 'Catalog source: ' + record.provenance.source,
      typeof record.status === 'string' && 'Status: ' + record.status,
      typeof record.snippet === 'string' && record.snippet,
      !record.source && 'This catalog record does not disclose an attachable revision.',
    ].filter(Boolean).join(' · ') : '';
    connect.disabled = busy || !recipient.value;
    review.disabled = busy || reviewOpen || Boolean(operation) || (action.value !== 'create' && !attachment);
    operations.disabled = busy || reviewOpen || Boolean(operation);
    artifact.readOnly = action.value !== 'create';
    title.disabled = action.value !== 'create';
    operationText.disabled = action.value === 'archive';
    if (action.value !== 'create') artifact.value = attachment?.reference.resource.id || '';
    retry.disabled = busy || !operation?.uncertain;
    checkReceipt.disabled = busy || !operation;
    clearOperation.disabled = busy || !operation;
    receipt.hidden = !operation;
  }

  function resetRecordPicker() {
    recordPicker.replaceChildren();
    option(recordPicker, '', items.length ? 'Choose a record' : 'No records selected');
    for (const entry of items) {
      option(recordPicker, entry.id, (entry.title || entry.id) + ' · revision ' + entry.revision);
    }
  }

  function removeAttachment() {
    attachment = null;
    source.textContent = '';
    preview.textContent = '';
    preview.hidden = true;
  }

  function disconnect(show = true) {
    generation++;
    controller?.abort();
    controller = null;
    client = null;
    selected = null;
    items = [];
    operation = null;
    removeAttachment();
    receipt.textContent = '';
    operationText.value = '';
    artifact.value = '';
    title.value = '';
    resetRecordPicker();
    for (const [, value] of configFields) value.value = '';
    if (show) say('Workspace disconnected. Ordinary chat is still available.');
    update();
  }

  async function perform(operationFn) {
    if (closed || busy) return;
    const started = generation;
    busy = true;
    update();
    try {
      await operationFn();
    } catch (error) {
      if (!closed && started === generation) say(userError(error));
    } finally {
      busy = false;
      if (!closed) update();
    }
  }

  const connect = button(connectionControls, 'Connect to Workspace', () => perform(async () => {
    if (client) return;
    selected = roster.find(person => person.id === recipient.value);
    if (!bound()) { say('Choose a receiving agent in the current conversation.'); return; }
    const values = Object.fromEntries(configFields.map(([key, field]) =>
      [key, field.type === 'number' ? (field.value === '' ? NaN : field.valueAsNumber) : field.value.trim()]));
    const attempt = new AbortController();
    controller = attempt;
    const candidate = createWorkspaceClient(values, { signal: attempt.signal });
    say('Checking the selected Workspace…');
    await candidate.connect();
    if (controller !== attempt || !bound()) return;
    client = candidate;
    for (const [key, field] of configFields) if (key.endsWith('Bearer')) field.value = '';
    say('Connected for ' + selected.name + '. Browse the currently authorized catalog.');
  }));
  connection.append(connectionControls);

  const browse = button(controls, 'Browse workspace', () => perform(async () => {
    if (!bound()) return;
    const connectionAtStart = client;
    items = [];
    removeAttachment();
    resetRecordPicker();
    say('Reading the authorized catalog…');
    const listed = await connectionAtStart.list();
    if (client !== connectionAtStart || !bound()) return;
    items = listed.filter(entry => typeof entry?.id === 'string' && typeof entry.revision === 'string');
    resetRecordPicker();
    say(items.length ? 'Choose a catalog record to verify its exact revision.' : 'No records were disclosed by the current catalog grant.');
  }));

  const attach = button(controls, 'Attach exact revision', () => perform(async () => {
    if (!bound()) return;
    const connectionAtStart = client;
    const record = items.find(entry => entry.id === recordPicker.value);
    if (!record?.source) return;
    removeAttachment();
    say('Checking the catalog selection, current grant and exact bytes…');
    const result = await connectionAtStart.attach(record);
    if (client !== connectionAtStart || !bound()) return;
    const { reference, bytes, mediaType } = result;
    attachment = { reference, label: record.title || reference.resource.id };
    source.textContent = 'Attached to ' + selected.name + ': ' + attachment.label + ' · revision '
      + reference.revision + ' · ' + reference.digest + ' · ' + bytes.byteLength + ' bytes';
    if (typeof mediaType === 'string' && mediaType.toLowerCase().split(';')[0].trim() === 'text/plain' && bytes.byteLength <= 20000) {
      try {
        preview.textContent = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        preview.hidden = false;
      } catch { /* A valid byte representation need not be readable as text. */ }
    }
    say('Exact Workspace revision attached for ' + selected.name + '. It has not been sent to a model.');
  }));

  button(controls, 'Disconnect', () => disconnect());
  recordPicker.addEventListener('change', update);
  recipient.addEventListener('change', update);
  action.addEventListener('change', () => {
    if (action.value === 'create') artifact.value = '';
    update();
  });
  connected.prepend(controls);
  connected.append(catalogDetail, source, preview, operations, operationControls, receipt);

  function showReceipt(result) {
    if (result?.operationId !== operation.request.operationId
        || !['committed', 'unknown', 'rejected'].includes(result.outcome)) {
      throw new WorkspaceError('invalid_response', 502);
    }
    operation.uncertain = result.outcome === 'unknown';
    operation.outcome = result.outcome;
    const resource = result.result?.resource;
    receipt.textContent = [
      'Operation ' + result.operationId,
      'Outcome: ' + result.outcome,
      typeof result.principal === 'string' && 'Recognized by Workspace as ' + result.principal,
      typeof resource?.resource?.id === 'string' && 'Artifact ' + resource.resource.id,
      typeof resource?.revision === 'string' && 'Revision ' + resource.revision,
      typeof resource?.digest === 'string' && 'Digest ' + resource.digest,
    ].filter(Boolean).join('\n');
    if (result.outcome === 'committed' && operation.action === 'archive') removeAttachment();
    say(result.outcome === 'committed' ? 'Workspace committed the operation.'
      : result.outcome === 'unknown' ? 'The operation outcome is unconfirmed. Check its receipt or retry the exact operation.'
        : 'Workspace rejected the operation.');
  }

  async function sendOperation(check = false) {
    const pending = operation;
    if (!pending || !bound()) return;
    const wasUncertain = pending.uncertain;
    say(check ? 'Checking the original operation receipt…' : 'Sending the confirmed operation…');
    try {
      const result = await (check ? pending.request.receipt() : pending.request.execute());
      if (operation === pending && bound()) showReceipt(result);
    } catch (error) {
      if (operation !== pending || !bound()) return;
      if (check && pending.outcome && pending.outcome !== 'unknown') {
        say('Could not recheck the receipt. ' + userError(error));
        return;
      }
      pending.uncertain = wasUncertain || !error?.status || error.status >= 500;
      receipt.textContent = 'Operation ' + pending.request.operationId + '\n'
        + (pending.uncertain ? 'Outcome unconfirmed.' : 'Service refused the request.');
      say(userError(error) + (pending.uncertain ? ' The original operation may still have committed.' : ''));
    }
  }

  const review = button(operations, 'Review operation', () => perform(async () => {
    if (!bound() || operation) return;
    const chosenAction = action.value;
    const attached = attachment;
    const create = chosenAction === 'create';
    if (!create && !attached) return;
    const id = create ? artifact.value.trim() : attached.reference.resource.id;
    const revision = create ? undefined : attached.reference.revision;
    const heading = title.value.trim();
    const text = operationText.value;
    if (!id || (create && !heading) || (chosenAction !== 'archive' && !text.trim())) {
      say('Enter the artifact details and operation text before review.');
      return;
    }
    const startClient = client;
    const request = startClient.prepare({ action: chosenAction, id, revision, title: heading, text,
      guard: () => bound() && client === startClient });
    reviewOpen = true;
    update();
    let approved;
    try {
      const lines = [LABELS[chosenAction] + ' artifact ' + id,
        revision === undefined ? 'New artifact titled ' + heading : 'Expected revision ' + revision,
        chosenAction === 'archive' ? 'Archiving hides this artifact from ordinary reads.'
          : 'Send the ' + (chosenAction === 'comment' ? 'comment' : 'artifact text') + ' shown in the form.',
        'Receiving agent: ' + selected.name, 'Operation ID: ' + request.operationId];
      approved = await confirm('Confirm Workspace operation', lines.join('\n'), 'Confirm operation', { danger: chosenAction === 'archive' });
    } finally {
      reviewOpen = false;
      if (!closed) update();
    }
    if (!approved || !bound() || client !== startClient || (!create && attachment !== attached)) return;
    operation = { request, action: chosenAction, uncertain: false };
    receipt.textContent = 'Operation ' + request.operationId;
    update();
    await sendOperation();
  }));

  const retry = button(operationControls, 'Retry exact operation', () => perform(() => sendOperation()));
  const checkReceipt = button(operationControls, 'Check operation receipt', () => perform(() => sendOperation(true)));
  const clearOperation = button(operationControls, 'Clear operation', () => perform(async () => {
    if (!operation) return;
    if (operation.uncertain && !await confirm('Clear an unconfirmed operation?',
      'The service may still have committed this operation. Clearing it removes the receipt and exact retry from this dialog.',
      'Clear operation', { danger: true })) return;
    operation = null;
    receipt.textContent = '';
    say('Operation cleared from this dialog.');
  }));

  root.append(connection, connected, status);
  const dialog = openAppDialog({ title: 'Workspace', content: root, wide: true });
  dialog.onClose = () => {
    closed = true;
    disconnect(false);
  };
  resetRecordPicker();
  removeAttachment();
  update();
  return dialog;
}
