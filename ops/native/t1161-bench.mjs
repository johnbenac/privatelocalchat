// T1161 stage 1: same-binary queue-policy benchmark of the instrumented dev native runtime on one GPU.
//
//   node ops/native/t1161-bench.mjs prepare   --dist dist --profile DIR --tier light     (downloads the model; no GPU load)
//   node ops/native/t1161-bench.mjs run       --dist dist --profile DIR --out DIR ...    (the measurement)
//   node ops/native/t1161-bench.mjs summarize --out DIR                                  (summary.json + table from run files)
//
// Five arms use ONE binary (the dev compat.wasm of dist/). The arm only changes the Emscripten ENV values
// PLC_WEBGPU_MAX_INFLIGHT / PLC_WEBGPU_SUBMIT_BATCH, which this tool writes into the served compat-worker.js
// (`var ENV={}` -> `var ENV={...}`, one exact replacement; both hashes are recorded). The native queue counters
// (diagnostics.webGpuQueue) must attest the policy of the arm or the run is refused. Prompts are greedy
// (temperature 0) so every arm must produce identical text and token counts; a difference is recorded, not hidden.
// Results are relative to the same binary: the dev build carries instrumentation and compiler-control padding.
import {chromium} from 'playwright';
import {readFile,writeFile,mkdir,readdir,stat,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const sh=promisify(execFile);
const sha=b=>createHash('sha256').update(b).digest('hex');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const median=a=>{if(!a.length)return null;const s=[...a].sort((x,y)=>x-y),m=s.length>>1;return s.length%2?s[m]:(s[m-1]+s[m])/2;};
const round=(x,d=2)=>x==null?null:Math.round(x*10**d)/10**d;
const exists=p=>access(p).then(()=>true,()=>false);
const ORIGIN='https://dev.privatelocal.chat';

// The five arms: same binary, same model, same prompts, only the two run-time queue knobs differ.
export const ARMS=[
 {id:'unbounded',label:'max in flight unbounded (0), batch 32',maxInflight:0,submitBatch:32},
 {id:'shipped',label:'max in flight 2, batch 32 (the shipped policy)',maxInflight:2,submitBatch:32},
 {id:'max4',label:'max in flight 4, batch 32',maxInflight:4,submitBatch:32},
 {id:'max8',label:'max in flight 8, batch 32',maxInflight:8,submitBatch:32},
 {id:'batch64',label:'max in flight 2, batch 64',maxInflight:2,submitBatch:64}
];
export const PROMPTS=[
 'Reply with one short sentence: what is two plus three?',
 'Recite the Gettysburg Address in full.',
 'Recite the Gettysburg Address in full.'
];
const UNBOUNDED=4294967295;
const MAX_TOKENS=512; // the product's maxOutputTokens; without it the model runs to the context window

function parse(argv){
 const [cmd,...rest]=argv,o={_:cmd};
 for(let i=0;i<rest.length;i++){const a=rest[i];if(!a.startsWith('--'))throw Error('Unexpected argument '+a);const k=a.slice(2);const v=rest[i+1]&&!rest[i+1].startsWith('--')?rest[++i]:'true';o[k]=v;}
 return o;
}
const opt=(o,k,d)=>o[k]??d;

// ---------- GPU readings (nvidia-smi) ----------
async function smi(args){return (await sh('nvidia-smi',args,{timeout:20000})).stdout.trim();}
async function gpuInfo(index){
 const q='index,name,uuid,driver_version,pci.device_id,pci.bus_id,memory.total,memory.used,clocks.sm,clocks.max.sm,clocks.mem,clocks.max.mem,temperature.gpu,power.draw,power.limit,persistence_mode,pstate,utilization.gpu';
 const line=(await smi(['-i',String(index),'--query-gpu='+q,'--format=csv,noheader,nounits'])).split(', ');
 const keys=q.split(',');const r=Object.fromEntries(keys.map((k,i)=>[k,line[i]]));
 const id=r['pci.device_id'].replace(/^0x/,'');r.vulkanSelect=(id.slice(4)+':'+id.slice(0,4)).toLowerCase()+'!';
 return r;
}
async function gpuMem(index){
 const used=Number((await smi(['-i',String(index),'--query-gpu=memory.used','--format=csv,noheader,nounits'])).split('\n')[0]);
 let apps=[];try{const t=await smi(['-i',String(index),'--query-compute-apps=pid,process_name,used_memory','--format=csv,noheader,nounits']);apps=t?t.split('\n').map(l=>{const [pid,name,mem]=l.split(', ');return {pid:Number(pid),name,usedMiB:Number(mem)};}):[];}catch{}
 return {usedMiB:used,apps,at:Date.now()};
}
function startSampler(index,file){
 const rows=[];
 const p=spawn('nvidia-smi',['-i',String(index),'--query-gpu=timestamp,memory.used,utilization.gpu,clocks.sm,clocks.mem,temperature.gpu,power.draw','--format=csv,noheader,nounits','-lms','1000'],{stdio:['ignore','pipe','ignore']});
 let buf='';p.stdout.on('data',d=>{buf+=d;let i;while((i=buf.indexOf('\n'))>=0){const l=buf.slice(0,i).trim();buf=buf.slice(i+1);if(!l)continue;const f=l.split(', ');rows.push({t:Date.now(),ts:f[0],memUsedMiB:Number(f[1]),utilPct:Number(f[2]),smMHz:Number(f[3]),memMHz:Number(f[4]),tempC:Number(f[5]),powerW:Number(f[6])});}});
 return {rows,async stop(){p.kill('SIGTERM');await sleep(200);if(file)await writeFile(file,rows.map(r=>[r.ts,r.memUsedMiB,r.utilPct,r.smMHz,r.memMHz,r.tempC,r.powerW].join(',')).join('\n')+'\n');return rows;}};
}
const window_=(rows,a,b)=>rows.filter(r=>r.t>=a&&r.t<=b);

// ---------- serving the dev build ----------
async function loadDist(dist){
 const base=path.join(dist,'index.html');if(!await exists(base))throw Error('No dist/index.html: build with DEPLOY_BRANCH=dev SITE_DIR=tests/fixtures/site npm run build');
 const version=JSON.parse(await readFile(path.join(dist,'version.json'),'utf8'));
 if(version.branch!=='dev'||!version.developmentRuntime)throw Error('dist is not a dev build');
 const dir=path.join(dist,'releases',version.commit,'runtime/providers/vendor/wllama/v1q');
 const wasm=await readFile(path.join(dir,'compat.wasm')),worker=(await readFile(path.join(dir,'compat-worker.js'))).toString('utf8'),wrapper=await readFile(path.join(dir,'wllama.js'));
 if(sha(wasm)!==version.developmentRuntime.wasmSha256)throw Error('dist compat.wasm does not match version.json');
 if(worker.split('var ENV={};').length!==2)throw Error('compat-worker.js must contain exactly one "var ENV={};"');
 return {dist,version,wasm,worker,wrapperSha:sha(wrapper),workerSha:sha(worker),wasmSha:sha(wasm)};
}
const patchedWorker=(d,arm)=>Buffer.from(d.worker.replace('var ENV={};','var ENV='+JSON.stringify({PLC_WEBGPU_MAX_INFLIGHT:String(arm.maxInflight),PLC_WEBGPU_SUBMIT_BATCH:String(arm.submitBatch)})+';'));
const MIME={html:'text/html',js:'application/javascript',mjs:'application/javascript',wasm:'application/wasm',css:'text/css',json:'application/json',svg:'image/svg+xml',png:'image/png',webmanifest:'application/manifest+json'};

async function openBrowser(o,d,arm,gpu,served){
 const args=['--no-sandbox','--ignore-gpu-blocklist','--enable-unsafe-webgpu','--enable-features=Vulkan','--use-angle=vulkan','--disable-vulkan-surface','--enable-dawn-features=vulkan_enable_f16_on_nvidia'];
 const ctx=await chromium.launchPersistentContext(o.profile,{headless:true,serviceWorkers:'block',executablePath:o.browser||chromium.executablePath(),env:{...process.env,MESA_VK_DEVICE_SELECT:o['vk-select']||gpu.vulkanSelect},args});
 const errors=[];
 // the page must not load the saved model on its own: the harness loads it with the pinned configuration
 await ctx.addInitScript(()=>{Object.defineProperty(window,'plcOneAtATime',{get:()=>true,set(){},configurable:true});});
 await ctx.route(u=>u.origin===ORIGIN,async route=>{
  const url=new URL(route.request().url());
  if(url.pathname.startsWith('/api/debug/'))return route.fulfill({status:204,body:''});
  const file=url.pathname==='/'?'index.html':decodeURIComponent(url.pathname.slice(1));
  if(file.includes('..'))return route.abort();
  try{
   let body;
   if(arm&&file.endsWith('/vendor/wllama/v1q/compat-worker.js')){body=patchedWorker(d,arm);served.worker=sha(body);}
   else{body=await readFile(path.join(d.dist,file));if(file.endsWith('/vendor/wllama/v1q/compat.wasm'))served.wasm=sha(body);}
   await route.fulfill({status:200,body,contentType:MIME[file.split('.').pop()]||'application/octet-stream',headers:{'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp'}});
  }catch(e){errors.push('route '+file+': '+e.message);await route.fulfill({status:404,body:''});}
 });
 const page=await ctx.newPage();page.setDefaultTimeout(180000);
 page.on('pageerror',e=>errors.push('pageerror '+e.message));
 await page.goto(ORIGIN);
 await page.waitForFunction(()=>window.__plcBooted&&window.localModels?.state?.host?.state==='running'&&window.__plcDebugModelHost,null,{timeout:180000});
 return {ctx,page,errors};
}

// ---------- in-page helpers ----------
const SET_CONFIG=(config)=>{const h=window.__plcDebugModelHost,original=h.tierConfig.bind(h);h.tierConfig=(...a)=>{const c=original(...a);c.context={...c.context,...config};return c;};};
const CONFIG={n_gpu_layers:-1,flash_attn_policy:0};

async function selectTier(page,tier){
 await page.evaluate(async t=>{if(window.localModels.state.selection.tier!==t)await window.localModels.switchTier(t);},tier);
 await page.waitForFunction(t=>window.localModels.state.selection.tier===t&&!window.localModels.state.busy,tier);
}
async function prepare(o){
 const d=await loadDist(opt(o,'dist','dist')),tier=opt(o,'tier','light');
 await mkdir(o.profile,{recursive:true});
 const gpu=o['gpu-index']!=null&&await exists('/usr/bin/nvidia-smi')?await gpuInfo(o['gpu-index']):{vulkanSelect:o['vk-select']||''};
 const served={},{ctx,page,errors}=await openBrowser(o,d,ARMS[1],gpu,served);
 try{
  await selectTier(page,tier);
  const ok=await page.evaluate(t=>window.localModels.state.tiers[t].install.ok,tier);
  if(!ok){
   const t0=Date.now();console.log('installing',tier);
   await page.evaluate(()=>window.__plcDebugModelHost.install());
   await page.waitForFunction(t=>window.localModels.state.tiers[t].install.ok,tier,{timeout:3600000});
   console.log('installed in',Math.round((Date.now()-t0)/1000),'s');
  }else console.log(tier,'already installed');
  await sleep(Number(opt(o,'flush-ms',8000)));
  const art=await page.evaluate(t=>{const x=window.localModels.state.tiers[t];return {install:x.install,label:x.info?.label,modelId:x.info?.modelId};},tier);
  console.log(JSON.stringify(art));
 }finally{await ctx.close();}
 if(errors.length)console.log('page errors:',errors.slice(0,5));
 // reopen the profile: the model must survive a browser restart or the measurement runs would fail to load it
 const again=await openBrowser(o,d,ARMS[1],gpu,{});
 try{
  await selectTier(again.page,tier);await sleep(3000);
  const v=await again.page.evaluate(async t=>{await window.localModels.inspectAll?.();const x=window.localModels.state.tiers[t];return {ok:x.install.ok,okFiles:x.install.okFiles,files:x.install.files,bytesPresent:x.install.bytesPresent};},tier);
  console.log('after restart:',JSON.stringify(v));if(!v.ok)throw Error('The model is not in the profile after a browser restart');
 }finally{await again.ctx.close();}
}

async function engineStats(page){
 return page.evaluate(async()=>{const s=await window.__plcDebugModelHost.provider().stats();return {runtimeMemory:s.engine?.runtimeMemory||null,source:s.engine?.sourceCounters||null,last:s.engine?.lastGenerationDiagnostics||null};});
}
async function generateTurn(page,messages,maxTokens){
 return page.evaluate(async({messages,maxTokens})=>{
  const loaded=window.__plcDebugModelHost.getState();
  const t0=performance.now();let tFirst=null,chunks=0;
  const call=window.__plcDebugModelHost.provider().generate({attemptId:crypto.randomUUID(),messages,temperature:0,sampling:loaded.tiers[loaded.selection.tier].info.sampling,cachePrompt:true,...(maxTokens?{maxTokens}:{})},{onToken:()=>{if(tFirst==null)tFirst=performance.now();chunks++;}});
  const end=await call.done;const t1=performance.now();
  const s=await window.__plcDebugModelHost.provider().stats();
  return {type:end.type,text:end.text,error:end.error||null,firstTokenMs:tFirst==null?null:tFirst-t0,totalMs:t1-t0,chunks,diagnostics:s.engine?.lastGenerationDiagnostics||null,runtimeMemory:s.engine?.runtimeMemory||null};
 },{messages,maxTokens});
}
function decodeRate(t){
 const n=t.diagnostics?.usage?.completionTokens;if(!n||t.firstTokenMs==null)return null;
 const decodeMs=t.totalMs-t.firstTokenMs;return n>1&&decodeMs>0?(n-1)/(decodeMs/1000):null;
}
async function loadModel(page,tier){
 await selectTier(page,tier);
 const t0=Date.now();
 await page.evaluate(config=>{if(!window.__plcT1161Patched){window.__plcT1161Patched=true;const h=window.__plcDebugModelHost,original=h.tierConfig.bind(h);h.tierConfig=(...a)=>{const c=original(...a);c.context={...c.context,...config};return c;};}},CONFIG);
 const info=await page.evaluate(()=>window.__plcDebugModelHost.load().then(()=>window.localModels.state.load));
 if(info.state!=='ready')throw Error('Load failed: '+JSON.stringify(info).slice(0,300));
 return {loadMs:Date.now()-t0,runtime:info.info?.runtime||null};
}
async function unloadModel(page){
 const t0=Date.now();
 const cleanup=await page.evaluate(async()=>{const r=await window.__plcDebugModelHost.unload();await window.__plcDebugModelHost.restartHost();return r?.cleanup||null;});
 await page.waitForFunction(()=>window.localModels?.state?.host?.state==='running',null,{timeout:60000});
 return {unloadMs:Date.now()-t0,cleanup};
}
const queueOf=t=>t.diagnostics?.webGpuQueue||null;
function checkPolicy(arm,t){
 const q=queueOf(t);if(!q)throw Error('No webGpuQueue counters in generation diagnostics');
 const wantMax=arm.maxInflight===0?UNBOUNDED:arm.maxInflight;
 if(q.maxInFlightBatches!==wantMax||q.commandSubmitBatchSize!==arm.submitBatch)throw Error('Native policy '+q.maxInFlightBatches+'/'+q.commandSubmitBatchSize+' is not the arm '+wantMax+'/'+arm.submitBatch);
 if(q.graphBatchesPending!==0)throw Error('Pending queue batches at generation end');
}
const pick=(r,a,b)=>r[a]??r[b]??null;
const mem=r=>r?{wasmCapacityBytes:pick(r,'wasmCapacityBytes','wasm_capacity_bytes'),mallocArenaBytes:pick(r,'mallocArenaBytes','malloc_arena_bytes'),mallocLiveBytes:pick(r,'mallocLiveBytes','malloc_live_bytes'),sbrkBytes:pick(r,'sbrkBytes','sbrk_bytes'),raw:r}:null;

// ---------- one run ----------
async function oneRun(o,d,gpu,arm,n,gpuIndex){
 const rec={arm:arm.id,policy:{maxInflight:arm.maxInflight,submitBatch:arm.submitBatch},run:n,startedAt:new Date().toISOString(),tier:opt(o,'tier','light'),turns:[],served:{},gpu:{}};
 const smp=startSampler(gpuIndex,null);
 const served=rec.served;let browser;
 try{
  await sleep(1500);rec.gpu.beforeLaunch=await gpuMem(gpuIndex);
  browser=await openBrowser(o,d,arm,gpu,served);const {page}=browser;
  rec.chrome=await page.evaluate(()=>navigator.userAgent);
  rec.gpu.pageReady=await gpuMem(gpuIndex);
  const tLoad0=Date.now();
  Object.assign(rec,await loadModel(page,rec.tier));
  rec.gpu.afterLoad=await gpuMem(gpuIndex);rec.engineAfterLoad=mem((await engineStats(page)).runtimeMemory);
  const history=[];let prevQ=null;
  for(let i=0;i<PROMPTS.length;i++){
   history.push({role:'user',content:PROMPTS[i]});
   const t=await generateTurn(page,history,MAX_TOKENS);
   if(t.type!=='attempt-completed')throw Error('Turn '+(i+1)+' '+t.type+' '+JSON.stringify(t.error));
   checkPolicy(arm,t);
   history.push({role:'assistant',content:t.text});
   const q=queueOf(t),pq=prevQ||{};prevQ=q;
   const qd={queueWaits:q.queueWaits-(pq.queueWaits||0),queueWaitMs:(q.queueWaitMicroseconds-(pq.queueWaitMicroseconds||0))/1000,graphEvaluations:q.graphEvaluations-(pq.graphEvaluations||0),graphBatchesSubmitted:q.graphBatchesSubmitted-(pq.graphBatchesSubmitted||0)};
   rec.turns.push({queueDelta:qd,turn:i+1,promptChars:PROMPTS[i].length,completionTokens:t.diagnostics.usage.completionTokens,promptTokens:t.diagnostics.usage.promptTokens,evaluatedTokens:t.diagnostics.usage.evaluatedTokens,reusedTokens:t.diagnostics.usage.reusedTokens,firstTokenMs:round(t.firstTokenMs,1),totalMs:round(t.totalMs,1),decodeTokPerSec:round(decodeRate(t),3),textSha256:sha(t.text),textChars:t.text.length,queue:q,memory:mem(t.runtimeMemory),gpuMemUsedMiB:(await gpuMem(gpuIndex)).usedMiB});
   console.log('  turn',i+1,'tok',t.diagnostics.usage.completionTokens,'ttft',round(t.firstTokenMs,0),'ms','tok/s',round(decodeRate(t),2),'waits',qd.queueWaits,'wait ms',round(qd.queueWaitMs,0));
   if(i===0){rec.arithmeticOk=/5|five/i.test(t.text);if(!t.text.trim()||(o['strict-answer']&&!rec.arithmeticOk))throw Error('Answer check failed: '+t.text.slice(0,80));}
  }
  rec.gpu.afterTurns=await gpuMem(gpuIndex);rec.engineAfterTurns=mem((await engineStats(page)).runtimeMemory);
  const u1=await unloadModel(page);rec.unload1={ms:u1.unloadMs,cleanup:u1.cleanup};
  await sleep(opt(o,'settle-ms',2500));rec.gpu.afterUnload1=await gpuMem(gpuIndex);
  const l2=await loadModel(page,rec.tier);rec.reload={loadMs:l2.loadMs};
  const t2=await generateTurn(page,[{role:'user',content:PROMPTS[0]}],64);checkPolicy(arm,t2);
  rec.reload.answerOk=/5|five/i.test(t2.text);rec.reload.completionTokens=t2.diagnostics.usage.completionTokens;rec.reload.firstTokenMs=round(t2.firstTokenMs,1);
  rec.gpu.afterReload=await gpuMem(gpuIndex);
  const u2=await unloadModel(page);rec.unload2={ms:u2.unloadMs,cleanup:u2.cleanup};
  await sleep(opt(o,'settle-ms',2500));rec.gpu.afterUnload2=await gpuMem(gpuIndex);
  rec.completed=true;
 }catch(e){rec.failed=e.message;console.log('  FAILED',e.message);}
 finally{
  rec.pageErrors=browser?.errors||[];
  try{await browser?.ctx.close();}catch{}
  await sleep(1500);rec.gpu.afterClose=await gpuMem(gpuIndex);
  const rows=await smp.stop();rec.endedAt=new Date().toISOString();
  const w=window_(rows,Date.parse(rec.startedAt),Date.parse(rec.endedAt));
  const base=rec.gpu.beforeLaunch?.usedMiB;
  rec.gpu.peakUsedMiB=w.length?Math.max(...w.map(r=>r.memUsedMiB)):null;rec.gpu.peakOverBaselineMiB=rec.gpu.peakUsedMiB==null||base==null?null:rec.gpu.peakUsedMiB-base;
  rec.gpu.sampler={samples:w.length,smMHz:{min:Math.min(...w.map(r=>r.smMHz)),max:Math.max(...w.map(r=>r.smMHz))},tempMaxC:Math.max(...w.map(r=>r.tempC)),powerMaxW:Math.max(...w.map(r=>r.powerW)),otherAppsAtStart:rec.gpu.beforeLaunch?.apps||[]};
  rec.samplerRows=w.map(r=>[r.ts,r.memUsedMiB,r.utilPct,r.smMHz,r.tempC,r.powerW]);
 }
 return rec;
}

// ---------- the load, generate 64, unload leak loop (arm level) ----------
async function leakLoop(o,d,gpu,arm,cycles,gpuIndex){
 const rec={arm:arm.id,policy:{maxInflight:arm.maxInflight,submitBatch:arm.submitBatch},cycles:[],startedAt:new Date().toISOString(),tier:opt(o,'tier','light')};
 let browser;
 try{
  await sleep(1500);rec.beforeLaunch=await gpuMem(gpuIndex);
  browser=await openBrowser(o,d,arm,gpu,{});const {page}=browser;rec.pageReady=await gpuMem(gpuIndex);
  for(let c=1;c<=cycles;c++){
   const l=await loadModel(page,rec.tier);
   const t=await generateTurn(page,[{role:'user',content:PROMPTS[0]}],64);checkPolicy(arm,t);
   const loaded=await gpuMem(gpuIndex),em=mem(t.runtimeMemory);
   const u=await unloadModel(page);await sleep(opt(o,'settle-ms',2500));const after=await gpuMem(gpuIndex);
   rec.cycles.push({cycle:c,loadMs:l.loadMs,answerOk:/5|five/i.test(t.text),loadedGpuMiB:loaded.usedMiB,afterUnloadGpuMiB:after.usedMiB,growthOverPageReadyMiB:after.usedMiB-rec.pageReady.usedMiB,wasmCapacityBytes:em?.wasmCapacityBytes,cleanup:u.cleanup});
   console.log('  leak',arm.id,c,'loaded',loaded.usedMiB,'after unload',after.usedMiB);
  }
  rec.completed=true;
 }catch(e){rec.failed=e.message;console.log('  FAILED',e.message);}
 finally{try{await browser?.ctx.close();}catch{}}
 rec.endedAt=new Date().toISOString();
 const g=rec.cycles.map(c=>c.afterUnloadGpuMiB);rec.firstToLastGrowthMiB=g.length>1?g[g.length-1]-g[0]:null;
 return rec;
}

async function hashDir(dir,rel='',out={}){for(const e of await readdir(path.join(dir,rel),{withFileTypes:true})){const r=path.join(rel,e.name);if(e.isDirectory())await hashDir(dir,r,out);else out[r]=sha(await readFile(path.join(dir,r)));}return out;}

async function run(o){
 const dist=opt(o,'dist','dist'),out=opt(o,'out','docs/evidence/t1161'),runs=Number(opt(o,'runs',3)),gpuIndex=Number(opt(o,'gpu-index',0));
 const cycles=Number(opt(o,'leak-cycles',10)),lengthMin=Number(opt(o,'length-min',75)),armIds=opt(o,'arms',ARMS.map(a=>a.id).join(',')).split(',');
 const arms=armIds.map(id=>ARMS.find(a=>a.id===id)||(()=>{throw Error('Unknown arm '+id);})());
 if(!o.profile)throw Error('--profile DIR (an owned Chromium profile; run prepare first)');
 await mkdir(out,{recursive:true});
 const deadline=Date.now()+lengthMin*60000;
 const d=await loadDist(dist),gpu=await gpuInfo(gpuIndex);
 let apps=[];try{apps=(await gpuMem(gpuIndex)).apps;}catch{}
 let governor=null;try{governor=(await readFile('/sys/devices/system/cpu/cpu0/cpufreq/scaling_governor','utf8')).trim();}catch{}
 const env={tool:'ops/native/t1161-bench.mjs',startedAt:new Date().toISOString(),host:os.hostname(),kernel:os.release(),cpus:os.cpus().length,cpuModel:os.cpus()[0]?.model,loadavg:os.loadavg(),governor,node:process.version,playwright:JSON.parse(await readFile(path.join(path.dirname(fileURLToPath(import.meta.url)),'../../node_modules/playwright-core/package.json'),'utf8').catch(()=>'{}')).version||null,
  browserExecutable:o.browser||chromium.executablePath(),gpu,gpuAppsAtStart:apps,residentServiceParked:o.parked||'not attested',tier:opt(o,'tier','light'),config:CONFIG,runsPerArm:runs,leakCycles:cycles,lengthMin,prompts:PROMPTS,maxTokens:MAX_TOKENS,
  distVersion:d.version,settleMs:Number(opt(o,'settle-ms',2500)),vkSelect:o['vk-select']||gpu.vulkanSelect,note:'Relative same-binary comparison on the dev build (instrumented, compiler-control padded); absolute rates differ from production.'};
 const armsDoc={binary:{path:'releases/'+d.version.commit+'/runtime/providers/vendor/wllama/v1q/',compatWasmSha256:d.wasmSha,compatWorkerOriginalSha256:d.workerSha,wllamaJsSha256:d.wrapperSha,devManifest:JSON.parse(await readFile('dev-tools/native-runtime/manifest.json','utf8').catch(()=>'null')),distFileHashes:await hashDir(dist)},
  envInjection:'compat-worker.js: the single "var ENV={};" is replaced by "var ENV={PLC_WEBGPU_MAX_INFLIGHT,PLC_WEBGPU_SUBMIT_BATCH};"',arms:arms.map(a=>({...a,patchedWorkerSha256:sha(patchedWorker(d,a))}))};
 if(o['plan-artifacts']){armsDoc.referenceArtifacts={note:'stage 2 variants A to D from the plan; NOT executed in stage 1',files:await hashDir(o['plan-artifacts'])};}
 await writeFile(path.join(out,'environment.json'),JSON.stringify(env,null,1));await writeFile(path.join(out,'arms.json'),JSON.stringify(armsDoc,null,1));
 const perRun=Number(opt(o,'est-run-min',3));
 console.log('GPU',gpu.name,'select',gpu.vulkanSelect,'| arms',armIds.join(','),'runs',runs);
 for(let n=1;n<=runs;n++){
  const order=arms.map((_,i)=>arms[(i+n-1)%arms.length]); // rotated each round: every arm meets every position
  for(const arm of order){
   const file=path.join(out,`run-${arm.id}-${n}.json`);
   if(o.resume&&await exists(file)){console.log('skip existing',file);continue;}
   if(Date.now()+perRun*60000>deadline){console.log('length budget reached, stopping before',arm.id,n);await writeFile(path.join(out,'stopped.json'),JSON.stringify({reason:'length budget',before:{arm:arm.id,run:n},at:new Date().toISOString()}));n=runs+1;break;}
   console.log(new Date().toISOString(),'run',arm.id,n);
   await writeFile(file,JSON.stringify(await oneRun(o,d,gpu,arm,n,gpuIndex),null,1));
  }
 }
 if(cycles>0&&!o['skip-leak'])for(const arm of arms){
  const file=path.join(out,`leak-${arm.id}.json`);if(o.resume&&await exists(file))continue;
  if(Date.now()+cycles*0.6*60000>deadline){console.log('length budget reached, skipping leak loop for',arm.id);continue;}
  console.log(new Date().toISOString(),'leak loop',arm.id);
  await writeFile(file,JSON.stringify(await leakLoop(o,d,gpu,arm,cycles,gpuIndex),null,1));
 }
 await summarize({out});
}

// ---------- summary ----------
async function summarize(o){
 const out=opt(o,'out','docs/evidence/t1161'),files=(await readdir(out)).sort();
 const runs=[],leaks=[];
 for(const f of files){if(/^run-.*\.json$/.test(f))runs.push(JSON.parse(await readFile(path.join(out,f),'utf8')));if(/^leak-.*\.json$/.test(f))leaks.push(JSON.parse(await readFile(path.join(out,f),'utf8')));}
 const tol=Number(opt(o,'tolerance-mib',150));
 const by={};for(const r of runs)(by[r.arm]??=[]).push(r);
 const stat=a=>({median:round(median(a),3),min:round(Math.min(...a),3),max:round(Math.max(...a),3),n:a.length});
 const arms={};
 for(const [id,rs] of Object.entries(by)){
  const ok=rs.filter(r=>r.completed);
  const long=ok.flatMap(r=>r.turns.filter(t=>t.turn>=2));
  const waits=long.map(t=>t.queueDelta.queueWaitMs/t.completionTokens);
  arms[id]={arm:ok[0]?.policy,runsCompleted:ok.length,runsFailed:rs.length-ok.length,failures:rs.filter(r=>!r.completed).map(r=>r.failed),
   decodeTokPerSecLong:long.length?stat(long.map(t=>t.decodeTokPerSec)):null,
   firstTokenMsShort:ok.length?stat(ok.map(r=>r.turns[0].firstTokenMs)):null,
   firstTokenMsLong:long.length?stat(long.map(t=>t.firstTokenMs)):null,
   loadMs:ok.length?stat(ok.map(r=>r.loadMs)):null,
   queueWaitMsPerToken:waits.length?stat(waits):null,
   inFlightHighWater:ok.length?Math.max(...ok.flatMap(r=>r.turns.map(t=>t.queue.graphBatchesInFlightHighWater))):null,
   peakGpuOverBaselineMiB:ok.length?stat(ok.map(r=>r.gpu.peakOverBaselineMiB)):null,
   gpuLoadedOverPageReadyMiB:ok.length?stat(ok.map(r=>r.gpu.afterLoad.usedMiB-r.gpu.pageReady.usedMiB)):null,
   gpuAfterUnloadOverPageReadyMiB:ok.length?stat(ok.map(r=>r.gpu.afterUnload1.usedMiB-r.gpu.pageReady.usedMiB)):null,
   gpuAfterSecondUnloadOverPageReadyMiB:ok.length?stat(ok.map(r=>r.gpu.afterUnload2.usedMiB-r.gpu.pageReady.usedMiB)):null,
   wasmCapacityBytesAfterTurns:ok.length?stat(ok.map(r=>r.engineAfterTurns?.wasmCapacityBytes).filter(x=>x!=null)):null,
   loadUnloadLoad:{allReloadAnswersOk:ok.every(r=>r.reload?.answerOk),unloadWithinToleranceAll:ok.every(r=>r.gpu.afterUnload1.usedMiB-r.gpu.pageReady.usedMiB<=tol&&r.gpu.afterUnload2.usedMiB-r.gpu.pageReady.usedMiB<=tol),toleranceMiB:tol},
   textSha256ByTurn:[1,2,3].map(i=>[...new Set(ok.map(r=>r.turns[i-1]?.textSha256))]),
   completionTokensByTurn:[1,2,3].map(i=>[...new Set(ok.map(r=>r.turns[i-1]?.completionTokens))])};
 }
 const ref=arms.shipped?.decodeTokPerSecLong?.median,unb=arms.unbounded?.decodeTokPerSecLong?.median;
 for(const a of Object.values(arms)){const m=a.decodeTokPerSecLong?.median;a.decodeVsShipped=m&&ref?round(m/ref,4):null;a.decodeVsUnbounded=m&&unb?round(m/unb,4):null;}
 const allText=new Set(Object.values(arms).map(a=>JSON.stringify(a.textSha256ByTurn)));
 const leakSummary=Object.fromEntries(leaks.map(l=>[l.arm,{completed:!!l.completed,cycles:l.cycles.length,afterUnloadGpuMiB:l.cycles.map(c=>c.afterUnloadGpuMiB),firstToLastGrowthMiB:l.firstToLastGrowthMiB,maxGrowthOverPageReadyMiB:l.cycles.length?Math.max(...l.cycles.map(c=>c.growthOverPageReadyMiB)):null,allAnswersOk:l.cycles.every(c=>c.answerOk),failed:l.failed||null}]));
 const summary={generatedAt:new Date().toISOString(),metric:'decodeTokPerSecLong = (completionTokens-1)/(generation end - first token) over the Gettysburg turns (turns 2 and 3; 512 tokens with the light tier), median across runs',identicalTextAcrossAllArms:allText.size===1,arms,leakLoops:leakSummary,runFiles:runs.map(r=>({arm:r.arm,run:r.run,completed:!!r.completed}))};
 await writeFile(path.join(out,'summary.json'),JSON.stringify(summary,null,1));
 const tab=['arm | tok/s long (med, min-max) | vs shipped | ttft short ms | ttft long ms | wait ms/tok | peak GPU MiB | after unload MiB | ok runs'];
 for(const [id,a] of Object.entries(arms))tab.push([id,a.decodeTokPerSecLong?`${a.decodeTokPerSecLong.median} (${a.decodeTokPerSecLong.min}-${a.decodeTokPerSecLong.max})`:'-',a.decodeVsShipped??'-',a.firstTokenMsShort?.median??'-',a.firstTokenMsLong?.median??'-',a.queueWaitMsPerToken?.median??'-',a.peakGpuOverBaselineMiB?.median??'-',a.gpuAfterUnloadOverPageReadyMiB?.median??'-',a.runsCompleted+'/'+(a.runsCompleted+a.runsFailed)].join(' | '));
 console.log(tab.join('\n'));
 await writeFile(path.join(out,'summary.txt'),tab.join('\n')+'\n');
 // checksums of every file in the evidence folder (but not itself)
 const lines=[];for(const f of (await readdir(out)).sort())if(f!=='SHA256SUMS')lines.push(sha(await readFile(path.join(out,f)))+'  '+f);
 await writeFile(path.join(out,'SHA256SUMS'),lines.join('\n')+'\n');
}

if(process.argv[1]===fileURLToPath(import.meta.url)){
 const o=parse(process.argv.slice(2));
 try{
  if(o._==='prepare')await prepare(o);else if(o._==='run')await run(o);else if(o._==='summarize')await summarize(o);
  else{console.log('usage: t1161-bench.mjs prepare|run|summarize (see the header of this file)');process.exitCode=2;}
 }catch(e){console.error('ERROR',e.message);process.exitCode=1;}
}
