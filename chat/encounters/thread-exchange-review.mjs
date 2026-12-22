// Per-row review of a received selected-thread transfer (T846). Pure: the page injects
// the adapter (the pinned private-exchange package's previewTransfer / applyDecisions
// / renderThread, never a copy), the local state and PLC's own writers. Nothing is
// written until every row has a decision the person named; a replace needs a second,
// explicit confirmation; a store a newer version wrote is never written.
import { normalizeThread } from '../threads.mjs';
import { withoutRequests } from '../core/request-record.mjs';

const decodeUtf8 = bytes => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw refuse('invalid-character', 'A character in this transfer is not readable. Nothing was changed.'); }
};
const refuse = (code, message) => Object.assign(new Error(message || 'Thread exchange: ' + code), { code });

// the local store each row kind writes into (names match the vault's key families)
const STORE_OF = { history: 'threads', memory: 'memory', preset: 'presets', workflow: 'workflows', character: 'characters' };
const HELD_MESSAGE = 'What is saved here was made by a newer version of the app, so this version cannot add to it. Nothing was changed.';

// A received workflow is checked with the pinned validator (vendor/authored-profiles/workflow-resource, injected as `readWorkflow`) and
// then only shown and offered as a file: this version runs no workflows and keeps none (docs/EXPERIENCE-EXCHANGE.md). One this version cannot
// read refuses the whole transfer, as a newer format does. Without the validator a workflow can only be skipped.
const workflowTitle = (set) => { const root = set.packages.find((p) => p.identity.id === set.roots[0].id && p.identity.version === set.roots[0].version); return root?.title || root?.identity.id || 'workflow'; };
export function describeWorkflow(set) {
  const root = set.packages.find((p) => p.identity.id === set.roots[0].id && p.identity.version === set.roots[0].version);
  const names = (o) => Object.keys(o || {}).join(', ') || 'none';
  const lines = [root.title || root.identity.id, root.summary || '', '', 'Name and version: ' + root.identity.id + ' ' + root.identity.version,
    'Takes: ' + names(root.inputs), 'Gives: ' + names(root.outputs), 'Steps: ' + (root.steps || []).map((st) => st.id).join(', ')];
  const others = set.packages.filter((p) => p !== root);
  if (others.length) lines.push('', 'Also included, because it needs them:', ...others.map((p) => '- ' + (p.title || p.identity.id) + ' (' + p.identity.id + ' ' + p.identity.version + ')'));
  lines.push('', 'This version of the app does not run workflows. You can save it as a file and open it where workflows are made or run.');
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
}

