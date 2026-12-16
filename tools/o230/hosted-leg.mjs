import { chromium } from 'playwright'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { platform, arch, release, tmpdir, hostname } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs, isDeepStrictEqual } from 'node:util'

const { values: { archive, out, scratch } } = parseArgs({ options: {
  archive: { type: 'string', default: '/var/lib/cosmoshot/infra-ready-20261215/t2600-final/final.tar.gz' },
  scratch: { type: 'string', default: tmpdir() }, out: { type: 'string' }
} })
if (!out) throw new Error('Use --out NEW_DIRECTORY')
const started = new Date()
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
const bytes = readFileSync(archive)
const sha256 = digest(bytes)
if (sha256 !== 'da08665120e8db9f2620bd55a807d990a27d8f37b7640ad54ed90537fb9bdee8') {
  throw new Error('Wrong service archive SHA-256')
}
const playwright = createRequire(import.meta.url)('playwright/package.json').version
if (playwright !== '1.59.1' || process.version !== 'v22.24.0') throw new Error('Check Node and Playwright pins')
const root = mkdtempSync(join(resolve(scratch), 'plc-o230-'))
const state = join(root, 'state')
const local = file => readFileSync(new URL(file, import.meta.url))
const load = file => import(pathToFileURL(join(root, file)))
const loopback = port => 'http://127.0.0.1:' + port

// Only consumer routes and public fixture inputs are reachable from the page.
function proxy(port, proof) {
  const files = new Map([['/', local('page.html')], ['/client.mjs', local('client.mjs')]])
  files.set('/compare-design.mjs', local('compare-design.mjs'))
  for (const file of ['manifest.json', 'authored.json', 'design.json', 'expectations.json']) {
    files.set('/' + file, readFileSync(join(root, 'cosmogenitor/packages/o230-authored-design', file)))
  }
  for (const file of ['contracts/resident/resident.schema.json', 'contracts/spine/reserved-identities.json']) {
    files.set('/' + file, readFileSync(join(root, file)))
  }
  const server = createServer(async (req, res) => {
    try {
      const path = req.url
      const origin = loopback(server.address().port)
      if ('http://' + req.headers.host !== origin || (req.headers.origin && req.headers.origin !== origin)) {
        return res.writeHead(403).end()
      }
      res.setHeader('cache-control', 'no-store')
      if (files.has(path) || /^\/fabric\/(?:[a-z-]+\/)+[a-z0-9-]+\.mjs$/.test(path)) {
        res.setHeader('content-type', path === '/' ? 'text/html' :
          path.endsWith('.mjs') ? 'text/javascript' : 'application/json')
        return res.end(files.get(path) ?? readFileSync(join(root, path)))
      }
      const post = ['/v1/admissions', '/v1/contributions', '/v1/replays'].includes(path)
      if (!(post && req.method === 'POST' && req.headers.origin === origin) &&
          !(path === '/.well-known/o230-person-service' && req.method === 'GET')) {
        return res.writeHead(404).end()
      }
      const headers = {}
      for (const key of ['x-sonalon-fixture-session', 'authorization', 'content-type']) {
        if (req.headers[key]) headers[key] = req.headers[key]
      }
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const body = post ? Buffer.concat(chunks) : undefined
      const upstream = await fetch(loopback(port) + path, { method: req.method, headers, body })
      const result = await upstream.json()
      if (upstream.ok && path === '/v1/contributions' && result.occurrence === 'lost-ack') {
        if (!proof.original) {
          proof.original = result
          proof.first = headers.authorization
          // Start the response so the browser cannot transparently retry
          // a stale connection. Drop the entire acknowledgement body.
          res.writeHead(200, { 'content-type': 'application/json', 'content-length': 128 })
          res.flushHeaders()
          return setTimeout(() => res.destroy(), 20)
        }
        proof.second = headers.authorization
      }
      res.writeHead(upstream.status, { 'content-type': 'application/json' }).end(JSON.stringify(result))
    } catch {
      res.writeHead(502).end()
    }
  })
  return server
}

