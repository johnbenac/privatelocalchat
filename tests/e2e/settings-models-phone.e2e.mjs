// SPDX-License-Identifier: AGPL-3.0-only
// Settings > Models and Settings at a phone width (393 px, touch), in both themes: every visible control is at least 24 px in each
// direction (its label counts for a checkbox), nothing runs off the screen sideways, and every text meets WCAG contrast (4.5:1, 3:1 large).
// The measuring code is the same that was run on a real iPhone, so the numbers can be compared.
//   node scripts/e2e.mjs settings-models-phone      (PLC_REPORT=<file> writes every measurement)
import {writeFileSync} from 'node:fs';
import {launch,assert} from './harness.mjs';
const MEASURE=`(function(){var P=document.getElementById('settingsPage');
function parse(c){var m=c.match(/rgba?\\(([^)]+)\\)/);if(!m)return null;var p=m[1].split(/[ ,\\/]+/).map(Number);return {r:p[0],g:p[1],b:p[2],a:p.length>3?p[3]:1};}
function over(f,b){var a=f.a;return {r:f.r*a+b.r*(1-a),g:f.g*a+b.g*(1-a),b:f.b*a+b.b*(1-a),a:1};}
function lum(c){var f=function(v){v/=255;return v<=0.03928?v/12.92:Math.pow((v+0.055)/1.055,2.4)};return 0.2126*f(c.r)+0.7152*f(c.g)+0.0722*f(c.b);}
function ratio(a,b){var x=lum(a),y=lum(b);return (Math.max(x,y)+0.05)/(Math.min(x,y)+0.05);}
function bgOf(el){var layers=[],grad=false,n=el;while(n&&n.nodeType===1){var cs=getComputedStyle(n);if(cs.backgroundImage&&cs.backgroundImage!=='none')grad=true;var c=parse(cs.backgroundColor);if(c&&c.a>0){layers.push(c);if(c.a>=1)break;}n=n.parentElement;}
 var b={r:255,g:255,b:255,a:1};for(var i=layers.length-1;i>=0;i--)b=over(layers[i],b);return {b:b,grad:grad};}
function vis(e){var r=e.getBoundingClientRect();var cs=getComputedStyle(e);return r.width>0&&r.height>0&&cs.visibility!=='hidden'&&cs.display!=='none';}
function sel(e){var s=e.tagName.toLowerCase();if(e.id)s+='#'+e.id;else if(e.className&&typeof e.className==='string')s+='.'+e.className.trim().split(/\\s+/).slice(0,2).join('.');return s;}
var out={url:location.href,innerWidth:innerWidth,dpr:devicePixelRatio,scrollWidth:document.documentElement.scrollWidth,pageScrollW:P?P.scrollWidth:null,pageClientW:P?P.clientWidth:null,open:P?!P.hidden:false,dark:matchMedia('(prefers-color-scheme: dark)').matches,theme:document.documentElement.getAttribute('data-theme'),controls:[],texts:[],overflow:[]};
if(!P||P.hidden){return out;}
var sw=P.querySelector('.settings-content')||P;
var ctl=[].slice.call(P.querySelectorAll('button,a[href],input,select,textarea,summary,[role=button],[role=tab],[role=switch],[tabindex]:not([tabindex="-1"])'));
ctl.forEach(function(e){if(!vis(e)||e.disabled&&0)return;var r=e.getBoundingClientRect();var lab=/^(checkbox|radio)$/.test(e.type)?e.closest('label'):null;var rr=lab?lab.getBoundingClientRect():r;
 out.controls.push({s:sel(e),t:(e.getAttribute('aria-label')||e.textContent||e.type||'').trim().slice(0,30),w:+r.width.toFixed(1),h:+r.height.toFixed(1),lw:+rr.width.toFixed(1),lh:+rr.height.toFixed(1),inLabel:!!lab,dis:!!e.disabled,sec:(e.closest('section,[data-section]')||{}).id||''});});
var seen=new Set();var w=document.createTreeWalker(P,NodeFilter.SHOW_TEXT);var n;
while(n=w.nextNode()){var t=n.nodeValue.trim();if(!t)continue;var e=n.parentElement;if(!e||!vis(e)||e.closest('[hidden]'))continue;var key=e;if(seen.has(key))continue;seen.add(key);
 var cs=getComputedStyle(e);var fg=parse(cs.color);var o=bgOf(e);var op=1,m=e;while(m&&m!==document.body){op*=parseFloat(getComputedStyle(m).opacity);m=m.parentElement;}
 var fgc=over({r:fg.r,g:fg.g,b:fg.b,a:fg.a*op},o.b);var fs=parseFloat(cs.fontSize);var bold=parseInt(cs.fontWeight)>=700;var large=fs>=24||(fs>=18.66&&bold);
 var rt=ratio(fgc,o.b);var dis=!!e.closest(':disabled,[disabled],[aria-disabled=true]');
 out.texts.push({s:sel(e),t:t.slice(0,28),fs:fs,ratio:+rt.toFixed(2),need:large?3:4.5,grad:o.grad,op:+op.toFixed(2),dis:dis});}
[].slice.call(P.querySelectorAll('*')).forEach(function(e){if(!vis(e))return;var r=e.getBoundingClientRect();if(r.right>innerWidth+1||r.left<-1)out.overflow.push({s:sel(e),l:Math.round(r.left),r:Math.round(r.right)});});
out.overflow=out.overflow.slice(0,15);
return out;
})()`;
const h=await launch({port:18461,viewport:{width:393,height:695},touch:true});
const {page}=h;
const report={};const failures=[];const check=(c,m)=>{if(!c)failures.push(m);};
try{
 await page.waitForFunction(()=>window.__plcBooted===true&&Boolean(window.plcShell),null,{timeout:20000});
 for(const width of [393,320]){
  await page.setViewportSize({width,height:695});
  for(const theme of ['light','dark']){
  await page.evaluate(t=>document.documentElement.setAttribute('data-theme',t),theme);
  for(const section of ['models','general']){
   await page.evaluate(s=>window.plcShell.openSettings(s),section);
   await page.waitForTimeout(500);
   const m=await page.evaluate(MEASURE);
   assert(m.open,'settings are open ('+theme+'/'+section+')');
   const tag=width+'/'+theme+'/'+section;
   report[tag]=m;
   const small=m.controls.filter(c=>{const w=c.inLabel?c.lw:c.w,hh=c.inLabel?c.lh:c.h;return w<23.5||hh<23.5;});
   check(small.length===0,tag+': controls under 24 px: '+JSON.stringify(small));
   const low=m.texts.filter(t=>!t.dis&&!t.grad&&t.ratio<t.need);
   check(low.length===0,tag+': texts under their contrast: '+JSON.stringify(low));
   check(m.overflow.length===0&&m.pageScrollW<=m.pageClientW+1,tag+': nothing runs off the side: '+JSON.stringify(m.overflow));
  }
  }
 }
 assert(failures.length===0,failures.join('\n'));
 console.log('settings-models-phone e2e: ok');
}catch(e){console.error(e);process.exitCode=1;}
finally{if(process.env.PLC_REPORT)writeFileSync(process.env.PLC_REPORT,JSON.stringify(report,null,1));await h.close();}
