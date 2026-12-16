// The workflow resource entry: exact bytes in, a detached validated set or a stable refusal code out.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {WORKFLOW_SET_FORMAT, WORKFLOW_RESOURCE_MAX_BYTES, WORKFLOW_FORMAT, WORKFLOW_FORMAT_1, WorkflowRegistryError,
  decodeWorkflowSet, readWorkflowResource, encodeWorkflowResource} from '../workflow-resource/index.mjs';

const fixture = name => readFileSync(new URL(`./fixtures/workflow-resource/${name}.json`, import.meta.url));
const code = expected => error => error instanceof WorkflowRegistryError && error.code === expected;

test('an accepted resource returns a detached set and encodes back to bytes that read the same', () => {
  const bytes = fixture('accepted');
  const received = readWorkflowResource(new Uint8Array(bytes));
  assert.equal(received.format, WORKFLOW_SET_FORMAT);
  assert.deepEqual(received.packages.map(pkg => pkg.format), [WORKFLOW_FORMAT_1, WORKFLOW_FORMAT]);
  assert.equal(received.roots.length, 1);
  received.packages.length = 0;
  assert.equal(readWorkflowResource(bytes).packages.length, 2);
  const encoded = encodeWorkflowResource(readWorkflowResource(bytes));
  assert.ok(encoded instanceof Uint8Array);
  assert.deepEqual(readWorkflowResource(encoded), readWorkflowResource(bytes));
});

test('refusals cover newer formats, unsafe bytes, limits and incomplete sets', () => {
  const accepted = fixture('accepted');
  const parsed = readWorkflowResource(accepted);
  const [root, child] = parsed.packages;
  const wrongChild = {...child, inputs: {...child.inputs, note: {kind: 'number'}}};
  const unrelated = {...parsed, packages: [root, child, {...child, identity: {id: 'fixture:extra', version: '0'}}]};
  for (const [value, expected] of [[{...parsed, packages: [root]}, 'workflow-missing'], [root, 'workflow-format'],
    [{...parsed, format: 'provider/workflow-set/0'}, 'workflow-format'], [{...parsed, format: 'cosmogenitor/workflow-set/1'}, 'workflow-format'],
    [unrelated, 'workflow-set'], [{...parsed, roots: [root.identity, child.identity]}, 'workflow-roots'],
    [{...parsed, packages: [root, child, child]}, 'workflow-duplicate'], [{...parsed, packages: [root, wrongChild]}, 'workflow-invalid']]) {
    assert.throws(() => readWorkflowResource(Buffer.from(JSON.stringify(value))), code(expected), expected);
  }
  assert.throws(() => readWorkflowResource(fixture('refused-newer-package')), code('workflow-format'));
  assert.throws(() => readWorkflowResource(fixture('refused-duplicate-field')), code('workflow-json'));
  assert.throws(() => readWorkflowResource(Uint8Array.of(0xc0, 0x80)), code('workflow-json'));
  assert.throws(() => readWorkflowResource(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), accepted])), code('workflow-json'));
  assert.throws(() => readWorkflowResource(JSON.stringify(parsed)), code('workflow-data'));
  const atLimit = Buffer.alloc(WORKFLOW_RESOURCE_MAX_BYTES, 0x20);
  accepted.copy(atLimit);
  assert.deepEqual(readWorkflowResource(atLimit), parsed);
  assert.throws(() => readWorkflowResource(Buffer.concat([atLimit, Buffer.from(' ')])), code('workflow-limit'));
});

test('decodeWorkflowSet reads one package as a one-root set; resource mode refuses it', () => {
  const [root, child] = readWorkflowResource(fixture('accepted')).packages;
  const single = decodeWorkflowSet(JSON.stringify(child));
  assert.deepEqual(single, {format: WORKFLOW_SET_FORMAT, packages: [child], roots: [child.identity]});
  assert.throws(() => decodeWorkflowSet(JSON.stringify(root), {resource: true}), code('workflow-format'));
});
