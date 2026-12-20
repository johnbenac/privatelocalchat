// Read-only offline input check. The controller binds stdout to its deployment record.
import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import { pathToFileURL } from 'node:url'

const pins = {
  kit: { bytes: 10669292, sha256: '663ca2d8c2d4ddbe2d26c200c8150de38ca56d1b49bc12cf5db6385e8e1b4d2a' },
  model: { bytes: 222662560, sha256: '0a8d6a7373602fadfba274a640ba784b86cc6847f1c67f1b0a90fa2ec266b7fb' }
}

export async function verifyFile(path, { bytes, sha256 }) {
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile() || info.size !== bytes) throw Error('unexpected input length or type')
    const hash = createHash('sha256')
    let count = 0
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      count += chunk.length
      hash.update(chunk)
    }
    if (count !== bytes || hash.digest('hex') !== sha256) throw Error('input digest mismatch')
    return { bytes, sha256 }
  } finally {
    await file.close()
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const { values } = parseArgs({ options: { kit: { type: 'string' }, model: { type: 'string' } } })
    if (!values.kit || !values.model) throw Error('missing input')
    const [kit, model] = await Promise.all(['kit', 'model'].map(k => verifyFile(values[k], pins[k])))
    console.log(JSON.stringify({
      kind: 'plc-t3210-inputs/1', node: process.version, checkedAt: Date.now(),
      scope: 'rebuilt baseline only', continuityVerified: false,
      sonalon: '12601676941c42caeaec5b3c4e338249f35111e1', kit, model
    }))
  } catch {
    console.error('T3210 requires --kit and --model matching the pinned baseline bytes')
    process.exitCode = 1
  }
}
