// Live speech input with the person's choice of recogniser (docs/LIVE-CAPTURE.md), in real Chromium with its fake microphone playing a synthetic spoken sentence.
//   node scripts/e2e.mjs live-capture
// What this proves, with the REAL downloaded Whisper model (about 42 MB from the project CDN, checked against its pins) and the REAL page:
//   * with no browser recogniser, browser mode shows no microphone button and says so; choosing "On this device" brings the button back
//   * local mode with the files absent is refused in plain words, the microphone is never opened, nothing is downloaded, the browser recogniser is never started
//   * the person's own Download button fetches the files; a dictated sentence is recognised on this device, and no request carries audio (every request is a GET without a body,
//     and during recognition the page asks nothing outside itself)
//   * cancelling mid-clip stops the microphone and delivers nothing
//   * browser mode uses the browser recogniser and never the local one; removing the files makes local mode refuse again, with no fallback to the browser
// Not proven here: any Safari or iPhone behaviour (docs/LIVE-CAPTURE.md says so too).
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createHash} from 'node:crypto';
const {launch,assert}=await import('./harness.mjs');
const ok=n=>console.log('PASS '+n);

// the fake microphone: 0.8 s of silence, the sentence, then 6 s of silence (the clip is played once, never looped)
const f32=readFileSync(new URL('../fixtures/speech/whisper-spoken-fixture.f32',import.meta.url));
assert(createHash('sha256').update(f32).digest('hex')==='224d749055d08f2181d23dfe4647f8becc2524c7e8e2fcef43fe33c9247de4f5','the spoken fixture is the published one');
const speech=new Float32Array(f32.buffer,f32.byteOffset,f32.length/4);
const RATE=16000,lead=Math.round(RATE*0.8),tail=RATE*6;
const pcm=Buffer.alloc((lead+speech.length+tail)*2);
for(let i=0;i<speech.length;i++)pcm.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(speech[i]*32767))),(lead+i)*2);
const header=Buffer.alloc(44);
header.write('RIFF',0);header.writeUInt32LE(36+pcm.length,4);header.write('WAVEfmt ',8);header.writeUInt32LE(16,16);header.writeUInt16LE(1,20);header.writeUInt16LE(1,22);
header.writeUInt32LE(RATE,24);header.writeUInt32LE(RATE*2,28);header.writeUInt16LE(2,32);header.writeUInt16LE(16,34);header.write('data',36);header.writeUInt32LE(pcm.length,40);
const wavPath=path.join(mkdtempSync(path.join(tmpdir(),'plc-fake-mic-')),'sentence.wav');
writeFileSync(wavPath,Buffer.concat([header,pcm]));

