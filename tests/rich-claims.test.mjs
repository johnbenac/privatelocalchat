// SPDX-License-Identifier: AGPL-3.0-only
// Wording about rich characters must not contradict what the app does (board T844): protected backups can carry saved
// characters when the person ticks the box, and a saved character is used when the person chooses it in a chat.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

test('Storage and backups does not say saved characters are left out of the protected backup', () => {
  const ui = read('chat/storage/storage-ui.mjs');
  assert.doesNotMatch(ui, /Saved characters and their files are not included/);
  assert.match(ui, /Include saved characters and conversation records/);
  assert.match(read('chat/transfer/transfer-ui.mjs'), /Include saved characters and conversation records/, 'the box the sentence names exists');
});

test('the character guide matches the shipped behaviour', () => {
  const doc = read('docs/CHARACTER-UI.md');
  assert.doesNotMatch(doc, /Characters are not used by chats yet/);
  assert.doesNotMatch(doc, /Protected backups do \*\*not\*\* include saved characters/);
});
