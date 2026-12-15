// Run-time model discovery, the pure part (docs/MODEL-DISCOVERY.md). A model is data, an engine is code: this module reads the programme's CDN catalogue
// (`aiofourown-cdn-catalog/1`) and each record's discovery block (`aiofourown-cdn-model-discovery/1`, Infra's CDN-MODEL-DISCOVERY.md) against a CLOSED schema,
// and says, for every row, whether this version of the app can offer it. It touches no network, no storage and no window global: everything it needs is passed in.
//
//   sourceRootOf(modelRoot)            the root the catalogue and manifests live under, derived from the configured model source (never a built-in origin)
//   readCatalogue(raw, { sourceRoot }) -> { published, rows }   each row is "offered" or "unavailable" (with a code); rows without a discovery record are not listed
//   checkManifestBytes(bytes, row, sha256Hex)  the manifest's SHA-256 against the catalogue's pin BEFORE a byte of it is parsed -> the manifest
//   installerManifest(row, manifest)   the shape the shared file-set installer reads (runtime/providers/file-set-installer.mjs)
//   deviceFit(row, env)                advisory sentences and the one hard need (a browser feature the engine requires)
//
// An unknown engine, format, kind, engineConfig key or top-level key, a newer engineCapabilityVersion, a bad path or an executable asset is never an error that
// reaches the person: the row is "unavailable" and the UI says "Not available in this version". Adding a model for an engine listed in ENGINES below changes no code.
import { manifestFromDescriptor, rightsForLicence, mediaOf, slug } from "../../runtime/providers/manifest-view.mjs";

export const CATALOGUE_SCHEMA = "aiofourown-cdn-catalog/1";
export const DISCOVERY_SCHEMA = "aiofourown-cdn-model-discovery/1";
export const MANIFEST_SCHEMA = "aiofourown-cdn-manifest/1";
export const KINDS = Object.freeze(["language", "speech-synthesis", "speech-recognition", "embedding", "image"]);
export const TRUST_MODE = "catalog-sha256";

/**
 * Every engine/format pair this version KNOWS the name of, and the part of it the app can DO. `offer` is true only where the app has a verified download path and a
 * reader of engineConfig; a name that is listed with offer false is shown as "not available in this version" (a later version turns it on in this table and in code that reads it).
 * `capability` is the highest engineCapabilityVersion this version understands for the engine. `configKeys` is the closed key set of engineConfig.
 */
export const ENGINES = Object.freeze({
  wllama: Object.freeze({ formats: ["gguf"], kinds: ["language"], capability: 1, offer: true, configKeys: ["contextWindowTokens", "maxOutputTokens", "chatTemplate", "sampling"] }),
  webllm: Object.freeze({ formats: ["mlc"], kinds: ["language"], capability: 1, offer: false, configKeys: ["modelId", "contextWindowTokens", "maxOutputTokens", "modelLibrary"] }),
  kitten: Object.freeze({ formats: ["onnx"], kinds: ["speech-synthesis"], capability: 1, offer: false, configKeys: [] }),
  kokoro: Object.freeze({ formats: ["onnx"], kinds: ["speech-synthesis"], capability: 1, offer: false, configKeys: [] }),
  speecht5: Object.freeze({ formats: ["onnx"], kinds: ["speech-synthesis"], capability: 1, offer: false, configKeys: [] }),
  whisper: Object.freeze({ formats: ["onnx"], kinds: ["speech-recognition"], capability: 1, offer: false, configKeys: [] }),
  "tiny-sd": Object.freeze({ formats: ["onnx"], kinds: ["image"], capability: 1, offer: false, configKeys: [] }),
  embedding: Object.freeze({ formats: ["onnx"], kinds: ["embedding"], capability: 1, offer: false, configKeys: [] }),
});

