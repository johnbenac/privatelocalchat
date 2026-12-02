// Attributed conversation records for the app: the saving of conversations (every ordinary writer calls saveThreads, which is one commit, chat/encounters/thread-commit.mjs), the
// ledger (plc.encounters.v1, chat/encounters/records.mjs), what the messages view shows, and the app-internal facade a later receiver (T429/T442/T458) can call.
// createEncounters(host) returns { saveThreads, init, clearAll, markImported, markBranch, attribution, project, facade }.
//
// host: storage (appLocal), threads() (the live list), normalizeThread, newId, showToast, isBlocked(), isReadOnly(), locks?, now?, exclusiveWriter? (vault on: one encrypted writer, so no coordination record)
//
// NOT here: hosted invitations or authentication, package admission, context composition, agent scheduling, backup/transfer of the ledger (T428). The facade stores what a trusted
// caller supplies; a source assertion, a name, a preset id or a link holder is never treated as a verified person.
import { createLedgerStore } from './ledger-store.mjs';
import { createThreadCommit } from './thread-commit.mjs';
import { createTypedEncounterStore } from './typed-store.mjs';
import { parseLedger, ensureEncounter, openExternalEncounter, addParticipant, mapHolder as mapHolderOp, resolveHolder, recordEvent, projectThread, orderEvents, ledgerSummary, personId, assistantId, emptyLedger, encounterId, encounterRefId } from './records.mjs';
import { observeThread } from './thread-events.mjs';
import { clone } from './thread-patch.mjs';

export const LEDGER_KEY = 'plc.encounters.v1';

