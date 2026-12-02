// The real client of the identity-client contract (contracts/identity-client/0.1.0-draft.1) for the issuer core. Served by the identity origin as /client.mjs.
// Errors are Error objects with .code, .status and, on a 429, .retryAfter. A dismissed passkey sheet is the platform's own DOMException (name NotAllowedError)
// and is passed through UNCHANGED: the page decides it means 'cancelled'. Application bearer authority stays in module memory only. A recognition-only app
// never receives a token at all. The page-visible handoff result is {version, subject, clientId, expiresAt, assertion}: never the account id, never a token.
let application=null,generation=0;
const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+','-').replaceAll('/','_').replaceAll('=','');
const decode=text=>Uint8Array.from(atob(text.replaceAll('-','+').replaceAll('_','/')),c=>c.charCodeAt(0));
const random=()=>encode(crypto.getRandomValues(new Uint8Array(32)));
const failure=code=>Object.assign(new Error(code),{code});
const assert=(ok,code)=>{if(!ok)throw failure(code);};
const key=state=>'cosmoshot.identity.flow.'+state;
async function jsonRequest(url,input,{token,credentials='omit'}={}){
 const response=await fetch(url,{method:input===undefined?'GET':'POST',credentials,cache:'no-store',redirect:'error',
  referrerPolicy:'no-referrer',headers:{...(input===undefined?{}:{'Content-Type':'application/json'}),
   ...(token?{Authorization:'Bearer '+token}:{})},body:input===undefined?undefined:JSON.stringify(input)});
 const result=await response.json();if(!response.ok){const error=failure(result.error?.code||'request_failed');
  error.status=response.status;error.details=result.error?.details;
  error.retryAfter=response.headers.get('Retry-After');throw error;}return result;
}
function selectedClient(config){
 const issuer=new URL(config.identityOrigin),service=new URL(config.serviceOrigin),redirect=new URL(config.redirectUri);
 assert(issuer.protocol==='https:'&&issuer.origin===config.identityOrigin&&service.protocol==='https:'&&
  service.origin===config.serviceOrigin&&redirect.origin===location.origin&&!redirect.search&&!redirect.hash&&
  redirect.href===config.redirectUri,'identity_client_config_invalid');
 assert(typeof config.clientId==='string'&&typeof config.audience==='string'&&Array.isArray(config.scopes)&&
  config.scopes.length>0&&config.scopes.every(scope=>typeof scope==='string'),'identity_client_config_invalid');
 return {identityOrigin:issuer.origin,serviceOrigin:service.origin,redirectUri:redirect.href,
  clientId:config.clientId,audience:config.audience,scopes:[...config.scopes]};
}

export async function beginHandoff(config){
 const selected=selectedClient(config),intent=++generation,state=random(),verifier=random();
 const challenge=encode(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(verifier)));
 assert(intent===generation,'identity_flow_cancelled');
 sessionStorage.setItem(key(state),JSON.stringify({...selected,state,verifier,createdAt:Date.now()}));
 const target=new URL(selected.identityOrigin+'/');
 for(const [name,value] of Object.entries({client_id:selected.clientId,redirect_uri:selected.redirectUri,
  code_challenge:challenge,state,scope:selected.scopes.join(' ')}))target.searchParams.set(name,value);
 location.assign(target.href);
}

export async function continueHandoff(){
 const params=new URL(location.href).searchParams;
 const single=name=>{assert(params.getAll(name).length===1,'identity_navigation_invalid');return params.get(name);};
 const clientId=single('client_id'),redirectUri=single('redirect_uri'),challenge=single('code_challenge'),state=single('state');
 assert(/^[A-Za-z0-9_-]{43}$/.test(state),'identity_state_invalid');
 const scopes=single('scope').split(' ').filter(Boolean);
 const result=await jsonRequest('/identity/code',{clientId,redirectUri,codeChallenge:challenge,scopes},{credentials:'same-origin'});
 assert(result.redirectUri===redirectUri&&result.clientId===clientId,'identity_redirect_invalid');
 const target=new URL(result.redirectUri);target.searchParams.set('code',result.code);target.searchParams.set('state',state);
 target.searchParams.set('iss',location.origin);location.replace(target.href);
}

