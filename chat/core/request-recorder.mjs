// Writes the records of "What was sent" (the record itself: request-record.mjs) and says them in words. Pure: no storage, no page.
//
// The host opens a record before the save that comes before sending, so a page that closes mid-request leaves "unknown" behind, not nothing. The request function then
// reports each POST and the status of its response. It only watches: it cannot stop, change or repeat a request.
import { contextMessages, newId } from '../threads.mjs';
import { normalizeRequests } from './request-record.mjs';

const filled = v => typeof v === 'string' && Boolean(v.trim());
const above = counts => Object.fromEntries(Object.entries(counts).filter(([, n]) => n > 0));

/** Counts by kind of what a composed request holds. `declared`: what the parts of the context said about themselves ({ memory, instructions }). */
export function countData(request) {
  try { return count(request); } catch (error) { console.warn('What was sent could not be counted:', error?.name); return {}; } // counting never stops a message
}
function count({ messages, view, options = {}, declared = {} }) {
  const seen = contextMessages(view), texts = options.attachmentText ?? {};
  const attached = new Set(seen.filter(m => m.role === 'user').flatMap(m => m.attachments ?? []).map(a => a.id));
  // a whole file goes with the message it is attached to, so it counts only while that message does; an excerpt (it has a number) always goes
  const documents = new Set((options.sources ?? []).filter(s => s.n != null || !Object.hasOwn(texts, s.docId) || attached.has(s.docId)).map(s => s.docId));
  return above({
    messages: messages.filter(m => m.role !== 'system').length,
    documents: documents.size,
    pictures: messages.reduce((n, m) => n + (m.images?.length ?? 0), 0),
    memory: declared.memory ?? 0,
    instructions: (declared.instructions ?? 0) + (filled(view.systemPrompt) ? 1 : 0) + seen.filter(m => m.role === 'system' && filled(m.content)).length,
    summaries: filled(view.summary?.text) ? 1 : 0,
    reports: declared.reports ?? 0
  });
}

/** The same counts for a request composed for one receiving individual (chat/context/composer.mjs): every item it let through names its kind. */
export function declaredByItems(items) {
  const count = (...kinds) => items.filter(i => kinds.includes(i.kind)).length;
  return { memory: items.reduce((n, i) => n + (i.kind === 'memory' ? i.provenance?.items ?? 1 : 0), 0), instructions: count('preferences', 'design', 'lore'), reports: count('report', 'event') };
}

const originOf = (url, base) => { if (!url) return null; try { return new URL(url, base).origin; } catch { return null; } };

/**
 * Records the requests of one action on `message` (the prompt). `endpoint` gives only its origin; `key` is used only to keep it out of the record.
 * `changed(again)` is called after a change that is worth saving; `again` is true when a second request goes out.
 */
export function createRequestRecorder(message, { kind = 'chat', endpoint, base, model, key, data = {}, changed = () => {}, now = Date.now }) {
  const about = { kind, ...(typeof model === 'string' && !(key && model.includes(key)) ? { model } : {}) };
  let counts = data, waiting = null, posts = 0;
  const write = list => { const kept = normalizeRequests(list); if (kept.length) message.requests = kept; else delete message.requests; };
  const add = origin => { const id = newId(); write([...(message.requests ?? []), { id, ...about, origin, at: now(), data: above(counts), state: 'unknown' }]); return id; };
  const set = (id, change) => write((message.requests ?? []).map(r => (r.id === id ? { ...r, ...change } : r)));
  // Recording must never stop a message: whatever goes wrong here is noted by its kind only, and the request goes on without a record.
  const safely = (run, otherwise) => (...args) => { try { return run(...args); } catch (error) { console.warn('What was sent could not be recorded:', error?.name); return otherwise; } };
  return {
    /** Before the save that precedes sending. */
    open: safely(() => { waiting = add(originOf(endpoint, base)); }),
    count(next) { counts = next; },
    /** A POST goes out now -> the function to call with the status of its response. */
    post: safely(({ url, pictures }) => {
      if (pictures !== undefined) counts = { ...counts, pictures };
      const origin = originOf(url, base);
      let id = waiting; waiting = null;
      if (message.requests?.some(r => r.id === id)) set(id, { origin, at: now(), data: above(counts) }); else id = add(origin);
      if (++posts > 1) changed(true);
      return safely(status => { set(id, { state: 'acknowledged', status }); changed(false); });
    }, () => {}),
    /** The action ended: a record whose request never went out is taken back. */
    close: safely(() => { if (waiting) { const id = waiting; waiting = null; write((message.requests ?? []).filter(r => r.id !== id)); } })
  };
}

// ---- the words ----------------------------------------------------------------------------------------------------------------------------------
const NAMES = { messages: ['message', 'messages'], documents: ['document', 'documents'], pictures: ['picture', 'pictures'], memory: ['remembered item', 'remembered items'],
  instructions: ['instruction', 'instructions'], summaries: ['summary of earlier messages', 'summaries of earlier messages'], reports: ['report', 'reports'] };

export const REQUEST_NOTE = 'Only this is kept: no text, no key and no full address.';

function outcome(r) {
  if (r.state === 'acknowledged') return 'The receiver answered' + (r.status ? ' with status ' + r.status : '') + (r.status >= 400 ? ', which is an error.' : '.');
  if (r.state === 'unknown') return 'Unknown. No answer reached this app, so it cannot tell whether the request arrived.';
  return 'Recorded by another version of this app as \u201c' + r.state + '\u201d.';
}

/** One record as [label, value] lines, plain text. */
export function requestLines(r) {
  const data = Object.entries(r.data ?? {}).map(([kind, n]) => n + ' ' + (NAMES[kind]?.[n === 1 ? 0 : 1] ?? kind));
  return [['Receiver', r.origin], ...(r.model ? [['Model', r.model]] : []), ['Time', new Date(r.at).toLocaleString()],
    [r.kind === 'picture' ? 'For a picture' : 'Included', data.join(', ') || 'Not recorded'], ['Outcome', outcome(r)],
    ...(r.copied ? [['Copied', 'This request was made in the chat this one was copied from.']] : [])];
}
