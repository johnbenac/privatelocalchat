// A fake CDN for model discovery: a catalogue (aiofourown-cdn-catalog/1), a MANIFEST.json for each model and a SHRUNK file set (a few KB, real SHA-256), laid out like the
// programme's bucket (`<root>catalog.json`, `<root>models/<family>/<revision>/<file>`). Used by tests/model-discovery.test.mjs (fake fetch) and tests/e2e/model-discovery.e2e.mjs
// (served to the page through the browser's request interception). Nothing here names a real model's pin: a model is whatever the test asks for.
import { createHash } from "node:crypto";

const sha = (b) => createHash("sha256").update(b).digest("hex");
export const bytesFor = (name, n) => Uint8Array.from({ length: n }, (_, i) => (name.charCodeAt(i % name.length) * 31 + i * 7) & 255);
const enc = (s) => new TextEncoder().encode(s);

export const discoveryFor = (over = {}) => ({
  schema: "aiofourown-cdn-model-discovery/1", kind: "language", engine: "wllama", format: "gguf", displayName: "Test Model 1M", entrypoint: "test-model.gguf",
  deviceFit: { minimumStorageBytes: 5000, requiredFeatures: [], basis: { device: "A test device", evidenceSha256: "a".repeat(64) } },
  licensePath: "LICENSE.txt", order: 10, engineCapabilityVersion: 1, architecture: "llama",
  engineConfig: { contextWindowTokens: 2048, maxOutputTokens: 256, chatTemplate: "gguf-header", sampling: { temperature: 0.2, topP: 0.9, topK: 40, repetitionPenalty: 1.05 } },
  ...over,
});

/**
 * models: [{ family, revision, owner?, discovery?: overrides, license?, licenseText?, ggufBytes?, tamperManifest?, lie? (file -> other bytes served), extraFiles?, noDiscovery? }]
 * Returns { root, catalogue, urls: Map(url -> bytes), requests: [url], fetch, setCatalogue(doc) }.
 */
export function buildFakeCdn({ root = "https://fake-cdn.test/", models = [{ family: "Test-Model-1M", revision: "r1" }], catalogueExtra = {} } = {}) {
  const urls = new Map(), families = [], requests = [];
  for (const m of models) {
    const owner = m.owner ?? "plc", disc = discoveryFor({ entrypoint: m.entrypoint ?? "test-model.gguf", ...(m.discovery ?? {}) });
    const licence = enc(m.licenseText ?? "Test licence.\nYou may use this test model for tests.\n");
    const gguf = bytesFor(disc.entrypoint, m.ggufBytes ?? 4000);
    const files = [
      { path: disc.licensePath, bytes: licence.length, sha256: sha(licence), type: "text/plain", data: licence },
      { path: disc.entrypoint, bytes: gguf.length, sha256: sha(gguf), type: "application/octet-stream", data: gguf },
      ...(m.extraFiles ?? []).map((f) => ({ ...f, data: f.data ?? bytesFor(f.path, f.size ?? 100), type: f.type ?? "application/json" })).map((f) => ({ path: f.path, bytes: f.data.length, sha256: sha(f.data), type: f.type, data: f.data })),
    ];
    const total = files.reduce((n, f) => n + f.bytes, 0);
    const manifestDoc = { schema: "aiofourown-cdn-manifest/1", family: m.family, revision: m.revision, owner, published: "2026-12-15T00:00:00Z",
      license: { name: m.license ?? "Apache-2.0", file: disc.licensePath }, files: files.map(({ data, ...f }) => f) };
    const manifestBytes = enc(JSON.stringify(manifestDoc, null, 1));
    const dir = `models/${m.family}/${m.revision}/`;
    urls.set(root + dir + "MANIFEST.json", m.tamperManifest ? enc(JSON.stringify({ ...manifestDoc, published: "2027-01-01T00:00:00Z" }, null, 1)) : manifestBytes);
    for (const f of files) urls.set(root + dir + f.path, m.lie?.[f.path] ?? f.data);
    const row = { bytes: total, family: m.family, files: files.length, license: m.license ?? "Apache-2.0", manifest: dir + "MANIFEST.json", owner, revision: m.revision };
    if (!m.noDiscovery) row.discovery = { ...disc, trust: { mode: "catalog-sha256", manifestSha256: sha(manifestBytes) } };
    families.push(row);
  }
  const catalogue = { families, origin: root.replace(/\/$/, ""), published: "2026-12-15T00:00:00Z", schema: "aiofourown-cdn-catalog/1", ...catalogueExtra };
  urls.set(root + "catalog.json", enc(JSON.stringify(catalogue, null, 1)));
  const respond = (url, init = {}) => {
    requests.push(url);
    const body = urls.get(url);
    if (!body) return new Response("not found", { status: 404 });
    const range = /^bytes=(\d+)-/.exec(init?.headers?.Range ?? "");
    if (range) return new Response(body.slice(Number(range[1])), { status: 206, headers: { "content-range": `bytes ${range[1]}-${body.length - 1}/${body.length}` } });
    return new Response(body, { status: 200 });
  };
  return { root, catalogue, urls, requests, fetch: async (url, init) => respond(String(url), init), respond, setCatalogue(doc) { urls.set(root + "catalog.json", enc(JSON.stringify(doc))); }, sha };
}
