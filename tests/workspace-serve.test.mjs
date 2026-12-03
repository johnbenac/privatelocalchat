import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, get } from 'node:http';
import test from 'node:test';
import { workspaceHandler } from '../scripts/workspace-serve.mjs';

async function listen(handle) {
  const server = createServer(handle).listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, origin: 'http://127.0.0.1:' + server.address().port };
}

test('Workspace launcher forwards only selected paths and scoped headers', async t => {
  const seen = [];
  const supplier = await listen(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    seen.push({ url: req.url, headers: req.headers, body: Buffer.concat(chunks) });
    if (req.url === '/workspace/v1/capabilities') {
      res.writeHead(302, { Location: '/different-place' }).end();
      return;
    }
    if (req.url === '/.well-known/workspace' || req.url.includes('/bytes/')) {
      res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>fixture</p>');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'fixture=1' }).end('{}');
  });
  let gateway;
  const handle = workspaceHandler({ core: supplier.origin, catalog: supplier.origin, localOrigin: () => gateway.origin });
  gateway = await listen(async (req, res) => {
    if (!await handle(req, res)) res.writeHead(200).end('ordinary chat');
  });
  t.after(() => Promise.all([supplier, gateway].map(({ server }) => new Promise(resolve => server.close(resolve)))));
  const hit = (suffix, options) => fetch(gateway.origin + suffix, options);
  assert.equal(await (await hit('/')).text(), 'ordinary chat');
  const catalog = await hit('/workspace-connection/catalog/v1/catalog', {
    headers: { Authorization: 'Bearer metadata', 'Workspace-Audience': 'room',
      'Workspace-Grant-Epoch': '1', Cookie: 'fixture=2', Origin: gateway.origin },
  });
  assert.equal(catalog.status, 200);
  assert.equal(catalog.headers.get('cache-control'), 'private, no-store');
  assert.equal(catalog.headers.get('set-cookie'), null);
  assert.equal(seen[0].url, '/v1/catalog');
  assert.equal(seen[0].headers.authorization, 'Bearer metadata');
  assert.equal(seen[0].headers['workspace-audience'], 'room');
  assert.equal(seen[0].headers.origin, undefined);
  assert.equal(seen[0].headers.cookie, undefined);

  const redirect = await hit('/workspace-connection/core/workspace/v1/capabilities');
  assert.equal(redirect.status, 502);
  assert.equal(seen.length, 2);

  const operation = '/workspace-connection/core/workspace/v1/drafts/operations';
  const confirmed = await hit(operation, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer workspace' }, body: '{}',
  });
  assert.equal(confirmed.status, 200);
  assert.equal(seen[2].body.toString(), '{}');

  for (const [route, options, status] of [
    [operation, { method: 'POST', body: '{}' }, 400],
    [operation, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'https://foreign.example' }, body: '{}' }, 404],
    ['/workspace-connection/core/workspace/v1/drafts/resources/artifact', {}, 404],
    ['/workspace-connection/core/workspace/v1/%2e%2e/operations', {}, 404],
    [operation, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: 'x'.repeat(65537) }, 413],
  ]) assert.equal((await hit(route, options)).status, status);
  assert.equal(seen.length, 3);

  const bootstrap = '/workspace-connection/core/.well-known/workspace';
  const navigation = await new Promise((resolve, reject) => {
    get(gateway.origin + bootstrap, { headers: { 'Sec-Fetch-Mode': 'navigate' } }, response => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject);
  });
  assert.equal(navigation, 404);
  assert.equal(seen.length, 3);
  const activeMetadata = await hit(bootstrap);
  assert.equal(activeMetadata.status, 502);
  assert.deepEqual(await activeMetadata.json(), { code: 'unavailable' });
  const bytes = await hit('/workspace-connection/core/workspace/v1/drafts/resources/artifact/draft/revisions/r1/bytes/sha256%3A00');
  assert.equal(bytes.status, 200);
  assert.equal(bytes.headers.get('content-type'), 'application/octet-stream');
  assert.equal(bytes.headers.get('content-disposition'), 'attachment');
  assert.match(bytes.headers.get('content-security-policy'), /sandbox/);
  assert.equal(await bytes.text(), '<p>fixture</p>');
});
