// Disposable, source-pinned providers for T1955. The mounted routes exist only on the fixture server.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash, randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {mkdir, mkdtemp, readFile, rm} from 'node:fs/promises';
import {request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';

export const workspaceFixturePins = Object.freeze({
  core: 'b628af2ceb14df041176ad6f6504ac4b2eeb6fb3',
  projection: '9c79030bfff766ccdba3f5c6d3eaf4d205a3736a',
  catalog: 'be1543f08f1cd986ce52a868febbe1393f690663',
});

const coreMount = '/workspace-connection/core';
const catalogMount = '/workspace-connection/catalog';
const coreRepository = process.env.PLC_WORKSPACE_SOURCE || '/cosmoshot/workspace';
const catalogRepository = process.env.PLC_CATALOG_SOURCE || '/cosmoshot/platform';
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const install = 'test-install';
const workspace = 'work';
const audience = 'room';
const participant = 'alice';
const catalogSource = 'selected-workroom';
const catalogRecord = 'selected-metadata';
const endpoint = '/workspace/v1/' + workspace;

async function extract(directory, name, source, revision, paths) {
  const target = join(directory, name);
  await mkdir(target);
  const archive = join(directory, name + '.tar');
  execFileSync('git', ['-C', source, 'archive', '--format=tar', '--output=' + archive, revision, ...paths]);
  execFileSync('tar', ['-xf', archive, '-C', target]);
  await rm(archive);
  return file => import(pathToFileURL(join(target, file)).href);
}

async function closeServer(server) {
  if (!server) return;
  const closed = once(server, 'close');
  server.close();
  server.closeAllConnections();
  await closed;
}

export async function startWorkspaceFixture({scratch = process.env.PLC_CRASH_SCRATCH_ROOT || tmpdir()} = {}) {
  const directory = await mkdtemp(join(scratch, 'plc-workspace-'));
  let core;
  let catalog;
  let projectionServer;
  let journal;
  const errors = [];
  const calls = [];
  let loseAction;
  try {
    const [fromCore, fromProjection, fromCatalog] = await Promise.all([
      extract(directory, 'core', coreRepository, workspaceFixturePins.core,
        ['src', 'contracts/workspace-protocol/1', 'test/t1940-fixture.mjs']),
      extract(directory, 'projection', coreRepository, workspaceFixturePins.projection,
        ['src/protocol-projection.mjs', 'src/protocol-projection-http.mjs', 'src/workroom.mjs']),
      extract(directory, 'catalog', catalogRepository, workspaceFixturePins.catalog, [
        'foundation/catalog', 'contracts/connections/0.1.0-draft.4', 'contracts/resource-profiles',
      ]),
    ]);
    const [{serve, seed, client, key, grant}, {setProtocolCoreAuthority},
      {createProjection, workroomMetadataSource}, {serveProjection}, {openWorkroom},
      {workspaceCatalogServer}, {createWorkspaceCatalog}] = await Promise.all([
      fromCore('test/t1940-fixture.mjs'),
      fromCore('src/protocol-core.mjs'),
      fromProjection('src/protocol-projection.mjs'),
      fromProjection('src/protocol-projection-http.mjs'),
      fromProjection('src/workroom.mjs'),
      fromCatalog('foundation/catalog/node-server.mjs'),
      fromCatalog('foundation/catalog/workspace-private.mjs'),
    ]);

    core = await serve(join(directory, 'core.sqlite'), {
      installation: install,
      onError: error => errors.push(error),
      beforeReply(request, response, outcome) {
        if (request.method !== 'POST' || request.url !== endpoint + '/operations') return false;
        const effect = outcome.body;
        if (!loseAction || effect?.outcome !== 'committed'
            || request.headers['x-workspace-fixture-action'] !== loseAction) return false;
        loseAction = undefined;
        response.destroy();
        return true;
      },
    });
    seed(core.store);

    const supplier = client(core.origin, participant);
    const target = key('selected-document');
    const original = Buffer.from('Selected Workspace source text from the pinned fixture.');
    const initial = await supplier.transfer(target, 'preload-stage', original);
    const created = await supplier.request('POST', '/operations', supplier.details(target, 'preload-create', 'artifact.create',
      {title: 'Selected fixture document', ...initial}));
    assert.equal(created.status, 200);
    assert.equal(created.value.outcome, 'committed');
    const exact = created.value.result.resource;

    journal = openWorkroom(join(directory, 'workroom.sqlite'));
    const now = Date.now();
    const deadline = now + 300_000;
    const catalogEpoch = 8;
    const projectionEpoch = 3;
    const projectionToken = randomBytes(32).toString('base64url');
    const metadataToken = randomBytes(32).toString('base64url');
    const hiddenToken = randomBytes(32).toString('base64url');
    const member = (principal, token) => ({principal, expiresAt: deadline, bearerDigest: hash('Bearer ' + token)});
    let catalogAuthority = {participants: [member(participant, metadataToken), member('outsider', hiddenToken)],
      grants: []};
    let projectionGrant;
    let projectionRead;
    function publishSelection(reference) {
      const record = 'selection-' + reference.revision;
      const selected = [{id: catalogRecord, kind: 'message', record, room: audience,
        title: 'Selected fixture document', actions: ['artifact.read']}];
      journal.post('owner', {id: record, recipient: participant, request: 'Review the fixture.',
        reference: {artifactId: reference.resource.id, revision: reference.revision, digest: reference.digest, audience}});
      const rule = {id: catalogRecord, revision: reference.revision, fields: ['title', 'source', 'actions'],
        actions: ['artifact.read']};
      projectionRead = workroomMetadataSource({workroom: journal, selection: selected});
      projectionGrant = {principal: participant, audience, epoch: projectionEpoch,
        checkedAt: now, validUntil: deadline, expiresAt: deadline, records: [rule]};
      catalogAuthority = {...catalogAuthority, grants: [{...projectionGrant, source: catalogSource,
        epoch: catalogEpoch, action: 'metadata.read', upstream: {epoch: projectionEpoch, credentialRef: 'selected-upstream'}}]};
    }
    publishSelection(exact);
    const projected = createProjection({
      source: catalogSource, currentGrant: () => projectionGrant, clock: () => now, maxAge: 300_000,
      read: args => projectionRead(args),
    });
    const snapshot = await projected.read({principal: participant, audience, epoch: projectionEpoch}, {surface: 'snapshot'});
    assert.equal(snapshot.records.length, 1);
    assert.deepEqual(snapshot.records[0].source, {resource: exact.resource.id, revision: exact.revision, digest: exact.digest});

    const keyPath = join(directory, 'catalog.key');
    const certPath = join(directory, 'catalog.crt');
    execFileSync('openssl', ['req', '-new', '-x509', '-nodes', '-newkey', 'ec',
      '-pkeyopt', 'ec_paramgen_curve:P-256', '-subj', '/CN=127.0.0.1', '-days', '1',
      '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', keyPath, '-out', certPath], {stdio: 'ignore'});
    const [tlsKey, cert] = await Promise.all([readFile(keyPath), readFile(certPath)]);
    const tls = {key: tlsKey, cert};
    projectionServer = serveProjection({projection: projected, tls,
      recognize: authorization => authorization === 'Bearer ' + projectionToken ? participant : null});
    projectionServer.listen(0, '127.0.0.1');
    await once(projectionServer, 'listening');
    const projectionOrigin = 'https://127.0.0.1:' + projectionServer.address().port;
    const catalogReader = createWorkspaceCatalog({source: catalogSource, maxAuthorityAge: 300_000,
      remote: {url: projectionOrigin + '/workspace/discovery/v1/snapshot', ca: cert}}, {
      readAuthority: async () => catalogAuthority,
      readCredential: async ref => ref === 'selected-upstream' ? projectionToken : null,
      now: () => now,
    });
    catalog = workspaceCatalogServer(catalogReader, {tls});
    catalog.listen(0, '127.0.0.1');
    await once(catalog, 'listening');
    const catalogOrigin = 'https://127.0.0.1:' + catalog.address().port;

    const config = {installation: install, workspace, audience, grant: 'alice-grant', epoch: 1,
      workspaceBearer: 'alice-test-secret', source: catalogSource, catalogEpoch, catalogBearer: metadataToken};

    const forwards = new Set(['authorization', 'content-type', 'content-length', 'workspace-grant',
      'workspace-grant-epoch', 'workspace-audience', 'workspace-part-digest']);
    async function handleRequest(request, response) {
      const url = new URL(request.url, 'http://fixture.invalid');
      const forCore = url.pathname.startsWith(coreMount + '/');
      const forCatalog = url.pathname.startsWith(catalogMount + '/');
      if (!forCore && !forCatalog) return false;
      const origin = forCore ? core.origin : catalogOrigin;
      const prefix = forCore ? coreMount : catalogMount;
      const path = url.pathname.slice(prefix.length) + url.search;
      const allowed = forCore ? path === '/.well-known/workspace' || path.startsWith('/workspace/v1/')
        : request.method === 'GET' && (path === '/v1/catalog' || path.startsWith('/v1/catalog/records/'));
      if (!allowed || (request.headers.origin && request.headers.origin !== 'http://' + request.headers.host)) {
        response.writeHead(404, {'Cache-Control': 'no-store'}).end();
        return true;
      }
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => forwards.has(name)));
      // No fixture mode is exposed to the app. Add a marker only for the next deliberately interrupted operation.
      if (loseAction && forCore && request.method === 'POST' && path === endpoint + '/operations') {
        headers['x-workspace-fixture-action'] = loseAction;
      }
      const send = forCore ? httpRequest : httpsRequest;
      const call = {backend: forCore ? 'core' : 'catalog', method: request.method, path};
      calls.push(call);
      const upstream = send(origin + path, {method: request.method, headers, ...(forCatalog ? {ca: cert} : {}),
        signal: AbortSignal.timeout(12000)}, reply => {
        call.status = reply.statusCode;
        response.writeHead(reply.statusCode, {'Content-Type': reply.headers['content-type'] || 'application/octet-stream',
          'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff'});
        reply.pipe(response);
      });
      upstream.on('error', error => {
        call.error = error.code || error.name;
        // The upstream reply was deliberately cut after commit. A gateway error
        // preserves that boundary without allowing the browser to replay the request.
        if (!response.headersSent) {
          response.writeHead(503, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
          response.end('{"code":"unavailable"}');
        } else {
          response.destroy();
        }
      });
      response.on('close', () => upstream.destroy());
      request.pipe(upstream);
      return true;
    }

    async function advanceRevision(bytes = Buffer.from('External revision by the same recognized participant.')) {
      const current = await supplier.request('GET', '/resources/artifact/' + target.id);
      assert.equal(current.status, 200);
      const id = 'external-' + randomBytes(8).toString('hex');
      const staged = await supplier.transfer(target, id + '-stage', bytes);
      const next = await supplier.request('POST', '/operations', supplier.details(target, id, 'artifact.revise',
        staged, current.value.reference.revision));
      assert.equal(next.status, 200);
      return next.value.result.resource;
    }

    return {directory, config, exact, original: original.toString(), catalogRecord, calls, errors, supplier,
      coreOrigin: core.origin, catalogOrigin, catalogCaFile: certPath,
      handleRequest, advanceRevision, publishSelection, hiddenCatalogBearer: hiddenToken,
      dropNextOperation: action => { loseAction = action; },
      revokeCatalog: () => { catalogAuthority = {...catalogAuthority, grants: []}; },
      revokeSource: () => setProtocolCoreAuthority(core.store, {memberships: [],
        grants: [grant(participant, {epoch: 2, permitted: []})]}),
      async close() {
        await Promise.all([closeServer(catalog), closeServer(projectionServer), core.close()]);
        journal.close();
        await rm(directory, {recursive: true, force: true});
      },
    };
  } catch (error) {
    await Promise.all([closeServer(catalog), closeServer(projectionServer), core?.close()]);
    journal?.close();
    await rm(directory, {recursive: true, force: true});
    throw error;
  }
}
