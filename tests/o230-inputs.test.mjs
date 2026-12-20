import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { verifyFile } from '../tools/o230/t3210.mjs'

test('baseline check rejects truncation and same-length substitution', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'plc-inputs-'))
  t.after(() => rm(dir, { recursive: true }))
  const file = join(dir, 'sample')
  const pin = { bytes: 3, sha256: createHash('sha256').update('abc').digest('hex') }
  await writeFile(file, 'abc')
  assert.deepEqual(await verifyFile(file, pin), pin)
  await writeFile(file, 'abd')
  await assert.rejects(verifyFile(file, pin), /digest/)
  await writeFile(file, 'ab')
  await assert.rejects(verifyFile(file, pin), /length/)
})
