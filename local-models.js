import {createDownloadRecovery,createPreparer,shouldAutoLoad} from './runtime/providers/prepare-device.mjs';
import {explainGpu} from './runtime/gpu-help.mjs';
import {isStorageLimit,STORAGE_LIMIT_LINE} from './chat/models/models-view.mjs';
import {cpuBackendSupport,gpuRunsLight} from './runtime/providers/auto-tier.mjs';
import {createOfflineStatusProbe} from './runtime/offline-status.mjs';
import {legacyCatalog} from './runtime/providers/catalog.mjs';
import {createCatalog} from './runtime/providers/catalog-core.mjs';
import {catalogWithPrivateGguf,preparePrivateGguf,privateGgufCatalogOptions,readPrivateGguf,exportPrivateGgufProfile,importPrivateGgufProfile} from './chat/models/private-model-profile.mjs';
import {createModelHost} from './runtime/providers/model-host.mjs';
import {withDeriveEntry} from './chat/models/discovered-catalog.mjs';
import {gatherEnv} from './runtime/providers/capability-probe.mjs';
import {bootVault,app,appLocal,appSession,createWriteMode} from './chat/vault/vault-store.mjs';
import {PERSONAL_SOURCE_KEY,localModelSource,readPersonalSources,runtimeSources,savePersonalSourceEdit} from './chat/models/personal-sources.mjs';
import {validateProfile} from './vendor/resource-profiles-validator/contracts/resource-profiles/0.1.0-draft.7/validate.mjs';
import {ownerGgufManifest} from './chat/models/private-model-profile.mjs';
import {ownerModelInstallOptions} from './chat/models/owner-model-install.mjs';
import {ownerModelTermsKey} from './chat/models/owner-model-terms.mjs';
import {probeModelSource} from './chat/models/source-probe.mjs';
import {sourcePosture} from './chat/models/source-posture.mjs';
import {ensureSourceNotice} from './chat/models/source-notice.mjs';
import {createPromptCachePolicy} from './chat/models/prompt-cache.mjs';
import {chooseStartingTier,probeServedTiers} from './chat/models/starting-model.mjs';
import {createFileTurns} from './chat/models/file-turns.mjs';
import {savableModel,saveModelFile,tierForSelection} from './chat/models/model-file-export.mjs';

// If the person has an encrypted vault, nothing below may read a saved setting until it is unlocked (the page's own script waits for the same answer).
await bootVault();

const $ = id => document.getElementById(id);
// Where the model files come from is the configured model source (runtime/providers/app-config.mjs, docs/APP-CONFIG.md); the catalog reads it, so there is nothing to pass here.
const posture = sourcePosture(window.SITE_CONFIG?.modelSourcePosture, window.APP_CONFIG?.modelSources);
let ownerSourceBinding = null;
function sourceCredential(endpoint) {
  const source = readPersonalSources(appLocal).find((entry) => entry.credential && entry.base === endpoint);
  if (ownerSourceBinding?.endpoint === endpoint &&
      (source?.id !== ownerSourceBinding.sourceId || app.epoch !== ownerSourceBinding.epoch)) {
    return {refused:true};
  }
  const token = source && app.modelSourceToken(endpoint, source.id);
  return token ? {headers:{Authorization:`Bearer ${token}`}} : {refused:true};
}
const privateKey = 'plc.privateGguf.v1';
const ownerKey = 'plc.privateGguf.v2';
const privateRuntime = async () => {
  const response = await fetch(new URL('./runtime/private-gguf-runtime.json',import.meta.url));
  if (!response.ok) throw new Error('The pinned model runtime description is unavailable.');
  return response.json();
};
function readOwnerRegistration(storage) {
  const raw = storage.getItem(ownerKey);
  return raw === "null" ? null : raw;
}
async function readRegisteredModel(raw) {
  const saved = JSON.parse(raw ?? "null");
  if (saved?.ownerAcceptance) {
    const manifest = ownerGgufManifest(saved.descriptor,{runtime:await privateRuntime(),validateProfile});
    if (saved.ownerAcceptance !== await ownerModelTermsKey(manifest.descriptor)) {
      throw new Error('The saved owner model acknowledgement does not match its terms.');
    }
    return {...manifest, ownerAcceptance:saved.ownerAcceptance};
  }
  return readPrivateGguf(raw);
}
let privateManifest = null, privateModelIssue = null;
let modelCatalog = withDeriveEntry(legacyCatalog());
try {
  const saved = await readRegisteredModel(readOwnerRegistration(appLocal) ?? appLocal.getItem(privateKey));
  if (saved) {
    modelCatalog = catalogWithPrivateGguf(modelCatalog,saved,{runtime:await privateRuntime(),origin:location.origin});
    privateManifest = saved;
  }
} catch (error) {
  privateModelIssue = error.message;
}
const privateTier = privateManifest ? modelCatalog.order.at(-1) : null;
const isPrivateTier = tier => privateTier !== null && tier === privateTier;
// The starting model may be computed from what is present (settleStartingModel below). That is not the person's choice, so while it is applied nothing is written to the choice's key.
let computingStart = false, computedStart = null;
const modelSettings = {getItem:key=>appLocal.getItem(key), removeItem:key=>appLocal.removeItem(key),
 setItem:(key,value)=>{if(computingStart&&key===modelCatalog.settingsKey)return;return appLocal.setItem(key,value);}};
const host = createModelHost({catalog:modelCatalog, settings:modelSettings, posture, fallback:false,
 workerUrl:new URL('./runtime/transcription/plc-model-host.worker.mjs',import.meta.url).href, credentials:({endpoint})=>sourceCredential(endpoint)});
let localTranscription;
async function transcription() {
 const { createLocalTranscription } = await import('./runtime/transcription/local-transcription.mjs');
 return localTranscription ||= createLocalTranscription({
   async provider() { await initFinished; return host.provider(); },
   memoryManager: () => window.plcMemoryReady?.(),
 });
}

