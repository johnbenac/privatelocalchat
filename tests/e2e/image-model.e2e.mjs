process.env.PLC_E2E_BRANCH = 'dev'; // the file-set test hook lives inside the dev diagnostics markers, which only dev builds keep
import {launch,assert} from './harness.mjs';
// Settings > Models > Other models: the on-device image model (Tiny SD). Driven with visible controls only, in a real browser and its real private file system (OPFS), with a SHRUNK file
// set (the real names, the unet in two parts, a few KB per file, real SHA-256) served by an in-page fake source: no real model is downloaded here.
//   download (asks first, shows progress, downloaded) · reopen with the network off · a damaged file is found and removed · a file with wrong bytes is refused · Cancel · Remove (says how
//   much it freed) · "Not available in this browser" without WebGPU · the Storage screen lists it.
// Fake files and a fake source: what this does NOT show is a real 1 GB download from the CDN, a real graphics card, or Safari (later device cards).
const mocks=()=>{
 const fake=window.__imgFake={opens:[],lie:null,slowMs:12};
 const flags=()=>{try{return JSON.parse(sessionStorage.getItem('imgFlags')||'{}');}catch{return {};}};
 const sha=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
 const bytesFor=(name,n)=>Uint8Array.from({length:n},(_,i)=>(name.charCodeAt(i%name.length)*31+i*7)&255);
 window.__plcImageSet=async({tinySdManifest})=>{
  const real=tinySdManifest(),contents=new Map(),files=[];
  for(const [i,a] of real.descriptor.artifacts.entries()){const b=bytesFor(a.name,3000+i*517);contents.set(a.name,b);files.push([a.name,a.role,b.length,await sha(b)]);}
  const parts=real.view.joins[0].parts,whole=new Uint8Array(parts.reduce((n,p)=>n+contents.get(p).length,0));let at=0;for(const p of parts){whole.set(contents.get(p),at);at+=contents.get(p).length;}
  const joins=[{...real.view.joins[0],bytes:whole.length,sha256:await sha(whole)}];
  fake.contents=contents;fake.total=[...contents.values()].reduce((n,b)=>n+b.length,0);fake.names=[...contents.keys()];
  const source={async open({name,offset}){
   fake.opens.push(name+'@'+offset);
   if(flags().offline)throw new TypeError('Failed to fetch');
   let data=contents.get(name);const f=flags();if(f.lie===name){data=Uint8Array.from(data);data[0]^=255;}
   const rest=data.slice(offset);let pos=0;
   return {offset,body:new ReadableStream({async pull(c){await new Promise(r=>setTimeout(r,fake.slowMs));if(pos>=rest.length){c.close();return;}c.enqueue(rest.slice(pos,pos+400));pos+=400;}})};
  }};
  const webgpu=f=>f.env==='none'?{available:false}:{available:true,shaderF16:true,isFallbackAdapter:false,maxBufferSize:4*2**30};
  return {manifest:tinySdManifest({files,joins}),source,env:{webgpu:webgpu(flags()),deviceMemoryGB:8}};
 };
};
const h=await launch({init:mocks,port:19451,storage:{'plc.test.image':'1'}});const {page}=h;
page.on('dialog',d=>{console.error('NATIVE DIALOG (not allowed):',d.message());d.dismiss();process.exitCode=1;});
const ok=n=>console.log('PASS',n);
const card=()=>page.locator('#imageModel');
const rowText=async()=>((await card().locator('.model-row').first().textContent())||'').replace(/\s+/g,' ');
const state=()=>card().locator('.model-row').first().getAttribute('data-state');
const dialog=async label=>{await page.waitForSelector('.app-dialog');const text=await page.locator('.app-dialog').innerText();await page.locator('.app-dialog button',{hasText:label}).last().click();await page.waitForSelector('.app-dialog',{state:'detached'});return text;};
const openModels=async()=>{await page.evaluate(()=>window.plcShell.openSettings('models'));await page.waitForSelector('#imageModel .model-row',{timeout:15000});};
const opfsFiles=()=>page.evaluate(async()=>{const out=[];const walk=async(d,p)=>{for await(const [n,hd] of d.entries()){if(hd.kind==='directory')await walk(hd,p+n+'/');else out.push({name:p+n,size:(await hd.getFile()).size});}};try{await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('plc-image-models'),'');}catch{}return out;});
const flag=(k,v)=>page.evaluate(([k,v])=>{const f=JSON.parse(sessionStorage.getItem('imgFlags')||'{}');if(v==null)delete f[k];else f[k]=v;sessionStorage.setItem('imgFlags',JSON.stringify(f));},[k,v]);
const reload=async()=>{await page.reload();await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});};
try{
 await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});
 await openModels();

 // the row: not downloaded, with its size, the licence beside it, no Load button
 assert(await state()==='none','not downloaded at first: '+await state());
 assert(/Tiny SD/.test(await rowText())&&/Not downloaded \(\d/.test(await rowText()),'the row names the model and shows its size: '+await rowText());
 assert(/CreativeML Open RAIL-M/.test(await page.locator('#imageLicenceNote').textContent()),'the licence is named beside the model');
 assert(await card().getByRole('button',{name:'Load',exact:true}).count()===0,'no Load button: drawing and loading come later');
 ok('not downloaded, with size and licence');

 // Download asks first, says the size and the licence, shows progress and ends downloaded; no file is kept before the answer
 await card().getByRole('button',{name:'Download',exact:true}).click();
 const asked=await dialog('Cancel');
 assert(/Download Tiny SD\?|draws pictures on this device/.test(asked)&&/not sent anywhere/.test(asked)&&/CreativeML Open RAIL-M/.test(asked)&&/\d+(\.\d+)? (KB|MB|GB)/.test(asked),'the question names size, privacy and licence: '+asked);
 assert((await page.evaluate(()=>window.__imgFake.opens.length))===0&&await state()==='none','declining fetches nothing');
 ok('Download asks first; declining does nothing');
 await card().getByRole('button',{name:'Download',exact:true}).click();await dialog('Download');
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='downloading',null,{timeout:5000});
 await page.waitForFunction(()=>document.querySelectorAll('#imageModel progress').length===1,null,{timeout:5000}).catch(()=>{});
 assert(await card().locator('progress').count()===1,'progress is shown while it downloads');
 assert(await card().getByRole('button',{name:'Cancel',exact:true}).count()===1,'with a Cancel button');
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='downloaded',null,{timeout:30000});
 const files=await opfsFiles(),names=files.map(f=>f.name.split('/').slice(1).join('/')).sort(),expected=await page.evaluate(()=>window.__imgFake.names.slice().sort());
 assert(JSON.stringify(names)===JSON.stringify(expected),'all seven files are in private storage, the unet as two parts: '+names);
 assert(/Downloaded \(/.test(await rowText())&&/not in memory/.test(await rowText()),'downloaded, not in memory: '+await rowText());
 assert(await page.evaluate(()=>localStorage.getItem('plc.imageDownloadIntent.v1'))===null,'the request is cleared when done');
 ok('downloaded: seven verified files in OPFS');

 // reopen with the network off: the files are found, nothing is fetched
 await flag('offline',true);await reload();await openModels(); // the page itself is served locally; the model source is what is unreachable
 assert(await state()==='downloaded','after a reload with the network off it is still downloaded');
 assert((await page.evaluate(()=>window.__imgFake.opens.length))===0,'and nothing was fetched');
 await flag('offline',null);
 ok('offline reopen');

 // a damaged file (same length, one byte flipped) is found by Check files and removed
 await page.evaluate(async()=>{const d=await (await navigator.storage.getDirectory()).getDirectoryHandle('plc-image-models');const set=[];for await(const [n,hd] of d.entries())set.push(hd);const unet=await (await set[0].getDirectoryHandle('unet')).getFileHandle('model.onnx.part2');const b=new Uint8Array(await (await unet.getFile()).arrayBuffer());b[5]^=1;const w=await unet.createWritable();await w.write(b);await w.close();});
 await card().getByRole('button',{name:'Check files'}).click();
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='none',null,{timeout:10000});
 assert(!(await opfsFiles()).some(f=>f.name.endsWith('part2')),'the damaged part is gone from storage');
 assert(/kept/.test(await rowText()),'the other files are said to be kept: '+await rowText());
 ok('a damaged file is refused and removed');
 // downloading again fetches only that part
 await page.evaluate(()=>{window.__imgFake.opens.length=0;});
 await card().getByRole('button',{name:'Download',exact:true}).click();await dialog('Download');
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='downloaded',null,{timeout:30000});
 assert(JSON.stringify(await page.evaluate(()=>window.__imgFake.opens))==='["unet/model.onnx.part2@0"]','only the removed part was fetched again');
 ok('the repair downloads only what is missing');

 // Remove asks, frees, and says how much
 await card().getByRole('button',{name:'Remove',exact:true}).click();
 const removeAsk=await dialog('Remove');
 assert(/deleted from this device/.test(removeAsk)&&/chats are kept/.test(removeAsk),'Remove asks first: '+removeAsk);
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='none',null,{timeout:10000});
 const total=await page.evaluate(()=>window.__imgFake.total);
 const note=await page.locator('#imageRemoved').textContent();
 assert(/^Removed\. .+ freed\.$/.test(note),'it says how much was freed: '+note);
 assert((await opfsFiles()).length===0,'nothing is left in private storage');
 void total;
 ok('Remove frees the storage and says how much');

 // a file that arrives with the wrong bytes is refused and nothing of it is kept
 await flag('lie','vae_decoder/model.onnx');await reload();await openModels();
 await card().getByRole('button',{name:'Download',exact:true}).click();await dialog('Download');
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='failed',null,{timeout:30000});
 assert(/^Did not download\. Checksum mismatch/i.test((await page.locator('#imageModel .model-row .set-desc').textContent()).trim()),'the row says what did not happen, then why: '+await rowText());
 assert(!(await opfsFiles()).some(f=>f.name.includes('/vae_decoder/')),'the refused file is not kept');
 assert(await card().getByRole('button',{name:'Try again'}).count()===1,'and offers to try again');
 ok('a wrong file is refused');
 await flag('lie',null);
 // the failed set keeps its good files (and says so); remove them so the next step starts from nothing
 await card().getByRole('button',{name:'Remove',exact:true}).click();await dialog('Remove');
 await page.waitForFunction(()=>{const r=document.querySelector('#imageModel .model-row');return r?.dataset.state==='none'&&!/kept/.test(r.textContent);},null,{timeout:10000});

 // Cancel stops it
 await reload();await openModels();
 await page.evaluate(()=>{window.__imgFake.slowMs=40;});
 await card().getByRole('button',{name:/Download|Try again/}).click();await dialog('Download');
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='downloading',null,{timeout:5000});
 // the buttons stay put while the progress moves: a button replaced on every tick lost clicks and threw a keyboard user's focus away
 const kept=await page.evaluate(async()=>{const b=document.querySelector('#imageModel .model-row button');b.focus();const t0=document.querySelector('#imageModel .model-row').textContent;
   await new Promise(r=>setTimeout(r,600));return {same:b.isConnected,focus:document.activeElement===b,moved:document.querySelector('#imageModel .model-row').textContent!==t0};});
 assert(kept.same&&kept.focus,'the Cancel button and its focus survive the progress updates: '+JSON.stringify(kept));
 await card().getByRole('button',{name:'Cancel',exact:true}).click();
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='none'&&!document.querySelector('#imageModel progress'),null,{timeout:10000});
 assert(await page.evaluate(()=>localStorage.getItem('plc.imageDownloadIntent.v1'))===null,'no request is left behind');
 if(await card().getByRole('button',{name:'Remove',exact:true}).count()){await card().getByRole('button',{name:'Remove',exact:true}).click();await dialog('Remove');}
 ok('Cancel stops the download');

 // the Storage screen lists it in the same words (download first)
 await page.evaluate(()=>{window.__imgFake.slowMs=1;});
 await card().getByRole('button',{name:'Download',exact:true}).click();await dialog('Download');
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='downloaded',null,{timeout:30000});
 await page.evaluate(()=>window.plcApp.openStorage());
 await page.waitForSelector('.app-dialog th',{timeout:10000});
 const storageText=await page.locator('.app-dialog').innerText();
 assert(/Image model: Tiny SD/.test(storageText)&&/Downloaded/.test(storageText),'the Storage screen lists the image model: '+storageText.slice(0,300));
 await page.keyboard.press('Escape');
 ok('the Storage screen lists it');

 // without WebGPU: plain words, no Download, files already kept can still be removed
 await flag('env','none');await reload();await openModels();
 assert(await state()==='downloaded','kept files are still listed (so they can be removed)');
 await card().getByRole('button',{name:'Remove',exact:true}).click();await dialog('Remove');
 await page.waitForFunction(()=>document.querySelector('#imageModel .model-row')?.dataset.state==='none',null,{timeout:10000});
 assert(/Not available in this browser/.test(await rowText()),'the row says it plainly: '+await rowText());
 assert(await card().getByRole('button',{name:'Download',exact:true}).count()===0,'there is no Download button for a browser that cannot run it');
 assert(await card().locator('[data-advisory]').count()===0,'no device advice for a device that cannot run it');
 ok('no WebGPU: Not available in this browser');

 assert(h.errors.length===0,'no page errors: '+h.errors.join(' | '));
 console.log('ALL PASS');
}catch(e){console.error(e);console.error(await page.locator('#imageModel').innerText().catch(()=>'(no card)'));process.exitCode=1;}
finally{await h.close();}
