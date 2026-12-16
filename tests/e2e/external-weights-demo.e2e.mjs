// T1669: a browser fetches one explicitly chosen public model file straight from an external provider (Hugging Face), the app checks the pinned size and
// SHA-256 before it admits the file to the cache, and a real local reply is made from it with the provider unreachable. A copy of the build with one
// character of the pin changed must refuse the same file: nothing is admitted and nothing is generated.
//
// LIVE: this suite uses the real network. It does nothing unless PLC_LIVE_PROVIDER=1 (CI never sets it):
//   PLC_LIVE_PROVIDER=1 PLC_DEMO_OUT=<empty evidence folder> E2E_PORT_OFFSET=37 node tests/e2e/external-weights-demo.e2e.mjs
//
// How the source is given. The shipped layout of a model source is <root><dir><file> (docs/APP-CONFIG.md), and Hugging Face names a file
// <repo>/resolve/<revision>/<file>. The operator source (config/app-config.json, T1404/T1473 contract) is concatenated as a string, so its base is the exact provider
// file address plus a query string that carries the layout path ("?plc-rel=/"): the provider ignores the query and answers the file. The Settings > Models personal
// source cannot be used for this model: it joins the layout path onto the URL path and asks with redirect "error", and this provider answers with a redirect
// to its CDN. The suite tries that route first (scenario "personal") and records what happens.
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import {execFileSync,spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {cpSync,mkdtempSync,mkdirSync,readdirSync,readFileSync,statSync,writeFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {newProfileDir} from './profile-root.mjs';

if(process.env.PLC_LIVE_PROVIDER!=='1'){
  console.log('SKIP external-weights-demo: it downloads from the real provider; set PLC_LIVE_PROVIDER=1 to run it');
  process.exit(0);
}
const {chromium}=createRequire(import.meta.url)('playwright');
const OFFSET=Number(process.env.E2E_PORT_OFFSET||0);
const OUT=process.env.PLC_DEMO_OUT||mkdtempSync(path.join(tmpdir(),'plc-external-demo-out-'));
mkdirSync(OUT,{recursive:true});
const WORK=mkdtempSync(path.join(process.env.PLC_DEMO_WORK||tmpdir(),'plc-external-demo-'));

const REPO='bartowski/SmolLM2-135M-Instruct-GGUF';
const REVISION='09816acd5d99df7be770d85ea30822623dab342c';
const FILE='SmolLM2-135M-Instruct-Q4_K_M.gguf';
const BYTES=105454432;
const SHA='2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d';
const BAD_SHA='3'+SHA.slice(1);
const PROVIDER_FILE=`https://huggingface.co/${REPO}/resolve/${REVISION}/${FILE}`;
const SOURCE_BASE=PROVIDER_FILE+'?plc-rel=/';
const PROVIDER_HOST=/(^|\.)(huggingface\.co|hf\.co)$/;

const log=[];const say=(...a)=>{const l=a.join(' ');log.push(l);console.log(l);};
const evidence={task:'T1669',startedAt:new Date().toISOString(),model:{repo:REPO,revision:REVISION,file:FILE,bytes:BYTES,sha256:SHA},sourceBase:SOURCE_BASE,scenarios:{}};
const must=(c,m)=>{if(!c)throw new Error('E2E assertion failed: '+m);};
const git=a=>execFileSync('git',a,{encoding:'utf8'}).trim();
evidence.build={commit:git(['rev-parse','HEAD']),describe:git(['log','-1','--format=%h %s'])};

// ---- the build, once, with the provider as the only model source; then a copy with one character of the pin changed
const cfg=path.join(WORK,'app-config.json');
writeFileSync(cfg,JSON.stringify({format:'plc-app-config/1',modelSources:[{id:'huggingface-smollm2-135m',label:'Hugging Face (SmolLM2-135M-Instruct-GGUF)',base:SOURCE_BASE}]}));
execFileSync('node',['scripts/build.mjs'],{stdio:'pipe',env:{...process.env,TARGET:'runkit',DEPLOY_BRANCH:'main',APP_CONFIG_OVERRIDE:cfg}});
const GOOD=path.join(WORK,'dist-good'),BAD=path.join(WORK,'dist-bad');
cpSync('dist',GOOD,{recursive:true});cpSync('dist',BAD,{recursive:true});
const walk=d=>readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)]);
const swapped=[];
for(const f of walk(BAD)){
  if(!/\.(mjs|js|json|html)$/.test(f)||statSync(f).size>20e6)continue;
  const t=readFileSync(f,'utf8');
  if(t.includes(SHA)){writeFileSync(f,t.split(SHA).join(BAD_SHA));swapped.push(path.relative(BAD,f));}
}
must(swapped.length>0,'the pin was found in the build copy');
must(walk(GOOD).every(f=>!/\.(mjs|js|json|html)$/.test(f)||statSync(f).size>20e6||!readFileSync(f,'utf8').includes(BAD_SHA)),'the good build does not hold the wrong pin');
const version=JSON.parse(readFileSync(path.join(GOOD,'version.json'),'utf8'));
evidence.build.versionJson=version;evidence.build.target='runkit';evidence.build.pinFilesChangedInRefusalCopy=swapped;evidence.build.refusalPin=BAD_SHA;
say('build',evidence.build.commit,JSON.stringify(version));

