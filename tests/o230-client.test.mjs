import test from 'node:test'
import assert from 'node:assert/strict'
import { discover, operation } from '../tools/o230/client.mjs'

async function fixture(reply) {
  let admissions = 0
  const service = await discover('http://localhost', async ({ pathname }, options) => {
    const routes = { admission: '/v1/admissions', contribution: '/v1/contributions', replay: '/v1/replays' }
    const version = '1.0.0'
    if (!options.body) return Response.json({ version, versions: [version], audience: 'test', routes })
    const body = JSON.parse(options.body)
    assert.equal(body.version, version)
    assert.equal(body.audience, 'test')
    if (pathname === routes.admission) return Response.json({
      version, person: body.expectedPerson, participant: 'a', encounter: 'group', grant: String(++admissions)
    })
    return reply(body, options.headers.authorization)
  })
  return service.admit({ expectedPerson: 'rowan', clientId: 'first' })
}

test('replacement retries the exact pending occurrence with a different grant', async () => {
  const calls = []
  const first = await fixture((body, auth) => {
    calls.push({ body, auth })
    if (calls.length === 1) throw new TypeError('lost reply')
    return Response.json({ version: '1.0.0', occurrence: body.occurrence })
  })
  const pending = operation(first.identity, 'original', 1, 'open')
  await assert.rejects(first.contribute(pending), /lost reply/)
  const next = await first.replace('second')
  assert.equal((await next.contribute(pending)).occurrence, 'original')
  assert.deepEqual(calls[0].body, calls[1].body)
  assert.notEqual(calls[0].auth, calls[1].auth)
})

test('opaque cursor is passed back unchanged and gaps survive', async () => {
  const seen = []
  const client = await fixture(({ cursor }) => {
    seen.push(cursor)
    return Response.json({ version: '1.0.0', entries: [], cursor: 'opaque', gap: true })
  })
  const page = await client.replay()
  assert.equal((await client.replay(page.cursor)).gap, true)
  assert.deepEqual(seen, [0, 'opaque'])
})

test('preserves service refusal and HTTP status', async () => {
  const client = await fixture(() => Response.json({ error: 'grant_denied' }, { status: 401 }))
  await assert.rejects(client.replay(), { code: 'grant_denied', status: 401 })
})
