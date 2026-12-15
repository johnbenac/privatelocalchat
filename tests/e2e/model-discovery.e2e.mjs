// Settings > Models > More models: run-time model discovery from the model source's catalogue (docs/MODEL-DISCOVERY.md). Built with an operator's model source that is a FAKE CDN
// (https://fake-cdn.test/models/, answered through the browser's request interception from tests/helpers/fake-cdn.mjs: a catalogue, manifests and a shrunk file set with real SHA-256).
// The point: a model the app has NO pin for appears, asks, downloads, is verified byte for byte and shows downloaded WITHOUT any change to the app's code (the test adds nothing to
// runtime/providers/catalog-data.mjs and checks that the model is not named there). Driven with visible controls only, in a real browser and its real private file system (OPFS).
// A downloaded language model is then LOADED from its row (Load / Unload): its tier is added to the running model host (model-runtime 1.17.0 addTier), the engine reads the verified files
// from private storage, and the memory manager's chat-model resident goes to "loaded". The engine itself is a STUB here: the page's wllama.js is answered with a fake class that only records
// the size of the file it was handed (reported to the fake CDN as /__stub/loadModel). A second model added to the fake CDN afterwards needs no code change either.
// After each Load a message is sent through the chat UI and the reply bubble must carry the stub engine's text (witness T2898: the sender threw "unknown tier" for a discovered tier).
// Not shown: a real model from the live CDN, real generation on a real GGUF, Safari, a phone (docs/MODEL-DISCOVERY.md, "Loading").
import {writeFileSync,mkdtempSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
const dir=mkdtempSync(path.join(tmpdir(),'plc-discovery-'));
const overrideFile=path.join(dir,'app-config.json');
writeFileSync(overrideFile,JSON.stringify({modelSources:[{id:'fake',label:'Fake CDN',base:'https://fake-cdn.test/models/'}]}));
process.env.APP_CONFIG_OVERRIDE=overrideFile;
process.env.PLC_E2E_BRANCH??='local';
const {launch,assert}=await import('./harness.mjs');
const {buildFakeCdn}=await import('../helpers/fake-cdn.mjs');
const FAMILY='Fresh-Model-Not-In-The-App';
const cdn=buildFakeCdn({root:'https://fake-cdn.test/',models:[
 {family:FAMILY,revision:'rev1',discovery:{order:10,displayName:'Fresh Test Model'},ggufBytes:6000,licenseText:'FRESH LICENCE TEXT: use it for tests only.\n'},
 {family:'Future-Engine-Model',revision:'rev1',discovery:{order:20,displayName:'Future Engine Model',engine:'future-engine'}},
 {family:'Tampered-Model',revision:'rev1',discovery:{order:30,displayName:'Tampered Model'},tamperManifest:true},
 {family:'Newer-Abi-Model',revision:'rev1',discovery:{order:40,displayName:'Newer Abi Model',engineCapabilityVersion:2}},
]});
assert(!readFileSync('runtime/providers/catalog-data.mjs','utf8').includes(FAMILY)&&!readFileSync('chat/models/services.mjs','utf8').includes(FAMILY),'the app names no such model: it is data only');
const h=await launch({port:19461});const {page}=h;
page.on('dialog',d=>{console.error('NATIVE DIALOG (not allowed):',d.message());d.dismiss();process.exitCode=1;});
const ok=n=>console.log('PASS',n);
let offline=false;
const hits=[],loads=[];
const STUB_WLLAMA=`export class Wllama{
 constructor(p,c){this.cacheManager={};}
 setCompat(){} getWorkerResources(){return {compat:true};} setFlightKnobs(){} enableTiedEmbeddingOffload(){}
 async loadModel(blobs,params){this.size=blobs[0].size;await fetch('https://fake-cdn.test/__stub/loadModel?size='+blobs[0].size+'&n_ctx='+params.n_ctx+'&jinja='+params.jinja);}
 async createChatCompletion(p){const text='STUB-REPLY size='+this.size+' for '+(p.messages.at(-1)?.content||'');return {[Symbol.asyncIterator](){let n=0;return {async next(){n++;if(n===1)return {done:false,value:{choices:[{delta:{content:text}}]}};if(n===2)return {done:false,value:{choices:[{delta:{},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}}};return {done:true,value:undefined};}};}};}
 getLoadedContextInfo(){return {n_ctx:2048,n_batch:128,n_ubatch:32,n_vocab:10,n_ctx_train:8192,metadata:{'general.architecture':'llama','general.name':'stub','general.file_type':2}};}
 async getRuntimeMemory(){return {};} async exit(){}
}`;
await page.route('**/runtime/providers/vendor/wllama/v1q/wllama.js',route=>route.fulfill({status:200,contentType:'text/javascript',body:STUB_WLLAMA,headers:{'cross-origin-resource-policy':'same-origin'}}));
await page.route('https://fake-cdn.test/**',async route=>{
 const url=route.request().url();if(url.includes('/__stub/')){loads.push(url);await route.fulfill({status:200,body:'ok',headers:{'access-control-allow-origin':'*','cross-origin-resource-policy':'cross-origin'}});return;}hits.push(url);
 if(offline){await route.abort('internetdisconnected');return;}
 const res=cdn.respond(url,{headers:await route.request().allHeaders()});
 const body=Buffer.from(await res.arrayBuffer());
 await route.fulfill({status:res.status,body,headers:{'access-control-allow-origin':'*','access-control-expose-headers':'Content-Range','cross-origin-resource-policy':'cross-origin','content-type':'application/octet-stream',...(res.headers.get('content-range')?{'content-range':res.headers.get('content-range')}:{})}});
});
const card=()=>page.locator('#moreModels');
const rowOf=name=>card().locator('.model-row',{hasText:name});
const text=async name=>((await rowOf(name).textContent())||'').replace(/\s+/g,' ');
const dialog=async label=>{await page.waitForSelector('.app-dialog');const t=await page.locator('.app-dialog').innerText();await page.locator('.app-dialog button',{hasText:label}).last().click();await page.waitForSelector('.app-dialog',{state:'detached'});return t;};
const openModels=async()=>{await page.evaluate(()=>window.plcShell.openSettings('models'));await page.waitForSelector('#moreModels',{timeout:15000});};
const reload=async()=>{await page.reload();await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});};
const opfs=()=>page.evaluate(async()=>{const out=[];const walk=async(d,p)=>{for await(const [n,hd] of d.entries()){if(hd.kind==='directory')await walk(hd,p+n+'/');else out.push({name:p+n,size:(await hd.getFile()).size});}};try{await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('plc-discovered-models'),'');}catch{}return out;});
const sendInChat=async msg=>{
 await page.keyboard.press('Escape');
 await page.waitForSelector('#settingsPage',{state:'hidden',timeout:5000});
 const before=await page.locator('.message.assistant').count();
 await page.fill('#messageInput',msg);await page.click('#sendBtn');
 await page.waitForFunction(n=>{const a=[...document.querySelectorAll('.message.assistant')];return a.length>n&&!a[a.length-1].classList.contains('streaming')&&a[a.length-1].innerText.trim().length>0;},before,{timeout:20000});
 return (await page.locator('.message.assistant').last().innerText()).trim();
};
try{
 await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});
 await openModels();

 // off by default: nothing was requested from the model source
 assert(hits.length===0,'nothing is requested before the person opts in: '+hits);
 assert(await card().getByRole('button',{name:'Show more models'}).count()===1,'the list is off, with one button to turn it on');
 ok('off until the person turns it on; nothing requested');

 await card().getByRole('button',{name:'Show more models'}).click();
 await rowOf('Fresh Test Model').waitFor({timeout:15000});
 assert(hits.every(u=>u.startsWith('https://fake-cdn.test/')),'only the configured source is asked: '+hits);
 assert(hits[0]==='https://fake-cdn.test/catalog.json','the catalogue is read first from the source root: '+hits[0]);
 const t=await text('Fresh Test Model');
 assert(/Not downloaded \(\d/.test(t)&&/Apache-2\.0/.test(t)&&/wllama/.test(t),'the row shows state, size, licence and engine: '+t);
 assert(await card().getByRole('button',{name:'Download',exact:true}).count()===1,'only the model this version can offer has a Download button');
 assert(/Not available in this version/.test(await text('Future Engine Model'))&&/Not available in this version/.test(await text('Newer Abi Model')),'an unknown engine and a newer engine version are "Not available in this version"');
 assert(/Not available in this version/.test(await text('Tampered Model'))&&/does not match/.test(await text('Tampered Model')),'a manifest that does not match its pin is not offered');
 assert(await rowOf('Fresh Test Model').getAttribute('data-state')==='none','the row is in the shared vocabulary');
 assert(await page.locator('#installedModels').innerText().then(x=>!/Fresh Test Model/.test(x)),'it is not mixed into the shipped models');
 assert(await card().getByRole('button',{name:/^(Load|Use)$/}).count()===0,'nothing to load before it is downloaded');
 assert(await card().locator('[data-fit]').first().textContent().then(x=>/Tried on A test device/.test(x)),'device fit is shown in plain words');
 ok('the model appears from the catalogue with no code change; unavailable ones are said so');

 // Download asks first: size, where it goes, the whole licence; declining fetches no model file
 await rowOf('Fresh Test Model').getByRole('button',{name:'Download',exact:true}).click();
 const asked=await dialog('Cancel');
 assert(/Download Fresh Test Model\?|is not one of the models that come with this app/.test(asked)&&/FRESH LICENCE TEXT/.test(asked)&&/Apache-2\.0/.test(asked)&&/not sent anywhere/.test(asked)&&/\d+(\.\d+)? (KB|MB|GB)/.test(asked),'the question shows the size, the licence and the text: '+asked.slice(0,300));
 assert(!hits.some(u=>u.endsWith('.gguf')),'declining fetches no model file');
 assert((await opfs()).length===0,'and keeps nothing');
 ok('Download asks first with the licence; declining does nothing');

 await rowOf('Fresh Test Model').getByRole('button',{name:'Download',exact:true}).click();await dialog('Download');
 await page.waitForFunction(()=>[...document.querySelectorAll('#moreModels .model-row')].find(r=>/Fresh Test Model/.test(r.textContent))?.dataset.state==='downloaded',null,{timeout:30000});
 const files=await opfs(),want=[...cdn.urls.entries()].filter(([u])=>u.includes('/'+FAMILY+'/rev1/')&&!u.endsWith('MANIFEST.json')).map(([u,b])=>[u.split('/rev1/')[1],b.length]).sort();
 assert(JSON.stringify(files.map(f=>[f.name.split('/').slice(1).join('/'),f.size]).sort())===JSON.stringify(want),'every file is in private storage with its exact size: '+JSON.stringify(files));
 assert(/Downloaded \(/.test(await text('Fresh Test Model'))&&/not in memory/.test(await text('Fresh Test Model')),'downloaded: '+await text('Fresh Test Model'));
 assert(/Load it to use it for new replies/.test(await card().innerText()),'it says plainly how to use it');
 ok('downloaded and verified: every file is in OPFS with its pinned size');

 // Check files re-reads every byte against the pin; Read licence shows the text
 await rowOf('Fresh Test Model').getByRole('button',{name:'Check files'}).click();
 await rowOf('Fresh Test Model').getByRole('button',{name:'Read licence'}).click();
 assert(/FRESH LICENCE TEXT/.test(await dialog('OK')),'the licence text is readable');
 ok('check and read licence');

 // Load: the tier is added to the running host and the engine is handed the verified GGUF
 const tierOf=()=>page.evaluate(()=>({sel:window.localModels.state.selection.tier,load:window.localModels.state.load.state,loadTier:window.localModels.state.load.tier,tiers:Object.keys(window.localModels.state.tiers)}));
 const shippedTiers=(await tierOf()).tiers;
 await page.evaluate(()=>window.localModels.setMode('api'));
 await rowOf('Fresh Test Model').getByRole('button',{name:'Load',exact:true}).click();
 await page.waitForFunction(()=>[...document.querySelectorAll('#moreModels .model-row')].find(r=>/Fresh Test Model/.test(r.textContent))?.dataset.state==='loaded',null,{timeout:30000});
 let t1=await tierOf();
 assert(t1.load==='ready'&&t1.sel===t1.loadTier&&t1.sel.startsWith('more-')&&t1.tiers.length===shippedTiers.length+1,'the host has the added tier chosen and loaded: '+JSON.stringify(t1));
 assert(loads.length===1&&/size=6000&/.test(loads[0])&&/jinja=true/.test(loads[0])&&/n_ctx=2048/.test(loads[0]),'the engine was handed the 6000-byte verified file: '+loads);
 assert(await rowOf('Fresh Test Model').getByRole('button',{name:'Unload',exact:true}).count()===1,'the row now offers Unload');
 const resident=await page.evaluate(async()=>{const m=await window.plcMemoryReady();return JSON.stringify(m.snapshot());});
 assert(/chat-llm/.test(resident)&&/loaded/.test(resident),'the memory manager knows the chat model is loaded: '+resident.slice(0,300));
 assert(await page.locator('#installedModels').innerText().then(x=>!/Fresh Test Model/.test(x)),'the shipped list still does not show it');
 assert(await page.evaluate(()=>window.localModels.mode)==='local','loading a discovered model leaves the app in local mode');
 {const reply=await sendInChat('hello one');assert(/STUB-REPLY size=6000 for hello one/.test(reply),'the chat UI shows the reply the stub engine made for the first model: '+reply);}
 await openModels();
 ok('Load: added to the host, the engine got the verified file, the memory manager has it loaded');

 // a second model published after the first needs no change: the list is refreshed and it is downloaded and loaded the same way
 {const two=buildFakeCdn({root:'https://fake-cdn.test/',models:[{family:FAMILY,revision:'rev1',discovery:{order:10,displayName:'Fresh Test Model'},ggufBytes:6000,licenseText:'FRESH LICENCE TEXT: use it for tests only.\n'},{family:'Second-Model-Added-Later',revision:'rev7',discovery:{order:15,displayName:'Second Added Model',entrypoint:'second.gguf'},ggufBytes:7000}]});
  for(const [u,b] of two.urls)if(!cdn.urls.has(u)||u.endsWith('catalog.json'))cdn.urls.set(u,b);}
 await card().getByRole('button',{name:'Refresh'}).click();
 await rowOf('Second Added Model').waitFor({timeout:15000});
 await rowOf('Second Added Model').getByRole('button',{name:'Download',exact:true}).click();await dialog('Download');
 await page.waitForFunction(()=>[...document.querySelectorAll('#moreModels .model-row')].find(r=>/Second Added Model/.test(r.textContent))?.dataset.state==='downloaded',null,{timeout:30000});
 await rowOf('Second Added Model').getByRole('button',{name:'Load',exact:true}).click();
 await page.waitForFunction(()=>[...document.querySelectorAll('#moreModels .model-row')].find(r=>/Second Added Model/.test(r.textContent))?.dataset.state==='loaded',null,{timeout:30000});
 const t2=await tierOf();
 assert(t2.sel!==t1.sel&&t2.sel.startsWith('more-')&&t2.tiers.length===shippedTiers.length+2&&t2.load==='ready','the second model is its own tier, loaded: '+JSON.stringify(t2));
 assert(loads.length===2&&/size=7000&/.test(loads[1]),'the engine was handed the second file: '+loads);
 {const reply=await sendInChat('hello two');assert(/STUB-REPLY size=7000 for hello two/.test(reply),'the chat UI shows the reply for the second model, with no code change: '+reply);}
 await openModels();
 assert(!readFileSync('runtime/providers/catalog-data.mjs','utf8').includes('Second-Model-Added-Later'),'still no code names it');
 ok('a second published model is listed, downloaded and loaded with no code change');
 await rowOf('Second Added Model').getByRole('button',{name:'Unload',exact:true}).click();
 await page.waitForFunction(()=>[...document.querySelectorAll('#moreModels .model-row')].find(r=>/Second Added Model/.test(r.textContent))?.dataset.state==='downloaded',null,{timeout:15000});
 ok('Unload frees the model from memory; its files stay');
 await rowOf('Second Added Model').getByRole('button',{name:'Remove',exact:true}).click();await dialog('Remove');
 await page.waitForFunction(()=>[...document.querySelectorAll('#moreModels .model-row')].find(r=>/Second Added Model/.test(r.textContent))?.dataset.state==='none',null,{timeout:15000});

 // offline reopen: the saved list is shown, the files are found, nothing needs the network
 offline=true;hits.length=0;await reload();await openModels();
 await rowOf('Fresh Test Model').waitFor({timeout:15000});
 assert(await rowOf('Fresh Test Model').getAttribute('data-state')==='downloaded','after a reload with the source unreachable it is still downloaded');
 await page.waitForSelector('#moreStatus',{timeout:15000});
 assert(/saved earlier/.test(await page.locator('#moreStatus').textContent()),'the list says it is the saved one: '+await page.locator('#moreStatus').textContent());
 assert(h.errors.filter(e=>!/Failed to load resource|ERR_INTERNET|net::/i.test(e)).length===0,'offline raised no error: '+h.errors);
 offline=false;
 ok('offline: the saved list, still downloaded, no error');

 // remove frees the storage
 await rowOf('Fresh Test Model').getByRole('button',{name:'Remove',exact:true}).click();await dialog('Remove');
 await page.waitForFunction(()=>[...document.querySelectorAll('#moreModels .model-row')].find(r=>/Fresh Test Model/.test(r.textContent))?.dataset.state==='none',null,{timeout:10000});
 assert((await opfs()).length===0,'nothing is left in private storage');
 assert(/^Removed\. .+ freed\.$/.test(await page.locator('#moreRemoved').textContent()),'it says how much was freed');
 ok('remove frees the storage');

 // hide and forget
 await card().getByRole('button',{name:'Hide and forget the list'}).click();
 assert(await page.evaluate(()=>localStorage.getItem('plc.moreModels.v1'))===null,'the saved list is gone');
 assert(await card().getByRole('button',{name:'Show more models'}).count()===1,'the list is off again');
 ok('hide and forget');

 assert(h.errors.filter(e=>!/Failed to load resource|ERR_INTERNET|net::/i.test(e)).length===0,'no page errors: '+h.errors.join(' | '));
 console.log('ALL PASS');
}catch(e){console.error(e);console.error(await page.locator('#moreModels').innerText().catch(()=>'(no card)'));process.exitCode=1;}
finally{await h.close();}
