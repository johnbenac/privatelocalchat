// One controller per instance. Never surface the request or transport error.
export function encounterClient(kind, token, send = globalThis.fetch) {
  if (!['human', 'body'].includes(kind) || !token) throw Error('Invalid controller')
  let seq = 0
  async function post(fields) {
    let result
    try {
      const response = await send('/v1/' + kind, {
        method: 'POST', redirect: 'error', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ...fields, token })
      })
      result = await response.json()
      if (response.ok && result.ok === true) return result
    } catch {
      throw Error('Encounter request failed')
    }
    const code = result?.code
    const safe = typeof code === 'string' && /^[a-z][a-z_-]*$/.test(code) && !code.includes(token)
    throw Object.assign(Error('Controller request refused'), { code: safe ? code : 'unexpected_response' })
  }
  if (kind === 'human') return {
    command: (op, fields = {}) => post({ command: { ...fields, op, seq: ++seq } })
  }
  return {
    move: vx => post({ op: 'control', motion: { base: { vx, wz: 0 } } }),
    // A settled decline is a successful lookup with its own receipt.
    effect: effect => post({ op: 'effect', effect })
  }
}