async function withPrivateModelWrite(run) {
  await initFinished;
  if (!navigator.locks?.request) throw new Error('This browser cannot safely register a private model.');
  const epoch = app.epoch;
  return fileTurns.forPerson(() => navigator.locks.request(privateKey, async () => {
    const check = () => {
      if (app.epoch !== epoch) throw new Error('The vault changed. Try again.');
      if (activeGeneration || host.getState().busy || downloadRecovery.state.pending) throw new Error('Finish the current model operation first.');
      if (app.active && !app.exclusive) throw new Error('Open the vault in its writable tab.');
    };
    check();
    const currentKey = readOwnerRegistration(appLocal) === null ? privateKey : ownerKey;
    const expected = appLocal.getItem(currentKey);
    const write = async (manifest, key = currentKey) => {
      check();
      const next = JSON.stringify(manifest);
      const prior = key === currentKey ? expected : appLocal.getItem(key);
      if (app.active) {
        const mode = createWriteMode(app,{feature:'private-model'});
        const receipt = await mode.putKV(key,prior,next,{operationId:crypto.randomUUID()});
        if (receipt.status !== 'committed' || !mode.isCurrent()) throw new Error('The private model change could not be confirmed.');
        app.adopt([key]);
      } else {
        appLocal.setItem(key,next);
      }
      if (appLocal.getItem(key) !== next) throw new Error('The private model change could not be saved.');
    };
    return run({expected, check, write});
  }));
}

async function importPrivateModel(file, descriptorFile) {
  return withPrivateModelWrite(async ({expected,check,write}) => {
    if (!env?.opfs || !cpuOk('light')) throw new Error('Private GGUF import needs desktop CPU/WASM and browser file storage.');
    const existing = await readRegisteredModel(expected);
    if (existing?.ownerAcceptance) throw new Error("Remove the owner model before importing a private file.");
    const runtime = await privateRuntime();
    if (descriptorFile && descriptorFile.size > 16384) throw new Error('The private model descriptor is too large.');
    const {manifest,source} = descriptorFile
      ? await importPrivateGgufProfile(JSON.parse(await descriptorFile.text()),file,{runtime})
      : await preparePrivateGguf(file,{runtime});
    if (descriptorFile && existing && existing.descriptor.resource.id !== manifest.descriptor.resource.id) {
      throw new Error('Remove the registered private model before importing a different model identity.');
    }
    if (existing && manifest.descriptor.artifacts[0].sha256 !== existing.descriptor.artifacts[0].sha256) {
      throw new Error('This file has a different checksum. Remove the registered private model before importing another.');
    }
    check();
    const catalogue = createCatalog(privateGgufCatalogOptions(existing??manifest,{runtime,origin:location.origin}));
    const {sources} = catalogue.resolveSources();
    const files = catalogue.tierFiles(catalogue.defaultTier,sources);
    const result = await host.provider().storage('wllama','install',{
      files, runtimeDir:new URL('./runtime/providers/vendor/wllama/v1q/',import.meta.url).href,
      verifyHash:true, deep:true, sourceList:[source], fallback:false,
    });
    if (!result.ok) throw new Error('The private model could not be verified and saved.');
    await write(existing??manifest);
  });
}

async function inspectOwnerModel(file) {
  if (!file || file.size > 16384) throw new Error('Select an owner model descriptor of at most 16 KiB.');
  const descriptor = JSON.parse(await file.text());
  const manifest = ownerGgufManifest(descriptor,{runtime:await privateRuntime(),validateProfile});
  return {manifest, termsKey:await ownerModelTermsKey(manifest.descriptor)};
}

async function installOwnerModel(file, {sourceId, endpoint, route, acceptedTerms}) {
  return withPrivateModelWrite(async ({expected,check,write}) => {
    if (!env?.opfs || !cpuOk('light')) throw new Error('Owner GGUF installation needs desktop CPU/WASM and browser file storage.');
    if (await readRegisteredModel(expected)) throw new Error('Remove the registered model before adding an owner model.');
    const {manifest} = await inspectOwnerModel(file);
    const selectedSource = () => readPersonalSources(appLocal).find(entry =>
      entry.id === sourceId && entry.base === endpoint && entry.credential);
    const source = selectedSource();
    if (!source) throw new Error('The selected owner source changed. Review and accept the terms again.');
    const options = await ownerModelInstallOptions(manifest,{
      source, posture, route, acceptedTerms, runtime:await privateRuntime(), origin:location.origin,
    });
    check();
    if (!selectedSource()) throw new Error('The selected owner source changed. Review and accept the terms again.');
    ownerSourceBinding = {endpoint,sourceId,epoch:app.epoch};
    try {
      const result = await host.provider().storage('wllama','install',options);
      if (!result.ok) throw new Error('The owner model could not be verified and saved.');
    } finally {
      ownerSourceBinding = null;
    }
    await write({...manifest,ownerAcceptance:acceptedTerms},ownerKey);
  });
}

async function removePrivateModel() {
  return withPrivateModelWrite(async ({expected,check,write}) => {
    const registered = await readRegisteredModel(expected);
    if (!privateTier || registered?.descriptor.resource.id !== privateManifest.descriptor.resource.id) {
      throw new Error('The private model registration changed. Reload before removing it.');
    }
    if (isPrivateTier(host.getState().selection.tier)) {
      await host.selectTier(modelCatalog.defaultTier,{confirmed:true});
      check();
    }
    await host.remove(privateTier,{confirmed:true});
    await write(null);
  });
}

async function saveSourceCredential(id, token) {
  token = token.trim();
  if (token.length > 4096 || /[\r\n\0]/.test(token)) throw new Error('Enter a single API token.');
  if (!navigator.locks?.request) throw new Error('The browser cannot securely save this credential.');
  const epoch = app.epoch;
  await navigator.locks.request(PERSONAL_SOURCE_KEY, async () => {
    if (epoch !== app.epoch) throw new Error('The vault changed. Try again.');
    const source = readPersonalSources(appLocal).find((entry) => entry.id === id && entry.credential);
    if (!source) throw new Error('This source no longer uses credentials.');
    await app.saveModelSourceToken(source.base, source.id, token);
  });
}

let selectedFiles = null;

