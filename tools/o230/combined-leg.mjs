import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { arch, platform, release } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'
import { evidence } from './combined-leg-core.mjs'

const { values: options } = parseArgs({ options: {
  out: { type: 'string' }, scratch: { type: 'string' }, platform: { type: 'string' },
  sonalon: { type: 'string', default: '/var/lib/cosmoshot/plc-t2593c/input/sonalon-3291ed1f.tar.gz' }
} })
if (!options.out) throw Error('Use --out NEW_DIRECTORY')
const out = resolve(options.out)
const pins = {
  node: 'v22.24.0', playwright: '1.59.1', chromium: '147.0.7727.15',
  sonalon: '3291ed1fd8ba8a3531d8b76dec62620d30d2dc88', build: 'ee8b2174ae7a',
  archive: '503aad9bfd4c40e5b37be3faf7b811d6cf4c8a88591c94921fca23f9697cee27',
  platform: 'd2ac73d9b12779358ab409d7dbfa74cbfa06dc0a',
  store: '48d06e2e593bdeff4583150338c79cea2aefb78cf35335df4c5100cb2a42cbb8',
  file: '167488c6007d52436dadbb610bf287557f8b40c40114a007207ac36e89382bec',
  canonical: 'ca8842ab40e79b4f766996088279bdeebaadf181de1142ff9b87efe8897752cc'
}
pins.httpsSource = 'cdn.aiofourown.com/sonalon/source/sonalon-' + pins.build + '-' + pins.sonalon + '.tar.gz'
assert.equal(process.version, pins.node)
assert.equal(createRequire(import.meta.url)('playwright/package.json').version, pins.playwright)
const started = new Date()
const root = mkdtempSync(join(resolve(options.scratch ?? dirname(out)), 'plc-combined-'))
const source = join(root, 'sonalon-source')
const sink = join(root, 'platform')
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const read = file => readFileSync(join(source, file))
const local = file => readFileSync(new URL(file, import.meta.url))
const files = ['encounter-client.mjs', 'combined-leg-core.mjs', 'local-leg-core.mjs',
  '../../chat/encounters/records.mjs']

function reproduce() {
  const archive = readFileSync(options.sonalon)
  assert.equal(hash(archive), pins.archive)
  const path = 'foundation/o230-effects/store.mjs'
  const store = options.platform ? readFileSync(join(options.platform, path)) :
    execFileSync('git', ['show', pins.platform + ':' + path], { cwd: '/cosmoshot/platform', stdio: 'pipe' })
  assert.equal(hash(store), pins.store)
  mkdirSync(dirname(join(sink, path)), { recursive: true })
  writeFileSync(join(sink, path), store)
  const parts = ['tools/t2615', 'docs/handoffs/t2615', 'fabric', 'tests/support', 'contracts',
    'public/scenes/bungalow/semantic.json', 'public/scenes/bungalow/geo.json']
  execFileSync('tar', ['-xzf', '-', '-C', root, ...parts.map(p => 'sonalon-source/' + p)], { input: archive })
  const config = JSON.parse(read('tools/t2615/config.json'))
  for (const [file, expected] of Object.entries(config.pins.sources)) assert.equal(hash(read(file)), expected)
  pins.producer = config.pins
  pins.plc = Object.fromEntries([...files, 'combined-leg.mjs'].map(file => [file.split('/').pop(), hash(local(file))]))
  const output = join(root, 'replay')
  execFileSync(process.execPath, ['tools/t2615/replay.mjs', sink, output], {
    cwd: source, env: { ...process.env, SONALON_SCRATCH: root }, stdio: 'pipe', timeout: 60000
  })
  const bytes = readFileSync(join(output, 'receipts.json'))
  assert.equal(hash(read('docs/handoffs/t2615/receipts.json')), pins.file)
  assert.equal(hash(bytes), pins.file)
  const { receipts, receiptsSha256 } = JSON.parse(bytes)
  const canonical = JSON.stringify(receipts, (_, v) => v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v)
  assert.equal(hash(canonical), pins.canonical)
  assert.equal(receiptsSha256, pins.canonical)
  assert.equal(Object.keys(receipts.checks).length, 20)
  for (const check of Object.values(receipts.checks)) assert.equal(check, true)
  return { config, reproduction: { pass: true, file: hash(bytes), canonical: hash(canonical), checks: receipts.checks } }
}

