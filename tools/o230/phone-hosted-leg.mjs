// T2616: phone-to-desktop client replacement on the hosted O230 fixture.
//   node tools/o230/phone-hosted-leg.mjs --out NEW_DIRECTORY
// The real iPhone (Safari, steered through Infra's session.sh) and a desktop Chromium on this host
// load the same page from one public HTTPS name, served by this process on a loopback port.
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { arch, hostname, platform, release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs, promisify } from 'node:util'
import { chromium } from 'playwright'
import { createPageAsync } from './phone-async.mjs'
import { createPageServer } from './phone-hosted-server.mjs'

const { values: options } = parseArgs({ options: {
  lane: { type: 'string', default: '/var/lib/cosmoshot/t2616-plc-20261216' },
  out: { type: 'string' },
  // tmpfs: the root disk is shared and busy (Infra, 16 Dec 2026)
  scratch: { type: 'string', default: '/var/lib/cosmoshot/scratch-mem' },
  archive: { type: 'string', default: '/var/lib/cosmoshot/infra-ready-20261215/t2600-final/final.tar.gz' },
  origin: { type: 'string', default: 'https://plc-t2616-hosted.benac.dev' },
  port: { type: 'string', default: '26162' },
  session: { type: 'string', default: '/var/lib/cosmoshot/t2616-plc-20261216/tools/session.sh' },
  cut: { type: 'string', default: '120' },
  // A second desktop Chromium plays the phone, and blocking its requests plays the cut. Not evidence.
  rehearse: { type: 'boolean', default: false }
} })
if (!options.out) throw Error('Use --out NEW_DIRECTORY')
const lane = options.lane
const out = resolve(options.out)
const publicOrigin = options.origin
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const local = file => readFileSync(new URL(file, import.meta.url))
const pins = {
  node: 'v22.24.0', playwright: '1.59.1', chromium: '147.0.7727.15',
  archive: 'da08665120e8db9f2620bd55a807d990a27d8f37b7640ad54ed90537fb9bdee8',
  sources: Object.fromEntries(['client.mjs', 'phone-page.html', 'phone-hosted-server.mjs', 'phone-hosted-leg.mjs', 'phone-async.mjs']
    .map(file => [file, sha(local(file))]))
}
assert.equal(process.version, pins.node)
assert.equal(createRequire(import.meta.url)('playwright/package.json').version, pins.playwright)
const archive = readFileSync(options.archive)
assert.equal(sha(archive), pins.archive)
const root = mkdtempSync(join(resolve(options.scratch ?? dirname(out)), 'plc-phone-hosted-'))
const state = join(root, 'state')

// Infra's tool; its JSON answer never carries the page's credentials (they stay in the pages).
// Asynchronous on purpose: the page server lives in this process, and a synchronous call would
// hold the event loop while the phone waits for that very server (a deadlock until the timeout).
const execFileAsync = promisify(execFile)
async function tool(args, timeout = 120000) {
  return (await execFileAsync(options.session, args, { encoding: 'utf8', timeout })).stdout
}
async function phone(command) {
  const answer = JSON.parse((await tool(['ctl', JSON.stringify(command)], ((command.t ?? 40) + 40) * 1000)).trim())
  if (answer.error) throw Error('phone ' + command.op + ': ' + answer.error.split(':')[0])
  return answer
}
// Never execute_async_script on the phone: it answers a counter, not the result (phone-async.mjs).
const pageAsync = createPageAsync(phone)
async function onPhone(name, input = {}) {
  let value
  try { value = await pageAsync('return await window.leg(arguments[0], arguments[1])', [name, input], 90) }
  catch (e) { throw Error('phone step ' + name + ': ' + e.message.replace(/^page: /, '')) }
  if (!value) throw Error('phone step ' + name + ': no answer')
  return value
}
async function waitFor(test, ms, what) {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise(r => setTimeout(r, 1000))) {
    try { if (await test()) return } catch {}
  }
  throw Error('timed out waiting for ' + what)
}

