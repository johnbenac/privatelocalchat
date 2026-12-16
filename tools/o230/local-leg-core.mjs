export function mapDesign({ design, authored }) {
  const { designId: id, name } = design
  const { identity, temperament, voice } = authored
  const parts = [id, name, identity.premise, temperament.summary, voice.description, voice.rhythm, voice.diction]
  if (parts.some(value => typeof value !== 'string' || !value.trim())) throw Error('Missing design field')
  const instruction = [identity.premise, temperament.summary,
    'Voice: ' + voice.description + ' ' + voice.rhythm + ' ' + voice.diction,
    'The visitor can talk with you. Speak if you have something to say.'].join(' ')
  return { id, name, instruction }
}

export function classify(url, origin) {
  const target = new URL(url)
  if (target.origin !== origin || target.protocol !== 'http:') return { allowed: false, path: 'blocked' }
  // Origin-relative, no query values. The desk selection is recorded separately.
  return { allowed: true, path: target.pathname.slice(1) }
}

export function assemble(data) {
  const result = JSON.parse(JSON.stringify(data))
  function check(value) {
    if (typeof value === 'string' && /(?:^|[\s"'=:(])(?:\/|[a-z]:\\|\.\.\/)|\\\\/i.test(value)) {
      throw Error('Unexpected path in evidence')
    }
    if (!value || typeof value !== 'object') return
    for (const [key, child] of Object.entries(value)) {
      if (/token|session|secret|password|grant/i.test(key)) throw Error('Unsafe evidence field')
      check(key)
      check(child)
    }
  }
  check(result)
  return result
}
