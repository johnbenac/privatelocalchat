import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { compareDesign } from './compare-design.mjs'
import { mapDesign, classify, assemble } from './local-leg-core.mjs'

const option = value => ({ type: 'string', default: value })
const { values: { kit, archive, weights, scratch, out } } = parseArgs({ options: {
  kit: option('/var/lib/cosmoshot/plc-t2593b/kit/kit.tar.gz'),
  archive: option('/var/lib/cosmoshot/infra-ready-20261215/t2600-final/final.tar.gz'),
  weights: option('/media/Atelier/ai-models/llm-gguf/phone/qwen3.5-2b-phone'),
  scratch: { type: 'string' },
  out: { type: 'string' }
} })
if (!out) throw Error('Use --out NEW_DIRECTORY')
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const encoded = value => Buffer.byteLength(JSON.stringify(value))
const pins = {
  node: process.version, playwright: createRequire(import.meta.url)('playwright/package.json').version,
  chromium: '147.0.7727.15', kit: 'sonalon/sonalon-t2607-browser-local',
  revision: '27541f33747a0048ef7fbbd244c72b4e54debd4d', license: 'AGPL-3.0-only',
  kitSha256: '65bb6985cf4b14d22a91edfeb32dbe561e3d9c912cd1525c8e01e2fe3659b1fe',
  archiveSha256: 'da08665120e8db9f2620bd55a807d990a27d8f37b7640ad54ed90537fb9bdee8',
  rowan: '861f2387c95ce2dae5c776e1ac7163a96c34f4c7',
  model: 'Qwen3.5-2B Q4_0 wllama v1q CPU/WASM',
  sources: Object.fromEntries(['local-leg.mjs', 'local-leg-core.mjs', 'compare-design.mjs']
    .map(file => [file, sha(readFileSync(new URL(file, import.meta.url)))]))
}
assert.equal(pins.node, 'v22.24.0')
assert.equal(pins.playwright, '1.59.1')
// scratch holds the extracted kit, the profile and its 1.2 GB of OPFS weights: by default beside --out, on disk
const root = mkdtempSync(join(resolve(scratch ?? dirname(resolve(out))), 'plc-local-'))
process.env.TMPDIR = root
const kitDir = join(root, 'kit')
const designFile = join(root, 'rowan.json')
const started = Date.now()
const timings = []
const requests = [], views = [], transitions = [], refusals = [], attempts = []
let context, server, page, origin, phase = 'prepare', journal, mapped
const limits = {
  phone: 'Desktop only. No mobile claim. Real phone gap: Infra T2606 feasibility, PLC T2616 repeat.',
  speech: 'A committed local model utterance from Offer a turn. No text-to-speech audio.',
  profile: 'Synthetic data. One shared profile issuer. Distinct issuer/person pairs and holdings. No migration.',
  storage: 'Shared journal budget. Browser data loss can erase both people. No exhaustion test.',
  network: 'Loopback only. Server stopped and Chromium offline. No external coordinator, API fallback or reconnect.',
  lifecycle: 'Explicit suspension and orderly restart. No OS suspension or crash test.',
  installTimeoutMs: 1200000, turnTimeoutMs: 900000, maxOffers: 3, generationLimit: 48
}
async function prepare() {
  const bytes = readFileSync(kit), source = readFileSync(archive)
  assert.equal(sha(bytes), pins.kitSha256)
  assert.equal(sha(source), pins.archiveSha256)
  mkdirSync(kitDir)
  execFileSync('tar', ['-xzf', '-', '-C', kitDir], { input: bytes })
  const folder = 'cosmogenitor/packages/o230-authored-design'
  execFileSync('tar', ['-xzf', '-', '-C', root, folder, 'fabric', 'contracts'], { input: source })
  const read = file => readFileSync(join(root, folder, file))
  const json = file => JSON.parse(read(file))
  const { validateReceivedDraft } = await import(join(root, 'fabric/spine/draft-receiver-node.mjs'))
  const draft = json('design.json'), expected = json('expectations.json')
  const comparison = await compareDesign(json('manifest.json'), read, draft, expected, validateReceivedDraft)
  assert.equal(expected.displayName, 'Rowan')
  const dedicated = expected.individuals.filter(row => row.kind === 'dedicated')
  assert.equal(dedicated.length, 2)
  mapped = mapDesign(draft)
  const file = JSON.stringify(mapped, null, 2) + '\n'
  writeFileSync(designFile, file)
  assert.equal(readFileSync(join(kitDir, 'SONALON-SOURCE-REVISION'), 'utf8').trim(), pins.revision)
  journal = await import(join(kitDir, 'client/journal.mjs'))
  pins.binding = journal.BINDING
  const list = readFileSync(join(kitDir, 'model-files.tsv'), 'utf8')
  pins.listSha256 = sha(list)
  pins.weights = list.trim().split('\n').map(line => {
    const [digest, name] = line.split('\t')
    const shard = readFileSync(join(weights, name))
    assert.equal(sha(shard), digest)
    return { name, sha256: digest, bytes: shard.length }
  })
  assert.equal(new Set(pins.weights.map(w => w.name)).size, 13)
  return { ...comparison, manifestSha256: sha(read('manifest.json')), dedicated: dedicated.length,
    id: mapped.id, name: mapped.name, fileSha256: sha(file), instructionSha256: sha(mapped.instruction),
    source: 'Kit README mapping of authored premise, temperament and voice with its exact visitor sentence.' }
}

