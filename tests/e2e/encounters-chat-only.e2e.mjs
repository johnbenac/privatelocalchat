// T1640 (T418 independent reading, D1 and D2) in real Chromium on the built app, with the encrypted vault ON: a plain conversation ledger the vault cannot move (an unknown field) and one
// written by a newer version must not stop chats from saving. The chat is saved and comes back after a reload and an unlock, the plain ledger is byte for byte as it was, and the person
// is told in words. SCOPE: the answering model is the suite's fake provider; this proves the save path and the notice, not any model behaviour.
//   node scripts/e2e.mjs encounters-chat-only
import {launch,assert} from './harness.mjs';
import {newProfileDir} from './profile-root.mjs';
const ok=n=>console.log('PASS '+n);
const h=await launch({port:18512,profileDir:newProfileDir('encounters-chat-only')});
const {page}=h;
const LEDGER='plc.encounters.v1',PASSPHRASE='correct horse battery staple 1640';
const ready=async()=>{await page.waitForSelector('#messageInput');await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});await page.waitForFunction(()=>!document.querySelector('#messageInput').disabled,null,{timeout:20000}).catch(()=>{});};
const settle=async()=>{await page.waitForFunction(()=>/^(Response complete\.|Response stopped|The response was interrupted)/.test(document.querySelector('#generationStatus').textContent)&&!document.querySelector('#stopGeneration').offsetParent,null,{timeout:30000});};
const send=async text=>{await page.fill('#messageInput',text);await page.click('#sendBtn');await settle();};
const until=async(fn,what,ms=15000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){last=await fn();if(last)return last;await new Promise(r=>setTimeout(r,50));}throw new Error('timed out waiting for '+what);};
const f=(fn,arg)=>page.evaluate(fn,arg);
const resetFixtureWitness=()=>f(()=>new Promise((resolve,reject)=>{const request=indexedDB.deleteDatabase('plc-encounters-coord');request.onsuccess=resolve;request.onerror=()=>reject(request.error);request.onblocked=()=>reject(new Error('the fixture witness database is still open'));}));
const threadTexts=()=>f(()=>window.plcApp.threads().flatMap(t=>t.messages.map(m=>m.content)));
const ledgerRaw=()=>f(L=>localStorage.getItem(L),LEDGER);
const bodyText=()=>f(()=>document.body.innerText);
const unlockAfterReload=async()=>{await page.reload();await page.waitForSelector('#lockScreen',{state:'visible',timeout:20000});await page.fill('#unlockPass',PASSPHRASE);await page.press('#unlockPass','Enter');await page.waitForSelector('#lockScreen',{state:'hidden',timeout:30000});await ready();};
const enableVault=async()=>{
 await page.click('button[aria-label="This device menu"]');await page.click('.shell-pop-row:has-text("Settings")');await page.click('.settings-nav-item[data-section="security"]');await page.click('.set-row:has-text("App lock") button');
 await page.check('#lockEncrypt'); await page.check('#recoveryNone');await page.fill('#lockNew1',PASSPHRASE);await page.fill('#lockNew2',PASSPHRASE);await page.click('.app-dialog button:has-text("Lock the app")');
 const cleanup=page.locator('.app-dialog:has-text("Remove the unencrypted copy")');
 await cleanup.waitFor({timeout:30000});await cleanup.getByRole('button',{name:'Remove it',exact:true}).click();
 await page.waitForFunction(()=>!localStorage.getItem('chatThreads'),null,{timeout:20000});
 await page.click('button[aria-label="Close settings"]').catch(()=>{});
};
try{
 await ready();
 // 1. a conversation with attribution, saved with the vault off; then its ledger gets a field this version cannot assign to an encrypted owner
 await send('before the vault');
 await until(async()=>Object.keys(JSON.parse(await ledgerRaw()||'{}').events||{}).length>=2,'the plain ledger');
 const damaged=JSON.stringify({...JSON.parse(await ledgerRaw()),futureField:{keep:'me'}});
 await f(([L,t])=>localStorage.setItem(L,t),[LEDGER,damaged]);
 await resetFixtureWitness();
 await page.reload();await ready();

 // 2. turn the vault on: the chat moves, the ledger that cannot move stays untouched
 await enableVault();
 assert(await ledgerRaw()===damaged,'the plain ledger that cannot be moved is exactly as it was after turning the vault on');
 ok('vault on with a ledger that cannot be moved: the ledger is kept untouched');

 // 3. D1: a new message is saved, the person is told, and it survives a reload and an unlock
 await page.click('#newChatBtn');await send('saved while the records cannot be moved');
 await page.waitForFunction(()=>/Your chat was saved\./.test(document.body.innerText)&&/not recorded for now/.test(document.body.innerText)&&/Encryption cannot be turned off while this is so/.test(document.body.innerText),null,{timeout:15000});
 assert(await ledgerRaw()===damaged,'the plain ledger is still exactly as it was after a chat save');
 await unlockAfterReload();
 assert((await threadTexts()).includes('saved while the records cannot be moved'),'the message is there after a reload and an unlock');
 assert((await threadTexts()).includes('before the vault'),'the chat from before the vault is there too');
 assert(await ledgerRaw()===damaged,'the plain ledger is still exactly as it was after the reload');
 ok('D1: the chat saves with the vault on, the notice names what happened, and the message survives a reload and an unlock');

 // 4. D2: the ledger is from a newer version: the same promise
 await f(([L])=>localStorage.setItem(L,JSON.stringify({v:2,rev:99,epoch:0,future:{keep:'me'}})),[LEDGER]);
 const newer=await ledgerRaw();
 await resetFixtureWitness();
 await unlockAfterReload();
 await page.click('#newChatBtn');await send('saved while the ledger is from a newer version');
 await page.waitForFunction(()=>/newer version of the app, so this version leaves them as they are/.test(document.body.innerText),null,{timeout:15000});
 assert(await ledgerRaw()===newer,'a ledger written by a newer version is never touched');
 await unlockAfterReload();
 assert((await threadTexts()).includes('saved while the ledger is from a newer version'),'the message saved beside a newer ledger is there after a reload and an unlock');
 ok('D2: a newer ledger with the vault on: chats keep saving, the ledger is never touched, the person is told');

 const unexpected=h.errors.filter(e=>!/ResizeObserver|API responded with status 500|network error/.test(e));
 assert(unexpected.length===0,'no unexpected page errors: '+JSON.stringify(unexpected));
 console.log('encounters-chat-only e2e: ok');
}catch(e){console.error(e);console.error(h.errors);
 console.error('DIALOGS:',await page.evaluate(()=>[...document.querySelectorAll('.app-dialog,.toast,#chatNotice')].map(n=>n.className+': '+n.textContent.slice(0,200))).catch(()=>''));
 process.exitCode=1;}
finally{await h.close();}
