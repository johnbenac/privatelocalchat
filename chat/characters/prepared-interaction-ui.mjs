import { createPreparedRun } from './prepared-profile.mjs';

export function createPreparedInteractionUi({ el, openAppDialog, events, currentThread, characters,
  captureExecution, generate, offerMedia }) {
  let active;
  for (const event of ['thread:selected', 'vault:locked', 'vault:unlocked']) {
    events.on(event, () => active?.close());
  }

  function open() {
    if (active) return;
    const thread = currentThread();
    if (!thread || thread.mind) return;
    const root = el('div');
    const body = el('div');
    const output = el('div');
    output.setAttribute('aria-live', 'polite');
    const mediaOutput = el('div');
    const status = el('p');
    status.setAttribute('role', 'status');
    root.append(body, output, mediaOutput, status);
    const dialog = openAppDialog({ title: 'Prepared interaction', content: root });
    active = dialog;
    let pending, checkVersion;
    const mediaCleanups = new Set();
    function stopMedia() {
      for (const cleanup of mediaCleanups) {
        try { cleanup(); } catch { /* Continue releasing the other controls. */ }
      }
      mediaOutput.replaceChildren();
      mediaCleanups.clear();
    }
    const onStorage = () => {
      if (!checkVersion || checkVersion()) return;
      stopMedia();
      pending?.abort();
      status.textContent = 'The saved character changed. Reopen it.';
    };
    window.addEventListener('storage', onStorage);
    dialog.onClose = () => {
      pending?.abort();
      stopMedia();
      window.removeEventListener('storage', onStorage);
      if (active === dialog) active = null;
    };
    const current = () => active === dialog && currentThread()?.id === thread.id;

    function select(label, choices) {
      const field = el('select');
      field.setAttribute('aria-label', label);
      field.append(new Option('Choose…', ''));
      for (const option of choices) field.append(new Option(option.label, option.id));
      const wrap = el('label');
      wrap.append(label + ' ', field);
      body.append(wrap);
      return field;
    }

    function button(label, run) {
      const control = el('button', 'secondary', label);
      control.type = 'button';
      control.addEventListener('click', run);
      body.append(control);
      return control;
    }

    const listed = characters.list();
    if (!listed.ok) { status.textContent = listed.message; return; }
    const choices = listed.records.filter(item => item.capabilities.prepared === 'retained-structured');
    if (!choices.length) { status.textContent = 'Save a character with a prepared profile first.'; return; }
    const character = select('Saved character', choices.map(item => ({ id: item.individualId, label: item.name })));
    const choose = button('Open prepared profile', async () => {
      if (!character.value || choose.disabled) return;
      const individualId = character.value;
      choose.disabled = character.disabled = true;
      try {
        const opened = await characters.open(individualId);
        if (!current()) return;
        if (!opened.ok) { status.textContent = opened.message; return; }
        showProfiles(opened);
      } catch {
        if (current()) status.textContent = 'The prepared profile could not be opened.';
      } finally {
        if (current()) choose.disabled = character.disabled = false;
      }
    });

    function showProfiles(opened) {
      const { record, candidate } = opened;
      const valid = () => current() && characters.version(record.individualId) === record.recordVersion;
      checkVersion = valid;
      body.replaceChildren();
      const profile = select('Prepared profile', candidate.structured.prepared.map(item => ({ id: item.id, label: item.id })));
      button('Choose profile', () => {
        if (!valid()) { status.textContent = 'The saved character changed. Reopen it.'; return; }
        const run = createPreparedRun(opened, profile.value);
        if (!run.ok) { status.textContent = run.message; return; }
        body.replaceChildren();
        const fields = run.view().variables.map(variable => [variable.key, select(variable.key,
          variable.values.map(id => ({ id, label: id })))]);
        button('Begin interaction', () => {
          if (!valid()) { status.textContent = 'The saved character changed. Reopen it.'; return; }
          const result = run.start(Object.fromEntries(fields.map(([key, field]) => [key, field.value])));
          if (!result.ok) { status.textContent = result.message; return; }
          showTurn();
        });

        function showTurn() {
          body.replaceChildren();
          status.textContent = '';
          const view = run.view();
          if (view.finished) return;
          body.append(el('p', null, view.state));
          const input = view.inputs.length ? select('Input', view.inputs.map(id => ({ id, label: id }))) : null;
          if (view.variants.length) {
            const variant = select('Variant', view.variants.map(id => ({ id, label: id })));
            button('Use prepared reply', () => {
              if (!valid()) { status.textContent = 'The saved character changed. Reopen it.'; return; }
              const result = run.step({ input: input?.value, variantId: variant.value, expectedTurn: view.turn });
              if (!result.ok) { status.textContent = result.message; return; }
              stopMedia();
              if (result.text) output.append(el('p', null, record.preview.name + ' · ' + result.text));
              else if (!offerMedia) output.append(el('p', null, 'Prepared audio is unavailable.'));
              const currentMedia = () => valid() && run.view().turn === view.turn + 1;
              showTurn();
              for (const intent of result.media) {
                try {
                  const cleanup = offerMedia?.(intent, mediaOutput, currentMedia);
                  if (typeof cleanup === 'function') mediaCleanups.add(cleanup);
                } catch {
                  status.textContent = 'Prepared audio is unavailable.';
                }
              }
              if (result.limited) status.textContent = 'The prepared interaction reached its turn limit.';
            });
          }
          if (view.generative) showExit(view, input, run, valid, record);
        }
      });
    }

    function showExit(view, input, run, valid, record) {
      const prompt = thread.messages.findLast(message => message.role === 'user' && message.content?.trim());
      const execution = captureExecution();
      if (thread.temporary || !prompt || !execution.ok) {
        body.append(el('p', null, thread.temporary ? 'Model replies from this profile need a saved conversation.'
          : prompt ? execution.message : 'Send a message in this conversation before choosing a model reply.'));
        return;
      }
      body.append(el('p', null, 'Use the latest saved message with ' + execution.binding.label + '.'));
      button('Request model reply', async () => {
        if (!valid() || pending) return;
        const inputId = input?.value;
        const result = run.step({ input: inputId, expectedTurn: view.turn, generate: true });
        if (!result.ok) { status.textContent = result.message; return; }
        stopMedia();
        const controller = new AbortController();
        pending = controller;
        body.replaceChildren();
        const interrupt = button('Interrupt model reply', () => {
          controller.abort();
          interrupt.disabled = true;
          status.textContent = 'Interrupt requested.';
        });
        status.textContent = 'Waiting for the selected model…';
        try {
          const response = await generate({ thread, record, prompt: structuredClone(prompt), execution: execution.binding,
            signal: controller.signal, current: valid, inputId });
          if (!valid()) return;
          status.textContent = response.status === 'completed' ? 'Model reply completed.'
            : response.status === 'uncertain' ? 'The model reply could not be confirmed.'
              : response.status === 'cancelled' ? 'Model reply interrupted.'
                : response.message || ({
                  'prompt-not-permitted': 'The latest message is not available to this character.',
                  'prompt-changed': 'The latest message changed before the model could reply.',
                  'conversation-unavailable': 'This conversation or model is unavailable for a prepared reply.',
                  'context-changed': 'The shared context changed before the model could reply.'
                })[response.code] || 'The model reply could not be completed (' + response.code + ').';
          if (response.text && valid()) output.append(el('p', null, record.preview.name + ' · ' + response.text));
        } catch {
          if (current()) status.textContent = 'The model reply could not be confirmed.';
        } finally {
          if (pending === controller) pending = null;
          interrupt.remove();
        }
      });
    }
  }
  return { open };
}