const HEX64 = /^[0-9a-f]{64}$/;
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const PATH_SEG = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;
const posInt = (v) => Number.isSafeInteger(v) && v > 0;
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const text = (v, max = 200) => typeof v === "string" && v.trim().length > 0 && v.length <= max && !/[\u0000-\u001f\u007f]/.test(v);
const onlyKeys = (o, keys) => Object.keys(o).every((k) => keys.includes(k));
/** A plain relative path of a data file: no scheme, no climbing, no backslash, no empty segment, and at most 6 segments. */
export const safePath = (p) => typeof p === "string" && p.length > 0 && p.length <= 200 && !p.includes("\\") && !/^[A-Za-z][A-Za-z0-9+.-]*:/.test(p) &&
  p.split("/").length <= 6 && p.split("/").every((s) => s !== "." && s !== ".." && PATH_SEG.test(s));
const EXECUTABLE_EXT = /\.(js|mjs|cjs|wasm|wat|html?|xhtml|svg|sh|bash|bat|cmd|exe|dll|so|dylib|node|py|php|jar|com|msi|ps1)$/i;
const EXECUTABLE_TYPE = /javascript|ecmascript|wasm|html|svg|x-sh|shellscript|executable|x-msdownload|x-python|x-php|java-archive/i;
/** A file the app must never fetch as a model asset: code, markup, or a script by name or by declared type. */
export const isExecutableAsset = (name, type) => EXECUTABLE_EXT.test(String(name)) || EXECUTABLE_TYPE.test(String(type ?? ""));

const bad = (code, message) => ({ ok: false, code, message });
const good = (value) => ({ ok: true, value });
const urlOf = (s) => { try { return new URL(s); } catch { return null; } };

/**
 * Where the catalogue and the manifests live: the configured model source's root, one folder up when that root ends in `models/` (the programme's bucket keeps
 * `catalog.json` beside the `models/` folder). `modelRoot` is the app's configured root (appConfig().modelRoot()); nothing here names an origin of its own.
 */
export function sourceRootOf(modelRoot, base = globalThis.location?.href) {
  const u = new URL(modelRoot, base);
  if (!/^https?:$/.test(u.protocol)) throw new RangeError("the model source must be an http(s) address");
  if (!u.pathname.endsWith("/")) u.pathname += "/";
  u.search = ""; u.hash = "";
  if (/\/models\/$/.test(u.pathname)) u.pathname = u.pathname.slice(0, -"models/".length);
  return u.href;
}
/** An address under the source root from a catalogue-relative path; null when it would leave the root (a path is checked by safePath first). */
export function urlUnder(sourceRoot, relPath) {
  if (!safePath(relPath)) return null;
  const u = new URL(relPath.split("/").map(encodeURIComponent).join("/"), sourceRoot);
  return u.href.startsWith(sourceRoot) && u.origin === new URL(sourceRoot).origin ? u.href : null;
}
/** The folder (with a trailing slash) a manifest sits in. */
export const folderOf = (manifestPath) => manifestPath.slice(0, manifestPath.lastIndexOf("/") + 1);

// ---------------------------------------------------------------- the discovery record
const TOP_KEYS = ["schema", "kind", "engine", "format", "displayName", "entrypoint", "deviceFit", "engineCapabilityVersion", "architecture", "engineConfig", "licensePath", "order", "trust"];
const FIT_KEYS = ["minimumStorageBytes", "requiredFeatures", "referenceDeviceMemoryBytes", "basis"];

function readWllamaConfig(c) {
  if (!isObj(c)) return bad("config-shape", "engineConfig must be an object");
  if (!onlyKeys(c, ENGINES.wllama.configKeys)) return bad("config-key", "engineConfig has a key this version does not know");
  if (!posInt(c.contextWindowTokens) || !posInt(c.maxOutputTokens) || c.maxOutputTokens >= c.contextWindowTokens) return bad("config-value", "context and output sizes are not usable");
  if (c.contextWindowTokens > 1048576) return bad("config-value", "context is out of range");
  if (c.chatTemplate !== undefined && c.chatTemplate !== "gguf-header") return bad("config-value", "the chat template must come from the model file");
  const out = { contextWindowTokens: c.contextWindowTokens, maxOutputTokens: c.maxOutputTokens, chatTemplate: "gguf-header" };
  if (c.sampling !== undefined) {
    const s = c.sampling;
    if (!isObj(s) || !onlyKeys(s, ["temperature", "topP", "topK", "repetitionPenalty"])) return bad("config-key", "sampling has a key this version does not know");
    const num = (v, lo, hi, loOpen = false) => typeof v === "number" && Number.isFinite(v) && (loOpen ? v > lo : v >= lo) && v <= hi;
    if ((s.temperature !== undefined && !num(s.temperature, 0, 2)) || (s.topP !== undefined && !num(s.topP, 0, 1, true)) ||
        (s.topK !== undefined && !(Number.isInteger(s.topK) && s.topK >= 0 && s.topK <= 1000)) || (s.repetitionPenalty !== undefined && !num(s.repetitionPenalty, 0.5, 2))) return bad("config-value", "a sampling value is out of range");
    out.sampling = { ...s };
  }
  return good(out);
}

