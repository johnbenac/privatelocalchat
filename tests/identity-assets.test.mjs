import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'acorn';
import { runInNewContext } from 'node:vm';
import { startServer } from '../scripts/serve.mjs';
import { identitySiteConfig } from './helpers/identity-site.mjs';

const entryPaths = ['vendor/identity/issuer-client/client.mjs', 'vendor/identity/issuer-verifier/issuer.mjs'];

async function listFiles(dir, base = dir) {
  const files = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) files.push(...await listFiles(file, base));
    else files.push(path.relative(base, file));
  }
  return files;
}

/** The hosted copy's own packages (scripts/hosted-module.mjs), in the page's one import map in every build. */
const hostedScope = release => {
  const base = release + 'vendor/hosted-copy/', noble = base + 'library/profile/vendor/noble/';
  return { [base]: { '@noble/': noble, [base + 'library/profile/vendor/node_modules/@noble/']: noble } };
};

test('a configured site ships exactly the verified identity import closure and saves it offline', async () => {
  const work = path.resolve('work');
  await mkdir(work, { recursive: true });
  const scratch = await mkdtemp(path.join(work, 'identity-assets-'));
  try {
    const out = path.join(scratch, 'build');
    const siteConfig = await identitySiteConfig(scratch);
    const commit = '1'.repeat(40);
    execFileSync(process.execPath, ['scripts/build.mjs'], {
      env: {
        ...process.env, TARGET: 'site', DEPLOY_BRANCH: 'main', GITHUB_SHA: commit,
        BUILD_OUT_DIR: out, SITE_DIR: 'tests/fixtures/site', SITE_CONFIG_PATH: siteConfig
      },
      stdio: 'pipe'
    });
    const release = '/releases/' + commit + '/';
    const html = await readFile(path.join(out, 'index.html'), 'utf8');
    const [mapTag, mapJson] = /<script type="importmap">(.*?)<\/script>/.exec(html);
    assert.ok(html.indexOf(mapTag) < html.indexOf('<script type="module"'));
    const { scopes, imports } = JSON.parse(mapJson);
    assert.equal(imports, undefined);
    const scope = release + 'vendor/identity/issuer-verifier/';
    const originalNoble = scope + 'profile/vendor/node_modules/@noble/';
    const publicNoble = scope + 'profile/vendor/noble/';
    assert.deepEqual(scopes, {
      [scope]: { '@noble/': publicNoble, [originalNoble]: publicNoble },
      ...hostedScope(release)
    });

    const pending = entryPaths.map(file => release + file);
    const loaded = new Set();
    while (pending.length) {
      const file = pending.pop();
      if (loaded.has(file)) continue;
      loaded.add(file);
      const source = await readFile(path.join(out, file), 'utf8');
      const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module' });
      for (const { source: imported } of ast.body) {
        if (!imported) continue;
        const name = imported.value;
        if (name.startsWith('.')) {
          const resolved = path.posix.join(path.posix.dirname(file), name);
          pending.push(resolved.startsWith(originalNoble)
            ? publicNoble + resolved.slice(originalNoble.length)
            : resolved);
          continue;
        }
        assert.ok(file.startsWith(scope) && name.startsWith('@noble/'), file + ' imports ' + name);
        pending.push(scopes[scope]['@noble/'] + name.slice('@noble/'.length));
      }
    }

    const identityDir = path.join(out, release, 'vendor/identity');
    const actual = (await listFiles(identityDir)).map(file => release + 'vendor/identity/' + file);
    assert.deepEqual(actual.filter(file => /\.m?js$/.test(file)).sort(), [...loaded].sort());
    assert.deepEqual(actual.filter(file => !/\.m?js$/.test(file)).sort(), [
      ...['issuer-client', 'issuer-verifier'].flatMap(name =>
        ['LICENSE', 'NOTICE.md'].map(file => release + 'vendor/identity/' + name + '/' + file)),
      ...['ciphers', 'curves', 'hashes', 'post-quantum'].map(name => scopes[scope]['@noble/'] + name + '/LICENSE')
    ].sort());

    const { components } = JSON.parse(await readFile('vendor.lock.json', 'utf8'));
    const pins = new Map(components.filter(({ path }) => path.startsWith('vendor/identity/'))
      .flatMap(({ path, files }) => Object.entries(files).map(([file, digest]) => [release + path + '/' + file, digest])));
    const sw = await readFile(path.join(out, 'sw.js'), 'utf8');
    assert.equal(await readFile(path.join(out, 'connect', 'return.html'), 'utf8'), html);
    await assert.rejects(readFile(path.join(out, '_redirects')), { code: 'ENOENT' });
    assert.doesNotMatch(sw, /"\/connect\/return\.html"/);
    const { server, port } = await startServer({ dir: out, quiet: true });
    try {
      const origin = 'http://127.0.0.1:' + port;
      const url = origin + '/connect/return?code=synthetic-code&state=synthetic-state';
      const response = await fetch(url, { redirect: 'manual', headers: { 'If-None-Match': '*' } });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get('location'), null);
      assert.equal(response.headers.get('cache-control'), 'no-store');
      assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(await response.text(), html);

      let fetchListener;
      runInNewContext(sw, {
        URL,
        location: { origin },
        self: { addEventListener(type, listener) { if (type === 'fetch') fetchListener = listener; } }
      });
      fetchListener({
        request: { url, method: 'GET', mode: 'navigate' },
        respondWith() { assert.fail('callback must bypass the service worker'); }
      });
    } finally {
      await new Promise(resolve => server.close(resolve));
    }
    const saved = new Set(JSON.parse(/const SHELL=(\[.*?\])\.filter/s.exec(sw)[1]));
    const releaseManifest = JSON.parse(await readFile(path.join(out, release, 'release.json'), 'utf8'));
    const retained = new Map(releaseManifest.files.map(({ path, sha256 }) => [release + path, sha256]));
    const flow = release + 'chat/connections/identity-flow.mjs';
    assert.ok(saved.has(flow) && retained.has(flow), flow);
    for (const file of actual) {
      const digest = createHash('sha256').update(await readFile(path.join(out, file))).digest('hex');
      const source = file.startsWith(publicNoble)
        ? originalNoble + file.slice(publicNoble.length)
        : file;
      assert.equal(digest, pins.get(source), file);
      assert.ok(!file.includes('/node_modules/'), file);
      assert.ok(saved.has(file), file);
      assert.equal(retained.get(file), digest, file);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});

test('neutral builds omit the identity map and packages even with a configured list', async () => {
  const work = path.resolve('work');
  await mkdir(work, { recursive: true });
  const scratch = await mkdtemp(path.join(work, 'identity-neutral-'));
  try {
    const siteConfig = await identitySiteConfig(scratch);
    for (const target of ['app', 'runkit']) {
      const out = path.join(scratch, target);
      const commit = '1'.repeat(40);
      execFileSync(process.execPath, ['scripts/build.mjs'], {
        env: {
          ...process.env, TARGET: target, DEPLOY_BRANCH: 'main', GITHUB_SHA: commit,
          BUILD_OUT_DIR: out, SITE_DIR: '', SITE_CONFIG_PATH: siteConfig
        },
        stdio: 'pipe'
      });
      const html = await readFile(path.join(out, 'index.html'), 'utf8');
      await assert.rejects(readFile(path.join(out, 'connect', 'return.html')), { code: 'ENOENT' });
      assert.doesNotMatch(await readFile(path.join(out, 'sw.js'), 'utf8'), /\/connect\/return/);
      assert.doesNotMatch(html, /vendor\/identity|identityProviders|issuer\.example\.test/);
      assert.deepEqual(JSON.parse(/<script type="importmap">(.*?)<\/script>/.exec(html)[1]), { scopes: hostedScope('/releases/' + commit + '/') });
      const manifest = JSON.parse(await readFile(path.join(out, 'releases', commit, 'release.json'), 'utf8'));
      const paths = manifest.files.map(({ path }) => path);
      assert.ok(paths.every(path => !path.startsWith('vendor/identity/')));
      assert.deepEqual(paths.filter(path => path.startsWith('chat/connections/')),
        ['chat/connections/link-store.mjs']);
    }
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
});
