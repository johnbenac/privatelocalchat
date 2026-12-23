import {cp,readFile,writeFile,readdir,mkdir,rm,rename} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {buildPublicSite,loadSiteConfig,checkSiteConfig,siteConfigScript} from './public-site.mjs';
import {checkSiteJson,normalizedSiteLinks} from '../chat/site/site-links.mjs';
import {buildAppConfig} from '../runtime/providers/app-config.mjs';
import {CATALOG_DATA} from '../runtime/providers/catalog-data.mjs';
import {LICENCE_TEXTS} from '../runtime/providers/catalog-tiers.mjs';
import {SHIPPED_LICENCES} from '../chat/models/model-file-export.mjs';
import {resolveTarget} from './targets.mjs';
import {HEADER_RULES, IDENTITY_RETURN_FILE, IDENTITY_RETURN_HEADERS, IDENTITY_RETURN_PATH, toPagesHeaders} from './headers.mjs';
import {buildIdentityAssets} from './identity-assets.mjs';
import {buildHostedModule,withScopes} from './hosted-module.mjs';
const LICENCE_FILES=['LICENSE','THIRD-PARTY-NOTICES.md'];
// The public release record (docs/RELEASE-RECORD.md): a statement about the released commit, published at the root of the site target only; a downloaded copy is not our site and does not carry it.
const RELEASE_RECORD='release-record.json';
// Where the source of a build is offered: the project's repository on the programme forge (the per-release archive URL is used by a release; the repository root is valid for every commit).
const SOURCE_URL='https://forge.aiofourown.com/programme/privatelocalchat';
const root=process.cwd(), out=path.resolve(root,process.env.BUILD_OUT_DIR||'dist'); // BUILD_OUT_DIR is for tests that must not touch dist/
if(out===root||!out.startsWith(root+path.sep))throw new Error('The build output must be a folder inside the repository');
// Release configuration (support address, discussion space, ...). Nothing is assumed: every value is null until the owner verifies it.
// What this build is for (scripts/targets.mjs): the app alone, the app with the neutral pages that ship with it, or the app with a site directory (docs/SITE-LAYER.md).
// A clone, a fork or a contributor's machine with nothing set builds the neutral pages, a complete app with no setup.
const targetInfo=resolveTarget(process.env);
const siteDir=targetInfo.siteDir?path.resolve(root,targetInfo.siteDir):null;
if(siteDir&&!existsSync(siteDir))throw new Error('The site directory does not exist: '+targetInfo.siteDir);
// facts about the operator: the site's own site-config.json, or none (every value empty, which is a valid neutral configuration)
const siteConfigPath=process.env.SITE_CONFIG_PATH?path.resolve(root,process.env.SITE_CONFIG_PATH):siteDir?path.join(siteDir,'site-config.json'):null;
const siteConfig=siteConfigPath&&existsSync(siteConfigPath)?await loadSiteConfig(siteConfigPath):checkSiteConfig({});
const appSiteConfig=targetInfo.target==='site'?siteConfig:{...siteConfig,identityProviders:null};
// Where the pages of the site that serves this copy are (chat/site/site-links.mjs, docs/PLAN stage 3). SITE_JSON_PATH names the manifest: unset means ./site.json if it exists, empty means none, and a
// path that does not exist is an error. A copy without a manifest links to none of our pages. The manifest is checked here, so a typo stops the build, and the page gets it validated.
const siteJsonEnv=process.env.SITE_JSON_PATH;
const siteJsonPath=siteJsonEnv===''||!siteDir?null:path.resolve(root,siteJsonEnv??path.join(siteDir,'site.json'));
if(siteJsonEnv&&siteJsonPath&&!existsSync(siteJsonPath))throw new Error('SITE_JSON_PATH names a file that does not exist: '+siteJsonEnv);
let siteJson;
if(siteJsonPath&&existsSync(siteJsonPath)){
 let raw;try{raw=JSON.parse(await readFile(siteJsonPath,'utf8'));}catch(error){throw new Error('The site manifest is not valid JSON: '+error.message);}
 const problems=checkSiteJson(raw);
 if(problems.length)throw new Error('The site manifest '+path.relative(root,siteJsonPath)+' has problems:\n - '+problems.join('\n - '));
 siteJson=normalizedSiteLinks(raw);
}else siteJson=normalizedSiteLinks(undefined);
// What the app is configured with (runtime/providers/app-config.mjs, docs/APP-CONFIG.md): the shipped defaults in app-config.json, with an operator's config/app-config.json replacing the model sources
// when there is one. APP_CONFIG_OVERRIDE names that file: unset means ./config/app-config.json if it exists, empty means none, and a path that does not exist is an error.
const configEnv=process.env.APP_CONFIG_OVERRIDE;
const overridePath=configEnv===''?null:path.resolve(root,configEnv??'config/app-config.json');
if(configEnv&&!existsSync(overridePath))throw new Error('APP_CONFIG_OVERRIDE names a file that does not exist: '+configEnv);
const readJson=async(file,what)=>{try{return JSON.parse(await readFile(file,'utf8'));}catch(error){throw new Error(what+' is not valid JSON: '+error.message);}};
const appConfigData=buildAppConfig(await readJson(path.resolve(root,'app-config.json'),'app-config.json'),overridePath&&existsSync(overridePath)?await readJson(overridePath,'The operator configuration'):null);
await rm(out,{recursive:true,force:true});await mkdir(out,{recursive:true});
const identityConfigured = Boolean(appSiteConfig.identityProviders?.length);
const identityFlowFiles = new Set(['identity-flow.mjs', 'identity-origins.mjs', 'identity-return.mjs', 'identity-discovery-cache.mjs', 'correspondence.mjs', 'correspondence-draft.mjs']
  .map(file => path.join('chat', 'connections', file)));
