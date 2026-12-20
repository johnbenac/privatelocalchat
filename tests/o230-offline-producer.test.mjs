import test from 'node:test'
import assert from 'node:assert/strict'
import { openOfflineProducer } from '../tools/o230/offline-producer.mjs'

const scope = { person:'person', encounter:'encounter', principal:'visitor', client:'desktop', incarnation:'1' }
test('enrollment rejects missing identities, wrong incarnation and credentials before storage', async () => {
  for (const change of [{client:''},{person:null},{principal:''},{incarnation:'2'},{token:'unexpected'}]) {
    await assert.rejects(openOfflineProducer({...scope,...change}), /invalid_enrollment/)
  }
})
