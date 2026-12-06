// The passkey path with no real device (T1075): Chromium's virtual platform authenticator stands in for Face ID / Touch ID.
//   node scripts/e2e.mjs passkey-virtual
// Part 1: a device that cannot make a passkey says so in one plain sentence and stores nothing.
// Part 2: a device that can: add, lock, unlock with the passkey, the passphrase still works, remove, and the unlock screen drops the button.
import {launch,assert} from './harness.mjs';
const ok=n=>console.log('PASS '+n);
const SENTENCE='This device cannot unlock with Face ID or Touch ID. Your passphrase works everywhere.';
const session=async(port,build,init,body)=>{
 const h=await launch({port,build,init});const {context,page}=h;
 const ready=async()=>{await page.waitForSelector('#messageInput');await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});await page.waitForFunction(()=>!document.querySelector('#messageInput').disabled);};
 const openSettings=async section=>{if(!await page.locator('#settingsPage').isVisible()){await page.click('button[aria-label="This device menu"]');await page.click('.shell-pop-row:has-text("Settings")');}await page.click(`.settings-nav-item[data-section="${section}"]`);};
 const origin=h.origin.replace('127.0.0.1','localhost');
 const turnOnVault=async()=>{
  await openSettings('security');
  assert(await page.locator('.set-row:has-text("App lock") button').innerText()==='Set up','the button offers Set up before encryption');
  await page.click('.set-row:has-text("App lock") button');
  await page.fill('#lockNew1','pass one');await page.fill('#lockNew2','pass one');await page.check('#lockEncrypt');await page.check('#recoveryNone');await page.click('.app-dialog button:has-text("Lock the app")');
  await page.waitForSelector('.app-dialog:has-text("Remove the unencrypted copy")',{timeout:30000});await page.click('.app-dialog button:has-text("Remove it")');
  await page.waitForFunction(()=>!localStorage.getItem('chatThreads'));
 };
 try{await page.goto(origin+'/');await ready();await body({h,context,page,ready,openSettings,turnOnVault});}
 catch(e){console.error(e);process.exitCode=1;}
 finally{await h.close();}
};
const wrapTypes=page=>page.evaluate(()=>new Promise((res,rej)=>{const names=[];indexedDB.databases().then(async dbs=>{for(const d of dbs){await new Promise(r=>{const q=indexedDB.open(d.name);q.onsuccess=()=>{const db=q.result;if(db.objectStoreNames.contains('header')){const g=db.transaction('header').objectStore('header').getAll();g.onsuccess=()=>{for(const row of g.result)for(const w of row.wraps||[])names.push(w.type);db.close();r();};g.onerror=()=>{db.close();r();};}else{db.close();r();}};q.onerror=()=>r();});}res(names);}).catch(rej);}));

// Part 1: no platform authenticator
await session(18423,true,()=>{try{PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable=async()=>false;}catch{}},async({page,openSettings,turnOnVault})=>{
 await turnOnVault();
 await openSettings('security');await page.click('.set-row:has-text("App lock") button');
 await page.waitForSelector('#passkeyUnavailable',{timeout:15000});
 assert((await page.locator('#passkeyUnavailable').innerText()).trim()===SENTENCE,'the unavailable sentence is shown');
 assert(await page.locator('#passkeyUnavailable').getAttribute('role')==='status','it is a live region');
 assert(await page.locator('#addPasskey').count()===0,'no Turn on button is offered');
 assert(!/iCloud/i.test(await page.locator('.app-dialog').innerText().then(t=>t.replace(/Apple passkeys sync through iCloud Keychain/,''))),'no iCloud requirement is named');
 assert((await wrapTypes(page)).filter(t=>t==='passkey').length===0,'nothing half-written');
 ok('unsupported device: one plain sentence, no button, nothing stored');
});

// Part 2: a virtual authenticator with PRF
await session(18424,false,null,async({h,context,page,ready,openSettings,turnOnVault})=>{
 const cdp=await context.newCDPSession(page);await cdp.send('WebAuthn.enable');
 const {authenticatorId}=await cdp.send('WebAuthn.addVirtualAuthenticator',{options:{protocol:'ctap2',ctap2Version:'ctap2_1',transport:'internal',hasResidentKey:true,hasUserVerification:true,isUserVerified:true,automaticPresenceSimulation:true,hasPrf:true}});
 await page.fill('#messageInput','hello PASSKEY-VIRTUAL');await page.click('#sendBtn');
 await page.waitForFunction(()=>/^Response complete/.test(document.querySelector('#generationStatus').textContent),null,{timeout:20000});
 await turnOnVault();
 await openSettings('security');
 assert(await page.locator('.set-row:has-text("App lock") button').innerText()==='Manage','the button reads Manage once encryption is on');
 await page.click('.set-row:has-text("App lock") button');
 await page.waitForSelector('#addPasskey');await page.click('#addPasskey');
 await page.waitForFunction(()=>/unlock with Face ID or Touch ID/.test(document.body.innerText),null,{timeout:20000});
 assert((await cdp.send('WebAuthn.getCredentials',{authenticatorId})).credentials.length===1,'one credential made');
 assert((await wrapTypes(page)).filter(t=>t==='passkey').length===1,'one passkey wrap stored');
 ok('passkey wrap created');
 await page.reload();await page.waitForSelector('#unlockPasskey',{state:'visible'});await page.click('#unlockPasskey');
 await page.waitForSelector('#lockScreen',{state:'hidden'});await ready();
 await page.waitForFunction(()=>[...document.querySelectorAll('.message.user')].some(n=>n.textContent.includes('PASSKEY-VIRTUAL')),null,{timeout:15000});
 ok('locked, then unlocked with the passkey');
 await page.reload();await page.waitForSelector('#lockScreen',{state:'visible'});
 await page.fill('#unlockPass','pass one');await page.press('#unlockPass','Enter');await page.waitForSelector('#lockScreen',{state:'hidden'});await ready();
 ok('the passphrase still unlocks');
 await openSettings('security');await page.click('.set-row:has-text("App lock") button');
 await page.waitForSelector('.face-box button:has-text("Remove")');await page.click('.face-box button:has-text("Remove")');
 await page.waitForSelector('#addPasskey');
 assert((await wrapTypes(page)).filter(t=>t==='passkey').length===0,'the wrap is gone');
 await page.reload();await page.waitForSelector('#lockScreen',{state:'visible'});
 assert(!await page.locator('#unlockPasskey').isVisible(),'no passkey button once removed');
 await page.fill('#unlockPass','pass one');await page.press('#unlockPass','Enter');await page.waitForSelector('#lockScreen',{state:'hidden'});await ready();
 ok('passkey removed, passphrase still works');
 assert(h.errors.length===0,'no page errors: '+h.errors.join(' | '));
});
if(!process.exitCode)console.log('passkey-virtual e2e: ok');