/**
 * One discovery record. `{ ok:true, value }` is a structurally valid record whose engine this version offers; otherwise `{ ok:false, code }` with a code of
 * `schema`, `kind`, `engine-unknown`, `format-unknown`, `engine-pair`, `engine-not-offered`, `capability-newer`, `config-*`, `fields`, `path`, `trust`.
 * A record with a newer capability version or an engine not offered is reported before its engineConfig is read (the keys of a newer ABI are not ours to judge).
 */
export function readDiscovery(raw) {
  if (!isObj(raw) || raw.schema !== DISCOVERY_SCHEMA) return bad("schema", "not a discovery record this version reads");
  if (!onlyKeys(raw, TOP_KEYS)) return bad("fields", "the record has a field this version does not know");
  if (!KINDS.includes(raw.kind)) return bad("kind", "unknown kind");
  if (!text(raw.engine, 40) || !text(raw.format, 40)) return bad("fields", "engine and format are required");
  const engine = Object.hasOwn(ENGINES, raw.engine) ? ENGINES[raw.engine] : null;
  if (!engine) return bad("engine-unknown", "unknown engine");
  if (!engine.formats.includes(raw.format)) return bad("format-unknown", "unknown format for this engine");
  if (!engine.kinds.includes(raw.kind)) return bad("engine-pair", "this engine does not serve this kind");
  if (!posInt(raw.engineCapabilityVersion)) return bad("fields", "engineCapabilityVersion must be a positive integer");
  if (raw.engineCapabilityVersion > engine.capability) return bad("capability-newer", "needs a newer version of the engine");
  if (!engine.offer) return bad("engine-not-offered", "this version does not offer this engine");
  if (!text(raw.displayName, 80) || !safePath(raw.entrypoint) || !safePath(raw.licensePath) || !Number.isSafeInteger(raw.order) || raw.order < 0) return bad("fields", "displayName, entrypoint, licensePath or order is not usable");
  if (isExecutableAsset(raw.entrypoint, "") || isExecutableAsset(raw.licensePath, "")) return bad("path", "an executable asset is refused");
  if (raw.architecture !== undefined && !(typeof raw.architecture === "string" && SLUG.test(raw.architecture))) return bad("fields", "architecture is not an identifier");
  const f = raw.deviceFit;
  if (!isObj(f) || !onlyKeys(f, FIT_KEYS) || !posInt(f.minimumStorageBytes) || !Array.isArray(f.requiredFeatures) || new Set(f.requiredFeatures).size !== f.requiredFeatures.length ||
      !f.requiredFeatures.every((x) => typeof x === "string" && SLUG.test(x)) || (f.referenceDeviceMemoryBytes !== undefined && !posInt(f.referenceDeviceMemoryBytes)) ||
      !isObj(f.basis) || !onlyKeys(f.basis, ["device", "evidenceSha256"]) || !text(f.basis.device, 300) || !HEX64.test(f.basis.evidenceSha256 ?? "")) return bad("fields", "deviceFit is not usable");
  const t = raw.trust;
  if (!isObj(t) || !onlyKeys(t, ["mode", "manifestSha256"]) || t.mode !== TRUST_MODE || !HEX64.test(t.manifestSha256 ?? "")) return bad("trust", "no usable trust pin");
  const config = readWllamaConfig(raw.engineConfig);
  if (!config.ok) return config;
  return good({
    kind: raw.kind, engine: raw.engine, format: raw.format, displayName: raw.displayName.trim(), entrypoint: raw.entrypoint, licensePath: raw.licensePath, order: raw.order,
    architecture: raw.architecture ?? null, engineCapabilityVersion: raw.engineCapabilityVersion, engineConfig: config.value,
    deviceFit: { minimumStorageBytes: f.minimumStorageBytes, requiredFeatures: [...f.requiredFeatures], referenceDeviceMemoryBytes: f.referenceDeviceMemoryBytes ?? null, basis: { ...f.basis } },
    manifestSha256: t.manifestSha256,
  });
}

