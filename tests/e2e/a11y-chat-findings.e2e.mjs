// SPDX-License-Identifier: AGPL-3.0-only
// The four chat-app accessibility findings of Taskboard's T1187 axe check (board T2930), checked in Chromium at the cited widths and themes:
// (1) the not-locked splash text reaches 4.5:1, (2) #sendBtn has an accessible name, (3) the aside holds no focusable control while aria-hidden,
// (4) #messageInput shows a clear outline when it has focus.
//   E2E_PORT_OFFSET=11 node scripts/e2e.mjs a11y-chat-findings
// If axe-core is found (AXE_PATH, or the one in /cosmoshot/ui_team/lab) it also runs axe on the same pages; the checks above do not need it.
import {existsSync,readFileSync} from 'node:fs';
import {launch,assert} from './harness.mjs';
const ok=n=>console.log('PASS '+n);
const axePath=[process.env.AXE_PATH,'/cosmoshot/ui_team/lab/node_modules/axe-core/axe.min.js'].find(p=>p&&existsSync(p));
const axeSource=axePath?readFileSync(axePath,'utf8'):null;
const darkInit=()=>{sessionStorage.setItem('chatConfig',JSON.stringify({endpoint:'',token:'',model:'fake-model',theme:''}));}; // no saved choice: the page follows the system scheme, which the test sets to dark

// effective contrast of one element's text: its colour (with the opacity of it and its ancestors) over the first opaque background behind it
const contrastOf=(page,selector)=>page.evaluate(sel=>{
 const parse=c=>{const m=c.match(/rgba?\(([^)]+)\)/);if(!m)return null;const p=m[1].split(/[ ,/]+/).filter(Boolean).map(Number);return {r:p[0],g:p[1],b:p[2],a:p.length>3?p[3]:1};};
 const mix=(f,b)=>({r:f.r*f.a+b.r*(1-f.a),g:f.g*f.a+b.g*(1-f.a),b:f.b*f.a+b.b*(1-f.a),a:1});
 const lum=c=>{const f=v=>{v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4);};return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b);};
 const el=document.querySelector(sel);if(!el)return null;
 let bg={r:255,g:255,b:255,a:1},stack=[];
 for(let n=el;n;n=n.parentElement)stack.push(n);
 for(const n of stack.slice().reverse()){const b=parse(getComputedStyle(n).backgroundColor);if(b&&b.a>0)bg=mix(b,bg);}
 let fg=parse(getComputedStyle(el).color),op=1;
 for(const n of stack)op*=Number(getComputedStyle(n).opacity);
 fg={...fg,a:fg.a*op};
 const f=mix(fg,bg),L1=lum(f),L2=lum(bg),hi=Math.max(L1,L2),lo=Math.min(L1,L2);
 return {ratio:(hi+0.05)/(lo+0.05),fg:`rgb(${Math.round(f.r)},${Math.round(f.g)},${Math.round(f.b)})`,bg:`rgb(${Math.round(bg.r)},${Math.round(bg.g)},${Math.round(bg.b)})`};
},selector);

const axeRun=async(page,rules,context)=>{
 if(!axeSource)return null;
 await page.evaluate(src=>{if(!window.axe)(0,eval)(src);},axeSource);
 return page.evaluate(async({rules,context})=>{const r=await window.axe.run(context||document,{runOnly:{type:'rule',values:rules}});return r.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>n.target.join(' '))}));},{rules,context});
};

// ---- (1) the splash, at the cited widths and themes -------------------------------------------------------------------------------------------------
for(const {width,dark} of [{width:1440,dark:false},{width:1440,dark:true},{width:768,dark:true},{width:768,dark:false},{width:390,dark:true},{width:320,dark:false}]){
 const h=await launch({port:19440,viewport:{width,height:900},storage:{'plc.lockSplash.v1':'on'},init:dark?darkInit:null});
 const {page}=h;
 try{
  await page.emulateMedia({colorScheme:dark?'dark':'light'});
  await page.reload();await page.waitForSelector('#lockSplash',{timeout:5000});
  await page.waitForFunction(t=>document.documentElement.dataset.theme===t,dark?'dark':'light',{timeout:3000}).catch(()=>{});
  const theme=await page.evaluate(()=>document.documentElement.dataset.theme||'light');
  assert(theme===(dark?'dark':'light'),`the splash is drawn in the ${dark?'dark':'light'} theme, got ${theme}`);
  for(const sel of ['#splashTitle','.lock-splash-lead','#splashNever','#splashSkip','.lock-disclaimer']){
   const c=await contrastOf(page,sel);
   assert(c&&c.ratio>=4.5,`${sel} at ${width} ${theme}: contrast ${c&&c.ratio.toFixed(2)} (${c&&c.fg} on ${c&&c.bg}) must be at least 4.5`);
   console.log(`  ${sel} ${width} ${theme}: ${c.ratio.toFixed(2)}:1`);
  }
  const axe=await axeRun(page,['color-contrast'],'#lockSplash');
  if(axe)assert(axe.length===0,`axe color-contrast on the splash at ${width} ${theme}: ${JSON.stringify(axe)}`);
  ok(`splash contrast at ${width} ${theme}${axe?' (axe agrees)':''}`);
 }catch(e){console.error(e);process.exitCode=1;}
 finally{await h.close();}
}

