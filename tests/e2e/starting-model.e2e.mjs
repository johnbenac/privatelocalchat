// The model pill shows the model that is present when the person has chosen none (chat/models/starting-model.mjs, docs/MODEL-UI-PLAN.md).
// A copy whose own host serves the tiny model only (an offline appliance) is started in a real browser:
//   nothing chosen            the pill shows SmolLM2-135M (not "Qwen3.5-2B, Not downloaded"), and nothing is saved as a choice
//   the person chose Qwen     the choice is kept, even though only the tiny model is served
//   choosing the shown model  is still a choice and is saved
//   the host serves nothing   the starting model stands, "Not downloaded", as before
//   node scripts/e2e.mjs starting-model
process.env.PLC_E2E_BRANCH??='main';
import {writeFileSync,mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
const {launch,assert}=await import('./harness.mjs');
const ok=n=>console.log('PASS '+n);
const NANO_DIR='SmolLM2-135M-Instruct-Q4_K_M/';
const dir=mkdtempSync(path.join(tmpdir(),'plc-start-'));
const own=path.join(dir,'app-config.json');
writeFileSync(own,JSON.stringify({modelSources:[{id:'here',label:'This computer',base:'/models/'}]}));
process.env.APP_CONFIG_OVERRIDE=own;
process.env.SITE_DIR='tests/fixtures/site';

async function variant(name,{serve,storage={},hold=0},port,run){
  const h=await launch({port,storage,init:()=>localStorage.setItem('plc.inferenceMode.v1','local')});
  const asked=[];
  try{
    await h.page.route(url=>new URL(url).pathname.startsWith('/models/'),async route=>{
      const u=route.request().url();asked.push(route.request().method()+' '+u);
      if(hold)await new Promise(r=>setTimeout(r,hold));
      if(serve&&u.includes(NANO_DIR))return route.fulfill({status:200,body:''}); // a HEAD answer without a length: present
      return route.fulfill({status:404,body:''});
    });
    await h.page.goto(h.origin+'/');
    const t0=Date.now();
    await h.page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell)&&window.localModels?.state,null,{timeout:30000}).catch(async e=>{console.log(await h.page.evaluate(()=>JSON.stringify({b:window.__plcBooted,s:Boolean(window.plcShell),l:typeof window.localModels,st:Boolean(window.localModels?.state)})),h.errors);throw e;});
    h.bootMs=Date.now()-t0;
    await h.page.waitForTimeout(hold?hold+3500:1500); // the start-up check and the probe finish
    await run(h.page,asked,h);
    ok(name);
  }finally{await h.close();}
}
const sel=p=>p.evaluate(()=>({tier:window.localModels.selectedTier,chosenBy:window.localModels.state.selection.chosenBy,saved:localStorage.getItem('plc.models.v1'),mode:window.localModels.mode}));
const pillText=p=>p.evaluate(()=>document.querySelector('#modelPill, .model-pill, [data-model-pill]')?.innerText||'');

try{
  await variant('nothing chosen, only the tiny model served: it is shown and nothing is saved',{serve:true},18590,async(page,asked)=>{
    const s=await sel(page);
    assert(s.tier==='nano',"the tiny model is selected, got "+s.tier);
    assert(s.saved===null,'no choice was written: '+s.saved);
    assert(s.mode==='local','still on-device chat, no provider: '+s.mode);
    assert(asked.every(a=>a.startsWith('HEAD ')),'only presence checks, no download: '+asked.join(' | '));
    const pill=await pillText(page);
    assert(/SmolLM2/i.test(pill)&&!/Qwen3\.5-2B/.test(pill),'the pill names the tiny model: '+pill);
    // choosing the shown model is a choice and is kept
    await page.evaluate(()=>window.localModels.selectTier('nano'));
    const kept=JSON.parse((await sel(page)).saved||'null');
    assert(kept&&kept.tier==='nano'&&kept.chosenBy==='human','choosing it saves the choice: '+JSON.stringify(kept));
  });
  const SAVED=JSON.stringify({tier:'light',chosenBy:'human',at:5});
  await variant('the person chose the larger model: kept, though only the tiny one is served',{serve:true,storage:{'plc.models.v1':SAVED}},18591,async(page,asked)=>{
    const s=await sel(page);
    assert(s.tier==='light'&&s.chosenBy==='human','the choice stands: '+JSON.stringify(s));
    assert(s.saved===SAVED,'saved byte for byte: '+s.saved);
    assert(asked.length===0,'nothing is even asked: '+asked.join(' | '));
  });
  await variant('nothing served: the starting model stands as before',{serve:false},18592,async(page)=>{
    const s=await sel(page);
    assert(s.tier==='light'&&s.chosenBy==='default'&&s.saved===null,'unchanged: '+JSON.stringify(s));
    const st=await page.evaluate(()=>window.localModels.state.tiers.light.install.ok);
    assert(st!==true,'still not downloaded');
    // before anything is downloaded the page says what a message fetches and from which host (chat/shell/download-note.mjs)
    const note=(await page.locator('#downloadNote').innerText()).trim();
    assert(/^Sending a message first downloads the model Qwen3\.5-2B \(light\), [\d.]+ [GM]B, from \S+, once\./.test(note),'the download is disclosed first: '+note);
    await page.evaluate(()=>window.localModels.setMode('api'));
    await page.waitForFunction(()=>document.querySelector('#downloadNote').hidden,null,{timeout:10000});
  });
  await variant('requests held for 8 s: the app boots at once, no failure banner, and the late answer is applied',{serve:true,hold:8000},18593,async(page,asked,h)=>{
    console.log('bootMs',h.bootMs);assert(h.bootMs<4000,'booted within the guard: '+h.bootMs);
    const banner=await page.evaluate(()=>/did not start properly/.test(document.body.innerText));
    assert(!banner,'no boot-failure banner');
    await page.waitForTimeout(5000);
    assert(!(await page.evaluate(()=>/did not start properly/.test(document.body.innerText))),'no banner after the guard');
    await page.evaluate(()=>{const t=document.querySelector('textarea,#userInput,[contenteditable=true]');t.focus();});
    await page.keyboard.type('hello');
    const s=await sel(page);
    assert(s.saved===null,'nothing saved: '+s.saved);
    assert(s.tier==='light'||s.tier==='nano','starting model or the present one: '+s.tier);
  });
}catch(e){console.error(e);process.exit(1);}
