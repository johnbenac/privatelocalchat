// A disposable browser origin. Only static assets cross this connection.
// Enrollment and receipts travel through the private automation channel.
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'

const producer = readFileSync(new URL('./offline-producer.mjs', import.meta.url))
const hash = data => createHash('sha256').update(data).digest('hex')
const shell = '<!doctype html><meta charset="utf-8"><title>PLC offline capture</title>'
const worker = `
const name = 'capture-${hash(producer)}'
self.oninstall = e => e.waitUntil(caches.open(name).then(c => c.addAll(['/', '/producer.mjs'])))
self.onactivate = e => e.waitUntil(clients.claim())
self.onfetch = e => e.respondWith(caches.open(name).then(async c =>
  (await c.match(e.request)) || Response.error()))
`
const files = new Map([['/', shell], ['/sw.js', worker], ['/producer.mjs', producer]])

export async function captureOrigin(port = 0) {
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    if (req.headers.host !== '127.0.0.1:' + port || req.method !== 'GET' || !files.has(req.url)) {
      res.writeHead(404).end()
      return
    }
    res.writeHead(200, {
      'Content-Type': req.url === '/' ? 'text/html' : 'application/javascript',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; frame-ancestors 'none'"
    }).end(files.get(req.url))
  })
  async function start() {
    server.listen(port, '127.0.0.1')
    await once(server, 'listening')
    port = server.address().port
  }
  await start()
  return {
    origin: 'http://127.0.0.1:' + port,
    assets: Object.fromEntries([...files].map(([path, data]) => [path, { bytes: Buffer.byteLength(data), sha256: hash(data) }])),
    requests: () => requests,
    start,
    async stop() {
      if (!server.listening) return
      const done = once(server, 'close')
      server.close()
      server.closeAllConnections()
      await done
    }
  }
}

// Execute in the target page. Never turn a missing journal into a fresh one.
export async function capture({ enrollment, fresh = false, input }) {
  if (fresh) {
    await navigator.serviceWorker.register('/sw.js')
    await navigator.serviceWorker.ready
  }
  const { openOfflineProducer } = await import('/producer.mjs')
  const journal = await openOfflineProducer(enrollment, { fresh })
  try {
    if (input !== undefined) await journal.append(input)
    const records = await journal.replay()
    return records.map(row => ({ ...row, receiptBytes: Array.from(row.receiptBytes) }))
  } finally {
    journal.close()
  }
}
