import { createServer } from 'node:http'
import { isDeepStrictEqual } from 'node:util'

const routes = ['/v1/admissions', '/v1/contributions', '/v1/replays']

// The page server behind a public HTTPS name (Caddy keeps the Host header). Each device fetches
// its own fixture credentials once from /handoff/ROLE, so no credential travels through a
// device driver's command line or log. The first acknowledgement of the occurrence 'lost-ack'
// is withheld (the connection is closed after the service has kept the contribution).
export function createPageServer({ publicOrigin, files, upstream, handoffs, send = fetch }) {
  const host = new URL(publicOrigin).host
  const pending = new Map(Object.entries(handoffs))
  const proof = {}
  const server = createServer(async (req, res) => {
    try {
      const path = req.url
      if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== publicOrigin)) {
        return res.writeHead(403).end()
      }
      res.setHeader('cache-control', 'no-store')
      if (req.method === 'GET' && files.has(path)) {
        res.setHeader('content-type', path === '/' ? 'text/html; charset=utf-8' :
          path.endsWith('.mjs') ? 'text/javascript' : 'application/json')
        return res.end(files.get(path))
      }
      const role = req.method === 'GET' && path.startsWith('/handoff/') && path.slice(9)
      if (role) {
        const value = pending.get(role)
        // Taken before any await, so of several parallel requests exactly one is answered.
        if (!value) return res.writeHead(404).end()
        pending.delete(role)
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(value))
      }
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      if (req.method === 'POST' && path === '/proof/ack' && req.headers.origin === publicOrigin) {
        const receipt = JSON.parse(Buffer.concat(chunks))
        return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
          sameReceipt: Boolean(proof.original) && isDeepStrictEqual(receipt, proof.original),
          freshGrant: Boolean(proof.first && proof.second && proof.first !== proof.second)
        }))
      }
      const post = req.method === 'POST' && req.headers.origin === publicOrigin && routes.includes(path)
      if (!post && !(req.method === 'GET' && path === '/.well-known/o230-person-service')) {
        return res.writeHead(404).end()
      }
      const headers = {}
      for (const key of ['x-sonalon-fixture-session', 'authorization', 'content-type']) {
        if (req.headers[key]) headers[key] = req.headers[key]
      }
      const answer = await send(upstream + path, { method: req.method, headers, redirect: 'error',
        body: post ? Buffer.concat(chunks) : undefined })
      const result = await answer.json()
      if (answer.ok && path === '/v1/contributions' && result.occurrence === 'lost-ack') {
        if (!proof.original) {
          proof.original = result
          proof.first = headers.authorization
          return req.socket.destroy()
        }
        proof.second = headers.authorization
      }
      res.writeHead(answer.status, { 'content-type': 'application/json' }).end(JSON.stringify(result))
    } catch {
      if (!res.headersSent) res.writeHead(502).end()
    }
  })
  return { server, proof, remaining: () => [...pending.keys()] }
}
