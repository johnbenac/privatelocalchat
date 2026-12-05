// A test double for the T846 selected-thread adapter's documented contract (Platform main 38da1d1:
// previewTransfer / applyDecisions / renderThread). It is NOT the adapter and is never shipped:
// the real one is used only once Platform publishes it as a pinned package.
export class DoubleRefusal extends Error { constructor(code, message) { super(message); this.code = code; } }
export const adapterDouble = {
  previewTransfer(opened, local = {}) {
    const threads = new Map((local.threads ?? []).map(t => [t.id, t]));
    const rows = [];
    for (const item of opened.entries) {
      const file = item.file;
      if (/^plc-history\/(\d+)$/.test(file.format) && Number(file.format.split('/')[1]) > 1) {
        throw new DoubleRefusal('newer-format', 'This chat history file was made by a newer version.');
      }
      for (const thread of file.threads ?? []) {
        const mine = threads.get(thread.id);
        const status = !mine ? 'new' : JSON.stringify(mine) === JSON.stringify(thread) ? 'identical' : 'differs';
        rows.push({ id: item.id, kind: 'history', ref: thread.id, status, thread, summary: `${thread.title}: ${thread.messages.length} messages`,
          options: status === 'new' ? ['add', 'skip'] : status === 'identical' ? ['skip'] : ['skip', 'copy', 'replace'] });
      }
      for (const part of file.memory?.items ?? []) {
        const known = (local.memory ?? []).some(m => m.text === part.text);
        rows.push({ id: item.id, kind: 'memory', ref: part.text, status: known ? 'identical' : 'new', summary: part.text, options: known ? ['skip'] : ['add', 'skip'] });
      }
      for (const preset of file.presets ?? []) {
        const known = (local.presets ?? []).some(p => p.name === preset.name);
        rows.push({ id: item.id, kind: 'preset', ref: preset.name, preset, status: known ? 'differs' : 'new', summary: `preset ${preset.name}`, options: known ? ['skip'] : ['add', 'skip'] });
      }
    }
    return { rows };
  },
  applyDecisions(preview, decisions) {
    preview.rows.forEach((row, i) => {
      if (!row.options.includes(decisions[i])) throw new DoubleRefusal('decision-required', 'Choose an option for every row.');
    });
  },
  renderThread: thread => [`# ${thread.title}`, ...thread.messages.map(m => `${m.role}: ${m.content}`)].join('\n'),
};
