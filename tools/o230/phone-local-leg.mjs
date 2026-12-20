// T2616: the browser-local person (Sonalon's T2607 kit with Rowan's design) on the real iPhone.
//   node tools/o230/phone-local-leg.mjs --out NEW_DIRECTORY [--kit FILE --kit-sha SHA --weights DIR --tier T]
// The kit is served at one public HTTPS name through a logging pass-through on a loopback port;
// the phone is steered through Infra's session.sh and cut off whole (boiler test AP) for the
// cold reload and the offline turn. A receipt is written whether or not the phone gets through.
import assert from 'node:assert/strict'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, request } from 'node:http'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { parseArgs } from 'node:util'
import { mapDesign } from './local-leg-core.mjs'
import { createPageAsync } from './phone-async.mjs'

const { values: options } = parseArgs({ options: {
  lane: { type: 'string', default: '/var/lib/cosmoshot/t2616-plc-20261216' },
  out: { type: 'string' },
  // tmpfs: the root disk is shared and busy (Infra, 16 Dec 2026)
  scratch: { type: 'string', default: '/var/lib/cosmoshot/scratch-mem' },
  kit: { type: 'string', default: '/var/lib/cosmoshot/plc-t2593b/kit/kit.tar.gz' },
  'kit-sha': { type: 'string', default: '65bb6985cf4b14d22a91edfeb32dbe561e3d9c912cd1525c8e01e2fe3659b1fe' },
  archive: { type: 'string', default: '/var/lib/cosmoshot/infra-ready-20261215/t2600-final/final.tar.gz' },
  weights: { type: 'string', default: '/media/Atelier/ai-models/llm-gguf/phone/qwen3.5-2b-phone' },
  tier: { type: 'string' },
  origin: { type: 'string', default: 'https://plc-t2616-local.benac.dev' },
  port: { type: 'string', default: '26161' },
  session: { type: 'string', default: '/var/lib/cosmoshot/t2616-plc-20261216/tools/session.sh' },
  'install-minutes': { type: 'string', default: '25' },
  'turn-minutes': { type: 'string', default: '15' }
} })
if (!options.out) throw Error('Use --out NEW_DIRECTORY')
const lane = options.lane
const out = resolve(options.out)
const origin = options.origin
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const local = file => readFileSync(new URL(file, import.meta.url))
const run = promisify(execFile)
const pins = {
  node: process.version, kitSha256: options['kit-sha'], tier: options.tier ?? 'kit default',
  archiveSha256: 'da08665120e8db9f2620bd55a807d990a27d8f37b7640ad54ed90537fb9bdee8',
  instructionSha256: '65b8323f7e61c62f7679e6ec66456a26290d6642931823e1961309eda693f9c9',
  sources: Object.fromEntries(['phone-local-leg.mjs', 'local-leg-core.mjs', 'phone-async.mjs'].map(f => [f, sha(local(f))]))
}
assert.equal(pins.node, 'v22.24.0')
const root = mkdtempSync(join(resolve(options.scratch ?? dirname(out)), 'plc-phone-local-'))
const kitDir = join(root, 'kit')
let phase = 'prepare'
const timings = [], requests = [], cuts = [], attempts = [], observations = {}

function prepare() {
  const kit = readFileSync(options.kit), archive = readFileSync(options.archive)
  assert.equal(sha(kit), pins.kitSha256)
  assert.equal(sha(archive), pins.archiveSha256)
  mkdirSync(kitDir)
  execFileSync('tar', ['-xzf', options.kit, '-C', kitDir], { stdio: 'pipe' })
  const folder = 'cosmogenitor/packages/o230-authored-design'
  execFileSync('tar', ['-xzf', options.archive, '-C', root, folder + '/design.json'], { stdio: 'pipe' })
  const mapped = mapDesign(JSON.parse(readFileSync(join(root, folder, 'design.json'))))
  assert.equal(sha(mapped.instruction), pins.instructionSha256)
  writeFileSync(join(root, 'rowan.json'), JSON.stringify(mapped, null, 2) + '\n')
  pins.revision = readFileSync(join(kitDir, 'SONALON-SOURCE-REVISION'), 'utf8').trim()
  const list = readFileSync(join(kitDir, 'model-files.tsv'), 'utf8')
  pins.modelFilesSha256 = sha(list)
  pins.weights = list.trim().split('\n').map(line => line.split('\t')).map(([sha256, name]) => ({ name, sha256 }))
  return { id: mapped.id, name: mapped.name, instructionSha256: sha(mapped.instruction) }
}