async function stop() {
  if (!server || server.exitCode !== null || server.signalCode !== null) return
  const exited = once(server, 'exit')
  server.kill('SIGTERM')
  const [, signal] = await exited
  assert.equal(signal, 'SIGTERM')
  return signal
}

async function launch(offline) {
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    headless: true, offline, env: { ...process.env, HOME: root, XDG_CACHE_HOME: root, XDG_CONFIG_HOME: root },
    args: ['--disable-background-networking', '--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1']
  })
  assert.equal(context.browser().version(), pins.chromium)
  const log = new Map()
  context.on('request', request => {
    const row = { phase, ...classify(request.url(), origin), workerRequest: !!request.serviceWorker(),
      method: request.method(), source: 'pending' }
    log.set(request, row)
    requests.push(row)
  })
  context.on('response', response => {
    const row = log.get(response.request())
    row.source = response.fromServiceWorker() ? 'service-worker' : 'network'
    row.status = response.status()
  })
  context.on('requestfailed', request => { log.get(request).source = 'failed' })
  await context.route('**/*', route => classify(route.request().url(), origin).allowed ?
    route.continue() : route.abort())
  page = context.pages()[0]
}
async function ready(offline = false) {
  await page.waitForFunction(() => !!window.t2607)
  assert.equal(await page.evaluate(() => crossOriginIsolated && !!navigator.serviceWorker.controller), true)
  assert.equal(await page.evaluate(() => navigator.onLine), !offline)
}
async function measure() {
  return page.evaluate(async () => {
    async function size(dir) {
      let bytes = 0
      for await (const handle of dir.values()) {
        bytes += handle.kind === 'file' ? (await handle.getFile()).size : await size(handle)
      }
      return bytes
    }
    const storage = navigator.storage
    return { estimate: await storage.estimate(), persisted: await storage.persisted(),
      opfsBytes: await size(await storage.getDirectory()) }
  })
}
async function click(name, expected = ['Ready.']) {
  const start = Date.now()
  await page.getByRole('button', { name, exact: true }).click()
  await page.waitForFunction(() => !document.querySelector('button').disabled, null,
    { timeout: name === 'Install local model' ? limits.installTimeoutMs : limits.turnTimeoutMs })
  const status = await page.getByRole('status').textContent()
  const ms = Date.now() - start
  timings.push({ phase, name, ms })
  console.log(phase, name, ms, expected.includes(status) ? status : 'unexpected status')
  assert.ok(expected.includes(status))
  return { status, ms }
}
const selection = async () => JSON.parse(await page.locator('select').inputValue())
const read = key => page.evaluate(k => window.t2607.journal.read(k), key)
async function inspect(key, expected) {
  const current = await read(key)
  if (expected) assert.deepEqual(current, expected)
  assert.deepEqual(await selection(), key)
  assert.deepEqual(Object.fromEntries(new URL(page.url()).searchParams), key)
  const { person: p, records } = current
  assert.deepEqual(p.designRecord, mapped)
  assert.equal(p.design, mapped.id)
  assert.equal(p.mode, 'dedicated')
  assert.equal(p.sequence, records.length)
  assert.equal(p.head, records.at(-1)?.entry.id ?? null)
  const lines = records.map(({ entry }) =>
    (entry.speaker === p.person ? mapped.name : 'Visitor') + ': ' + entry.value)
  assert.deepEqual(await page.locator('ol li').allTextContents(), lines)
  const shell = await page.locator('body').getAttribute('data-shell')
  assert.equal(await page.locator('h1').textContent(), mapped.name + (shell === 'notes' ? ' Notes' : ''))
  views.push({ phase, shell, ...key, generation: p.generation, state: p.state,
    ids: records.map(r => r.entry.id), displayMatches: true })
  return current
}
async function select(key, expected) {
  await page.locator('select').selectOption(JSON.stringify(key))
  await page.waitForFunction(id => document.querySelector('#identity').textContent.endsWith(id), key.person)
  await inspect(key, expected)
}
async function transition(key, action, state) {
  const before = await read(key)
  await click(action)
  const after = await inspect(key)
  assert.deepEqual(after.records, before.records)
  assert.equal(after.person.state, state)
  assert.equal(after.person.generation, before.person.generation + 1)
  transitions.push({ phase, ...key, action, state, generation: after.person.generation, head: after.person.head })
  return after
}
async function exchange(key, words) {
  const prior = await read(key)
  await page.getByRole('textbox').fill(words)
  await click('Record words')
  const before = await inspect(key)
  assert.deepEqual(before.records.slice(0, -1), prior.records)
  const visitor = before.records.at(-1).entry
  assert.equal(visitor.value, words)
  assert.equal(visitor.speaker, before.person.visitor)
  for (let n = 1; n <= limits.maxOffers; n++) {
    const result = await click('Offer a turn', ['Ready.', 'No speech was offered.'])
    const after = await inspect(key)
    const attempt = { phase, ...key, n, ...result, occurrence: null }
    attempts.push(attempt)
    if (result.status !== 'Ready.') {
      assert.deepEqual(after, before)
      continue
    }
    assert.deepEqual(after.records.slice(0, -1), before.records)
    const reply = after.records.at(-1).entry
    assert.equal(reply.speaker, key.person)
    assert.equal(reply.generation, before.person.generation)
    assert.ok(reply.value.trim())
    attempt.occurrence = reply.id
    return after
  }
  throw Error('No committed reply')
}

