// Per-row review of a received selected-thread transfer (T846). Pure: the page injects
// the adapter (the pinned private-exchange package's previewTransfer / applyDecisions
// / renderThread, never a copy), the local state and PLC's own writers. Nothing is
// written until every row has a decision the person named; a replace needs a second,
// explicit confirmation; a store a newer version wrote is never written.
import { normalizeThread } from '../threads.mjs';

const decodeUtf8 = bytes => {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw refuse('invalid-character', 'A character in this transfer is not readable. Nothing was changed.'); }
};
const refuse = (code, message) => Object.assign(new Error(message || 'Thread exchange: ' + code), { code });

// the local store each row kind writes into (names match the vault's key families)
const STORE_OF = { history: 'threads', memory: 'memory', preset: 'presets', workflow: 'workflows', character: 'characters' };
const HELD_MESSAGE = 'What is saved here was made by a newer version of the app, so this version cannot add to it. Nothing was changed.';

export function createThreadExchangeReview({ adapter, local, writers, newId, heldReadOnly = () => false, confirmReplace }) {
  for (const name of ['previewTransfer', 'applyDecisions']) {
    if (typeof adapter?.[name] !== 'function') throw refuse('adapter-missing', 'The exchange adapter is not available.');
  }
  let preview = null, decisions = [], applied = false, running = false;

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
      // a character has no shared identity: the same package received twice is two characters, never a merge,
      // so only add (which opens the ordinary character review) or skip is offered (docs/CHARACTER-STORE.md)
      for (const row of preview.rows) if (row.kind === 'character') row.options = row.status === 'differs' ? ['add', 'skip'] : row.options.filter(o => o === 'add' || o === 'skip');
      // a kind this build keeps no store for is shown, never silently dropped: it can only be skipped
      for (const row of preview.rows) {
        const store = STORE_OF[row.kind];
        if (store && !writers?.[store] && row.options.length > 1) {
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
        const counts = { added: 0, copied: 0, replaced: 0, skipped: 0, review: 0 };
        const writes = [];
        rows().forEach((row, index) => {
          const choice = decisions[index];
          if (choice === 'skip') { counts.skipped++; return; }
          if (row.kind === 'history') {
            const incoming = normalizeThread(row.thread);
            if (!incoming) throw refuse('invalid-thread', 'A chat in this transfer is not readable. Nothing was changed.');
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
            const store = writers[STORE_OF[row.kind]], r = row.resource;
            if (choice === 'copy') writes.push(() => store.add({ ...r, id: newId() }));
            else if (choice === 'replace') writes.push(() => store.replace(r));
            else writes.push(() => store.add(r));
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

    /** What the person sees for a received chat: the adapter's plain-text rendering. */
    render(index) {
      const row = rows()[index];
      if (row?.kind !== 'history' || typeof adapter.renderThread !== 'function') throw refuse('not-a-chat');
      return adapter.renderThread(row.thread);
    },
  });
}
