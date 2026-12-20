// A fake on-device model and PNG engine for the dev build only.
export const mocks=()=>{
 const fake=window.__drawFake={calls:[],slow:false,unloads:0};
 const sha=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),x=>x.toString(16).padStart(2,'0')).join('');
 const bytesFor=(name,n)=>Uint8Array.from({length:n},(_,i)=>(name.charCodeAt(i%name.length)*31+i*7)&255);
 const png=async seed=>{const c=new OffscreenCanvas(64,64),g=c.getContext('2d');g.fillStyle='hsl('+(seed%360)+',70%,50%)';g.fillRect(0,0,64,64);g.fillStyle='#fff';g.fillRect(16,16,32,32);return new Uint8Array(await (await c.convertToBlob({type:'image/png'})).arrayBuffer());};
 window.__plcImageSet=async({tinySdManifest})=>{
  const real=tinySdManifest(),contents=new Map(),files=[];
  for(const [i,a] of real.descriptor.artifacts.entries()){const b=bytesFor(a.name,2000+i*311);contents.set(a.name,b);files.push([a.name,a.role,b.length,await sha(b)]);}
  const parts=real.view.joins[0].parts,whole=new Uint8Array(parts.reduce((n,p)=>n+contents.get(p).length,0));let at=0;for(const p of parts){whole.set(contents.get(p),at);at+=contents.get(p).length;}
  const joins=[{...real.view.joins[0],bytes:whole.length,sha256:await sha(whole)}];
  const source={async open({name,offset}){const rest=contents.get(name).slice(offset);let pos=0;return {offset,body:new ReadableStream({pull(c){if(pos>=rest.length){c.close();return;}c.enqueue(rest.slice(pos,pos+700));pos+=700;}})};}};
  const engine=async()=>({
   async draw(request,{signal,onProgress}){
    fake.calls.push(request);
    if(fake.fail)throw new Error('Fixture local failure');
    for(let i=1;i<=request.steps;i++){if(signal?.aborted)throw new DOMException('Stopped','AbortError');await new Promise(r=>setTimeout(r,fake.slow?400:15));onProgress?.({completed:i,total:request.steps});}
    if(signal?.aborted)throw new DOMException('Stopped','AbortError');
    const bytes=await png(request.seed);return {bytes,mime:'image/png',width:64,height:64,result:{width:64,height:64,sampler:'ddim-tiny-sd/1',seed:request.seed,steps:request.steps,vaeTileSize:32}};
   },
   async unload(){fake.unloads++;}
  });
  return {manifest:tinySdManifest({files,joins}),source,env:{webgpu:{available:true,shaderF16:sessionStorage.getItem('draw.test.noF16')!=='1',isFallbackAdapter:false,maxBufferSize:4*2**30},deviceMemoryGB:8},engine};
 };
};
