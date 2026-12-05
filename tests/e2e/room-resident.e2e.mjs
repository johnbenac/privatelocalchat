// The room resident (T2088, docs/ROOM-RESIDENT.md) in a real browser: the direct private room (docs/PRIVATE-ROOM.md) with a named operator (the invitation issuer), a named human and a second named
// human, and the Sonalon resident as an AI individual beside a model agent. The resident is a SCRIPTED FAKE HOST (tests/helpers/mind-fake-host.mjs) behind the room resident endpoint: the evidence
// is plumbing and attribution, never a natural reply (the real-host leg is scripts/room-resident-real-host-check.mjs). Visible controls only.
//   node scripts/e2e.mjs room-resident        (E2E_PORT_OFFSET is not needed: every port is chosen by the system)
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { sendRoomText, withPrivateRoomBrowser } from '../helpers/private-room-browser.mjs';
import { startFakeHost } from '../helpers/mind-fake-host.mjs';
import { startResidentTurnEndpoint } from '../../scripts/room-resident/turn-endpoint.mjs';

process.env.PLC_ROOM_TEST_PROFILES ||= '/media/Atelier/t2088-profiles';
process.env.PLC_ROOM_TEST_SCRATCH ||= '/media/Atelier/t2088-scratch';
const ok = (m) => console.log('PASS', m);
const ENC = 'enc:room-e2e';
const host = await startFakeHost({ origin: 'http://127.0.0.1:1' });
const endpoint = await startResidentTurnEndpoint({ id: 'ada-resident', label: 'Ada', resident: { individualId: 'individual:fake-1' }, encounter: ENC,
  participant: { id: 'p:room-e2e', name: 'Room' }, address: host.address, replyWaitMs: 8000, pollMs: 100 });
const modelCalls = [];
const model = createServer(async (req, res) => {   // the default path: an ordinary model agent, untouched
  const chunks = []; for await (const c of req) chunks.push(c);
  modelCalls.push(JSON.parse(Buffer.concat(chunks)));
  res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ text: 'The model agent answers.' }));
}).listen(0, '127.0.0.1');
await once(model, 'listening');
const agents = [
  { id: 'model-agent', label: 'Model Agent', endpoint: `http://127.0.0.1:${model.address().port}/v1/turn`, instructions: 'Answer briefly.' },
  { id: 'ada-resident', label: 'Ada', endpoint: endpoint.url, instructions: '' },
];
const agentLines = (page) => page.locator('#events [data-speaker="ada-resident"]').allInnerTexts();
const answerWhenReceived = async (text, words, options) => {   // the scripted host speaks once the message is in
  const end = Date.now() + 20000;
  while (Date.now() < end) { const m = host.received.find((x) => x.words.endsWith(text)); if (m) return host.say(m.id, words, options); await sleep(50); }
  throw new Error('the host never received ' + text);
};
try {
  await withPrivateRoomBrowser({ agents }, async ({ room, joinHuman }) => {
    const river = await joinHuman('River');   // the named human
    const ash = await joinHuman('Ash');       // a second named human
    assert.notEqual(river.id, ash.id);
    for (const { page } of [river, ash]) {
      const names = await page.locator('#agent option').allInnerTexts();
      assert.ok(names.includes('Ada') && names.includes('Model Agent'), 'the resident is offered as an AI individual beside the model agent: ' + names);
    }
    ok('the room offers Ada (the resident) and the model agent');

    // ---- the default path is untouched ------------------------------------------------------------------------------------------------------------------------------------
    await sendRoomText(river.page, 'Hello model', 'model-agent');
    await ash.page.locator('#events [data-speaker="model-agent"]').getByText('The model agent answers.').waitFor();
    assert.equal(modelCalls.length, 1);
    assert.equal(host.received.length, 0, 'a model turn never reaches the resident host');
    ok('the model agent still answers and the resident host is not asked');

    // ---- a public, attributed reply, once, for both humans -----------------------------------------------------------------------------------------------------------------
    const occ = answerWhenReceived('Is anyone there, Ada?', 'I am here, River.', { occId: 'occ-e2e-1' });
    await sendRoomText(river.page, 'Is anyone there, Ada?', 'ada-resident');
    await occ;
    for (const { page } of [river, ash]) await page.locator('#events [data-speaker="ada-resident"]').getByText('I am here, River.').waitFor({ timeout: 20000 });
    const mine = host.received.at(-1);
    assert.equal(mine.to.individualId, 'individual:fake-1', 'addressed to the configured resident id, not to the person');
    assert.equal(mine.words, 'River: Is anyone there, Ada?');
    assert.equal(mine.from.participant.id, 'p:room-e2e', 'the room speaks as the configured participant');
    await sleep(1500);   // polls and room refreshes pass: still once
    const [a, b] = [await agentLines(river.page), await agentLines(ash.page)];
    assert.deepEqual(a, b, 'the second human sees the same reply with the same attribution');
    assert.equal(a.length, 1, 'one reply, once');
    assert.match(a[0], /^Ada \(agent\)\nI am here, River\.$/);
    assert.equal(host.received.filter((m) => m.words.endsWith('Is anyone there, Ada?')).length, 1);
    ok('a public reply attributed to Ada, shown once to both humans');

    // ---- the resident cannot be reached: the room goes on ------------------------------------------------------------------------------------------------------------------
    host.setMode('unavailable');
    await sendRoomText(river.page, 'Are you still there, Ada?', 'ada-resident');
    await river.page.getByText('Original send: uncertain.', { exact: false }).waitFor({ timeout: 30000 });
    assert.equal((await agentLines(ash.page)).length, 1, 'nothing was made up for her');
    await sendRoomText(ash.page, 'River, can you hear me?');
    await river.page.locator('#events').getByText('River, can you hear me?').waitFor();
    host.setMode('ok');
    ok('resident unreachable: no reply is made up, the humans keep talking');
  });
} finally {
  await endpoint.close(); await host.close(); await new Promise((r) => model.close(r));
}
console.log('room-resident: all checks passed');