function syncPersonalSources() {
  host.setSources(runtimeSources(readPersonalSources(appLocal)));
}
try { syncPersonalSources(); } catch (error) {
  console.warn("Could not read saved model sources", error.name);
}
window.addEventListener('storage', (event) => {
  if (event.key === PERSONAL_SOURCE_KEY || event.key === null) syncPersonalSources();
});

async function editModelSources(edit) {
  if (edit.kind === 'add' && posture.mode === 'curated' && !posture.approve(edit.source.base)) {
    throw new Error('This site has not approved that source.');
  }
  const epoch = app.epoch;
  const result = await savePersonalSourceEdit({
    storage: appLocal,
    locks: navigator.locks,
    async commit(next) {
      if (app.epoch !== epoch) throw new Error('The vault changed. Try again.');
      if (app.active) {
        const mode = createWriteMode(app, {feature:'model-sources'});
        const expected = appLocal.getItem(PERSONAL_SOURCE_KEY);
        const receipt = await mode.putKV(PERSONAL_SOURCE_KEY, expected, next, {operationId:crypto.randomUUID()});
        if (receipt.status !== 'committed' || !mode.isCurrent()) throw new Error('The source edit could not be verified.');
        app.adopt([PERSONAL_SOURCE_KEY]);
      } else {
        appLocal.setItem(PERSONAL_SOURCE_KEY, next);
      }
      if (appLocal.getItem(PERSONAL_SOURCE_KEY) !== next) throw new Error('The source edit could not be saved.');
    },
  }, edit);
  syncPersonalSources();
  return result;
}
/* DEV_DIAGNOSTICS_START */
window.__plcDebugModelHost=host;
let diagnosticsStarted;
const diagnosticsReady=new Promise(resolve=>{diagnosticsStarted=resolve;});
window.__plcDiagnosticsStarted=diagnosticsStarted;
/* DEV_DIAGNOSTICS_END */
let state, env, downloadRecovery, preparer, activeGeneration = false;
let startSettled=null; // the starting-model checks, which must not find the host busy with another check
// The app's own look at the saved files never refuses what the person pressed.
const fileTurns=createFileTurns({busy:()=>host.getState().busy});
let initDone;const initFinished=new Promise(resolve=>{initDone=resolve;});
const promptCache = createPromptCachePolicy();
const modeKey = 'plc.inferenceMode.v1';
let updatePending = false, quality = null, qualityAvailable = true, offlineAppReady = false, autoLoadTried = false, userFreed = false;
// What the service worker last reported about the saved copy of the app (the offline checklist reads it through window.localModels.offlineApp).
let checkOffline = null; // set when the service worker is available
let offlineApp = { checked: false, supported: 'serviceWorker' in navigator, controlled: false, current: false, bulkSaved: 0, bulkExpected: 0 };
let existingApi = false;
try {existingApi = Boolean(JSON.parse(appSession.getItem('chatConfig') || '{}').endpoint);} catch {}
let mode = existingApi ? 'api' : 'local';
try {mode=appLocal.getItem(modeKey)||mode;} catch(e) {console.warn('Mode storage unavailable:',e.name);}
if (!['local','api'].includes(mode)) mode = 'local';
const gb = n => (n/1e9).toFixed(2)+' GB';
// What the page's own UI (Settings > Models, the pickers) shows is kept here, not in page elements: window.localModels.view.
const V={status:'',statusError:false,waitingForConnection:false,details:'',progress:null,gpuHelp:null,readiness:{downloaded:false,loaded:false,offline:false},setupStep:'',setupHint:'',diagnostics:'',
  can:{download:false,load:false,cancel:false,free:false,repair:false,restart:false,remove:false,reload:false}};
