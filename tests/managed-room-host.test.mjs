import assert from 'node:assert/strict';
import test from 'node:test';
import { createManagedRoomHost } from '../chat/channel/managed-room-host.mjs';
import { renderManagedGuestPage } from '../scripts/managed-guest-page.mjs';

const bridgeOrigin = 'https://bridge.invalid';
const receiverOrigin = 'https://receiver.invalid';
const profile = { bridgeOrigin, receiverOrigin, sponsorId: 'payer-fixture', audience: 'fixture',
  encounter: 'room', resource: 'resident', actions: ['read','work'] };

test('bound host grant updates carry the current epoch and never surface recognition', async () => {
  const calls = [];
  let authorizationCalls = 0;
  const host = createManagedRoomHost(profile, {
    hostOrigin: bridgeOrigin,
    authorize: async () => 'Bearer proof' + ++authorizationCalls,
    fetchRequest: async (url, input) => {
      calls.push([url, JSON.parse(input.body), input.headers.Authorization]);
      return Response.json({ ok: true, participantId: 'guest-1', epoch: calls.length,
        bearer: String(calls.length).repeat(64), internal: 'unrelated value' });
    },
  });
  const first = await host.issue('Guest', 100);
  const replacement = await host.rotate(first, 200);
  const ended = await host.revoke(replacement);
  assert.deepEqual(calls.map(([,body]) => body), [
    { audience:'fixture',encounter:'room',resource:'resident',origin:receiverOrigin,sponsorId:'payer-fixture',
      expires:100,label:'Guest',actions:['join','work','read'] },
    { participantId:'guest-1',expectedEpoch:1,expires:200 },
    { participantId:'guest-1',expectedEpoch:2 },
  ]);
  assert.deepEqual(calls.map(call=>call[2]),['Bearer proof1','Bearer proof2','Bearer proof3']);
  assert.equal(new URL(replacement.invitation).origin,receiverOrigin);
  assert.equal(new URL(replacement.invitation).search,'');
  assert.equal(new URL(replacement.invitation).hash,'#invite='+'2'.repeat(64));
  assert.deepEqual(ended,{ok:true,participantId:'guest-1',epoch:3});
  host.disconnect();
  assert.equal((await host.issue('Other', 200)).ok,false);
  assert.equal(calls.length,3);
});

test('the generated receiving document pins the origin and excludes opaque authority', () => {
  const markup = renderManagedGuestPage({ ...profile,bearer:'test-bearer',session:'test-session',
    encounter:'embedded </script> context' });
  assert.match(markup,/connect-src https:\/\/bridge.invalid/);
  assert.match(markup,/\\u003c\/script>/);
  for (const secret of ['test-bearer','test-session','payer-fixture']) assert.equal(markup.includes(secret),false);
  assert.throws(() => renderManagedGuestPage(profile,{modulePath:'//else.invalid/managed-guest-ui.mjs'}));
});

test('host reports a refused invitation update if the returned bearer is unusable', async () => {
  const host = createManagedRoomHost(profile, {
    hostOrigin: bridgeOrigin,
    authorize: async () => 'Bearer proof',
    fetchRequest: async (url) => Response.json({
      ok: true, participantId: 'guest-1', epoch: url.endsWith('/issue') ? 1 : 2,
      ...(url.endsWith('/issue') ? {} : { bearer: 'malformed' }),
    }),
  });
  assert.deepEqual(await host.issue('Guest', 100), { ok: false });
  assert.deepEqual(await host.rotate({ participantId: 'guest-1', epoch: 1 }, 100), { ok: false });
});
