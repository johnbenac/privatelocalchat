// Synthetic data only. DEVICE_TRANSFER_ROUNDS=20 node --test tests/o230-device-transfer.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../tools/o230/device-transfer.mjs', import.meta.url))
const sha = data => createHash('sha256').update(data).digest('hex')
const secret = 'private-test-session-reference'
const speech = 'Synthetic offline speech 🌱'
const rounds = Number(process.env.DEVICE_TRANSFER_ROUNDS ?? 1)
assert.ok(Number.isSafeInteger(rounds) && rounds >= 1 && rounds <= 100)

function setup(t, leg = 'seed') {
  const device = leg === 'seed' ? 'desktop' : leg
  const root = mkdtempSync(join(tmpdir(), 'plc-transfer-'))
  t.after(() => rmSync(root, { recursive:true }))
  const dir = join(root, 'in', device)
  const out = join(root, 'out', leg)
  mkdirSync(dir, { recursive:true, mode:0o700 })
  mkdirSync(join(root, 'out'), { mode:0o700 })
  const principal = 't3210-' + device
  const enrollment = { person:'synthetic-person', encounter:'t3210-offline', principal,
    client:principal + '-client', incarnation:'1' }
  const source = { kind:'t3210-enrollment/1', ...enrollment, origin:enrollment.client, nextSequence:1,
    sessionRef:secret, generation:1 }
  const visible = { kind:'t3210-visible/1', principal, observedAt:Date.now()-1000, frontier:{},
    heads:[], entries:[], readback:{ count:0, sha256:sha('[]') } }
  const put = (name, obj) => writeFileSync(join(dir, name + '.json'), JSON.stringify(obj), { mode:0o600 })
  put('enrollment', source)
  put('visible', visible)
  const seed = record({enrollment:{...enrollment,principal:'t3210-desktop',client:'t3210-desktop-client'}},
    {occurrence:'desktop-seed'})
  const entries = [{entryBytesB64:Buffer.from(JSON.stringify(seed.entry)).toString('base64'),
    receiptBytesB64:Buffer.from(seed.receiptBytes).toString('base64'),
    entrySha256:seed.entrySha256,receiptSha256:seed.receiptSha256}]
  const disconnect = {...visible,observedAt:Date.now(),entries,heads:['desktop-seed'],
    frontier:{'t3210-desktop-client':1},readback:{count:1,sha256:sha(JSON.stringify(entries))}}
  if (leg !== 'seed') put('disconnect',disconnect)
  const nextSequence = leg==='desktop'?2:1
  const {heads:parents,frontier} = leg==='seed'?visible:disconnect
  const prepared = {enrollment,nextSequence,parents,frontier}
  return { root, device, leg, dir, out, source, visible, disconnect, enrollment, put, prepared }
}

function record({ enrollment, prepared }, change = {}, receiptChange = {}) {
  const { person, encounter, principal, client, incarnation } = enrollment
  const entry = { occurrence:'synthetic-entry', origin:client, incarnation, sequence:prepared?.nextSequence ?? 1,
    kind:'speech', value:speech, parents:prepared?.parents ?? [], frontier:prepared?.frontier ?? {}, ...change }
  const entrySha256 = sha(JSON.stringify(entry))
  const bytes = Buffer.from(JSON.stringify({ durability:'local', person, encounter, principal,
    origin:entry.origin, incarnation:entry.incarnation, occurrence:entry.occurrence,
    sequence:entry.sequence, entrySha256, at:Date.now(), ...receiptChange }))
  return { entry, entrySha256, receiptBytes:[...bytes], receiptSha256:sha(bytes) }
}

// Preloads never read outside the child. The barrier releases all four CLI
// processes after startup. A writer can also be killed after its first file.
const barrier = `
  process.send('ready')
  await new Promise(resolve => process.once('message', resolve))
  process.disconnect()
`
const crash = suffix => `
  import fs from 'node:fs'
  import { syncBuiltinESMExports } from 'node:module'
  const write = fs.writeFileSync
  fs.writeFileSync = (...args) => {
    const result = write(...args)
    if (String(args[0]).endsWith(${JSON.stringify(suffix)})) process.kill(process.pid,'SIGKILL')
    return result
  }
  syncBuiltinESMExports()
`
function start({ root, device, leg }, rows, args = [], preload = '') {
  if (leg === 'seed') args = [...args, '--seed']
  const flags = preload ? ['--import','data:text/javascript,'+encodeURIComponent(preload)] : []
  const gated = preload === barrier
  const p = spawn(process.execPath, [...flags, cli, '--root', root, '--device', device, ...args], {
    stdio:gated ? ['pipe','pipe','pipe','ipc'] : 'pipe', timeout:15000, killSignal:'SIGKILL'
  })
  let stdout = '', stderr = ''
  p.stdout.on('data', b => { stdout += b })
  p.stderr.on('data', b => { stderr += b })
  const done = once(p,'close').then(([status, signal]) => {
    assert.ok(![secret, speech].some(value => (stdout+stderr).includes(value)), 'sensitive field printed')
    return { status, signal, stdout }
  })
  if (rows !== undefined) p.stdin.end(typeof rows === 'string' ? rows : JSON.stringify(rows))
  else p.stdin.end()
  return { p, done }
}

async function refuse(f, input, args) {
  const { status, signal } = await start(f,input,args).done
  assert.equal(signal,null)
  assert.notEqual(status,0)
  assert.equal(existsSync(join(f.out,'manifest.json')),false)
}

