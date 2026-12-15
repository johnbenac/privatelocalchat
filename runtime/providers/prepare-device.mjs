// Getting an on-device model ready, with no screen of its own: choose a model for this device, download it (resumable, kept across reloads and tabs),
// load it, and say what is happening as data. Three parts, one module, each injected, nothing global that a caller cannot replace:
//   progressOf(hostState, recoveryState)   -> the progress record (phase, bytes, ETA ...), plain data
//   createPreparer({host, recovery, ...})  -> choice(), info(), ensureReady({signal,onProgress}), switchTier(tier)
//   createDownloadRecovery({host, storage, intentKey, tiers, lockName, ...}) -> a durable download request: start, resume, wake, synchronize, cancel, state
//   shouldAutoLoad(...)                    -> whether a downloaded model should load by itself
// It carries no user-facing words except the error messages named in docs/PREPARE-DEVICE.md. The consumer supplies the storage key of its pending
// request, the list of references it may download, the name of the lock that keeps two tabs from downloading at once, and a storage: there are no defaults for these.
import { pickTier } from "./auto-tier.mjs";
import { isKind, isFileSetKind, chooseRef } from "./device-policy.mjs";
import { retryableDownload } from "./download-retry.mjs";

/** The default message of the "unsupported" error; a consumer that is not a chat can pass its own `unsupportedMessage`. */
export const UNSUPPORTED_MESSAGE = "On-device chat is not available in this browser.";
/** The same message for the other kinds (a consumer may still pass its own `unsupportedMessage`). */
export const UNSUPPORTED_BY_KIND = Object.freeze({ speech: "On-device speech is not available in this browser.", image: "On-device images are not available in this browser.", embedding: "On-device search is not available in this browser." });

// Get an on-device model ready for a message: choose a model, download it if needed, load it, and report progress as it goes.
// The person never has to know the steps. Built on the model host and the download recovery, which do the real work.

/** Why a retry is happening, as a stable code and the failure message: the recovery says `null`, `'stalled'` or `'repeated: <message>'`; a screen reads `reason` (null | 'stalled' | 'repeated') and `detail` (the message for 'repeated', else null). */
const REPEATED = "repeated: ";
function retryReason(r) {
  const text = typeof r.reason === "string" ? r.reason : "";
  return text.startsWith(REPEATED) ? { reason: "repeated", detail: text.slice(REPEATED.length) } : { reason: null, detail: null };
}

function downloadFailed(s, r, kind = s.kind) {
  return r.phase === "download-failed" && r.kind === kind && r.tier === s.selection.tier;
}

/** What is happening right now, in terms a progress display can show. s: model-host state, r: download-recovery state. */
export function progressOf(s, r = {}) {
  const tier = s.selection.tier, item = s.tiers[tier], modelName = item?.info?.modelId || "the model";
  const base = { tier, modelName, totalBytes: item?.info?.downloadBytes ?? null, ...(s.kind && s.kind !== "text" ? { kind: s.kind } : {}) };
  if (s.load.state === "ready") return { ...base, phase: "ready", fraction: 1 };
  if (downloadFailed(s, r)) return { ...base, phase: r.phase, code: r.code, reason: r.reason, detail: r.detail, ...(r.failureCode ? { failureCode: r.failureCode } : {}) };
  if (r.phase === "offline") return { ...base, phase: "offline" };
  if (r.phase === "another-tab") return { ...base, phase: "another-tab" };
  if (r.phase === "stalled" || (r.phase === "retrying" && r.reason === "stalled")) return { ...base, phase: "stalled", reason: "stalled", detail: null };
  if (r.phase === "retrying" || s.transfer?.phase === "retry-wait") return { ...base, phase: "retrying", retryInMs: r.retryInMs || s.transfer?.retryDelayMs || 0, ...retryReason(r) };
  if (s.busy === "install" || r.phase === "downloading") {
    const t = s.transfer || {}, total = t.bytesTotal || base.totalBytes || 0, done = Math.min(total, t.bytesDone || 0);
    return { ...base, phase: "download", bytesDone: done, totalBytes: total, fraction: total ? done / total : 0, bytesPerSecond: t.bytesPerSecond ?? null, etaSeconds: t.etaSeconds ?? null };
  }
  if (s.busy === "load" || r.phase === "loading") return { ...base, phase: "load" };
  if (s.busy === "verify" || s.busy === "repair" || r.phase === "checking" || r.phase === "complete") return { ...base, phase: "check" };
  return { ...base, phase: "starting" };
}

