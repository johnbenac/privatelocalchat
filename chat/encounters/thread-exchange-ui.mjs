// Send and receive chosen chats, memory and presets as a sealed file (T846; docs/EXPERIENCE-EXCHANGE.md).
// Sending: the person ticks what to send; the operator process seals it (the page never holds the key).
// Receiving: a sealed file is verified by the operator process, then every row is shown with its own
// choice (add, skip, copy, replace); nothing is written until each row has one and the person applies.
// host: threads(), saveThreads(), renderThreadList(), assistant, download(name, bytes)
import * as exchange from '../../vendor/private-exchange/browser.mjs';
import { app as appStorage } from '../vault/vault-store.mjs';
import { bundleTextFromSource } from '../characters/character-package.mjs';
import { buildHistoryFile } from '../transfer/file-formats.mjs';
import { createBrowserPrivateTransfer } from './private-transfer-browser.mjs';
import { createThreadExchangeReview } from './thread-exchange-review.mjs';
import { withoutRequests } from '../core/request-record.mjs';
// the pinned workflow validator (vendor.lock.json): a received workflow is checked before it is shown or offered as a file
import { readWorkflowResource } from '../../vendor/authored-profiles/workflow-resource/index.mjs';

const CHOICE_WORDS = { add: 'Add it', review: 'Review it', save: 'Save it as a file', skip: 'Skip it', copy: 'Add as a copy', replace: 'Replace mine' };
// a file name from a workflow's title: letters, digits and dashes only
const workflowFileName = title => (String(title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'workflow') + '.workflow.json';
// a store a newer version wrote is held read-only; named by family, so the keys stay named only by their owners
const FAMILY = { memory: /^plc\.memory\./, presets: /^plc\.presets\./ };

// A character travels as its exact package text; its transfer id names that text, never a person or an identity.
const characterIdOf = object => 'plc-character:' + object.sha256.slice(7, 23);
async function savedCharacters(host) {
  const out = [];
  const listed = host.characters?.store.list();
  for (const summary of listed?.ok ? listed.records : []) {
    const got = host.characters.store.get(summary.individualId);
    if (!got.ok) continue;
    let text; try { text = bundleTextFromSource(got.record.source); } catch { continue; }
    const object = await exchange.objectIdentity(new TextEncoder().encode(text));
    out.push({ individualId: summary.individualId, name: summary.name, text, id: characterIdOf(object), sha256: object.sha256 });
  }
  return out;
}

export function createThreadExchangeUi({ el, openAppDialog, host, confirm, fetchImpl = globalThis.fetch }) {
  const remote = createBrowserPrivateTransfer({ fetchImpl });
  const message = (text, role = 'status') => { const p = el('p', null, text); p.setAttribute('role', role); return p; };
  const fail = error => (error?.code === 'transfer-refused' ? 'This file could not be opened here: it is not for this device or it was changed. Nothing was changed.'
    : error?.code === 'transfer-unavailable' || error?.code === 'bridge-unavailable' ? 'The sealed-file helper is not running on this device. Nothing was changed.'
    : error?.message || 'Something went wrong. Nothing was changed.');

  let heldCharacters = [];
  const localState = () => ({
    threads: host.threads().map(withoutRequests), memory: host.assistant.memory?.items ?? [], presets: host.assistant.customPresets ?? [],
    characters: heldCharacters.map(c => ({ id: c.id, sha256: c.sha256 })),
  });
  const writers = (queue = []) => ({
    // a character is never saved here: it waits for the person's own review (Save there is the decision)
    characters: { add: ({ id, text }) => { queue.push({ id, text }); } },
    // a workflow is not kept in the app: its exact checked bytes are offered as a file
    workflows: { add: ({ title, bytes }) => { host.download(workflowFileName(title), bytes); } },
    threads: {
      add: thread => { host.threads().push(thread); },
      replace: thread => { const list = host.threads(); const i = list.findIndex(t => t.id === thread.id); if (i >= 0) list[i] = thread; },
    },
    memory: { add: ({ text }) => { host.assistant.addMemory(text); } },
    presets: { async add(preset) {
      const done = await host.assistant.restorePresets([preset]);
      if (!done.ok) throw Object.assign(new Error('A preset could not be saved. Nothing more was changed.'), { code: 'write-failed' });
    } },
  });

  function receive() {
    const content = el('div');
    const status = message('Choose a sealed file to look at. Nothing is added until you say so.');
    const list = el('div');
    const file = el('input'); file.type = 'file'; file.setAttribute('aria-label', 'Sealed file of chats and items');
    const applyButton = el('button', 'primary', 'Apply my choices'); applyButton.type = 'button'; applyButton.hidden = true;
    content.append(status, file, list, applyButton);
    let review = null;
    const selects = [];
    const say = (text) => { status.textContent = text; };

    const queue = [];          // received characters waiting for the person's own review
    let operationId = null, fromEndpoint = false;
    const reset = () => { list.replaceChildren(); applyButton.hidden = true; selects.length = 0; review = null; queue.length = 0; operationId = null; };

    // one listing (a sealed file, or an operation held at the private endpoint) into the row-by-row review
    async function load(listing) {
      heldCharacters = await savedCharacters(host);
      const entries = [];
      for (const item of listing.items.filter(i => i.exchange)) {
        const bytes = await remote.read({ operationId: listing.operationId, id: item.id });
        const object = await exchange.objectIdentity(bytes);
        if (object.sha256 !== item.sha256) throw Object.assign(new Error('The file does not match what was checked. Nothing was changed.'), { code: 'digest-mismatch' });
        entries.push({ id: item.id, kind: item.kind, bytes, object });
      }
      review = createThreadExchangeReview({
        adapter: exchange, local: localState, writers: writers(queue), newId: () => 'recv-' + Date.now().toString(36) + '-' + Math.random().toString(16).slice(2, 8),
        heldReadOnly: store => appStorage.blocked.some(k => (store === 'threads' ? k === host.THREAD_KEY : FAMILY[store]?.test(k))),
        readWorkflow: readWorkflowResource,
        confirmReplace: names => confirm('Replace what you have?', 'These will be overwritten with the received version: ' + names.join('; ') + '.', 'Replace', { danger: true }),
      });
      const rows = review.open({ ok: true, entries });
      operationId = listing.operationId;
      if (!rows.length) { say('There is nothing in this file to add.'); return; }
      say('Choose what to do with each item. Nothing changes until you press Apply my choices.');
      for (const row of rows) {
        const wrap = el('div', 'list-row');
        wrap.append(el('span', null, `${row.summary} (${row.status})`));
        if (row.kind === 'history') {
          const show = el('button', 'secondary', 'Show chat'); show.type = 'button';
          show.addEventListener('click', () => openAppDialog({ title: 'Received chat', content: el('pre', null, review.render(row.index)), actions: [{ label: 'Close', primary: true }] }));
          wrap.append(show);
        }
        if (row.kind === 'workflow' && row.options.includes('add')) {
          const show = el('button', 'secondary', 'Show workflow'); show.type = 'button';
          show.addEventListener('click', () => openAppDialog({ title: 'Received workflow', content: el('pre', null, review.describe(row.index)), actions: [{ label: 'Close', primary: true }] }));
          wrap.append(show);
        }
        const select = el('select'); select.setAttribute('aria-label', 'What to do with ' + row.summary);
        select.append(new Option('Choose…', ''));
        for (const option of row.options) select.append(new Option(row.kind === 'character' && option === 'add' ? CHOICE_WORDS.review : row.kind === 'workflow' && option === 'add' ? CHOICE_WORDS.save : CHOICE_WORDS[option] || option, option));
        select.addEventListener('change', () => { if (select.value) review.decide(row.index, select.value); });
        selects.push(select); wrap.append(select); list.append(wrap);
      }
      applyButton.hidden = false;
    }

    file.addEventListener('change', async () => {
      const chosen = file.files?.[0];
      reset(); fromEndpoint = false;
      if (!chosen) return;
      try { await load(await remote.importFile(new Uint8Array(await chosen.arrayBuffer()))); }
      catch (error) { say(fail(error)); }
    });

    // items that arrived at the operator's private endpoint wait in the bridge; they are reviewed exactly like a file
    const endpointButton = el('button', 'secondary', 'Check the private endpoint'); endpointButton.type = 'button';
    endpointButton.addEventListener('click', async () => {
      reset(); fromEndpoint = true;
      try {
        const { operations } = await remote.inbox();
        const held = operations.find(op => op.items.some(i => i.exchange));
        if (!held) { say('Nothing has arrived at the private endpoint.'); return; }
        await load(held);
      } catch (error) { say(fail(error)); }
    });
    content.insertBefore(endpointButton, list);

    applyButton.addEventListener('click', async () => {
      try {
        const out = await review.apply();
        if (out.again) { say('Already applied. Nothing more was changed.'); return; }
        const saved = out.added + out.copied + out.replaced ? await host.saveThreads?.() : true;
        host.renderThreadList?.();
        applyButton.hidden = true; selects.forEach(s => { s.disabled = true; });
        if (saved === false) { say('The chats were added on screen but this browser could not save them. Export your chats now so nothing is lost.'); return; }
        if (fromEndpoint && operationId) await remote.discard({ operationId }).catch(() => {});
        say(`Done: ${out.added} added, ${out.copied} added as copies, ${out.replaced} replaced, ${out.skipped} skipped.` + (out.files ? ` ${out.files} saved as ${out.files === 1 ? 'a file' : 'files'}.` : '') +
          (queue.length ? ` ${queue.length} to review below: nothing is saved until you press Save in the review.` : ''));
        for (const waiting of queue) {
          const open = el('button', 'secondary', 'Review received character ' + waiting.id.slice(-8)); open.type = 'button';
          open.addEventListener('click', () => { void host.characters.review(waiting.text); });
          list.append(open);
        }
      } catch (error) { say(fail(error)); }
    });
    openAppDialog({ title: 'Receive chats and items', content, actions: [{ label: 'Close', primary: true }] });
  }

  async function send() {
    const content = el('div');
    const status = message('Tick what to send. It is sealed for the one person your sealed-file helper is set up for.');
    const chats = host.threads().filter(t => !t.temporary && !t.deletedAt);
    const items = host.assistant.memory?.items ?? [];
    const presets = host.assistant.customPresets ?? [];
    const characters = await savedCharacters(host);
    const boxes = [];
    const box = (label, kind, value) => {
      const row = el('label', 'list-row'); const input = el('input'); input.type = 'checkbox'; input.setAttribute('aria-label', label);
      row.append(input, el('span', null, label)); content.append(row); boxes.push({ input, kind, value });
    };
    content.append(status);
    if (!chats.length && !items.length && !presets.length && !characters.length) status.textContent = 'There is nothing to send yet.';
    chats.forEach(t => box('Chat: ' + (t.title || t.id), 'chat', t.id));
    items.forEach((m, i) => box('Memory: ' + m.text, 'memory', i));
    presets.forEach(p => box('Preset: ' + p.name, 'preset', p.name));
    characters.forEach(c => box('Character: ' + c.name, 'character', c));
    const choose = async () => {
      const picked = kind => boxes.filter(b => b.kind === kind && b.input.checked).map(b => b.value);
      const choice = { threadIds: picked('chat'), memory: picked('memory'), presets: picked('preset'),
        resources: picked('character').map(c => ({ kind: 'character', id: c.id, text: c.text })) };
      if (!choice.threadIds.length && !choice.memory.length && !choice.presets.length && !choice.resources.length) { status.textContent = 'Tick at least one item first.'; return null; }
      const live = host.threads().filter(t => !t.temporary).map(withoutRequests);
      choice.history = buildHistoryFile(live, { app: window.APP_BUILD });
      choice.backup = { format: 'plc-backup/1', memory: { items: items.map(m => ({ text: m.text })) }, presets: presets.map(p => ({ name: p.name, prompt: p.prompt })) };
      choice.app = window.APP_BUILD ?? null;
      return new TextEncoder().encode(JSON.stringify(choice));
    };
    const make = el('button', 'primary', 'Make sealed file'); make.type = 'button';
    make.addEventListener('click', async () => {
      try {
        const body = await choose(); if (!body) return;
        const packet = await remote.prepare(body);
        host.download('private-local-chat-selected.sealed', packet);
        status.textContent = 'The sealed file was saved. Only the person it was made for can open it.';
      } catch (error) { status.textContent = fail(error); }
    });
    content.append(make);
    // a private endpoint the operator configured: offered only when the helper says there is one
    const profile = await remote.profile().catch(() => null);
    if (profile?.directSend) {
      const direct = el('button', 'secondary', 'Send to the private endpoint'); direct.type = 'button';
      direct.addEventListener('click', async () => {
        try {
          const body = await choose(); if (!body) return;
          await remote.send(body);
          status.textContent = 'Sent to the private endpoint. Only the person it was made for can open it.';
        } catch (error) { status.textContent = error?.code === 'send-failed' ? 'The private endpoint did not take it. Nothing was lost; you can make a sealed file instead.' : fail(error); }
      });
      content.append(direct);
    }
    openAppDialog({ title: 'Send chats and items', content, actions: [{ label: 'Close', primary: true }] });
  }

  return Object.freeze({ receive, send });
}