// Every request that reaches the kit, with the phase it arrived in.
function passThrough(target) {
  const server = createServer((req, res) => {
    const row = { phase, at: Date.now(), method: req.method, path: req.url.split('?')[0], range: !!req.headers.range }
    requests.push(row)
    const upstream = request({ host: '127.0.0.1', port: target, path: req.url, method: req.method, headers: req.headers }, answer => {
      row.status = answer.statusCode
      res.writeHead(answer.statusCode, answer.headers)
      answer.pipe(res)
    })
    upstream.on('error', () => { if (!res.headersSent) res.writeHead(502).end() })
    req.pipe(upstream)
  })
  return server
}

const tool = async (args, timeout = 120000) => (await run(options.session, args, { encoding: 'utf8', timeout })).stdout
async function phone(command) {
  const answer = JSON.parse((await tool(['ctl', JSON.stringify(command)], ((command.t ?? 40) + 40) * 1000)).trim())
  if (answer.error) throw Error('phone ' + command.op + ': ' + answer.error.split(':')[0])
  return answer
}
const js = async (script, args = []) => (await phone({ op: 'js', script, args })).value
// Never execute_async_script on the phone: it answers a counter, not the result (phone-async.mjs).
const pageAsync = createPageAsync(phone)
const ajs = (body, args = [], t = 60) => pageAsync(body, args, t)
const sleep = ms => new Promise(r => setTimeout(r, ms))

// The whole-device cut lasts at most 300 s and cannot be re-armed while on: renew it just before
// it lapses (uncut, cut) and record each gap.
const cut = {
  on: false, since: 0,
  async start() {
    await tool(['cut', '300', 'reject'])
    this.on = true
    this.since = Date.now()
    cuts.push({ phase, on: new Date(this.since) })
  },
  async keep() {
    if (!this.on || Date.now() - this.since < 280000) return
    const gapStart = Date.now()
    await tool(['uncut'])
    await tool(['cut', '300', 'reject'])
    this.since = Date.now()
    cuts.at(-1).off = new Date(gapStart)
    cuts.push({ phase, on: new Date(this.since), renewedAfterGapMs: this.since - gapStart })
  },
  async stop() {
    if (!this.on) return
    await tool(['uncut'])
    this.on = false
    cuts.at(-1).off = new Date()
  }
}

// A new page has a new time origin, seconds later. Safari's performance.timeOrigin also drifts by
// hundredths of a millisecond within one page (seen on the 15 Pro, 20 Dec 2026: .26 to .56 in 40 s),
// so an exact comparison reads a live page as reloaded.
const newPage = (later, earlier) => Math.abs(later - earlier) > 1000
const probe = 'const s = document.querySelector("[role=status]");' +
  'return { status: s && s.textContent, busy: !!document.querySelector("form button")?.disabled,' +
  ' timeOrigin: performance.timeOrigin, kit: !!window.t2607 }'