export function createPreparer({ host, recovery, getEnv, subscribe, kind = "text", selectedChoice = () => null, userAgent = () => "", maxTouchPoints = () => 0, onChosen = () => {}, unsupportedMessage = kind === "text" ? UNSUPPORTED_MESSAGE : UNSUPPORTED_BY_KIND[kind] }) {
  for (const [name, value] of [["host", host], ["recovery", recovery], ["getEnv", getEnv], ["subscribe", subscribe]]) if (!value) throw new TypeError("createPreparer needs " + name);
  if (!isKind(kind)) throw new TypeError("createPreparer: unknown kind " + String(kind));
  let switching = false;
  const choice = () => {
    const s = host.getState();
    const installed = Object.fromEntries(Object.entries(s.tiers).map(([t, v]) => [t, v.install.ok === true]));
    if (kind === "text") return selectedChoice(s) ?? pickTier({ env: getEnv(), installed, selection: s.selection, userAgent: userAgent(), maxTouchPoints: maxTouchPoints() });
    // the other kinds: a consumer's own choice wins, else this device's policy over the host's references (device-policy.mjs)
    return selectedChoice(s) ?? chooseRef({ kind, refs: Object.keys(s.tiers), installed, selection: s.selection?.tier ?? null, env: getEnv(), userAgent: userAgent(), maxTouchPoints: maxTouchPoints(), peakBytesFor: (tier) => s.tiers[tier]?.info?.memory?.peakBytes ?? null });
  };
  const waitIdle = async () => { for (let i = 0; i < 200 && host.getState().busy; i++) await new Promise((r) => setTimeout(r, 50)); };

  async function start(tier) {
    await waitIdle();
    if (host.getState().selection.tier !== tier) await host.selectTier(tier, { confirmed: true });
    const s = host.getState();
    if (s.tiers[tier].install.ok === true) { if (s.load.state === "unloaded") host.load().catch(() => {}); }
    else if (kind === "text") recovery.start(tier);
    else recovery.start(tier, { kind });
  }

  return {
    choice,
    /** Model, size and whether it came from the device class, for "about 5.6 GB, once". */
    info() {
      const c = choice(), s = host.getState(), item = c.tier ? s.tiers[c.tier] : null;
      return { tier: c.tier, reason: c.reason, modelName: item?.info?.modelId ?? null, downloadBytes: item?.info?.downloadBytes ?? null, memoryBytes: item?.info?.memory?.steadyBytes ?? null, installed: item?.install.ok === true, ...(kind === "text" ? {} : { kind, remainingBytes: item?.info?.remainingBytes ?? null, advisory: c.advisory ?? [] }) };
    },
    /** Resolves when a model is loaded and ready to answer. Rejects with a readable error, or AbortError if `signal` fires. */
    async ensureReady({ signal, onProgress } = {}) {
      const c = choice();
      if (!c.tier) throw Object.assign(new Error(unsupportedMessage), { code: "unsupported" });
      if (host.getState().load.state === "ready") { onProgress?.(progressOf(host.getState(), recovery.state)); return; }
      onChosen(c);
      await start(c.tier);
      return new Promise((resolve, reject) => {
        let done = false, timer = null, loadTimer = null, loadInFlight = false, loadAttempts = 0;
        const finish = (fn, value) => { if (done) return; done = true; unsubscribe(); clearInterval(timer); clearTimeout(loadTimer); signal?.removeEventListener("abort", onAbort); fn(value); };
        const onAbort = () => finish(reject, Object.assign(new Error("Stopped."), { name: "AbortError" }));
        // The download recovery loads the model itself once the download completes. These phases are its work: never compete with it.
        const recoveryWorking = (r) => ["pending", "checking", "waiting", "downloading", "complete", "loading", "retrying", "offline", "another-tab"].includes(r.phase);
        const loadNow = () => {
          if (loadInFlight || done) return;
          loadInFlight = true;
          Promise.resolve().then(async () => {
            if (host.getState().host?.state !== "running") await host.restartHost?.();
            await host.load();
          }).catch(() => { /* the next check sees the state and decides */ }).finally(() => { loadInFlight = false; });
        };
        const check = () => {
          const s = host.getState(), r = recovery.state;
          if (s.load.state === "ready") { onProgress?.(progressOf(s, r)); return finish(resolve); }
          if (!switching && downloadFailed(s, r, kind)) {
            onProgress?.(progressOf({ ...s, kind }, r));
            const { code, reason, failureCode } = r;
            const advice = reason === "retry-exhausted" ? "Check your connection and retry the download. Stored files can be reused." : "Check the model source and try again once the problem is fixed.";
            return finish(reject, Object.assign(new Error(r.detail || "The model files could not be downloaded."), { code, reason, advice, ...(failureCode ? { failureCode } : {}) }));
          }
          const failed = s.load.state === "faulted" || r.phase === "load-failed";
          if (failed && !s.busy && !loadInFlight) {
            // A failed load is retried here, a few times with a short pause, before anyone is asked to do anything.
            if (loadAttempts >= 3) return finish(reject, Object.assign(new Error(s.load.lastError?.message || "The model could not be loaded."), { code: "load-failed", advice: s.load.lastError?.advice }));
            if (!loadTimer) { loadAttempts++; loadTimer = setTimeout(() => { loadTimer = null; loadNow(); }, 800 * loadAttempts); }
          }
          if (r.phase === "cancelled" && !switching && !s.busy) return finish(reject, Object.assign(new Error("The download was stopped."), { code: "cancelled" }));
          // downloaded, nothing is working on it and it is not loaded: load it (never while the recovery is about to)
          if (!failed && !s.busy && !recoveryWorking(r) && !r.pending && s.tiers[s.selection.tier].install.ok === true && s.load.state === "unloaded") loadNow();
          onProgress?.(progressOf(s, r));
        };
        const unsubscribe = subscribe(check);
        timer = setInterval(check, 1000);
        if (signal?.aborted) return onAbort();
        signal?.addEventListener("abort", onAbort, { once: true });
        check();
      });
    },
    /** Change the model while a download is running ("use the smaller model"); a pending ensureReady keeps waiting. */
    async switchTier(tier) {
      switching = true;
      try { recovery.cancel(); await waitIdle(); await start(tier); } finally { switching = false; }
    }
  };
}