// ---------------------------------------------------------------- the catalogue
/**
 * The catalogue. `sourceRoot` is where it was fetched from (sourceRootOf): a catalogue that names another origin, or a row whose manifest path leaves the root, is refused.
 * Throws a plain Error (code `catalogue`) when the document itself is unusable; a bad row is a row marked unavailable, never an error. `shipped(dir)` hides rows the app already ships.
 */
export function readCatalogue(raw, { sourceRoot, shipped = () => false, maxRows = 64 } = {}) {
  const fail = (message) => Object.assign(new Error(message), { code: "catalogue" });
  if (!isObj(raw) || raw.schema !== CATALOGUE_SCHEMA || !Array.isArray(raw.families)) throw fail("This is not a model catalogue this version reads.");
  if (raw.origin !== undefined && (typeof raw.origin !== "string" || new URL(sourceRoot).origin !== urlOf(raw.origin)?.origin)) throw fail("The catalogue names a different origin than the model source.");
  const rows = [], seen = new Set();
  for (const fam of raw.families) {
    if (!isObj(fam) || fam.discovery === undefined) continue; // a row without a discovery record is for other consumers
    if (rows.length >= maxRows) break;
    const base = { owner: fam.owner, family: fam.family, revision: fam.revision, license: typeof fam.license === "string" ? fam.license : null, bytes: fam.bytes, fileCount: fam.files, manifest: fam.manifest };
    const idOk = text(fam.owner, 60) && text(fam.family, 120) && text(fam.revision, 120) && /^[A-Za-z0-9._+-]+$/.test(fam.family + fam.owner + fam.revision);
    const manifestUrl = idOk ? urlUnder(sourceRoot, fam.manifest) : null;
    if (!idOk || !manifestUrl || !/\/MANIFEST\.json$/.test(fam.manifest)) continue; // no identity or a path outside the root: nothing to show or to fetch
    const key = fam.owner + "/" + fam.family + "@" + fam.revision;
    if (seen.has(key)) continue;
    seen.add(key);
    if (shipped(folderOf(fam.manifest))) continue;
    const d = readDiscovery(fam.discovery);
    const label = d.ok ? d.value.displayName : text(fam.discovery?.displayName, 80) ? fam.discovery.displayName.trim() : text(fam.family, 120) ? fam.family : "A model";
    const row = { ...base, key, manifestUrl, label, rawDiscovery: fam.discovery, order: d.ok ? d.value.order : Number.MAX_SAFE_INTEGER, status: "offered", code: null, discovery: d.ok ? d.value : null };
    if (!d.ok) { row.status = "unavailable"; row.code = d.code; }
    else if (!posInt(fam.bytes) || !posInt(fam.files) || !text(fam.license, 80)) { row.status = "unavailable"; row.code = "fields"; }
    rows.push(row);
  }
  rows.sort((a, b) => a.order - b.order || (a.family < b.family ? -1 : a.family > b.family ? 1 : 0));
  return { published: typeof raw.published === "string" ? raw.published.slice(0, 40) : null, rows };
}

// ---------------------------------------------------------------- the manifest
const enc = new TextEncoder();
/** The bytes of a string the way the network would have sent them (for the cache, which keeps the text and re-checks it). */
export const bytesOfText = (s) => enc.encode(s);
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The manifest, checked against the catalogue's pin. Its SHA-256 is compared with `trust.manifestSha256` BEFORE the bytes are parsed; then its identity, its licence, its files
 * (safe paths, no executable asset, sizes and digests) and the totals the catalogue states. Throws an Error with a `code`; returns the parsed manifest.
 */
