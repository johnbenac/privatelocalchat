// One file and one outstanding operation per worker. The caller always terminates it.
// Safari can close an open access handle by itself in the middle of a download ("AccessHandle is closed"). The bytes are in the file, so it is
// opened again and writing goes on from the count kept here; the caller's checksum of the whole file still decides whether it is good.
export const MAX_REOPENS=3;
export function createFileWriter(openFile){
 let file=null,handle=null,position=0,reopens=0;
 const drop=()=>{try{handle?.close();}catch{}handle=null;};
 const lost=error=>error?.name==='InvalidStateError'&&reopens<MAX_REOPENS;
 const reopen=async cause=>{
  reopens++;drop();handle=await file.createSyncAccessHandle();
  if(handle.getSize()<position)throw cause; // bytes are missing: only a new download can repair that
  handle.truncate(position);
 };
 const guarded=async run=>{for(;;){try{return run();}catch(error){if(!lost(error))throw error;await reopen(error);}}};
 return {
  async open(data){file=await openFile(data);handle=await file.createSyncAccessHandle();handle.truncate(0);position=0;},
  async write({chunk}){let offset=0;
   while(offset<chunk.byteLength){const written=await guarded(()=>handle.write(chunk.subarray(offset),{at:position}));if(!written)throw Error('OPFS write made no progress');offset+=written;position+=written;}
  },
  async close(){await guarded(()=>handle.flush());drop();},
  drop,
 };
}
const openInCache=async data=>{
 const root=await navigator.storage.getDirectory();
 const cache=await root.getDirectoryHandle(data.directory||'cache',{create:true});
 return cache.getFileHandle(data.key,{create:true});
};
export function serve(scope,openFile=openInCache){
 const writer=createFileWriter(openFile);
 scope.onmessage=async({data})=>{
  const {id,operation}=data;
  try{
   if(!['open','write','close'].includes(operation))throw Error('Unknown OPFS write operation');
   await writer[operation](data);scope.postMessage({id,ok:true});
  }catch(error){writer.drop();scope.postMessage({id,error:{name:error.name,message:error.message,operation}});}
 };
}
if(typeof WorkerGlobalScope!=='undefined'&&self instanceof WorkerGlobalScope)serve(self);
