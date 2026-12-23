// runtime/providers is a read-only copy of the published package model-runtime (owner plc), and tools/vendor-check is a read-only copy of
// the package vendor-check (owner devops): see /cosmoshot/tools/docs/VENDORING.md and tools/vendor-check/VENDORING.md. vendor.lock.json pins
// each by exact version and SHA-256 of every file. The check itself is the vendored tool; PLC holds no copy of its rule. An edited, added or
// removed file in either folder, or a change that was not published as a new version and pinned, fails here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import path from 'node:path';

const TOOL='tools/vendor-check/vendor_check.py';
const run=(args)=>spawnSync('python3',['-I',TOOL,...args],{encoding:'utf8',env:{...process.env,PYTHONDONTWRITEBYTECODE:'1'}});
const lock=JSON.parse(readFileSync('vendor.lock.json','utf8'));

test('the lock pins every component by an exact version and a package SHA-256',()=>{
  assert.equal(lock.schema,'aiofourown-vendor-lock/1');
  const byName=Object.fromEntries(lock.components.map((c)=>[c.name,c]));
  assert.deepEqual(Object.keys(byName).sort(),['authored-profiles','connection-registry','connector-browser-esm','delivery-tooling','hosted-copy-browser','issuer-client','issuer-verifier','model-runtime','private-exchange','resource-profiles-validator','vendor-check','voice-loop']);
  for(const [name,owner,vendored] of [['authored-profiles','cosmogenitor','vendor/authored-profiles'],['model-runtime','plc','runtime/providers'],['vendor-check','devops','tools/vendor-check'],['delivery-tooling','devops','tools/delivery-tooling'],['voice-loop','plc','runtime/voice-loop']]){
    const c=byName[name];
    assert.equal(c.owner,owner);assert.equal(c.path,vendored);
    assert.match(c.version,/^\d+\.\d+\.\d+$/,name+': an exact version, never a range or latest');
    assert.match(c.tree_sha256,/^[0-9a-f]{64}$/);
    assert.match(c.package.sha256,/^[0-9a-f]{64}$/);
    assert.equal(c.package.file,`${name}-${c.version}.tar.gz`);
  }
  for (const [name, version] of [['issuer-client', '0.1.0-draft.2'], ['issuer-verifier', '0.1.0-draft.1']]) {
    const issuer = byName[name];
    assert.equal(issuer.owner, 'platform');
    assert.equal(issuer.path, `vendor/identity/${name}`);
    assert.equal(issuer.version, version);
    assert.equal(issuer.license, 'AGPL-3.0-only');
    assert.equal(issuer.package.file, `${name}-${issuer.version}.tar.gz`);
    assert.match(issuer.package.sha256, /^[0-9a-f]{64}$/);
  }
  const hosted = byName['hosted-copy-browser'];
  assert.equal(hosted.owner, 'platform'); assert.equal(hosted.path, 'vendor/hosted-copy'); assert.equal(hosted.license, 'AGPL-3.0-only');
  assert.ok(hosted.version.endsWith(hosted.note.match(/commit ([0-9a-f]{40})/)[1].slice(0, 8)), 'the version names the commit');
  assert.equal(hosted.package.file, `hosted-copy-browser-${hosted.version}.tar.gz`); assert.match(hosted.package.sha256, /^[0-9a-f]{64}$/);
  const registry = byName['connection-registry'];
  assert.equal(registry.owner, 'platform');
  assert.equal(registry.version, '1.0.0');
  assert.equal(registry.path, 'vendor/connection-registry');
  assert.equal(registry.license, 'AGPL-3.0-only');
  assert.equal(registry.package.file, 'connection-registry-1.0.0.tar.gz');
  assert.match(registry.package.sha256, /^[0-9a-f]{64}$/);
  const validator = byName['resource-profiles-validator'];
  assert.equal(validator.owner,'platform');
  assert.equal(validator.version,'0.1.0-draft.7');
  assert.equal(validator.path,'vendor/resource-profiles-validator');
  assert.match(validator.package.sha256,/^[0-9a-f]{64}$/);
});

test('T816 pins the complete Platform browser source archive and keeps its import paths', async () => {
  const connector = lock.components.find(component => component.name === 'connector-browser-esm');
  assert.equal(connector.owner, 'platform');
  assert.equal(connector.path, 'vendor/connector-browser-esm');
  assert.equal(connector.version, '0.1.0-b8ff011c');
  assert.equal(connector.license, 'AGPL-3.0-only');
  assert.match(connector.note, /b8ff011c1403a425aa76a37cef155ae3cd1d0712/);
  assert.deepEqual(connector.package, {
    type: 'generic',
    file: 'connector-browser-esm-0.1.0-b8ff011c.tar.gz',
    sha256: '8a2a8a96f6ad55c05a8b63bcf9b40fc377a0ff44387614156cbd349f8026186b'
  });
  assert.deepEqual(Object.keys(connector.files).sort(), [
    'LICENSE',
    'NOTICE',
    'SHA256SUMS',
    'contracts/connections/0.1.0-draft.4/registry.mjs',
    'contracts/connectors/0.1.0-draft.1/connector.mjs',
    'contracts/resource-profiles/0.1.0-draft.6/validate.mjs',
    'contracts/state-source/0.1.0-draft.2/source.mjs',
    'foundation/connectors/http-feed.mjs'
  ]);
  const { registeredHttpFeed } = await import('../vendor/connector-browser-esm/foundation/connectors/http-feed.mjs');
  assert.equal(typeof registeredHttpFeed, 'function');
});

test('every vendored file matches its pin: nothing edited, added or removed in runtime/providers, tools/vendor-check or vendor/authored-profiles',()=>{
  const r=run(['check','--root','.']);
  assert.equal(r.status,0,r.stdout+r.stderr);
});

test('negative control: the same tool refuses an edited, an added and a removed file, and names it',()=>{
  const root=mkdtempSync(path.join(tmpdir(),'plc-vendor-'));
  try{
    mkdirSync(path.join(root,'vend/sub'),{recursive:true});
    writeFileSync(path.join(root,'vend/a.mjs'),'one');writeFileSync(path.join(root,'vend/sub/b.mjs'),'two');
    const pin=run(['pin','--root',root,'--name','probe','--owner','plc','--version','1.0.0','--path','vend','--license','AGPL-3.0']);
    assert.equal(pin.status,0,pin.stdout+pin.stderr);
    assert.equal(run(['check','--root',root]).status,0);
    writeFileSync(path.join(root,'vend/a.mjs'),'edited');
    let r=run(['check','--root',root]);assert.equal(r.status,1);assert.match(r.stdout+r.stderr,/a\.mjs/);
    writeFileSync(path.join(root,'vend/a.mjs'),'one');
    writeFileSync(path.join(root,'vend/new.mjs'),'x');
    r=run(['check','--root',root]);assert.equal(r.status,1);assert.match(r.stdout+r.stderr,/new\.mjs/);
    rmSync(path.join(root,'vend/new.mjs'));rmSync(path.join(root,'vend/sub/b.mjs'));
    r=run(['check','--root',root]);assert.equal(r.status,1);assert.match(r.stdout+r.stderr,/b\.mjs/);
  }finally{rmSync(root,{recursive:true,force:true});}
});
