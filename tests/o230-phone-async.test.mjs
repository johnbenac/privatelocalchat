// tools/o230/phone-async.mjs: asynchronous page work through plain scripts only (T2616).
import assert from 'node:assert/strict'
import test from 'node:test'
import { createPageAsync } from '../tools/o230/phone-async.mjs'

// A stand-in for drive.py's plain script command: runs the script as a function body with the
// given arguments in a fake page whose `window` is this object. Async scripts are never used.
function fakePhone() {
  const page = { window: {} }
  const ops = []
  const phone = async command => {
    ops.push(command.op)
    assert.equal(command.op, 'js')
    const run = new Function('window', 'return (function () {' + command.script + '}).apply(null, arguments[1])')
    return { value: run(page.window, command.args ?? []) }
  }
  return { page, ops, phone }
}

test('the value of the page work comes back, with the arguments it was given', async () => {
  const { phone, ops, page } = fakePhone()
  const pageAsync = createPageAsync(phone, { pollMs: 5 })
  const value = await pageAsync('await new Promise(r => setTimeout(r, 30)); return { sum: arguments[0] + arguments[1], list: [1, { c: 2 }] }', [2, 3], 5)
  assert.deepEqual(value, { sum: 5, list: [1, { c: 2 }] })
  assert.ok(ops.every(op => op === 'js'))
  assert.deepEqual(Object.keys(page.window), [], 'the result key is removed once read')
})

test('undefined, false and 0 are results, not missing answers', async () => {
  const { phone } = fakePhone()
  const pageAsync = createPageAsync(phone, { pollMs: 5 })
  assert.equal(await pageAsync('return undefined'), null)
  assert.equal(await pageAsync('return false'), false)
  assert.equal(await pageAsync('return 0'), 0)
})

test('a failure in the page throws with its message', async () => {
  const { phone } = fakePhone()
  const pageAsync = createPageAsync(phone, { pollMs: 5 })
  await assert.rejects(pageAsync('throw new Error("handoff refused")'), /^Error: page: handoff refused$/)
})

test('a page that loses the result (a reload) times out; nothing is read as a result', async () => {
  const { phone, page } = fakePhone()
  const pageAsync = createPageAsync(phone, { pollMs: 5 })
  const pending = pageAsync('await new Promise(r => setTimeout(r, 20)); return "late"', [], 0.2)
  page.window = {} // the reload: a new window before the work finishes
  await assert.rejects(pending, /phone page: TimeoutError/)
})

test('parallel page work keeps separate results', async () => {
  const { phone } = fakePhone()
  const pageAsync = createPageAsync(phone, { pollMs: 5 })
  const delays = [40, 5, 25, 10, 0, 35, 15, 20]
  const results = await Promise.all(delays.map((ms, i) =>
    pageAsync('await new Promise(r => setTimeout(r, arguments[0])); return arguments[1]', [ms, i], 5)))
  assert.deepEqual(results, delays.map((_, i) => i))
})
