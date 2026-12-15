// The offline checks that offline.e2e.mjs and offline-model.e2e.mjs leave out (board T726, remainder), in a REAL Chromium whose network is cut by
// Playwright itself (context.setOffline(true), every request outside the app origin refused by a route, and the app's own server stopped so the
// saved copy held by the service worker is all there is). Nothing here mocks the app.
//   a) vault ON, then offline: the passphrase screen, a wrong and a right passphrase, the chats, a setting and a new message all work, nothing readable is
//      left at rest, and nothing is sent anywhere.
//   b) temporary chats while offline leave nothing stored (plain storage and vault).
//   c) file import and export offline: the chat history file, the protected backup and the settings file, each made and opened again with the network down.
//   d) the pinned nano model (SmolLM2-135M, wllama, CPU/WASM): a cold OFFLINE generation in a new browser process on the same profile, with no API fallback.
//      It needs the 105 MB pinned file, which is not kept in this repository: it is run only when PLC_OFFLINE_NANO=1 allows the one download from the
//      real model source (online phase); otherwise it SKIPS and says exactly why. A generation is never faked.
//   node scripts/e2e.mjs offline-remainder          (PLC_OFFLINE_NANO=1 to include the nano generation; E2E_PORT_OFFSET=7 if the ports clash)
import {execFileSync,spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import {rm} from 'node:fs/promises';
import {setTimeout as sleep} from 'node:timers/promises';
import {launch,assert} from './harness.mjs';
import {newProfileDir} from './profile-root.mjs';
const {chromium}=createRequire(import.meta.url)('playwright');
const OFFSET=Number(process.env.E2E_PORT_OFFSET||0);
const results=[];
const ok=n=>{results.push(['ok',n]);console.log('ok   '+n);};
const skip=(n,why)=>{results.push(['skip',n+' - '+why]);console.log('SKIP '+n+' - '+why);};
const PASS='correct horse battery',BKPASS='backup-passphrase-1';
const stamp=Date.now().toString(36);
let lateStarts=0;
const profiles=[];
const cleanup=[];

// ------------------------------------------------------------------ helpers shared by the scenarios
const ready=async page=>{await page.waitForSelector('#messageInput');await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:30000});await page.waitForFunction(()=>!document.querySelector('#messageInput').disabled);
  // On a busy machine the first start can pass the page's own 4 s start check before the app has booted; the banner it then draws never goes away by itself and covers the page's top buttons. The app did boot (waited for above), so it is removed and counted.
  const late=await page.evaluate(()=>{const b=document.querySelector('#startupBanner');if(b&&window.__plcBooted){b.remove();return true;}return false;});if(late)lateStarts++;};
const settled=page=>page.waitForFunction(()=>/^(Response complete\.|Response stopped|The response was interrupted|The response reached|Could not|You are offline|Failed)/.test(document.querySelector('#generationStatus')?.textContent||'')||[...document.querySelectorAll('.message.assistant')].some(m=>/Could not reach|offline/i.test(m.innerText)),null,{timeout:20000});
const send=async(page,text)=>{const n=await page.locator('.message.user').count();await page.fill('#messageInput',text);await page.click('#sendBtn');await page.waitForFunction(n=>document.querySelectorAll('.message.user').length>n,n,{timeout:10000});await settled(page).catch(()=>{});await page.waitForTimeout(1500);};
const openSettings=async(page,section)=>{if(!await page.locator('#settingsPage').isVisible()){await page.click('button[aria-label="This device menu"]');await page.click('.shell-pop-row:has-text("Settings")');}await page.click(`.settings-nav-item[data-section="${section}"]`);};
const closeSettings=async page=>{if(await page.locator('#settingsPage').isVisible())await page.click('button[aria-label="Close settings"]');};
const closeDialogs=async page=>{for(let i=0;i<4&&await page.locator('.app-dialog').count();i++){await page.keyboard.press('Escape');await page.waitForTimeout(300);}};
// everything the browser keeps: local and session storage, every IndexedDB record, and the names of the OPFS files
const dump=page=>page.evaluate(async()=>{
  const out={local:{},session:{},idb:{}};
  for(let i=0;i<localStorage.length;i++)out.local[localStorage.key(i)]=localStorage.getItem(localStorage.key(i));
  for(let i=0;i<sessionStorage.length;i++)out.session[sessionStorage.key(i)]=sessionStorage.getItem(sessionStorage.key(i));
  for(const {name} of await indexedDB.databases()){
    const db=await new Promise((res,rej)=>{const r=indexedDB.open(name);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});
    out.idb[name]={};
    for(const store of [...db.objectStoreNames]){out.idb[name][store]=await new Promise((res,rej)=>{const r=db.transaction(store).objectStore(store).getAll();r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error);});}
    db.close();
  }
  return out;
});
const stored=async(page,mark)=>JSON.stringify(await dump(page)).includes(mark);
const download=async(page,click)=>{const [d]=await Promise.all([page.waitForEvent('download',{timeout:30000}),click()]);return {name:d.suggestedFilename(),text:readFileSync(await d.path(),'utf8')};};
const record=(context,origin,log)=>{
  context.route(url=>url.origin!==origin,route=>{log.push(route.request().url().slice(0,140));return route.abort('internetdisconnected');});
};
// the network cut: Playwright switches it (this suite is who switched it), the app's own server is stopped, and every foreign request is refused and listed
const cutNetwork=async(h,log)=>{await h.context.setOffline(true);h.web.kill();await sleep(500);record(h.context,h.origin,log);};
const saved=async page=>{
  await page.waitForFunction(()=>navigator.serviceWorker?.controller||false,null,{timeout:30000}).catch(async()=>{await page.reload();await ready(page);});
  await page.waitForFunction(()=>/Offline app ready/.test(document.querySelector('#offlineStatus')?.textContent||''),null,{timeout:90000});
};
const shows=(page,mark)=>page.waitForFunction(m=>[...document.querySelectorAll('.message.user')].some(n=>n.textContent.includes(m)),mark,{timeout:15000});
const apiHits=h=>h.api.requests.filter(r=>/\/(chat|completions|responses)/.test(r.url)).length;