// The real phone through Infra's session tool.
const realPhone = {
  kind: 'iPhone Safari (Infra T2617 lane)',
  async open(url) {
    await tool(['start', '1'])
    this.started = true
    const dir = join(lane, 'evidence')
    this.dir = join(dir, readdirSync(dir).filter(d => d.startsWith('session-')).sort().pop())
    await phone({ op: 'get', url })
    await waitFor(async () => (await phone({ op: 'js', script: 'return window.legReady === true' })).value, 30000, 'the phone page')
  },
  step: async (name, input) => onPhone(name, input),
  shot: async name => { await phone({ op: 'shot', name }) },
  cut: async () => { await tool(['cut', options.cut, 'reject']) },
  uncut: async () => { await tool(['uncut']) },
  reach: async () => pageAsync("return await fetch('/.well-known/o230-person-service', { cache: 'no-store' })" +
    '.then(r => r.ok, () => false)', [], 20).catch(() => false),
  async close() {
    if (!this.started) return {}
    const log = readFileSync(join(this.dir, 'drive.jsonl'), 'utf8')
    await tool(['stop'])
    this.started = false
    const lockdown = log.split('\n').filter(Boolean).map(line => JSON.parse(line)).find(r => r.kind === 'lockdown')
    return { product: lockdown?.product, os: lockdown?.os, session: this.dir, driveLogSha256: sha(log) }
  },
  abort() { if (this.started) execFileSync(options.session, ['stop'], { stdio: 'ignore', timeout: 120000 }) }
}
// Rehearsal: a second Chromium context, its requests blocked while "cut".
function rehearsalPhone(browser) {
  let page, ctx, offline = false
  return {
    kind: 'REHEARSAL: second desktop Chromium, not a phone',
    async open(url) {
      ctx = await browser.newContext({ serviceWorkers: 'block' })
      await ctx.route('**/*', route => offline || new URL(route.request().url()).origin !== publicOrigin
        ? route.abort() : route.continue())
      page = await ctx.newPage()
      await page.goto(url)
      await page.waitForFunction(() => window.legReady === true, null, { timeout: 10000 })
    },
    step: (name, input = {}) => page.evaluate(([n, i]) => window.leg(n, i), [name, input]),
    shot: async () => {},
    cut: async () => { offline = true },
    uncut: async () => { offline = false },
    reach: () => page.evaluate(() => fetch('/.well-known/o230-person-service', { cache: 'no-store' }).then(r => r.ok, () => false)),
    close: async () => { await ctx?.close(); return {} },
    abort() {}
  }
}