// A control that cannot be used right now is not offered.
const CAN={downloadModel:'download',loadModel:'load',repairModel:'repair',restartModel:'restart',removeModel:'remove',freeMemory:'free'};
const show = (id,on) => {V.can[CAN[id]]=Boolean(on);};
const notify = () => window.dispatchEvent(new Event('local-model-state'));
function showError(error) {
  // the browser would keep no more for this site: say that plainly, not its quota message (chat/models/models-view.mjs)
  V.status = isStorageLimit(error?.message || error) ? STORAGE_LIMIT_LINE : (error?.message || String(error)) + (error?.advice ? ' '+error.advice : ' Try Verify / repair or reload the model.');
  V.statusError = true;
  notify();
}
// A download that moves no bytes may be behind a Wi-Fi with no way out, where the browser still says it is online (iOS keeps navigator.onLine true; a
// real iPhone sat at 'Downloading 0%' for minutes, T2470). After STALL_PROBE_MS without a byte the connection layer is asked to check the app's own origin
// (chat/connection/connection-glue.mjs probe); when that fails it says offline, and the row and status say the download is waiting for the connection.
const STALL_PROBE_MS=8000;
let stallBytes=-1,stallSince=0,stallTimer=null;
function watchStall(s,t){
  // a running download, or one the recovery keeps wanting between tries (a cut network makes each try fail at once, so the host is not busy)
  if(!['install','repair'].includes(s.busy)&&!downloadRecovery?.state?.pending){clearInterval(stallTimer);stallTimer=null;stallBytes=-1;return;}
  // only new bytes count: a retry starts again from the saved files, and between tries there is no transfer at all
  const b=t?.bytesDone||0;if(b>stallBytes){stallBytes=b;stallSince=Date.now();}
  if(!stallTimer)stallTimer=setInterval(()=>{const o=window.plcApp?.offline;if(o&&o.connection?.state!=='offline'&&Date.now()-stallSince>=STALL_PROBE_MS)o.probe?.();},4000);
}
function render(s) {
  state = s;
  if(s.device) env=s.device;
  const tier=s.selection.tier, item=s.tiers[tier], t=s.transfer;
  V.details=gb(item.info.downloadBytes)+' download · '+gb(item.info.memory.steadyBytes)+' estimated working memory. '+(tier==='default'?'Requires a capable GPU; larger memory use.':onCpu(s)?'Smaller model. No usable graphics card was found, so it runs on your processor: it works, but replies are slower.':(tier==='light'?'Smaller model; lower memory use.':item.info.strengths));
  V.statusError=false;
  const modelName='the chat model '+(item.info.modelId||'');
  if(s.busy==='inspect') V.status='Checking the saved files…';
  else if(s.busy) V.status=(t&&(s.busy==='install'||s.busy==='repair')) ? `Downloading ${modelName}: ${gb(t.bytesDone || 0)} of ${gb(t.bytesTotal || item.info.downloadBytes)} downloaded${t.bytesKept ? ' · '+gb(t.bytesKept)+' already saved' : ''}` : s.busy==='load'?`Loading ${modelName} into memory…`:s.busy==='install'?`Downloading ${modelName}…`:s.busy==='repair'?'Repairing the model download…':s.busy==='remove'?'Removing model files…':s.busy+'…';
  else if(s.lastError) showError(s.lastError);
  else if(s.load.state==='ready') V.status='Loaded \u00B7 ready on this device';
  else V.status=item.install.ok?'Downloaded \u00B7 not loaded':'Download a model to use on-device chat.';
  if(s.busy&&t?.phase==='retry-wait') V.status+=` · Retrying download ${t.retryAttempt}/${t.retryLimit} in ${t.retryDelayMs/1000}s. Saved files are kept.`;
  const ready=s.load.state==='ready';
  const supported=isSupported(s);
  renderGpuHelp(s,supported);
  V.progress=t?(t.bytesDone || 0)/Math.max(1,t.bytesTotal || 1):null;
  watchStall(s,t);
  const recovery=downloadRecovery?.state, idle=!s.busy&&!activeGeneration&&!recovery?.pending;
  show('downloadModel',supported&&idle&&item.install.ok!==true);
  show('loadModel',supported&&idle&&item.install.ok===true&&!ready);
  show('repairModel',idle);
  show('restartModel',idle);
  show('removeModel',idle&&(item.install.ok===true||(item.install.bytesPresent||0)>0));
  $('reloadApp').hidden=!(updatePending&&idle);V.can.reload=updatePending&&idle;
  V.can.cancel=['install','repair'].includes(s.busy)||Boolean(recovery?.pending);
  if(recovery?.pending&&!s.busy)V.status+=(recovery.phase==='offline'?' · Download will continue when connected.':' · Download will continue automatically; completed files are kept.');
  // Lost the connection while a download is wanted: say it is waiting (not "Failed to fetch"), as soon as the app knows (the connection layer, not only the stall timeout).
  // a download started offline counts too: it has no saved request yet, and sat at 0% with no word on a real iPhone (T2470)
  const waitingForConnection=(recovery?.pending&&recovery.phase==='offline')||((['install','repair'].includes(s.busy)||recovery?.pending)&&window.plcApp?.offline?.connection?.state==='offline');
  V.waitingForConnection=Boolean(waitingForConnection);
  if(waitingForConnection){V.statusError=false;V.status='Waiting for a connection. The download carries on by itself, and what is saved is kept'+(t?.bytesDone?' ('+gb(t.bytesDone)+' of '+gb(t.bytesTotal||item.info.downloadBytes)+' so far)':'')+'.';}
  if(recovery?.pending&&String(recovery.reason||'').startsWith('repeated:'))V.status+=` · The download keeps failing (${recovery.reason.slice(10)}). The browser may have no room left to save files for this site: free some space, close other tabs, or choose a smaller model. Saved files are kept and it keeps trying.`;
  if(recovery?.phase==='source-changed')V.status+=' · '+recovery.reason;
  if(recovery?.pending&&!recovery.remembered)V.status+=' Keep this page open: the browser could not save the download request yet.';
  qualityAvailable=!(!env?.webgpu.available || (env.deviceMemoryGB !== null && env.deviceMemoryGB < 8) || /iPhone|iPad|iPod|Android/.test(navigator.userAgent));
  V.diagnostics=JSON.stringify({device:env,selection:s.selection,variant:s.variant,storage:s.storage,host:s.host,load:s.load,lastError:s.lastError},null,2);
  renderReadiness(s,supported,ready);
  notify();
}
// Say what is actually wrong with the graphics support, and what to try, instead of one blanket message.
function renderGpuHelp(s,supported) {
  const g=env?explainGpu(env,{tier:s.selection.tier}):null;
  const blocked=Boolean(env&&!supported&&!s.busy&&g&&g.kind!=='ok');
  // with no usable card the model still runs, on the processor: the same help is offered as a way to make it faster
  const slower=Boolean(env&&supported&&onCpu(s)&&!s.busy&&g&&g.kind!=='ok');
  V.gpuHelp=(blocked||slower)?{lead:(slower?'Chat runs on your processor, which is slower. A graphics card would make replies much faster. ':'')+g.headline+(g.detail?' '+g.detail:''),steps:[...g.steps]}:null;
  if(blocked){V.status=g.headline;V.statusError=true;}
}
// Downloaded, loaded and ready-for-offline are different facts; one button always does the next useful step.
function renderReadiness(s,supported,ready) {
  const tier=s.selection.tier, item=s.tiers[tier], downloaded=item.install.ok===true;
  V.readiness={downloaded,loaded:ready,offline:downloaded&&offlineAppReady};
  const step=!downloaded?'download':!ready?'load':'ready', recovery=downloadRecovery?.state;
  V.setupStep=step;
  V.setupHint=step==='download'?'Downloads '+gb(item.info.downloadBytes)+' once. After that, chatting needs no connection.'
    :step==='load'?'Loads the downloaded model into memory (about '+gb(item.info.memory.steadyBytes)+') so it can answer.'
    :downloaded&&offlineAppReady?'Everything needed is saved on this device. You can use it without a connection.':'The model is saved. Reload the app once while online so the app itself is saved for offline use too.';
  show('freeMemory',ready&&!s.busy&&!activeGeneration);
}
// The wllama models run on the graphics card, or on the processor when there is no usable card (slower); the tiny ones can on iPhone and iPad too. The WebLLM model needs the card.
const cpuOk=(tier)=>Boolean(env)&&cpuBackendSupport({env,userAgent:navigator.userAgent,maxTouchPoints:navigator.maxTouchPoints||0,tier}).ok;
const isWllama=t=>isPrivateTier(t)||t==='light'||t==='granite'||t==='mini'||t==='nano';
const isSupported=s=>{const tier=s.selection.tier;return isPrivateTier(tier)?cpuOk('light'):isWllama(tier)?gpuRunsLight(env)||cpuOk(tier):!!env?.webgpu.available;};
const onCpu=s=>isPrivateTier(s.selection.tier)||isWllama(s.selection.tier)&&!gpuRunsLight(env)&&cpuOk(s.selection.tier);
// The model memory manager (runtime/memory-manager.mjs) is created by the page; with "One model at a time" on, using the chat model first unloads the others.
const memoryLease=async(options)=>{try{const m=await window.plcMemoryReady?.();if(m)return await m.acquire('chat-llm',options);}catch{/* the manager is optional */}return {release(){}};};
// A downloaded model loads by itself when the app opens (or when on-device chat is chosen), so chatting just works.
function maybeAutoLoad() {
  if(!state)return;
  const s=host.getState(), item=s.tiers[s.selection.tier];
  if(!shouldAutoLoad({mode,alreadyTried:autoLoadTried,userFreed:userFreed||window.plcOneAtATime===true,supported:isSupported(s),busy:s.busy,generating:activeGeneration,installed:item.install.ok,loadState:s.load.state,downloadPending:Boolean(downloadRecovery?.state?.pending)}))return;
  autoLoadTried=true;
  action(()=>host.load());
}
function applyMode() {
  $('apiSettings').hidden=mode!=='api';
  try {appLocal.setItem(modeKey,mode);} catch(e) {showError(new Error('The browser cannot save settings: '+e.name));}
  if(mode==='local')autoLoadTried=false;
  notify();
  maybeAutoLoad();
}
async function action(fn) {try {await fn();} catch(e) {showError(e);} }
// What this app passes to the shared preparer (model-runtime prepare-device): its own storage key (classified in chat/vault/key-classes.mjs), the six text tiers it may download, and its lock name.
const DOWNLOAD_INTENT_KEY='plc.downloadIntent.v1',DOWNLOAD_TIERS=['light','default','granite','mini','nano'];
downloadRecovery=createDownloadRecovery({host,storage:localStorage,intentKey:DOWNLOAD_INTENT_KEY,tiers:DOWNLOAD_TIERS,lockName:'plc:model-download:v1',
 sourceBinding:()=>readPersonalSources(appLocal)[0]?.id??null,
 beforeInstall:()=>{
  syncPersonalSources();
  return readPersonalSources(appLocal).length ? true : ensureSourceNotice({storage:appLocal,dialogs:window.plcDialogs});
 }, // the model-source notice, once, on a copy that is not our own site
/* DEV_DIAGNOSTICS_START */
 beforeLoad:()=>new Promise(resolve=>{const timeout=setTimeout(resolve,5000);diagnosticsReady.then(()=>{clearTimeout(timeout);resolve();});}),
/* DEV_DIAGNOSTICS_END */
 onState:detail=>{if(state)render(host.getState());
/* DEV_DIAGNOSTICS_START */
 window.dispatchEvent(new CustomEvent('download-recovery',{detail}));
/* DEV_DIAGNOSTICS_END */
 }});
