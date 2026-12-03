import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { createWorkspaceClient } from '../chat/workspace/client.mjs';

const config = { installation: 'example', workspace: 'drafts', source: 'selected',
  audience: 'writers', grant: 'writer', epoch: 4, catalogEpoch: 2,
  catalogBearer: 'catalog-token', workspaceBearer: 'workspace-token' };
const bytes = new TextEncoder().encode('exact text');
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const resource = { workspace: 'drafts', kind: 'artifact', id: 'artifact-7' };
const reference = { resource, revision: 'rev-3', digest };
const row = { id: 'catalog-item', revision: 'rev-3', source: { resource: resource.id, revision: reference.revision, digest } };

test('catalog record ID stays separate from exact artifact authority and bytes', async () => {
  const paths = [];
  const client = createWorkspaceClient(config, {
    fetchRequest: async (path, options) => {
      paths.push(path);
      assert.equal(options.redirect, 'error');
      assert.equal(options.credentials, 'omit');
      if (path.includes('/catalog/')) {
        assert.equal(options.headers.Authorization, 'Bearer catalog-token');
        assert.equal(options.headers['Workspace-Grant'], undefined);
        return Response.json(row);
      }
      assert.equal(options.headers.Authorization, 'Bearer workspace-token');
      assert.equal(options.headers['Workspace-Grant'], 'writer');
      assert.match(path, /\/artifact\/artifact-7\/revisions\/rev-3/);
      return path.includes('/bytes/') ? new Response(bytes) :
        Response.json({ reference, representations: [{ digest, length: bytes.length, mediaType: 'text/plain' }] });
    },
  });
  assert.deepEqual(await client.attach(row), { reference, bytes, mediaType: 'text/plain' });
  assert.equal(paths.length, 4);
  assert.match(paths[0], /\/records\/catalog-item$/);
  assert.equal(paths[3], paths[0]);
});

test('moved catalog selection and digest mismatch refuse without returning bytes', async () => {
  for (const change of ['catalog', 'bytes']) {
    let lookups = 0;
    const client = createWorkspaceClient(config, {
      fetchRequest: async path => {
        if (path.includes('/catalog/')) {
          const latest = ++lookups === 2 && change === 'catalog';
          return Response.json(latest ? { ...row, revision: 'rev-4' } : row);
        }
        if (path.includes('/bytes/')) return new Response(change === 'bytes' ? 'wrong text' : bytes);
        return Response.json({ reference, representations: [{ digest, length: bytes.length }] });
      },
    });
    await assert.rejects(client.attach(row),
      { code: change === 'catalog' ? 'selection_changed' : 'integrity_mismatch' });
  }
});

test('overlapping confirmations coalesce and a lost reply retries the exact intent', async () => {
  for (let round = 0; round < 20; round++) {
    const requests = [];
    const client = createWorkspaceClient(config, {
      fetchRequest: async (path, { body }) => {
        requests.push({ path, body });
        if (requests.length === 1) throw new Error('lost response');
        return Response.json({ operationId: JSON.parse(body).operationId, outcome: 'committed', result: { resource: reference } });
      },
    });
    const operation = client.prepare({ action: 'comment', id: resource.id, revision: reference.revision, text: 'Review' });
    const first = operation.execute();
    assert.equal(operation.execute(), first);
    await assert.rejects(first, /lost response/);
    assert.equal((await operation.execute()).outcome, 'committed');
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(JSON.parse(requests[1].body).operationId, operation.operationId);
  }
});

test('receiver loss during staging prevents artifact dispatch and stale receipt lookup', async () => {
  let current = true;
  const paths = [];
  const client = createWorkspaceClient(config, {
    fetchRequest: async path => {
      paths.push(path);
      if (path.endsWith('/transfers')) return Response.json({ transfer: 'transfer-1', partSize: 65536 });
      if (path.includes('/parts/')) return Response.json({});
      current = false;
      return Response.json({ state: 'complete' });
    },
  });
  const intent = client.prepare({ action: 'create', id: 'new', title: 'New', text: 'draft', guard: () => current });
  await assert.rejects(intent.execute(), { code: 'selection_changed' });
  await assert.rejects(intent.receipt(), { code: 'selection_changed' });
  assert.equal(paths.length, 3);
});
