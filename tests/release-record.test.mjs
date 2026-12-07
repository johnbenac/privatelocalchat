// The public release record (docs/RELEASE-RECORD.md): one static file, shipped at /release-record.json by the site target only.
// The shape and rules below follow the family's release record contract (a closed record: unknown fields are refused); the contract's own validator is run by hand
// (docs/RELEASE-RECORD.md) because it lives in another repository and this suite reads nothing outside the clone.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,rmSync,existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';

const root=path.resolve('.');
const text=readFileSync('release-record.json','utf8');
const rec=JSON.parse(text);
const dirs=[];test.after(()=>{for(const d of dirs)rmSync(d,{recursive:true,force:true});});
const HEX40=/^[0-9a-f]{40}$/,HEX64=/^[0-9a-f]{64}$/;
const urls=(o)=>Object.values(o).flatMap(v=>typeof v==='string'&&/^https?:/.test(v)?[v]:v&&typeof v==='object'?urls(v):[]);

test('the record has exactly the contract\'s fields',()=>{
  assert.deepEqual(Object.keys(rec),['version','product','release','licence','source','notices','packages','models']);
  assert.equal(rec.version,1);
  assert.deepEqual(Object.keys(rec.product),['id','name','site_url','repository_url']);
  assert.deepEqual(Object.keys(rec.release),['version','released_at','commit','reported_at_url']);
  assert.deepEqual(Object.keys(rec.source),['archive_url','file_name','sha256','bytes']);
  assert.deepEqual(Object.keys(rec.notices),['page_url','notice_file_url','components_url']);
  assert.ok(Buffer.byteLength(text)<65536&&!text.startsWith('﻿')&&text.endsWith('\n'));
});

test('it states the licence the repository carries and a released commit that is in this history',()=>{
  assert.equal(rec.licence.spdx,'AGPL-3.0-only');
  assert.ok(/GNU AFFERO GENERAL PUBLIC LICENSE/.test(readFileSync('LICENSE','utf8')));
  assert.match(rec.release.commit,HEX40);
  let known=true;try{execFileSync('git',['cat-file','-e',rec.release.commit+'^{commit}'],{stdio:'pipe'});}catch{known=false;}   // a shallow clone may not hold it
  if(known)execFileSync('git',['merge-base','--is-ancestor',rec.release.commit,'HEAD'],{stdio:'pipe'});
  assert.equal(rec.source.file_name,decodeURIComponent(rec.source.archive_url.split('/').pop()),'the file name is the last segment of the archive address');
  assert.ok(rec.source.archive_url.includes(rec.release.commit),'the source archive is the one of the released commit');
  assert.match(rec.source.sha256,HEX64);assert.ok(Number.isInteger(rec.source.bytes)&&rec.source.bytes>0);
});

test('every address is canonical https: no query, no fragment, no port, a path',()=>{
  for(const u of urls(rec)){const p=new URL(u);assert.equal(p.href,u,u);assert.equal(p.protocol,'https:');assert.ok(!p.search&&!p.hash&&!p.port&&p.pathname.length>0,u);}
});

test('every model has a credit, a licence, a pinned revision and a notice with its digest, and the catalogue\'s pins are listed',async()=>{
  const seen=new Set();
  for(const m of rec.models){
    for(const k of ['name','revision','origin','publisher_credit','licence_name'])assert.ok(typeof m[k]==='string'&&m[k].trim()===m[k]&&m[k].length>0&&!/[\n\r\t]/.test(m[k]),m.name+' '+k);
    assert.match(m.notice_sha256,HEX64);assert.equal(m.route,'cdn');assert.equal(m.route_host,'cdn.aiofourown.com');
    assert.ok(m.notice_url.includes(m.revision),m.name+': the notice is the one of this revision');
    const id=m.name+'|'+m.revision;assert.ok(!seen.has(id),'once only: '+id);seen.add(id);
  }
  const {CATALOG_DATA}=await import('../runtime/providers/catalog-data.mjs');
  const {LFM}=await import('../runtime/providers/catalog-tiers.mjs');
  const pinned=Object.values(CATALOG_DATA).flatMap(d=>d.dir?[d.dir.split('/')[1]]:[]);
  assert.ok(pinned.length>=4);
  // The record lists exactly what the app OFFERS. A withheld model (lfm: still pinned in the catalogue data, not offered) is not in it; every other catalogue pin is.
  const WITHHELD=[LFM.sourceRevision];
  for(const rev of pinned.filter(r=>!WITHHELD.includes(r)))assert.ok(rec.models.some(m=>m.revision===rev),'the catalogue pin '+rev+' is in the record');
  for(const rev of WITHHELD)assert.ok(!rec.models.some(m=>m.revision===rev),'a withheld model is not in the record: '+rev);
  assert.ok(!/LFM|Liquid/i.test(JSON.stringify(rec.models)));
  // the voices and the search model are offered too (their pins are outside the tier catalogue)
  assert.deepEqual(rec.models.map(m=>m.name).sort(),['Granite 4.0 H 1B, Q4_K_M','Granite 4.0 H 350M, Q4_K_M','Kitten TTS Nano 0.8, int8','Kokoro-82M v1.0, ONNX q8','Qwen3.5-2B, Q4_0','Qwen3.5-9B, q4f16_1 (MLC)','Qwen3.5-9B, q4f32_1 (MLC)','SmolLM2-135M-Instruct, Q4_K_M','Whisper tiny.en, ONNX Q8','mdbr-leaf-ir, int8 ONNX'].sort());
});

test('the record names no board card and no project of origin',()=>{
  assert.ok(!/\bT\d{3,5}\b|\bboard\b|cosmoshot/i.test(text));
});

test('only the site target ships it, at the root, and the saved copy of the app leaves it out',()=>{
  const build=(extra)=>{
    const dir=mkdtempSync(path.join(root,'.tmp-record-'));dirs.push(dir);
    const e={...process.env};for(const k of ['TARGET','SITE_DIR','DEPLOY_BRANCH','GITHUB_REF_NAME','SITE_JSON_PATH','RELEASE_VERSION'])delete e[k];
    execFileSync('node',['scripts/build.mjs'],{stdio:'pipe',env:{...e,...extra,GITHUB_SHA:'c'.repeat(40),SOURCE_DATE_EPOCH:'1',BUILD_OUT_DIR:path.relative(root,dir)}});
    return dir;
  };
  const site=build({SITE_DIR:'tests/fixtures/site',DEPLOY_BRANCH:'main'});
  assert.equal(readFileSync(path.join(site,'release-record.json'),'utf8'),text);
  assert.ok(!readFileSync(path.join(site,'sw.js'),'utf8').includes('release-record.json'),'not in the saved list');
  for(const target of ['app','runkit'])assert.ok(!existsSync(path.join(build({TARGET:target}),'release-record.json')),target+' carries none');
});
