import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { mapDesign, assemble, classify } from '../tools/o230/local-leg-core.mjs'
import { compareDesign } from '../tools/o230/compare-design.mjs'

const draft = JSON.parse(readFileSync(new URL('./fixtures/o230/rowan.json', import.meta.url)))
test('T2607 README maps only the authored Rowan fields', () => {
  assert.deepEqual(mapDesign(draft), {
    id: 'design:fixture-map-clerk', name: 'Rowan',
    instruction: 'Rowan sorts maps and helps visitors find routes. ' +
      'Patient with unfamiliar routes and impatient with smudged labels. ' +
      'Voice: Plain and attentive. Leaves room for questions. Use direct, concrete words. ' +
      'The visitor can talk with you. Speak if you have something to say.'
  })
  const incomplete = structuredClone(draft)
  delete incomplete.authored.voice.rhythm
  assert.throws(() => mapDesign(incomplete), /Missing design field/)
})

test('a manifest mismatch stops comparison before validation', async () => {
  await assert.rejects(compareDesign({ files: { payload: 'wrong' } }, () => Buffer.from('changed')),
    /manifest mismatch/)
})

test('receipt assembly fails closed on nested sensitive keys or filesystem paths', () => {
  for (const key of ['accessToken', 'SESSION', 'secretValue', 'password', 'residentGrant']) {
    assert.throws(() => assemble({ people: [{ [key]: 'example' }] }), /Unsafe/)
  }
  for (const path of ['/private/file', 'at /home/example', '../escape', 'C:\\private']) {
    assert.throws(() => assemble({ data: [{ path }] }), /path/)
  }
  const safe = { requests: [{ path: 'weights/part.gguf' }], device: { cpu: 'example' } }
  assert.deepEqual(assemble(safe), safe)
})

test('only the exact loopback origin is allowed and query values stay out', () => {
  const origin = 'http://127.0.0.1:8081'
  assert.deepEqual(classify(origin + '/index.html?person=example#x', origin),
    { allowed: true, path: 'index.html' })
  for (const url of ['http://127.0.0.1:8082', 'https://127.0.0.1:8081', 'http://localhost:8081',
    'https://example.invalid/private', 'data:text/plain,example']) {
    assert.deepEqual(classify(url, origin), { allowed: false, path: 'blocked' })
  }
})
