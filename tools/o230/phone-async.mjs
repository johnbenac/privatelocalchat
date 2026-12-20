// Asynchronous page work on the real phone, through plain (synchronous) scripts only.
// Safari's automation on the 15 Pro does not hand back an async script's result: execute_async_script
// answered 3, 4, 5 (a counter) for {a:1} on 20 Dec 2026, whatever the page passed to the callback.
// So the page starts the work and keeps its outcome as a JSON string under a fresh key, and the
// driver reads that key with plain scripts until it is there. A reload loses the key: that reads as
// no answer (a timeout), never as a result.
//   const pageAsync = createPageAsync(phone)   // phone(command) -> drive.py's answer
//   await pageAsync('return await fetch("/x").then(r => r.ok)', [], 20)   -> the value, or throws
let next = 0

export function createPageAsync(phone, { pollMs = 500 } = {}) {
  return async function pageAsync(body, args = [], seconds = 60) {
    const key = '__plcPageAsync' + Date.now().toString(36) + '_' + (++next)
    const start = 'const k = arguments[arguments.length - 1]; window[k] = null;' +
      ' Promise.resolve().then(async () => {' + body + '}).then(' +
      'v => { window[k] = JSON.stringify({ value: v === undefined ? null : v }) },' +
      ' e => { window[k] = JSON.stringify({ failed: String(e && e.message) }) }); return true'
    await phone({ op: 'js', script: start, args: [...args, key] })
    for (const end = Date.now() + seconds * 1000; ; await new Promise(r => setTimeout(r, pollMs))) {
      const { value } = await phone({ op: 'js', script: 'const v = window[arguments[0]]; return typeof v === "string" ? v : null', args: [key] })
      if (typeof value === 'string') {
        await phone({ op: 'js', script: 'delete window[arguments[0]]; return true', args: [key] }).catch(() => {})
        const outcome = JSON.parse(value)
        if ('failed' in outcome) throw Error('page: ' + outcome.failed)
        return outcome.value
      }
      if (Date.now() > end) throw Error('phone page: TimeoutError')
    }
  }
}