export async function checkManifestBytes(bytes, row, sha256Hex) {
  const fail = (code, message) => Object.assign(new Error(message), { code });
  if (!(bytes instanceof Uint8Array) || bytes.length === 0 || bytes.length > 262144) throw fail("manifest-size", "The model's file list has an unusable size.");
  if (await sha256Hex(bytes) !== row.discovery.manifestSha256) throw fail("manifest-sha256", "The model's file list does not match the catalogue's checksum, so it is refused.");
  let m;
  try { m = JSON.parse(new TextDecoder().decode(bytes)); } catch { throw fail("manifest-json", "The model's file list could not be read."); }
  if (!isObj(m) || m.schema !== MANIFEST_SCHEMA || m.family !== row.family || m.revision !== row.revision || m.owner !== row.owner) throw fail("manifest-identity", "The model's file list is for another model.");
  if (!isObj(m.license) || !text(m.license.name, 80) || m.license.name !== row.license || m.license.file !== row.discovery.licensePath) throw fail("manifest-license", "The licence in the file list does not match the catalogue.");
  if (m.discovery !== undefined) { const { trust, ...rest } = row.rawDiscovery ?? {}; if (!sameJson(sortKeys(m.discovery), sortKeys(rest))) throw fail("manifest-discovery", "The model's own description does not match the catalogue."); }
  if (!Array.isArray(m.files) || m.files.length < 2 || m.files.length > 64 || m.files.length !== row.fileCount) throw fail("manifest-files", "The file list does not match the catalogue.");
  const seen = new Set(); let total = 0;
  for (const f of m.files) {
    if (!isObj(f) || !safePath(f.path) || !posInt(f.bytes) || !HEX64.test(f.sha256 ?? "") || !text(f.type ?? "", 100)) throw fail("manifest-file", "A file in the list is not usable.");
    if (isExecutableAsset(f.path, f.type)) throw fail("manifest-executable", "The file list holds code, which this app never downloads as a model.");
    const folded = f.path.normalize("NFC").toLowerCase();
    if (seen.has(folded)) throw fail("manifest-file", "A file is listed twice.");
    seen.add(folded); total += f.bytes;
  }
  const names = new Set(m.files.map((f) => f.path));
  if (!names.has(row.discovery.entrypoint) || !names.has(row.discovery.licensePath)) throw fail("manifest-files", "The entrypoint or the licence is not in the file list.");
  if (total !== row.bytes) throw fail("manifest-total", "The sizes in the file list do not add up to the catalogue's size.");
  return m;
}
function sortKeys(v) { return Array.isArray(v) ? v.map(sortKeys) : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v; }

/** The manifest the shared file-set installer reads: the entrypoint is the model file, the licence is the licence, everything else is data. Shaped like image-manifest.mjs. */
export function installerManifest(row, manifest) {
  const d = row.discovery;
  const role = (p) => (p === d.entrypoint ? "weights" : p === d.licensePath ? "licence" : "data");
  const descriptor = {
    resource: { id: "resource:model/discovered-" + slug(row.owner + "-" + row.family), kind: "inert", class: "model-resource", revision: row.revision, label: d.displayName },
    artifacts: manifest.files.map((f) => ({ name: f.path, role: role(f.path), sha256: f.sha256, bytes: f.bytes, mediaType: mediaOf(f.path) })),
    runtime: { engine: d.engine, version: String(d.engineCapabilityVersion) },
    rights: rightsForLicence(row.license),
  };
  return manifestFromDescriptor(descriptor, { engine: d.engine, adapter: d.engine, needs: { webgpu: false, opfs: true, threadsBasis: "not stated" }, io: { inputs: ["text"], outputs: ["text"] } });
}

