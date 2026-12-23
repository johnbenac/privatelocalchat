// Platform's module in a build (scripts/hosted-module.mjs): the pinned one, and exactly what its entry imports.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { buildHostedModule, hostedModuleSource, withScopes } from '../scripts/hosted-module.mjs';

const NOBLE = 'library/profile/vendor/node_modules/@noble/hashes';
function folder(t, files) {
  const dir = mkdtempSync(path.join(tmpdir(), 'plc-hosted-module-')); t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [file, text] of Object.entries(files)) { mkdirSync(path.dirname(path.join(dir, file)), { recursive: true }); writeFileSync(path.join(dir, file), text); } return dir;
}

test('every build takes the vendored module, and CI refuses another one', async (t) => {
  assert.equal(hostedModuleSource({}), 'vendor/hosted-copy'); assert.equal(hostedModuleSource({ CI: 'true' }), 'vendor/hosted-copy'); assert.equal(await buildHostedModule('/nowhere', '/releases/x', null), null);
  const out = folder(t, {}), made = await buildHostedModule(out, '/releases/x'); for (const f of ['LICENSE', 'private-archive/hosted-protocol.mjs', 'library/profile/vendor/noble/post-quantum/ml-kem.js']) assert.ok(existsSync(path.join(out, 'vendor/hosted-copy', f)), f); assert.ok(existsSync(path.join(out, made.entry)));
  assert.equal(hostedModuleSource({ PLC_HOSTED_MODULE: '/a/foundation' }), '/a/foundation');
  for (const ci of [{ CI: 'true' }, { GITHUB_ACTIONS: 'true' }]) assert.throws(() => hostedModuleSource({ PLC_HOSTED_MODULE: '/a/foundation', ...ci }), /does not take an unpinned module/);
});

test('with a module: its imports and their licences are published, no more, and no published path holds node_modules', async (t) => {
  const source = folder(t, {
    'private-archive/hosted-browser.mjs': "import * as W from '../library/wire.mjs'; import {\n a,\n b\n} from './object-web.mjs';\nexport {c} from '../library/wire.mjs';\nexport const CODES = new Set(['answer_false']);\n", 'private-archive/object-web.mjs': 'export const a = 1, b = 2;\n', 'private-archive/README.md': 'no',
    'library/wire.mjs': "import {sha256} from './profile/vendor/node_modules/@noble/hashes/sha2.js';\nexport const c = sha256;\n", 'library/node-server.mjs': "import 'node:http';\n",
    [NOBLE + '/sha2.js']: "import { u } from '@noble/hashes/utils.js';\nexport const sha256 = u;\n", [NOBLE + '/utils.js']: 'export const u = 1;\n', [NOBLE + '/other.js']: 'no', [NOBLE + '/LICENSE']: 'MIT',
  }), out = folder(t, {}), made = await buildHostedModule(out, '/releases/abc', source), base = '/releases/abc/vendor/hosted-copy/', at = (f) => path.join(out, 'vendor/hosted-copy', f);
  assert.equal(made.entry, 'vendor/hosted-copy/private-archive/hosted-browser.mjs'); assert.ok(existsSync(path.join(out, made.entry)));
  for (const f of ['private-archive/object-web.mjs', 'library/wire.mjs', 'library/profile/vendor/noble/hashes/sha2.js', 'library/profile/vendor/noble/hashes/utils.js', 'library/profile/vendor/noble/hashes/LICENSE']) assert.ok(existsSync(at(f)), f);
  for (const f of ['library/node-server.mjs', 'private-archive/README.md', 'library/profile/vendor/noble/hashes/other.js', 'library/profile/vendor/node_modules']) assert.ok(!existsSync(at(f)), f);
  assert.equal(readFileSync(at('library/wire.mjs'), 'utf8'), readFileSync(path.join(source, 'library/wire.mjs'), 'utf8'), 'the files are not changed');
  assert.deepEqual(made.scopes, { [base]: { '@noble/': base + 'library/profile/vendor/noble/', [base + 'library/profile/vendor/node_modules/@noble/']: base + 'library/profile/vendor/noble/' } });
  const map = (tag) => JSON.parse(tag.match(/^<script type="importmap">(.*)<\/script>$/)[1]);
  assert.deepEqual(map(withScopes('', made.scopes)), { scopes: made.scopes }); assert.deepEqual(map(withScopes('<script type="importmap">{"scopes":{"/i/":{"a":"b"}}}</script>', made.scopes)), { scopes: { '/i/': { a: 'b' }, ...made.scopes } });
});

test('a module that imports something outside its folder stops the build', async (t) => {
  for (const from of ['node:fs', '../../secrets.mjs', 'left-pad']) await assert.rejects(buildHostedModule(folder(t, {}), '', folder(t, { 'private-archive/hosted-browser.mjs': `import x from '${from}';\n` })), /outside its folder/, from);
});