const copies = ['index.html', 'local-models.js', 'local-models.css', 'conversation-messages.mjs', 'chat', 'runtime', 'brand'];
for (const source of copies) {
  await cp(source, path.join(out, source), {
    recursive: true,
    filter: src => src !== path.join('runtime', 'providers', 'production-runtime.json')
      && (identityConfigured || !identityFlowFiles.has(src))
  });
}
const pkg=JSON.parse(await readFile('package.json','utf8'));
const commit=process.env.GITHUB_SHA || execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
const branch=targetInfo.branch;
// SOURCE_DATE_EPOCH (seconds) makes the build time, and the sitemap's date for the home page, reproducible; unset, they are the clock and the last commit date.
const buildTime=()=>process.env.SOURCE_DATE_EPOCH?new Date(Number(process.env.SOURCE_DATE_EPOCH)*1000):new Date();
// RELEASE_VERSION is the version of a release being made (docs/RELEASING.md): a copy built for others says the version it was released as. The deployed site keeps package.json's.
const releaseVersion=process.env.RELEASE_VERSION||null;
if(releaseVersion&&targetInfo.target==='site')throw new Error('RELEASE_VERSION applies to the app and runkit targets; the deployed site shows the version of package.json');
if(releaseVersion&&!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(releaseVersion))throw new Error('RELEASE_VERSION must be a version such as 1.2.3, not "'+releaseVersion+'"');
const build={version:releaseVersion||pkg.version,commit,branch,environment:targetInfo.environment,builtAt:buildTime().toISOString()};
const developmentNative=targetInfo.devTooling?JSON.parse(await readFile('dev-tools/native-runtime/manifest.json','utf8')):null;
if(developmentNative?.compilerControl)build.developmentRuntime={nativeBuildId:developmentNative.buildId,variant:developmentNative.compilerControl.id,wasmSha256:developmentNative.files['compat.wasm'].sha256};
const releasePath='releases/'+commit;
await mkdir(path.join(out,releasePath),{recursive:true});
for(const item of ['local-models.js','local-models.css','conversation-messages.mjs','chat','runtime']) await rename(path.join(out,item),path.join(out,releasePath,item));
// The licence texts that travel with a model file the person saves (chat/models/model-file-export.mjs): the publishers' own texts, each checked against its pin in the catalogue.
for(const [tier,file] of Object.entries(SHIPPED_LICENCES)){
 const text=await readFile(path.join('ops','cloudflare','licenses',file));
 if(createHash('sha256').update(text).digest('hex')!==LICENCE_TEXTS[tier].sha256)throw new Error('The licence text '+file+' does not match its pin');
 const to=path.join(out,releasePath,'chat','models','licences',file);await mkdir(path.dirname(to),{recursive:true});await writeFile(to,text);
}
// The vendored authored-profiles package (vendor/authored-profiles, read-only, pinned in vendor.lock.json) holds tests, examples and fixtures too: only the ten files of its neutral import closure
// are shipped, in every build (a copy made for others included: the closure names no other project and no web address). tests/presentation-build.test.mjs computes the closure from the imports and fails on a difference.
// the neutral entry's closure, then (the last seven) the main entry's extra files: rich character packages are received through that entry (chat/characters/character-package.mjs)
// and (the last five) the workflow entry's extra files: a received workflow is checked with it before it is shown (chat/encounters/thread-exchange-ui.mjs)
const AUTHORED_PROFILES_RUNTIME=['authored-profiles/authored-engine.mjs','authored-profiles/authored-util.mjs','authored-profiles/definitions.mjs','authored-profiles/receiving-engine.mjs','authored-profiles/receiving/core.mjs','authored-profiles/receiving/plc-bounds.mjs','authored-profiles/receiving/plc.mjs','neutral/index.mjs','neutral/rich.mjs','src/core/bundle-engine.mjs','src/core/content-engine.mjs','src/core/content-schema.neutral.mjs','src/core/plc-projection.mjs','src/core/projection-kit.mjs','src/core/providers.mjs','workflow-resource/index.mjs','src/core/workflow-resource.mjs','src/core/workflows.mjs','src/core/content.mjs','src/core/content-schema.mjs'];
for(const file of AUTHORED_PROFILES_RUNTIME){const to=path.join(out,releasePath,'vendor','authored-profiles',file);await mkdir(path.dirname(to),{recursive:true});await cp(path.join('vendor','authored-profiles',file),to);}
const RESOURCE_PROFILE_RUNTIME = ['LICENSE','contracts/resource-profiles/0.1.0-draft.7/validate.mjs'];
for (const file of RESOURCE_PROFILE_RUNTIME) {
 const source = path.join('vendor','resource-profiles-validator',file);
 const to = path.join(out,releasePath,source);
 await mkdir(path.dirname(to),{recursive:true});
 await cp(source,to);
}
// private-exchange (T846): only the browser entry and its pure core are shipped; the Node entry, the sealing code and its tests stay out.
for (const file of ['LICENSE', 'browser.mjs', 'foundation/private-exchange/thread-core.mjs']) {
 const source = path.join('vendor','private-exchange',file);
 const to = path.join(out,releasePath,source);
 await mkdir(path.dirname(to),{recursive:true});
 await cp(source,to);
}
const connectorClosure = path.join('vendor', 'connector-browser-esm');
await cp(connectorClosure, path.join(out, releasePath, connectorClosure), { recursive: true });
// Both branch builds start from the pinned production runtime. Dev overlays it below.
const productionNative=JSON.parse(await readFile('runtime/providers/production-runtime.json','utf8'));
if(productionNative.developmentDiagnostics!==false)throw new Error('Production runtime must exclude development instrumentation');
if(productionNative.compilerControl){
 const control=JSON.parse(await readFile(productionNative.compilerControl.receipt,'utf8'));
 if(control.source.sha256!==productionNative.compilerControl.sourceSha256||control.output.sha256!==productionNative.files['compat.wasm'].sha256)throw new Error('Production compiler control receipt mismatch');
 execFileSync(process.execPath,['ops/native/compiler-control.mjs','verify',path.join(out,releasePath,'runtime/providers/vendor/wllama/v1q/compat.wasm'),productionNative.compilerControl.receipt],{stdio:'pipe'});
}
for(const [file,pin] of Object.entries(productionNative.files)){
 const bytes=await readFile(path.join(out,releasePath,'runtime/providers/vendor/wllama/v1q',file));
 if(bytes.length!==pin.bytes||createHash('sha256').update(bytes).digest('hex')!==pin.sha256)throw new Error('Production runtime checksum mismatch: '+file);
}
// The WebLLM model libraries (.wasm, code) are served by the app, not by the model source; each must be the pinned file (docs/RUNTIMES.md).
for(const variant of Object.values(CATALOG_DATA.webllmQwen35_9b)){
 const bytes=await readFile(path.join(out,releasePath,'runtime/providers/vendor/webllm/libs',variant.lib.path));
 if(bytes.length!==variant.lib.bytes||createHash('sha256').update(bytes).digest('hex')!==variant.lib.sha256)throw new Error('WebLLM library checksum mismatch: '+variant.lib.path);
}
let html=await readFile(path.join(out,'index.html'),'utf8');
html=html.replace(/^ *\/\* IDENTITY_SETTINGS_START \*\/\n([\s\S]*?)^ *\/\* IDENTITY_SETTINGS_END \*\/\n/gm,
  (_, body) => identityConfigured ? body : '');