export function createThreadExchangeReview({ adapter, local, writers, newId, heldReadOnly = () => false, confirmReplace, readWorkflow = null }) {
  for (const name of ['previewTransfer', 'applyDecisions']) {
    if (typeof adapter?.[name] !== 'function') throw refuse('adapter-missing', 'The exchange adapter is not available.');
  }
  let preview = null, decisions = [], applied = false, running = false;
  const workflows = new Map(); // row index -> the checked workflow set

  const rows = () => (preview ? preview.rows : []);
  const undecided = () => rows().map((row, index) => (decisions[index] ? null : index)).filter(index => index !== null);

  return Object.freeze({
    /** Verified, opened transfer in; rows out. A newer or foreign format throws, with nothing partly shown. */
    open(opened) {
      if (running) throw refuse('busy');
      preview = adapter.previewTransfer(opened, local());
      decisions = new Array(preview.rows.length).fill(null);
      applied = false;
      for (const row of preview.rows) {
        const store = STORE_OF[row.kind];
        if (store && heldReadOnly(store)) throw refuse('held-read-only', HELD_MESSAGE);
      }
      for (const row of preview.rows) if (row.kind === 'character' && row.resource) decodeUtf8(row.resource.bytes);
      workflows.clear();
      if (readWorkflow) preview.rows.forEach((row, index) => {
        if (row.kind !== 'workflow' || !row.resource) return;
        let set;
        try { set = readWorkflow(row.resource.bytes); }
        catch (error) { throw refuse('invalid-workflow', 'A workflow in this transfer is not one this version can read' + (error?.message ? ' (' + error.message.replace(/[.\s]*$/, '') + ')' : '') + '. Nothing was changed.'); }
        workflows.set(index, set);
        row.summary = 'workflow \u201c' + workflowTitle(set) + '\u201d';
        // nothing is kept here, so there is nothing to copy or replace: it is saved as a file or skipped
        row.options = ['add', 'skip'];
      });
      // a character has no shared identity: the same package received twice is two characters, never a merge,
      // so only add (which opens the ordinary character review) or skip is offered (docs/CHARACTER-STORE.md)
      for (const row of preview.rows) if (row.kind === 'character') row.options = row.status === 'differs' ? ['add', 'skip'] : row.options.filter(o => o === 'add' || o === 'skip');
      // a kind this build keeps no store for is shown, never silently dropped: it can only be skipped
      for (const row of preview.rows) {
        const store = STORE_OF[row.kind];
        if (store && (!writers?.[store] || (row.kind === 'workflow' && !readWorkflow)) && row.options.length > 1) {
          row.options = ['skip'];
          row.summary += ' (this version cannot keep it yet)';
        }
      }
      return preview.rows.map((row, index) => ({ index, kind: row.kind, status: row.status, summary: row.summary, options: [...row.options] }));
    },

    /** One decision for one row; the options the adapter offered are the only ones accepted. */
    decide(index, choice) {
      const row = rows()[index];
      if (!row || applied) throw refuse('no-such-row');
      if (!row.options.includes(choice)) throw refuse('option-not-offered');
      decisions[index] = choice;
      return { undecided: undecided().length };
    },

    undecided,

    /** Every row must be decided; replace rows are confirmed once more; then the writers run. Applying twice changes nothing. */
    async apply() {
      if (!preview) throw refuse('nothing-to-apply');
      if (applied) return { applied: 0, skipped: rows().length, again: true };
      if (running) throw refuse('busy');
      running = true;
      try {
        const missing = undecided();
        if (missing.length) throw refuse('decision-required', 'Choose what to do with every item first. Nothing was changed.');
        // the adapter judges the same decisions: a refusal there refuses the whole apply
        adapter.applyDecisions(preview, decisions, local(), { newId });
        const replaces = rows().filter((row, index) => decisions[index] === 'replace');
        if (replaces.length && !(await confirmReplace(replaces.map(row => row.summary)))) {
          throw refuse('replace-not-confirmed', 'Nothing was replaced. Nothing was changed.');
        }
        const counts = { added: 0, copied: 0, replaced: 0, skipped: 0, review: 0, files: 0 };
        const writes = [];
        rows().forEach((row, index) => {
          const choice = decisions[index];
          if (choice === 'skip') { counts.skipped++; return; }
          if (row.kind === 'history') {
            const read = normalizeThread(row.thread);
            if (!read) throw refuse('invalid-thread', 'A chat in this transfer is not readable. Nothing was changed.');
            const incoming = withoutRequests(read);   // what the sender's browser sent to a provider is not this person's history
            if (choice === 'copy') writes.push(() => writers.threads.add({ ...incoming, id: newId(), title: `${incoming.title} (copy)` }));
            else if (choice === 'replace') writes.push(() => writers.threads.replace(incoming));
            else writes.push(() => writers.threads.add(incoming));
          } else if (row.kind === 'memory') writes.push(() => writers.memory.add({ text: row.ref }));
          else if (row.kind === 'preset') writes.push(() => writers.presets.add(row.preset));
          else if (row.kind === 'character') {
            // nothing is saved here: the person's own character review opens, and Save there is the decision
            const r = row.resource;
            writes.push(() => writers.characters.add({ id: r.id, sha256: r.sha256, text: decodeUtf8(r.bytes) }));
            counts.review++;
            return;
          } else if (row.kind === 'workflow') {
            // the exact bytes that were checked, offered as a file; nothing is stored in the app
            const r = row.resource, set = workflows.get(index);
            writes.push(() => writers.workflows.add({ ...r, title: set ? workflowTitle(set) : r.id }));
            counts.files++;
            return;
          } else { counts.skipped++; return; }
          counts[choice === 'copy' ? 'copied' : choice === 'replace' ? 'replaced' : 'added']++;
        });
        for (const write of writes) await write();
        applied = true;
        return { applied: writes.length, ...counts };
      } finally { running = false; }
    },

    /** The exact package text of a received character row, for the character review (never interpreted here). */
    characterText(index) {
      const row = rows()[index];
      if (row?.kind !== 'character') throw refuse('not-a-character');
      return decodeUtf8(row.resource.bytes);
    },

    /** What the person sees for a received workflow: what it is, what it takes and gives, and what it needs, in plain words. */
    describe(index) {
      const set = workflows.get(index);
      if (!set) throw refuse('not-a-workflow');
      return describeWorkflow(set);
    },

    /** What the person sees for a received chat: the adapter's plain-text rendering. */
    render(index) {
      const row = rows()[index];
      if (row?.kind !== 'history' || typeof adapter.renderThread !== 'function') throw refuse('not-a-chat');
      return adapter.renderThread(row.thread);
    },
  });
}
