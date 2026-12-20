// Standalone desktop control. No kit, host, identity, credentials or conversation.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { loadavg } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { chromium } from 'playwright'

const { values: { out } } = parseArgs({ options: { out: { type: 'string' } } })
if (!out) throw Error('Use --out NEW_DIRECTORY')
const shell = '<!doctype html><title>Disposable lifecycle control</title>'
const worker = `
self.oninstall = event => event.waitUntil(caches.open('control').then(cache => cache.add('/')))
self.onfetch = event => {
  if (event.request.mode === 'navigate') event.respondWith(caches.match('/'))
}`
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const marker = randomUUID()
const receipt = {
  format: 'plc-desktop-lifecycle-preflight-v1', pass: false,
  scope: 'Synthetic marker only. No O230 history, deployment, phone, OS suspension, crash or eviction.',
  controls: 'SIGSTOP/SIGCONT Chromium browser process only, Playwright offline and stopped loopback server, orderly browser restart, deliberate origin clearance.',
  node: process.version, playwright: createRequire(import.meta.url)('playwright/package.json').version,
  sourceSha256: sha(readFileSync(new URL(import.meta.url))), workerSha256: sha(worker),
  shellSha256: sha(shell), markerSha256: sha(marker), initialLoad: loadavg(), observations: []
}
const observe = (step, facts = {}) => receipt.observations.push({ step, utc: new Date().toISOString(), ...facts })
let requests = 0
const server = createServer((req, res) => {
  requests++
  const sw = req.url === '/sw.js'
  res.writeHead(sw || req.url === '/' ? 200 : 404, {
    'Cache-Control': 'no-store', 'Content-Type': sw ? 'text/javascript' : 'text/html'
  })
  res.end(sw ? worker : req.url === '/' ? shell : '')
})
async function listen(port = 0) {
  server.listen(port, '127.0.0.1')
  await once(server, 'listening')
}
async function stop() {
  if (!server.listening) return
  const closed = once(server, 'close')
  server.close()
  server.closeAllConnections()
  await closed
}

mkdirSync(out, { mode: 0o700 })
const root = mkdtempSync('/media/Vivarium/plc/t3210-')
process.env.TMPDIR = root
let context, page
async function launch(offline) {
  context = await chromium.launchPersistentContext(join(root, 'profile'), { offline, timeout: 60000 })
  context.setDefaultTimeout(15000)
  receipt.chromium = context.browser().version()
  page = context.pages()[0]
}
async function inspect(step, expected) {
  const { value, ...state } = await page.evaluate(() => ({
    value: localStorage.getItem('control'), online: navigator.onLine,
    controlled: Boolean(navigator.serviceWorker.controller), title: document.title
  }))
  observe(step, { ...state, markerSha256: value === null ? null : sha(value), requests })
  assert.equal(value, expected)
  assert.equal(state.title, 'Disposable lifecycle control')
  return state
}

try {
  await listen()
  const { port } = server.address()
  const origin = 'http://127.0.0.1:' + port
  await launch(false)
  await page.goto(origin)
  await page.evaluate(async value => {
    localStorage.setItem('control', value)
    await navigator.serviceWorker.register('/sw.js')
    await Promise.race([navigator.serviceWorker.ready, new Promise((_, reject) => setTimeout(() => reject(Error('Worker timeout')), 15000))])
  }, marker)
  await inspect('seed', marker)
  const cdp = await context.browser().newBrowserCDPSession()
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  const { id: pid } = processInfo.find(row => row.type === 'browser')
  const proc = file => readFileSync(`/proc/${pid}/${file}`, 'utf8')
  assert.ok(proc('cmdline').split('\0').includes('--user-data-dir=' + join(root, 'profile')))
  assert.ok(proc('status').includes('PPid:\t' + process.pid + '\n'))
  const stateOfBrowser = () => proc('status').match(/^State:\s+(\w)/m)[1]
  try {
    process.kill(pid, 'SIGSTOP')
    await delay(500)
    const stopped = stateOfBrowser()
    observe('SIGSTOP browser process only', { stopped })
    assert.equal(stopped, 'T')
  } finally {
    process.kill(pid, 'SIGCONT')
  }
  await cdp.send('Browser.getVersion')
  const resumed = stateOfBrowser()
  observe('SIGCONT browser responsive', { resumed })
  assert.notEqual(resumed, 'T')
  await inspect('resumed', marker)

  await context.setOffline(true)
  await stop()
  const atCut = requests
  observe('cut', { requests, listening: server.listening })
  await context.close()
  observe('browser closed')
  await launch(true)
  await page.goto(origin)
  const state = await inspect('offline retained-profile restart', marker)
  assert.equal(state.online, false)
  assert.equal(state.controlled, true)

  await page.goto('about:blank')
  const loss = await context.newCDPSession(page)
  await loss.send('Storage.clearDataForOrigin', { origin, storageTypes: 'all' })
  observe('disposable origin cleared')
  const failure = await page.goto(origin).then(() => '', e => e.message.match(/net::ERR_\w+/)?.[0])
  observe('offline after loss', { failure, requests })
  assert.equal(failure, 'net::ERR_INTERNET_DISCONNECTED')
  assert.equal(requests, atCut)

  await listen(port)
  await context.setOffline(false)
  await page.goto(origin)
  const restored = await inspect('online shell recovered without marker', null)
  assert.equal(restored.online, true)
  assert.equal(restored.controlled, false)
  assert.ok(requests > atCut)
  await page.evaluate(value => localStorage.setItem('control', value), marker)
  await page.reload()
  await inspect('explicit marker restore from harness', marker)
  receipt.pass = true
} finally {
  try {
    await context?.close()
    await stop()
  } finally {
    rmSync(root, { recursive: true, force: true })
    observe('profile removed', { load: loadavg() })
    writeFileSync(join(out, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' })
  }
}
