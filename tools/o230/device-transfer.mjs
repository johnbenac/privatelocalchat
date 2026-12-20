// Runs inside the private controller directory after signature, generation and
// enrollment checks. No network or session credentials. One operation per step.
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isDeepStrictEqual as equal, parseArgs } from 'node:util'

const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const check = valid => { if (!valid) throw Error('refused') }
const id = x => typeof x === 'string' && x.trim() && x.length <= 256
const positive = n => Number.isSafeInteger(n) && n > 0
const json = JSON.stringify
const blank = { parents: [], frontier: {} }

function verifyRecord(scope, baseline, sequence, entry, receipt, entrySha256, receiptSha256) {
  const { person, encounter, principal, client: origin, incarnation } = scope
  const { occurrence, value } = entry
  check(typeof occurrence === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,159}$/.test(occurrence))
  check(typeof value === 'string' && value.trim() && receipt.length <= 16384)
  const expected = { occurrence, origin, incarnation, sequence, kind: 'speech', value, ...baseline }
  check(json(entry) === json(expected) && Buffer.byteLength(json({ ...expected, participant: principal })) <= 16384)
  check(sha(json(entry)) === entrySha256 && sha(receipt) === receiptSha256)
  const { at } = JSON.parse(receipt)
  check(positive(at) && receipt.equals(Buffer.from(json({ durability: 'local', person, encounter,
    principal, origin, incarnation, occurrence, sequence, entrySha256, at }))))
}

function decode(data) {
  const bytes = Buffer.from(data, 'base64')
  check(bytes.toString('base64') === data)
  return bytes
}

function observe(view, enrollment) {
  const { entries, readback, heads, frontier } = view
  check(view.kind === 't3210-visible/1' && view.principal === enrollment.principal &&
    positive(view.observedAt) && Array.isArray(entries) && entries.length <= 1 &&
    readback.count === entries.length && readback.sha256 === sha(json(entries)))
  if (!entries.length) {
    check(equal(heads, []) && equal(frontier, {}))
    return null
  }
  // The only permitted predecessor in this exercise is the acknowledged desktop seed.
  const row = entries[0]
  const bytes = decode(row.entryBytesB64)
  const entry = JSON.parse(bytes)
  check(bytes.equals(Buffer.from(json(entry))))
  const scope = { ...enrollment, principal: 't3210-desktop', client: 't3210-desktop-client' }
  verifyRecord(scope, blank, 1, entry, decode(row.receiptBytesB64), row.entrySha256, row.receiptSha256)
  check(equal(heads, [entry.occurrence]) && equal(frontier, { [scope.client]: 1 }))
  return { parents: heads, frontier }
}

function prepare(root, device, seed) {
  check(['desktop', 'phone'].includes(device) && (!seed || device === 'desktop'))
  const read = name => JSON.parse(readFileSync(join(root, 'in', device, name + '.json')))
  const account = read('enrollment')
  const { person, encounter, principal, client, incarnation } = account
  check(account.kind === 't3210-enrollment/1' && id(person) && encounter === 't3210-offline' &&
    principal === 't3210-' + device && client === principal + '-client' && account.origin === client &&
    incarnation === '1' && account.nextSequence === 1 && id(account.sessionRef) && positive(account.generation))
  const enrollment = { person, encounter, principal, client, incarnation }
  const visible = read('visible')
  const initial = observe(visible, enrollment)
  if (seed) {
    check(!initial)
    return { enrollment, nextSequence: 1, ...blank }
  }
  const disconnect = read('disconnect')
  const baseline = observe(disconnect, enrollment)
  check(baseline && disconnect.observedAt >= visible.observedAt &&
    (!initial || equal(visible.entries, disconnect.entries)))
  return { enrollment, nextSequence: device === 'desktop' ? 2 : 1, ...baseline }
}

function publish(root, step, prepared, records) {
  check(Array.isArray(records) && records.length === 1)
  const { entry, receiptBytes, entrySha256, receiptSha256 } = records[0]
  check(Array.isArray(receiptBytes) && receiptBytes.length <= 16384 &&
    receiptBytes.every(n => Number.isInteger(n) && n >= 0 && n <= 255))
  const receipt = Buffer.from(receiptBytes)
  const { enrollment, nextSequence, parents, frontier } = prepared
  verifyRecord(enrollment, { parents, frontier }, nextSequence, entry, receipt, entrySha256, receiptSha256)
  check(!parents.includes(entry.occurrence))
  const out = join(root, 'out')
  mkdirSync(out, { recursive: true, mode: 0o700 })
  const dir = join(out, step)
  mkdirSync(dir, { mode: 0o700 })
  const write = (file, data) => writeFileSync(join(dir, file), data, { mode: 0o400, flag: 'wx', flush: true })
  write(entry.occurrence + '.entry', json(entry))
  write(entry.occurrence + '.receipt', receipt)
  // Manifest presence is the completion signal. An interrupted directory is
  // evidence of an unknown outcome and must never be reused automatically.
  write('.pending', json([[entry.occurrence, entrySha256, receiptSha256]]))
  linkSync(join(dir, '.pending'), join(dir, 'manifest.json'))
  unlinkSync(join(dir, '.pending'))
  return records.length
}

try {
  const { values: args } = parseArgs({ options: {
    root: { type: 'string' }, device: { type: 'string' },
    seed: { type: 'boolean' }, prepare: { type: 'boolean' }
  } })
  const result = prepare(args.root, args.device, args.seed)
  console.log(json(args.prepare ? result :
    publish(args.root, args.seed ? 'seed' : args.device, result, JSON.parse(readFileSync(0)))))
} catch {
  console.error('T3210 transfer refused. Preserve any partial output for controller review.')
  process.exitCode = 1
}
