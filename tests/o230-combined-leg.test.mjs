import test from 'node:test'
import assert from 'node:assert/strict'
import { encounterClient } from '../tools/o230/encounter-client.mjs'
import { receive, verifyViews, evidence } from '../tools/o230/combined-leg-core.mjs'

test('controller refusal preserves code without echoing request or transport details', async () => {
  const marker = 'synthetic marker'
  const client = encounterClient('human', marker, async (url, init) => {
    assert.equal(url, '/v1/human')
    const { command, token } = JSON.parse(init.body)
    assert.equal(token, marker)
    assert.deepEqual(command, { op: 'pose', pose: 'kitchen', seq: 1 })
    return Response.json({ ok: false, code: 'stale-controller', detail: marker })
  })
  await assert.rejects(client.command('pose', { pose: 'kitchen' }), error =>
    error.code === 'stale-controller' && !error.message.includes(marker))
  const body = encounterClient('body', marker, async () => { throw Error(marker) })
  await assert.rejects(body.move(0.3), error => !error.message.includes(marker))
})

test('a declined sink operation retains the original receipt', async () => {
  const answer = { ok: true, status: 'declined', receipt: { code: 'authority_refused' } }
  const client = encounterClient('body', 'fixture', async () => Response.json(answer))
  assert.deepEqual(await client.effect({}), answer)
})

test('same label, separate principals and private audiences in PLC records', () => {
  const humans = [1, 2].map(n => ({ name: 'human' + n, principal: 'p' + n, label: 'Alex' }))
  const handles = { encounter: 'room', person: 'resident', bodies: { workshop: { ref: 'bench' } },
    humans: Object.fromEntries(humans.map(h => [h.name, h])) }
  const admissions = ['human1', 'human2', 'bench'].map(subject => ({
    subject, controller: subject + '-controller', generation: 1
  }))
  const episodes = ['shared', 'shared', 'private:human1', 'private:human2', 'private'].map((audience, i) => ({
    id: 'e' + i, audience, actor: admissions[[0, 1, 0, 1, 2][i]].controller, epoch: 1,
    at: 10, outcome: 'accepted', parents: []
  }))
  const { views, owners } = receive({ episodes, admissions }, handles, humans)
  assert.deepEqual(views.p1.map(row => row.principal), ['p1', 'p2', 'p1'])
  assert.deepEqual(views.p2.map(row => row.id), ['e0', 'e1', 'e3'])
  assert.deepEqual(views.resident.map(row => row.id), ['e0', 'e1', 'e4'])
  const verify = () => verifyViews(episodes, views, owners, humans, handles.person)
  views.p2[2] = views.p1[2]
  assert.throws(verify, /scope/)
  episodes[2].audience = 'private:human2'
  assert.throws(() => receive({ episodes, admissions }, handles, humans), /scope/)
})

test('nested credential fields and known secret values cannot be assembled', () => {
  for (const key of ['operatorToken', 'controller_token', 'TOKEN', 'session', 'secret', 'grant',
    'password', 'authorization', 'apiKey', 'credential']) {
    assert.throws(() => evidence({ rows: [{ [key]: 'value' }] }), /Unsafe/)
  }
  assert.throws(() => evidence({ detail: 'marker' }, ['marker']), /Unsafe/)
  assert.deepEqual(evidence({ controller: 'garden' }), { controller: 'garden' })
})