try{
// ------------------------------------------------------------------ scenario 1: vault off. (b) temporary chats and (c) files, with the network down
const want=n=>!process.env.PLC_OFFLINE_ONLY||process.env.PLC_OFFLINE_ONLY.split(',').includes(n);
if(want('plain')){
  const profileDir=newProfileDir('offline-remainder-plain');profiles.push(profileDir);
  const h=await launch({port:18601,serviceWorkers:'allow',profileDir});cleanup.push(()=>h.close().catch(()=>{}));
  const {page,origin}=h;
  const version=await h.context.browser()?.version?.()||'unknown';
  console.log(`browser: Chromium ${version}, headless, dedicated profile ${profileDir}; the network is switched by this suite through Playwright context.setOffline(true) (who: the script, not a person)`);
  const M1='kumquat-'+stamp;
  await ready(page);await saved(page);
  await send(page,'remember '+M1);
  assert(apiHits(h)>0,'online, the message reached the (fake, local) provider, so the later "nothing reached it" means something');
  const hitsOnline=h.api.requests.length;
  const foreign=[];
  await cutNetwork(h,foreign);
  await page.reload();await ready(page);
  assert(await page.evaluate(()=>navigator.onLine===false),'the browser reports offline');
  assert(await page.evaluate(m=>(localStorage.getItem('chatThreads')||'').includes(m),M1),'cold offline, the earlier chat is there');
  ok('plain: the app opens cold offline with its saved chat (server stopped, network cut by Playwright)');

  // b) a temporary chat offline leaves nothing
  const TM='ephemeral-'+stamp;
  await page.click('.header-temp');
  assert(await page.evaluate(()=>document.body.classList.contains('view-temp')),'temporary chat is on');
  await send(page,'this stays only in the page '+TM);
  assert(!await stored(page,TM),'nothing of the temporary chat is in local storage, session storage or any IndexedDB record');
  await page.reload();await ready(page);
  assert(!(await page.locator('#threadList').innerText()).includes(TM),'gone from the chat list after a reload');
  assert(!await stored(page,TM),'and still nowhere in the browser after the reload');
  ok('plain: a temporary chat offline leaves nothing stored');

  // c) files, offline
  await openSettings(page,'data');
  await page.click('#transferChatsBtn');await page.waitForSelector('#exportChatsBtn');
  const hist=await download(page,()=>page.click('#exportChatsBtn'));
  const histJson=JSON.parse(hist.text);
  assert(/chat-history\.json$/.test(hist.name)&&histJson.format==='plc-history/1'&&hist.text.includes(M1),'the chat history file is made offline, names its format and holds the chat: '+hist.name);
  ok('plain: the chat history file is exported offline');
  await page.fill('#bkPass1',BKPASS);await page.fill('#bkPass2',BKPASS);
  const bk=await download(page,()=>page.click('#createBackupBtn'));
  assert(JSON.parse(bk.text).format==='plc-encrypted-backup/1'&&!bk.text.includes(M1),'the protected backup is made offline and shows nothing readable');
  ok('plain: the protected backup is exported offline');
  await closeDialogs(page);
  await page.click('#transferSettingsBtn');await page.waitForSelector('#transferCreateBtn');
  await page.click('#transferCreateBtn');await page.waitForSelector('#transferFileBtn');
  const st=await download(page,()=>page.click('#transferFileBtn'));
  assert(/settings/.test(st.name)&&JSON.parse(st.text).format,'the settings file is made offline: '+st.name+' '+st.text.slice(0,80));
  ok('plain: the settings file is exported offline');
  await closeDialogs(page);await closeSettings(page);

  // import the history file (changed id and marker so the arrival is visible)
  const IM='imported-'+stamp;
  const derived=JSON.stringify({...histJson,threads:histJson.threads.filter(t=>t.messages?.length).slice(0,1).map(t=>({...t,id:'imp-'+stamp,title:'Imported '+IM,messages:t.messages.map((m,i)=>i===0?{...m,content:IM+' '+m.content}:m)}))});
  await page.setInputFiles('#importInput',{name:'chat-history.json',mimeType:'application/json',buffer:Buffer.from(derived)});
  await page.waitForSelector('.app-dialog button:has-text("Import")',{timeout:15000});await page.click('.app-dialog button:has-text("Import")');
  await page.waitForFunction(m=>(localStorage.getItem('chatThreads')||'').includes(m),IM,{timeout:15000});
  ok('plain: a chat history file is imported offline and its chat is kept');
  // import the protected backup: wrong passphrase refused, right one opens; then a derived sealed copy arrives
  await page.setInputFiles('#importInput',{name:'backup.encrypted.json',mimeType:'application/json',buffer:Buffer.from(bk.text)});
  await page.waitForSelector('.app-dialog input',{timeout:15000});
  await page.fill('.app-dialog input',BKPASS+'x');await page.click('.app-dialog button:has-text("Unlock backup")');
  await page.waitForFunction(()=>/did not unlock/.test(document.body.innerText),null,{timeout:15000});
  await page.waitForSelector('.app-dialog input',{timeout:15000});
  await page.fill('.app-dialog input',BKPASS);await page.click('.app-dialog button:has-text("Unlock backup")');
  await page.waitForSelector('#importSummary',{timeout:20000});
  await closeDialogs(page);
  const BM='backupmark-'+stamp;
  const sealed=await page.evaluate(async({text,pass,bm,stamp})=>{
    const c=await import(window.plcApp.moduleBase()+'chat/crypto.mjs');
    const inner=JSON.parse(await c.decryptString(JSON.parse(text),pass));
    const threads=(inner.threads||[]).filter(t=>t.messages?.length).slice(0,1).map(t=>({...t,id:'bk-'+stamp,title:'Backup '+bm,messages:t.messages.map((m,i)=>i===0?{...m,content:bm+' '+m.content}:m)}));
    return JSON.stringify(await c.encryptString(JSON.stringify({...inner,threads}),pass,{iterations:2000}));
  },{text:bk.text,pass:BKPASS,bm:BM,stamp});
  await page.setInputFiles('#importInput',{name:'backup.encrypted.json',mimeType:'application/json',buffer:Buffer.from(sealed)});
  await page.waitForSelector('.app-dialog input',{timeout:15000});
  await page.fill('.app-dialog input',BKPASS);await page.click('.app-dialog button:has-text("Unlock backup")');
  await page.waitForSelector('.app-dialog button:has-text("Import")',{timeout:20000});await page.click('.app-dialog button:has-text("Import")');
  await page.waitForFunction(m=>(localStorage.getItem('chatThreads')||'').includes(m),BM,{timeout:20000});
  ok('plain: the protected backup is opened offline (wrong passphrase refused) and its chat arrives');
  // import the settings file
  await page.setInputFiles('#importConfigInput',{name:'private-local-chat-settings.json',mimeType:'application/json',buffer:Buffer.from(st.text)});
  await page.waitForSelector('#importSettingsBtn',{timeout:15000});await page.click('#importSettingsBtn');
  await page.waitForFunction(()=>!document.querySelector('#importSettingsBtn'),null,{timeout:10000});
  ok('plain: the settings file is imported offline');

  // nothing sent, nothing reached
  const outside=foreign.filter(u=>!/\/models\/memory\//.test(u)&&!u.startsWith(`http://127.0.0.1:${h.api.port}`));
  assert(h.api.requests.length===hitsOnline,'no request reached the provider while offline: '+(h.api.requests.length-hitsOnline));
  assert(outside.length===0,'nothing outside the app was asked for except the optional matching model: '+outside.join(', '));
  assert(h.errors.filter(e=>!/Failed to refresh models|Failed to fetch|net::ERR/i.test(e)).length===0,'page errors: '+h.errors.join(' | '));
  ok('plain: nothing reached any provider and nothing outside the app was reached (attempts to the provider were refused: '+foreign.filter(u=>u.startsWith(`http://127.0.0.1:${h.api.port}`)).length+')');
  await h.close();
}

// ------------------------------------------------------------------ scenario 2: vault ON, then offline. (a), and (b) and (c) with the vault on
if(want('vault')){
  const profileDir=newProfileDir('offline-remainder-vault');profiles.push(profileDir);
  const h=await launch({port:18611,build:false,serviceWorkers:'allow',profileDir});cleanup.push(()=>h.close().catch(()=>{}));
  let {page}=h;
  const M2='vaultmark-'+stamp;
  await ready(page);await saved(page);
  await send(page,'remember '+M2);
  // turn the vault on, online, through Settings
  await openSettings(page,'security');await page.click('.set-row:has-text("App lock") button');
  await page.check('#lockEncrypt');
  await page.fill('#lockNew1',PASS);await page.fill('#lockNew2',PASS);await page.click('.app-dialog button:has-text("Lock the app")');
  await page.waitForSelector('.app-dialog:has-text("Remove the unencrypted copy")',{timeout:30000});
  await page.click('.app-dialog button:has-text("Remove it")');
  await page.waitForFunction(()=>!localStorage.getItem('chatThreads'),null,{timeout:20000});
  await closeSettings(page);
  assert(!await stored(page,M2),'online, with the vault on, the chat is not readable at rest');
  const hitsOnline=h.api.requests.length;
  const foreign=[];
  await cutNetwork(h,foreign);
  await page.reload();
  await page.waitForSelector('#lockScreen',{state:'visible',timeout:20000});
  assert(await page.evaluate(()=>document.querySelector('#app').inert===true),'cold offline, the app is out of reach until unlocked');
  assert(!(await page.content()).includes(M2),'and nothing of the chat is in the page');
  await page.fill('#unlockPass','not the passphrase');await page.press('#unlockPass','Enter');
  await page.waitForFunction(()=>/not right/.test(document.querySelector('#lockScreen [role=alert]')?.textContent||''),null,{timeout:30000});
  await page.fill('#unlockPass',PASS);await page.press('#unlockPass','Enter');
  await page.waitForSelector('#lockScreen',{state:'hidden',timeout:30000});await ready(page);
  await shows(page,M2);
  ok('vault: offline, a wrong passphrase is refused, the right one unlocks, and the chat is back');

  // a message offline: stored in the vault, never sent
  const M3='offlinemsg-'+stamp;
  await send(page,'typed with no network '+M3);
  await page.waitForTimeout(1500);
  assert(!await stored(page,M3)&&!await stored(page,M2),'the chats written offline sit only in the vault: no readable text in any browser store');
  assert(h.api.requests.length===hitsOnline,'the message was not sent: the provider received nothing while offline');
  ok('vault: a message written offline is saved in the vault only, and nothing is sent');

  // a setting changed offline survives a reload and an unlock
  await openSettings(page,'security');await page.click('.set-row:has-text("App lock") button');
  await page.locator('.app-dialog label:has-text("Lock as soon as I leave") input').check();await page.click('.app-dialog button:has-text("Save")');
  await closeSettings(page);
  await page.reload();await page.waitForSelector('#lockScreen',{state:'visible',timeout:20000});
  await page.fill('#unlockPass',PASS);await page.press('#unlockPass','Enter');
  await page.waitForSelector('#lockScreen',{state:'hidden',timeout:30000});await ready(page);
  await shows(page,M3);
  await openSettings(page,'security');await page.click('.set-row:has-text("App lock") button');
  assert(await page.locator('.app-dialog label:has-text("Lock as soon as I leave") input').isChecked(),'the setting made offline is kept');
  await page.locator('.app-dialog label:has-text("Lock as soon as I leave") input').uncheck();await page.click('.app-dialog button:has-text("Save")');await closeSettings(page);
  ok('vault: a setting and a message made offline survive a reload and the unlock');

  // b) temporary chat with the vault on
  const TM='vaulttemp-'+stamp;
  await page.click('.header-temp');
  await send(page,'only in the page '+TM);
  await page.waitForTimeout(1500);
  const d=JSON.stringify(await dump(page));
  assert(!d.includes(TM),'a temporary chat with the vault on leaves nothing in any store (the vault holds only ciphertext)');
  await page.reload();await page.waitForSelector('#lockScreen',{state:'visible',timeout:20000});
  await page.fill('#unlockPass',PASS);await page.press('#unlockPass','Enter');
  await page.waitForSelector('#lockScreen',{state:'hidden',timeout:30000});await ready(page);
  assert(!(await page.locator('#threadList').innerText()).includes(TM),'and it is not in the chat list after unlocking again');
  ok('vault: a temporary chat offline leaves nothing stored, even in the vault');

  // c) export offline with the vault on
  await openSettings(page,'data');await page.click('#transferChatsBtn');await page.waitForSelector('#exportChatsBtn');
  const hist=await download(page,()=>page.click('#exportChatsBtn'));
  assert(JSON.parse(hist.text).format==='plc-history/1'&&hist.text.includes(M2)&&hist.text.includes(M3)&&!hist.text.includes(TM),'the chat history file made with the vault on, offline, holds the vault chats and not the temporary one');
  await page.fill('#bkPass1',BKPASS);await page.fill('#bkPass2',BKPASS);
  const bk=await download(page,()=>page.click('#createBackupBtn'));
  assert(JSON.parse(bk.text).format==='plc-encrypted-backup/1'&&!bk.text.includes(M2),'the protected backup made with the vault on, offline, shows nothing readable');
  ok('vault: the chat history file and the protected backup are exported offline with the vault on');
  await closeDialogs(page);await closeSettings(page);

  const outside=foreign.filter(u=>!/\/models\/memory\//.test(u)&&!u.startsWith(`http://127.0.0.1:${h.api.port}`));
  assert(outside.length===0,'nothing outside the app was asked for: '+outside.join(', '));
  assert(h.api.requests.length===hitsOnline,'the provider received nothing while offline');
  ok('vault: nothing reached any provider while offline');
  await h.close();
}

// ------------------------------------------------------------------ scenario 3 (d): the pinned nano model, cold offline generation
{
  const NAME='nano: a cold offline generation from the pinned SmolLM2-135M file (CPU/WASM), no API fallback';
  if(process.env.PLC_OFFLINE_NANO!=='1'){
    skip(NAME,'the pinned 105454432-byte file (SmolLM2-135M-Instruct-Q4_K_M.gguf, sha256 2e8040ce...c68c2d, runtime/providers/catalog-data.mjs) is not kept in this repository or on this machine, and this suite does not download it unless PLC_OFFLINE_NANO=1 (one download from the real model source, then the network is cut)');
  }else{
    const port=18621+OFFSET,origin=`http://127.0.0.1:${port}`;
    const profile=newProfileDir('offline-remainder-nano');profiles.push(profile);
    const serve=()=>spawn('node',['scripts/serve.mjs'],{env:{...process.env,PORT:String(port)},stdio:'pipe'});
    let web=serve();cleanup.push(()=>web.kill());
    for(let i=0;i<50;i++){try{if((await fetch(origin+'/')).ok)break;}catch{}await sleep(100);}
    const open=()=>chromium.launchPersistentContext(profile,{headless:true,viewport:{width:1280,height:800},serviceWorkers:'allow',acceptDownloads:true});
    const waitReply=async(page,n,ms)=>{await page.waitForFunction(n=>{const a=[...document.querySelectorAll('.message.assistant')];return a.length>n&&!a[a.length-1].classList.contains('streaming')&&(a[a.length-1].querySelector('.message-body')?.innerText||'').trim().length>0;},n,{timeout:ms});return page.locator('.message.assistant .message-body').last().innerText();};
    const nsend=async(page,text,ms=300000)=>{const n=await page.locator('.message.assistant').count();await page.fill('#messageInput',text);await page.click('#sendBtn');return waitReply(page,n,ms);};
    const notice=page=>page.evaluate(()=>{setInterval(()=>{const d=document.querySelector('.app-dialog');if(d&&/Where the models come from/.test(d.innerText)){[...d.querySelectorAll('button')].find(x=>/^Download$/.test(x.innerText.trim()))?.click();}},500);});
    const inventory=page=>page.evaluate(async()=>{const out=[];async function walk(dir,p){for await(const [name,h] of dir.entries()){if(h.kind==='directory')await walk(h,p+name+'/');else{const f=await h.getFile();const dg=await crypto.subtle.digest('SHA-256',await f.arrayBuffer());out.push({path:p+name,bytes:f.size,sha256:[...new Uint8Array(dg)].map(b=>b.toString(16).padStart(2,'0')).join('')});}}}await walk(await navigator.storage.getDirectory(),'');return out;});
    let context;
    try{
      context=await open();
      console.log('browser: Chromium '+context.browser().version()+'; the network is switched by this suite through Playwright context.setOffline(true) (who: the script, not a person)');
      let page=await context.newPage();
      await page.goto(origin+'/');await page.waitForSelector('#messageInput');await saved(page);
      await page.waitForFunction(()=>window.localModels?.state,null,{timeout:120000});await notice(page);
      await page.evaluate(()=>window.localModels.setMode('local'));
      for(let i=0;i<30&&await page.evaluate(()=>window.localModels.selectedTier)!=='nano';i++){await page.evaluate(()=>window.localModels.selectTier('nano'));await page.waitForTimeout(2000);}
      const first=await nsend(page,'Reply with one short sentence: what is two plus three?');
      const inv=await inventory(page);
      const gguf=inv.find(f=>/SmolLM2-135M.*\.gguf$/.test(f.path));
      assert(gguf&&gguf.bytes===105454432&&gguf.sha256==='2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d','the installed file is the pinned one: '+JSON.stringify(gguf));
      ok('nano online: the pinned file was downloaded and generated a reply: '+first.slice(0,80));
      await page.waitForTimeout(25000);await context.close();
      // a new browser process, same profile, no network
      web.kill();await sleep(500);
      context=await open();await context.setOffline(true);
      const foreign=[];await context.route(u=>u.origin!==origin,r=>{foreign.push(r.request().url());return r.abort('internetdisconnected');});
      page=await context.newPage();await page.goto(origin+'/');await ready(page);
      await page.waitForFunction(()=>window.localModels?.state,null,{timeout:60000});
      await page.waitForFunction(()=>window.localModels.selectedTier==='nano'&&window.localModels.installed,null,{timeout:60000}).catch(()=>{}); // the saved choice and the file check finish a moment after the page starts
      assert(await page.evaluate(()=>window.localModels.selectedTier==='nano'&&window.localModels.installed),'the model is still installed and chosen: '+await page.evaluate(()=>JSON.stringify({tier:window.localModels.selectedTier,installed:window.localModels.installed})));
      const inv2=await inventory(page);
      assert(JSON.stringify(inv2)===JSON.stringify(inv),'the installed files are byte-identical to the online run');
      const apiBefore=foreign.length;
      const second=await nsend(page,'Reply with one short sentence: what is three plus four?',180000);
      const footer=await page.locator('.message.assistant').last().innerText();
      assert(/on this device/i.test(footer),'the reply says it came from the model on this device: '+footer.replace(/\s+/g,' '));
      assert(second.trim().length>3&&!/Could not reach|You are offline/i.test(second),'a real reply from the model offline: '+second);
      assert(await page.evaluate(()=>window.localModels.state.load.state==='ready'),'the on-device model answered (loaded)');
      assert(foreign.filter(u=>!/\/models\/memory\//.test(u)).length===0,'no request left the app except the optional matching model: '+foreign.join(', ')+' '+apiBefore);
      ok('nano offline: a new process on the same profile, network cut by Playwright, produced a real reply with no API fallback: '+second.slice(0,80));
    }catch(e){results.push(['FAIL',NAME+': '+e.message]);console.error(e);process.exitCode=1;}
    finally{try{await context?.close();}catch{}web.kill();}
  }
}

}catch(e){results.push(['FAIL',e.message]);console.error(e);process.exitCode=1;}
finally{for(const f of cleanup)await f();}
for(const p of profiles)await rm(p,{recursive:true,force:true}).catch(()=>{});
console.log('\n'+results.map(([s,n])=>s.padEnd(5)+n).join('\n'));
if(lateStarts)console.log(`note: ${lateStarts} start(s) were slower than the page's 4 s start check on this machine (a banner was drawn and removed after the app had booted)`);
console.log(process.exitCode?'\noffline-remainder e2e: FAILED':'\noffline-remainder e2e: ok');