let service, server, context
async function run() {
  execFileSync('tar', ['-xzf', '-', '-C', root], { input: bytes })
  const sourcePins = readFileSync(join(root, 'SOURCE-PINS'), 'utf8')
  execFileSync(process.execPath, [join(root, 'tools/t2614/fixture-installation.mjs'), state],
    { cwd: root, stdio: 'pipe' })
  // Use the server module's exported lifecycle so the operator can use the
  // same installation for the T2597 revoke call. No extra HTTP endpoints.
  const { loadConfig, startService } = await load('tools/t2614/server.mjs')
  const config = loadConfig(join(state, 'person-service.json'))
  service = await startService(config)
  const { personService } = await load('platform/foundation/person-service/service.mjs')
  const { invitations, sessions, operator } = JSON.parse(readFileSync(join(state, 'fixture-access.json')))
  const proof = {}
  server = proxy(service.port, proof)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.TMPDIR = root
  context = await chromium.launchPersistentContext(join(root, 'profile'), {
    headless: true, env: { ...process.env, HOME: root, XDG_CACHE_HOME: root, XDG_CONFIG_HOME: root },
    args: ['--disable-background-networking', '--no-proxy-server']
  })
  const browser = context.browser().version()
  if (browser !== '147.0.7727.15') throw new Error('Check Chromium pin')
  const page = context.pages()[0]
  const origin = loopback(server.address().port)
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ?
    route.continue() : route.abort())
  await page.exposeFunction('compareAck', receipt => ({
    sameReceipt: isDeepStrictEqual(receipt, proof.original),
    freshGrant: Boolean(proof.first && proof.second && proof.first !== proof.second)
  }))
  await page.exposeFunction('revokeGrant', () => {
    const control = personService({ file: join(state, 'service.sqlite'), config, ...service.installation })
    try { return control.revoke(proof.second.slice('Bearer '.length)) }
    finally { control.close() }
  })
  page.on('response', response => {
    if (!response.ok() && response.url().endsWith('.mjs')) console.error(new URL(response.url()).pathname)
  })
  page.on('pageerror', error => console.error(error.name, error.stack?.split('\n')[1]))
  await page.goto(origin)
  await page.waitForFunction(() => typeof window.run === 'function', null, { timeout: 5000 })
  const residents = service.installation.instances.map(row => ({ id: row.instance.residentId, name: row.design.name }))
  const rows = await page.evaluate(input => window.run(input), { invitations, sessions, residents })
  const sources = Object.fromEntries(['client.mjs', 'page.html', 'compare-design.mjs', 'hosted-leg.mjs']
    .map(f => [f, digest(local(f))]))
  const runInfo = { started, finished: new Date(), sha256, sourcePins, sources, client: '1.0.0',
    node: process.version, playwright, browser, engine: 'Chromium headless', host: hostname(),
    os: platform(), release: release(), arch: arch(), transport: 'HTTP 127.0.0.1',
    profile: config.profile, provider: 'synthetic fixture only, no inference' }
  const output = JSON.stringify(rows, null, 2)
  const secrets = [operator, ...Object.values(sessions), ...invitations.map(i => i.handle),
    proof.first?.slice(7), proof.second?.slice(7)]
  if (secrets.some(secret => secret && output.includes(secret))) throw new Error('Unsafe receipt')
  mkdirSync(out)
  writeFileSync(join(out, 'receipts.json'), output + '\n', { flag: 'wx' })
  writeFileSync(join(out, 'run.json'), JSON.stringify(runInfo, null, 2) + '\n', { flag: 'wx' })
  for (const row of rows) console.log(row.name, row.pass ? 'PASS' : 'FAIL')
  if (rows.length !== 8 || rows.some(row => !row.pass)) process.exitCode = 1
}

try {
  await run()
} catch (error) {
  // Never print Playwright call arguments or service response bodies.
  console.error('Hosted leg failed', error.name, error.code ?? '',
    error.stack?.split('\n').find(line => line.includes('hosted-leg.mjs:')))
  process.exitCode = 1
} finally {
  try { await context?.close() }
  finally {
    if (server?.listening) await new Promise(done => server.close(done))
    try { await service?.close() }
    finally { rmSync(root, { recursive: true, force: true }) }
  }
}
