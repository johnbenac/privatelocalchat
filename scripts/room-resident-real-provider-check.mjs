// OPTIONAL, not part of npm test (T2088, docs/ROOM-RESIDENT.md): the room resident adapter against a REAL Sonalon scratch host with a REAL provider.
// Opt in with PLC_REAL_RESIDENT=<json>: { address, tokenEnv, individualId, encounter, participantId, replyWaitMs? }. The bearer is read from the environment
// variable NAMED by tokenEnv (set it in the process, e.g. `set -a; . file; set +a`); it is never printed. Sends at most 3 real messages:
//   1. node leg: one cause through the adapter -> her reply once; the same cause again -> same id, no second reply (adapter memory) ;
//      a fresh adapter that remembers nothing sends the same id again -> the host deduplicates, no second reply
//   2. browser leg: the direct private room, operator + two named humans, one message -> one public reply attributed to Ada, the same for both humans
// Prints ids, statuses and lengths; the reply text only as its first 40 characters. A natural reply cannot be scripted: the check asserts shape and attribution, not words.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { createResidentAgent, messageIdFor } from './room-resident/resident.mjs';
import { startResidentTurnEndpoint } from './room-resident/turn-endpoint.mjs';

if (!process.env.PLC_REAL_RESIDENT) { console.log('SKIP real provider witness: set PLC_REAL_RESIDENT (see the header)'); process.exit(0); }
const o = JSON.parse(process.env.PLC_REAL_RESIDENT);
const config = { id: 'ada-resident', label: 'Ada', resident: { individualId: o.individualId }, encounter: o.encounter, participant: { id: o.participantId, name: 'Room' },
  address: o.address, tokenEnv: o.tokenEnv, replyWaitMs: o.replyWaitMs ?? 70000, pollMs: 500 };
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(ok ? 'PASS' : 'FAIL', name, detail ? '(' + detail + ')' : ''); };
const head = (t) => JSON.stringify(String(t).slice(0, 40));
let sent = 0;
const uniq = Date.now().toString(36);
try {
  assert.ok(process.env[o.tokenEnv], 'the bearer variable named by tokenEnv is not set');
  const agent = createResidentAgent(config);
  const cause = 'real-provider-' + uniq + '-a';
  const id = messageIdFor(cause, o.encounter);
  console.log('NODE message id', id); sent++;
  const t0 = Date.now();
  const first = await agent.reply({ text: 'River: Ada, can you hear me? Answer in one short sentence.', cause });
  check('node: the real resident answered', Boolean(first.text) && first.status === 'completed', 'status ' + first.status + ', ' + first.text.length + ' chars, ' + (Date.now() - t0) + ' ms, starts ' + head(first.text) + ', occ ' + first.occ?.id);
  const again = await agent.reply({ text: 'River: Ada, can you hear me? Answer in one short sentence.', cause });
  check('node: the same cause again is the same message and the same single reply', again.text === first.text && again.occ.id === first.occ.id);
  const fresh = createResidentAgent(config); sent++;
  const resent = await fresh.reply({ text: 'River: Ada, can you hear me? Answer in one short sentence.', cause });
  check('node: an adapter that remembers nothing sends the same id; the host answers with the one original reply', resent.text === first.text && resent.occ.id === first.occ.id, 'occ ' + resent.occ?.id);
  fresh.close(); agent.close();

  process.env.PLC_ROOM_TEST_PROFILES ||= '/media/Atelier/t2088-profiles';
  process.env.PLC_ROOM_TEST_SCRATCH ||= '/media/Atelier/t2088-scratch';
  const { sendRoomText, withPrivateRoomBrowser } = await import('../tests/helpers/private-room-browser.mjs');
  const endpoint = await startResidentTurnEndpoint(config);
  try {
    await withPrivateRoomBrowser({ agents: [{ id: 'ada-resident', label: 'Ada', endpoint: endpoint.url, instructions: '' }] }, async ({ joinHuman }) => {
      const river = await joinHuman('River'), ash = await joinHuman('Ash');
      sent++;
      await sendRoomText(river.page, 'Ada, what do you see on your bench? One short sentence please.', 'ada-resident');
      const lines = [];
      for (const { page } of [river, ash]) {
        await page.locator('#events [data-speaker="ada-resident"]').first().waitFor({ timeout: 90000 });
        lines.push(await page.locator('#events [data-speaker="ada-resident"]').allInnerTexts());
      }
      await sleep(3000);
      const counts = [await river.page.locator('#events [data-speaker="ada-resident"]').count(), await ash.page.locator('#events [data-speaker="ada-resident"]').count()];
      const [a, b] = [await river.page.locator('#events [data-speaker="ada-resident"]').allInnerTexts(), await ash.page.locator('#events [data-speaker="ada-resident"]').allInnerTexts()];
      check('room: one public reply, attributed to Ada (agent), the same text for both named humans', counts[0] === 1 && counts[1] === 1 && a[0] === b[0] && /^Ada \(agent\)\n\S/.test(a[0]), 'counts ' + counts + ', ' + (a[0] ?? '').length + ' chars, starts ' + head((a[0] ?? '').replace(/^Ada \(agent\)\n/, '')));
      const turn = [{ role: 'user', content: 'River: Ada, what do you see on your bench? One short sentence please.' }];
      console.log('ROOM message id', messageIdFor(createHash('sha256').update(JSON.stringify(turn)).digest('hex'), o.encounter), '(derived from the room turn; may differ if the room adds context)');
    });
  } finally { await endpoint.close(); }
} catch (error) {
  check('the run completed', false, String(error?.stack || error).replace(/Bearer\s+\S+/g, 'Bearer ***').slice(0, 600));
}
console.log('REAL MESSAGES SENT (upper bound)', sent);
const ok = results.length > 0 && results.every(Boolean);
console.log(ok ? 'room-resident real provider: all checks passed' : 'room-resident real provider: FAILED');
process.exit(ok ? 0 : 1);
