import test from 'node:test';
import assert from 'node:assert/strict';
import { createLibrarySignIn, SIGN_IN_KEY } from '../chat/recovery/library-sign-in.mjs';

const provider = { id: 'p', label: 'Provider', issuer: 'https://issuer.example', libraryOrigin: 'https://library.example' };
const memory = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: (k) => m.delete(k) }; };
const reply = (status, body) => async () => ({ ok: status < 300, status, json: async () => body });
const make = (more = {}) => { const asked = [], session = memory(); let time = 1e12; const clock = { get now() { return time; }, set now(v) { time = v; } };
  const s = createLibrarySignIn({ providers: [{ id: 'other', issuer: 'https://x.example' }, provider], session, start: async () => {}, now: () => time, ...more, request: async (...a) => { asked.push(a); return (more.request ?? reply(200, { token: 'T', expiresAt: 1e12 + 3600e3 }))(...a); } });
  return { s, asked, session, clock }; };
const refuses = (promise, code) => assert.rejects(promise, (e) => e.code === code);

test('without a library at a provider there is no sign-in', () => { assert.equal(createLibrarySignIn({ providers: [{ id: 'x' }], session: memory() }), null); });

test('the statement goes once to the service as base64url of its UTF-8 text, and the token stays in memory', async () => {
  const { s, asked, session, clock } = make(); assert.equal(s.token(), ''); await s.finish({ assertion: '{"a":"ü?>"}' });
  const [url, init] = asked[0]; assert.equal(url, 'https://library.example/library/v1/session'); assert.equal(init.method, 'POST'); assert.equal(init.credentials, 'omit');
  assert.equal(init.headers.Authorization, 'Bearer ' + Buffer.from('{"a":"ü?>"}').toString('base64url')); assert.equal(asked.length, 1);
  assert.equal(s.ready(), true); assert.equal(s.token(), 'T'); assert.equal(session.getItem(SIGN_IN_KEY), null);
  clock.now += 3600e3 - 30e3; assert.equal(s.ready(), false, 'one about to end counts as ended'); assert.equal(s.token(), ''); clock.now -= 3600e3 - 30e3; s.end(); assert.equal(s.ready(), false);
});

test('only a sign-in that was begun for the hosted copy is taken, once, from the same provider and in time', async () => {
  let started = null; const { s, session, clock } = make({ start: async (id) => { started = id; } }); assert.equal(s.returning(provider.issuer), false);
  await s.begin(); assert.equal(started, 'p'); assert.equal(s.returning(provider.issuer), true); assert.equal(s.returning(provider.issuer), false, 'once');
  await s.begin(); assert.equal(s.returning('https://x.example'), false); await s.begin(); clock.now += 11 * 60e3; assert.equal(s.returning(provider.issuer), false);
  session.setItem(SIGN_IN_KEY, '{'); assert.equal(s.returning(provider.issuer), false);
  const broken = make({ start: async () => { throw new Error('no'); } }); await assert.rejects(broken.s.begin()); assert.equal(broken.session.getItem(SIGN_IN_KEY), null, 'a sign-in that did not start leaves no note');
});

test('every refusal has a code of the hosted copy, and leaves nobody signed in', async () => {
  const { MESSAGES } = await import('../chat/recovery/hosted-copy.mjs');
  for (const [request, code] of [[reply(403, { error: { code: 'not_admitted' } }), 'not_admitted'], [reply(429, { error: { code: 'rate_limited' } }), 'rate_limited'], [reply(429, { error: { code: 'quota_exceeded' } }), 'quota_exceeded'], [reply(401, {}), 'sign_in_failed'],
    [reply(503, null), 'service_unavailable'], [reply(200, { token: '' }), 'answer_invalid'], [async () => { throw new TypeError('x'); }, 'service_unreachable']]) { const { s } = make({ request }); await refuses(s.finish({ assertion: 'a' }), code); assert.equal(s.ready(), false); assert.ok(MESSAGES[code]); }
  const { s, asked } = make(); await refuses(s.finish(null), 'sign_in_failed'); assert.equal(asked.length, 0);
});
