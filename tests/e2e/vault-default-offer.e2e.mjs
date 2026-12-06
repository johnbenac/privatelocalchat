// The first-run offer of encryption and the recovery code, end to end (T1075, docs/ENCRYPTION-AT-REST-PLAN.md step 6.2). Everything is driven with the visible controls:
//   a NEW profile is offered encryption (accept: passphrase + recovery code confirmed, chats encrypted, a reload asks for the passphrase, the recovery code opens it when the passphrase
//   is lost; skip: nothing is encrypted, it is asked again a week later, "no thanks" ends it), an EXISTING profile is never offered anything and migrates only when it asks (read back,
//   the plain copy kept until it says so, turned off again with the same checks), and a turn-on that stopped half way is finished by the same passphrase and by no other.
//   node scripts/e2e.mjs vault-default-offer
import {launch,assert} from './harness.mjs';
const ok=n=>console.log('PASS '+n);
const MARK='GIRAFFE-MARKER-7741';
const PASS='correct horse', PASS2='battery staple';
const h=await launch({port:18461});
const {context}=h;
const done=p=>p.waitForFunction(()=>/^(Response complete\.|Response stopped|The response was interrupted|The response reached)/.test(document.querySelector('#generationStatus').textContent),null,{timeout:20000});
const send=async(p,text)=>{await p.fill('#messageInput',text);await p.click('#sendBtn');};
const openSettings=async(p,section)=>{if(!await p.locator('#settingsPage').isVisible()){await p.click('button[aria-label="This device menu"]');await p.click('.shell-pop-row:has-text("Settings")');}await p.click(`.settings-nav-item[data-section="${section}"]`);};
const closeSettings=async p=>{if(await p.locator('#settingsPage').isVisible())await p.click('button[aria-label="Close settings"]');};
const ready=async p=>{await p.waitForSelector('#messageInput');await p.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});await p.waitForFunction(()=>!document.querySelector('#messageInput').disabled);};
const dump=p=>p.evaluate(async()=>{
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
const text=o=>JSON.stringify(o);
const shows=(p,mark)=>p.waitForFunction(m=>[...document.querySelectorAll('.message.user')].some(n=>n.textContent.includes(m)),mark,{timeout:15000});
const unlock=async(p,pass)=>{await p.fill('#unlockPass',pass);await p.press('#unlockPass','Enter');};
const afterUnlock=async p=>{await p.waitForSelector('#lockScreen',{state:'hidden'});await ready(p);};
// a profile that has never been used: the harness pre-fills a few settings so the other suites start quickly; this takes them out again before the page starts
const makeNew=async()=>{const p=await h.freshPage();await p.addInitScript(()=>{localStorage.removeItem('plc.inferenceMode.v1');localStorage.removeItem('plc.lockSplash.v1');});return p;};
const offerRecord=p=>p.evaluate(()=>JSON.parse(localStorage.getItem('plc.encryptionOffer.v1')||'null'));
const setOfferRecord=(p,patch)=>p.evaluate(patch=>{const r=JSON.parse(localStorage.getItem('plc.encryptionOffer.v1'));localStorage.setItem('plc.encryptionOffer.v1',JSON.stringify({...r,...patch}));},patch);
const settleRemoveDialog=async(p,remove)=>{ // after a turn-on the app asks whether the unencrypted copy may go; answer, if it asks
  const asked=await p.waitForSelector('.app-dialog:has-text("Remove the unencrypted copy")',{timeout:30000}).then(()=>true,()=>false);
  if(asked)await p.click(remove?'.app-dialog button:has-text("Remove it")':'.app-dialog button:has-text("Cancel")');
  return asked;
};
try{
 // ---------------------------------------------------------------------------------------------------------------- A: a new profile, accepted
 let p=await makeNew();await p.goto(h.origin+'/');
 await p.waitForSelector('#encryptionOffer',{timeout:15000});
 assert(await p.evaluate(()=>document.querySelector('#app').inert===true),'the offer is a question that comes first: the app waits behind it');
 let rec=await offerRecord(p);
 assert(rec&&rec.profile==='new'&&rec.state==='skipped'&&rec.offers===1,'a new profile is recorded as new, and the offer as shown once: '+text(rec));
 let d=await dump(p);
 assert(!d.idb['plc-vault']?.header?.length&&!d.local['plc.vault.v1'],'showing the offer encrypts nothing');
 const offerText=await p.locator('#encryptionOffer').innerText();
 assert(/nothing is encrypted unless you turn it on/i.test(offerText)&&/cannot be opened by anyone/i.test(offerText)&&/recovery code/i.test(offerText),'the offer says it is a choice and what a forgotten passphrase means: '+offerText);
 ok('a new profile is offered encryption, and the offer encrypts nothing by itself');

 await p.click('#offerSetup');
 await p.waitForSelector('.app-dialog:has-text("Encrypt your chats")');
 const code=(await p.locator('#recoveryCodeBox').innerText()).trim();
 assert(/^([0-9A-Z]{4}-){7}[0-9A-Z]{4}$/.test(code),'a recovery code is shown: '+code.length);
 const turnOn=()=>p.click('.app-dialog button:has-text("Turn on encryption")');
 const alertText=()=>p.locator('.app-dialog [role=alert]').innerText();
 await turnOn();assert(/Type a passphrase/.test(await alertText()),'no passphrase: refused');
 await p.fill('#lockNew1',PASS);await p.fill('#lockNew2','something else');await turnOn();assert(/do not match/.test(await alertText()),'passphrases differ: refused');
 await p.fill('#lockNew2',PASS);await turnOn();assert(/Type the recovery code again|tick that you do not want/.test(await alertText()),'the code was not confirmed: refused, nothing started');
 await p.fill('#recoveryConfirm',code.slice(0,-4)+'0000');await turnOn();assert(/not the same/.test(await alertText()),'a mistyped code is refused');
 d=await dump(p);assert(!d.idb['plc-vault']?.header?.length&&!d.idb['plc-vault']?.log?.length&&!d.local['plc.vault.v1'],'every refusal left no vault behind: '+text(d.idb['plc-vault']||null).slice(0,200));
 assert(/cannot be opened by anyone/.test(await p.locator('#recoveryWarning').innerText()),'what no recovery code means is on the screen');
 await p.fill('#recoveryConfirm',code.toLowerCase().replaceAll('-',' ')); // case, spaces and dashes do not matter
 await turnOn();
 await settleRemoveDialog(p,true);
 await p.waitForFunction(()=>/encrypted with your passphrase/.test(document.body.innerText),null,{timeout:30000});
 await ready(p);
 await send(p,'remember '+MARK);await done(p);await p.waitForTimeout(1500);
 d=await dump(p);
 assert(!text(d).includes(MARK),'the chat is nowhere readable at rest');
 assert(d.idb['plc-vault']?.log?.length>2&&d.local['plc.vault.v1'],'the vault holds the data');
 const header=d.idb['plc-vault'].header[0];
 assert(header.wraps.some(w=>w.type==='recovery')&&!text(header).includes(code.slice(0,9)),'a recovery wrap is in the header and the code itself is not stored');
 assert((await offerRecord(p)).state==='on','the record says the person turned it on');
 ok('accepted: passphrase and a confirmed recovery code, chats encrypted at rest');

 await p.reload();await p.waitForSelector('#lockScreen',{state:'visible'});
 assert(!(await p.content()).includes(MARK),'after a reload nothing of the chat is in the page before unlock');
 assert(await p.locator('#encryptionOffer').count()===0,'an encrypted profile is never offered anything');
 await unlock(p,'wrong passphrase');
 await p.waitForFunction(()=>/not right/.test(document.querySelector('#lockScreen [role=alert]').textContent));
 assert(await p.locator('#lockScreen').isVisible(),'a wrong passphrase leaves it locked');
 await unlock(p,PASS);await afterUnlock(p);await shows(p,MARK);
 ok('a reload requires the passphrase; a wrong one is refused');

 // the passphrase is forgotten: the recovery code opens it, a NEW passphrase is chosen on the spot
 await p.reload();await p.waitForSelector('#lockScreen',{state:'visible'});
 await p.click('#unlockRecoveryLink');
 await p.fill('#unlockRecoveryCode',generateWrong(code));await p.fill('#unlockRecoveryNew1',PASS2);await p.fill('#unlockRecoveryNew2',PASS2);await p.click('#unlockRecoveryGo');
 await p.waitForFunction(()=>/recovery code is not right/.test(document.querySelector('#lockScreen [role=alert]').textContent));
 assert(await p.locator('#lockScreen').isVisible(),'a wrong recovery code leaves it locked');
 await p.fill('#unlockRecoveryCode',code);await p.fill('#unlockRecoveryNew2','not the same');await p.click('#unlockRecoveryGo');
 await p.waitForFunction(()=>/do not match/.test(document.querySelector('#lockScreen [role=alert]').textContent));
 await p.fill('#unlockRecoveryNew2',PASS2);await p.waitForTimeout(6500); // earlier wrong tries wait a little
 await p.click('#unlockRecoveryGo');
 await afterUnlock(p);await shows(p,MARK);
 await p.waitForFunction(()=>/Opened with your recovery code/.test(document.body.innerText),null,{timeout:10000});
 ok('the lost passphrase: the recovery code opens the vault and a new passphrase is set');
 await p.reload();await p.waitForSelector('#lockScreen',{state:'visible'});
 await unlock(p,PASS);await p.waitForFunction(()=>/not right/.test(document.querySelector('#lockScreen [role=alert]').textContent));
 await unlock(p,PASS2);await afterUnlock(p);await shows(p,MARK);
 ok('after recovery the old passphrase stops and the new one opens everything');

 // a new recovery code in Settings: the old one stops working
 await openSettings(p,'security');await p.click('.set-row:has-text("App lock") button');
 assert(/A recovery code is set/.test(await p.locator('.app-dialog').innerText()),'Settings says a recovery code is set');
 await p.click('#makeRecovery');
 await p.waitForSelector('.app-dialog:has-text("Make a new recovery code")');
 const code2=(await p.locator('.app-dialog #recoveryCodeBox').innerText()).trim();
 assert(code2!==code,'a new code is a new code');
 await p.click('.app-dialog button:has-text("Save this code")');assert(/Type the recovery code again/.test(await p.locator('.app-dialog [role=alert]').last().innerText()),'a new code is not saved until it is confirmed');
 await p.fill('.app-dialog #recoveryConfirm',code2);await p.click('.app-dialog button:has-text("Save this code")');
 await p.waitForFunction(()=>/The old one no longer works/.test(document.body.innerText),null,{timeout:15000});
 await p.reload();await p.waitForSelector('#lockScreen',{state:'visible'});
 await p.click('#unlockRecoveryLink');await p.fill('#unlockRecoveryCode',code);await p.fill('#unlockRecoveryNew1','x');await p.fill('#unlockRecoveryNew2','x');await p.click('#unlockRecoveryGo');
 await p.waitForFunction(()=>/recovery code is not right/.test(document.querySelector('#lockScreen [role=alert]').textContent));
 await p.fill('#unlockRecoveryCode',code2);await p.waitForTimeout(3500);await p.click('#unlockRecoveryGo');await afterUnlock(p);await shows(p,MARK);
 ok('a new recovery code retires the old one');
 await p.context().close();

 // ---------------------------------------------------------------------------------------------------------------- B: a new profile, skipped
 p=await makeNew();await p.goto(h.origin+'/');
 await p.waitForSelector('#encryptionOffer',{timeout:15000});
 await p.click('#offerLater');
 await p.waitForSelector('#encryptionOffer',{state:'detached'});await ready(p);
 await send(p,'plain chat '+MARK);await done(p);await p.waitForTimeout(1200);
 d=await dump(p);
 assert(text(d).includes(MARK)&&!d.idb['plc-vault']?.header?.length&&!d.local['plc.vault.v1'],'skipping leaves everything exactly as it was: plain, no vault');
 await p.reload();await p.waitForSelector('#lockSplash,#messageInput');
 assert(await p.locator('#encryptionOffer').count()===0,'not asked again at the very next start');
 await setOfferRecord(p,{lastOffer:Date.now()-8*24*3600*1000});
 await p.reload();await p.waitForSelector('#encryptionOffer',{timeout:15000});
 assert((await offerRecord(p)).offers===2,'a week later it is offered again, and counted');
 await p.click('#offerNever');await p.waitForSelector('#encryptionOffer',{state:'detached'});
 await setOfferRecord(p,{lastOffer:0});
 await p.reload();await p.waitForSelector('#lockSplash,#messageInput');await p.waitForTimeout(800);
 assert(await p.locator('#encryptionOffer').count()===0&&(await offerRecord(p)).state==='never','"no thanks" is final: never asked again');
 await ready(p);await shows(p,MARK);
 ok('skipped: nothing encrypted, asked again after a week, "no thanks" ends it');
 await p.context().close();

 // ---------------------------------------------------------------------------------------------------------------- C: an existing plain profile
 p=h.page;
 await ready(p);
 await send(p,'old chat '+MARK);await done(p);await p.waitForTimeout(1200);
 rec=await offerRecord(p);
 assert(rec&&rec.profile==='existing'&&rec.state==='none','a profile that already had settings is recorded as existing: '+text(rec));
 await p.reload();await ready(p);await p.waitForTimeout(800);
 assert(await p.locator('#encryptionOffer').count()===0,'an existing profile is never offered encryption on its own');
 d=await dump(p);const plainBefore=text({threads:d.local.chatThreads});
 await openSettings(p,'security');await p.click('.set-row:has-text("App lock") button');
 assert(!(await p.locator('#lockEncrypt').isChecked()),'in Settings encryption is offered, and not ticked by itself');
 await p.check('#lockEncrypt');
 await p.fill('#lockNew1',PASS);await p.fill('#lockNew2',PASS);
 await p.click('.app-dialog button:has-text("Lock the app")');
 assert(/Type the recovery code again|tick that you do not want/.test(await p.locator('.app-dialog [role=alert]').innerText()),'asked about a recovery code before anything starts');
 d=await dump(p);assert(!d.idb['plc-vault']?.header?.length&&!d.local['plc.vault.v1'],'nothing was started');
 await p.check('#recoveryNone');
 await p.click('.app-dialog button:has-text("Lock the app")');
 const asked=await settleRemoveDialog(p,false); // keep the unencrypted copy for now
 assert(asked,'after the read-back the app asks before removing the unencrypted copy');
 await p.waitForTimeout(800);
 d=await dump(p);
 assert(d.local.chatThreads&&text({threads:d.local.chatThreads})===plainBefore,'the unencrypted copy is exactly as it was: it is kept until the person says so');
 assert(d.idb['plc-vault']?.log?.length>2,'and the encrypted copy exists beside it');
 ok('existing profile: migration only when asked, read back, plain copy kept until removal is agreed');

 await closeSettings(p);
 // lost passphrase with no recovery code: the screen says there is nothing to use
 await p.evaluate(()=>{localStorage.removeItem('plc.lockSplash.v1');});await p.reload();await p.waitForSelector('#lockScreen',{state:'visible'});
 assert(await p.locator('#unlockRecoveryLink').isHidden(),'no recovery code was made, so none is offered');
 await p.click('text=Forgot the passphrase?');
 assert(/no way to open your data|no way to recover/.test(await p.locator('.lock-erase').last().innerText()),'the screen says plainly that a forgotten passphrase cannot be recovered');
 await unlock(p,PASS);await afterUnlock(p);await shows(p,MARK);

 // rollback: turn it off with the same checks, everything comes back
 await openSettings(p,'security');await p.click('.set-row:has-text("App lock") button');
 await p.fill('#lockCurrent','wrong');await p.click('.app-dialog button:has-text("Turn encryption off")');await p.click('.app-dialog button:has-text("Turn it off")');
 await p.waitForFunction(()=>/not the current passphrase|not right/.test(document.querySelector('.app-dialog [role=alert]')?.textContent||''),null,{timeout:15000});
 await p.fill('#lockCurrent',PASS);await p.click('.app-dialog button:has-text("Turn encryption off")');await p.click('.app-dialog button:has-text("Turn it off")');
 await p.waitForFunction(()=>/Encryption is off/.test(document.body.innerText),null,{timeout:30000});
 d=await dump(p);
 assert(d.local.chatThreads&&text(d).includes(MARK)&&!d.local['plc.vault.v1']&&!d.idb['plc-vault']?.log?.length,'everything is back in plain storage and the vault is gone');
 assert((await offerRecord(p)).state==='off','turning it off is remembered as the person\'s own choice');
 await p.reload();await ready(p);await shows(p,MARK);
 assert(await p.locator('#encryptionOffer').count()===0,'never offered again after the person turned it off');
 ok('rollback: Settings turns it off with the same checks; nothing lost; wrong passphrase refused');

 // ---------------------------------------------------------------------------------------------------------------- D: a turn-on that stops half way
 p=await h.freshPage();
 await p.goto(h.origin+'/');await ready(p);
 await send(p,'half way '+MARK);await done(p);await p.waitForTimeout(1200);
 d=await dump(p);const plainD=text({threads:d.local.chatThreads});
 // a power cut after the header and two records are stored: later writes and the clean-up both fail
 await p.evaluate(()=>{
   let adds=0;const add=IDBObjectStore.prototype.add;
   IDBObjectStore.prototype.add=function(...a){if(this.name==='log'&&++adds>2)throw new Error('simulated power cut');return add.apply(this,a);};
   IDBObjectStore.prototype.clear=function(){throw new Error('simulated power cut');};
 });
 await openSettings(p,'security');await p.click('.set-row:has-text("App lock") button');
 await p.check('#lockEncrypt');await p.fill('#lockNew1',PASS);await p.fill('#lockNew2',PASS);await p.check('#recoveryNone');
 await p.click('.app-dialog button:has-text("Lock the app")');
 await p.waitForFunction(()=>/Nothing was changed/.test(document.querySelector('.app-dialog [role=alert]')?.textContent||''),null,{timeout:30000});
 d=await dump(p);
 assert(text({threads:d.local.chatThreads})===plainD&&!d.local['plc.vault.v1'],'the unencrypted copy is untouched and no marker says the vault is on');
 assert((await offerRecord(p)).setup,'the interrupted turn-on is remembered');
 await p.reload();await ready(p);await shows(p,MARK);
 assert(await p.locator('#lockScreen').isHidden(),'the app starts as it was (plain): a half-made vault is not an unlock screen');
 await openSettings(p,'security');await p.click('.set-row:has-text("App lock") button');
 await p.check('#lockEncrypt');await p.fill('#lockNew1','another passphrase');await p.fill('#lockNew2','another passphrase');await p.check('#recoveryNone');
 await p.click('.app-dialog button:has-text("Lock the app")');
 await p.waitForFunction(()=>/Type the same passphrase you chose then/.test(document.querySelector('.app-dialog [role=alert]')?.textContent||''),null,{timeout:30000});
 d=await dump(p);assert(text({threads:d.local.chatThreads})===plainD&&!d.local['plc.vault.v1'],'a different passphrase finishes nothing and changes nothing');
 await p.fill('#lockNew1',PASS);await p.fill('#lockNew2',PASS);
 await p.click('.app-dialog button:has-text("Lock the app")');
 await settleRemoveDialog(p,true);
 await p.waitForFunction(()=>!localStorage.getItem('chatThreads'),null,{timeout:30000});
 assert(!(await offerRecord(p)).setup,'finished: nothing is left marked as interrupted');
 await p.reload();await p.waitForSelector('#lockScreen',{state:'visible'});await unlock(p,PASS);await afterUnlock(p);await shows(p,MARK);
 ok('interruption: the same passphrase finishes it, another changes nothing, the plain copy was kept throughout');

 assert(h.errors.length===0,'no page errors: '+h.errors.join(' | '));
 console.log('vault-default-offer e2e: ok');
}catch(e){console.error(e);process.exitCode=1;}
finally{await h.close();}
// a code that is well formed and certainly not the one made
function generateWrong(code){return code.replace(/^./,c=>c==='0'?'1':'0');}
