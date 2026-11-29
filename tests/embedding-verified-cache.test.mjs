import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {createVerifiedModelCache} from '../ops/embedding/verified-model-cache.mjs';

const modelBase='https://models.example.test/memory/79cbff1e617b319a/';
const key=modelBase+'embed/config.json';
const correct=await readFile(new URL('./fixtures/embedding/config.json',import.meta.url));
const changed=Buffer.from(correct);
changed[0]^=1;

function harness(body,initial){
  const entries=new Map(initial?[[key,new Response(initial)]]:[]);
  let fetches=0;
  const storage={open:async()=>({
    match:async url=>entries.get(url)?.clone(),
    put:async (url,response)=>{entries.set(url,response.clone());}
  })};
  const open=()=>createVerifiedModelCache({
    modelBase,cacheStorage:storage,
    fetchFile:async()=>{fetches++;return new Response(body);}
  });
  return {open,entries,fetches:()=>fetches};
}

for(const [label,body,error] of [
  ['changed byte',changed,/checksum/],
  ['short file',correct.subarray(1),/wrong size/],
  ['wrong file',Buffer.alloc(correct.length,42),/checksum/]
]){
  test(`refuses and does not cache a ${label}`,async()=>{
    const fixture=harness(body);
    await assert.rejects(fixture.open().match(key),error);
    assert.equal(fixture.entries.size,0);
  });
}

test('refuses old unchecked cache bytes and unlisted requests',async()=>{
  const fixture=harness(correct,changed);
  const cache=fixture.open();
  await assert.rejects(cache.match(key),/checksum/);
  await assert.rejects(cache.fetch(modelBase+'embed/extra.bin'),/outside its manifest/);
  assert.equal(fixture.fetches(),0);
});

test('parallel readers receive independent verified responses and preserve the offline entry',async()=>{
  for(let round=0;round<20;round++){
    const fixture=harness(correct);
    const caches=[fixture.open(),fixture.open()];
    const copies=await Promise.all(Array.from({length:8},(_,index)=>caches[index%2].match(key)));
    for(const response of copies)assert.deepEqual(Buffer.from(await response.arrayBuffer()),correct);
    assert.equal(fixture.fetches(),2);
    assert.deepEqual(Buffer.from(await (await fixture.open().match(key)).arrayBuffer()),correct);
    assert.equal(fixture.fetches(),2);
  }
});

test('the shipped worker embeds every publisher data-file pin',async()=>{
  const publisher=JSON.parse(await readFile(new URL('../ops/cloudflare/memory-models.json',import.meta.url)));
  const worker=await readFile(new URL('../chat/vendor/embedding/worker.js',import.meta.url),'utf8');
  const modelFiles=publisher.memory_search.files.filter(({path})=>path.startsWith('embed/'));
  assert.equal(modelFiles.length,6);
  for(const {path,bytes,sha256} of modelFiles){
    assert.ok(worker.includes(path)&&worker.includes(String(bytes))&&worker.includes(sha256),path);
  }
});
