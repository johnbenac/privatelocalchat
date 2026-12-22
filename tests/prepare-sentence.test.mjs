import test from 'node:test';
import assert from 'node:assert/strict';
import { prepareSentence, shownModelName } from '../chat/core/messages-view.mjs';

const say = more => prepareSentence({ intro: 'Your message is saved.', size: '1.2 GB', cancellable: true, ...more });

test('a model that is already saved is never described as a download', () => {
  assert.equal(say({ saved: true }), 'Your message is saved. The model is already saved on this device and only has to be loaded. You can cancel the message at any time.');
});
test('a model that is missing names the download and its size', () => {
  assert.equal(say({ saved: false }), 'Your message is saved. This runs on your device, so the model downloads once (about 1.2 GB) and then works without a connection. You can cancel the message at any time; the download keeps going.');
});
test('before the saved files are checked nothing is claimed about a download', () => {
  assert.doesNotMatch(say({ saved: undefined }), /download|saved on this device/);
  assert.match(say({ saved: undefined, processor: true }), /runs on your processor/);
});
test('an own model file is shown by its name, never by its internal id', () => {
  assert.equal(shownModelName('resource:model/user-gguf-195b', 'my-model.gguf'), 'my-model.gguf');
  assert.equal(shownModelName('resource:model/user-gguf-195b'), 'your own model');
  assert.equal(shownModelName('qwen3.5-2b', 'Qwen3.5-2B (light)'), 'qwen3.5-2b');
  assert.equal(shownModelName(undefined), '');
});