const hostedModule=await buildHostedModule(path.join(out,releasePath),'/'+releasePath); // null in every build until the module is pinned: then the app offers no hosted copy
if(hostedModule)build.hostedModule=hostedModule.entry;
const appBuildScript='<script>window.APP_BUILD='+JSON.stringify(build)+';</script>';
const identityImportMap=identityConfigured?await buildIdentityAssets(path.join(out,releasePath),'/'+releasePath):'';
html=html.replace('<script src="/build-info.js"></script>',(hostedModule?withScopes(identityImportMap,hostedModule.scopes):identityImportMap)+appBuildScript+siteConfigScript(appSiteConfig)+'<script>window.SITE_LINKS='+JSON.stringify(siteJson).replace(/</g,'\\u003c')+';</script><script>window.APP_CONFIG='+JSON.stringify(appConfigData).replace(/</g,'\\u003c')+';</script>');
html=html.replace('href="/chat/page.css"','href="/'+releasePath+'/chat/page.css"').replace('href="/chat/chat.css"','href="/'+releasePath+'/chat/chat.css"').replace('href="/chat/brand.css"','href="/'+releasePath+'/chat/brand.css"').replace('href="/chat/shell.css"','href="/'+releasePath+'/chat/shell.css"').replace('href="/local-models.css"','href="/'+releasePath+'/local-models.css"').replace('src="/local-models.js"','src="/'+releasePath+'/local-models.js"');
if(targetInfo.devTooling) {
 const debugRuntime=path.join('dev-tools','native-runtime');
 const native=developmentNative;
 if(native.compilerControl){
  const control=JSON.parse(await readFile(native.compilerControl.receipt,'utf8'));
  if(createHash('sha256').update(await readFile(native.compilerControl.tool)).digest('hex')!==native.compilerControl.toolSha256)throw new Error('Compiler control tool checksum mismatch');
  if(control.output.sha256!==native.files['compat.wasm'].sha256||control.source.sha256!==native.compilerControl.sourceSha256)throw new Error('Compiler control receipt mismatch');
  execFileSync(process.execPath,['ops/native/compiler-control.mjs','verify',path.join(debugRuntime,'compat.wasm'),native.compilerControl.receipt],{stdio:'pipe'});
 }
 for(const [file,pin] of Object.entries(native.files)){const bytes=await readFile(path.join(debugRuntime,file));if(bytes.length!==pin.bytes||createHash('sha256').update(bytes).digest('hex')!==pin.sha256)throw new Error('Diagnostic runtime checksum mismatch: '+file);await writeFile(path.join(out,releasePath,'runtime/providers/vendor/wllama/v1q',file),bytes);}
 for(const catalogName of ['catalog.mjs','catalog-tiers.mjs']){   // the build id constant moved to catalog-tiers.mjs with model-runtime 1.1.0; both files are patched so either layout works
  const catalogFile=path.join(out,releasePath,'runtime/providers',catalogName);
  await writeFile(catalogFile,(await readFile(catalogFile,'utf8')).replaceAll(native.catalogBaseBuildId||native.baseBuildId,native.buildId));
 }

 await mkdir(path.join(out,releasePath,'dev-tools'),{recursive:true});
 for(const file of ['start.js','ui.mjs','telemetry-core.mjs','native-journal.mjs','conversation-capture.mjs','remote-control.mjs'])await cp(path.join('dev-tools',file),path.join(out,releasePath,'dev-tools',file));
 await cp('dev-tools/receiver-worker.js',path.join(out,'_worker.js'));
 await writeFile(path.join(out,'_routes.json'),JSON.stringify({version:1,include:['/api/debug/*','/'+releasePath+'/dev-tools/*','/'+releasePath+'/runtime/providers/vendor/wllama/v1q/*'],exclude:[]}));
 html=html.replace('</head>','<script type="module" src="/'+releasePath+'/dev-tools/start.js"></script></head>');
} else {
 html=html.replace(/\/\* DEV_DIAGNOSTICS_START \*\/[\s\S]*?\/\* DEV_DIAGNOSTICS_END \*\//g,'');
 for(const relative of ['local-models.js','chat/call/call.mjs','chat/voice/voice-player.mjs','runtime/providers/adapters/wllama.mjs','runtime/providers/host-core.mjs','runtime/providers/client.mjs']){
 const appFile=path.join(out,releasePath,relative);
 const app=await readFile(appFile,'utf8');
 await writeFile(appFile,app.replace(/\/\* DEV_DIAGNOSTICS_START \*\/[\s\S]*?\/\* DEV_DIAGNOSTICS_END \*\//g,''));
 }
}
// The page head names the site that serves this copy (canonical, Open Graph and social-card addresses, structured data) only when the site manifest has a `site` block (chat/site/site-links.mjs):
// without one those tags are left out, so a copy names no site. The values are checked by the manifest, and escaped here for the attribute or the JSON string they land in.
{
 const info=siteJson.site;
 const htmlAttr=v=>String(v).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
 const jsonText=v=>JSON.stringify(String(v)).slice(1,-1).replace(/</g,'\\u003c');
 if(!info)html=html.replace(/[ \t]*<!--site-head-->\n[\s\S]*?[ \t]*<!--\/site-head-->\n/g,'');
 else{
  const image=info.socialImage?new URL(info.socialImage,info.url).href:null;
  html=html.replace(/[ \t]*<!--site-head-->\n([\s\S]*?)[ \t]*<!--\/site-head-->\n/g,(all,block)=>{
   if(!image&&block.includes('{{SITE_IMAGE}}'))return '';
   const esc=block.includes('application/ld+json')?jsonText:htmlAttr;
   return block.split('{{SITE_IMAGE}}').join(esc(image)).split('{{SITE_URL}}').join(esc(info.url));
  });
 }
 if(/\{\{SITE_(URL|IMAGE)\}\}|site-head-->/.test(html))throw new Error('The page head still holds a site placeholder or marker.');
}
await writeFile(path.join(out,'index.html'),html);

// The public documents (the pages of the site directory), sitemap.xml, robots.txt and updates/rss.xml are generated from their sources by
// scripts/public-site.mjs: regions are filled from the site's site-config.json and updates/entries.json and from content/known-issues.json, /chat/... references are rewritten to this
// release's folder and every stylesheet, script and image a page names must exist in the output. See docs/PUBLIC-SITE.md.
const rootLastmod=process.env.SOURCE_DATE_EPOCH?buildTime().toISOString().slice(0,10):execFileSync('git',['show','-s','--format=%cs','HEAD'],{encoding:'utf8'}).trim();
const publicSite=siteDir?await buildPublicSite({siteDir,outDir:out,releasePath,config:siteConfig,rootLastmod,origin:siteJson.site?siteJson.site.url.replace(/\/$/,''):null}):{urls:[],pages:[]}; // the app target has no pages
// The licence documents are published at /LICENSE and /THIRD-PARTY-NOTICES.md (AGPL text and source offer; see docs/PUBLIC-SITE.md).
for(const file of LICENCE_FILES)await cp(file,path.join(out,file));
if(targetInfo.target==='site')await cp(RELEASE_RECORD,path.join(out,RELEASE_RECORD));
// The attribution block (docs/DELIVERY.md): every build says where it came from, in the shared format of the delivery tooling (tools/delivery-tooling, vendored, read-only): NOTICE.md and attribution.json at the
// root, and the same record as a paragraph in the neutral About and Help pages. It comes from the build's own data (the version, the full commit); no setting renames the app or removes it.
{
 const python=process.env.PYTHON||(existsSync('/usr/bin/python3')?'/usr/bin/python3':'python3');
 const fragment=path.join(out,'.attribution.html');
 execFileSync(python,['tools/delivery-tooling/attribution/attribution.py','write',out,'--name','Private Local Chat','--version',build.version,'--commit',commit,'--licence','AGPL-3.0-only','--source',SOURCE_URL,'--html',fragment],{stdio:'pipe'});
 const block=await readFile(fragment,'utf8');await rm(fragment);
 for(const page of ['about','help']){
  const file=path.join(out,page,'index.html');
  if(!existsSync(file))continue; // a site layer that has no such page; its own pages say it their way
  const text=await readFile(file,'utf8');
  if(text.includes('<!--attribution-->'))await writeFile(file,text.replace(/<!--attribution-->[\s\S]*?<!--\/attribution-->/,()=>'<!--attribution-->'+block.trim()+'<!--/attribution-->'));
 }
}
if(!existsSync(path.join(out,'404.html')))await writeFile(path.join(out,'404.html'),'<!doctype html><title>Not found</title><h1>Page not found</h1><a href="/">Open Private Local Chat</a>');   // a site that brings its own 404.html (public-site.mjs) keeps it
await writeFile(path.join(out,'version.json'),JSON.stringify(build,null,2)+'\n');
await writeFile(path.join(out,'manifest.webmanifest'),JSON.stringify({name:'Private Local Chat',short_name:'Private Local',description:'Free AI chat on your device. Choose a supported model, keep on-device conversations local, or connect a provider when you choose.',start_url:'/',scope:'/',display:'standalone',background_color:'#F6F8FB',theme_color:'#F6F8FB',categories:['productivity','utilities'],icons:[{src:'/brand/app-icon-192.png',sizes:'192x192',type:'image/png',purpose:'any'},{src:'/brand/app-icon-512.png',sizes:'512x512',type:'image/png',purpose:'any'},{src:'/brand/app-icon-maskable-512.png',sizes:'512x512',type:'image/png',purpose:'maskable'}]}));
const headerRules = identityConfigured ? [...HEADER_RULES, IDENTITY_RETURN_HEADERS] : HEADER_RULES;
if (identityConfigured) {
 const callbackFile=path.join(out,IDENTITY_RETURN_FILE.slice(1));
 await mkdir(path.dirname(callbackFile),{recursive:true});
 // Pages resolves an extensionless route to this HTML asset without navigation.
 await writeFile(callbackFile,html);
}
await writeFile(path.join(out,'_headers'),toPagesHeaders(headerRules)); // the rules are in scripts/headers.mjs, and scripts/serve.mjs applies this file
// Pages control files at the root (_headers, _worker.js, _redirects) are not part of the app. Matched by exact name: a file such as
// vendor/noble-hashes/_md.js is an ordinary module that the app imports and must be saved for offline use.
const privateModelNative=targetInfo.devTooling?developmentNative:productionNative;
const {buildId,baseBuildId,files:nativeFiles}=privateModelNative;
await writeFile(path.join(out,releasePath,'runtime/private-gguf-runtime.json'),JSON.stringify({
 buildId,baseBuildId:baseBuildId||buildId,files:nativeFiles,
}));
// What is in this release's folder, with a checksum for each file. A later deploy uses it to keep this folder available while tabs that started on this build are still open
// (scripts/retain-releases.mjs, docs/UPGRADE-BEHAVIOUR.md). releases/index.json says which release folders this site holds: the current one, and the deploy adds the ones it keeps.
{
 const files=[];
 async function list(dir){for(const ent of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name<b.name?-1:1)){const p=path.join(dir,ent.name);if(ent.isDirectory())await list(p);else files.push(p);}}
 await list(path.join(out,releasePath));
 const entries=[];
 for(const file of files){const bytes=await readFile(file);entries.push({path:path.relative(path.join(out,releasePath),file).split(path.sep).join('/'),bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});}
 await writeFile(path.join(out,releasePath,'release.json'),JSON.stringify({commit,files:entries},null,1)+'\n');
 await writeFile(path.join(out,'releases','index.json'),JSON.stringify({current:commit,retained:[]})+'\n');
}
const NOT_SHELL_ROOT_FILES=['_headers','_worker.js','_redirects','_routes.json'];
const shell=[];
async function walk(dir){
 for(const ent of await readdir(dir,{withFileTypes:true})){
  const p=path.join(dir,ent.name);
  if(ent.isDirectory()){await walk(p);continue;}
  if(dir===out&&(NOT_SHELL_ROOT_FILES.includes(ent.name)||LICENCE_FILES.includes(ent.name)||ent.name===RELEASE_RECORD))continue;
  const url='/'+path.relative(out,p).split(path.sep).join('/');
  if(url===IDENTITY_RETURN_FILE||/\/chat\/vendor\/(voice|embedding\/ort|onnxruntime-web)\//.test(url))continue;
  shell.push(url);
 }
}
await walk(out);
let template=await readFile('scripts/service-worker.js','utf8');
if(!targetInfo.devTooling)template=template.replace(/\/\* DEV_DIAGNOSTICS_START \*\/[\s\S]*?\/\* DEV_DIAGNOSTICS_END \*\//g,'');
template=template.replace('__DEV_OFFLINE_FAULT__',targetInfo.devTooling?await readFile('dev-tools/offline-fault-sw.js','utf8'):'');
// the service worker is told which pages this build has: offline, a path of a page it does not have opens the app
await writeFile(path.join(out,'sw.js'),template.replace('__CACHE_NAME__',JSON.stringify('plc-shell-'+commit)).replace('__SHELL_FILES__',JSON.stringify(shell)).replace('__PUBLIC_PAGES__','['+publicSite.pages.map(page=>"'"+page+"'").join(',')+']').replace('__DEVELOPMENT_NATIVE__',JSON.stringify(targetInfo.devTooling)).replace(' /* IDENTITY_RETURN_BYPASS */\n',identityConfigured ? ' if (url.pathname === '+JSON.stringify(IDENTITY_RETURN_PATH)+' && url.origin === location.origin) return;\n' : ''));
console.log(JSON.stringify({...build,files:shell.length}));
