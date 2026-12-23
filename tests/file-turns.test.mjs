import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createFileTurns } from '../chat/models/file-turns.mjs';
const tick = () => new Promise(done => setImmediate(done));
test('what the person presses waits for a look at the files and is not refused', async () => {
  let busy = 'inspect', ran = 0; const turns = createFileTurns({ busy: () => busy, pause: tick });
  const pressed = turns.forPerson(() => { assert.equal(busy, null); return ++ran; });
  await tick(); assert.equal(ran, 0); busy = null; assert.equal(await pressed, 1);
});
test('the next look waits until the person is done, also after an error', async () => {
  let busy = null, looked = false, finish; const turns = createFileTurns({ busy: () => busy, pause: tick });
  const pressed = turns.forPerson(() => new Promise((_, fail) => { finish = fail; })); await tick();
  const look = turns.look(() => { looked = true; }); for (let i = 0; i < 5; i++) await tick(); assert.equal(looked, false);
  finish(new Error('refused')); await assert.rejects(pressed, /refused/); await look; assert.equal(looked, true);
});
test('a real transfer is not waited for: the action itself says so', async () => {
  const turns = createFileTurns({ busy: () => 'install', pause: () => assert.fail('it waited') });
  await assert.rejects(turns.forPerson(() => { throw new Error('Finish the transfer first.'); }), /Finish the transfer/);
});
test('it does not wait for ever', async () => {
  let pauses = 0; const turns = createFileTurns({ busy: () => 'inspect', pause: async () => { pauses++; }, limitMs: 1000 });
  assert.equal(await turns.forPerson(() => 'ran'), 'ran'); assert.equal(pauses, 10);
});
test('many looks and many presses at once: one at a time, all done', async () => {
  let busy = null, done = 0; const turns = createFileTurns({ busy: () => busy, pause: tick });
  const use = async kind => { assert.equal(busy, null, `${kind} while ${busy}`); busy = kind; await tick(); await tick(); busy = null; done++; };
  const looks = (async () => { for (let i = 0; i < 20; i++) { await turns.look(() => use('inspect')); } })();
  const presses = (async () => { for (let i = 0; i < 20; i++) { await turns.forPerson(() => use('install')); await tick(); } })();
  await Promise.all([looks, presses]); assert.equal(done, 40);
});
test('the page uses it for both ways to bring a file, and for the look when Settings opens', () => {
  const page = readFileSync(new URL('../local-models.js', import.meta.url), 'utf8');
  assert.match(page, /installSourceFiles\(\) \{\s*await initFinished;\s*return fileTurns\.forPerson/); assert.match(page, /async function withPrivateModelWrite\(run\) \{[\s\S]{0,300}fileTurns\.forPerson/); assert.match(page, /withPrivateModelWrite\([\s\S]*withPrivateModelWrite\(/); assert.match(page, /async inspectUnchecked\(\)[^\n]*await fileTurns\.look\(/);
});
test('no look at the files of a named model goes round the rule', () => {
  const page = readFileSync(new URL('../local-models.js', import.meta.url), 'utf8');
  const looks = page.match(/host\.inspect\(\w+\)/g) ?? [], ruled = page.match(/fileTurns\.look\(\(\)=>host\.inspect\(\w+\)\)/g) ?? [];
  assert.ok(looks.length >= 4); assert.equal(ruled.length, looks.length);
});