export async function finishHandoff(config){
 const selected=selectedClient(config),intent=++generation,url=new URL(location.href);
 // Clear even malformed/duplicated callback parameters before reporting an error.
 history.replaceState(null,'',selected.redirectUri);
 const single=name=>{assert(url.searchParams.getAll(name).length===1,'identity_callback_invalid');return url.searchParams.get(name);};
 const code=single('code'),state=single('state'),issuer=single('iss');
 assert([...url.searchParams.keys()].every(name=>['code','state','iss'].includes(name))&&
  url.origin+url.pathname===selected.redirectUri&&!url.hash&&issuer===selected.identityOrigin&&
  /^[A-Za-z0-9_-]{43}$/.test(code)&&/^[A-Za-z0-9_-]{43}$/.test(state),'identity_callback_invalid');
 const raw=sessionStorage.getItem(key(state));sessionStorage.removeItem(key(state));
 assert(raw,'identity_state_invalid');let flow;try{flow=JSON.parse(raw);}catch{throw failure('identity_state_invalid');}
 assert(flow.state===state&&Date.now()-flow.createdAt>=0&&Date.now()-flow.createdAt<=300000&&
  ['identityOrigin','serviceOrigin','redirectUri','clientId','audience'].every(name=>flow[name]===selected[name])&&
  JSON.stringify(flow.scopes)===JSON.stringify(selected.scopes),'identity_state_invalid');
 const result=await jsonRequest(selected.identityOrigin+'/identity/exchange',{
  clientId:selected.clientId,redirectUri:selected.redirectUri,code,codeVerifier:flow.verifier});
 const withToken=result.accessToken!==undefined;
 assert(result.version===1&&result.clientId===selected.clientId&&result.audience===selected.audience&&Array.isArray(result.scopes)&&
  selected.scopes.length===result.scopes.length&&new Set(result.scopes).size===result.scopes.length&&
  result.scopes.every(scope=>selected.scopes.includes(scope))&&typeof result.subject==='string'&&result.subject.length>0&&
  typeof result.assertion==='string'&&result.assertion.length>0&&result.accountId===undefined&&result.epoch===undefined&&
  (!withToken||(result.tokenType==='Bearer'&&/^[A-Za-z0-9_-]{43}$/.test(result.accessToken)))&&
  Number.isSafeInteger(result.expiresAt)&&result.expiresAt>Date.now(),'identity_response_invalid');
 if(intent!==generation){
  // The exchange may have committed before cancellation. Revoke only that exact returned grant; never touch a newer successfully published flow.
  if(withToken&&application?.token!==result.accessToken)try{
   await jsonRequest(selected.serviceOrigin+'/identity/logout',{}, {token:result.accessToken});
  }catch{/* The grant remains finite-lived if its exact revocation is uncertain. */}
  throw failure('identity_flow_cancelled');
 }
 application={...selected,token:withToken?result.accessToken:null,subject:result.subject,expiresAt:result.expiresAt};
 return {version:1,subject:result.subject,clientId:result.clientId,expiresAt:result.expiresAt,assertion:result.assertion};
}

export async function applicationAccount(){
 assert(application&&application.token&&application.expiresAt>Date.now(),'application_session_required');
 const current=application,intent=generation;
 const result=await jsonRequest(current.serviceOrigin+'/identity/account',undefined,{token:current.token});
 assert(intent===generation&&application===current,'identity_flow_cancelled');return result;
}
export async function logoutApplication(){
 const current=application;application=null;generation++;
 for(let i=sessionStorage.length-1;i>=0;i--){const name=sessionStorage.key(i);
  if(name?.startsWith('cosmoshot.identity.flow.'))sessionStorage.removeItem(name);}
 if(!current||!current.token)return {version:1,signedOut:true};
 try{return await jsonRequest(current.serviceOrigin+'/identity/logout',{}, {token:current.token});}
 catch(error){if(error.status===401)return {version:1,signedOut:true};throw error;}
}
export function renewApplication(){assert(application,'application_session_required');return beginHandoff(application);}

