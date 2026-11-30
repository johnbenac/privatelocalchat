// The person's control for what a receiving individual is told (docs/RECEIVER-POLICY.md): one card in Settings > Data controls. It shows the saved policy in plain words, changes it one
// choice at a time (each change saved at once, under a lock, with the result shown), lets the person say which name in a report stands for which participant, and shows what a chosen
// receiver would be told for the open conversation (counts and reasons, never the text).
//
// createReceiverPolicyView({ h, row, card, btn, api, dialogs }) -> { element, refresh() }
//   h, row, card, btn: the Settings page's own helpers (chat/shell/shell.mjs)
//   api (window.plcApp.receiverPolicy): { read() -> { ok, policy, message? }, update(edit) -> Promise<{ ok, policy?, message? }>, receivers() -> [{ id, name }],
//                                          preview(receiverId) -> Promise<{ told, left, error? }> }
//   dialogs (window.plcDialogs): confirm(title, message, label, { danger })
import { PERSONAL, STANDING_CHOICES, describePolicy } from './receiver-policy.mjs';

export function createReceiverPolicyView({ h, row, card, btn, api, dialogs }) {
  const element = h('div', { class: 'receiver-policy', id: 'receiverPolicy' });
  const status = h('div', { class: 'set-note', id: 'receiverPolicyStatus', role: 'status', 'aria-live': 'polite' });
  let previewBox = null, chosenReceiver = '';

  const say = (text) => { status.textContent = text || ''; };
  const checkbox = (label, checked, onChange, id) => {
    const box = h('input', { type: 'checkbox', 'aria-label': label, ...(id ? { id } : {}) }); box.checked = checked;
    box.addEventListener('change', async () => { box.disabled = true; await onChange(box.checked); box.disabled = false; });
    return box;
  };
  async function change(edit, done = 'Saved.') {
    const result = await api.update(edit);
    say(result.ok ? done : result.message || 'That could not be saved. Nothing was changed.');
    render();
  }

  function render() {
    const read = api.read();
    element.replaceChildren(h('h3', { text: 'What a receiving individual is told' }));
    if (!read.ok) { element.append(h('p', { class: 'set-note', text: read.message || 'Your sharing choices cannot be read.' }), status); return; }
    const p = read.policy;
    const rows = [];
    rows.push(row('Older lines with no record', 'Lines saved before the app recorded who each one was for. Left out unless you say otherwise.',
      checkbox('Tell a receiving individual older lines with no record', p.legacyTranscript === 'include', (on) => change({ kind: 'legacy', value: on ? 'include' : 'exclude' }), 'rpLegacy')));
    for (const [id, label, desc] of PERSONAL) {
      rows.push(row(label, desc, checkbox('Share ' + label.toLowerCase() + ' with a receiving individual', p.personal[id] === true, (on) => change({ kind: 'personal', name: id, value: on }), 'rpPersonal-' + id)));
    }
    const standings = h('details', { class: 'set-more' }, h('summary', { text: p.standings === null ? 'All kinds of recorded line' : p.standings.length + ' of ' + STANDING_CHOICES.length + ' kinds of recorded line' }));
    for (const [id, label] of STANDING_CHOICES) {
      const on = p.standings === null || p.standings.includes(id);
      standings.append(h('label', { class: 'set-check' }, checkbox('Include: ' + label, on, (checked) => {
        const now = new Set(p.standings === null ? STANDING_CHOICES.map(([s]) => s) : p.standings);
        if (checked) now.add(id); else now.delete(id);
        return change({ kind: 'standings', value: now.size === STANDING_CHOICES.length ? null : [...now] });
      }), ' ' + label));
    }
    rows.push(row('Kinds of recorded line', 'Only lines of these kinds are told, and only when they were meant for that individual.', standings));

    const names = h('div', { class: 'receiver-names' });
    const entries = Object.entries(p.handleMap);
    const receivers = api.receivers();
    const labelOf = (id) => receivers.find((r) => r.id === id)?.name || id;
    for (const [handle, id] of entries) {
      const remove = btn('Remove', () => change({ kind: 'unhandle', handle }, 'Removed.')); remove.setAttribute('aria-label', 'Remove the name ' + handle);
      names.append(h('div', { class: 'receiver-name-row' }, h('span', { text: '“' + handle + '” stands for ' + labelOf(id) + '. Not checked. ' }), remove));
    }
    const handleInput = h('input', { type: 'text', id: 'rpHandle', 'aria-label': 'Name as the report spells it', placeholder: 'Name as the report spells it', maxlength: '120', autocomplete: 'off' });
    const who = h('select', { id: 'rpWho', 'aria-label': 'Who that name stands for' });
    who.append(h('option', { value: '', text: receivers.length ? 'Choose who it stands for' : 'No one else is in this conversation' }));
    for (const r of receivers) who.append(h('option', { value: r.id, text: r.name }));
    who.disabled = !receivers.length;
    const add = btn('Add name', () => change({ kind: 'handle', handle: handleInput.value, participant: who.value }, 'Added.'));
    add.id = 'rpAddHandle';
    names.append(h('div', { class: 'receiver-name-add' }, handleInput, who, add));
    rows.push(row('Names in reports', 'A report names someone only through this list. A name is kept exactly as you type it and is never marked as checked.', names));

    element.append(card(...rows));
    element.append(h('ul', { class: 'receiver-summary', id: 'rpSummary' }, ...describePolicy(p).map((l) => h('li', { text: l.text, 'data-told': l.told ? 'yes' : 'no' }))));

    const pick = h('select', { id: 'rpReceiver', 'aria-label': 'Receiving individual to preview' });
    pick.append(h('option', { value: '', text: receivers.length ? 'Choose a receiving individual' : 'No one else is in this conversation' }));
    for (const r of receivers) pick.append(h('option', { value: r.id, text: r.name }));
    pick.disabled = !receivers.length; pick.value = receivers.some((r) => r.id === chosenReceiver) ? chosenReceiver : '';
    pick.addEventListener('change', () => { chosenReceiver = pick.value; });
    previewBox = h('div', { class: 'receiver-preview', id: 'rpPreview', role: 'status', 'aria-live': 'polite' });
    const show = btn('Show what it would be told', async () => {
      if (!pick.value) { previewBox.textContent = 'Choose a receiving individual first.'; return; }
      previewBox.textContent = 'Checking…';
      const out = await api.preview(pick.value);
      previewBox.replaceChildren();
      if (out.error) { previewBox.append(h('p', { text: out.error })); return; }
      previewBox.append(h('p', { text: out.told.length ? 'It would be told: ' + out.told.map((t) => t.text).join(', ') + '.' : 'It would be told nothing from this conversation.' }));
      for (const l of out.left) previewBox.append(h('p', { class: 'set-desc', text: l.text.charAt(0).toUpperCase() + l.text.slice(1) }));
    });
    show.id = 'rpShow';
    element.append(row('See it for this conversation', 'Counts and reasons only. Nothing is sent anywhere.', h('div', {}, pick, show)), previewBox);

    element.append(row('Restore the safe choices', 'Share nothing personal, leave out older lines with no record, tell every kind of recorded line the individual was meant to hear, and clear the names.',
      btn('Restore', async () => {
        const yes = await dialogs.confirm('Restore the safe choices?', 'Your sharing choices go back to sharing nothing personal. Your chats are not changed.', 'Restore', { danger: false });
        if (yes) await change({ kind: 'reset' }, 'Restored.');
      })));
    element.append(status);
  }
  render();
  return { element, refresh: render };
}
