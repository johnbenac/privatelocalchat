// A saved choice that names a model this version no longer offers (lfm): the choice is kept, the page says so plainly, the starting model stands in,
// nothing is written and nothing switches to a provider; downloaded files of it can still be listed and removed.
import './helpers/install-app-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createModelHost} from '../runtime/providers/model-host.mjs';
import {languageRows,withheldRows,withheldChoiceNote} from '../chat/models/models-view.mjs';
const GPU={webgpu:{available:true,shaderF16:true},wasm:{available:true,simd:true},deviceMemoryGB:8};
const store=(seed)=>{const m=new Map(Object.entries(seed));return {m,s:{getItem:(k)=>m.get(k)??null,setItem:(k,v)=>m.set(k,v)}};};
const host=async(settings)=>{const h=createModelHost({envProbe:async()=>GPU,userAgent:()=>'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0',settings,createWorker:()=>{throw new Error('no worker');}});try{await h.init();}catch{}return h;};
const SAVED=JSON.stringify({tier:'lfm',chosenBy:'human',at:7});

test('saved choice names lfm: kept byte for byte, says "not available in this version", nearest local model stands in',async()=>{
  const {m,s}=store({'plc.models.v1':SAVED});
  const h=await host(s);const st=h.getState();
  assert.equal(st.selection.tier,'light');assert.equal(st.selection.chosenBy,'default');
  assert.equal(m.get('plc.models.v1'),SAVED);
  const note=withheldChoiceNote(st);
  assert.match(note,/^LFM2\.5-2\.6B \(Liquid\) is not available in this version\. Your choice is kept\./);
  assert.match(note,/Qwen3\.5-2B/);
  assert.ok(!languageRows(st).some(r=>r.id==='lfm'),'it is not in the model lists');
  assert.equal(withheldChoiceNote(await host(store({}).s)),null,'no note without such a choice');
});

test('files of a withheld model on the device are listed to be removed, and never offered',async()=>{
  const h=await host(store({}).s);const st=h.getState();
  assert.deepEqual(withheldRows(st),[],'nothing on the device: nothing shown');
  const withFiles=structuredClone(st);withFiles.withheld.lfm.install={state:'complete',ok:true,bytesPresent:1367000000};
  const rows=withheldRows(withFiles);
  assert.equal(rows.length,1);assert.deepEqual([rows[0].id,rows[0].withheld,rows[0].inUse,rows[0].bytesOnDevice],['lfm',true,false,1367000000]);
  assert.match(rows[0].note,/not available in this version/);
  assert.ok(!languageRows(withFiles).some(r=>r.id==='lfm'));
  await assert.rejects(()=>h.load('lfm'),{code:'tier-withheld'});
});