export function createEncounters(host) {
  const { storage, threads, normalizeThread = (t) => t, newId = () => `m-${Math.random().toString(16).slice(2, 10)}`, showToast = () => {}, isBlocked = () => false, isReadOnly = () => false } = host;
  const now = host.now || (() => Date.now());
  const locks = host.locks === undefined ? globalThis.navigator?.locks : host.locks;
  const store = createLedgerStore({ storage, key: LEDGER_KEY, locks, isReadOnly, isNewer: host.isLedgerBlocked || (() => false), watch: host.watch, coordination: host.coordination, exclusiveWriter: host.exclusiveWriter, vaultOn: host.vaultOn, unsafeNoCoordination: Boolean(host.unsafeNoCoordination), coordOptions: host.coordOptions });   // host.watch: the other key stored in the same lock hold (the chats); its freshness is proven with the ledger's (chat/encounters/coordination.mjs)
  const typed = host.vault ? createTypedEncounterStore({ vault: host.vault, store, ledgerBlocked: host.isLedgerBlocked || (() => false) }) : null;
  const told = new Set();
  const tell = (key, text) => { if (told.has(key)) return; told.add(key); try { showToast(text, 9000); } catch { /* no UI */ } };
  const commit = createThreadCommit({
    storage, store, typed, vaultOn: host.vaultOn, locks, normalize: normalizeThread, getThreads: () => threads(), isBlocked, now, onPhase: host.onPhase,
    onResult: (r) => {
      if (host.onResult) host.onResult(r);
      if (r.ok && r.wrote && host.onCommitted) { try { snapshot(); host.onCommitted(r); } catch { /* the screen must not stop saving */ } }
      // A refusal or a conflict is told by the ACTION that asked for the save, in its own words (chat/core/thread-state.mjs persist(), with chat/encounters/save-outcome.mjs): the sender
      // says "your message was not sent", an import says "the import was not saved". Nothing is suppressed there; this callback only tells what no action owns.
      if (r.ok && r.recording === 'failed') tell('rec-failed', 'Your chat was saved, but its conversation records could not be (storage may be full).');
      // T1640: the chat is saved, but nothing is recorded about who said what, and the person is told once per page which case it is. Turning encryption off is refused in every one of
      // these cases (it writes the records back, which needs a usable ledger) and the app has no control that changes that, so the notice says so rather than leaving a person to try.
      const NO_WAY_OUT = host.vaultOn?.() ? ' Encryption cannot be turned off while this is so, and nothing in the app can change that yet.' : '';
      if (r.ok && r.recording === 'newer') tell('rec-newer', 'Your chat was saved. The saved conversation records (who said what) were made by a newer version of the app, so this version leaves them as they are and does not add to them.' + NO_WAY_OUT);
      if (r.ok && r.recording === 'unconvertible' && r.recordingCode === 'private-legacy') tell('rec-private-legacy', 'Your chat was saved. The vault holds an old private copy of the conversation records (who said what), so new ones are not recorded for now. Nothing was deleted.' + NO_WAY_OUT);
      else if (r.ok && r.recording === 'unconvertible') tell('rec-unconvertible', 'Your chat was saved. The older unencrypted conversation records (who said what) on this device could not be moved into the encrypted vault, so they were left untouched and new ones are not recorded for now. Nothing was deleted.' + NO_WAY_OUT);
    }
  });

  // ---- memory-only records for temporary conversations (never stored; gone with the page) ----
  let memory = emptyLedger(); const memBase = new Map();
  function observeTemporary() {
    for (const t of threads() || []) {
      if (!t?.temporary || typeof t.id !== 'string') continue;
      const copy = clone(t); delete copy.temporary;   // observeThread refuses temporary chats on purpose: this copy goes only to the in-memory ledger below
      observeThread(memory, { thread: copy, stored: memBase.get(t.id) || null, now: now() });
      memBase.set(t.id, copy);
    }
    for (const id of [...memBase.keys()]) if (!(threads() || []).some((t) => t?.id === id)) { memBase.delete(id); const e = encounterId(id); delete memory.encounters[e]; for (const [k, v] of Object.entries(memory.events)) if (v.encounter === e) delete memory.events[k]; for (const [k, v] of Object.entries(memory.participants)) if (v.encounter === e) delete memory.participants[k]; }
  }

  // ---- reading (synchronous; parsed again only when the stored text changes) ----
  let cache = { raw: undefined, ledger: emptyLedger(), ok: true };
  let lastTyped = null;
  function snapshot() {
    if (typed && host.vaultOn()) {
      const view = typed.read();
      if (lastTyped !== view) { lastTyped = view; projections.clear(); }
      return view.ok ? view : { ...view, ledger: emptyLedger() };
    }
    if (lastTyped) { lastTyped = null; projections.clear(); }
    let raw = null; try { raw = storage.getItem(LEDGER_KEY); } catch { return cache; }
    if (raw !== cache.raw) { const p = parseLedger(raw); cache = { raw, ledger: p.ok ? p.ledger : emptyLedger(), ok: p.ok, code: p.code }; projections.clear(); }
    return cache;
  }
  const projections = new Map();
  function project(thread) {
    if (!thread) return new Map();
    if (thread.temporary) return projectThread(memory, thread);
    const snap = snapshot();
    const key = thread.id + ':' + (thread.messages?.length || 0) + ':' + (thread.messages?.[thread.messages.length - 1]?.id || '');
    let p = projections.get(key);
    if (!p) { p = projectThread(snap.ledger, thread); projections.set(key, p); }
    return p;
  }
  /** What the messages view shows for one message: { info, label, notable, data } or null. */
  function attribution(thread, msg) {
    const info = project(thread).get(msg.id); if (!info) return null;
    const isDefault = info.speaker === personId(thread.id) || info.speaker === assistantId(thread.id);
    const notable = !isDefault || info.changed || info.modality === 'supplied-audio' || info.modality === 'derived-text' || ['prepared', 'external', 'tool'].includes(info.expression) || info.standing === 'copied';
    const bits = [];
    if (!isDefault) bits.push(info.speakerName + (info.individualId ? ' (individual ' + info.individualId + ')' : ''));
    if (info.expression !== 'person' && info.expression !== 'model') bits.push(info.expression);
    if (info.modality === 'supplied-audio') bits.push('supplied audio, no text');
    if (info.modality === 'derived-text') bits.push('text derived from audio');
    if (info.changed) bits.push('has earlier versions kept in the record');
    if (info.standing === 'copied') bits.push('copied from another chat');
    return { info, speakerName: info.speakerName, isDefault, notable, text: bits.join(' · '),
      data: { speaker: info.speaker, event: info.event || '', standing: info.standing, expression: info.expression, modality: info.modality, legacy: String(info.legacy), changed: String(info.changed), individual: info.individualId || '' } };
  }

  function saveThreads() { observeTemporary(); return commit.request(); }
  /**
   * HOST CONTRACT: `await prepare()` BEFORE reading chatThreads for the screen, then read ONCE, then call init(rawText) with that same text and no await between the read and init().
   * prepare finishes an interrupted earlier commit under the Web Lock first, so the UI never consumes a half-finished state. -> { ok, recovered } | { ok: false, code } (a refusal does not
   * stop the app from showing what is stored; saving then refuses the same way).
   */
  async function prepare() {
    const r = await commit.prepare();
    snapshot();
    if (typed && host.vaultOn() && !r.ok && !isReadOnly()) tell('vault-records', r.message || 'The encrypted conversation records could not be opened.');
    return r;
  }

  async function withPlainVaultSource(run) {
    const prepared = await commit.prepare();
    if (!prepared.ok) throw Object.assign(new Error(prepared.message), { code: prepared.code });
    const result = await store.critical(async (tx) => {
      const read = tx.read();
      if (tx.pending || read.ledger?.intent) return { ok: false, code: 'legacy-pending', message: 'A conversation save was interrupted. Try again after it recovers.' };
      if (!read.ok && read.code !== 'newer') return read;
      try { return { ok: true, value: await run() }; }
      catch (error) { return { ok: true, error }; }
    });
    if (!result.ok) throw Object.assign(new Error(result.message), { code: result.code });
    if (result.error) throw result.error;
    return result.value;
  }
  // Sorted-key text, so two ledgers are compared by what they hold and not by the order their keys were written in.
  const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
  // What a person is told when turning encryption off is refused, by the code of the refusal (the generic wording of the typed store was written for turning ON).
  const OFF_REFUSALS = {
    'legacy-source-changed': 'Unencrypted conversation records already exist here and differ from the encrypted ones. They were kept, encryption was not turned off and nothing was changed.',
    'legacy-pending': 'Unencrypted conversation records here contain an unfinished save. They were kept, encryption was not turned off and nothing was changed.',
    'private-legacy': 'The vault holds an old private copy of the conversation records. It was kept, encryption was not turned off and nothing was changed.',
    'unknown-outcome': 'The last encrypted conversation save could not be confirmed yet, so encryption was not turned off and nothing was changed. Try again in a moment.',
    'typed-unreadable': 'The encrypted conversation records could not be read, so encryption was not turned off and nothing was changed.',
    'missing-chat-owner': 'Some conversation records refer to a chat that is not there. They were kept, encryption was not turned off and nothing was changed.',
    'unsupported-ownership': 'Some conversation records cannot be assigned to a chat, so encryption was not turned off and nothing was changed.'
  };
  /**
   * Turning the vault OFF while typed records exist (T542): the records are written back into the plain ledger (plc.encounters.v1) in one step, under the conversation lock and the vault's
   * writer lease, read back from the raw storage and compared with what the typed records hold, and only then does `run` (the rest of the turning-off: chats, documents, removing the vault)
   * go on. Refuses, changing nothing, when a typed operation is pending or cannot be settled, the index is unreadable, a plain ledger already there differs, a newer version wrote the records, or
   * the lease or session is gone. If `run` fails the plain ledger written here is taken out again ONLY while the encrypted copy is still confirmed to exist (`vaultStillExists()` resolves true):
   * once the vault has been cleared the plain ledger is the only copy left and is never removed, whatever failed afterwards. Chats deleted while sealed are not in the typed records and so are
   * never written back. The only thing reported is counts (host.onTypedOff), never text or ids; the plain text is not kept after this returns.
   */
  async function withTypedRecordsOff(run, { vaultStillExists = async () => false } = {}) {
    if (!typed || !host.vaultOn()) return run();
    const fail = (r) => Object.assign(new Error(OFF_REFUSALS[r.code] || ((r.message || 'The encrypted conversation records could not be opened.') + (/nothing was changed/i.test(r.message || '') ? '' : ' Encryption was not turned off and nothing was changed.'))), { code: r.code || 'typed-records' });
    const result = await typed.critical(async (tx) => {
      let read = tx.read(), text = null;
      try {
        if (!read.ok) return read;
        text = JSON.stringify(read.ledger);
        const parsed = parseLedger(text);
        if (!parsed.ok || canon(parsed.ledger) !== canon(read.ledger)) return { ok: false, code: 'invalid-plan', message: 'The conversation records could not be prepared for writing back, so encryption was not turned off and nothing was changed.' };
        tx.convertForOff(text);
        try {
          const value = await run();
          try { host.onTypedOff?.({ encounters: Object.keys(read.ledger.encounters).length, participants: Object.keys(read.ledger.participants).length, events: Object.keys(read.ledger.events).length }); } catch { /* a listener must not stop turning encryption off */ }
          return { ok: true, value };
        } catch (error) {
          // Take the plain ledger back out only while the encrypted copy is confirmed to still exist. If the vault is already gone (or this cannot be told) the plain ledger is the only copy: keep it.
          let encryptedCopyExists = false;
          try { encryptedCopyExists = (await vaultStillExists()) === true; } catch { encryptedCopyExists = false; }
          if (encryptedCopyExists) tx.undoConvertForOff(text);
          return { ok: true, error };
        }
      } finally { read = null; text = null; }
    }, { allowDisable: true });
    if (!result.ok) throw fail(result);
    if (result.error) throw result.error;
    return result.value;
  }
  async function init(raw) {
    const r = commit.init(raw);        // `raw`: the very text the host just read and showed; the baseline is that, not a second read
    // an interrupted earlier commit (a tab killed between the two stores) is finished here, in the lock, before this tab shows or records anything more
    if (snapshot().ledger.intent) { const x = await commit.mutateLedger(() => ({})); snapshot(); if (!x.ok && host.onResult) host.onResult(x); }
    return r;
  }

  async function clearAll() { const r = await commit.clearAll(); memory = emptyLedger(); memBase.clear(); projections.clear(); return r; }

  // ---- the facade a later receiver calls (app-internal; nothing here is a hosted service) ----
  const failed = (r) => ({ ok: false, code: r.code, message: r.message });
  const threadOf = (id) => (threads() || []).find((t) => t?.id === id) || null;
  const isTemp = (id) => Boolean(threadOf(typeof id === 'object' && id ? id.thread : id)?.temporary);
  const ledgerFor = (ref) => (isTemp(ref) ? memory : snapshot().ledger);

  async function registerParticipant(spec = {}, { guard = null } = {}) {
    const tref = spec.thread ?? null, eref = spec.encounter ?? null;
    if (spec.storedCharacterId != null) {
      const stored = host.getStoredCharacter?.(spec.storedCharacterId);
      if (!stored?.ok) return failed(stored ?? { code: 'character-unavailable', message: 'Saved characters are unavailable.' });
      if (spec.individualId != null && spec.individualId !== stored.individualId) {
        return failed({ code: 'character-identity-conflict', message: 'The participant reference differs from the saved character reference.' });
      }
      spec = { ...spec, kind: 'agent', name: spec.name ?? stored.name, individualId: stored.individualId };
    }
    if (tref && isTemp(tref)) {
      const r = addParticipant(memory, { thread: tref }, spec, now()); return r.ok ? { ok: true, participant: clone(r.participant), existing: Boolean(r.existing), memoryOnly: true } : failed(r);
    }
    if (tref) await commit.request();
    const r = await commit.mutateLedger((l) => { const x = addParticipant(l, eref != null ? { encounter: eref } : { thread: tref }, spec, now()); return x.ok ? { result: x } : { refuse: x.code, message: x.message }; }, { thread: tref, guard });
    return r.ok ? { ok: true, participant: clone(r.result.participant), existing: Boolean(r.result.existing) } : failed(r);
  }
  async function mapHolder({ participant, holder }) {
    const r = await commit.mutateLedger((l) => { const x = mapHolderOp(l, participant, holder); return x.ok ? { result: x } : { refuse: x.code, message: x.message, extra: { participant: x.participant } }; });
    return r.ok ? { ok: true, participant } : { ...failed(r), participant: r.participant };
  }
  const holderOf = ({ thread, encounter, holder }) => resolveHolder(snapshot().ledger, encounter != null ? { encounter } : { thread }, holder);
  async function openEncounter({ id } = {}) {
    const r = await commit.mutateLedger((l) => { const x = openExternalEncounter(l, id, now()); return { result: x }; });
    return r.ok ? { ok: true, encounter: r.result.encounter.id } : failed(r);
  }

  /**
   * Receive one explicitly attributed expression. spec: thread | encounter, speaker (participant id), expression, modality, standing?, text (string, or null when the source supplied none),
   * occurrence { source, id, digest? }, audience?, outcome?, derivedFrom?, corrects?, clock?, transcript (true: also show it in the conversation), role?
   * -> { ok: true, event, duplicate? } | { ok: false, code, message }. Same occurrence + other bytes = refusal 'occurrence-conflict'; nothing is written then.
   */
  // The documented DISPLAY controls: `transcript` is a Boolean request to also show the message in the open chat (never the source's words: those are `text`), `role` names the shown line.
  // Checked before anything live or shared is touched, so a wrong type is a refusal, not a side effect. A request that cannot be honoured is refused, never silently dropped.
  function checkDisplay(spec, tref, temp) {
    const bad = (message) => ({ ok: false, code: 'bad-transcript', message });
    if (spec.transcript !== undefined && typeof spec.transcript !== 'boolean') return bad('`transcript` is a true/false request to show the message in the chat; the source’s own words are `text`. Nothing was recorded.');
    if (spec.role !== undefined && spec.role !== 'user' && spec.role !== 'assistant') return bad('`role` of a shown line is "user" or "assistant". Nothing was recorded.');
    if (spec.transcript === true && !tref) return bad('A message can only be shown in a conversation that is given. Nothing was recorded.');
    if (spec.transcript === true && temp) return bad('Messages received into a temporary chat are kept in memory only and are not drawn into it. Nothing was recorded.');
    return null;
  }
  async function receive(spec = {}, { guard = null } = {}) {
    const tref = spec.thread ?? null;
    const temporary = Boolean(tref && isTemp(tref));
    const display = checkDisplay(spec, tref, temporary); if (display) return display;
    if (guard !== null && (spec.transcript || temporary || typeof guard !== 'function')) {
      return failed({ code: 'authority', message: 'A guarded report needs a durable ledger without a transcript line.' });
    }
    if (tref && isTemp(tref)) {                                                    // temporary: memory only, never stored
      ensureEncounter(memory, tref, now());
      const r = recordEvent(memory, { ...spec, thread: tref, encounter: undefined, message: null, inTranscript: false }, now());
      return r.ok ? { ok: true, event: clone(r.event), duplicate: Boolean(r.duplicate), memoryOnly: true } : failed(r);
    }
    if (spec.transcript && tref) {
      const thread = threadOf(tref); if (!thread) return failed({ code: 'no-such-conversation', message: 'That conversation is not open in this tab.' });
      const snap = snapshot().ledger, sp = snap.participants[spec.speaker];
      const role = spec.role || (sp && sp.kind === 'human' ? 'user' : 'assistant');
      const message = { id: newId(), role, content: spec.text == null ? '' : spec.text, at: now() };
      if (role === 'assistant' && typeof spec.runtime === 'string') message.model = spec.runtime.slice(0, 160);
      thread.messages.push(message); thread.updatedAt = now();
      const shown = () => { try { host.onTranscriptChanged?.(thread); } catch { /* the screen must not stop receiving */ } };
      commit.plan(message.id, tref, { speaker: spec.speaker, expression: spec.expression, modality: spec.modality, standing: spec.standing || 'reported', text: spec.text == null ? null : spec.text, occurrence: spec.occurrence, audience: spec.audience,
        outcome: spec.outcome, sourceOutcome: spec.sourceOutcome, derivedFrom: spec.derivedFrom, corrects: spec.corrects, clock: spec.clock });
      shown();
      const res = await commit.request();
      if (!res.ok) { const i = thread.messages.indexOf(message); if (i >= 0) thread.messages.splice(i, 1); shown(); return failed(res); }
      shown();
      const refused = (res.refused || []).find((x) => x.message === message.id);
      if (refused) return { ok: false, code: refused.code, message: refused.detail || 'Refused.' };
      // a replay of an occurrence already held: decided inside the commit lock BEFORE the line was stored, so nothing was appended; the original receipt comes back
      const dup = (res.duplicates || []).find((x) => x.message === message.id);
      if (dup) return { ok: true, duplicate: true, event: dup.event, messageId: dup.event.message ?? null };
      const ev = Object.values(snapshot().ledger.events).find((e) => e.message === message.id && e.occ.source === spec.occurrence.source && e.occ.id === spec.occurrence.id);
      return ev ? { ok: true, event: clone(ev), messageId: message.id } : { ok: false, code: 'not-recorded', message: 'The message was saved but its record could not be confirmed.' };
    }
    if (tref) await commit.request();
    const r = await commit.mutateLedger((l) => {
      const enc = spec.encounter ? l.encounters[spec.encounter] : null;
      if (spec.encounter && !enc) return { refuse: 'unknown-encounter', message: 'No such encounter.' };
      const x = recordEvent(l, { ...spec, encounter: spec.encounter ?? undefined, thread: tref ?? undefined, message: null, inTranscript: false }, now());
      return x.ok ? { result: x } : { refuse: x.code, message: x.message, extra: { event: x.event } };
    }, { thread: tref, guard });
    return r.ok ? { ok: true, event: clone(r.result.event), duplicate: Boolean(r.result.duplicate) } : failed(r);
  }

  const facade = {
    registerParticipant, mapHolder, resolveHolder: holderOf, openEncounter, receive,
    project: (threadId) => { const t = threadOf(threadId); return t ? Object.fromEntries(project(t)) : {}; },
    // ref: an existing encounter id ('enc:...'), else a thread id; or explicitly { encounter } / { thread } (use these when a thread id could look like an encounter id)
    participants: (ref) => { const l = ledgerFor(ref), eid = encounterRefId(l, ref); return Object.values(l.participants).filter((p) => p.encounter === eid).map(clone); },
    events: (ref) => { const l = ledgerFor(ref), eid = encounterRefId(l, ref); return Object.values(l.events).filter((e) => e.encounter === eid).map(clone); },
    order: (ref) => { const l = ledgerFor(ref); return orderEvents(l, encounterRefId(l, ref)); },
    summary: () => ledgerSummary(snapshot().ledger),
    ledgerState: () => { const s = snapshot(); return { ok: s.ok, code: s.code || null, epoch: s.ledger.epoch }; },
    lastResult: () => commit.lastResult(),
  };
  return { saveThreads, prepare, withPlainVaultSource, withTypedRecordsOff, init, clearAll, markImported: commit.markImported, markBranch: commit.markBranch, unmarkImported: commit.unmarkImported, unmarkBranch: commit.unmarkBranch, attribution, project, facade, commit, store, snapshot };
}