const servers=[];const profiles=[];
const serve=async(dir,port)=>{
  const web=spawn('node',['scripts/serve.mjs'],{env:{...process.env,PORT:String(port),SERVE_DIR:dir},stdio:'pipe'});servers.push(web);
  for(let i=0;i<80;i++){try{if((await fetch(`http://127.0.0.1:${port}/`)).ok)return web;}catch{}await sleep(100);}
  throw new Error('server did not start on '+port);
};
const waitReply=(page,n,ms)=>page.waitForFunction(n=>{const a=[...document.querySelectorAll('.message.assistant')];return a.length>n&&!a[a.length-1].classList.contains('streaming')&&(a[a.length-1].querySelector('.message-body')?.innerText||'').trim().length>0;},n,{timeout:ms});
const lastReply=async page=>({text:await page.locator('.message.assistant .message-body').last().innerText(),footer:await page.locator('.message.assistant').last().innerText()});
const inventory=page=>page.evaluate(async()=>{const out=[];async function walk(dir,p){for await(const [name,h] of dir.entries()){if(h.kind==='directory')await walk(h,p+name+'/');else{const f=await h.getFile();const big=f.size>1e6;const dg=big?await crypto.subtle.digest('SHA-256',await f.arrayBuffer()):null;out.push({path:p+name,bytes:f.size,sha256:dg?[...new Uint8Array(dg)].map(b=>b.toString(16).padStart(2,'0')).join(''):null});}}}await walk(await navigator.storage.getDirectory(),'');return out;});
const nanoState=page=>page.evaluate(()=>{const s=window.localModels.state||{};const t=s.tiers?.nano||{};return {mode:window.localModels.mode,selectedTier:window.localModels.selectedTier,installed:Boolean(t.install?.ok),install:t.install?{ok:t.install.ok,missing:t.install.missing,reason:t.install.reason||t.install.error}:null,load:s.load?.state,recovery:window.localModels.downloadRecovery?{phase:window.localModels.downloadRecovery.phase,error:window.localModels.downloadRecovery.error||window.localModels.downloadRecovery.message||null}:null};});

