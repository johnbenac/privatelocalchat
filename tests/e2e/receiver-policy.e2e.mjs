// What a receiving individual is told: the person's control in the real app (docs/RECEIVER-POLICY.md): Settings > Data controls > "What a receiving individual is told", in real Chromium on
// the built app, driving the visible controls: the safe defaults, each choice saved at once and kept across a reload, the kinds of recorded line, the names used in reports (a name kept
// exactly as typed, a blank one refused), the counts-only preview for a receiver of the open conversation, "Restore the safe choices" through the app's own dialog, and two tabs editing at
// once (nothing lost). No native dialog may ever open.
// SCOPE, said once: no screen asks a receiving individual for a reply yet (T442), so this suite cannot make a receiver REQUEST through a visible control. What a request contains under each
// saved choice is shown by tests/receiver-policy-sender.test.mjs (the real sender, composer and policy, with a stand-in provider that records the messages array). Receiving individuals here
// are two participants registered through the app-internal facade (the same facade the encounters suite uses), not hosted receiving.
//   node scripts/e2e.mjs receiver-policy
import {launch,assert} from './harness.mjs';
import {newProfileDir} from './profile-root.mjs';
const ok=n=>console.log('PASS '+n);
const KEY='plc.receiverPolicy.v1';
const h=await launch({port:18597,profileDir:newProfileDir('receiver-policy')});
const {page,context}=h;
const nativeDialogs=[];
context.on('page',p=>p.on('dialog',d=>{nativeDialogs.push(d.type()+': '+d.message());d.dismiss().catch(()=>{});}));
page.on('dialog',d=>{nativeDialogs.push(d.type()+': '+d.message());d.dismiss().catch(()=>{});});
const ready=async p=>{await p.waitForSelector('#messageInput');await p.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});await p.waitForFunction(()=>!document.querySelector('#messageInput').disabled);};
const settle=async p=>{await p.waitForFunction(()=>/^(Response complete\.|Response stopped|The response was interrupted)/.test(document.querySelector('#generationStatus').textContent)&&!document.querySelector('#stopGenerationBtn:not([hidden])'),null,{timeout:30000});};
const send=async(p,text)=>{await p.fill('#messageInput',text);await p.click('#sendBtn');await settle(p);};
const openPolicy=async p=>{
  if(!await p.locator('#settingsPage').isVisible()){await p.click('button[aria-label="This device menu"]');await p.click('.shell-pop-row:has-text("Settings")');}
  await p.click('.settings-nav-item[data-section="data"]');
  await p.locator('#receiverPolicy').waitFor();
  return p.locator('#receiverPolicy');
};
const closeSettings=async p=>{if(await p.locator('#settingsPage').isVisible())await p.click('button[aria-label="Close settings"]');};
const stored=p=>p.evaluate(k=>{const v=window.plcApp.receiverPolicy.read();return v.ok?JSON.parse(JSON.stringify({...v.policy,handleMap:Object.fromEntries(Object.entries(v.policy.handleMap))})):null;},KEY);
const until=async(fn,what,ms=15000)=>{const end=Date.now()+ms;let last;while(Date.now()<end){last=await fn();if(last)return last;await new Promise(r=>setTimeout(r,50));}throw new Error('timed out waiting for '+what);};
const waitPolicy=(p,pred)=>until(async()=>{const v=await p.evaluate(()=>{const r=window.plcApp.receiverPolicy.read();return r.ok?{personal:r.policy.personal,legacy:r.policy.legacyTranscript,standings:r.policy.standings,handles:Object.keys(r.policy.handleMap)}:null;});return v&&pred(v)?v:null;},'the saved policy to change');
try{
  await ready(page);
  // a real conversation, answered by the suite's fake provider, so the open conversation has its own records
  await send(page,'hello there, this is the conversation');
  const tid=await page.evaluate(()=>window.plcApp.currentThreadId());
  assert(tid,'a conversation is open');

  // ---- the safe defaults, in words ----
  let box=await openPolicy(page);
  assert(await box.getByRole('heading',{name:'What a receiving individual is told'}).isVisible(),'the card is in Data controls');
  for(const label of ['Tell a receiving individual older lines with no record','Share your memory with a receiving individual','Share your preferences with a receiving individual','Share this chat’s instructions with a receiving individual']){
    assert(!(await box.getByLabel(label,{exact:true}).isChecked()),'off by default: '+label);
  }
  const summary=await box.locator('#rpSummary').innerText();
  assert(/Your memory: not shared\./.test(summary)&&/left out/.test(summary),'the summary says nothing personal is shared: '+summary);
  assert(await page.evaluate(k=>localStorage.getItem(k),KEY)===null,'nothing is saved until the person chooses');
  assert(await box.locator('#rpReceiver').isDisabled(),'no receiver in a conversation with only the assistant');
  assert((await box.locator('#rpReceiver').textContent()).includes('No one else is in this conversation')); // textContent: WebKit's innerText of a <select> is empty
  ok('the safe defaults, said in words, and nothing saved until a choice is made');

  // ---- a choice is saved at once, in words, and kept across a reload ----
  await box.getByLabel('Share your memory with a receiving individual',{exact:true}).check();
  await waitPolicy(page,v=>v.personal.memory===true);
  assert(/^Saved\./.test(await page.locator('#receiverPolicyStatus').innerText()),'the result is said in words');
  assert(JSON.parse(await page.evaluate(k=>localStorage.getItem(k),KEY)).personal.memory===true,'it is in the browser’s storage (vault off)');
  await page.reload();await ready(page);
  box=await openPolicy(page);
  assert(await box.getByLabel('Share your memory with a receiving individual',{exact:true}).isChecked(),'kept across a reload');
  assert(/Your memory: shared\./.test(await box.locator('#rpSummary').innerText()));
  ok('a choice is saved at once and kept across a reload');

  // ---- kinds of recorded line ----
  await box.locator('summary').click();
  await box.getByLabel('Include: Corrections',{exact:true}).uncheck();
  await waitPolicy(page,v=>Array.isArray(v.standings)&&!v.standings.includes('correction'));
  box=page.locator('#receiverPolicy');
  assert(/Only these kinds of line/.test(await box.locator('#rpSummary').innerText()),'the summary names the restriction');
  await box.locator('summary').click();
  await box.getByLabel('Include: Corrections',{exact:true}).check();
  await waitPolicy(page,v=>v.standings===null);
  ok('a kind of recorded line can be left out and put back (all kinds again means no restriction)');

  // ---- two receiving individuals, registered through the app-internal facade ----
  for(const [id,name,ind] of [['p:rin','Rin','ind:rin'],['p:sol','Sol','ind:sol']]){
    const r=await page.evaluate(([t,i,n,d])=>window.plcApp.encounters.registerParticipant({thread:t,id:i,name:n,kind:'agent',individualId:d}),[tid,id,name,ind]);
    assert(r.ok,'registered '+name+': '+JSON.stringify(r));
  }
  await closeSettings(page);box=await openPolicy(page);
  const options=await box.locator('#rpReceiver option').allInnerTexts();
  assert(options.includes('Rin')&&options.includes('Sol')&&!options.includes('You')&&!options.includes('Assistant'),'only the other individuals are offered: '+options);

  // ---- names in reports: kept exactly, a blank one refused ----
  await box.locator('#rpHandle').fill(' Mira ');
  await box.locator('#rpWho').selectOption({label:'Rin'});
  await box.locator('#rpAddHandle').click();
  await waitPolicy(page,v=>v.handles.includes(' Mira '));
  box=page.locator('#receiverPolicy');
  const rowText=await box.locator('.receiver-name-row').first().innerText();
  assert(/“ Mira ” stands for Rin\. Not checked\./.test(rowText),'the name is shown exactly as typed and never marked as checked: '+rowText);
  await box.locator('#rpHandle').fill('   ');
  await box.locator('#rpWho').selectOption({label:'Sol'});
  await box.locator('#rpAddHandle').click();
  await until(async()=>/does not name anyone/.test(await page.locator('#receiverPolicyStatus').innerText()),'the blank name to be refused in words');
  assert((await stored(page)).handleMap[' Mira ']==='p:rin'&&Object.keys((await stored(page)).handleMap).length===1,'a blank name was not kept and the other was not changed');
  ok('a name in a report is kept exactly as typed, shown as unchecked; a blank name is refused in words');

  // ---- the counts-only preview ----
  box=page.locator('#receiverPolicy');
  await box.locator('#rpReceiver').selectOption({label:'Rin'});
  await box.locator('#rpShow').click();
  await until(async()=>/It would be told/.test(await page.locator('#rpPreview').innerText()),'the preview');
  const preview=await page.locator('#rpPreview').innerText();
  assert(/line/.test(preview)&&!/hello there/.test(preview),'counts and reasons only, never the text: '+preview);
  ok('the preview says what a chosen receiver would be told, in counts and reasons, without the text');

  // ---- restore the safe choices, asking first through the app's own dialog ----
  await box.getByRole('button',{name:'Restore',exact:true}).click();
  await page.locator('.app-dialog').waitFor();
  assert(/Restore the safe choices\?/.test(await page.locator('.app-dialog').innerText()),'the app’s own dialog asks first');
  await page.locator('.app-dialog button:has-text("Cancel")').click();
  assert((await stored(page)).personal.memory===true,'Cancel changes nothing');
  await box.getByRole('button',{name:'Restore',exact:true}).click();
  await page.locator('.app-dialog .dialog-actions .primary').click();
  await waitPolicy(page,v=>v.personal.memory===false&&v.handles.length===0&&v.legacy==='exclude');
  ok('Restore asks first (Cancel changes nothing) and then returns to the safe choices');

  // ---- two tabs editing at once: nothing is lost ----
  const second=await context.newPage();
  await second.goto(page.url());await ready(second);
  for(let round=0;round<10;round++){
    const a=await openPolicy(page);const b=await openPolicy(second);
    const names=['Share your memory with a receiving individual','Share your preferences with a receiving individual'];
    await Promise.all([a.getByLabel(names[0],{exact:true}).check(),b.getByLabel(names[1],{exact:true}).check()]);
    await Promise.all([waitPolicy(page,v=>v.personal.memory&&v.personal.preferences),waitPolicy(second,v=>v.personal.memory&&v.personal.preferences)]);
    const final=await stored(page);
    assert(final.personal.memory===true&&final.personal.preferences===true,'both tabs’ edits are kept in round '+round);
    await page.evaluate(()=>window.plcApp.receiverPolicy.update({kind:'reset'}));
    await waitPolicy(second,v=>!v.personal.memory&&!v.personal.preferences);
  }
  ok('two tabs changing different choices at the same moment: neither change is lost (10 rounds)');

  assert(nativeDialogs.length===0,'no native dialog was ever opened: '+JSON.stringify(nativeDialogs));
  const unexpected=h.errors.filter(e=>!/ResizeObserver|API responded with status 500|network error/.test(e));
  assert(unexpected.length===0,'no unexpected page errors: '+JSON.stringify(unexpected));
  console.log('receiver-policy e2e: ok');
}catch(e){console.error(e);console.error(h.errors);
  console.error('DIALOGS:',await page.evaluate(()=>[...document.querySelectorAll('.app-dialog,.toast')].map(n=>n.className+': '+n.textContent.slice(0,200))).catch(()=>''));
  console.error('CARD:',await page.locator('#receiverPolicy').innerText().catch(()=>''));
  process.exitCode=1;}
finally{await h.close();}
