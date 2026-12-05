// Pure, runtime-neutral half of the thread adapter (T846): format checks, preview, apply and render.
// No node:* import and no Buffer: bytes are Uint8Array, text goes through TextDecoder, so a browser
// page can import it (package entry browser.mjs). Nothing here writes application state.
export const HISTORY = 'plc-history';
export const BACKUP = 'plc-backup';
const CURRENT = {[HISTORY]: 1, [BACKUP]: 2}; // mirrors PLC FILE_FORMATS; older numbers stay readable
const NAME = /^(plc-[a-z-]+)\/(\d+)$/u;
export const SYSTEM = 'plc:selected-thread';
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
const NEWER = label => `This ${label} was made by a newer version of Private Local Chat than this one, so it cannot be read here. Nothing was changed. Update the app and try again.`;

export class ExchangeRefusal extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

// Same order of judgement as PLC: a newer number is refused whole before anything else is looked at.
export function checkedFormat(data, name, label) {
  const notThis = () => new ExchangeRefusal('unknown-format', `This is not a ${label}. Nothing was changed.`);
  const parsed = typeof data?.format === 'string' ? NAME.exec(data.format) : null;
  if (!parsed) {
    if (name === HISTORY && Array.isArray(data)) return {threads: data}; // bare list written by early builds
    throw notThis();
  }
  if (parsed[1] !== name) throw notThis();
  const n = Number(parsed[2]);
  if (n > CURRENT[name]) throw new ExchangeRefusal('newer-format', NEWER(label));
  if (n < 1) throw notThis();
  return data;
}

export const text = value => typeof value === 'string';
export const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const utf8 = new TextDecoder('utf-8');

export function checkThread(thread) {
  if (!plain(thread) || !text(thread.id) || !Array.isArray(thread.messages) ||
      thread.messages.some(m => !plain(m) || !text(m.role) || !text(m.content)) ||
      Object.keys(thread).some(key => FORBIDDEN.has(key))) {
    throw new ExchangeRefusal('invalid-thread', 'A chat in this file is not readable. Nothing was changed.');
  }
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const RESOURCES = {workflow: 'workflows', character: 'characters'};

/**
 * Preview a verified transfer against local state {threads:[], memory:[{text}], presets:[{name}], workflows:[{id,sha256}], characters:[{id,sha256}]}.
 * Each row says what it is, a short summary and the options the recipient may choose.
 * A refusal anywhere refuses the whole transfer; nothing is partly previewed.
 */
export function previewTransfer(opened, local = {}) {
  if (!opened?.ok) throw new ExchangeRefusal('unverified', 'The transfer was not verified.');
  const threads = new Map((local.threads ?? []).map(t => [t.id, t]));
  const memory = new Set((local.memory ?? []).map(i => i.text));
  const presets = new Set((local.presets ?? []).map(p => p.name));
  const resources = {
    workflow: new Map((local.workflows ?? []).map(r => [r.id, r])),
    character: new Map((local.characters ?? []).map(r => [r.id, r])),
  };
  const rows = [];
  for (const item of opened.entries) {
    if (item.bytes === null) {
      rows.push({id: item.id, kind: item.kind, status: 'unavailable', summary: 'withdrawn or by reference', options: ['skip']});
    } else if (item.kind === 'history') {
      const file = checkedFormat(JSON.parse(utf8.decode(item.bytes)), HISTORY, 'chat history file');
      for (const thread of file.threads) {
        checkThread(thread);
        const mine = threads.get(thread.id);
        const status = !mine ? 'new' : same(mine, thread) ? 'identical' : 'differs';
        rows.push({id: item.id, kind: 'history', ref: thread.id, status, thread,
          summary: `${thread.title ?? thread.id}: ${thread.messages.length} messages`,
          options: status === 'new' ? ['add', 'skip'] : status === 'identical' ? ['skip'] : ['skip', 'copy', 'replace']});
      }
    } else if (item.kind === 'memory') {
      const file = checkedFormat(JSON.parse(utf8.decode(item.bytes)), BACKUP, 'backup');
      for (const part of file.memory?.items ?? []) {
        const known = memory.has(part.text);
        rows.push({id: item.id, kind: 'memory', ref: part.text, status: known ? 'identical' : 'new',
          summary: part.text, options: known ? ['skip'] : ['add', 'skip']});
      }
      for (const preset of file.presets ?? []) {
        const known = presets.has(preset.name);
        rows.push({id: item.id, kind: 'preset', ref: preset.name, preset, status: known ? 'differs' : 'new',
          summary: `preset ${preset.name}`, options: known ? ['skip'] : ['add', 'skip']});
      }
    } else if (RESOURCES[item.kind]) {
      const mine = resources[item.kind].get(item.id);
      const status = !mine ? 'new' : mine.sha256 === item.object.sha256 ? 'identical' : 'differs';
      rows.push({id: item.id, kind: item.kind, ref: item.id, status,
        resource: {id: item.id, sha256: item.object.sha256, byteCount: item.object.byteCount, bytes: item.bytes},
        summary: `${item.kind} ${item.id}`,
        options: status === 'new' ? ['add', 'skip'] : status === 'identical' ? ['skip'] : ['skip', 'copy', 'replace']});
    } else {
      rows.push({id: item.id, kind: item.kind, status: 'new', summary: `${item.kind} ${item.id}`, options: ['skip']});
    }
  }
  return {rows};
}

/**
 * Apply the recipient's explicit decisions (row index -> option) to local state. Returns new
 * state; the input is untouched. A missing or unoffered decision refuses the whole apply.
 */
export function applyDecisions(preview, decisions, local = {}, {newId = id => `${id}-copy`} = {}) {
  const state = {threads: [...(local.threads ?? [])], memory: [...(local.memory ?? [])], presets: [...(local.presets ?? [])],
    workflows: [...(local.workflows ?? [])], characters: [...(local.characters ?? [])]};
  preview.rows.forEach((row, index) => {
    if (!row.options.includes(decisions[index])) {
      throw new ExchangeRefusal('decision-required', `Choose one of ${row.options.join(', ')} for "${row.summary}". Nothing was changed.`);
    }
  });
  preview.rows.forEach((row, index) => {
    const choice = decisions[index];
    if (choice === 'skip') return;
    if (row.kind === 'history') {
      if (choice === 'add') state.threads.push(row.thread);
      if (choice === 'copy') state.threads.push({...row.thread, id: newId(row.thread.id)});
      if (choice === 'replace') state.threads = state.threads.map(t => (t.id === row.thread.id ? row.thread : t));
    } else if (row.kind === 'memory') state.memory.push({text: row.ref});
    else if (row.kind === 'preset') state.presets.push(row.preset);
    else if (RESOURCES[row.kind]) {
      const key = RESOURCES[row.kind];
      if (choice === 'add') state[key].push(row.resource);
      if (choice === 'copy') state[key].push({...row.resource, id: newId(row.resource.id)});
      if (choice === 'replace') state[key] = state[key].map(r => (r.id === row.resource.id ? row.resource : r));
    }
  });
  return state;
}

/** What the recipient's chat view shows for a received chat: plain text, no markup interpreted. */
export function renderThread(thread) {
  const lines = [`# ${thread.title ?? thread.id}`];
  for (const m of thread.messages) lines.push(`${m.role}: ${m.content}`);
  return lines.join('\n');
}