/* DEV_DIAGNOSTICS_START */
window.__plcDebugDownloadControl = action => {
  if (action === 'cancel-download') {
    const cancelled = downloadRecovery.state.pending;
    if (cancelled) downloadRecovery.cancel();
    return {cancelled,recovery:downloadRecovery.state};
  }
  if (action !== 'download' || mode !== 'local' || activeGeneration) throw new Error('Model downloading is unavailable now');
  const current = host.getState();
  if (current.tiers[current.selection.tier].install.ok) return {requested:false,installed:true,recovery:downloadRecovery.state};
  if (current.busy && !downloadRecovery.state.pending) throw new Error('A model operation is already running');
  downloadRecovery.start(current.selection.tier);
  return {requested:true,installed:false,recovery:downloadRecovery.state};
};
/* DEV_DIAGNOSTICS_END */
// Sending a message is enough: choose a model for this device, download it, load it, then answer (see runtime/providers/prepare-device.mjs).
preparer=createPreparer({host,
 selectedChoice:state=>isPrivateTier(state.selection.tier)
  ? {tier:state.tiers[privateTier].install.ok===true?privateTier:null,reason:'user-supplied',backend:'cpu'}
  : null,recovery:downloadRecovery,getEnv:()=>env,subscribe:fn=>{window.addEventListener('local-model-state',fn);return()=>window.removeEventListener('local-model-state',fn);},userAgent:()=>navigator.userAgent,maxTouchPoints:()=>navigator.maxTouchPoints||0});
window.addEventListener('online',()=>downloadRecovery.wake());
window.addEventListener('connection-changed',()=>{if(state)render(host.getState());}); // the connection layer (chat/connection/) says offline or back
window.addEventListener('pageshow',()=>downloadRecovery.synchronize());
window.addEventListener('storage',event=>{if(event.key===DOWNLOAD_INTENT_KEY)downloadRecovery.synchronize();});
// What a reload would interrupt, for the "new version ready" notice in index.html (docs/UPGRADE-BEHAVIOUR.md): it asks before reloading, and keeps an unsent message across the reload.
window.plcUpdateGuard={
  reason(){
    const out=[],input=document.querySelector('#messageInput');
    if(activeGeneration||document.querySelector('#stopGeneration')?.offsetParent)out.push('a reply being written');
    if(downloadRecovery?.state.pending||state?.busy)out.push('a model download or load');
    if(window.plcApp?.voiceBusy?.())out.push('a recording or voice call');
    if(input&&input.value.trim())out.push('a message you have not sent');
    return out;
  },
  prepare(){const input=document.querySelector('#messageInput');try{if(input&&input.value)appSession.setItem('plc.draft',input.value);}catch{/* the reload still works */}}
};
function modelArtifact(state, tier) {
  const info = state?.tiers?.[tier]?.info;
  if (!info) return null;
  const variant = tier === 'default' ? info.quantization : modelCatalog.defaultVariant;
  const files = modelCatalog.tierFiles(tier, undefined, variant);
  return JSON.stringify([info.modelId, info.engine, info.quantization, info.runtime,
    files.map(file => [file.path, file.bytes, file.sha256])]);
}