const origin = server => 'http://127.0.0.1:' + server.address().port
function proxy(base) {
  const modules = new Map(files.map(file => [new URL(file, 'http://localhost/tools/o230/').pathname, local(file)]))
  const server = createServer(async (req, res) => {
    try {
      const path = req.url
      if ('http://' + req.headers.host !== origin(server) ||
          (req.headers.origin && req.headers.origin !== origin(server))) return res.writeHead(403).end()
      res.setHeader('cache-control', 'no-store')
      res.setHeader('content-security-policy', "default-src 'self'")
      if (path === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end('<title>PLC T2593</title>')
      if (modules.has(path)) return res.writeHead(200, { 'content-type': 'text/javascript' }).end(modules.get(path))
      const post = req.method === 'POST' && req.headers.origin === origin(server) &&
        ['/v1/human', '/v1/body'].includes(path)
      if (!post && !(req.method === 'GET' && ['/v1/handles', '/v1/receipts'].includes(path))) {
        return res.writeHead(404).end()
      }
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const answer = await fetch(base + path, { method: req.method, redirect: 'error',
        body: post ? Buffer.concat(chunks) : undefined, headers: { 'content-type': 'application/json' } })
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text())
    } catch { res.writeHead(502).end() }
  })
  return server
}

// This entire function runs in Chromium. Each admission creates a separate
// controller with its own sequence. Keep the old ones for the stale probes.
async function install({ humans, resource }) {
  const { encounterClient } = await import('/tools/o230/encounter-client.mjs')
  const { receive } = await import('/tools/o230/combined-leg-core.mjs')
  const check = ok => { if (!ok) throw Error('Browser assertion failed') }
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
  const get = async path => (await fetch('/v1/' + path)).json()
  const refused = async (promise, code) => {
    try { await promise } catch (error) { check(error.code === code); return code }
    throw Error('Expected refusal')
  }
  const human = t => encounterClient('human', t)
  const body = t => encounterClient('body', t)
  const pose = (client, pose = 'kitchen') => client.command('pose', { pose })
  const request = (operation, expectedVersion = 0) => ({ resource, operation, expectedVersion, input: { value: operation } })
  const original = request('workshop-current')
  let one, two, garden, workshop, before, world, early, committed
  window.steps = {
    async identity(tokens) {
      one = human(tokens[0])
      two = human(tokens[1])
      garden = body(tokens[2])
      workshop = body(tokens[3])
      before = await get('handles')
      const people = Object.values(before.humans)
      check(people.length === 2 && humans.every(h => h.label === 'Alex' &&
        before.humans[h.name].principal === h.principal))
      for (const key of ['participant', 'principal', 'body', 'presence', 'controller']) {
        check(people.every(p => p[key]) && people[0][key] !== people[1][key])
      }
      const { garden: g, workshop: w } = before.bodies
      check(g.place !== w.place && g.ref !== w.ref && g.controller !== w.controller &&
        [g, w].every(b => 'person:' + b.issuer + ':' + b.person === before.person))
      world = await Promise.all([one, two].map(async c => (await c.command('permit')).value))
      for (const key of ['partyId', 'bodyId']) check(world[0][key] && world[1][key] && world[0][key] !== world[1][key])
      return { before, humans, world }
    },
    async overlap() {
      const results = await Promise.all([pose(one, 'cupboard'), pose(two), garden.move(0.3), workshop.move(-0.3)])
      const ids = results.map(r => r.episode)
      const rows = (await get('receipts')).episodes.filter(e => ids.includes(e.id))
      check(rows.length === 4 && rows.every(e => e.at === 1030) && new Set(rows.map(e => e.actor)).size === 4)
      return { ids }
    },
    async act() {
      const [a, b] = await Promise.all([one.command('offers'), two.command('offers')])
      const { offerId } = a.value.offers.find(o => o.verb === 'open' && o.label.includes('cupboard'))
      check(offerId && b.value.offers.every(o => o.offerId !== offerId))
      const foreign = await refused(two.command('act', { offerId }), 'refused')
      const act = await one.command('act', { offerId })
      check(act.value.outcome === 'carried-out')
      early = await workshop.effect(request('too-early'))
      return { privateOffers: [a.episode, b.episode], foreign, episode: act.episode, outcome: act.value.outcome }
    },
    async effects() {
      const stale = await garden.effect(request('stale-holder'))
      committed = await workshop.effect(original)
      check(committed.status === 'committed' && committed.receipt.version === 1)
      const conflict = await workshop.effect(request('same-version'))
      for (const r of [early, stale, conflict]) check(r.status === 'declined' &&
        r.receipt.code === (r === conflict ? 'resource_version_conflict' : 'authority_refused'))
      const replay = await workshop.effect(original)
      check(same(replay, committed))
      // Two duplicate writers, one competing writer and a reader. Every read
      // must see a complete prefix. Replays add episodes, not sink versions.
      const count = l => l.episodes.filter(e => e.kind === 'effect').length
      for (let i = 0; i < 20; i++) {
        const [a, b, c, ledger] = await Promise.all([workshop.effect(original), workshop.effect(original),
          workshop.effect(request('race-' + i)), get('receipts')])
        check(same(a, committed) && same(b, committed) && c.receipt.code === 'resource_version_conflict')
        const n = 2 + 2 * i
        check(count(ledger) >= n && count(ledger) <= n + 2 &&
          new Set(ledger.episodes.map(e => e.id)).size === ledger.episodes.length)
        const after = await get('receipts')
        check(count(after) === n + 2 && same(ledger.episodes, after.episodes.slice(0, ledger.episodes.length)))
      }
      return { resource, early, stale, committed, conflict, replay, workers: 4, rounds: 20 }
    },
    async reconnect(tokens) {
      const staleHuman = await refused(pose(one), 'stale-controller')
      const staleBody = await refused(garden.move(0.3), 'stale_controller')
      one = human(tokens[0])
      garden = body(tokens[1])
      const after = await get('handles')
      const expected = structuredClone(before)
      for (const [group, key, counter] of [['humans', 'alex-one', 'generation'], ['bodies', 'garden', 'fence']]) {
        const old = expected[group][key]
        const fresh = after[group][key]
        check(fresh.controller !== old.controller)
        old.controller = fresh.controller
        old[counter]++
      }
      check(same(expected, after))
      const permit = (await one.command('permit')).value
      check(same(permit, { ...world[0], generation: world[0].generation + 1 }))
      const resumed = await Promise.all([pose(one), garden.move(0.3)])
      return { after, permit, staleHuman, staleBody, resumed: resumed.map(r => r.episode) }
    },
    async humanRevocation() {
      const code = await refused(pose(two), 'unauthorized')
      const survivors = await Promise.all([pose(one), garden.move(0.3), workshop.move(-0.3)])
      return { code, survivors: survivors.map(r => r.episode) }
    },
    async bodyRevocation() {
      const code = await refused(garden.move(0.3), 'revoked_controller')
      const survivors = await Promise.all([pose(one), workshop.move(-0.3)])
      const next = await workshop.effect(request('survivor', 1))
      check(next.status === 'committed' && next.receipt.version === 2)
      const replay = await workshop.effect(original)
      check(same(replay, committed))
      return { code, survivors: survivors.map(r => r.episode), next, replay }
    },
    async stop() {
      const motion = await refused(workshop.move(-0.3), 'body-latched')
      const effect = await refused(workshop.effect(request('stopped', 2)), 'body-latched')
      return { motion, effect, survivor: (await pose(one)).episode }
    },
    async receiving() {
      const ledger = await get('receipts')
      const handles = await get('handles')
      return { ledger, ...receive(ledger, handles, humans) }
    }
  }
}

