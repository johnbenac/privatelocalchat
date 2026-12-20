import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'

const scope = { person:'person', encounter:'encounter', principal:'visitor', client:'desktop', incarnation:'1' }
const input = { occurrence:'one', value:'A synthetic voice 🌱', parents:['prior'], frontier:{z:2,a:1} }
const sha = data => createHash('sha256').update(data).digest('hex')

// PLC_E2E_PROFILE_ROOT=/media/Vivarium/plc node --test tests/o230-offline-producer.browser.mjs
// Four independent pages share a disposable database. Their starts are released
// together. Each read must be a prefix, same-ID retries must be byte-identical,
// and conflicting edits must leave one durable winner without a sequence gap.
test('offline journal races, abrupt worker loss, restart and missing storage', {
  timeout:120000
}, async t => {
  const { chromium } = await import('playwright')
  const root = await mkdtemp(join(process.env.PLC_E2E_PROFILE_ROOT,'o230-producer-'))
  const source = await readFile(new URL('../tools/o230/offline-producer.mjs',import.meta.url))
  const server = createServer((req,res) => {
    const script = req.url === '/producer.mjs'
    res.writeHead(200,{'content-type':script?'text/javascript':'text/html'})
    res.end(script?source:'<!doctype html><title>Disposable test</title>')
  })
  server.listen(0,'127.0.0.1')
  let context
  t.after(async () => {
    await context?.close()
    server.close()
    await rm(root,{recursive:true})
  })
  await once(server,'listening')
  const url = 'http://127.0.0.1:'+server.address().port
  const start = async () => {
    context = await chromium.launchPersistentContext(root,{headless:true})
    const page = context.pages()[0]
    await page.goto(url)
    return page
  }
  const open = (page,enrollment=scope,fresh=false) => page.evaluate(async ({enrollment,fresh})=>{
    const {openOfflineProducer}=await import('/producer.mjs')
    window.journal=await openOfflineProducer(enrollment,{fresh})
  },{enrollment,fresh})
  const page = await start()
  await assert.rejects(open(page),/local_history_unavailable/)
  await open(page,scope,true)
  await assert.rejects(open(page,scope,true),/already_enrolled/)
  for(const k of ['person','encounter','principal','client']){
    await assert.rejects(open(page,{...scope,[k]:'other'}),/local_history_unavailable/)
  }
  const pages=[page]
  for(let i=0;i<3;i++){
    const p=await context.newPage()
    await p.goto(url)
    await open(p)
    pages.push(p)
  }
  await page.evaluate(text=>{
    window.producerUrl=URL.createObjectURL(new Blob([text],{type:'text/javascript'}))
  },source.toString())
  await context.setOffline(true)
  for(const change of [{body:'x'},{token:'x'},{parents:null},{parents:['x','x']},{parents:['one']},
    {parents:Array.from({length:65},(_,i)=>String(i))},{frontier:[]},{frontier:{a:0}},{frontier:{a:-1}},
    {frontier:{a:0.5}},{frontier:{a:Number.MAX_SAFE_INTEGER+1}},{value:''},{sequence:1}]){
    await assert.rejects(page.evaluate(x=>journal.append(x),{...input,...change}),/invalid_entry/)
  }
  const append=(p,x)=>p.evaluate(async x=>{
    const row=await journal.append(x)
    return {...row,receiptBytes:[...row.receiptBytes]}
  },x)
  const replay=p=>p.evaluate(async()=> (await journal.replay()).map(row=>({...row,receiptBytes:[...row.receiptBytes]})))
  const row=await append(page,input)
  assert.equal(JSON.stringify(row.entry),JSON.stringify({occurrence:'one',origin:'desktop',incarnation:'1',sequence:1,
    kind:'speech',value:input.value,parents:input.parents,frontier:input.frontier}))
  assert.equal(row.entrySha256,sha(JSON.stringify(row.entry)))
  const receipt=Buffer.from(row.receiptBytes)
  assert.equal(row.receiptSha256,sha(receipt))
  const {at,...meta}=JSON.parse(receipt)
  assert.ok(Number.isSafeInteger(at))
  assert.deepEqual(meta,{durability:'local',person:'person',encounter:'encounter',principal:'visitor',
    origin:'desktop',incarnation:'1',occurrence:'one',sequence:1,entrySha256:row.entrySha256})

  for(let round=0;round<20;round++){
    t.diagnostic("round "+round)
    const race=async requests=>{
      await Promise.all(pages.map((p,i)=>p.evaluate(x=>{
        window.pending=new Promise(resolve=>{window.release=resolve}).then(async()=>{
          try{
            if(x===null)return (await journal.replay()).map(r=>r.entry)
            const row=await journal.append(x)
            return {...row,receiptBytes:[...row.receiptBytes]}
          }catch(e){return e.message}
        })
      },requests[i])))
      return Promise.all(pages.map(p=>p.evaluate(()=>{release();return pending})))
    }
    const same={...input,occurrence:'same-'+round}
    const results=await race(pages.map(()=>same))
    for(const r of results)assert.deepEqual(r,results[0])
    assert.equal(results[0].entry.sequence,2+4*round)
    const changed={...input,occurrence:'conflict-'+round}
    const [a,b,other,seen]=await race([{...changed,value:'first'},{...changed,value:'second'},
      {...input,occurrence:'other-'+round},null])
    assert.equal([a,b].filter(x=>x==='conflicting_occurrence').length,1)
    assert.equal(other.entry.occurrence,'other-'+round)
    const rows=await replay(page)
    assert.deepEqual(seen,rows.slice(0,seen.length).map(r=>r.entry))
    assert.equal(rows.length,4+4*round)
    // Terminate a worker in its write callback, before auto-commit. Its staged
    // data must roll back and the next append must acquire the same store.
    await page.evaluate(async ({scope,input})=>{
      const source=`onmessage=async ({data})=>{
        const {openOfflineProducer}=await import(data.url);
        const journal=await openOfflineProducer(data.scope);
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(...args){
          const request=put.apply(this,args);
          postMessage('inside');
          const end=Date.now()+5000;
          while(Date.now()<end){}
          this.transaction.abort();
          return request;
        };
        await journal.append(data.input);
      }`
      const url=URL.createObjectURL(new Blob([source],{type:'text/javascript'}))
      const w=new Worker(url)
      try{await new Promise((resolve,reject)=>{
        setTimeout(()=>reject(Error("worker timeout")),4000)
        w.onerror=e=>reject(Error(e.message))
        w.onmessage=()=>{w.terminate();resolve()}
        w.postMessage({scope,input,url:window.producerUrl})
      })}finally{w.terminate();URL.revokeObjectURL(url)}
    },{scope,input:{...input,occurrence:'crash-'+round}})
    const next=await append(page,{...input,occurrence:'next-'+round})
    assert.equal(next.entry.sequence,5+4*round)
  }
  const expected=await replay(page)
  assert.equal(expected.length,81)
  assert.equal(new Set(expected.map(x=>x.entry.occurrence)).size,81)
  await context.close()
  const restarted=await start()
  await open(restarted)
  assert.deepEqual(await replay(restarted),expected)
  assert.deepEqual(await append(restarted,input),row)
  assert.equal((await append(restarted,{...input,occurrence:'last'})).entry.sequence,82)
  await restarted.evaluate(async()=>{
    journal.close()
    for(const {name} of await indexedDB.databases()){
      await new Promise((resolve,reject)=>{
        const r=indexedDB.deleteDatabase(name)
        r.onsuccess=resolve;r.onerror=()=>reject(r.error)
      })
    }
  })
  await assert.rejects(open(restarted),/local_history_unavailable/)
})
