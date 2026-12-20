process.env.PLC_E2E_BRANCH = 'dev'; // the image test hook lives inside the dev diagnostics markers, which only dev builds keep
import {launch,assert} from './harness.mjs';
// Drawing a picture in the chat (chat/pictures/, docs/IMAGE-GENERATION-PLAN.md), driven with visible controls only in a real browser, its real documents store and real OPFS.
// The model's files are a SHRUNK set from an in-page fake source (as in image-model.e2e.mjs) and the engine is a FIXTURE that paints a small PNG with a canvas: this shows the
// feature (panel, progress, Stop, the picture kept in its message and in plc-docs, shown again after a reload, Reuse, Delete, Delete all pictures, deleting the chat takes its
// pictures, nothing sent anywhere), NOT a real Tiny SD run on a graphics card.
import {mocks} from './picture-fixture.mjs';
const h=await launch({init:mocks,port:19481,storage:{'plc.test.image':'1'}});const {page}=h;
page.on('dialog',d=>{console.error('NATIVE DIALOG (not allowed):',d.message());d.dismiss();process.exitCode=1;});
const outside=[];page.on('request',r=>{const u=new URL(r.url());if(!['127.0.0.1','localhost'].includes(u.hostname)&&!/^(blob|data):/.test(r.url()))outside.push(r.url());});
const ok=n=>console.log('PASS',n);
const shot=async name=>{if(process.env.SHOTS)await page.screenshot({path:process.env.SHOTS+'/'+name+'.png'});}; // SHOTS=<dir>: screenshots for a wording review
const plus=async label=>{await page.click('#shellPlus');await page.locator('.shell-pop-row',{hasText:label}).click();};
const panel=()=>page.locator('.app-dialog:has(h2:has-text("Draw a picture"))');
const answer=async label=>{await page.waitForSelector('.app-dialog');const text=await page.locator('.app-dialog').last().innerText();await page.locator('.app-dialog').last().locator('button',{hasText:label}).last().click();return text;};
const docs=()=>page.evaluate(()=>new Promise((res,rej)=>{const r=indexedDB.open('plc-docs');r.onerror=()=>rej(r.error);r.onsuccess=()=>{const db=r.result;if(!db.objectStoreNames.contains('docs')){db.close();res([]);return;}const q=db.transaction('docs').objectStore('docs').getAll();q.onsuccess=()=>{db.close();res(q.result.map(d=>({id:d.id,kind:d.kind,size:d.size,png:String(d.dataUrl||'').startsWith('data:image/png;base64,'),sha256:d.sha256})));};q.onerror=()=>rej(q.error);};}));
const stored=()=>page.evaluate(()=>{try{return JSON.parse(localStorage.getItem('chatThreads')||'[]');}catch{return null;}});
const pictureMsgs=async()=>(await stored()).flatMap(t=>t.messages.filter(m=>m.pictures?.length).map(m=>({thread:t.id,title:t.title,...m})));
const draw=async(prompt,opts={})=>{
 await plus('Draw a picture');await panel().waitFor();
 await page.fill('#drawPrompt',prompt);
 if(opts.seed!=null){await panel().locator('summary',{hasText:'Options'}).click();await page.fill('#drawSeed',String(opts.seed));await page.fill('#drawSteps',String(opts.steps||4));}
 if(await panel().locator('.dialog-actions button',{hasText:'Draw'}).isDisabled())throw new Error('Draw is disabled: '+await panel().innerText()+' | '+JSON.stringify(await page.evaluate(async()=>{const s=(await window.plcApp.loadImageModel())?.snapshot();return {installed:s?.installed,busy:s?.busy,device:s?.device,missing:s?.missing};})));
 await panel().locator('.dialog-actions button',{hasText:'Draw'}).click();
 await panel().waitFor({state:'detached'});
};
const until=async(fn,arg,ms=15000,what='condition')=>{const end=Date.now()+ms;for(;;){if(await page.evaluate(fn,arg))return;if(Date.now()>end)throw new Error('timed out waiting for '+what);await page.waitForTimeout(100);}};
const boot=async()=>page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell?.registry?.get('plus', 'draw')),null,{timeout:20000});
try{
 await boot();
 await page.emulateMedia({reducedMotion:"reduce"});

 // the entry is in the "+" menu; before the model is downloaded the panel says so and Draw does nothing
 await plus('Draw a picture');await panel().waitFor();
 await shot('1-panel-before-download');
 const before=await panel().innerText();
 assert(/Tiny SD is not on this device yet\. Download the model while you are online/.test(before),'the panel says the model is missing: '+before);
 assert(/Your prompt and picture are not sent anywhere/.test(before)&&/Drawing needs a lot of memory/.test(before)&&/CreativeML Open RAIL-M licence, which limits some uses/.test(before),'privacy, memory and licence lines: '+before);
 assert(!/WebGPU|open source|free to use|generate/i.test(before),'no technical or misleading words: '+before);
 assert(await panel().locator('.dialog-actions button',{hasText:'Draw'}).isDisabled(),'Draw is disabled without the model');
 await panel().locator('.dialog-actions button',{hasText:'Download the model'}).click();
 const consent=await answer('Download');
 assert(/not sent anywhere/.test(consent),'the download asks first: '+consent);
 await until(async()=>(await window.plcApp.loadImageModel())?.snapshot()?.installed===true,null,20000,'the download');
 await page.waitForFunction(()=>{const b=[...document.querySelectorAll('.app-dialog .dialog-actions button')].find(x=>x.textContent==='Draw');return b&&!b.disabled;},null,{timeout:10000});
 assert(!/not on this device yet|downloading/.test(await panel().innerText()),'the open panel follows the download: '+await panel().innerText());
 assert(await panel().locator('.dialog-actions button',{hasText:'Download the model'}).isHidden(),'no Download once it is on the device');
 await shot('2-panel-ready');
 await panel().locator('.dialog-actions button',{hasText:'Cancel'}).click();await panel().waitFor({state:'detached'});
 ok('Draw a picture asks for the model first, says what it needs, and follows the download');

 // a drawing: the prompt as the person's message, progress with Stop, then the picture, its honesty line and details; nothing leaves the device
 outside.length=0;
 await page.evaluate(()=>{window.__drawFake.slow=true;});
 await draw('A lighthouse on a cliff at dusk',{seed:42,steps:4});
 await page.waitForSelector('.draw-live .draw-progress');
 assert(await page.locator('.draw-live button',{hasText:'Stop'}).isVisible(),'Stop is shown while it draws');
 assert(await page.locator('.draw-live button').evaluate(b=>b===document.activeElement),'Stop has focus during generation');
 assert(await page.locator('.draw-live').evaluate(box=>matchMedia('(prefers-reduced-motion: reduce)').matches&&!box.getAnimations({subtree:true}).some(a=>a.playState==='running')),'reduced motion keeps drawing progress still');
 await shot('3-drawing-progress');
 await page.waitForFunction(()=>/Step \d of 4/.test(document.querySelector('.draw-live .draw-progress')?.textContent||''),null,{timeout:10000});
 await page.waitForSelector('figure.drawn-picture img[src^="blob:"]',{timeout:20000});
 await page.evaluate(()=>{window.__drawFake.slow=false;});
 const fig=page.locator('figure.drawn-picture').last();
 assert(/Drawn on this device by Tiny SD from your prompt\. Your prompt and picture were not sent anywhere\./.test(await fig.locator('figcaption').innerText()),'the honesty line');
 assert((await fig.locator('img').getAttribute('alt'))?.includes('A lighthouse on a cliff at dusk'),'the picture is described by its prompt');
 await fig.locator('summary',{hasText:'Details'}).click();
 await fig.scrollIntoViewIfNeeded();await shot('4-picture-with-details');
 const details=await fig.locator('.picture-details').innerText();
 assert(/42/.test(details)&&/The app does not look at the picture/.test(details),'details show the seed and the look note: '+details);
 const call=(await page.evaluate(()=>window.__drawFake.calls))[0];
 assert(call.prompt==='A lighthouse on a cliff at dusk'&&call.seed===42&&call.steps===4,'the engine got the settings: '+JSON.stringify(call));
 const pictureMsg=page.locator('.message.assistant').filter({has:page.locator('figure.drawn-picture')}).last();
 assert(await pictureMsg.locator('[data-action="regenerate"],[data-action="continue"]').count()===0,'the chat model does not regenerate a picture');
 assert(await page.locator('.message.user').last().locator('[data-action="edit-message"]').count()===0,'a drawing\'s prompt is not edited into a chat reply');
 const userText=await page.locator('.message.user').last().innerText();
 assert(/A lighthouse on a cliff at dusk/.test(userText),'the prompt is the person\'s message');
 const msgs=await pictureMsgs();
 assert(msgs.length===1&&/^Drew a picture: A lighthouse/.test(msgs[0].content)&&msgs[0].pictures[0].seed===42,'the answer is kept with its record: '+JSON.stringify(msgs));
 let d=await docs();
 const kept=d.find(x=>x.id===msgs[0].pictures[0].docId);
 assert(kept&&kept.kind==='picture'&&kept.png&&kept.sha256===msgs[0].pictures[0].sha256,'the bytes are a picture document with their hash: '+JSON.stringify(d));
 assert(outside.length===0,'nothing was sent off this device: '+outside.join(', '));
 assert(await page.evaluate(id=>JSON.parse(localStorage.getItem('chatThreads')||'[]').find(t=>t.id===id)?.title,msgs[0].thread)==='A lighthouse on a cliff at dusk','a chat that begins with a drawing is named after its prompt');
 ok('draws in the chat with progress, keeps the picture and its record, sends nothing');

 // a reload shows it again from storage
 await page.reload();await boot();
 await page.waitForSelector('figure.drawn-picture img[src^="blob:"]',{timeout:20000});
 ok('the picture is shown again after a reload');

 // Stop: the drawing ends at once, says so, and keeps nothing
 const docsBefore=(await docs()).length;
 await page.evaluate(()=>{window.__drawFake.slow=true;});
 await draw('A red bicycle',{seed:7,steps:20});
 await page.waitForSelector('.draw-live button:has-text("Stop")');
 await page.locator('.draw-live button',{hasText:'Stop'}).click();
 await page.waitForFunction(()=>[...document.querySelectorAll('.message')].some(m=>/Stopped\. Nothing was kept\./.test(m.textContent)),null,{timeout:10000});
 await page.evaluate(()=>{window.__drawFake.slow=false;});
 assert((await docs()).length===docsBefore,'a stopped drawing keeps no document');
 assert((await pictureMsgs()).length===1,'and no picture record');
 ok('Stop ends the drawing and keeps nothing');
 assert(!/partial response has been kept|retry or continue/i.test(await page.locator('.message.assistant').last().innerText()),'a stopped drawing has no note about a partial reply');

 // a page that goes away mid-drawing (Safari ends a tab that needs too much memory): after the next start the drawing says it did not finish, offers nothing to continue
 await page.evaluate(()=>{window.__drawFake.slow=true;});
 await draw('A paper boat on a pond',{seed:9,steps:20});
 await page.waitForSelector('.draw-live button:has-text("Stop")');
 // Stop appears during setup. Interrupt only after the engine reports a drawing step.
 await page.waitForFunction(()=>/Step \d+ of 20/.test(document.querySelector('.draw-live .draw-progress')?.textContent||''));
 await page.reload();await boot();
 const cut=page.locator('.message.assistant').last();
 await page.waitForFunction(()=>/The drawing did not finish\./.test([...document.querySelectorAll('.message.assistant')].at(-1)?.textContent||''),null,{timeout:10000});
 const cutText=await cut.innerText();
 assert(/Nothing was saved\. You can draw it again\./.test(cutText)&&!/retry or continue|Drawing a picture/.test(cutText),'the interrupted drawing says what happened: '+cutText);
 assert(await cut.locator('[data-action="continue"],[data-action="regenerate"],[data-action="retry"]').count()===0,'nothing offers to continue it');
 assert(/A paper boat on a pond/.test(await page.locator('.message.user').last().innerText()),'the prompt is kept');
 assert((await docs()).length===docsBefore&&(await pictureMsgs()).length===1,'an interrupted drawing keeps no picture');
 await page.evaluate(()=>{window.__drawFake&&(window.__drawFake.slow=false);});
 ok('a drawing the page did not live to finish says so after the next start and keeps nothing');

 // the next drawing after one that did not finish asks first (docs/PREPARE-DEVICE.md); Cancel draws nothing and adds nothing
 const msgsBefore=(await stored()).flatMap(t=>t.messages).length,callsBefore=await page.evaluate(()=>window.__drawFake.calls.length);
 await page.locator('figure.drawn-picture').first().locator('button',{hasText:'Draw again'}).click();
 const askedAgain=await answer('Cancel');
 assert(/The last picture did not finish/.test(askedAgain)&&/drawing uses a lot/.test(askedAgain)&&/Try again/.test(askedAgain),'asks before drawing after one that did not finish: '+askedAgain);
 await page.waitForTimeout(300);
 assert((await stored()).flatMap(t=>t.messages).length===msgsBefore&&await page.evaluate(()=>window.__drawFake.calls.length)===callsBefore,'declining draws nothing and adds nothing');
 ok('after a drawing that did not finish, the next one asks first and Cancel draws nothing');

 // Reuse the settings fills the panel; Draw again draws the same prompt with a new seed
 await page.locator('figure.drawn-picture').first().locator('button',{hasText:'Reuse the settings'}).click();
 await panel().waitFor();
 assert(await page.inputValue('#drawPrompt')==='A lighthouse on a cliff at dusk'&&await page.inputValue('#drawSeed')==='42','the panel has the prompt and seed');
 await panel().locator('.dialog-actions button',{hasText:'Cancel'}).click();
 await page.locator('figure.drawn-picture').first().locator('button',{hasText:'Draw again'}).click();
 await answer('Try again'); // still asked: the declined attempt left the marker in place
 await page.waitForFunction(()=>document.querySelectorAll('figure.drawn-picture img[src^="blob:"]').length===2,null,{timeout:20000});
 const calls=await page.evaluate(()=>window.__drawFake.calls);
 assert(calls.at(-1).prompt==='A lighthouse on a cliff at dusk'&&calls.at(-1).seed!==42,'drawn again with a new seed');
 // a drawing that finished clears the marker: the next one is not asked about
 assert(await page.evaluate(async()=>(await (await window.plcApp.loadImageModel()).drawMarker.pending())===null),'a finished drawing leaves no marker');
 ok('Reuse the settings and Draw again');

 // Delete the picture: asks, erases its document, keeps the prompt in the chat
 const target=(await pictureMsgs())[0];
 await page.locator(`figure.drawn-picture[data-picture="${target.pictures[0].id}"] button`,{hasText:'Delete the picture'}).click();
 const asked=await answer('Delete the picture');
 assert(/Its prompt stays in the chat/.test(asked),'it asks first: '+asked);
 await page.waitForFunction(id=>!document.querySelector(`figure.drawn-picture[data-picture="${id}"]`),target.pictures[0].id);
 assert(!(await docs()).some(x=>x.id===target.pictures[0].docId),'its document is erased');
 assert((await stored()).some(t=>t.messages.some(m=>m.id===target.id&&/Picture deleted\. Prompt: A lighthouse/.test(m.content))),'the message says what it was');
 ok('Delete the picture');

 // Storage lists the pictures and deletes them all after asking
 await draw('A blue door',{seed:9,steps:2});
 await page.waitForFunction(()=>document.querySelectorAll('figure.drawn-picture img[src^="blob:"]').length===2,null,{timeout:20000});
 await page.evaluate(()=>window.plcApp.openStorage());
 await page.waitForSelector('text=Pictures you drew');
 await page.locator('text=Pictures you drew').scrollIntoViewIfNeeded();await shot('5-storage-row');
 await page.locator('button',{hasText:'Delete all pictures'}).click();
 const all=await answer('Delete pictures');
 assert(/2 pictures you drew will be deleted from this browser\. Their prompts stay in the chats\. This cannot be undone\./.test(all),'it counts them: '+all);
 await until(()=>!JSON.parse(localStorage.getItem('chatThreads')||'[]').some(x=>x.messages.some(m=>m.pictures?.length)),null,15000,'the records to go');
 await until(()=>new Promise(res=>{const r=indexedDB.open('plc-docs');r.onsuccess=()=>{const q=r.result.transaction('docs').objectStore('docs').getAll();q.onsuccess=()=>{r.result.close();res(!q.result.some(d=>d.kind==='picture'));};};}),null,15000,'the picture documents to go').catch(()=>{});
 assert(!(await docs()).some(x=>x.kind==='picture'),'no picture documents remain: '+JSON.stringify(await docs()));
 // The old dialog closes while storage is inspected again. Close only the refreshed one.
 await page.getByText('Pictures you drew',{exact:true}).waitFor({state:'detached'});
 await page.locator('.app-dialog:has-text("Storage and backups")').getByRole('button',{name:'Done',exact:true}).click();
 ok('Delete all pictures in Storage');

 // deleting a chat for good takes its pictures with it
 await page.evaluate(()=>window.plcApp.newThread());
 await draw('A small boat',{seed:3,steps:2});
 await page.waitForSelector('figure.drawn-picture img[src^="blob:"]',{timeout:20000});
 const boat=(await pictureMsgs()).find(m=>/A small boat/.test(m.content));
 assert(boat,'the new chat has its picture');
 await page.evaluate(async id=>{const t=window.plcApp.threads().find(x=>x.id===id);t.deletedAt=Date.now();await window.plcApp.persistThreads(id);window.plcApp.renderThreadList();},boat.thread);
 await page.evaluate(()=>window.plcShell.openSettings('data'));
 await page.click('.set-row:has-text("Recently deleted") button');
 await page.locator('#threadList li[data-id]').first().locator('.thread-menu-btn').click();
 await page.locator('.thread-menu button',{hasText:'Delete permanently'}).click();
 await answer('Delete permanently');
 await until(id=>!JSON.parse(localStorage.getItem('chatThreads')||'[]').some(t=>t.id===id),boat.thread,15000,'the chat to go');
 await until(docId=>new Promise(res=>{const r=indexedDB.open('plc-docs');r.onsuccess=()=>{const q=r.result.transaction('docs').objectStore('docs').get(docId);q.onsuccess=()=>{r.result.close();res(!q.result);};};}),boat.pictures[0].docId,15000,'its picture document to go');
 ok('deleting a chat for good erases its pictures');

 // a graphics card without 16-bit shader numbers cannot run Tiny SD: the panel says so and offers neither the download nor Draw
 await page.evaluate(()=>sessionStorage.setItem('draw.test.noF16','1'));
 await page.reload();await boot();
 await plus('Draw a picture');await panel().waitFor();
 const noF16=await panel().innerText();
 assert(/On-device images are not available in this browser\./.test(noF16),'the panel says it cannot draw here: '+noF16);
 assert(await panel().locator('.dialog-actions button',{hasText:'Download the model'}).count()===0||await panel().locator('.dialog-actions button',{hasText:'Download the model'}).isHidden(),'no download is offered');
 assert(await panel().locator('.dialog-actions button',{hasText:'Draw'}).isDisabled(),'Draw is disabled');
 await panel().locator('.dialog-actions button',{hasText:'Cancel'}).click();
 await page.evaluate(()=>sessionStorage.removeItem('draw.test.noF16'));
 ok('without 16-bit shaders the panel says drawing is not available and offers no download');

 assert(outside.length===0,'nothing was sent off this device: '+outside.join(', '));
 // Draw while encrypted, migrate in both directions, then verify permanent deletion after a fresh unlock.
 await page.reload();await boot();
 const lockSettings=async()=>{
  await page.click('button[aria-label="This device menu"]');
  await page.click('.shell-pop-row:has-text("Settings")');
  await page.click('.settings-nav-item[data-section="security"]');
  await page.click('.set-row:has-text("App lock") button');
 };
 const noPlainDocs=async()=>!(await indexedDB.databases()).some(db=>db.name==='plc-docs');
 const encrypt=async({interrupt=false}={})=>{
  await lockSettings();
  await page.check('#lockEncrypt');
  await page.fill('#lockNew1','correct horse');await page.fill('#lockNew2','correct horse');
  await page.click('.app-dialog button:has-text("Lock the app")');
  // Interrupt the second migration after verification, just before the
  // browser deletes the original database. Reload discards this page stub.
  if(interrupt)await page.evaluate(()=>{
   const remove=indexedDB.deleteDatabase.bind(indexedDB);
   indexedDB.deleteDatabase=name=>{
    if(name!=='plc-docs')return remove(name);
    window.cleanupStarted=true;
    return {};
   };
  });
  await page.click('.app-dialog button:has-text("Remove it")');
  if(interrupt){
   await page.waitForFunction(()=>window.cleanupStarted);
   await reopen();
   await lockSettings();
   await page.getByText('The old unencrypted copy of your data is still stored',{exact:false}).waitFor();
   await page.getByRole('button',{name:'Remove the unencrypted copy',exact:true}).click();
  }
  await page.waitForFunction(()=>localStorage.getItem('plc.vault.v1')&&!localStorage.getItem('chatThreads'));
  await until(noPlainDocs,null,15000,'the unencrypted document database to be removed');
  await page.click('button[aria-label="Close settings"]');
 };
 const reopen=async()=>{
  await page.reload();await page.fill('#unlockPass','correct horse');await page.press('#unlockPass','Enter');
  await page.waitForSelector('#lockScreen',{state:'hidden'});await boot();
 };
 const readPicture=docId=>page.evaluate(async id=>{
  const {docStore}=await import(window.plcApp.moduleBase()+'chat/documents/doc-store.mjs');
  return (await docStore.get(id))?.dataUrl;
 },docId);
 await encrypt();
 await page.evaluate(()=>window.plcApp.newThread());
 await draw('A paper windmill',{seed:6,steps:2});
 await page.waitForSelector('figure.drawn-picture img[src^="blob:"]');
 const windmill=await page.evaluate(()=>{
  const chat=window.plcApp.threads().find(t=>t.messages.some(m=>m.pictures?.length));
  return {id:chat.id,docId:chat.messages.find(m=>m.pictures?.length).pictures[0].docId};
 });
 const png=await readPicture(windmill.docId);
 assert(png?.startsWith('data:image/png;base64,'),'drawing in the vault saved a PNG');
 await lockSettings();await page.fill('#lockCurrent','correct horse');
 await page.click('.app-dialog button:has-text("Turn encryption off")');await answer('Turn it off');
 await page.waitForFunction(()=>/Encryption is off/.test(document.body.innerText));
 await page.reload();await boot();
 assert(await readPicture(windmill.docId)===png,'PNG survives decryption and reload');
 await encrypt({interrupt:true});await reopen();
 assert(await readPicture(windmill.docId)===png,'PNG survives re-encryption and unlock');
 const vaultPicture=()=>page.evaluate(async id=>{
  const base=window.plcApp.moduleBase();
  const {app}=await import(base+'chat/vault/vault-store.mjs');
  const {docKeyId}=await import(base+'chat/vault/vault.mjs');
  const key=docKeyId(id);
  const log=await app._adapter.readLog();
  return {key:app.vaultSession.state.keys.has(key),record:log.some(entry=>entry.keyId===key)};
 },windmill.docId);
 const beforeDelete=await vaultPicture();
 assert(beforeDelete.key && beforeDelete.record,'vault has a document key and ciphertext before deletion');
 await page.locator(`#threadList li[data-id="${windmill.id}"] .thread-menu-btn`).click();
 await page.locator('.thread-menu button',{hasText:'Delete'}).click();
 await page.click('button[aria-label="This device menu"]');
 await page.click('.shell-pop-row:has-text("Settings")');
 await page.click('.settings-nav-item[data-section="data"]');
 await page.click('.set-row:has-text("Recently deleted") button');
 await page.locator(`#threadList li[data-id="${windmill.id}"] .thread-menu-btn`).click();
 await page.locator('.thread-menu button',{hasText:'Delete permanently'}).click();
 await answer('Delete permanently');
 await page.locator(`#threadList li[data-id="${windmill.id}"]`).waitFor({state:'detached'});
 await until(id=>!window.plcApp.threads().some(t=>t.id===id),windmill.id);
 await until(async id=>{
  const {docStore}=await import(window.plcApp.moduleBase()+'chat/documents/doc-store.mjs');
  return !(await docStore.get(id));
 },windmill.docId,15000,'the picture to be removed from the vault');
 await page.waitForFunction(()=>localStorage.getItem("plc.vaultCompaction.v1")===null,null,{timeout:60000});
 await reopen();
 assert(await page.evaluate(id=>!window.plcApp.threads().some(t=>t.id===id),windmill.id),'the deleted conversation stays gone');
 assert(await readPicture(windmill.docId)==null,'deleted PNG remains unreadable after unlock');
 assert(await page.evaluate(noPlainDocs),'no unencrypted document database survives cleanup and unlock');
 const afterDelete=await vaultPicture();
 assert(!afterDelete.key && !afterDelete.record,'compaction removed both the document key and its ciphertext');
 ok('vault on, draw, off, on, delete permanently, reopen, verify key and log');

 assert(h.errors.length===0,'no page errors: '+h.errors.join(' | '));
 console.log('ALL PASS');
}catch(e){console.error(e);console.error((await page.locator('#messages').innerText().catch(()=>'(no messages)')).slice(0,2000));process.exitCode=1;}
finally{await h.close();}