let service, server, context
let phase = 'reproduction'
async function run() {
  const { config, reproduction } = reproduce()
  const { humans, resource } = config.encounter
  const reproduced = new Date()
  phase = 'adapter'
  const { startAdapterServer } = await import(pathToFileURL(join(source, 'tools/t2615/serve.mjs')))
  service = await startAdapterServer({ platform: sink, scratch: root })
  const base = 'http://127.0.0.1:' + service.port
  const secrets = [service.operatorToken]
  async function admin(op, fields, expected) {
    const response = await fetch(base + '/v1/admin', { method: 'POST', redirect: 'error',
      headers: { authorization: 'Bearer ' + service.operatorToken, 'content-type': 'application/json' },
      body: JSON.stringify({ op, ...fields }) })
    const answer = await response.json()
    assert(response.ok && (expected ? answer.code === expected : answer.ok !== false))
    if (answer.token) {
      assert(!secrets.includes(answer.token))
      secrets.push(answer.token)
    }
    return answer
  }
  const clock = async value => assert.equal((await admin('clock', { value })).now, value)
  const grant = (body, fence) => admin('installResource', { body, resource, fence, expiresAt: 5000 })
  server = proxy(base)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  phase = 'browser'
  process.env.TMPDIR = root
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    headless: true, serviceWorkers: 'block',
    env: { ...process.env, HOME: root, XDG_CACHE_HOME: root, XDG_CONFIG_HOME: root },
    args: ['--disable-background-networking', '--no-proxy-server', '--disable-background-timer-throttling']
  })
  assert.equal(context.browser().version(), pins.chromium)
  let blocked = 0
  await context.route('**/*', route => {
    if (new URL(route.request().url()).origin === origin(server)) return route.continue()
    blocked++
    return route.abort()
  })
  const page = context.pages()[0]
  await page.goto(origin(server))
  await page.evaluate(install, { humans, resource })
  const scenarios = {}
  async function step(name, tokens) {
    phase = name
    const result = await page.evaluate(([name, tokens]) => window.steps[name](tokens), [name, tokens])
    scenarios[name] = { pass: true, ...result }
    return scenarios[name]
  }
  const admit = name => admin('admitHuman', { name, ttl: 600 })
  const first = await admit('alex-one')
  const second = await admit('alex-two')
  await grant('garden', 17)
  const garden = await admin('admitBody', { body: 'garden', resources: [{ resource, fence: 17 }] })
  await clock(1030)
  const workshop = await admin('admitBody', { body: 'workshop', resources: [{ resource, fence: 18 }] })
  assert(garden.notBefore < workshop.notBefore && workshop.notBefore < garden.expiresAt)
  await step('identity', [first.token, second.token, garden.token, workshop.token])
  const overlap = await step('overlap')
  for (const body of ['garden', 'workshop']) {
    overlap[body] = (await admin('tick', { body, dt: 20 })).base.x
    assert.equal(overlap[body], body === 'garden' ? 0.006 : -0.006)
  }
  const act = await step('act')
  await clock(1060)
  await grant('workshop', 18)
  await step('effects')
  await clock(1090)
  const replacement = await admit('alex-one')
  const renewed = await admin('admitBody', { body: 'garden' })
  await step('reconnect', [replacement.token, renewed.token])
  await clock(1120)
  const retired = await admin('revokeHuman', { name: 'alex-two' })
  assert.equal(retired.bodyRetiredFromWorld, true)
  const human = await step('humanRevocation')
  human.readmission = (await admin('admitHuman', { name: 'alex-two' }, 'participant_revoked')).code
  await clock(1150)
  await admin('revokeBody', { token: renewed.token })
  await step('bodyRevocation')
  await clock(1180)
  await admin('stopBody', { body: 'workshop' })
  await step('stop')
  const receiving = await step('receiving')
  const { ledger } = receiving
  delete receiving.ledger
  const episode = id => ledger.episodes.find(e => e.id === id)
  assert.equal(episode(act.episode).audience, 'shared')
  assert.equal(episode(act.episode).actor, first.controller)
  assert.deepEqual(act.privateOffers.map(id => episode(id).audience), humans.map(h => 'private:' + h.name))
  assert(ledger.episodes.some(e => e.actor === workshop.controller && e.audience === 'private'))
  assert.equal(ledger.revocations.length, 3)
  assert.equal(ledger.refusals.filter(r => r.code === 'resource_version_conflict').length, 21)
  assert.equal(blocked, 0)
  phase = 'evidence'
  const limits = {
    transport: 'HTTP 127.0.0.1 only. One desktop page, four scripted controllers, serialized adapter.',
    provider: 'No model, speech or resident decisions. Two RobotSim bodies in separate places. Idle resident avatar.',
    admission: 'Installation fixtures only. Hosted admission and invitations belong to leg A.',
    lifetime: 'In-memory adapter with temporary SQLite. No restart durability or cross-process ownership.',
    mapping: 'PLC records external JSON by controller admission and epoch. Shared means encounter. Private means named human or, if unnamed, the person.',
    scope: 'Full fixture ledger in one trusted page. Historical audience checks only, no wire isolation, chat UI or saved history.',
    effects: 'Each replay emits another episode. Compare sink receipts and versions. Only producer replay inspects sink and counts world bodies.',
    phone: 'No mobile claim. Separate real phone witness T2616.'
  }
  const result = evidence({ format: 'plc-o230-combined/1', pins, provider: config.provider, reproduction,
    scenarios, ledger, limits, device: { os: platform(), release: release(), arch: arch(), browser: 'desktop Chromium headless' },
    timings: { started, reproduced, finished: new Date(), logicalMs: [1000, 1180] }, blocked }, secrets)
  const witness = [
    '# Combined witness — PASS', '',
    'All 20 published checks reproduced byte for byte. Both Alex principals retained separate private offers.',
    'The shared cupboard act succeeded only for its owner. Replacement preserved world identity.',
    'Revocation left the other controllers working. Local stop refused motion and effects.',
    'Retries returned version 1 unchanged. A separate survivor operation reached version 2.',
    '', ...Object.values(limits), ''
  ].join('\n')
  mkdirSync(out)
  writeFileSync(join(out, 'receipts.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' })
  writeFileSync(join(out, 'witness.md'), witness, { flag: 'wx' })
  console.log('PASS T2615 reproduction and', Object.keys(scenarios).length, 'browser scenarios')
}

try {
  await run()
} catch (error) {
  // Do not print page arguments, child output, error messages or response bodies.
  console.error('Combined leg failed', phase, error.stack?.match(/combined-leg\.mjs:\d+:\d+/)?.[0],
    error.stack?.match(/<anonymous>:\d+:\d+/)?.[0])
  process.exitCode = 1
} finally {
  try { await context?.close() }
  finally {
    if (server?.listening) await new Promise(done => server.close(done))
    try { await service?.close() }
    finally { rmSync(root, { recursive: true, force: true }) }
  }
}
