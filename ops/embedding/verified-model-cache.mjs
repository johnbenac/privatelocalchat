// The publisher's immutable pins are bundled with the browser worker.
import manifest from '../cloudflare/memory-models.json' with {type:'json'};

const files=new Map(manifest.memory_search.files
  .filter(({path})=>path.startsWith('embed/')).map(file=>[file.path,file]));

export function createVerifiedModelCache({modelBase,cacheStorage=globalThis.caches,fetchFile=globalThis.fetch}){
  const base=new URL(modelBase);
  const name='transformers-cache';
  const loaded=new Map();
  async function checked(url,pin){
    const cache=await cacheStorage?.open(name).catch(()=>null);
    const cached=await cache?.match(url).catch(()=>undefined);
    const response=cached??await fetchFile(url,{credentials:'omit'});
    if(!response.ok)throw new Error(`Could not read matching model file ${pin.path} (HTTP ${response.status}).`);
    const bytes=await response.clone().arrayBuffer();
    if(bytes.byteLength!==pin.bytes)throw new Error(`Matching model file ${pin.path} has the wrong size.`);
    const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
      byte=>byte.toString(16).padStart(2,'0')).join('');
    if(digest!==pin.sha256)throw new Error(`Matching model file ${pin.path} failed its checksum.`);
    if(!cached)await cache?.put(url,response.clone()).catch(()=>{});
    return response;
  }

  async function match(key){
    const url=new URL(typeof key==='string'?key:key.url,base);
    const relative=url.pathname.slice(base.pathname.length);
    const pin=url.origin===base.origin&&url.pathname.startsWith(base.pathname)&&
      url.search===base.search&&!url.hash&&files.get(relative);
    if(!pin)return undefined;
    const urlKey=url.href;
    if(!loaded.has(urlKey)){
      loaded.set(urlKey,checked(urlKey,pin).finally(()=>loaded.delete(urlKey)));
    }
    return (await loaded.get(urlKey)).clone();
  }

  return {
    match,
    async verify(){
      for(const path of files.keys())await match(path);
    },
    async fetch(key){
      const response=await match(key);
      if(!response)throw new Error('The matching model requested a file outside its manifest.');
      return response;
    },
    async put(){ /* Only match() admits bytes to Cache Storage, after verification. */ }
  };
}
