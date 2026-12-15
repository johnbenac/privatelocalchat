process.env.PLC_E2E_BRANCH = 'dev'; // the file-set test hook lives inside the dev diagnostics markers
import {launch,assert} from './harness.mjs';
// The on-device image model as a resident of the memory manager, with the real page: the Memory card lists it with the published peak, and the "One model at a time" switch
// unloads a chat model before the image engine loads and the image engine before the chat model is used. Never left loaded after the work ends is checked by Unload.
// Stand-ins: the image engine (a fake loader given to ctl.resident; drawing is T1596) and the chat model (a resident of kind chat). What this does NOT show: a real chat
// model and a real Tiny SD engine in one browser (the host cannot hold both), nor a phone.
const mocks=()=>{
 window.__plcImageSet=async({tinySdManifest})=>({manifest:tinySdManifest(),source:{async open(){throw new TypeError('Failed to fetch');}},env:{webgpu:{available:true,shaderF16:true,isFallbackAdapter:false,maxBufferSize:4*2**30},deviceMemoryGB:16}});
};
const h=await launch({init:mocks,port:19453,storage:{'plc.test.image':'1'}});const {page}=h;
page.on('dialog',d=>{console.error('NATIVE DIALOG (not allowed):',d.message());d.dismiss();process.exitCode=1;});
const ok=n=>console.log('PASS',n);
try{
 await page.waitForFunction(()=>!document.querySelector('#messageInput').disabled);
 await page.evaluate(async()=>{
  const m=await window.plcMemoryReady();const ctl=await window.plcApp.loadImageModel();
  window.__t={chat:'loaded',chatUnloads:0,engine:0,engineUnloads:0};
  m.register({id:'fake-chat',kind:'chat',label:'the chat model',state:()=>window.__t.chat,isBusy:()=>false,unload:async()=>{window.__t.chatUnloads++;window.__t.chat='unloaded';}});
  ctl.resident.setEngineLoader(async()=>{window.__t.engine++;return {unload:async()=>{window.__t.engineUnloads++;}};});
  window.__ctl=ctl;window.__m=m;
 });
 // the card lists the image model with the advisory peak
 await page.evaluate(()=>window.plcShell.openSettings('models'));
 await page.waitForSelector('#memoryCard');
 const card=await page.textContent('#memoryCard');
 assert(/the image model/i.test(card)&&/Not in memory/.test(card),'the Memory card lists the image model: '+card);
 assert(await page.evaluate(()=>__m.snapshot().residents.find(r=>r.id==='image').estimateBytes===10e9),'with the published peak');
 ok('the image model is a resident, with its advisory size');
 // switch off: loading it unloads nothing
 await page.evaluate(()=>window.plcShell.closeSettings?.());
 await page.evaluate(()=>__ctl.resident.load());
 assert(await page.evaluate(()=>__t.chatUnloads===0&&__t.chat==='loaded'&&__ctl.resident.state()==='loaded'),'switch off: both in memory');
 ok('switch off: nothing is unloaded');
 // switch on: the chat model is unloaded before the image engine loads
 await page.evaluate(()=>__ctl.resident.unload());
 await page.evaluate(()=>window.plcShell.openSettings('models'));
 await page.waitForSelector('#oneAtATime');await page.locator('#oneAtATime').check();
 await page.evaluate(()=>window.plcShell.closeSettings?.());
 await page.evaluate(()=>{window.__seen=[];__m.subscribe(s=>{if(s.activity)__seen.push(s.activity.text);});});
 await page.evaluate(()=>{__t.chat='loaded';});
 await page.evaluate(()=>__ctl.resident.use(async()=>{}));
 assert(await page.evaluate(()=>__t.chatUnloads===1&&__t.chat==='unloaded'),'the chat model was unloaded for the image model');
 assert(await page.evaluate(()=>__seen.some(t=>/Unloading the chat model to make room for the image model/.test(t))),'and it was explained: '+await page.evaluate(()=>__seen.join('|')));
 ok('switch on: chat model unloaded before the image model');
 // the other way round
 await page.evaluate(async()=>{(await __m.acquire('fake-chat')).release();});
 assert(await page.evaluate(()=>__t.engineUnloads===2&&__ctl.resident.state()==='unloaded'),'the image engine was unloaded for the chat model');
 ok('switch on: image model unloaded before the chat model');
 // the row in Settings follows the resident (loaded) and Unload frees it
 await page.evaluate(()=>__ctl.resident.load());
 await page.evaluate(()=>window.plcShell.openSettings('models'));
 await page.waitForSelector('#memoryCard');
 assert(/In memory/.test(await page.textContent('#memoryCard')),'the card shows it in memory');
 await page.evaluate(()=>__m.unload('image'));
 assert(await page.evaluate(()=>__ctl.resident.state()==='unloaded'&&__t.engineUnloads===3),'Unload frees the engine; nothing is left loaded');
 ok('Unload leaves nothing loaded');
 assert(h.errors.length===0,'no page errors: '+h.errors.join('|'));
 console.log('image-memory e2e passed');
}catch(e){console.error(e);console.error(h.errors);process.exitCode=1;}finally{await h.close();}