// ---- (2) (3) (4) the chat page: light at 768, 390 and 320 --------------------------------------------------------------------------------------------
for(const width of [768,390,320]){
 const h=await launch({port:19441,viewport:{width,height:900}});
 const {page}=h;
 try{
  await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});
  // (2) the send button has a name, empty or not, and whether or not its text is drawn
  for(const text of ['','hello']){
   await page.fill('#messageInput',text);
   const name=await page.evaluate(()=>{const b=document.querySelector('#sendBtn');return {aria:b.getAttribute('aria-label'),label:b.textContent.trim(),type:b.type};});
   assert(name.aria==='Send'&&name.type==='submit',`#sendBtn has the accessible name "Send" at ${width} (text "${text}"): ${JSON.stringify(name)}`);
  }
  const snap=await page.locator('#sendBtn').ariaSnapshot().catch(()=>null);
  if(snap!==null)assert(/button "Send"/.test(snap),'the accessibility tree names it Send: '+snap);
  const axeName=await axeRun(page,['button-name'],'#sendBtn');
  if(axeName)assert(axeName.length===0,'axe button-name: '+JSON.stringify(axeName));
  ok(`#sendBtn accessible name at ${width}`);
  // (3) a closed aside: aria-hidden means nothing focusable inside. The served page says so before any script runs (it is aria-hidden AND inert in the markup)
  const markup=await (await fetch(h.origin+'/')).text();
  assert(/<aside class="sidebar"[^>]*aria-hidden="true"[^>]*\binert\b/.test(markup),'the aside is inert in the markup, not only after the script ran');
  const aside=await page.evaluate(()=>{const s=document.querySelector('aside.sidebar');
   const focusable=[...s.querySelectorAll('button,a[href],input,select,textarea,summary,[tabindex]')].filter(e=>!e.disabled&&e.getAttribute('tabindex')!=='-1');
   return {hidden:s.getAttribute('aria-hidden'),inert:s.inert,focusable:focusable.length,
    reachable:s.getAttribute('aria-hidden')==='true'&&!s.inert&&!s.hasAttribute('hidden')?focusable.length:0};});
  assert(aside.hidden!=='true'||aside.inert,`an aria-hidden aside is inert at ${width}: ${JSON.stringify(aside)}`);
  assert(aside.reachable===0,`no focusable control under an aria-hidden aside at ${width}: ${JSON.stringify(aside)}`);
  const axeHidden=await axeRun(page,['aria-hidden-focus']);
  if(axeHidden)assert(axeHidden.length===0,'axe aria-hidden-focus: '+JSON.stringify(axeHidden));
  // and it still opens and closes: open means not hidden, not inert, controls reachable
  const opener=page.locator('button[aria-label="Open sidebar"]');
  if(await opener.isVisible()){
   await opener.click();
   const open=await page.evaluate(()=>{const s=document.querySelector('aside.sidebar');return {hidden:s.getAttribute('aria-hidden'),inert:s.inert};});
   assert(open.hidden!=='true'&&!open.inert,`the open aside is exposed and not inert at ${width}: ${JSON.stringify(open)}`);
   await page.click('#closeSidebarBtn');
   const shut=await page.evaluate(()=>{const s=document.querySelector('aside.sidebar');return {hidden:s.getAttribute('aria-hidden'),inert:s.inert};});
   assert(shut.hidden!=='true'||shut.inert,`the closed aside is inert again at ${width}: ${JSON.stringify(shut)}`);
  }
  ok(`aside is not aria-hidden with focusable content at ${width} (${JSON.stringify(aside)})`);
  // (4) the focus ring on the message input
  await page.focus('#messageInput');
  await page.keyboard.press('Shift+Tab');await page.keyboard.press('Tab'); // keyboard focus, so :focus-visible applies
  const ring=await page.evaluate(()=>{const t=document.querySelector('#messageInput'),s=getComputedStyle(t);
   return {focused:document.activeElement===t,style:s.outlineStyle,width:parseFloat(s.outlineWidth),color:s.outlineColor,offset:s.outlineOffset};});
  assert(ring.focused,'the message input has focus');
  assert(ring.style!=='none'&&ring.width>=2&&!/rgba\(0, 0, 0, 0\)|transparent/.test(ring.color),`#messageInput has a visible outline when focused at ${width}: ${JSON.stringify(ring)}`);
  const focusColour=await page.evaluate(()=>{const p=document.createElement('i');p.style.color='var(--plc-focus)';document.body.append(p);const c=getComputedStyle(p).color;p.remove();return c;});
  assert(ring.color===focusColour,`the outline uses the existing focus token: ${ring.color} vs ${focusColour}`);
  ok(`#messageInput focus outline at ${width}: ${ring.width}px ${ring.style} ${ring.color}`);
  assert(h.errors.length===0,'no page errors: '+h.errors.join(' | '));
 }catch(e){console.error(e);process.exitCode=1;}
 finally{await h.close();}
}
console.log(process.exitCode?'a11y-chat-findings e2e: FAILED':`a11y-chat-findings e2e: ok${axeSource?' (with axe-core)':' (axe-core not found: own checks only)'}`);
