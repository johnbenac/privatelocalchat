// PLC O230 consumer 1.0.0. Keep the invitation and session out of URLs.
const version = '1.0.0'
const routes = { admission: '/v1/admissions', contribution: '/v1/contributions', replay: '/v1/replays' }

export async function discover(base, transport = fetch) {
  async function request(path, options) {
    const response = await transport(new URL(path, base), {
      redirect: 'error', credentials: 'omit', ...options
    })
    const result = await response.json()
    if (!response.ok) {
      throw Object.assign(new Error(result.error), { code: result.error, status: response.status })
    }
    if (result.version !== version) throw new Error('unexpected version')
    return result
  }

  const info = await request('/.well-known/o230-person-service')
  if (!info.versions?.includes(version) || !info.audience ||
      Object.keys(routes).some(key => info.routes?.[key] !== routes[key])) {
    throw new Error('unsupported service')
  }

  async function admit({ session, invitation, expectedPerson, clientId }) {
    const post = (path, fields, grant) => request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-sonalon-fixture-session': session,
        ...(grant && { authorization: 'Bearer ' + grant })
      },
      body: JSON.stringify({ ...fields, version, audience: info.audience })
    })
    const { person, participant, encounter, grant } =
      await post(routes.admission, { invitation, expectedPerson })
    if (person !== expectedPerson || !grant || !participant || !encounter) throw new Error('invalid admission')
    const scope = { person, encounter }
    return {
      identity: Object.freeze({ clientId, ...scope, participant }),
      replay: (cursor = 0) => post(routes.replay, { ...scope, cursor }, grant),
      contribute: operation => post(routes.contribution, { ...operation, ...scope }, grant),
      async replace(nextId) {
        const next = await admit({ session, invitation, expectedPerson, clientId: nextId })
        if (next.identity.participant !== participant || next.identity.encounter !== encounter ||
            next.sameGrant(grant)) throw new Error('invalid replacement')
        return next
      },
      sameGrant: candidate => candidate === grant
    }
  }
  return { info, admit }
}

// Snapshot the whole request before sending. A retry needs the same content as well as the ID.
export function operation({ participant, encounter }, occurrence, sequence, value, kind = 'utterance') {
  return Object.freeze({
    occurrence, sequence, value, kind, origin: 'origin-' + participant + '.' + encounter,
    incarnation: '1', parents: Object.freeze([]), frontier: Object.freeze({})
  })
}