// ---------------------------------------------------------------- the chat-engine entry (docs/MODEL-DISCOVERY.md, "Loading")
/** Every tier this module makes starts with this, so the page can tell a discovered tier from a shipped one without naming a model. */
export const DISCOVERED_TIER_PREFIX = "more-";
export const isDiscoveredTier = (tier) => typeof tier === "string" && tier.startsWith(DISCOVERED_TIER_PREFIX);
/** The tier key of a row: the prefix, the owner, the family and the start of the revision; letters, digits, dots and hyphens only (what the model host accepts). */
export function tierKeyFor(row) {
  const rev = String(row.revision).replace(/[^A-Za-z0-9]/g, "").slice(0, 12);
  return (DISCOVERED_TIER_PREFIX + slug(row.owner + "-" + row.family) + "-" + rev).slice(0, 120);
}
/**
 * The `createCatalog` entry a running model host takes (host.addTier, model-runtime 1.17.0) for an offered language row, made only from the catalogue row and its verified manifest:
 * nothing here names a model. `directory` is the private-storage folder names the model's file set is kept under (the same ones the installer wrote), so the engine reads the very files that
 * were checked while downloading. The engine loads the file `entrypoint` and refuses it unless its size and SHA-256 are the manifest's.
 */
export function languageEntry(row, manifest, { directory }) {
  const d = row.discovery;
  if (!d || d.kind !== "language" || d.engine !== "wllama" || d.format !== "gguf") throw new RangeError("only a language model for the wllama engine can be loaded");
  const entry = manifest.files.find((f) => f.path === d.entrypoint);
  if (!entry) throw new RangeError("the entrypoint is not in the file list");
  const key = tierKeyFor(row);
  return {
    key, engine: "wllama", manifest: installerManifest(row, manifest), dir: folderOf(row.manifest), fileSet: { entrypoint: d.entrypoint, directory: [...directory] },
    info: {
      label: d.displayName, modelId: row.family, license: row.license, engine: "wllama", adapter: "wllama", quantization: null, discovered: true,
      contextWindowTokens: d.engineConfig.contextWindowTokens, maxOutputTokens: d.engineConfig.maxOutputTokens, downloadBytes: entry.bytes, memory: { steadyBytes: null, peakBytes: null },
      strengths: "Listed by the model source; every file is checked against its published list.", provenance: "catalogue-pinned",
    },
  };
}

// ---------------------------------------------------------------- device fit
const GB = (n) => (n >= 1e8 ? (n / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(n / 1e6)) + " MB");
/** The browser features a required-feature name stands for. A name this version cannot test is "not available in this version". */
export const FEATURE_TESTS = Object.freeze({
  "wasm-simd": () => { try { return WebAssembly.validate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11])); } catch { return false; } },
});
/**
 * Plain words about fit. `env`: { storageFreeBytes?, deviceMemoryGB?, hasFeature?(name) }. `missing` lists features the engine needs and this browser lacks or this version cannot test
 * (the one hard stop, since the engine cannot run without them); everything else is advice. The reference figure is what was seen on one device, never a minimum.
 */
export function deviceFit(row, env = {}) {
  const f = row.discovery.deviceFit, lines = [], has = env.hasFeature ?? ((n) => (FEATURE_TESTS[n] ? FEATURE_TESTS[n]() : false));
  const missing = f.requiredFeatures.filter((n) => !has(n));
  if (f.referenceDeviceMemoryBytes) lines.push("Tried on " + f.basis.device + ", which reported about " + GB(f.referenceDeviceMemoryBytes) + " of memory. That is one device, not a minimum.");
  else lines.push("Tried on " + f.basis.device + ". The memory it needs is not measured.");
  lines.push("It needs about " + GB(f.minimumStorageBytes) + " of free space in this browser.");
  if (Number.isFinite(env.storageFreeBytes) && env.storageFreeBytes < f.minimumStorageBytes) lines.push("This browser reports about " + GB(env.storageFreeBytes) + " free, which may not be enough.");
  if (f.referenceDeviceMemoryBytes && Number.isFinite(env.deviceMemoryGB) && env.deviceMemoryGB * 1e9 < f.referenceDeviceMemoryBytes) lines.push("This device reports about " + env.deviceMemoryGB + " GB of memory, less than the device it was tried on, so it may be slow or may not work.");
  return { lines, missing };
}
