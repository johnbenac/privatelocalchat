// Isolated O230 exercise only. The operator supplies an authorized enrollment.
// No grant, host acknowledgement, dispatch or reconciliation is produced here.
const encoder = new TextEncoder()
const bytes = value => encoder.encode(JSON.stringify(value))
const sha = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
  n => n.toString(16).padStart(2, '0')).join('')
const id = value => typeof value === 'string' && value.trim() && value.length <= 256
const object = value => value && Object.getPrototypeOf(value) === Object.prototype
const check = (condition, code) => { if (!condition) throw Error(code) }
const only = (value, names) => object(value) && Object.keys(value).every(k => names.includes(k))

// Hash both byte strings before entering a write transaction. IndexedDB can
// auto-commit if a transaction waits for a non-IDB promise (notably on Safari).
async function makeRecord(scope, input, sequence) {
  const { person, encounter, principal, client: origin, incarnation } = scope
  const { occurrence, value, parents, frontier } = input
  const entry = { occurrence, origin, incarnation, sequence, kind: 'speech', value, parents, frontier }
  check(bytes({ ...entry, participant: principal }).length <= 16384, 'entry_too_large')
  const entrySha256 = await sha(bytes(entry))
  const receiptBytes = bytes({ durability: 'local', person, encounter, principal, origin,
    incarnation, occurrence, sequence, entrySha256, at: Date.now() })
  return { entry, receiptBytes, entrySha256, receiptSha256: await sha(receiptBytes) }
}

async function verify(scope, row, sequence) {
  const { entry, entrySha256, receiptBytes, receiptSha256 } = row
  const receipt = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(receiptBytes))
  check(receipt.durability === 'local' && receipt.person === scope.person &&
    receipt.encounter === scope.encounter && receipt.principal === scope.principal &&
    receipt.origin === scope.client && entry.origin === scope.client &&
    receipt.incarnation === scope.incarnation && entry.incarnation === scope.incarnation &&
    receipt.sequence === sequence && entry.sequence === sequence &&
    receipt.occurrence === entry.occurrence && receipt.entrySha256 === entrySha256 &&
    await sha(bytes(entry)) === entrySha256 && await sha(receiptBytes) === receiptSha256,
  'invalid_local_record')
  return row
}

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('plc-o230-offline', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('journals')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => db.close()
      resolve(db)
    }
  })
}

// Small synthetic histories, one ordered array per enrollment. Atomic
// read/compare/write keeps the entry, receipt and sequence together on crash.
function transact(db, key, mode, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('journals', mode, { durability: 'strict' })
    const store = tx.objectStore('journals')
    const read = store.get(key)
    let result, failure
    read.onsuccess = () => {
      try { result = work(read.result, rows => store.put(rows, key)) }
      catch (error) { failure = error; tx.abort() }
    }
    tx.oncomplete = () => resolve(result)
    tx.onabort = () => reject(failure ?? tx.error ?? Error('transaction_aborted'))
  })
}

export async function openOfflineProducer(enrollment, { fresh = false } = {}) {
  const fields = ['person', 'encounter', 'principal', 'client', 'incarnation']
  check(only(enrollment, fields) && fields.every(k => id(enrollment[k])) &&
    enrollment.incarnation === '1' && typeof fresh === 'boolean', 'invalid_enrollment')
  const scope = { ...enrollment }
  const key = fields.map(k => scope[k])
  const db = await connect()
  const present = rows => { check(Array.isArray(rows), 'local_history_unavailable'); return rows }
  const read = () => transact(db, key, 'readonly', present)
  try {
    if (fresh) {
      await transact(db, key, 'readwrite', (rows, save) => {
        check(rows === undefined, 'already_enrolled')
        save([])
      })
    } else await read()
  } catch (error) { db.close(); throw error }

  async function replay() {
    const rows = await read()
    return Promise.all(rows.map((row, index) => verify(scope, row, index + 1)))
  }

  async function append(input) {
    check(only(input, ['occurrence', 'value', 'parents', 'frontier']) && id(input.occurrence) &&
      typeof input.value === 'string' && input.value.trim() && Array.isArray(input.parents) &&
      input.parents.length <= 64 && Array.from(input.parents).every(id) &&
      new Set(input.parents).size === input.parents.length && !input.parents.includes(input.occurrence) &&
      object(input.frontier) &&
      Object.entries(input.frontier).every(([k, v]) => id(k) && Number.isSafeInteger(v) && v > 0),
    'invalid_entry')
    const { occurrence, value, parents, frontier } = structuredClone(input)
    const request = { occurrence, value, parents, frontier }
    let count = (await read()).length
    for (;;) {
      const candidate = await makeRecord(scope, request, count + 1)
      const result = await transact(db, key, 'readwrite', (rows, save) => {
        const index = present(rows).findIndex(row => row.entry.occurrence === occurrence)
        if (index !== -1) return { existing: rows[index], index }
        if (rows.length !== count) return { retry: rows.length }
        rows.push(candidate)
        save(rows)
        return { written: true }
      })
      if (result.written) return candidate
      if (result.existing) {
        const existing = await verify(scope, result.existing, result.index + 1)
        const prior = existing.entry
        check(prior.value === value && JSON.stringify(prior.parents) === JSON.stringify(parents) &&
          JSON.stringify(prior.frontier) === JSON.stringify(frontier), 'conflicting_occurrence')
        return existing
      }
      count = result.retry
    }
  }
  return { append, replay, close: () => db.close() }
}
