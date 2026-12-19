import assert from 'node:assert/strict'
import { once } from 'node:events'
import { request } from 'node:http'
import test from 'node:test'
import { createPageServer } from '../tools/o230/phone-hosted-server.mjs'

const publicOrigin = 'https://witness.example'
const host = 'witness.example'

// A fake service: records what it was sent and answers every contribution as retained.
function fakeService() {
  const seen = []
  const send = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null
    seen.push({ path: new URL(url).pathname, authorization: init.headers.authorization, body })
    const result = body?.occurrence ? { disposition: 'retained', occurrence: body.occurrence, at: 7 }
      : { service: 'fake', version: '1.0.0' }
    return { ok: true, status: 200, json: async () => result }
  }
  return { seen, send }
}

async function start(handoffs = { phone: { session: 's-1' } }) {
  const fake = fakeService()
  const page = createPageServer({ publicOrigin, upstream: 'http://upstream.invalid', handoffs, send: fake.send,
    files: new Map([['/', Buffer.from('<p>page</p>')], ['/client.mjs', Buffer.from('export {}')]]) })
  page.server.listen(0, '127.0.0.1')
  await once(page.server, 'listening')
  return { ...page, fake, port: page.server.address().port }
}

function call(port, path, { method = 'GET', headers = {}, body } = {}) {
  return new Promise(done => {
    const req = request({ host: '127.0.0.1', port, path, method,
      headers: { host, ...headers, ...(body && { 'content-type': 'application/json' }) } }, res => {
      let text = ''
      res.on('data', chunk => { text += chunk })
      res.on('end', () => done({ status: res.statusCode, text, headers: res.headers }))
    })
    req.on('error', error => done({ status: 0, error: error.code }))
    req.end(body && JSON.stringify(body))
  })
}

test('serves only the public name and same-origin posts', async t => {
  const { server, port } = await start()
  t.after(() => server.close())
  assert.equal((await call(port, '/')).status, 200)
  assert.equal((await call(port, '/', { headers: { host: '127.0.0.1:' + port } })).status, 403)
  assert.equal((await call(port, '/', { headers: { origin: 'https://other.example' } })).status, 403)
  const post = { method: 'POST', body: { occurrence: 'x' } }
  assert.equal((await call(port, '/v1/contributions', post)).status, 404)
  assert.equal((await call(port, '/v1/contributions', { ...post, headers: { origin: publicOrigin } })).status, 200)
  assert.equal((await call(port, '/v1/secret')).status, 404)
  assert.equal((await call(port, '/client.mjs')).headers['content-type'], 'text/javascript')
})

test('each handoff is answered exactly once, also under parallel requests', async t => {
  const handoffs = { phone: { session: 'a' }, peer: { session: 'b' } }
  const { server, port, remaining } = await start(handoffs)
  t.after(() => server.close())
  const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => call(port, '/handoff/' + (i % 2 ? 'peer' : 'phone'))))
  const given = answers.filter(a => a.status === 200).map(a => JSON.parse(a.text).session).sort()
  assert.deepEqual(given, ['a', 'b'])
  assert.equal(answers.filter(a => a.status === 404).length, 18)
  assert.deepEqual(remaining(), [])
  assert.equal((await call(port, '/handoff/unknown')).status, 404)
})

test("withholds the first 'lost-ack' acknowledgement and proves the retry's receipt", async t => {
  const { server, port, fake } = await start()
  t.after(() => server.close())
  const send = grant => call(port, '/v1/contributions', { method: 'POST', body: { occurrence: 'lost-ack' },
    headers: { origin: publicOrigin, authorization: 'Bearer ' + grant } })
  const first = await send('g-1')
  assert.equal(first.status, 0)
  assert.equal(fake.seen.length, 1)
  const second = await send('g-2')
  assert.equal(second.status, 200)
  const proof = receipt => call(port, '/proof/ack', { method: 'POST', body: receipt, headers: { origin: publicOrigin } })
  assert.deepEqual(JSON.parse((await proof(JSON.parse(second.text))).text), { sameReceipt: true, freshGrant: true })
  assert.deepEqual(JSON.parse((await proof({ ...JSON.parse(second.text), at: 8 })).text),
    { sameReceipt: false, freshGrant: true })
  assert.equal((await call(port, '/proof/ack', { method: 'POST', body: {} })).status, 404)
})

test('the same grant on the retry is not a fresh grant', async t => {
  const { server, port } = await start()
  t.after(() => server.close())
  const send = () => call(port, '/v1/contributions', { method: 'POST', body: { occurrence: 'lost-ack' },
    headers: { origin: publicOrigin, authorization: 'Bearer same' } })
  await send()
  const retry = await send()
  const proof = await call(port, '/proof/ack', { method: 'POST', body: JSON.parse(retry.text), headers: { origin: publicOrigin } })
  assert.deepEqual(JSON.parse(proof.text), { sameReceipt: true, freshGrant: false })
})