let service, server, context, device, cut = false, phase = 'fixture'
async function run() {
  const started = new Date()
  execFileSync('tar', ['-xzf', '-', '-C', root], { input: archive })
  const sourcePins = readFileSync(join(root, 'SOURCE-PINS'), 'utf8')
  execFileSync(process.execPath, [join(root, 'tools/t2614/fixture-installation.mjs'), state], { cwd: root, stdio: 'pipe' })
  const { loadConfig, startService } = await import(pathToFileURL(join(root, 'tools/t2614/server.mjs')))
  const config = loadConfig(join(state, 'person-service.json'))
  service = await startService(config)
  const { invitations, sessions, operator } = JSON.parse(readFileSync(join(state, 'fixture-access.json')))
  const expectations = readFileSync(join(root, 'cosmogenitor/packages/o230-authored-design/expectations.json'))
  const expected = JSON.parse(expectations)
  const { participant: a, otherParticipant: b } = expected.replacement
  const person = 'sonalon-fixture:' + expected.replacement.residentId
  const invitation = (who, encounter) =>
    invitations.find(i => i.principal === who && i.encounter === encounter && i.person === person).handle
  const handoffs = {
    phone: { session: sessions[a], group: invitation(a, 'group'), private: invitation(a, 'private-' + a) },
    peer: { session: sessions[b], group: invitation(b, 'group'), private: invitation(b, 'private-' + b) },
    replace: { session: sessions[a], group: invitation(a, 'group') }
  }
  const secrets = [operator, ...Object.values(sessions), ...invitations.map(i => i.handle)]
  const files = new Map([['/', local('phone-page.html')], ['/client.mjs', local('client.mjs')],
    ['/expectations.json', expectations]])
  const page = createPageServer({ publicOrigin, files, upstream: 'http://127.0.0.1:' + service.port, handoffs })
  server = page.server
  server.listen(Number(options.port), '127.0.0.1')
  await once(server, 'listening')
  const discovery = await (await fetch(publicOrigin + '/.well-known/o230-person-service')).json()
  assert.equal(discovery.service, 'sonalon-reference')

  phase = 'desktop'
  process.env.TMPDIR = root
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    headless: true, serviceWorkers: 'block',
    env: { ...process.env, HOME: root, XDG_CACHE_HOME: root, XDG_CONFIG_HOME: root },
    args: ['--disable-background-networking', '--no-proxy-server']
  })
  assert.equal(context.browser().version(), pins.chromium)
  let blocked = 0
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === publicOrigin) return route.continue()
    blocked++
    return route.abort()
  })
  const desk = context.pages()[0]
  await desk.goto(publicOrigin + '/')
  await desk.waitForFunction(() => window.legReady === true, null, { timeout: 10000 })
  const onDesk = (name, input = {}) => desk.evaluate(([n, i]) => window.leg(n, i), [name, input])

  phase = 'session'
  device = options.rehearse ? rehearsalPhone(context.browser()) : realPhone
  await device.open(publicOrigin + '/')

  const scenarios = {}
  const timings = {}
  const mark = name => { timings[name] = new Date() }
  phase = 'phoneJoin'
  scenarios.phoneJoin = await device.step('phoneJoin')
  phase = 'peerJoin'
  scenarios.peerJoin = await onDesk('peerJoin')
  phase = 'phoneLost'
  scenarios.phoneLost = await device.step('phoneLost')
  await device.shot('phone-before-cut')

  phase = 'cut'
  await device.cut()
  cut = true
  mark('cut')
  scenarios.phoneOffline = await device.step('phoneOffline')
  phase = 'deskReplace'
  const { group } = scenarios.phoneJoin
  scenarios.deskReplace = await onDesk('deskReplace', { phone: group, cursor: scenarios.phoneLost.cursor,
    sent: [scenarios.phoneJoin.sent[0]] })
  phase = 'uncut'
  await device.uncut()
  cut = false
  mark('uncut')
  await waitFor(() => device.reach(), 90000, 'the phone to reach the service again')
  mark('reachable')
  phase = 'phoneResume'
  scenarios.phoneResume = await device.step('phoneResume')
  await device.shot('phone-after-resume')
  assert.deepEqual(page.remaining(), [])
  assert.equal(blocked, 0)

  phase = 'stop'
  const phoneInfo = await device.close()
  const limits = {
    devices: 'The reserved iPhone 15 Pro in Safari (automation session, Infra T2617 lane) and one headless desktop Chromium on the same host.',
    network: 'Whole-device offline on the phone: boiler test-AP cut (reject) for the takeover, then restored. HTTPS through Caddy on the house LAN.',
    acknowledgement: "The page server closes the connection after the service kept 'lost-ack'; the phone sees no answer (not a radio loss).",
    replacement: 'The desktop re-admits person A with the same fixture session and invitation and a new client id. Wire 1.0.0 has no tool outcomes.',
    oldClient: "The phone's old group client after the takeover is recorded, not judged: the fixture has no supersede rule.",
    credentials: 'Fixture-issued, handed to each page once over HTTPS, never through the driver; not in these receipts.',
    scope: 'Two synthetic participants of one fixture installation; no model, speech or chat UI.'
  }
  const result = {
    format: 'plc-o230-phone-hosted/1', rehearsal: options.rehearse, pins, sourcePins, publicOrigin, scenarios, limits, blocked,
    phone: { kind: device.kind, ...phoneInfo, userAgent: scenarios.phoneJoin.userAgent },
    desktop: { host: hostname(), os: platform(), release: release(), arch: arch(), browser: 'Chromium headless ' + pins.chromium },
    timings: { started, ...timings, finished: new Date() }
  }
  const encoded = JSON.stringify(result, null, 2)
  if (secrets.some(secret => secret && encoded.includes(secret)) || /bearer/i.test(encoded)) throw Error('Unsafe receipt')
  mkdirSync(out)
  writeFileSync(join(out, 'receipts.json'), encoded + '\n', { flag: 'wx' })
  console.log(options.rehearse ? 'REHEARSAL PASS (not evidence):' : 'PASS phone-to-desktop replacement,', Object.keys(scenarios).length, 'steps')
}

try {
  await run()
} catch (error) {
  // Never print page arguments, step results or service bodies.
  console.error('Phone hosted leg failed', phase, error.message.startsWith('phone') ? error.message : error.name,
    error.stack?.match(/phone-hosted-leg\.mjs:\d+:\d+/)?.[0])
  process.exitCode = 1
} finally {
  try { if (cut) await device.uncut() } catch {}
  try { device?.abort() } catch {}
  try { await context?.close() }
  finally {
    if (server?.listening) await new Promise(done => server.close(done))
    try { await service?.close() }
    finally { rmSync(root, { recursive: true, force: true }) }
  }
}
