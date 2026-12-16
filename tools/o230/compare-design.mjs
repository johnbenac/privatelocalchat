// Both legs compare the original bytes before accepting the producer's draft.
export async function compareDesign(manifest, read, draft, expected, validate) {
  const hashes = {}
  for (const [file, hash] of Object.entries(manifest.files)) {
    const bytes = await read(file)
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    hashes[file] = Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
    if (hashes[file] !== hash) throw new Error('manifest mismatch ' + file)
  }
  const { verdict } = await validate(draft)
  if (verdict !== 'accept' || draft.design.name !== expected.displayName) throw new Error('unexpected draft')
  return { hashes, verdict }
}