// A key proof: an Ed25519 key is the whole credential. sign(bytes) must return the raw 64-byte signature of those bytes; publicKey is the raw 32-byte key.
export async function keyProofSignIn(purpose,{publicKey,sign}){
 assert(purpose==='register'||purpose==='sign-in','identity_operation_invalid');
 const c=await jsonRequest('/v1/auth/key/challenge',{purpose},{credentials:'same-origin'});
 const message=new TextEncoder().encode('cosmoshot/key-proof/v1\0'+purpose+'\0'+c.issuer+'\0'+c.challenge+'\0'+c.expires);
 const proof={key:encode(publicKey),sig:encode(await sign(message))};
 return jsonRequest('/v1/auth/key/'+(purpose==='register'?'register':'login'),{challengeId:c.challengeId,proof},{credentials:'same-origin'});
}
export const exportIdentity=()=>jsonRequest('/identity/export',undefined,{credentials:'same-origin'});
export const leaveIdentity=confirm=>jsonRequest('/identity/leave',{confirm},{credentials:'same-origin'});

export async function identitySignIn(kind='login'){
 assert(['register','login','enroll'].includes(kind),'identity_operation_invalid');
 const {challengeId,options}=await jsonRequest('/v1/auth/'+kind+'/options',{}, {credentials:'same-origin'});
 options.challenge=decode(options.challenge);const creating=kind!=='login';if(creating)options.user.id=decode(options.user.id);
 const credential=await navigator.credentials[creating?'create':'get']({publicKey:options});
 const response={id:credential.id,rawId:encode(credential.rawId),type:credential.type,
  clientExtensionResults:credential.getClientExtensionResults(),response:{clientDataJSON:encode(credential.response.clientDataJSON)}};
 if(creating){response.response.attestationObject=encode(credential.response.attestationObject);
  response.response.transports=credential.response.getTransports();}
 else for(const name of ['authenticatorData','signature','userHandle'])
  response.response[name]=credential.response[name]?encode(credential.response[name]):null;
 return jsonRequest('/v1/auth/'+kind+'/verify',{challengeId,response},{credentials:'same-origin'});
}
export const logoutIdentity=()=>jsonRequest('/v1/auth/logout',{}, {credentials:'same-origin'});
export const identitySession=()=>jsonRequest('/identity/session',undefined,{credentials:'same-origin'});
export const recoverIdentity=(accountId,recoveryCode)=>jsonRequest('/v1/auth/recover',{accountId,recoveryCode},{credentials:'same-origin'});

if(typeof document!=='undefined'&&document.documentElement?.dataset?.cosmoshotIdentityFixture==='1'&&
 !document.documentElement.dataset.cosmoshotIdentityBound){
 document.documentElement.dataset.cosmoshotIdentityBound='1';
 const status=text=>{const element=document.getElementById('status');if(element)element.textContent=text;};
 const guarded=fn=>async()=>{try{await fn();}catch(error){status(error.code||'Identity operation failed');}};
 for(const kind of ['register','login','enroll'])document.getElementById(kind)?.addEventListener('click',guarded(async()=>{
  const result=await identitySignIn(kind);status('Signed in as '+result.accountId);
  if(result.recoveryCode)document.getElementById('new-recovery').textContent=result.recoveryCode;
 }));
 document.getElementById('logout')?.addEventListener('click',guarded(async()=>{
  await logoutIdentity();document.getElementById('new-recovery').textContent='';status('Identity signed out');
 }));
 document.getElementById('recover')?.addEventListener('click',guarded(async()=>{
  await recoverIdentity(document.getElementById('account-id').value,document.getElementById('recovery-code').value);
  document.getElementById('recovery-code').value='';status('Replace your passkey to complete recovery');
 }));
 document.getElementById('continue')?.addEventListener('click',guarded(continueHandoff));
}

export default null;
