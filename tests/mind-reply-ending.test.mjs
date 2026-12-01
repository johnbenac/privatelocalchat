// How a reply of hers that did not come through whole is shown (T1650; docs/MIND-CONVERSATION.md "Replies that did not come through whole"), and the sentence for an outcome that is not known.
// The contract (message handoff, section 9) lets the body report how an utterance ended: completed, interrupted, failed, unavailable. PLC shows the DELIVERED words exactly as delivered and says,
// under them, that they did not come through whole. It adds nothing to fill the gap and never speaks in her voice. The evidence here is SCRIPTED (the contract fixture F08 of Sonalon, a fake host):
// no real host process produced an interrupted utterance yet (that fixture is Sonalon's, T440).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { COPY, DEFAULT_NAME, REPLY_ANNOUNCE, REPLY_MARK, replyAnnounceOf, replyEnding, replyMarkOf, replyToMessage } from '../chat/mind/mind-model.mjs';

// the interrupted utterance of Sonalon's fixture F08, as the client turns it into a reply (the DELIVERED text only)
const F08_INTERRUPTED = { occ: { source: 'individual:room-1-resident', id: 'reply:00000000-0000-4000-8000-000000000091:1' }, causes: ['00000000-0000-4000-8000-000000000091'], text: 'The river is wide and', status: 'interrupted' };

test('the three endings that are not "completed" each have one plain sentence; anything else says nothing', () => {
  assert.equal(replyMarkOf('interrupted', 'Ada'), 'Ada was interrupted. These are the words that came through before it stopped.');
  assert.equal(replyMarkOf('failed', 'Ada'), 'Something went wrong while Ada was replying. These are the words that came through.');
  assert.equal(replyMarkOf('unavailable', 'Ada'), 'Ada could not finish replying. These are the words that came through.');
  for (const s of ['completed', undefined, null, '', 'weird', 'INTERRUPTED', 'interrupted ']) assert.equal(replyMarkOf(s, 'Ada'), null, 'no claim for ' + JSON.stringify(s));
  assert.deepEqual(['completed', 'interrupted', 'failed', 'unavailable', 'x'].map(replyEnding), [null, 'interrupted', 'failed', 'unavailable', null]);
  assert.equal(replyMarkOf('interrupted', DEFAULT_NAME), 'A mind on this computer was interrupted. These are the words that came through before it stopped.', 'the neutral default name is a sentence start');
  assert.equal(replyMarkOf('unavailable', DEFAULT_NAME), 'A mind on this computer could not finish replying. These are the words that came through.', 'a sentence start: capitalised');
  assert.equal(replyMarkOf('failed', DEFAULT_NAME), 'Something went wrong while a mind on this computer was replying. These are the words that came through.', 'mid-sentence: the name exactly as configured');
});

test('the sentences are about the connection and what was delivered: never in her voice, never filling the gap, never "failed" for an interruption', () => {
  const all = [REPLY_MARK.interrupted('Ada'), REPLY_MARK.failed('Ada'), REPLY_MARK.unavailable('Ada')];
  assert.equal(REPLY_MARK.failed('a mind on this computer'), 'Something went wrong while a mind on this computer was replying. These are the words that came through.', 'failed takes the name as configured');
  for (const s of all) {
    assert.ok(!/\b(I|my|me|we)\b/.test(s), 'not in her voice: ' + s);
    assert.ok(!/…|\.\.\.|intended|meant to say|would have|probably/i.test(s), 'nothing invented: ' + s);
    assert.ok(/came through/.test(s), 'says it is what came through: ' + s);
  }
  assert.ok(!/fail|wrong|error/i.test(REPLY_MARK.interrupted('Ada')), 'an interruption is not called a failure');
  assert.ok(!/complete|finished|whole/i.test(REPLY_MARK.interrupted('Ada')), 'and is never called complete');
});

test('her reply keeps its ending in the stored message, and the sentence is derived from the stored status (so a reload shows it)', () => {
  const m = replyToMessage(F08_INTERRUPTED, { speaker: 'Ada', at: 5, unasked: false });
  assert.equal(m.content, 'The river is wide and', 'exactly the words delivered: no ellipsis, no units joined, no "intended"');
  assert.equal(m.mind.status, 'interrupted');
  assert.equal(replyMarkOf(m.mind.status, 'Ada'), REPLY_MARK.interrupted('Ada'));
  const done = replyToMessage({ ...F08_INTERRUPTED, status: 'completed', text: 'A cup, I think.' }, { speaker: 'Ada', at: 6, unasked: false });
  assert.equal(done.mind.status, 'completed'); assert.equal(replyMarkOf(done.mind.status, 'Ada'), null, 'a completed reply carries no mark');
  for (const s of ['failed', 'unavailable']) assert.equal(replyToMessage({ ...F08_INTERRUPTED, status: s }, { speaker: 'Ada', at: 7 }).mind.status, s);
  const noStatus = replyToMessage({ occ: F08_INTERRUPTED.occ, text: 'hi', causes: [] }, { speaker: 'Ada', at: 8 });
  assert.equal(Object.hasOwn(noStatus.mind, 'status'), false, 'no status in, none stored');
});

test('what a screen reader hears: an ending is announced, a whole reply is announced as before', () => {
  assert.equal(replyAnnounceOf('interrupted', 'Ada'), 'Ada replied, and was interrupted');
  assert.equal(replyAnnounceOf('failed', 'Ada'), 'Ada replied, but it did not all come through');
  assert.equal(replyAnnounceOf('unavailable', 'Ada'), 'Ada replied, but it did not all come through');
  assert.equal(replyAnnounceOf('completed', 'Ada'), 'Ada replied');
  assert.equal(replyAnnounceOf(undefined, DEFAULT_NAME), DEFAULT_NAME + ' replied', 'unchanged wording for a whole reply, the name exactly as configured');
  assert.equal(replyAnnounceOf('completed', 'Ada', { unasked: true }), COPY.said('Ada'));
  assert.equal(replyAnnounceOf(undefined, 'Ada', { unasked: true }), 'Ada said something', 'an unasked word is announced as before');
  assert.deepEqual(Object.keys(REPLY_ANNOUNCE).sort(), ['failed', 'interrupted', 'unavailable']);
});

test('an unknown outcome says it may or may not have arrived, that an answer may be on its way, to check first, and that sending again gives the host the SAME message: no promise about delivery', () => {
  const s = COPY.unknown();
  assert.equal(s, 'Sent, but the host did not confirm. It may or may not have arrived, and an answer may be on its way. Check the status first. If you send it again, the host gets the same message, so it can tell it is the same one.');
  assert.ok(!/fail|delivered|saved|never|twice|once|guarantee/i.test(s.replace('Sent, but', '')), 'never called failed, no receipt claimed, and no promise about how often it is said or delivered');
  assert.ok(/the same message/.test(s) && /same one/.test(s), 'what is true as built: the same message id is sent');
  assert.ok(!/happy to say it twice/.test(s), 'the old sentence implied a duplicate');
});

test('the sentences live in ONE file: no other file of the mind screen says them', () => {
  for (const f of ['../chat/mind/mind.mjs', '../chat/mind/mind-screen.mjs', '../chat/mind/mind-store.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.ok(!/was interrupted|came through|could not finish replying|was replying/.test(src), f + ' must take its sentences from mind-model.mjs');
  }
});
