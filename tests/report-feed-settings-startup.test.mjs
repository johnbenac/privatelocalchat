// The report feed settings view must not read the registry when it is built. The shell builds every settings section once at page
// start, and a read takes the shared vault writer gate (plc-vault-writer) in the same tab, which made a person's first
// "turn encryption on" queue behind it (T1768). The shell's `shell-refresh` (Data controls shown) is the one trigger.
// SCOPE: the view with a fake element factory; the real-browser proof is tests/e2e/vault-feed-startup-lock.e2e.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createReportFeedSettingsView } from '../chat/encounters/report-feed-settings-ui.mjs';

const REPEATS = Number(process.env.PLC_CONC_REPEATS || 20) || 20;
const fake = () => {
  const node = new Proxy(function () {}, {
    get: (_t, key) => key === Symbol.toPrimitive ? () => '' : key === 'ownerDocument' ? { activeElement: null } : key === 'contains' ? () => false
      : key === 'value' ? '' : key === 'children' ? [] : (typeof key === 'string' ? () => node : undefined),
    set: () => true, apply: () => node,
  });
  return node;
};
const view = (api) => createReportFeedSettingsView({ h: () => fake(), row: () => fake(), card: () => fake(), btn: () => fake(), api, allowToken: true });

test('building the view takes no registry read; refresh() does, once per call', async () => {
  for (let round = 0; round < REPEATS; round++) {
    let reads = 0, people = 0;
    const api = { read: async () => { reads++; return { ok: true, feeds: [] }; }, participants: () => { people++; return { thread: null, participants: [] }; } };
    const built = view(api);
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual([reads, people], [0, 0], 'building must not read the registry (round ' + round + ')');
    await built.refresh();
    assert.equal(reads, 1, 'refresh() reads once');
  }
});