// A trusted tap first. Safari's automation refuses a touch whose page position is below the first
// screen height (TargetOutOfBounds, whatever the scroll; seen on the 15 Pro, 20 Dec 2026, when the
// restored journal pushed the buttons down): then the button is clicked by script, and recorded.
async function press(value) {
  const selector = 'button[value="' + value + '"]'
  const answer = JSON.parse((await tool(['ctl', JSON.stringify({ op: 'tap', selector })], 80000)).trim())
  if (!answer.error) return
  if (!/TargetOutOfBounds/.test(answer.error)) throw Error('phone tap: ' + answer.error.split(':')[0])
  await js('document.querySelector(arguments[0]).click(); return true', [selector])
  ;(observations.scriptClicks ??= []).push({ phase, value })
}
async function act(value, expected, minutes) {
  const before = await js(probe)
  const start = Date.now()
  await press(value)
  let state
  for (const end = start + minutes * 60000; ; await sleep(value === 'install' ? 15000 : 5000)) {
    await cut.keep()
    state = await js(probe)
    if (newPage(state.timeOrigin, before.timeOrigin) || !state.kit) {
      observations.reloadedDuring = value
      throw Error('page reloaded during ' + value + ' (a browser content process end, probably memory)')
    }
    if (!state.busy && state.status !== 'Working…') break
    if (Date.now() > end) throw Error(value + ' still running after ' + minutes + ' minutes')
  }
  const ms = Date.now() - start
  timings.push({ phase, action: value, ms, status: state.status })
  if (!expected.includes(state.status)) throw Error(value + ' ended with status: ' + state.status)
  return { status: state.status, ms }
}
const readJournal = () => ajs('const k = window.t2607.selected(); return { key: k, ...(await window.t2607.journal.read(k)) }')
async function exchange(words) {
  const prior = await readJournal()
  await js('const t = document.querySelector("textarea"); t.value = arguments[0];' +
    't.dispatchEvent(new Event("input", { bubbles: true }))', [words])
  await act('speak', ['Ready.'], 2)
  const spoken = await readJournal()
  assert.equal(spoken.records.length, prior.records.length + 1)
  assert.equal(spoken.records.at(-1).entry.value, words)
  for (let n = 1; n <= 3; n++) {
    const result = await act('ask', ['Ready.', 'No speech was offered.'], Number(options['turn-minutes']))
    attempts.push({ phase, n, ...result })
    if (result.status !== 'Ready.') continue
    const after = await readJournal()
    const reply = after.records.at(-1).entry
    assert.equal(after.records.length, spoken.records.length + 1)
    assert.equal(reply.speaker, after.person.person)
    assert.ok(String(reply.value).trim())
    attempts.at(-1).occurrence = reply.id
    attempts.at(-1).words = reply.value
    return after
  }
  throw Error('no committed reply in three offers')
}
const storage = () => ajs('async function size(d) { let b = 0; for await (const h of d.values())' +
  ' b += h.kind === "file" ? (await h.getFile()).size : await size(h); return b }' +
  'const s = navigator.storage; return { estimate: await s.estimate(), persisted: await s.persisted(),' +
  ' opfsBytes: await size(await s.getDirectory()) }', [], 120)
async function ready(limitMs = 60000) {
  for (const end = Date.now() + limitMs; Date.now() < end; await sleep(2000)) {
    const s = await js('return { kit: !!window.t2607, isolated: self.crossOriginIsolated,' +
      ' controller: !!navigator.serviceWorker.controller, onLine: navigator.onLine, timeOrigin: performance.timeOrigin,' +
      ' status: document.querySelector("[role=status]")?.textContent }').catch(() => null)
    if (s?.kit && s.isolated && s.controller) return s
  }
  throw Error('the kit page did not become ready (isolated, controlled by its service worker)')
}
const summary = ({ key, person, records }) => ({ key, state: person.state, generation: person.generation,
  design: person.design, name: person.designRecord?.name, sequence: person.sequence,
  records: records.map(({ entry, receipt }) => ({ id: entry.id, speaker: entry.speaker === person.person ? 'person' : 'visitor',
    value: entry.value, disposition: receipt?.disposition, durability: receipt?.durability })) })

