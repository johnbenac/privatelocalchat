// Probe: does an abort reach a running wllama prefill, or does the next request wait behind it?
// Usage: E2E_PORT_OFFSET=11 nice -n 15 node tests/e2e/wllama-cancel-probe.mjs nano   (NOBUILD=1 reuses dist/)
// Result 2026-12-05 (nano, ~1300-token prompt, host load ~100): docs in the card 1978 note.
import {launch} from './harness.mjs';
const tier=process.argv[2]||'nano';
const h=await launch({port:18431,serviceWorkers:'allow',build:process.env.NOBUILD?false:true});
const out=[];const say=m=>console.error(new Date().toISOString().slice(11,19),m);
try{
 const {page}=h;
 page.setDefaultTimeout(1800000);
 await page.waitForFunction(()=>window.localModels?.state?.device&&window.localModels.supported!==undefined,null,{timeout:300000});
 say('app up');await page.evaluate(()=>window.localModels.setMode('local'));
 await page.evaluate(t=>window.localModels.switchTier(t),tier);
 say('switched');await page.evaluate(()=>window.addEventListener('download-recovery',e=>console.log('REC '+JSON.stringify(e.detail).slice(0,200))));const poll=setInterval(async()=>{try{say('state '+JSON.stringify(await page.evaluate(()=>{const t=window.localModels.state;return {v:window.localModels.view?.status,tr:window.localModels.state.transfer,bz:window.localModels.state.busy,host:t.host,sel:t.selection,mode:t.mode,load:t.load.state}})).slice(0,500));}catch(e){say('poll '+e.message.slice(0,80))}},15000);page.on('console',m=>say('console '+m.text().slice(0,150)));await page.evaluate(()=>window.localModels.download());say('download requested');await page.getByRole('button',{name:'Download',exact:true}).click({timeout:60000});say('net '+JSON.stringify(await page.evaluate(async()=>{try{const r=await fetch('https://cdn.aiofourown.com/models/SmolLM2-135M-Instruct-Q4_K_M/09816acd5d99df7be770d85ea30822623dab342c/SmolLM2-135M-Instruct-Q4_K_M.gguf',{headers:{range:'bytes=0-99'}});return [navigator.onLine,r.status,window.plcApp?.offline?.connection?.state]}catch(e){return [navigator.onLine,String(e),window.plcApp?.offline?.connection?.state]}})));await page.waitForFunction(()=>window.localModels.state.tiers.nano.install.ok===true,null,{timeout:1500000});say('installed');await page.evaluate(()=>window.localModels.ensureReady());say('ready');
 const res=await page.evaluate(async()=>{
  const lm=window.localModels,log=[];
  const filler=Array.from({length:Number(window.__N||60)},(_,i)=>`Item ${i}: the quick brown fox number ${i} jumps over the lazy dog.`).join(' ');
  const mk=tag=>[{role:'user',content:'Run '+tag+'. '+filler+'\n\nNow count from 1 to 300, one number per line.'}];
  const longMsg=mk('A'+Math.random());
  const shortMsg=[{role:'user',content:'Say hi.'}];
  const run=(msgs,abortAfterMs)=>{
   const t0=performance.now();let first=null;const ac=new AbortController();
   const p=lm.generate(msgs,{signal:ac.signal,onToken:()=>{if(first===null)first=performance.now()-t0;}}).then(()=>({end:performance.now()-t0,first,err:null}),e=>({end:performance.now()-t0,first,err:String(e?.name||e)+':'+String(e?.message||'').slice(0,120)}));
   if(abortAfterMs!=null)setTimeout(()=>ac.abort({by:'human',reason:'probe'}),abortAfterMs);
   return {p,t0,ac};
  };
  const s0=await run(shortMsg).p; log.push(['short alone',s0]);
  const l0=await run(longMsg).p; log.push(['long alone (prefill=first)',l0]);
  const prefill=l0.first;
  const results={prefill};
  for(const frac of [0.1,0.6]){
   const abortAt=Math.max(500,prefill*frac);
   const L=run(mk('B'+Math.random()),abortAt);
   await new Promise(r=>setTimeout(r,abortAt+20));
   const tAbort=performance.now();
   const S=run(shortMsg);
   const [lr,sr]=await Promise.all([L.p,S.p]);
   log.push(['cancelled long at '+Math.round(abortAt),lr]);
   log.push(['short after cancel (since abort)',{...sr,firstSinceAbort:S.t0+sr.first-tAbort,endSinceAbort:S.t0+sr.end-tAbort}]);
  }
  return {log,results};
 });
 console.log(JSON.stringify(res,null,1));
}catch(e){console.error(e);process.exitCode=1;}
finally{await h.close();}
