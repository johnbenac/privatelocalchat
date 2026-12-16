import { assemble } from './local-leg-core.mjs'
import { emptyLedger, openExternalEncounter, addParticipant, mapHolder, resolveHolder,
  recordEvent, audienceWithin } from '../../chat/encounters/records.mjs'

function requireMatch(ok) {
  if (!ok) throw Error('Encounter attribution or scope mismatch')
}

export function evidence(data, secrets = []) {
  const result = assemble(data)
  const encoded = JSON.stringify(result)
  if (/(?:hc|bc|op)-[a-f0-9]{24}|authorization|credential|bearer|api[-_]?key/i.test(encoded)
      || secrets.some(value => value && encoded.includes(value))) throw Error('Unsafe evidence')
  return result
}

// Compare the recorded projection against the original wire audiences, independently
// of the PLC audience predicates. A missing, extra or misattributed row fails.
export function verifyViews(episodes, views, owners, humans, person) {
  const viewers = [...humans.map(h => h.principal), person]
  requireMatch(new Set(viewers).size === 3 && Object.keys(views).length === viewers.length)
  for (const viewer of viewers) {
    const human = humans.find(h => h.principal === viewer)
    const expected = episodes.filter(e => e.audience === 'shared' ||
      e.audience === (human ? 'private:' + human.name : 'private'))
    const rows = views[viewer]
    requireMatch(rows?.length === expected.length)
    expected.forEach((episode, i) => {
      const row = rows[i]
      const principal = owners[episode.actor]
      requireMatch(viewers.includes(principal) && row.principal === principal &&
        row.label === (humans.find(h => h.principal === principal)?.label ?? person) &&
        row.id === episode.id && row.actor === episode.actor)
    })
  }
}

export function receive({ episodes, admissions }, handles, humans) {
  const ledger = emptyLedger()
  const encounter = openExternalEncounter(ledger, handles.encounter).encounter.id
  const ref = { encounter }
  const person = handles.person
  const participants = [...humans.map(h => ({ id: h.principal, name: h.label, kind: 'human' })),
    { id: person, name: person, kind: 'agent' }]
  for (const spec of participants) {
    requireMatch(addParticipant(ledger, ref, { ...spec, standing: 'asserted' }).ok)
  }
  const owners = {}
  const epochs = {}
  for (const a of admissions) {
    if (a.kind === 'resource-authority') continue
    const body = Object.values(handles.bodies).find(b => b.ref === a.subject)
    const owner = body ? person : handles.humans[a.subject]?.principal
    requireMatch(owner && a.controller && !owners[a.controller] && mapHolder(ledger, owner, a.controller).ok)
    owners[a.controller] = owner
    epochs[a.controller] = a.generation ?? a.fence
  }
  for (const e of episodes) {
    const speaker = resolveHolder(ledger, ref, e.actor)
    const human = humans.find(h => h.principal === speaker)
    const audience = e.audience === 'shared' ? 'encounter' : [speaker]
    requireMatch(speaker && epochs[e.actor] === e.epoch &&
      (audience === 'encounter' || e.audience === (human ? 'private:' + human.name : 'private')))
    const result = recordEvent(ledger, { encounter, speaker, audience, id: e.id,
      expression: 'external', modality: 'text', authority: 'none', sourceOutcome: e.outcome,
      occurrence: { source: 'sonalon:T2615', id: e.id }, text: JSON.stringify(e), causes: e.parents }, e.at)
    requireMatch(result.ok && !result.duplicate && (result.event.causes ?? []).length === e.parents.length)
    for (const parent of e.parents) requireMatch(audienceWithin(result.event.audience, ledger.events[parent].audience))
  }
  const views = {}
  for (const { id } of participants) {
    views[id] = Object.values(ledger.events)
      .filter(event => audienceWithin({ scope: 'list', participants: [id] }, event.audience))
      .map(event => {
        const p = ledger.participants[event.speaker]
        return { id: event.occ.id, actor: JSON.parse(event.content.text).actor, principal: p.id, label: p.name }
      })
  }
  verifyViews(episodes, views, owners, humans, person)
  return { owners, views }
}