const EXPECTED='the local model can hear this sentence';
const words=t=>(t.toLowerCase().match(/[a-z0-9']+/g)||[]);
const wordErrors=(a,b)=>{const r=words(a),h=words(b);const d=Array.from({length:r.length+1},(_,i)=>[i,...Array(h.length).fill(0)]);for(let j=1;j<=h.length;j++)d[0][j]=j;
 for(let i=1;i<=r.length;i++)for(let j=1;j<=h.length;j++)d[i][j]=Math.min(d[i-1][j]+1,d[i][j-1]+1,d[i-1][j-1]+(r[i-1]===h[j-1]?0:1));return d[r.length][h.length];};

// counts what the page does with the microphone and the browser recogniser, and can hide the browser recogniser (sessionStorage flag, so a reload keeps it)
const probes=()=>{
 window.__gum={calls:0,streams:[]};
 const md=navigator.mediaDevices,real=md.getUserMedia.bind(md);
 md.getUserMedia=async c=>{window.__gum.calls++;const s=await real(c);window.__gum.streams.push(s);return s;};
 window.__sr={constructed:0};
 for(const n of ['SpeechRecognition','webkitSpeechRecognition']){const O=window[n];if(!O)continue;window[n]=class extends O{constructor(){super();window.__sr.constructed++;}};}
 if(sessionStorage.getItem('e2e.noBrowserRecogniser')==='1'){window.SpeechRecognition=undefined;window.webkitSpeechRecognition=undefined;}
};
const h=await launch({port:19431,init:probes,storage:{'plc.modelSourceNotice.v1':'1'}, // the one-time model-source notice is tested in model-sources.e2e
 launchArgs:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream','--use-file-for-fake-audio-capture='+wavPath+'%noloop']});
const {page,context}=h;
page.on('dialog',d=>{console.error('NATIVE DIALOG (not allowed):',d.message());d.dismiss();process.exitCode=1;});
const requests=[];
context.on('request',r=>requests.push({url:r.url(),method:r.method(),body:r.postData(),at:Date.now()}));
const cdn=u=>u.startsWith('https://cdn.aiofourown.com/');
const until=async(cond,ms=60000)=>{const end=Date.now()+ms;while(Date.now()<end){if(await cond())return true;await new Promise(r=>setTimeout(r,150));}return false;};
const gum=()=>page.evaluate(()=>window.__gum.calls),sr=()=>page.evaluate(()=>window.__sr.constructed);
const toastText=()=>page.evaluate(()=>[...document.querySelectorAll('[role="status"],[role="alert"],.toast')].map(e=>e.textContent).join(' | '));
const openSpeechInput=async()=>{await page.evaluate(()=>window.plcShell.openSettings('models'));await page.waitForSelector('#speechInputSection',{timeout:15000});};
const closeSettings=async()=>{await page.keyboard.press('Escape');await page.waitForTimeout(300);};
const chooseMode=async label=>{await openSpeechInput();await page.locator('#speechInputSeg button',{hasText:label}).click();await page.waitForTimeout(300);};
const composer=()=>page.inputValue('#messageInput');
const ready=async()=>{await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:30000});await page.waitForFunction(()=>!document.querySelector('#messageInput').disabled);};
let failed=false;
try{
 await ready();

 // 1. the default is the browser's recogniser, and it is used alone
 await openSpeechInput();
 assert(await page.locator('#speechInputSeg button[aria-pressed="true"]').innerText()==='Browser','the default is Browser');
 assert(await page.evaluate(()=>localStorage.getItem('plc.speechInput.v1'))===null,'nothing is stored until the person chooses');
 await closeSettings();
 if(await page.locator('#micBtn').count()){
  await page.click('#micBtn');await page.waitForTimeout(500);
  assert(await sr()>=1,'browser mode starts the browser recogniser');
  assert(await gum()===0,'browser mode never opens the microphone itself (the local path is not used)');
  await page.click('#micBtn').catch(()=>{});await page.waitForTimeout(300);
 }
 ok('browser mode is the default and never uses the local recogniser');

 // 2. absent browser recogniser
 await page.evaluate(()=>sessionStorage.setItem('e2e.noBrowserRecogniser','1'));
 await page.reload();await ready();
 assert(await page.locator('#micBtn').count()===0&&await page.locator('#voiceModeBtn').count()===0,'no microphone buttons without a browser recogniser (the existing behaviour)');
 await openSpeechInput();
 const card=await page.locator('#speechInputCard').innerText();
 assert(/does not have/.test(card)&&/choose this device/.test(card),'Settings says the browser has none and offers this device only as a choice: '+card);
 assert(await page.evaluate(()=>localStorage.getItem('plc.speechInput.v1'))===null,'it was not switched for the person');
 ok('an absent browser recogniser is stated, not replaced');

 // 3. local chosen, files absent: refused, nothing opened, nothing downloaded, no fallback
 await page.locator('#speechInputSeg button',{hasText:'On this device'}).click();
 assert(JSON.parse(await page.evaluate(()=>localStorage.getItem('plc.speechInput.v1'))).mode==='local','the choice is stored');
 await closeSettings();
 await page.waitForSelector('#micBtn',{timeout:5000});
 const before=requests.length;
 await page.click('#micBtn');
 assert(await until(async()=>/not on this device yet/.test(await toastText()),8000),'the refusal is in plain words: '+await toastText());
 assert(await gum()===0,'the microphone was not opened');
 assert(await sr()===0,'the browser recogniser was not started (there is none, and local never hands over)');
 assert(!requests.slice(before).some(r=>cdn(r.url)),'nothing was downloaded by tapping the microphone');
 assert(await page.getAttribute('#micBtn','aria-pressed')==='false','the button is not left on');
 ok('local mode with the files absent is refused and downloads nothing');

 // 4. the person's own Download, then real on-device recognition of the spoken sentence
 await openSpeechInput();
 await page.locator('#speechInputCard button',{hasText:'Download'}).click();
 assert(await until(async()=>await page.locator('#speechInputCard .model-row[data-state="downloaded"]').count()===1,240000),'the files downloaded: '+await page.locator('#speechInputCard').innerText());
 const files=requests.filter(r=>cdn(r.url));
 assert(files.length>=5&&files.every(r=>r.method==='GET'&&!r.body&&/\/Whisper-tiny\.en-ONNX-q8\//.test(r.url)),'only the five pinned model files were asked for, by GET: '+files.map(f=>f.url).join(' '));
 await closeSettings();

 await page.fill('#messageInput','');
 const mark=requests.length;
 await page.click('#micBtn');
 assert(await page.getAttribute('#micBtn','aria-pressed')==='true','dictation is on');
 assert(await until(async()=>(await composer()).trim().length>0,120000),'text arrived');
 const heard=(await composer()).trim();
 const errs=wordErrors(EXPECTED,heard);
 console.log('heard on this device: "'+heard+'" ('+errs+' word errors of '+words(EXPECTED).length+')');
 assert(errs<=2,'the sentence was recognised: "'+heard+'"');
 assert(await until(async()=>(await page.getAttribute('#micBtn','aria-pressed'))==='false',5000),'dictation ended by itself after the clip');
 assert(await gum()===1,'one microphone request for the clip');
 assert(await page.evaluate(()=>window.__gum.streams.every(s=>s.getTracks().every(t=>t.readyState==='ended'))),'the microphone was released');
 assert(await sr()===0,'the browser recogniser was never started');
 const during=requests.slice(mark);
 assert(during.every(r=>!r.body),'no request carried a body (no audio left the page)');
 assert(during.every(r=>r.method==='GET'||r.method==='HEAD'),'every request during recognition was a GET: '+during.map(r=>r.method+' '+r.url).join(' '));
 assert(!during.some(r=>!r.url.startsWith(h.origin)&&!r.url.startsWith('blob:')&&!r.url.startsWith('data:')),'during recognition the page asked nothing outside itself: '+during.filter(r=>!r.url.startsWith(h.origin)).map(r=>r.url).join(' '));
 ok('the spoken sentence was recognised on this device, and no request carried audio');

 // 5. cancel mid-clip: the microphone stops and nothing is delivered
 await page.fill('#messageInput','');
 await page.click('#micBtn');
 assert(await until(async()=>(await gum())===2,5000),'the microphone opened for the second clip');
 await page.waitForTimeout(600); // inside the lead-in, before the sentence ends
 await page.evaluate(()=>window.plcApp.newThread({}));
 assert(await until(()=>page.evaluate(()=>window.__gum.streams.at(-1).getTracks().every(t=>t.readyState==='ended')),5000),'cancelling released the microphone at once');
 assert(await page.getAttribute('#micBtn','aria-pressed')==='false','the button is off');
 const cancelMark=requests.length;
 await page.waitForTimeout(9000); // long enough for the clip and a recognition to have finished had it not been cancelled
 assert((await composer()).trim()==='','nothing was delivered after the cancel: "'+await composer()+'"');
 assert(requests.slice(cancelMark).every(r=>!r.body),'and nothing was sent');
 ok('cancel mid-clip stops the microphone and delivers nothing');

 // 6. back to the browser: its recogniser is used, the local one is not
 await chooseMode('Browser');await page.evaluate(()=>sessionStorage.removeItem('e2e.noBrowserRecogniser'));await page.reload();await ready();
 assert(JSON.parse(await page.evaluate(()=>localStorage.getItem('plc.speechInput.v1'))).mode==='browser','the choice was kept');
 const g=await gum();
 await page.click('#micBtn');await page.waitForTimeout(500);
 assert(await sr()>=1&&await gum()===g,'browser mode used the browser recogniser and did not touch the local path');
 await page.click('#micBtn').catch(()=>{});
 ok('browser mode never uses the local recogniser');

 // 7. remove the files: local mode refuses again, no fallback to the browser
 await openSpeechInput();
 await page.locator('#speechInputSeg button',{hasText:'On this device'}).click();
 await page.locator('#speechInputCard button',{hasText:'Remove'}).click();
 await page.waitForSelector('.app-dialog');await page.locator('.app-dialog button',{hasText:'Remove'}).last().click();
 assert(await until(async()=>await page.locator('#speechInputCard .model-row[data-state="none"]').count()===1,10000),'the files were removed');
 await closeSettings();
 const srBefore=await sr(),gumBefore=await gum();
 await page.click('#micBtn');
 assert(await until(async()=>/not on this device yet/.test(await toastText()),8000),'refused again after removal');
 assert(await sr()===srBefore&&await gum()===gumBefore,'removal did not send the person to the browser recogniser or open the microphone');
 ok('removing the files makes local mode refuse again, with no fallback');

 const bad=h.errors.filter(e=>!/Failed to load resource|SpeechRecognition|speech/i.test(e));
 assert(!bad.length,'page errors: '+bad.join(' | '));
}catch(e){failed=true;console.error(e);process.exitCode=1;}
finally{await h.close();}
if(failed)process.exit(1);