let kit, proxy, started = false
const startedAt = new Date()
const result = { format: 'plc-o230-phone-local/1', pass: false, origin }
async function main() {
  result.design = prepare()
  result.pins = pins
  const args = [join(kitDir, 'serve.mjs'), resolve(options.weights), '0', '--design', join(root, 'rowan.json')]
  if (options.tier) args.push('--tier', options.tier)
  kit = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'ignore'] })
  const [line] = await Promise.race([once(kit.stdout, 'data'), once(kit, 'exit')])
  const target = Number(new URL(String(line).trim()).port)
  proxy = passThrough(target)
  proxy.listen(Number(options.port), '127.0.0.1')
  await once(proxy, 'listening')
  const head = await fetch(origin + '/index.html')
  assert.equal(head.headers.get('cross-origin-embedder-policy'), 'require-corp')

  phase = 'open'
  await tool(['start', '2'])
  started = true
  const dir = join(lane, 'evidence')
  result.session = join(dir, readdirSync(dir).filter(d => d.startsWith('session-')).sort().pop())
  await phone({ op: 'get', url: origin + '/index.html' })
  result.opened = await ready().catch(async () => { await phone({ op: 'reload' }); return ready() })
  result.browser = await js('return { userAgent: navigator.userAgent, cores: navigator.hardwareConcurrency,' +
    ' width: innerWidth, height: innerHeight, dpr: devicePixelRatio }')
  result.storage = { before: await storage() }

  phase = 'install'
  await act('install', ['Ready.'], Number(options['install-minutes']))
  result.storage.installed = await storage()
  phase = 'create'
  await act('create', ['Ready.'], 2)
  await act('start', ['Ready.'], 2)
  phase = 'online'
  const online = await exchange('My red kite is tangled in an oak. What should I do?')
  await phone({ op: 'shot', name: 'online-turn' })

  phase = 'cut'
  await cut.start()
  observations.cutProbe = await ajs('try { await fetch("/index.html?probe=" + Date.now(),' +
    ' { cache: "no-store", signal: AbortSignal.timeout(10000) }); return "answered" } catch (e) { return e.name }')
  phase = 'reload'
  const before = await js('return performance.timeOrigin')
  const reloadStart = Date.now()
  await phone({ op: 'reload' })
  const reopened = await ready()
  const navigation = await js('const n = performance.getEntriesByType("navigation")[0];' +
    ' return { type: n.type, transferSize: n.transferSize, timeOrigin: performance.timeOrigin, onLine: navigator.onLine }')
  assert.ok(newPage(navigation.timeOrigin, before), 'the cold reload made a new page')
  result.coldReload = { ...navigation, controller: reopened.controller, ms: Date.now() - reloadStart }
  const restored = await readJournal()
  assert.deepEqual(summary(restored), summary(online))
  phase = 'offline'
  const offline = await exchange('The wind has stopped. How can I get the kite down now?')
  await phone({ op: 'shot', name: 'offline-turn' })
  phase = 'restore'
  await cut.stop()
  result.storage.final = await storage()
  result.people = [summary(offline)]
  assert.equal(offline.records.length, online.records.length + 2)
  // Every request that reached the kit from the cut on, and whether it fell in a renewal gap.
  const gaps = cuts.slice(1).map((c, i) => [new Date(cuts[i].off).getTime(), new Date(c.on).getTime() + 1000])
  result.whileCut = requests.filter(r => ['cut', 'reload', 'offline'].includes(r.phase)).map(r => ({
    phase: r.phase, at: new Date(r.at), path: r.path, status: r.status,
    inRenewalGap: gaps.some(([from, to]) => r.at >= from && r.at <= to) }))
  result.reachedDuringCut = result.whileCut.filter(r => !r.inRenewalGap).length
  assert.equal(result.reachedDuringCut, 0, 'a request reached the kit while the phone was cut off')
  result.pass = true
}

try {
  await main()
} catch (error) {
  result.failedPhase = phase
  result.failure = error.message.startsWith('page:') ? 'page error' : error.message
  console.error('Phone local leg stopped in', phase + ':', result.failure)
  process.exitCode = 1
} finally {
  try { await cut.stop() } catch {}
  try {
    if (started) {
      result.lockdown = readFileSync(join(result.session, 'drive.jsonl'), 'utf8').split('\n').filter(Boolean)
        .map(l => JSON.parse(l)).find(r => r.kind === 'lockdown')
      await tool(['stop'])
    }
  } catch {}
  if (proxy?.listening) await new Promise(done => proxy.close(done))
  kit?.kill('SIGTERM')
  Object.assign(result, { observations, cuts, attempts, timings,
    requests: Object.entries(Object.groupBy(requests, r => r.phase)).map(([p, rows]) => ({ phase: p, count: rows.length,
      weights: rows.filter(r => r.path.startsWith('/weights/')).length, paths: [...new Set(rows.map(r => r.path))].slice(0, 40) })),
    limits: {
      device: 'The reserved iPhone 15 Pro, Safari automation session (ephemeral website data), Infra T2617 lane.',
      network: 'Whole-device offline: boiler test-AP cut (reject), at most 300 s each, renewed with a short gap if a turn runs longer (gaps recorded).',
      input: 'Words are set in the field by script (iOS Safari does not commit automation keystrokes); buttons by trusted taps, except one below the first screen height, which Safari\'s automation refuses (clicked by script, listed in observations.scriptClicks).',
      speech: 'A committed local-model utterance from Offer a turn. No text-to-speech audio.',
      lifecycle: 'A cold page reload during the cut; no OS suspension, Safari restart or device restart.'
    },
    timing: { started: startedAt, finished: new Date() } })
  mkdirSync(out)
  writeFileSync(join(out, 'receipts.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
  rmSync(root, { recursive: true, force: true })
  if (result.pass) console.log('PASS browser-local person on the phone')
}
