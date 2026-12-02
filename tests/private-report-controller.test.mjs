import test from 'node:test';
import assert from 'node:assert/strict';
import { createPrivateReportController } from '../chat/encounters/private-report-controller.mjs';

test('a retired approval is invisible to send selection and only explicit replacement can create fresh authority', async () => {
  const roster = [{ id:'speaker', kind:'human' }, { id:'receiver', kind:'agent', individualId:'individual:receiver' }];
  const selected = { thread:'chat', label:'New source', baseUrl:'https://fixture.example/feed/',
    speaker:'speaker', recipient:'receiver', sourceId:'source:fixture', sourceAudience:'participants' };
  const seen = [];
  const controller = createPrivateReportController({
    registry: {
      async read() { return { ok:false, code:'coordination-absent-journal' }; },
      async readRetired() { return { ok:true, feeds:[{ id:'old-feed', secretRef:'secret:old' }] }; },
      async withFeed() { return { ok:false }; },
      async approve() { return { ok:false }; },
      async reapprove(feed) { seen.push(feed); return { ok:true }; }
    },
    encounters: { participants: () => roster },
    currentThread: () => ({ id:'chat' }),
    newId: () => 'new-feed', session: { getItem: () => null }
  });
  assert.deepEqual(await controller.read(), { ok:true, retired:true, feeds:[] });
  assert.equal((await controller.choose('old-feed','receiver')).ok, false);
  assert.equal(controller.selected({id:'chat'}), null);
  assert.equal((await controller.approve(selected)).ok, false);
  assert.equal(seen.length, 0);
  assert.equal((await controller.approve(selected, { token:'fresh-token', replaceRetired:true })).ok, true);
  assert.equal(seen[0].id, 'new-feed');
  assert.deepEqual(seen[0].approval.audience, ['receiver']);
  assert.equal(seen[0].baseUrl, selected.baseUrl);
  assert.ok(!JSON.stringify(seen).includes('fresh-token'));
  assert.equal(controller.resolveSecret('secret:old'), undefined);
  assert.equal(controller.resolveSecret(seen[0].secretRef), 'fresh-token');
});

test('the one-shot route remains across refusals, another chat and reload until acknowledged or explicitly cleared', () => {
  const memory = new Map();
  const session = {
    getItem: key => memory.get(key) ?? null,
    setItem: (key, value) => memory.set(key, value)
  };
  let thread = { id:'chat-a' };
  let sequence = 0;
  const options = {
    registry: {},
    encounters: { participants: () => [{id:'receiver',kind:'agent',individualId:'individual:receiver'}] },
    currentThread: () => thread,
    newId: () => String(++sequence),
    session
  };
  const controller = createPrivateReportController(options);
  assert.equal(controller.chooseRecipient('receiver').ok,true);
  const prior = controller.selected(thread);
  assert.equal(controller.selected(thread).localOnly,true);
  thread = {id:'chat-b'};
  assert.equal(controller.chooseRecipient('receiver').ok,true);
  assert.equal(controller.saveDraft('chat-a','Local-only draft'),true);
  const reloaded = createPrivateReportController(options);
  assert.equal(reloaded.selected({id:'chat-a'}).localOnly,true);
  assert.equal(reloaded.draftFor('chat-a'),'Local-only draft');
  thread = {id:'chat-a'};
  assert.equal(controller.chooseRecipient('receiver').ok,true);
  prior.consume();
  assert.equal(controller.selected(thread).localOnly,true,'old acknowledgement cannot clear newer choice');
  controller.saveDraft(thread.id,'');
  controller.selected(thread).consume();
  assert.equal(controller.selected(thread),null);
  thread = {id:'chat-b'};
  assert.equal(controller.clearSelection().ok,true);
  assert.equal(controller.selected(thread),null);
});