function verify(out, row) {
  const id = row.entry.occurrence
  const manifest = JSON.parse(readFileSync(join(out,'manifest.json'),'utf8'))
  assert.deepEqual(manifest, [[id,row.entrySha256,row.receiptSha256]])
  assert.deepEqual(readFileSync(join(out,id+'.entry')),Buffer.from(JSON.stringify(row.entry)))
  assert.deepEqual(readFileSync(join(out,id+'.receipt')),Buffer.from(row.receiptBytes))
}

test('transfer exposes the redacted enrollment and preserves exact local evidence once', async t => {
  for (const leg of ['seed','desktop','phone']) {
    const f = setup(t,leg)
    const prepared = await start(f,undefined,['--prepare']).done
    assert.equal(prepared.status,0)
    assert.deepEqual(JSON.parse(prepared.stdout),f.prepared)
    const row = record(f)
    if (leg !== 'seed') {
      for (const change of [{occurrence:'desktop-seed'}, {parents:[]}, {frontier:{}},
        {sequence:leg==='desktop'?1:2}]) await refuse(f,[record(f,change)])
    }
    const saved = await start(f,[row]).done
    assert.equal(saved.status,0)
    assert.equal(JSON.parse(saved.stdout),1)
    verify(f.out,row)
    const second = await start(f,[record(f,{value:'replacement'})]).done
    assert.notEqual(second.status,0)
    verify(f.out,row)
  }
})

test('bad enrollment, crossed device, corrupt replay and missing disconnect refuse preparation', async t => {
  const f = setup(t, 'phone')
  const args = ['--prepare']
  await refuse(f,undefined,[...args,'--seed'])
  for (const change of [{principal:'t3210-desktop'}, {client:'wrong'}, {origin:'wrong'},
    {incarnation:'2'}, {nextSequence:0}, {encounter:'wrong'}]) {
    f.put('enrollment',{...f.source,...change})
    await refuse(f,undefined,args)
  }
  f.put('enrollment',f.source)
  const entries = [{...f.disconnect.entries[0],receiptSha256:sha('corrupt')}]
  for (const change of [{principal:'t3210-desktop'}, {readback:{count:1,sha256:sha('wrong')}},
    {observedAt:f.visible.observedAt-1}, {heads:['unknown']}, {frontier:{}}, f.visible,
    {entries,readback:{count:1,sha256:sha(JSON.stringify(entries))}}]) {
    f.put('disconnect',{...f.disconnect,...change})
    await refuse(f,undefined,args)
  }
  rmSync(join(f.dir,'disconnect.json'))
  await refuse(f,undefined,args)
})

test('rejects malformed, misattributed, oversized and stale entries before publication', async t => {
  const f = setup(t)
  const good = record(f)
  for (const input of ['{', [], [good,good], [{...good,entrySha256:sha('wrong')}],
    [{...good,receiptSha256:sha('wrong')}], [{...good,receiptBytes:[-1,...good.receiptBytes]}]]) {
    await refuse(f,input)
  }
  for (const change of [{origin:'wrong'}, {body:'forbidden'}, {kind:'effect'}, {sequence:2},
    {occurrence:'invalid/name'}, {occurrence:'x'.repeat(161)}, {value:'x'.repeat(17000)},
    {parents:['self','self']}, {frontier:{other:0}}]) {
    await refuse(f,[record(f,change)])
  }
  for (const change of [{principal:'wrong'}, {person:'other'}, {durability:'retained'}, {sequence:2}]) {
    await refuse(f,[record(f,{},change)])
  }
  assert.equal(existsSync(f.out),false)
})

test('one concurrent winner, no torn evidence, no reuse after interrupted publication', { timeout:180000 }, async t => {
  for (let i=0; i<rounds; i++) {
    const f = setup(t)
    const first = record(f)
    const contenders = [first,first,record(f,{value:'different'})]
    const jobs = [...contenders.map(row=>start(f,[row],[],barrier)),start(f,undefined,['--prepare'],barrier)]
    await Promise.all(jobs.map(({p})=>once(p,'message')))
    jobs.forEach(({p})=>p.send('go'))
    // Poll only the manifest. Its appearance must mean both matching files
    // are already complete and stay byte-identical through all loser exits.
    let finished = false
    const done = Promise.all(jobs.map(j=>j.done)).finally(()=>{finished=true})
    let observed
    while (!finished) {
      if (existsSync(join(f.out,'manifest.json'))) {
        const [[,digest]] = JSON.parse(readFileSync(join(f.out,'manifest.json'),'utf8'))
        observed ??= contenders.find(row=>row.entrySha256===digest)
        assert.ok(observed)
        verify(f.out,observed)
      }
      await new Promise(resolve=>setTimeout(resolve,5))
    }
    const results = await done
    const winners = results.slice(0,3).flatMap((r,index)=>r.status===0?[index]:[])
    assert.equal(winners.length,1)
    assert.equal(results[3].status,0)
    assert.deepEqual(JSON.parse(results[3].stdout),{ enrollment:f.enrollment,nextSequence:1,parents:[],frontier:{} })
    verify(f.out,contenders[winners[0]])

    for (const suffix of ['.entry','.pending']) {
      const abandoned = setup(t)
      const row = record(abandoned)
      const interrupted = await start(abandoned,[row],[],crash(suffix)).done
      assert.equal(interrupted.signal,'SIGKILL')
      const expected = [row.entry.occurrence+'.entry']
      if (suffix === '.pending') expected.push('.pending',row.entry.occurrence+'.receipt')
      assert.deepEqual(readdirSync(abandoned.out).sort(),expected.sort())
      await refuse(abandoned,[record(abandoned,{value:'replacement'})])
      assert.deepEqual(readFileSync(join(abandoned.out,row.entry.occurrence+'.entry')),Buffer.from(JSON.stringify(row.entry)))
    }
  }
})
