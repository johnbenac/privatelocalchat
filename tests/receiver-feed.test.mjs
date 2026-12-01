import test from 'node:test';
import assert from 'node:assert/strict';
import { createReceiverFeed } from '../chat/encounters/receiver-feed.mjs';

const thread = { id: 'selected-thread' };
const receiver = 'participant:allowed';

function fixture(poll) {
  let revision = 1;
  let revoked = false;
  let polls = 0;
  const feed = { approval: {
    thread: thread.id, audience: [receiver], speaker: 'participant:speaker',
    sourceId: 'source:feed', policyId: 'selected-report',
    policyRevision: 1, kind: 'report', sourceAudience: 'participants'
  } };
  const registry = {
    async withFeed(id, action, { expectedRevision = revision } = {}) {
      if (revoked || id !== 'private-feed' || expectedRevision !== revision) return { ok: false };
      return { ok: true, value: await action(feed, { revision, guard: () => !revoked }) };
    }
  };
  const adapter = createReceiverFeed({
    registry, openFeed: () => ({ poll: () => { polls += 1; return poll(); } }),
    encounters: { participants: () => [], receive: () => assert.fail('no report should be stored') }
  });
  const prepare = (overrides = {}) => adapter.prepare({ feedId: 'private-feed', receiver, thread, ...overrides });
  return { prepare, count: () => polls, changeUnrelatedFeed() { revision += 1; }, revoke() { revoked = true; revision += 1; } };
}

test('excluded receiver and temporary chat never read the feed', async () => {
  const driver = fixture(() => assert.fail('no network'));
  await assert.rejects(driver.prepare({ receiver: 'participant:other' }), /unavailable/);
  await assert.rejects(driver.prepare({ thread: { ...thread, temporary: true } }), /temporary/);
  assert.equal(driver.count(), 0);
});

test('concurrent sends refuse while the selected feed is being read and revocation fences admission', async () => {
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  const driver = fixture(() => { entered(); return response; });
  const preparing = driver.prepare();
  await started;
  const competing = await Promise.allSettled(Array.from({ length: 8 }, () => driver.prepare()));
  assert.ok(competing.every(result => result.status === 'rejected' && /already/.test(result.reason.message)));
  driver.revoke();
  release({ ok: true, observations: [{}] });
  await assert.rejects(preparing, /changed/);
  assert.equal(driver.count(), 1);
});

test('revocation after admission invalidates dispatch confirmation', async () => {
  const driver = fixture(() => ({ ok: true, observations: [] }));
  const { confirm } = await driver.prepare();
  assert.equal(await confirm(), true);
  driver.revoke();
  assert.equal(await confirm(), false);
});

test('a retention gap stops subsequent polls until a separate selection is made', async () => {
  const driver = fixture(() => ({ ok: false, status: { phase: 'resyncing' } }));
  await assert.rejects(driver.prepare(), /missed updates/);
  driver.changeUnrelatedFeed();
  await assert.rejects(driver.prepare(), /missed updates/);
  assert.equal(driver.count(), 1);
});

test('cancellation after the transport advances the cursor leaves a batch for retry', async () => {
  const controller = new AbortController();
  const driver = fixture(() => {
    controller.abort();
    return { ok:true, observations:[] };
  });
  await assert.rejects(driver.prepare({ signal:controller.signal }), { name:'AbortError' });
  assert.equal(await (await driver.prepare()).confirm(), true);
  assert.equal(driver.count(), 1);
});
