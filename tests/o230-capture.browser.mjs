import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { captureOrigin, capture } from '../tools/o230/capture-origin.mjs'

test('cold offline restart preserves exact entries and receipts with the server stopped', { timeout: 90000 }, async t => {
  const dir = await mkdtemp(join(process.env.PLC_E2E_PROFILE_ROOT, 'capture-'))
  const site = await captureOrigin()
  let browser
  t.after(async () => {
    await browser?.close()
    await site.stop()
    await rm(dir, { recursive: true })
  })
  for (const path of ['/unknown', '/?query', '/producer.mjs?q']) {
    assert.equal((await fetch(site.origin + path)).status, 404)
  }
  assert.equal((await fetch(site.origin, { method: 'POST' })).status, 404)
  const enrollment = { person: 'test', encounter: 'control', principal: 'local', client: 'one', incarnation: '1' }
  browser = await chromium.launchPersistentContext(dir)
  const page = browser.pages()[0]
  await page.goto(site.origin)
  assert.deepEqual(await page.evaluate(capture, { enrollment, fresh: true }), [])
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null)
  await site.stop()
  const atCut = site.requests()
  await browser.setOffline(true)
  const input = { occurrence: 'control', value: 'sample', parents: [], frontier: {} }
  const records = await page.evaluate(capture, { enrollment, input })
  assert.equal(records.length, 1)
  await browser.close()
  browser = await chromium.launchPersistentContext(dir, { offline: true })
  const restarted = browser.pages()[0]
  await restarted.goto(site.origin)
  assert.deepEqual(await restarted.evaluate(capture, { enrollment }), records)
  assert.equal(site.requests(), atCut)
  await site.start()
  await browser.setOffline(false)
  assert.deepEqual(await restarted.evaluate(capture, { enrollment, input }), records)
})
