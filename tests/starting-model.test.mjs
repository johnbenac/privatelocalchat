// The model pill shows the model that is present when the person has chosen none (chat/models/starting-model.mjs).
import './helpers/install-app-config.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {chooseStartingTier,probeServedTiers} from '../chat/models/starting-model.mjs';
import {legacyCatalog} from '../runtime/providers/catalog.mjs';
import {createModelHost} from '../runtime/providers/model-host.mjs';

const START={tier:'light',chosenBy:'default'};

test('nothing chosen, the starting model absent, the tiny one present: the tiny one',()=>{
  assert.equal(chooseStartingTier({selection:START,served:{nano:true}}),'nano');
  assert.equal(chooseStartingTier({selection:START,installed:{nano:true}}),'nano');
});
test('a model saved on the device wins over one that is only served',()=>{
  assert.equal(chooseStartingTier({selection:START,installed:{mini:true},served:{nano:true}}),'mini');
});
test('the person\'s own choice is never replaced, present or not',()=>{
  assert.equal(chooseStartingTier({selection:{tier:'light',chosenBy:'human'},installed:{nano:true},served:{nano:true}}),null);
});
test('the starting model is kept when it is present, installed or served',()=>{
  assert.equal(chooseStartingTier({selection:START,installed:{light:true,nano:true}}),null);
  assert.equal(chooseStartingTier({selection:START,served:{light:true,nano:true}}),null);
});
test('nothing present: no change, so the starting model and its "Not downloaded" state stand',()=>{
  assert.equal(chooseStartingTier({selection:START}),null);
  assert.equal(chooseStartingTier({selection:START,installed:{},served:{}}),null);
});
test('a model this device cannot run, or the private one, is not taken',()=>{
  assert.equal(chooseStartingTier({selection:START,served:{nano:true},supported:t=>t!=='nano'}),null);
  assert.equal(chooseStartingTier({selection:START,installed:{nano:true},exclude:['nano']}),null);
});
test('the answer is a tier of the local models only: no provider can come out of it',()=>{
  const tiers=Object.keys(legacyCatalog().tiers);
  for(const served of [{nano:true},{default:true},{light:true}]){const t=chooseStartingTier({selection:{tier:'granite',chosenBy:'default'},served});assert.ok(t===null||tiers.includes(t));}
});

const files={light:[{url:'/models/a/1.gguf',bytes:10,scope:'x'}],nano:[{url:'/models/n/1.gguf',bytes:5,scope:'x'}],far:[{url:'https://cdn.example.org/m/1',bytes:5,scope:'x'}],
  big:[{url:'/models/b/1',bytes:1,scope:'x'},{url:'/models/b/2',bytes:99,scope:'x'},{url:'/models/b/w.wasm',bytes:7,scope:'webllm/wasm'}]};
const O='http://localhost:1';
const fetcher=(have)=>async(url,opts)=>{const u=new URL(url);assert.equal(opts.method,'HEAD');const size=have.get(u.pathname);return size===undefined?new Response(null,{status:404}):new Response(null,{status:200,headers:{'content-length':String(size)}});};
test('only the files the host answers for count, and a source elsewhere is never asked',async()=>{
  const asked=[];const have=new Map([['/models/n/1.gguf',5],['/models/b/1',1],['/models/b/2',98]]);
  const f=async(u,o)=>{asked.push(u);return fetcher(have)(u,o);};
  const r=await probeServedTiers({tiers:['light','nano','far','big'],tierFiles:t=>files[t],origin:O,fetcher:f});
  assert.deepEqual(r,{light:false,nano:true,far:false,big:false},'a wrong size is not the pinned file');
  assert.ok(asked.every(u=>u.startsWith(O+'/')),'only the page\'s own host: '+asked);
  assert.ok(!asked.some(u=>u.endsWith('.wasm')),'the app\'s own runtime file is not a model file');
});
test('an unreachable host means not served, never an error',async()=>{
  const r=await probeServedTiers({tiers:['nano'],tierFiles:t=>files[t],origin:O,fetcher:async()=>{throw new TypeError('Failed to fetch');}});
  assert.deepEqual(r,{nano:false});
});

test('a fetcher that never answers (and ignores its signal) is not served, within the timeout',async()=>{
  const t0=Date.now();
  const r=await probeServedTiers({tiers:['nano'],tierFiles:t=>files[t],origin:O,fetcher:()=>new Promise(()=>{}),timeoutMs:150});
  assert.deepEqual(r,{nano:false});
  assert.ok(Date.now()-t0<2000,'gave up in time');
});

test('applying the pick through the real host writes nothing the person did not choose',async()=>{
  const m=new Map();const written=[];
  const settings={getItem:k=>m.get(k)??null,setItem:(k,v)=>{written.push(k);m.set(k,v);}};
  const GPU={webgpu:{available:true,shaderF16:true},wasm:{available:true,simd:true},deviceMemoryGB:4};
  const h=createModelHost({envProbe:async()=>GPU,userAgent:()=>'Mozilla/5.0 (X11; Linux x86_64) Chrome/140.0',settings,createWorker:()=>{throw new Error('no worker');}});
  try{await h.init();}catch{}
  assert.deepEqual([h.getState().selection.tier,h.getState().selection.chosenBy],['light','default']);
  assert.equal(chooseStartingTier({selection:h.getState().selection,served:{nano:true}}),'nano');
  assert.deepEqual(written,[],'init wrote no choice');
});