// A requested download remains pending until inventory proves completion or Cancel.
// By default, recovery does not classify the error. An opted-in kind can bound temporary install retries.
// A transfer that stops moving (a dropped mobile connection that never errors) is aborted and retried; saved files are kept.
export const STALL_MS=120000;
export function createDownloadRecovery({host,storage,intentKey,tiers,lockName,kinds={},online=()=>globalThis.navigator?.onLine!==false,sourceBinding=()=>null,onState=()=>{},beforeLoad=async()=>{},beforeInstall=async()=>true,schedule=setTimeout,unschedule=clearTimeout,lock=globalThis.navigator?.locks,stallMs=STALL_MS,pollMs=5000,connection=fn=>{const t=globalThis;if(typeof t.addEventListener!=='function')return()=>{};t.addEventListener('online',fn);t.addEventListener('offline',fn);return()=>{t.removeEventListener?.('online',fn);t.removeEventListener?.('offline',fn);};},now=()=>Date.now(),poll=(fn,ms)=>setInterval(fn,ms),unpoll=clearInterval,visible=()=>!globalThis.document?.hidden,hangMs=15000,newId=()=>globalThis.crypto.randomUUID()}) {
 if(!host)throw new TypeError('createDownloadRecovery needs a host');
 if(!storage||typeof storage.getItem!=='function'||typeof storage.setItem!=='function'||typeof storage.removeItem!=='function')throw new TypeError('createDownloadRecovery needs a storage with getItem, setItem and removeItem (there is no default)');
 if(typeof intentKey!=='string'||!intentKey)throw new TypeError('createDownloadRecovery needs an intentKey (the storage key of the pending download request)');
 if(!Array.isArray(tiers)||!tiers.length||tiers.some(t=>typeof t!=='string'))throw new TypeError('createDownloadRecovery needs tiers: the list of model references this consumer may download');
 if(lock?.request&&(typeof lockName!=='string'||!lockName))throw new TypeError('createDownloadRecovery needs a lockName when a lock is used (pass lock:null to run without one)');
 // Other kinds of model (speech, image, embedding): `kinds` maps a kind to its own host and the references it may download. The text kind is `host` and `tiers`, as ever.
 if(!kinds||typeof kinds!=='object'||Array.isArray(kinds))throw new TypeError('createDownloadRecovery: kinds is an object of kind -> {host, tiers}');
 const retryByKind=new Map();
 for(const [k,v] of Object.entries(kinds)){
  if(!isFileSetKind(k))throw new TypeError('createDownloadRecovery: kinds has "'+k+'": use speech, image or embedding, or language (text is host and tiers)');
  if(!v?.host||!Array.isArray(v.tiers)||!v.tiers.length||v.tiers.some(t=>typeof t!=='string'))throw new TypeError('createDownloadRecovery: kinds.'+k+' needs a host and a list of references');
  if(v.installRetry===undefined)continue;
  const maxRetries=v.installRetry?.maxRetries;
  if(!Number.isSafeInteger(maxRetries)||maxRetries<0)throw new TypeError('createDownloadRecovery: kinds.'+k+'.installRetry.maxRetries must be a non-negative safe integer');
  retryByKind.set(k,maxRetries);
 }
 const installRetries=request=>Number.isSafeInteger(request?.installRetries)&&request.installRetries>0?request.installRetries:0;
 const KEY=intentKey,kindOf=saved=>saved?.kind===undefined?'text':saved.kind;
 const configured=kind=>typeof kind==='string'&&Object.hasOwn(kinds,kind); // own keys only: "constructor" or "toString" is not a kind
 const hostOf=kind=>kind==='text'?host:configured(kind)?kinds[kind].host:undefined;
 const known=(tier,kind='text')=>kind==='text'?tiers.includes(tier):configured(kind)&&kinds[kind].tiers.includes(tier);
 const valid=saved=>saved?.version===1&&typeof saved.id==='string'&&(saved.kind===undefined||configured(saved.kind))&&known(saved.tier,kindOf(saved));
 let intent=null,timer=null,running=false,failures=0,ready=false,lastMessage='',sameCount=0;
 try{const saved=JSON.parse(storage.getItem(KEY)||'null');if(valid(saved))intent=saved;}catch{}
 let remembered=!!intent;
 let finishing=null; // the request that has just completed: its kind stays on the states of its last phases (complete, loading, ready, load-failed)
 const kindField=()=>{const k=intent??finishing;return k&&kindOf(k)!=='text'?{kind:kindOf(k)}:{};};
 function persist(value){try{if(value)storage.setItem(KEY,JSON.stringify(value));else storage.removeItem(KEY);remembered=value?JSON.parse(storage.getItem(KEY)||'null')?.id===value.id:storage.getItem(KEY)===null;return remembered;}catch{remembered=false;return false;}}
 let status={pending:!!intent,tier:intent?.tier,...kindField(),phase:intent?'pending':'idle',retryInMs:0,remembered,reason:null};
 const publish=(phase,retryInMs=0,reason=null,fields={})=>{status={pending:!!intent,tier:intent?.tier,...kindField(),phase,retryInMs,remembered,reason,...fields};onState({...status});};
 const clearTimer=()=>{if(timer!==null)unschedule(timer);timer=null;};
 function synchronize(){
  if(!remembered)return;
  try{
   const saved=JSON.parse(storage.getItem(KEY)||'null');
   if(saved?.id===intent?.id){
    if(intent&&retryByKind.has(kindOf(intent))&&valid(saved)&&installRetries(saved)>installRetries(intent))intent={...intent,installRetries:installRetries(saved)};
    return;
   }
   hostOf(kindOf(intent))?.cancelTransfer();clearTimer();finishing=null;
   intent=valid(saved)?saved:null;
   remembered=!!intent;publish(intent?'pending':'cancelled');
  }catch{} // Keep the in-memory request when the browser cannot read storage.
 }
 function later(ms){clearTimer();if(intent&&ready)timer=schedule(()=>{timer=null;void pump();},ms);}
 // Watch an install: if bytes and files stop advancing while the app is visible and online, abort it so it resumes from the saved files.
 async function installWatched(host,tier){
  const key=()=>{const t=host.getState().transfer;return t?[t.phase,t.bytesDone,t.filesDone].join(':'):'none';};
  let last=key(),lastAt=now(),stalled=false,hang=null;
  // While the transfer is in flight the person is told at once that the connection dropped (online() false), and told again
  // that it is downloading when the connection returns. The transfer is never cancelled or restarted for this: it resumes by
  // itself. online() true or unknown claims nothing (the stall rule below still covers a connection that only looks up).
  let offlineShown=false,over=false;
  const link=()=>{
   if(over||stalled)return;
   const up=online();
   if(!up&&!offlineShown){offlineShown=true;publish('offline');}
   else if(up&&offlineShown){offlineShown=false;publish('downloading');}
  };
  const watch=poll(()=>{
   link();
   if(!visible()||!online()){lastAt=now();return;}
   const k=key();if(k!==last){last=k;lastAt=now();return;}
   const t=host.getState().transfer,allowed=t?.phase==='retry-wait'?stallMs*3:t?.phase==='hash'?stallMs*2:stallMs;
   if(!stalled&&now()-lastAt>=allowed){
    stalled=true;publish('stalled');host.cancelTransfer();
    // an abort that is itself stuck means the worker is wedged: replace it
    hang=schedule(()=>{void host.restartHost?.();},hangMs);
   }
  },Math.min(pollMs,1000));
  const unlisten=connection(link);
  try{await host.install(tier);}
  catch(e){if(stalled)throw Object.assign(Error('The download stalled'),{stalled:true});throw e;}
  finally{over=true;unpoll(watch);try{unlisten?.();}catch{}if(hang!==null)unschedule(hang);}
 }
 async function attempt(){
  synchronize();
  const requested=intent;if(!requested)return;
  const current=()=>intent?.id===requested.id;
  const maxRetries=retryByKind.get(kindOf(requested));
  const handleInstallFailure=error=>{
   synchronize();
   if(!current())return;
   const temporary=error?.stalled===true||error?.code==='truncated'||retryableDownload(error);
   const retries=installRetries(intent);
   if(temporary&&retries<maxRetries){
    intent={...intent,installRetries:retries+1};persist(intent);
    const delay=Math.min(60000,1000*2**Math.min(retries,6));
    publish('retrying',delay,error?.stalled?'stalled':null);later(delay);return;
   }
   clearTimer();persist(null);finishing=requested;intent=null;
   const failureCode=typeof error?.code==='string'&&/^[a-z][a-z0-9_.-]{0,79}$/i.test(error.code)?error.code:null;
   publish('download-failed',0,temporary?'retry-exhausted':'nonretryable',{
    tier:requested.tier,code:'download-failed',detail:String(error?.message||'The model files could not be downloaded.'),
    ...(failureCode?{failureCode}:{}),
   });
  };
  const sourceStillSelected=()=>{
   if((requested.sourceBinding??null)===sourceBinding())return true;
   persist(null);intent=null;failures=0;
   publish('source-changed',0,'The model source changed. Start a new download to use the selected source.');
   return false;
  };
  persist(requested);
  const host=hostOf(kindOf(requested));
  let s=host.getState();
  if(s.busy){publish('waiting');later(1000);return;}
  publish('checking');
  try{
   if(s.host.state!=='running')await host.restartHost();
   if(!current())return;
   if(host.getState().selection.tier!==requested.tier)await host.selectTier(requested.tier,{confirmed:true});
   if(!current())return;
   await host.inspect(requested.tier);
   if(!current())return;
   if(!host.getState().tiers[requested.tier].install.ok){
    if(!sourceStillSelected())return;
    if(!online()){publish('offline');later(5000);return;}
    if(!await beforeInstall(requested)){if(current()){clearTimer();persist(null);intent=null;failures=0;host.cancelTransfer();publish('cancelled');}return;} // the person may decline (the model-source notice)
    if(!current()||!sourceStillSelected())return;
    publish('downloading');
    if(maxRetries===undefined)await installWatched(host,requested.tier);
    else {
     try {
      await installWatched(host,requested.tier);
      if(current()&&!host.getState().tiers[requested.tier].install.ok)throw Error('Download is still incomplete');
     }catch(error){handleInstallFailure(error);return;}
    }
   }
   if(!current())return;
   if(!host.getState().tiers[requested.tier].install.ok)throw Error('Download is still incomplete');
   // Clear durable download intent BEFORE native loading. A load crash must not
   // reconstruct the model repeatedly on subsequent page starts.
   await beforeLoad();
   if(!current())return;
   const cleared=persist(null);finishing=requested;intent=null;failures=0;sameCount=0;lastMessage='';publish('complete');
   if(cleared&&requested.autoLoad!==false){publish('loading');try{await host.load();publish('ready');}catch{publish('load-failed');}}
  }catch(error){
   if(!current())return;
   if(error?.stalled){failures=0;publish('retrying',0,'stalled');later(500);return;}
   // Even quota, worker, network and unrecognized failures keep the user's intent.
   // Backoff prevents a tight loop while storage or connectivity is unavailable.
   failures++;const delay=Math.min(60000,1000*2**Math.min(failures-1,6));
   // The same failure again and again (the browser refusing to save more, usually) is said out loud instead of retried in silence; the retries still go on.
   const message=String(error?.message||error||'');sameCount=message&&message===lastMessage?sameCount+1:1;lastMessage=message;
   publish('retrying',delay,sameCount>=3?'repeated: '+message:null);later(delay);
  }
 }
 async function pump(){
  if(!ready||!intent||running)return;
  running=true;
  try{
   if(lock?.request)await lock.request(lockName,{ifAvailable:true},async owned=>{if(owned)await attempt();else{publish('another-tab');later(2000);}});
   else await attempt();
  }catch{failures++;const delay=Math.min(60000,1000*2**Math.min(failures-1,6));publish('retrying',delay);later(delay);
  }finally{running=false;if(intent&&timer===null)later(1000);}
 }
 return {
  get state(){return {...status};},
  start(tier,options){
   const kind=options?.kind??'text';
   if(!known(tier,kind))throw Error('Unknown model tier');
   const binding=sourceBinding();
   if(intent?.tier===tier&&kindOf(intent)===kind&&(intent.sourceBinding??null)===binding){persist(intent);failures=0;later(0);return;}
   intent={version:1,id:newId(),tier,...(kind==='text'?{}:{kind}),autoLoad:true,...(binding===null?{}:{sourceBinding:binding})};persist(intent);failures=0;publish('pending');later(0);
  },
  resume(){ready=true;publish(intent?'pending':'idle');later(0);},
  wake(){if(intent){failures=0;later(0);}},
  synchronize(){synchronize();later(0);},
  cancel(){const h=hostOf(kindOf(intent));clearTimer();persist(null);finishing=null;intent=null;failures=0;h.cancelTransfer();publish('cancelled');}
 };
}

// When should a downloaded model load by itself? At start-up and when on-device chat is chosen, as long as nothing is in the
// way. Never twice in a row after a failure, and never straight after the person chose to free memory.
export function shouldAutoLoad({ mode, alreadyTried, userFreed, supported, busy, generating, installed, loadState, downloadPending }) {
  if (mode !== 'local' || alreadyTried || userFreed) return false;
  if (!supported || busy || generating || downloadPending) return false;
  return installed === true && loadState === 'unloaded';
}