/** A browser with a fresh private profile: every request (page and workers) is logged with its redirect chain, size and server address. */
async function open({profile,origin,routeProvider=null}){
  const netlog=path.join(WORK,'netlog-'+path.basename(profile)+'-'+Date.now()+'.json');
  const context=await chromium.launchPersistentContext(profile,{headless:true,viewport:{width:1280,height:800},serviceWorkers:'allow',acceptDownloads:true,args:['--log-net-log='+netlog]});
  const net={requests:[],responses:[],finished:[],failed:[],blocked:[],pageErrors:[],console:[],dialogs:[]};
  const t0=Date.now();
  context.on('request',r=>net.requests.push({t:Date.now()-t0,id:net.requests.length,url:r.url().replace(/\?.*$/,m=>m.length>60?m.slice(0,60)+'...':m),method:r.method(),range:r.headers().range||null,type:r.resourceType(),from:r.redirectedFrom()?.url().slice(0,90)||null,worker:Boolean(r.serviceWorker?.())}));
  context.on('response',async r=>{const h=r.headers();net.responses.push({t:Date.now()-t0,url:r.url().replace(/\?.*$/,m=>m.length>60?m.slice(0,60)+'...':m),status:r.status(),contentRange:h['content-range']||null,contentLength:h['content-length']||null,acao:h['access-control-allow-origin']||null,server:await r.serverAddr().catch(()=>null)});});
  context.on('requestfinished',async r=>{const s=await r.sizes().catch(()=>null);net.finished.push({url:r.url().replace(/\?.*$/,m=>m.length>60?m.slice(0,60)+'...':m),bodyBytes:s?.responseBodySize??null});});
  context.on('requestfailed',r=>net.failed.push({url:r.url().slice(0,150),error:r.failure()?.errorText}));
  if(routeProvider)await context.route(u=>PROVIDER_HOST.test(u.hostname),r=>{net.blocked.push(r.request().url().slice(0,150));return r.abort('internetdisconnected');});
  const page=context.pages()[0]||await context.newPage();
  page.on('pageerror',e=>net.pageErrors.push(e.message));
  page.on('console',m=>{if(['error','warning'].includes(m.type()))net.console.push(m.type()+': '+m.text().slice(0,300));});
  await page.goto(origin+'/');await page.waitForSelector('#messageInput');
  await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:60000});
  await page.waitForFunction(()=>window.localModels?.state,null,{timeout:120000});
  // the person's approval of the download: any dialog that asks to download is read, logged and answered "Download"
  await page.exposeFunction('plcDemoDialog',t=>net.dialogs.push({t:Date.now()-t0,text:t.replace(/\s+/g,' ').slice(0,400)}));
  await page.evaluate(()=>{setInterval(()=>{const d=document.querySelector('.app-dialog');if(!d||d.dataset.seen)return;d.dataset.seen='1';window.plcDemoDialog(d.innerText);const b=[...d.querySelectorAll('button')].find(x=>/^(Download|Continue|Yes)/i.test(x.innerText.trim()));b?.click();},300);});
  return {context,page,net,netlog};
}
const settingsSource=async page=>{await page.evaluate(()=>window.plcShell.openSettings('models'));await page.waitForSelector('#modelSourceSection',{timeout:20000});return (await page.locator('#modelSourceSection').innerText()).replace(/\s+/g,' ');};
async function choose(page){
  await page.evaluate(()=>window.localModels.setMode('local'));
  for(let i=0;i<30&&await page.evaluate(()=>window.localModels.selectedTier)!=='nano';i++){await page.evaluate(()=>window.localModels.selectTier('nano'));await page.waitForTimeout(1500);}
  must(await page.evaluate(()=>window.localModels.selectedTier)==='nano','the small model (nano, SmolLM2-135M) is the chosen one');
}
const providerRequests=net=>net.requests.filter(r=>PROVIDER_HOST.test(new URL(r.url).hostname));
const summary=(net,origin)=>{
  const host=u=>new URL(u).host;
  const byHost={};for(const f of net.finished){const h=host(f.url);byHost[h]=(byHost[h]||0)+(f.bodyBytes||0);}
  return {requestCount:net.requests.length,hosts:[...new Set(net.requests.map(r=>host(r.url)))],bytesByHost:byHost,
    providerRequests:providerRequests(net).map(r=>({t:r.t,method:r.method,range:r.range,url:r.url,redirectedFrom:r.from})),
    providerResponses:net.responses.filter(r=>PROVIDER_HOST.test(host(r.url))).map(r=>({t:r.t,status:r.status,url:r.url,contentRange:r.contentRange,contentLength:r.contentLength,acao:r.acao,server:r.server})),
    firstPartyModelRequests:net.requests.filter(r=>r.url.startsWith(origin)&&/\.gguf|SmolLM2/i.test(r.url)).map(r=>r.url),
    failed:net.failed,dialogs:net.dialogs,pageErrors:net.pageErrors,console:net.console.slice(0,20)};
};