async function summarize({ person: p, records }) {
  const { issuer, person, holding, conversation, audience, visitor, generation } = p
  const rows = []
  for (const { entry, receipt } of records) {
    for (const field of ['issuer', 'person', 'conversation', 'audience', 'encounter']) {
      assert.equal(entry[field], p[field])
    }
    assert.equal(entry.sequence, rows.length + 1)
    assert.equal(entry.kind, 'speech')
    assert.deepEqual(receipt, { disposition: 'admitted', durability: 'local',
      occurrence: entry.id, digest: await journal.digest(entry) })
    rows.push({ ...receipt, sequence: entry.sequence, speaker: entry.speaker, generation: entry.generation,
      words: entry.value, bytes: encoded({ entry, receipt }) })
  }
  const designBytes = encoded(p.designRecord)
  return { issuer, person, holding, conversation, audience, visitor, generation, design: p.design,
    name: p.designRecord.name, instructionSha256: sha(p.designRecord.instruction), records: rows,
    designBytes, usedBytes: rows.reduce((total, row) => total + row.bytes, designBytes) }
}

async function run() {
  const design = await prepare()
  server = spawn(process.execPath, [join(kitDir, 'serve.mjs'), resolve(weights), '0', '--design', designFile],
    { stdio: ['ignore', 'pipe', 'ignore'] })
  const [line] = await Promise.race([once(server.stdout, 'data'), once(server, 'exit')])
  const desk = String(line).trim()
  assert.match(desk, /^http:\/\/127\.0\.0\.1:\d+\/index\.html$/)
  origin = new URL(desk).origin
  phase = 'install'
  await launch(false)
  await page.goto(desk)
  await ready()
  const storage = { before: await measure(), capacityBytes: journal.JOURNAL_CAPACITY_BYTES }
  assert.equal(storage.capacityBytes, 1048576)
  await click('Install local model')
  storage.after = await measure()
  assert.ok(storage.after.opfsBytes >= pins.weights.reduce((sum, w) => sum + w.bytes, 0))

  phase = 'online'
  async function create() {
    await click('Create dedicated person')
    const key = await selection()
    const initial = await inspect(key)
    assert.equal(initial.records.length, 0)
    await transition(key, 'Start', 'running')
    return key
  }
  const a = await create(), b = await create()
  assert.equal(a.issuer, b.issuer)
  assert.notEqual(a.person, b.person)
  const first = await read(a), second = await read(b)
  for (const field of ['holding', 'conversation', 'audience', 'visitor']) {
    assert.ok(first.person[field] && second.person[field])
    assert.notEqual(first.person[field], second.person[field])
  }
  await select(a, first)
  const one = await exchange(a, 'My red kite is tangled in an oak. What should I do?')
  await select(b, second)
  const two = await exchange(b, 'My blue boat is on the lake. What should I pack?')
  await select(a, one)
  await page.getByRole('link', { name: 'Open notes shell' }).click()
  await ready()
  await inspect(a, one)
  await select(b, two)
  await page.getByRole('link', { name: 'Open desk shell' }).click()
  await ready()
  await inspect(b, two)
  await select(a, one)
  const saved = page.url()
  const suspended = await transition(a, 'Suspend', 'suspended')
  async function refuse(action, code, expected) {
    const { status } = await click(action, [code])
    refusals.push({ ...a, action, code: status, generation: expected.person.generation })
    await inspect(a, expected)
  }
  await refuse('Offer a turn', 'person_inactive', suspended)
  const resumed = await transition(a, 'Start', 'running')
  await refuse('Try unapproved copy', 'copy_authority_required', resumed)
  const closed = await transition(a, 'Close', 'closed')

  phase = 'cut'
  const cut = { serverExit: await stop() }
  await context.setOffline(true)
  await ready(true)
  cut.offline = true
  const browser = context.browser()
  await context.close()
  assert.ok(!browser.isConnected())
  cut.browserDisconnected = true

  phase = 'restart'
  const restart = Date.now()
  await launch(true)
  await page.goto(saved)
  await ready(true)
  await inspect(a, closed)
  timings.push({ phase, name: 'Cold reopen', ms: Date.now() - restart })
  await transition(a, 'Start', 'running')
  phase = 'offline'
  const spoken = await exchange(a, 'The wind has stopped. How can I get the kite down now?')
  phase = 'reload'
  await page.reload()
  await ready(true)
  await inspect(a, spoken)
  await select(b, two)
  await select(a, spoken)
  storage.final = await measure()
  const people = await Promise.all([summarize(spoken), summarize(two)])
  storage.usedBytes = people.reduce((sum, p) => sum + p.usedBytes, 0)
  assert.ok(storage.usedBytes <= storage.capacityBytes)
  await context.close()
  assert.ok(requests.every(r => r.allowed && r.source !== 'pending'))
  for (const stage of ['restart', 'offline', 'reload']) {
    const rows = requests.filter(r => r.phase === stage)
    assert.ok(rows.every(r => r.source !== 'network'))
    if (stage !== 'offline') assert.ok(rows.some(r => r.path === 'index.html' && r.source === 'service-worker'))
  }
  assert.equal(requests.filter(r => r.path === 'design.json' && r.status === 200).length, 2)
  const cpu = cpus()
  const device = { cpu: cpu[0].model, logicalCores: cpu.length, ramBytes: totalmem(), os: platform(),
    kernel: release(), architecture: arch(), browser: 'Chromium', headless: true }
  const scenarios = { design: true, dedicated: true, scopedHistory: true, suspension: true, copyRefused: true,
    networkCut: true, restart: true, offlineSpeech: true, reload: true }
  const receipt = assemble({ pass: true, scenarios, pins, design, device, storage, people, views,
    transitions, refusals, attempts, cut, requests, timings, limits, started, elapsedMs: Date.now() - started })
  mkdirSync(out)
  writeFileSync(join(out, 'receipts.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' })
  writeFileSync(join(out, 'witness.md'), [
    '# Browser-local Rowan witness · PASS', '',
    'Two dedicated people shared one issuer and kept separate histories in desk and notes.',
    'Each spoke online. Suspension and unapproved copying gave the expected refusals.',
    'With the server stopped, Chromium reopened the same profile offline.',
    'The first person spoke again. Both histories survived reload.', '',
    limits.speech, limits.phone, limits.storage,
    'See receipts.json for the device, pins, checks, timings and request sources.', ''
  ].join('\n'), { flag: 'wx' })
  console.log('PASS', receipt.elapsedMs)
}

try {
  await run()
} catch (error) {
  console.error('Browser-local failure', phase, error.name, error.code ?? '',
    error.stack?.split('\n').find(line => line.includes('local-leg.mjs:')))
  process.exitCode = 1
} finally {
  try { await context?.close() }
  finally {
    try { await stop() }
    finally { rmSync(root, { recursive: true, force: true }) }
  }
}