// What "Save model file" would hand over for one model, or null when it is not offered (chat/models/model-file-export.mjs).
function modelFileOf(tier) {
  const info=host.getState().tiers[tier]?.info;
  if(!info||!modelCatalog.order.includes(tier))return null; // a model from the source's own list keeps its files elsewhere
  return savableModel({tier,info,files:modelCatalog.tierFiles(tier,modelCatalog.resolveSources().sources,host.getState().variant.chosen),own:isPrivateTier(tier)});
}

window.localModels={
  modelFile:modelFileOf,
  async saveModelFile(tier,handOver) {
    const model=modelFileOf(tier);
    if(!model)throw new Error('This model cannot be saved as a file.');
    return saveModelFile(model,{handOver});
  },
  importPrivateModel,
  inspectOwnerModel,
  installOwnerModel,
  async exportPrivateModelProfile() {
    const manifest = await readRegisteredModel(readOwnerRegistration(appLocal) ?? appLocal.getItem(privateKey));
    if (manifest?.ownerAcceptance) return manifest.descriptor;
    if (!manifest) throw new Error('There is no private model registration to export.');
    return exportPrivateGgufProfile(manifest,await privateRuntime());
  },
  removePrivateModel,
  hasPrivateModel:()=>Boolean(privateTier),
  privateModelIssue:()=>privateModelIssue,
  modelSources:()=>readPersonalSources(appLocal),
  selectedSourceFiles:()=>selectedFiles?.files.size ?? 0,
  selectSourceFiles(selection) {
    selectedFiles = selection ? localModelSource(selection) : null;
  },
  async installSourceFiles() {
    await initFinished;
    return fileTurns.forPerson(async () => {
    if (!selectedFiles) throw new Error('Select local model files first.');
    if (host.getState().busy || downloadRecovery.state.pending) throw new Error('Finish or cancel the current model transfer first.');
    // the files say which model they are for: on a fresh device it could not be chosen in the list without starting its download
    // (a WebLLM model's compiled library is served by the app itself, so the selection never holds it)
    const {sources}=modelCatalog.resolveSources(), {selection:{tier:current},variant:{chosen}}=host.getState();
    const candidates=modelCatalog.order.filter(tier=>!isPrivateTier(tier)).map(tier=>({tier,
      files:modelCatalog.tierFiles(tier,sources,chosen).filter(file=>file.scope!=='webllm/wasm').map(file=>({...file,rel:modelCatalog.relFor(tier,file,chosen)}))}));
    const tier=tierForSelection(selectedFiles.files,candidates,current);
    if(tier&&tier!==current){computedStart=null;await host.selectTier(tier,{confirmed:true});}
    host.setSources([selectedFiles]);
    try {
      return await host.install();
    } finally {
      syncPersonalSources();
    }
    });
  },
  editModelSources,
  saveSourceCredential,
  testModelSource:(source)=>probeModelSource(source, { posture, requestCredential:sourceCredential, signal:AbortSignal.timeout(15000) }),
  get downloadRecovery(){return downloadRecovery.state;},
  get mode(){return mode;},
  get ready(){return state?.load.state==='ready';},
  get installed(){return state?.tiers[state.selection.tier].install.ok===true;},
  get state(){return state;},
  get offlineReady(){return offlineAppReady;},
  /** What the service worker reported about the saved app and the model runtime files (see runtime/offline-readiness.mjs). Fires 'offline-status' on the window when it changes. */
  get offlineApp(){return {...offlineApp};},
  /** Ask the service worker to save the model runtime files that are still missing; resolves with what is saved afterwards. */
  saveRuntime(){return new Promise(resolve=>{const worker=navigator.serviceWorker?.controller;if(!worker){resolve(null);return;}const channel=new MessageChannel();const timer=setTimeout(()=>resolve(null),600000);channel.port1.onmessage=event=>{clearTimeout(timer);channel.port1.close();checkOffline?.();resolve(event.data);};worker.postMessage({type:'save-runtime'},[channel.port2]);});},
  get supported(){return state?isSupported(state):undefined;},
  /** Where on-device chat runs: 'gpu' (graphics card) or 'cpu' (processor, slower). */
  get backend(){return state&&isWllama(state.selection.tier)&&onCpu(state)?'cpu':'gpu';},
  get canPrepare(){return env&&state?Boolean(preparer.choice().tier):undefined;},
  prepareInfo(){return preparer.info();},
  artifactFor(tier) { return modelArtifact(host.getState(), tier); },
  async ensureReady(options){await initFinished;userFreed=false;const lease=await memoryLease({signal:options?.signal});try{return await preparer.ensureReady(options);}finally{lease.release();}},
  async prepareBoundModel(binding, signal) {
    await initFinished;
    signal?.throwIfAborted();
    const initial = host.getState();
    const info = initial.tiers[binding.tier]?.info;
    if (!info || info.modelId !== binding.model || !binding.artifact || modelArtifact(initial, binding.tier) !== binding.artifact) {
      throw Object.assign(new Error('The assigned on-device model is unavailable.'), { code: 'local-model-changed' });
    }
    userFreed = false;
    const lease = await memoryLease({ signal });
    try {
      signal?.throwIfAborted();
      if (host.getState().selection.tier !== binding.tier) await preparer.switchTier(binding.tier);
      signal?.throwIfAborted();
      if (preparer.choice().tier !== binding.tier) {
        throw Object.assign(new Error('The assigned on-device model could not be selected.'), { code: 'local-model-changed' });
      }
      await preparer.ensureReady({ signal });
      return lease;
    } catch (error) { lease.release(); throw error; }
  },
  async switchTier(tier){await initFinished;return preparer.switchTier(tier);},
  cancelDownload(){downloadRecovery.cancel();},
  get gpuHelp(){return env&&state?explainGpu(env,{tier:state.selection.tier}):null;},
  /** For the memory manager: is the chat model working right now, and unload it without the "person freed it" flag, so it loads again when it is next used. */
  get generating(){return activeGeneration;},
  get busy(){return activeGeneration||Boolean(state?.busy);},
  async unloadForMemory(){if(activeGeneration)throw new Error('The chat model is writing a reply.');await host.unload();await host.inspect();},
  // ---- the model actions the page's own UI uses (Settings > Models); the legacy buttons call the same functions ----
  get view(){return {...V,readiness:{...V.readiness},can:{...V.can},gpuHelp:V.gpuHelp?{...V.gpuHelp,steps:[...V.gpuHelp.steps]}:null};},
  get selectedTier(){return state?.selection.tier;},
  get qualityAvailable(){return qualityAvailable;},
  setMode(m){if(!['local','api'].includes(m)||m===mode)return;mode=m;applyMode();},
  selectTier(tier){return action(async()=>{
    // choosing the model that was only the computed starting point is still a choice: the host sees no change, so it is saved here
    if(computedStart===tier&&host.getState().selection.tier===tier){computedStart=null;appLocal.setItem(modelCatalog.settingsKey,JSON.stringify({tier,chosenBy:'human',at:Date.now()}));return;}
    computedStart=null;await host.selectTier(tier,{confirmed:true});});},
  download(){return action(()=>{const {tier}=host.getState().selection;if(isPrivateTier(tier))throw new Error('Use local model files to install this private model.');return downloadRecovery.start(tier);});},
  load(){return action(async()=>{const lease=await memoryLease();try{return await host.load();}finally{lease.release();}});},
  restartEngine(){return action(async()=>{await host.restartHost();await host.inspect();});},
  repair(){downloadRecovery.cancel();return action(()=>{if(isPrivateTier(host.getState().selection.tier))throw new Error('Use local model files to restore this private model.');return host.repair();});},
  removeSelected(){downloadRecovery.cancel();return action(()=>host.remove(undefined,{confirmed:true}));},
  persist(){return action(()=>host.requestPersist());},
  async copyDetails(){const text=V.diagnostics;try{await navigator.clipboard.writeText(text);return true;}catch{window.plcDialogs?.copyText('Copy your device details',text);return false;}},
  reloadApp(){$('reloadApp').click();},
  // ---- a language model from the model source's list (chat/models/discovery-controller.mjs): its tier is added to the running host and loaded from the verified file set the page keeps ----
  async addDiscoveredTier(entry){await initFinished;if(host.getState().tiers[entry.key])return {tier:entry.key,existing:true};return host.addTier(entry);},
  async useDiscoveredTier(tier){await initFinished;if(activeGeneration)throw new Error('The chat model is writing a reply.');const lease=await memoryLease();try{computedStart=null;await host.selectTier(tier,{confirmed:true});const loaded=await host.load();if(mode!=='local'){mode='local';applyMode();}return loaded;}finally{lease.release();}},
  async unloadDiscoveredTier(tier){const s=host.getState();if(s.load.tier===tier&&s.load.state!=='unloaded'){if(activeGeneration)throw new Error('The chat model is writing a reply.');await host.unload();await host.inspect();}},
  async freeMemory(){if(activeGeneration)throw new Error('Wait for the reply to finish, or press Stop.');userFreed=true;await host.unload();await host.inspect();},
  /** Check the downloaded files of every model (storage screen, so each can be removed). Tiers are checked one after another. */
  async inspectAll(){await initFinished;for(const tier of [...Object.keys(host.getState().tiers),...Object.keys(host.getState().withheld||{})]){try{await fileTurns.look(()=>host.inspect(tier));}catch{/* recorded in the state */}}return host.getState();},
  /** Check the files of the models not looked at yet on this page: at start only the chosen one is certain to be, and a saved model must not read "Not downloaded" in Settings. */
  async inspectUnchecked(){await initFinished;await startSettled;for(const [tier,{install}] of Object.entries(host.getState().tiers)){if(install.checkedAt)continue;/* the chosen model may be loading by itself, or the person may be bringing files */try{await fileTurns.look(()=>host.inspect(tier));}catch{/* recorded in the state */}}return host.getState();},
  /** Check the files of the models this version no longer offers (so Settings can show a copy still on the device, to remove it). Once per page; a busy manager is tried again by the next call. */
  async inspectWithheld(){await initFinished;for(const tier of Object.keys(host.getState().withheld||{})){try{await fileTurns.look(()=>host.inspect(tier));}catch{/* recorded in the state */}}return host.getState();},
  /** Delete one model's downloaded files (the person confirmed in the page). Unloads it first when it is the loaded one. */
  async removeTier(tier){await initFinished;downloadRecovery.cancel();for(let i=0;i<1200&&host.getState().busy;i++)await new Promise(r=>setTimeout(r,100));/* the engine refuses to delete files while any model is in memory, so memory is freed first (the next message loads it again) */if(host.getState().load.state!=='unloaded'){userFreed=true;await host.unload();}await host.remove(tier,{confirmed:true});return host.getState();},
  async refreshStorage(){await host.refreshStorage();return state?.storage;},
  async requestPersist(){return host.requestPersist();},
  async describeTranscription(){return (await transcription()).describe();},
  /** What speech recognition files are saved on this device (nothing is read or sent). */
  async transcriptionStatus(){return (await transcription()).status();},
  /** The person's own download of the recognition files (Settings > Models > Speech input). */
  async installTranscription(options){
    if (!await ensureSourceNotice({storage:appLocal,dialogs:window.plcDialogs})) throw new DOMException('Download stopped.','AbortError');
    options?.signal?.throwIfAborted();
    return (await transcription()).install(options);
  },
  async removeTranscription(){return (await transcription()).remove();},
  async transcribeRecording(audio, options){
    if (!await ensureSourceNotice({storage:appLocal,dialogs:window.plcDialogs})) throw new DOMException('Transcription stopped.','AbortError');
    options?.signal?.throwIfAborted();
    return (await transcription()).transcribe(audio, options);
  },
  async generate(messages,{signal,onToken,onFinish,binding,attemptId=crypto.randomUUID(),retryOf}={}) {
    const loaded = host.getState();
    if ((!binding && mode !== 'local') || loaded.load.state !== 'ready') throw new Error('Load an on-device model before sending.');
    if (binding && (loaded.selection.tier !== binding.tier || loaded.load.tier !== binding.tier
        || loaded.load.info?.modelId !== binding.model || modelArtifact(loaded, binding.tier) !== binding.artifact)) {
      throw Object.assign(new Error('The assigned on-device model changed before dispatch.'), { code: 'local-model-changed' });
    }
    signal?.throwIfAborted();
    activeGeneration=true; render(state);
    try {
      let streamed="";
      const cachePrompt = promptCache.begin(Boolean(binding));
      const call=host.provider().generate({attemptId,...(retryOf ? {retryOf} : {}),messages:messages.filter(m=>m.role!=='system'||m.content).map(m=>({role:m.role,content:m.content})),temperature:0.6,sampling:loaded.tiers[loaded.selection.tier].info.sampling,cachePrompt},{signal,onToken:ev=>{streamed+=ev.text;onToken?.(streamed);}});
      const end=await call.done;
      if(end.type==='attempt-aborted') throw Object.assign(new DOMException('Generation stopped.','AbortError'),{partialText:streamed});
      if(end.type!=='attempt-completed') throw Object.assign(new Error(end.error?.message || 'Model generation failed.'),end.error,{partialText:streamed});
      promptCache.finish(Boolean(binding));
      onFinish?.({finishReason:end.finishReason});
      return end.text;
    } catch(e) {if(e.name==='AbortError')promptCache.interrupt();throw e;} finally {activeGeneration=false;render(host.getState());}
  }
};
$('reloadApp').addEventListener('click',()=>{try {appSession.setItem('plc.draft',document.querySelector('#messageInput').value);location.reload();}catch(e){showError(new Error('Copy your message draft before reloading; browser storage is unavailable.'));}});
try {const draft=appSession.getItem('plc.draft');if(draft){document.querySelector('#messageInput').value=draft;appSession.removeItem('plc.draft');}} catch {}
$('releaseInfo').textContent=`${window.APP_BUILD?.environment || 'local'} · ${window.APP_BUILD?.version || 'development'} · ${window.APP_BUILD?.commit?.slice(0,12) || 'unbuilt'}`;
applyMode();
if('serviceWorker' in navigator) {
  checkOffline=createOfflineStatusProbe({
    getController:()=>navigator.serviceWorker.controller,
    expectedCache:'plc-shell-'+window.APP_BUILD.commit,
    onResult:(current,details)=>{
      offlineApp={checked:true,supported:true,controlled:Boolean(navigator.serviceWorker.controller),current:Boolean(current),bulkSaved:details?.bulkSaved||0,bulkExpected:details?.bulkExpected||0};window.dispatchEvent(new Event('offline-status'));
      offlineAppReady=Boolean(current);if(state)renderReadiness(state,isSupported(state),state.load.state==='ready');
      $('offlineStatus').textContent=current?'Offline app ready. Downloaded models can be loaded without a connection.':'An updated app is ready. Reload while online before the offline test.';
      updatePending=!current;$('reloadApp').hidden=!updatePending;
    }
  });
  navigator.serviceWorker.addEventListener('controllerchange',checkOffline);
  navigator.serviceWorker.register('/sw.js').then(registration=>{
    const activate = worker=>worker?.postMessage({type:'activate-update'});
    activate(registration.waiting);
    registration.addEventListener('updatefound',()=>{const worker=registration.installing;worker?.addEventListener('statechange',()=>{if(worker.state==='installed')activate(worker);});});
    checkOffline();
  }).catch(e=>{offlineApp={checked:true,supported:false,controlled:false,current:false,bulkSaved:0,bulkExpected:0,reason:String(e&&e.message||e).slice(0,160)};window.dispatchEvent(new Event('offline-status'));$('offlineStatus').textContent='This browser window cannot keep the app for offline use ('+offlineApp.reason+').';showError(new Error('Offline app setup failed: '+e.message));});
} else {offlineApp={checked:true,supported:false,controlled:false,current:false,bulkSaved:0,bulkExpected:0,reason:'no service worker'};window.dispatchEvent(new Event('offline-status'));$('offlineStatus').textContent='This browser window cannot keep the app for offline use (no service worker).';}
// The starting model is the one that is present when the person has chosen none and the catalogue's starting model is not there (chat/models/starting-model.mjs).
// Only this device's saved files and this copy's own host are looked at; a connected provider is never involved and nothing is downloaded.
async function settleStartingModel() {
  let s=host.getState();
  if(s.selection.chosenBy==='human'||s.withheldChoice||s.tiers[s.selection.tier]?.install.ok===true)return;
  const tiers=Object.keys(s.tiers).filter(t=>!isPrivateTier(t)&&t!==s.selection.tier);
  for(const t of tiers){try{await fileTurns.look(()=>host.inspect(t));}catch{/* recorded in the state */}}
  s=host.getState();
  const installed=Object.fromEntries(Object.keys(s.tiers).map(t=>[t,s.tiers[t].install.ok===true]));
  const sources=modelCatalog.resolveSources().sources;
  const supported=t=>isWllama(t)?gpuRunsLight(env)||cpuOk(t):!!env?.webgpu.available;
  const exclude=privateTier?[privateTier]:[];
  let served={};
  if(!tiers.some(t=>installed[t]&&supported(t)&&!exclude.includes(t))){
    served=await probeServedTiers({tiers:[s.selection.tier,...tiers],tierFiles:t=>modelCatalog.tierFiles(t,sources),origin:location.origin});
  }
  s=host.getState(); // the person may have chosen while the checks ran: a late answer never overrides that
  if(s.selection.chosenBy==='human'||s.withheldChoice)return;
  const pick=chooseStartingTier({selection:s.selection,installed,served,supported,exclude});
  if(!pick)return;
  computingStart=true;
  try{await host.selectTier(pick,{confirmed:true});computedStart=pick;}finally{computingStart=false;}
}
try {
  env=await gatherEnv();
  host.subscribe(render);
  await host.init({autoLoad:false});
  maybeAutoLoad();
  // Off the boot path: the checks can wait on a slow or held request, and the app must not wait for them.
  startSettled=settleStartingModel().catch(e=>console.warn('Could not settle the starting model',e?.name)).then(()=>maybeAutoLoad());
} catch(e){showError(e);} finally {downloadRecovery.resume();initDone();}
