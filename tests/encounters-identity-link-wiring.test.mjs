// T1640 (T418 independent reading, criterion 23): the encounter facade links a participant to a saved character only if the PAGE hands the character store to the encounters feature.
// tests/encounters-facade.test.mjs proves the module behaviour with its own host; this test proves the page's wiring, so cutting it fails here. The page itself is a classic script in
// index.html, so the wiring is read from its source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createEncounters } from '../chat/encounters/encounters.mjs';

const page = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const createCall = page.slice(page.indexOf('createEncounters({'), page.indexOf('createEncounters({') + 1800);

test('the page builds the encounters feature with the saved-character lookup from the character store', () => {
  assert.ok(page.includes('createEncounters({'), 'the page creates the encounters feature');
  assert.match(createCall, /getStoredCharacter:\s*\(?individualId\)?\s*=>\s*characters\.getStoredCharacter\(individualId\)/, 'getStoredCharacter is the character store lookup, passed through unchanged');
});

test('the character store the page builds exposes that lookup, and it is the only `characters` the lookup can name', () => {
  assert.match(page, /const characters\s*=\s*createCharactersUi\(/, 'the page builds the character store view as `characters`');
  assert.equal((page.match(/const characters\s*=/g) || []).length, 1, 'one `characters` in the page (the lookup is an arrow function, so it is read when a participant is registered, after the page has built it)');
  const ui = readFileSync(new URL('../chat/characters/characters-ui.mjs', import.meta.url), 'utf8');
  assert.match(ui, /return \{[^}]*\bgetStoredCharacter\b/, 'createCharactersUi returns getStoredCharacter');
});

test('a registration by storedCharacterId uses exactly the lookup the page passes (and refuses when there is none)', async () => {
  const lookups = [];
  const threads = [{ id: 't1', title: 'T', messages: [], createdAt: 1, updatedAt: 1 }];
  const mem = new Map();
  const storage = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)), removeItem: (k) => mem.delete(k) };
  const locks = { request: (name, opts, fn) => Promise.resolve((typeof opts === 'function' ? opts : fn)({ name })) };
  const host = (extra) => createEncounters({ storage, locks, threads: () => threads, normalizeThread: (t) => t, now: () => 1, ...extra });
  const wired = host({ getStoredCharacter: (id) => { lookups.push(id); return { ok: true, individualId: id, name: 'Pip' }; } });
  await wired.init();
  const r = await wired.facade.registerParticipant({ thread: 't1', storedCharacterId: 'individual:pip' });
  assert.deepEqual(lookups, ['individual:pip']);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.participant.individualId, 'individual:pip');
  assert.equal(r.participant.name, 'Pip');
  const unwired = host({});
  await unwired.init();
  const refused = await unwired.facade.registerParticipant({ thread: 't1', storedCharacterId: 'individual:pip' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'character-unavailable');
});