let failed=false;
try{
  // ---------------------------------------------------------------- scenario personal: the route a person has in Settings
  {
    const origin=`http://127.0.0.1:${18650+OFFSET}`;await serve(GOOD,18650+OFFSET);
    const profile=newProfileDir('t1669-personal');profiles.push(profile);
    const b=await open({profile,origin});const r={route:'Settings > Models > Add source (personal source), then download the small model'};
    try{
      await b.page.evaluate(()=>window.plcShell.openSettings('models'));await b.page.waitForSelector('#modelSourceSection');
      const inputs=b.page.locator('#modelSourceSection form input');
      await inputs.nth(0).fill('Hugging Face file');await inputs.nth(1).fill(SOURCE_BASE.replace('?plc-rel=/',''));
      await b.page.click('#modelSourceSection form button[type=submit]');await b.page.waitForTimeout(800);
      r.sources=await b.page.evaluate(()=>window.localModels.modelSources().map(s=>({label:s.label,base:s.base})));
      const test=b.page.locator('#modelSourceSection button:has-text("Test source")').first();await test.click();
      await b.page.waitForFunction(()=>/Verified|error|must|could|HTTP|fail|redirect|Failed|Enter/i.test(document.querySelector('#modelSourceSection p[role=status]')?.textContent||''),null,{timeout:60000}).catch(()=>{});
      r.testSourceMessage=(await b.page.locator('#modelSourceSection p[role=status]').innerText()).trim();
      await b.page.keyboard.press('Escape');await b.page.waitForSelector('#settingsPage',{state:'hidden'});
      await choose(b.page);
      await b.page.evaluate(()=>window.localModels.download());
      await b.page.waitForTimeout(25000);
      r.nano=await nanoState(b.page);r.providerRequests=providerRequests(b.net).map(x=>({method:x.method,range:x.range,url:x.url}));r.failed=b.net.failed.slice(0,10);r.console=b.net.console.slice(0,10);
      r.inventory=(await inventory(b.page)).filter(f=>/gguf/.test(f.path));
    }catch(e){r.error=e.message;}
    evidence.scenarios.personal=r;say('personal-source route:',JSON.stringify({test:r.testSourceMessage,nano:r.nano,providerRequests:r.providerRequests?.length,inventory:r.inventory,error:r.error}));
    await b.context.close();
  }

  // ---------------------------------------------------------------- scenario main: the operator source names the provider
  {
    const port=18651+OFFSET,origin=`http://127.0.0.1:${port}`;await serve(GOOD,port);
    const profile=newProfileDir('t1669-good');profiles.push(profile);
    const s={};
    let b=await open({profile,origin});
    const ver=await b.page.evaluate(()=>({build:window.APP_BUILD,config:window.APP_CONFIG,ua:navigator.userAgent}));
    s.browser={name:'Chromium',version:b.context.browser().version(),userAgent:ver.ua,playwright:createRequire(import.meta.url)('playwright/package.json').version};s.appBuild=ver.build;s.appConfig=ver.config;
    s.emptyStorageBefore=(await inventory(b.page)).filter(f=>/gguf/.test(f.path));must(s.emptyStorageBefore.length===0,'model storage starts empty');
    s.modelSourceRow=await settingsSource(b.page);must(/huggingface\.co/.test(s.modelSourceRow),'Settings > Models names the provider as the model source: '+s.modelSourceRow);
    await b.page.keyboard.press('Escape');await b.page.waitForSelector('#settingsPage',{state:'hidden'});
    await choose(b.page);
    const tSend=Date.now();
    await b.page.fill('#messageInput','Reply with one short sentence: what is two plus three?');await b.page.click('#sendBtn');
    await waitReply(b.page,0,900000);s.firstReplyMsFromSend=Date.now()-tSend;
    s.firstReply=await lastReply(b.page);s.afterDownload=await nanoState(b.page);
    const inv=await inventory(b.page);s.opfsInventory=inv;
    const gguf=inv.find(f=>new RegExp(FILE.replace('.','\\.')+'$').test(f.path));
    must(gguf&&gguf.bytes===BYTES&&gguf.sha256===SHA,'the admitted file is the pinned one: '+JSON.stringify(gguf));
    s.admitted={path:gguf.path,bytes:gguf.bytes,sha256:gguf.sha256,pinnedSha256:SHA,matchesPin:true,hashedBy:'the browser (crypto.subtle) over the file read back from private storage'};
    s.network=summary(b.net,origin);
    const big=s.network.providerResponses.filter(r=>r.status===206||r.status===200);
    must(s.network.providerRequests.some(r=>r.url.startsWith(PROVIDER_FILE)),'the browser asked the provider file address directly');
    must(s.network.providerRequests.some(r=>r.redirectedFrom||!/huggingface\.co/.test(r.url)),'the provider redirected to its CDN and the browser followed it');
    must(s.network.firstPartyModelRequests.length===0,'no model file or /models/ request went to the app host: '+s.network.firstPartyModelRequests.join(','));
    const providerBytes=Object.entries(s.network.bytesByHost).filter(([h])=>PROVIDER_HOST.test(h)).reduce((a,[,n])=>a+n,0);
    s.providerBodyBytes=providerBytes;must(providerBytes>=BYTES,'at least the file size came from provider hosts: '+providerBytes);
    s.notFromAppHostBytes=s.network.bytesByHost[`127.0.0.1:${port}`]??0;
    s.cdnHosts=s.network.hosts.filter(h=>PROVIDER_HOST.test(h));
    say('download ok:',s.firstReply.text.slice(0,100),'| provider bytes',providerBytes,'| hosts',s.network.hosts.join(','));
    // keep the netlog of the download run
    const netlogDest=path.join(OUT,'netlog-download.json');await b.context.close();
    try{cpSync(b.netlog,netlogDest);}catch(e){s.netlogError=e.message;}
    // ---- a new browser process on the same profile; the provider is made unreachable and every request to it is counted
    b=await open({profile,origin,routeProvider:true});
    await b.page.waitForFunction(()=>window.localModels.selectedTier==='nano'&&window.localModels.installed,null,{timeout:60000}).catch(()=>{});
    s.reopened=await nanoState(b.page);must(s.reopened.installed&&s.reopened.selectedTier==='nano','the model is installed and chosen after reopening');
    must(JSON.stringify((await inventory(b.page)).filter(f=>/gguf/.test(f.path)))===JSON.stringify(inv.filter(f=>/gguf/.test(f.path))),'the stored file is byte-identical after reopening');
    await b.page.waitForSelector('#messageInput:not([disabled])');
    const before=await b.page.locator('.message.assistant').count();s.assistantMessagesBeforeOfflineAsk=before;
    const t1=Date.now();
    await b.page.fill('#messageInput','Reply with one short sentence: what is three plus four?');await b.page.click('#sendBtn');
    await waitReply(b.page,before,600000);s.offlineReplyMsFromSend=Date.now()-t1;
    s.offlineReply=await lastReply(b.page);s.offlineState=await nanoState(b.page);
    s.offlineNet=summary(b.net,origin);s.providerRequestsBlockedWhileOffline=b.net.blocked;
    must(/on this device/i.test(s.offlineReply.footer),'the reply says it came from the model on this device: '+s.offlineReply.footer.replace(/\s+/g,' '));
    must(s.offlineReply.text.trim().length>3&&!/Could not reach|You are offline/i.test(s.offlineReply.text),'a real reply: '+s.offlineReply.text);
    must(s.offlineState.mode==='local'&&s.offlineState.load==='ready','local mode, model loaded: '+JSON.stringify(s.offlineState));
    must(b.net.requests.every(r=>r.url.startsWith(origin)||r.url.startsWith('blob:')||r.url.startsWith('data:')),'every request of the offline run went to the app itself (blocked provider attempts are listed separately)');
    say('offline reply:',s.offlineReply.text.slice(0,120),'| mode',s.offlineState.mode,'| ms',s.offlineReplyMsFromSend,'| provider attempts blocked',b.net.blocked.length);
    await b.context.close();
    evidence.scenarios.main=s;
  }

  // ---------------------------------------------------------------- scenario refusal: the same build with one character of the pin changed
  {
    const port=18652+OFFSET,origin=`http://127.0.0.1:${port}`;await serve(BAD,port);
    const profile=newProfileDir('t1669-bad');profiles.push(profile);
    const s={wrongPin:BAD_SHA,truePin:SHA};
    const b=await open({profile,origin});
    await choose(b.page);
    await b.page.fill('#messageInput','Reply with one short sentence: what is two plus three?');await b.page.click('#sendBtn');
    const end=Date.now()+900000;
    const fetched=()=>b.net.finished.filter(f=>PROVIDER_HOST.test(new URL(f.url).hostname)).reduce((a,f)=>a+(f.bodyBytes||0),0);
    while(fetched()<BYTES&&Date.now()<end)await b.page.waitForTimeout(2000);
    await b.page.waitForTimeout(20000);
    s.afterAttempt=await nanoState(b.page);
    s.pageText=(await b.page.evaluate(()=>[...document.querySelectorAll('[role=alert],[role=status],.toast,.model-status,.download-status,.message.assistant,.app-dialog,#localModelStatus,.notice')].map(e=>e.innerText.replace(/\s+/g,' ').trim()).filter(Boolean).slice(0,12)));
    s.assistantMessages=await b.page.locator('.message.assistant').count();
    s.opfsInventory=await inventory(b.page);
    s.network=summary(b.net,origin);
    s.providerBodyBytes=Object.entries(s.network.bytesByHost).filter(([h])=>PROVIDER_HOST.test(h)).reduce((a,[,n])=>a+n,0);
    s.refusalMessages=[...b.net.console,...b.net.pageErrors].filter(m=>/checksum|mismatch|corrupt|sha/i.test(m));
    evidence.scenarios.refusal=s;s.leftovers=s.opfsInventory.filter(f=>/gguf/.test(f.path));
    must(!s.opfsInventory.some(f=>/gguf/.test(f.path)&&(f.bytes===BYTES||f.sha256===SHA||f.sha256===BAD_SHA)),'no complete model file was admitted to the cache: '+JSON.stringify(s.opfsInventory));
    must(!s.afterAttempt.installed,'the model is not installed');
    must(s.assistantMessages===0||!/on this device/i.test(await b.page.locator('.message.assistant').last().innerText()),'nothing was generated from the refused file');
    must(s.providerBodyBytes>=BYTES*0.99||/checksum|mismatch|corrupt/i.test(JSON.stringify(s)),'the refusal came from the check (the bytes were fetched, then refused) not from a failed download');
    evidence.scenarios.refusal=s;say('refusal:',JSON.stringify({afterAttempt:s.afterAttempt,pageText:s.pageText,refusalMessages:s.refusalMessages,providerBodyBytes:s.providerBodyBytes,gguf:s.opfsInventory.filter(f=>/gguf/.test(f.path))}));
    await b.context.close();
  }
  evidence.result='pass';
}catch(e){failed=true;evidence.result='fail';evidence.error=e.stack||String(e);say('FAIL',e.message);process.exitCode=1;}
finally{
  evidence.finishedAt=new Date().toISOString();
  writeFileSync(path.join(OUT,'external-weights-demo.json'),JSON.stringify(evidence,null,1));
  writeFileSync(path.join(OUT,'external-weights-demo.log'),log.join('\n')+'\n');
  for(const w of servers)w.kill();
  for(const p of profiles)await rm(p,{recursive:true,force:true}).catch(()=>{});
  await rm(WORK,{recursive:true,force:true}).catch(()=>{});
  console.log(failed?'external-weights-demo e2e: FAILED':'external-weights-demo e2e: ok');
}
