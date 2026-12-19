// SPDX-License-Identifier: AGPL-3.0-only
// The dialog owns only the unarmed draft. The host owns bindings, scheduling,
// conversation scope and delivery. Closing the dialog never starts a turn.

const outcomeLabels = {
  completed: 'Completed',
  failed: 'Failed',
  uncertain: 'Outcome unknown',
  cancelled: 'Cancelled'
};

const phaseLabels = {
  idle: 'Ready to set up a queue.',
  running: 'The queue is running.',
  paused: 'The queue is paused.',
  stopped: 'Pending replies were stopped.',
  finished: 'The queue has finished.'
};

export function createConversationQueueUi({
  el, openAppDialog, listParticipants, captureParticipant, arm, read, subscribe,
  pause, resume, stopPending, cancelCurrent, disarm, showToast, limits, openSequenceAudio
}) {
  let dialog = null;
  let draft = [];
  let loopCount = 1;
  let scopeId;

  function clearDraft() {
    draft = [];
    loopCount = 1;
  }

  function open() {
    if (dialog && !dialog.closed) return;

    function button(label, run) {
      const node = el('button', 'secondary', label);
      node.type = 'button';
      node.addEventListener('click', run);
      return node;
    }

    const content = el('div');
    const status = el('p', 'sec-note');
    status.setAttribute('role', 'status');
    status.setAttribute('aria-atomic', 'true');
    const feedback = el('p', 'sec-note danger');
    feedback.setAttribute('role', 'alert');

    const privacy = el('p', 'sec-note',
      'Replies you can see appear here. Each request follows the sharing rules for its named participant.');
    const history = el('ol');
    history.setAttribute('aria-label', 'Reply outcomes');
    const replies = el('ol');
    replies.setAttribute('aria-label', 'Sequence replies');
    const controls = el('div', 'dialog-actions');
    let displayedActiveId;
    const pauseButton = button('Pause queue', () => command(pause, 'The queue could not be paused.'));
    const resumeButton = button('Resume queue', () => command(resume, 'The queue could not be resumed.'));
    const stopButton = button('Stop pending replies', () => command(stopPending, 'Pending replies could not be stopped.'));
    const cancelButton = button('Cancel current reply', () => command(
      () => cancelCurrent(displayedActiveId), 'The current reply could not be cancelled.'));
    const disarmButton = button('Disarm queue', () => command(disarm, 'The queue could not be disarmed.'));
    controls.append(pauseButton, resumeButton, stopButton, cancelButton, disarmButton);

    const editor = el('div');
    const instructions = el('p', 'sec-note',
      'Select a participant and add them with the current model. To use another model, close this dialog, change the model, and reopen the queue.');
    function field(label, control, id) {
      const wrapper = el('div', 'set-field');
      const name = el('label', null, label);
      name.htmlFor = control.id = id;
      wrapper.append(name, control);
      return wrapper;
    }

    const candidate = el('select');
    const candidateField = field('Participant', candidate, 'queue-participant');
    const addButton = button('Add participant with current model', () => addParticipant());
    const heading = el('h3', 'set-sub', 'Reply order');
    const order = el('ol');
    order.setAttribute('aria-label', 'Reply order');
    const loops = el('select');
    const loopField = field('Rounds', loops, 'queue-rounds');
    for (let count = 1; count <= limits.rounds; count++) {
      const option = el('option', null, String(count));
      option.value = String(count);
      loops.append(option);
    }
    const hint = el('p', 'sec-note');
    const armButton = button('Arm for next message', () => armDraft());
    armButton.className = 'primary';
    editor.append(instructions, candidateField, addButton, heading, order, loopField, hint, armButton);
    content.append(privacy, status, feedback, history, replies, controls, editor);

    function setFeedback(text) {
      if (feedback.textContent !== text) feedback.textContent = text;
    }

    function command(run, fallback) {
      const result = run();
      setFeedback(result === true || result?.ok ? '' : (result?.message || fallback));
      render();
    }

    function addParticipant() {
      const chosen = candidate.value;
      if (!chosen || draft.some(item => item.id === chosen)) return;
      const result = captureParticipant(chosen);
      if (!result?.ok) {
        setFeedback(result?.message || 'This participant could not be added with the current model.');
        return;
      }
      const label = result.participant.label || listParticipants().find(item => item.id === chosen)?.label;
      draft.push({ id: chosen, label, participant: result.participant });
      setFeedback('');
      renderDraft();
      (addButton.disabled ? armButton : candidate).focus();
    }

    function armDraft() {
      const result = arm({ participants: draft.map(item => item.participant), loops: loopCount });
      if (!result?.ok) {
        setFeedback(result?.message || 'The queue could not be armed.');
        return;
      }
      clearDraft();
      dialog.close();
      showToast?.('Queue armed for the next message in this conversation.');
    }

    function renderDraft() {
      const selected = candidate.value;
      const remaining = listParticipants().filter(item => !draft.some(entry => entry.id === item.id));
      const options = remaining.map(({ id, label }) => {
        const option = el('option', null, label);
        option.value = id;
        return option;
      });
      if (!options.length) {
        const placeholder = el('option', null, 'No available participants');
        placeholder.value = '';
        options.push(placeholder);
      }
      candidate.replaceChildren(...options);
      if (remaining.some(item => item.id === selected)) candidate.value = selected;
      candidate.disabled = !remaining.length || draft.length >= limits.participants;
      addButton.disabled = candidate.disabled;

      const rows = draft.map(({ label, participant }, index) => {
        const row = el('li');
        const display = participant.modelLabel ? label + ' · ' + participant.modelLabel : label;
        row.append(el('span', null, display + ' '));
        const name = ' for ' + label;
        const adjust = (label, step) => {
          const move = button(label, () => {
            [draft[index], draft[index + step]] = [draft[index + step], draft[index]];
            renderDraft();
            const moves = order.children[index + step].querySelectorAll('button');
            const same = moves[step < 0 ? 0 : 1];
            (same.disabled ? moves[step < 0 ? 1 : 0] : same).focus();
          });
          move.setAttribute('aria-label', label + name);
          move.disabled = index + step < 0 || index + step >= draft.length;
          return move;
        };
        const remove = button('Remove', () => {
          draft.splice(index, 1);
          renderDraft();
          candidate.focus();
        });
        remove.setAttribute('aria-label', 'Remove' + name);
        row.append(adjust('Move up', -1), adjust('Move down', 1), remove);
        return row;
      });
      order.replaceChildren(...rows);
      heading.hidden = order.hidden = !draft.length;
      loops.value = String(loopCount);
      const turns = draft.length * loopCount;
      hint.textContent = turns > limits.turns
        ? 'Choose fewer participants or rounds. A queue can contain up to ' + limits.turns + ' replies.'
        : (turns ? turns + (turns === 1 ? ' planned reply.' : ' planned replies.') : '');
      armButton.disabled = !turns || turns > limits.turns;
    }

    loops.addEventListener('change', () => {
      loopCount = Number(loops.value);
      setFeedback('');
      renderDraft();
    });

    function render() {
      const view = read();
      if (scopeId !== view.scopeId) {
        scopeId = view.scopeId;
        clearDraft();
        setFeedback('');
      }
      const active = view.active;
      const labels = view.labels || {};
      displayedActiveId = active?.id;
      const pending = view.pending.length;
      const checkingFirst = active?.stage === 'allowance' && view.pending[0]?.turn === active.turn;
      const waiting = pending - Number(checkingFirst);
      const editable = !view.armed && !active && view.phase !== 'running' && view.phase !== 'paused';
      const participantName = item => labels[item.receiver] || 'Participant';

      const lines = [view.armed
        ? 'The queue is armed for your next message in this conversation.'
        : phaseLabels[view.phase] || phaseLabels.idle];
      if (view.message) lines.push(view.message);
      if (active) {
        const name = participantName(active);
        if (active.cancelRequested) lines.push('Cancellation requested for ' + name + '.');
        else if (active.stage === 'allowance') lines.push('Checking whether ' + name + ' can reply.');
        else lines.push(name + ' is replying.');
      }
      if (waiting) lines.push(waiting + (waiting === 1 ? ' reply pending.' : ' replies pending.'));
      const text = lines.join(' ');
      if (status.textContent !== text) status.textContent = text;

      history.replaceChildren(...view.outcomes.map(item =>
        el('li', null, participantName(item) + ' — ' + outcomeLabels[item.status])));
      history.hidden = !view.outcomes.length;
      const visibleReplies = view.replies ?? [];
      replies.replaceChildren(...visibleReplies.map(reply => {
        const item = el('li');
        item.append(el('strong', null, reply.label), el('p', null, reply.text));
        if (openSequenceAudio) item.append(button('Listen to ' + reply.label, () => {
          dialog.close();
          openSequenceAudio(reply, view.scopeId);
        }));
        return item;
      }));
      replies.hidden = !visibleReplies.length;
      pauseButton.hidden = view.phase !== 'running';
      resumeButton.hidden = view.phase !== 'paused';
      stopButton.hidden = !pending || (view.phase !== 'running' && view.phase !== 'paused');
      cancelButton.hidden = !active || active.cancelRequested;
      disarmButton.hidden = !view.armed;

      if (editable && !editor.isConnected) content.append(editor);
      if (editable) renderDraft();
      else editor.remove();
    }

    render();
    dialog = openAppDialog({ title: 'Characters take turns', content, actions: [{ label: 'Done' }] });
    const unsubscribe = subscribe(render);
    dialog.onClose = () => {
      unsubscribe?.();
      dialog = null;
    };
  }

  return { open, clearDraft };
}
