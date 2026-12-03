import './helpers/install-app-config.mjs'; // the model sources the build writes into the page (docs/APP-CONFIG.md)
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir,stat} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createSender} from '../chat/core/sender.mjs';
const html=await readFile('index.html','utf8');
test('legacy storage keys are preserved and obsolete notice is removed',()=>{
 assert.match(html,/const CONFIG_KEY = 'chatConfig'/);assert.match(html,/const THREAD_KEY = 'chatThreads'/);
 assert.ok(!/migration-warning-banner|cutover is April/.test(html));
});
test('inline application script remains valid JavaScript',()=>{
 for(const match of html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/g)){if(/application\/ld\+json/.test(match[0].slice(0,match[0].indexOf('>'))))JSON.parse(match[1]);else if(match[1].trim())execFileSync('node',['--check','--input-type=commonjs'],{input:match[1]});}
});
test('local inference gates API requests and supports cancellation',{timeout:5000},async t=>{
 const messages=[{role:'user',content:'A local test prompt'}];
 const controller=new AbortController();
 let hold=false;
 const before=Object.getOwnPropertyDescriptor(globalThis,'window');
 Object.defineProperty(globalThis,'window',{configurable:true,value:{localModels:{
  mode:'local',
  async generate(input,{signal,onToken}) {
   assert.deepEqual(input,messages);
   assert.equal(signal,controller.signal);
   if(hold) {
    return new Promise((_resolve,reject)=>{
     signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
     onToken('Local draft');
    });
   }
   onToken('Local response');
   return 'Local response';
  }
 }}});
 t.after(()=>before ? Object.defineProperty(globalThis,'window',before) : delete globalThis.window);
 const fetch=t.mock.method(globalThis,'fetch',()=>assert.fail('local inference must never fetch from a provider'));
 const sender=createSender({
  modelLabel:()=> 'Test local model',
  provider:{get config(){assert.fail('local inference must never read provider settings');}},
  docsUi:{apiMessages(){assert.fail('local inference must never prepare provider messages');}}
 });
 const tokens=[];
 const result=await sender.sendToApi(messages,controller.signal,text=>tokens.push(text));
 assert.deepEqual(result,{text:'Local response',finishReason:'stop'});
 assert.deepEqual(tokens,['Local response']);
 hold=true;
 const canceled=sender.sendToApi(messages,controller.signal,()=>{
  tokens.push('cancel');
  controller.abort();
 });
 await assert.rejects(canceled,{name:'AbortError'});
 assert.deepEqual(tokens,['Local response','cancel']);
 assert.equal(fetch.mock.callCount(),0);
 assert.match(html,/generationController\?\.abort\(\)/);
 const bridge=await readFile('local-models.js','utf8');
 assert.match(bridge,/call.done/);assert.match(bridge,/attempt-completed/);
 assert.doesNotMatch(bridge,/fetch\([^)]*chat\/completions/);
});
test('deployment branches have separate projects and deployment follows validation',async()=>{
 const ci=await readFile('.github/workflows/deploy.yml','utf8');
 assert.match(ci,/project=privatelocalchat\n/);assert.match(ci,/project=privatelocalchat-dev\n/);
 assert.ok(ci.indexOf('run: npm test')<ci.indexOf('npx wrangler pages deploy'));
 assert.match(ci,/cancel-in-progress: false/);assert.match(ci,/Skipping superseded commit/);
});

test('offline navigation responses discard redirect metadata',async()=>{
 const sw=await readFile('scripts/service-worker.js','utf8');
 assert.match(sw,/cache.put\(url,new Response\(response.body/);
 assert.match(sw,/new Response\(saved.body,\{status:200,headers:saved.headers\}\)/);
});
