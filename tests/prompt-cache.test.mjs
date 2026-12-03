import test from 'node:test';
import assert from 'node:assert/strict';
import { createPromptCachePolicy } from '../chat/models/prompt-cache.mjs';

test('the first ordinary retry remains uncached after a bound exchange until an ordinary completion', () => {
  const cache = createPromptCachePolicy();
  assert.equal(cache.begin(false), true);
  cache.finish(false);
  assert.equal(cache.begin(true), false);
  cache.finish(true);
  assert.equal(cache.begin(false), false);
  // A non-abort failure does not finish the request or reset the cache fence.
  assert.equal(cache.begin(false), false);
  cache.finish(false);
  assert.equal(cache.begin(false), true);
  cache.interrupt();
  assert.equal(cache.begin(false), false);
  cache.finish(false);
  assert.equal(cache.begin(false), true);
});
