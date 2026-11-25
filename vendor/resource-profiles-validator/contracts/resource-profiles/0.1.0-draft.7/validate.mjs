// Resource profile 0 (draft 0.1.0-draft.7): the normative validator. Dependency-free, no network, no clock, no storage.
// A profile is a separate descriptor that points at existing resources by logical id, revision and SHA-256. It never
// changes an existing envelope. schema.json gives the shape only; RULES.md explains each rule.

export const FORMAT = 'cosmoshot/resource-profile/0';
export const KINDS = ['inert', 'executable'];
// class -> allowed kinds. 'inert' classes can never be executable; application code can never be inert.
export const CLASSES = {
  'authored-data': ['inert'],
  'derived-data': ['inert'],
  'record-checkpoint': ['inert'],
  'application-code': ['executable'],
  'model-resource': ['inert', 'executable'],
  'workflow-procedure': ['inert', 'executable'],
  'service-capability': ['inert', 'executable'],
};
export const SYSTEMS = ['t415', 't208', 't437', 't452', 'runtime-manifest'];
const TOP = ['format', 'resource', 'artifacts', 'locations', 'requires', 'runtime', 'dependencies', 'rights', 'catalog', 'crosswalk', 'entryPoint', 'state', 'secrets'];
// draft.7: blocks that describe a thing that RUNS. Allowed for these classes only; the data classes refuse them.
const RUNNING = ['application-code', 'service-capability'];
const REDISTRIBUTION = ['allowed', 'allowed-with-notice', 'user-supplied-only', 'forbidden'];
const ENTRY_KINDS = ['container', 'process', 'static'];
const STATE_KINDS = ['sqlite', 'directory', 'object', 'browser-store'];   // browser-store: a store the PERSON'S BROWSER keeps for one origin (IndexedDB, Cache API, OPFS); its path is the store's name
const SECRET_REF = /^(k8s-secret|file|env):\/\/[^\s]{1,200}$/;
const SECRET_VALUE_FIELDS = ['value', 'token', 'secret', 'password', 'key', 'credential'];
const label80 = v => typeof v === 'string' && v.length > 0 && v.length <= 80 && !/[\u0000-\u001f\u007f]/.test(v);
const httpsUrl = v => { try { const u = new URL(v); return u.protocol === 'https:' && !u.username && !u.password && !u.hash; } catch { return false; } };
const ID_RE = /^(resource|app|service):[a-z0-9][a-z0-9._/-]{0,127}$/;
const REV_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const SHA_RE = /^[0-9a-f]{64}$/;
const ROLE_RE = /^[a-z][a-z0-9-]{0,31}$/;
const MEDIA_RE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,63}$/;
const PROFILE_RE = /^[a-z0-9][a-z0-9._/-]{0,95}$/;
const VERSION_RE = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/;
const SECRET_QUERY = /(^|[-_])(sig|signature|token|secret|password|passwd|credential|key|sas|auth|access[-_]?token|x-amz-[a-z-]+|x-goog-[a-z-]+)($|[-_=])/i;
const NEEDS = ['required', 'optional', 'optional-remote'];
// A readable relative name: safe segments only, no '.' or '..' segment, no leading or doubled slash, no backslash.
const safeName = s => typeof s === 'string' && s.length > 0 && s.length <= 200
  && /^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(s) && !s.split('/').some(x => x === '.' || x === '..');
const LIMITS = {artifacts: 1000, locations: 16, requires: 64, dependencies: 256, crosswalk: 32, privateChars: 16384, privateDepth: 8};

export class Refusal extends Error {
  constructor(issues) { super(issues.map(i => i.code).join(',')); this.issues = issues; }
}

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const str = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;

function checkIdLike(id, path, issues) {
  if (typeof id !== 'string' || !ID_RE.test(id)) {
    issues.push({code: 'bad_id', path, message: 'id must be resource:, app: or service: followed by a lowercase name'});
    return;
  }
  // A logical id is never a byte fingerprint and never contains one.
  if (/[0-9a-f]{64}/.test(id)) issues.push({code: 'id_looks_like_digest', path, message: 'a logical id must not contain a SHA-256'});
}

// A public location may not point at the machine or network the consumer is on: loopback, private, link-local and unspecified
// addresses and localhost. (A private location may: a LAN endpoint is legitimate.) `new URL` has already normalized decimal,
// octal and hex IPv4 forms and trailing dots to dotted form.
function privateHost(host) {
  const h = host.replace(/\.$/, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) { const [a, b] = [Number(v4[1]), Number(v4[2])]; return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224; }
  if (h.startsWith('[')) { const x = h.slice(1, -1); return x === '::' || x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x) || x.startsWith('::ffff:') || x.startsWith('::'); }
  return false;
}
function checkUrl(value, path, issues, {allowPath}) {
  let u;
  try { u = new URL(value); } catch { issues.push({code: 'bad_location', path, message: 'not a URL'}); return null; }
  if (u.protocol !== 'https:') issues.push({code: 'bad_location', path, message: 'https only'});
  if (u.username || u.password) issues.push({code: 'location_secret', path, message: 'no user information in a location'});
  if (u.hash) issues.push({code: 'location_secret', path, message: 'no fragment in a location'});
  for (const k of u.searchParams.keys()) {
    if (SECRET_QUERY.test(k)) issues.push({code: 'location_secret', path, message: 'credential or signed-grant query field refused'});
  }
  if (!allowPath && (u.pathname !== '/' || u.search)) issues.push({code: 'bad_location', path, message: 'an origin has no path or query'});
  return u;
}

function plainJson(v, depth, budget) {
  if (depth > LIMITS.privateDepth) return false;
  if (v === null || typeof v === 'string' || typeof v === 'boolean') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.every(x => plainJson(x, depth + 1, budget));
  if (isObj(v)) {
    if (Object.getPrototypeOf(v) !== Object.prototype) return false;
    return Object.keys(v).every(k => !['__proto__', 'constructor', 'prototype'].includes(k) && plainJson(v[k], depth + 1, budget));
  }
  return false;
}

export function validateProfile(doc) {
  const issues = [];
  const bad = (code, path, message) => issues.push({code, path, message});
  if (!isObj(doc)) return {valid: false, issues: [{code: 'bad_document', path: '', message: 'a profile is a JSON object'}]};
  for (const k of Object.keys(doc)) if (!TOP.includes(k)) bad('unknown_field', '/' + k, 'unknown top-level field');
  if (doc.format !== FORMAT) bad('bad_format', '/format', 'format must be ' + FORMAT);

  // resource
  const r = doc.resource;
  let kind, cls;
  if (!isObj(r)) bad('bad_resource', '/resource', 'resource is required');
  else {
    for (const k of Object.keys(r)) if (!['id', 'kind', 'class', 'revision', 'label'].includes(k)) bad('unknown_field', '/resource/' + k, 'unknown field');
    checkIdLike(r.id, '/resource/id', issues);
    if (typeof r.revision !== 'string' || !REV_RE.test(r.revision)) bad('bad_revision', '/resource/revision', 'revision is a short label, not a hash');
    else if (SHA_RE.test(r.revision)) bad('revision_looks_like_digest', '/resource/revision', 'a revision is not a byte digest');
    if (!KINDS.includes(r.kind)) bad('bad_kind', '/resource/kind', 'kind is inert or executable'); else kind = r.kind;
    if (!Object.hasOwn(CLASSES, r.class)) bad('bad_class', '/resource/class', 'unknown class'); else cls = r.class;
    if (r.label !== undefined && !str(r.label, 120)) bad('bad_label', '/resource/label', 'label is 1 to 120 characters');
    if (kind && cls && !CLASSES[cls].includes(kind)) bad('class_kind_mismatch', '/resource/kind', cls + ' cannot be ' + kind);
  }

  // artifacts
  const artifactShas = new Set();
  if (!Array.isArray(doc.artifacts)) bad('bad_artifacts', '/artifacts', 'artifacts is an array');
  else {
    if (doc.artifacts.length > LIMITS.artifacts) bad('too_many_artifacts', '/artifacts', 'too many artifacts');
    const roles = new Set();   // draft.7: unique by (role, name); a nameless artifact is the pair (role, absent)
    doc.artifacts.forEach((a, i) => {
      const p = '/artifacts/' + i;
      if (!isObj(a)) return bad('bad_artifact', p, 'artifact is an object');
      for (const k of Object.keys(a)) if (!['role', 'sha256', 'bytes', 'mediaType', 'name'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
      if (a.name !== undefined && !safeName(a.name)) bad('bad_name', p + '/name', 'name is a short relative path of safe segments');
      if (typeof a.role !== 'string' || !ROLE_RE.test(a.role)) bad('bad_artifact_role', p + '/role', 'role is a short lowercase label');
      else { const key = a.role + '\u0000' + (a.name ?? ''); if (roles.has(key)) bad('duplicate_artifact_role', p + '/role', 'an artifact is unique by role and name'); else roles.add(key); }
      if (typeof a.sha256 !== 'string' || !SHA_RE.test(a.sha256)) bad('bad_digest', p + '/sha256', 'exact lowercase SHA-256 required');
      else artifactShas.add(a.sha256);
      if (!Number.isSafeInteger(a.bytes) || a.bytes < 0) bad('bad_bytes', p + '/bytes', 'bytes is a non-negative integer');
      if (typeof a.mediaType !== 'string' || !MEDIA_RE.test(a.mediaType)) bad('bad_media_type', p + '/mediaType', 'media type required');
    });
    const needsBytes = cls && cls !== 'service-capability';
    if (needsBytes && doc.artifacts.length === 0) bad('artifacts_required', '/artifacts', cls + ' needs at least one artifact');
    if (kind === 'executable' && doc.artifacts.length === 0) bad('executable_needs_artifact', '/artifacts', 'executable needs the exact bytes it runs');
  }

  // runtime
  if (doc.runtime !== undefined) {
    if (!isObj(doc.runtime)) bad('bad_runtime', '/runtime', 'runtime is an object');
    else {
      for (const k of Object.keys(doc.runtime)) if (!['engine', 'version'].includes(k)) bad('unknown_field', '/runtime/' + k, 'unknown field');
      if (!str(doc.runtime.engine, 64)) bad('bad_runtime', '/runtime/engine', 'engine is 1 to 64 characters');
      if (!str(doc.runtime.version, 64)) bad('bad_runtime', '/runtime/version', 'version is 1 to 64 characters');
    }
  }
  if (kind === 'executable' && doc.runtime === undefined) bad('executable_needs_runtime', '/runtime', 'an executable names the engine it needs');

  // locations: where bytes or a service can be reached. Never identity.
  const locValues = [];
  if (doc.locations !== undefined) {
    if (!Array.isArray(doc.locations)) bad('bad_locations', '/locations', 'locations is an array');
    else {
      if (doc.locations.length > LIMITS.locations) bad('too_many_locations', '/locations', 'too many locations');
      doc.locations.forEach((l, i) => {
        const p = '/locations/' + i;
        if (!isObj(l)) return bad('bad_location', p, 'location is an object');
        for (const k of Object.keys(l)) if (!['kind', 'value', 'public', 'artifact'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
        if (!['https-url', 'endpoint', 'origin'].includes(l.kind)) bad('bad_location', p + '/kind', 'kind is https-url, endpoint or origin');
        if (typeof l.value !== 'string') bad('bad_location', p + '/value', 'value is a string');
        else {
          locValues.push({value: l.value, pub: l.public === true});
          checkUrl(l.value, p + '/value', issues, {allowPath: l.kind !== 'origin'});
          if (l.public === true && new URL(l.value, 'https://invalid.invalid').search) bad('public_location_query', p + '/value', 'a public location has no query');
          if (l.public === true) { try { if (privateHost(new URL(l.value).hostname)) bad('public_location_private_host', p + '/value', 'a public location cannot be loopback, private, link-local or localhost'); } catch { /* already reported as bad_location */ } }
        }
        if (l.public !== undefined && typeof l.public !== 'boolean') bad('bad_location', p + '/public', 'public is a boolean');
        if (l.artifact !== undefined && (typeof l.artifact !== 'string' || !artifactShas.has(l.artifact))) bad('location_unknown_artifact', p + '/artifact', 'artifact must be one of this profile\'s digests');
      });
    }
  }

  // requires: capability profiles the resource asks of a consumer
  if (doc.requires !== undefined) {
    if (!Array.isArray(doc.requires)) bad('bad_requires', '/requires', 'requires is an array');
    else {
      if (doc.requires.length > LIMITS.requires) bad('too_many_requires', '/requires', 'too many requirements');
      const seen = new Set();
      doc.requires.forEach((q, i) => {
        const p = '/requires/' + i;
        if (!isObj(q)) return bad('bad_requirement', p, 'requirement is an object');
        for (const k of Object.keys(q)) if (!['profile', 'version', 'need'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
        if (typeof q.profile !== 'string' || !PROFILE_RE.test(q.profile)) bad('bad_requirement', p + '/profile', 'profile id required');
        if (typeof q.version !== 'string' || !VERSION_RE.test(q.version)) bad('bad_requirement', p + '/version', 'version required');
        if (!['required', 'optional'].includes(q.need)) bad('bad_requirement', p + '/need', 'need is required or optional');
        const key = q.profile + '@' + q.version;
        if (seen.has(key)) bad('duplicate_requirement', p, 'duplicate requirement'); else seen.add(key);
      });
    }
  }

  // dependencies: exact closure triples
  if (doc.dependencies !== undefined) {
    if (!Array.isArray(doc.dependencies)) bad('bad_dependencies', '/dependencies', 'dependencies is an array');
    else {
      if (doc.dependencies.length > LIMITS.dependencies) bad('too_many_dependencies', '/dependencies', 'too many dependencies');
      const seen = new Set();
      doc.dependencies.forEach((d, i) => {
        const p = '/dependencies/' + i;
        if (!isObj(d)) return bad('bad_dependency', p, 'dependency is an object');
        for (const k of Object.keys(d)) if (!['id', 'revision', 'role', 'sha256', 'bytes', 'kind', 'need', 'name'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
        checkIdLike(d.id, p + '/id', issues);
        if (typeof d.revision !== 'string' || !REV_RE.test(d.revision)) bad('bad_revision', p + '/revision', 'revision required');
        if (d.role !== undefined && (typeof d.role !== 'string' || !ROLE_RE.test(d.role))) bad('bad_artifact_role', p + '/role', 'role is a short lowercase label');
        if (typeof d.sha256 !== 'string' || !SHA_RE.test(d.sha256)) bad('bad_digest', p + '/sha256', 'exact lowercase SHA-256 required');
        if (!Number.isSafeInteger(d.bytes) || d.bytes < 0) bad('bad_bytes', p + '/bytes', 'bytes is a non-negative integer, so a truncated copy can be refused');
        if (!KINDS.includes(d.kind)) bad('bad_kind', p + '/kind', 'a dependency states the kind it expects: inert or executable');
        if (!NEEDS.includes(d.need)) bad('bad_dependency', p + '/need', 'need is required, optional or optional-remote');
        if (d.name !== undefined && !safeName(d.name)) bad('bad_name', p + '/name', 'name is a short relative path of safe segments');
        if (isObj(r) && d.id === r.id && d.revision === r.revision) bad('dependency_self', p, 'a resource cannot depend on itself');
        const key = d.id + '@' + d.revision + '@' + (d.role ?? '');
        if (seen.has(key)) bad('duplicate_dependency', p, 'duplicate dependency'); else seen.add(key);
      });
    }
  }

  // rights
  if (doc.rights !== undefined) {
    if (!isObj(doc.rights)) bad('bad_rights', '/rights', 'rights is an object');
    else {
      const rt = doc.rights;
      for (const k of Object.keys(rt)) if (!['licence', 'attribution', 'redistribution', 'gated', 'acceptance', 'ownerUrl', 'useRestrictions', 'copyleft', 'source'].includes(k)) bad('unknown_field', '/rights/' + k, 'unknown field');
      for (const k of ['licence', 'attribution']) if (rt[k] !== undefined && !str(rt[k], 200)) bad('bad_rights', '/rights/' + k, '1 to 200 characters');
      // draft.7: the terms a person must be shown BEFORE a download is offered, as data
      if (rt.redistribution !== undefined && !REDISTRIBUTION.includes(rt.redistribution)) bad('bad_rights', '/rights/redistribution', 'allowed, allowed-with-notice, user-supplied-only or forbidden');
      if (rt.gated !== undefined && typeof rt.gated !== 'boolean') bad('bad_rights', '/rights/gated', 'gated is a boolean');
      if (rt.ownerUrl !== undefined && !(typeof rt.ownerUrl === 'string' && rt.ownerUrl.length <= 500 && httpsUrl(rt.ownerUrl))) bad('bad_rights', '/rights/ownerUrl', 'an https URL without credentials or fragment');
      if (rt.useRestrictions !== undefined && !(Array.isArray(rt.useRestrictions) && rt.useRestrictions.length <= 16 && rt.useRestrictions.every(t => str(t, 1000)))) bad('bad_rights', '/rights/useRestrictions', 'up to 16 statements of 1 to 1000 characters');
      if (rt.copyleft !== undefined && typeof rt.copyleft !== 'boolean') bad('bad_rights', '/rights/copyleft', 'copyleft is a boolean');
      if (rt.source !== undefined && !str(rt.source, 500)) bad('bad_rights', '/rights/source', 'where the corresponding source is: a path or a URL, 1 to 500 characters');
      if (rt.copyleft === true && rt.source === undefined) bad('copyleft_needs_source', '/rights/source', 'a copyleft artifact names where its corresponding source is');
      if (rt.acceptance !== undefined) {
        const ac = rt.acceptance;
        if (!isObj(ac)) bad('bad_rights', '/rights/acceptance', 'acceptance is an object');
        else {
          for (const k of Object.keys(ac)) if (!['required', 'summaryText', 'termsUrl'].includes(k)) bad('unknown_field', '/rights/acceptance/' + k, 'unknown field');
          if (typeof ac.required !== 'boolean') bad('bad_rights', '/rights/acceptance/required', 'required is a boolean');
          if (ac.summaryText !== undefined && !str(ac.summaryText, 2000)) bad('bad_rights', '/rights/acceptance/summaryText', '1 to 2000 characters');
          if (ac.termsUrl !== undefined && !(typeof ac.termsUrl === 'string' && ac.termsUrl.length <= 500 && httpsUrl(ac.termsUrl))) bad('bad_rights', '/rights/acceptance/termsUrl', 'an https URL without credentials or fragment');
          if (ac.required === true && ac.termsUrl === undefined) bad('acceptance_needs_terms_url', '/rights/acceptance/termsUrl', 'an acceptance a person must give points at the terms they accept');
        }
      }
      if (rt.gated === true && !(isObj(rt.acceptance) && rt.acceptance.required === true)) bad('gated_needs_acceptance', '/rights/acceptance', 'a gated resource asks the person to accept its terms');
      if (rt.redistribution === 'forbidden' && locValues.some(l => l.pub)) bad('forbidden_redistribution_public_location', '/locations', 'redistribution is forbidden, so no public location may serve the bytes');
    }
  }

  // draft.7: entryPoint, state, secrets describe a thing that RUNS
  for (const k of ['entryPoint', 'state', 'secrets']) if (doc[k] !== undefined && cls && !RUNNING.includes(cls)) bad('block_not_allowed', '/' + k, k + ' is only for ' + RUNNING.join(' and '));
  if (doc.entryPoint !== undefined) {
    const e = doc.entryPoint, p = '/entryPoint';
    if (!isObj(e)) bad('bad_entry_point', p, 'entryPoint is an object');
    else {
      for (const k of Object.keys(e)) if (!['kind', 'image', 'port', 'command', 'root'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
      if (!ENTRY_KINDS.includes(e.kind)) bad('bad_entry_point', p + '/kind', 'kind is container, process or static');
      const port = v => Number.isSafeInteger(v) && v >= 1 && v <= 65535;
      if (e.port !== undefined && !port(e.port)) bad('bad_entry_point', p + '/port', 'a port is 1 to 65535');
      if (e.kind === 'container') { if (!str(e.image, 300)) bad('bad_entry_point', p + '/image', 'a container names its image'); if (e.command !== undefined || e.root !== undefined) bad('bad_entry_point', p, 'a container has an image and a port only'); }
      if (e.kind === 'process') { if (!(Array.isArray(e.command) && e.command.length >= 1 && e.command.length <= 64 && e.command.every(c => str(c, 256)))) bad('bad_entry_point', p + '/command', 'a process names its command as 1 to 64 strings'); if (e.image !== undefined || e.root !== undefined) bad('bad_entry_point', p, 'a process has a command and an optional port only'); }
      if (e.kind === 'static') { if (!(e.root === '.' || safeName(e.root))) bad('bad_entry_point', p + '/root', "a static component names its root as a safe relative path, or '.' for the package top"); if (e.image !== undefined || e.command !== undefined || e.port !== undefined) bad('bad_entry_point', p, 'a static component has a root only'); }
    }
  }
  if (doc.state !== undefined) {
    const st = doc.state, p = '/state';
    if (!isObj(st)) bad('bad_state', p, 'state is an object');
    else {
      for (const k of Object.keys(st)) if (!['singleWriter', 'writer', 'concurrency', 'locations'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
      if (typeof st.singleWriter !== 'boolean') bad('bad_state', p + '/singleWriter', 'singleWriter is a boolean');
      if (st.singleWriter === true && !str(st.writer, 200)) bad('state_needs_writer', p + '/writer', 'a single-writer state names its writer');
      if (st.writer !== undefined && !str(st.writer, 200)) bad('bad_state', p + '/writer', '1 to 200 characters');
      if (st.concurrency !== undefined && !str(st.concurrency, 300)) bad('bad_state', p + '/concurrency', '1 to 300 characters');
      if (!Array.isArray(st.locations) || st.locations.length > 64) bad('bad_state', p + '/locations', 'locations is an array of up to 64 (empty for a component with no state)');
      else st.locations.forEach((l, i) => {
        const q = p + '/locations/' + i;
        if (!isObj(l)) return bad('bad_state', q, 'a state location is an object');
        for (const k of Object.keys(l)) if (!['name', 'path', 'kind', 'backup', 'restore'].includes(k)) bad('unknown_field', q + '/' + k, 'unknown field');
        if (!label80(l.name)) bad('bad_state', q + '/name', 'a readable name: 1 to 80 characters, no control characters');
        if (!str(l.path, 300)) bad('bad_state', q + '/path', '1 to 300 characters');
        if (!STATE_KINDS.includes(l.kind)) bad('bad_state', q + '/kind', 'sqlite, directory, object or browser-store');
        for (const k of ['backup', 'restore']) if (!str(l[k], 300)) bad('bad_state', q + '/' + k, 'how it is ' + (k === 'backup' ? 'backed up' : 'restored') + ': 1 to 300 characters');
      });
    }
  }
  if (doc.secrets !== undefined) {
    if (!Array.isArray(doc.secrets) || doc.secrets.length > 64) bad('bad_secrets', '/secrets', 'secrets is an array of up to 64 references');
    else doc.secrets.forEach((x, i) => {
      const p = '/secrets/' + i;
      if (!isObj(x)) return bad('bad_secrets', p, 'a secret is a reference object');
      for (const k of Object.keys(x)) {
        if (SECRET_VALUE_FIELDS.includes(k.toLowerCase())) bad('secret_value_refused', p + '/' + k, 'a value, token or key never appears in a descriptor: give a reference');
        else if (!['name', 'reference', 'usedBy'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
      }
      if (!label80(x.name)) bad('bad_secrets', p + '/name', 'a readable name: 1 to 80 characters, no control characters');
      if (typeof x.reference !== 'string' || !SECRET_REF.test(x.reference)) bad('secret_not_reference', p + '/reference', 'k8s-secret://, file:// or env:// followed by the name only');
      if (!str(x.usedBy, 120)) bad('bad_secrets', p + '/usedBy', 'what uses it: 1 to 120 characters');
    });
  }

  // catalog
  if (doc.catalog !== undefined) {
    const c = doc.catalog;
    if (!isObj(c)) bad('bad_catalog', '/catalog', 'catalog is an object');
    else {
      for (const k of Object.keys(c)) if (!['private', 'public'].includes(k)) bad('unknown_field', '/catalog/' + k, 'unknown field');
      if (c.private !== undefined) {
        if (!isObj(c.private) || !plainJson(c.private, 0) || JSON.stringify(c.private).length > LIMITS.privateChars) bad('bad_private_metadata', '/catalog/private', 'plain JSON object, bounded');
      }
      if (c.public !== undefined) {
        const p = c.public;
        if (!isObj(p)) bad('bad_catalog', '/catalog/public', 'public is an object');
        else {
          for (const k of Object.keys(p)) if (!['title', 'summary', 'tags'].includes(k)) bad('unknown_field', '/catalog/public/' + k, 'unknown field');
          if (p.title !== undefined && !str(p.title, 120)) bad('bad_public', '/catalog/public/title', '1 to 120 characters');
          if (p.summary !== undefined && !str(p.summary, 500)) bad('bad_public', '/catalog/public/summary', '1 to 500 characters');
          if (p.tags !== undefined && !(Array.isArray(p.tags) && p.tags.length <= 16 && p.tags.every(t => str(t, 32)))) bad('bad_public', '/catalog/public/tags', 'up to 16 tags of 1 to 32 characters');
          // A private location must not be copied into public text.
          const text = JSON.stringify(p);
          for (const l of locValues) if (!l.pub && text.includes(l.value)) bad('public_leaks_private_location', '/catalog/public', 'public text repeats a private location');
        }
      }
    }
  }

  // crosswalk
  if (doc.crosswalk !== undefined) {
    if (!Array.isArray(doc.crosswalk)) bad('bad_crosswalk', '/crosswalk', 'crosswalk is an array');
    else {
      if (doc.crosswalk.length > LIMITS.crosswalk) bad('too_many_crosswalk', '/crosswalk', 'too many entries');
      doc.crosswalk.forEach((x, i) => {
        const p = '/crosswalk/' + i;
        if (!isObj(x)) return bad('bad_crosswalk', p, 'entry is an object');
        for (const k of Object.keys(x)) if (!['system', 'ref', 'correspondence', 'note'].includes(k)) bad('unknown_field', p + '/' + k, 'unknown field');
        if (!SYSTEMS.includes(x.system)) bad('bad_crosswalk', p + '/system', 'unknown system');
        if (!str(x.ref, 256)) bad('bad_crosswalk', p + '/ref', '1 to 256 characters');
        if (!['exact', 'partial'].includes(x.correspondence)) bad('bad_crosswalk', p + '/correspondence', 'exact or partial');
        if (x.correspondence === 'partial' && !str(x.note, 300)) bad('partial_needs_note', p + '/note', 'a partial correspondence says what is missing');
        if (x.note !== undefined && !str(x.note, 300)) bad('bad_crosswalk', p + '/note', '1 to 300 characters');
      });
    }
  }
  return {valid: issues.length === 0, issues};
}

function must(doc) {
  const r = validateProfile(doc);
  if (!r.valid) throw new Refusal(r.issues);
}

// Two descriptors are the same resource when logical id, revision and every artifact digest agree. Locations, labels,
// catalog text and crosswalk are not identity, so two distributors can serve identical bytes without either becoming
// the semantic authority.
export function sameResource(a, b) {
  must(a); must(b);
  const key = d => JSON.stringify([d.resource.id, d.resource.revision, d.resource.kind, d.resource.class,
    d.artifacts.map(x => [x.role, x.sha256, x.bytes, x.mediaType]).sort()]);
  return key(a) === key(b);
}

// Digest spelling. This draft's one canonical spelling is 64 lowercase hex, and the validator refuses the prefixed form so two
// spellings of one digest can never coexist in a profile. Cyberplanetary spells a digest "sha256:" plus the same hex; these two
// helpers are the stated conversion, and a consumer converts at the boundary.
export const fromCpDigest = s => (typeof s === 'string' && /^sha256:[0-9a-f]{64}$/.test(s)) ? s.slice(7) : null;
export const toCpDigest = hex => (typeof hex === 'string' && SHA_RE.test(hex)) ? 'sha256:' + hex : null;

// One (id, revision) identifies one artifact set (kind, class, and role/digest/size of every artifact). A second descriptor that
// uses the same id and revision with a different set is a CONFLICT a consumer reports, not a second resource. The validator
// cannot say who may mint an id (section 2 of RULES); it can say that two claims disagree.
export function idConflicts(descriptors) {
  const groups = new Map();
  for (const d of descriptors) {
    must(d);
    const key = d.resource.id + '@' + d.resource.revision;
    const fp = JSON.stringify([d.resource.kind, d.resource.class, d.artifacts.map(a => [a.role, a.sha256, a.bytes, a.mediaType]).sort()]);
    if (!groups.has(key)) groups.set(key, {id: d.resource.id, revision: d.resource.revision, variants: new Map()});
    const g = groups.get(key);
    if (!g.variants.has(fp)) g.variants.set(fp, {kind: d.resource.kind, class: d.resource.class, sha256s: d.artifacts.map(a => a.sha256).sort()});
  }
  return [...groups.values()].filter(g => g.variants.size > 1)
    .map(g => ({id: g.id, revision: g.revision, variants: [...g.variants.values()].sort((a, b) => (a.sha256s.join() < b.sha256s.join() ? -1 : 1))}))
    .sort((a, b) => (a.id + '@' + a.revision < b.id + '@' + b.revision ? -1 : 1));
}

// The selected public view: only fields a publisher chose to expose. Never private metadata, never a private location.
export function projectPublic(doc) {
  must(doc);
  const pub = (doc.catalog && doc.catalog.public) || {};
  return {
    id: doc.resource.id, revision: doc.resource.revision, kind: doc.resource.kind, class: doc.resource.class,
    artifacts: doc.artifacts.map(a => ({role: a.role, sha256: a.sha256, bytes: a.bytes, mediaType: a.mediaType})),
    requires: (doc.requires || []).map(q => ({...q})),
    ...(doc.rights ? {rights: {...doc.rights}} : {}),
    ...(pub.title !== undefined ? {title: pub.title} : {}),
    ...(pub.summary !== undefined ? {summary: pub.summary} : {}),
    ...(pub.tags !== undefined ? {tags: [...pub.tags]} : {}),
    locations: (doc.locations || []).filter(l => l.public === true).map(l => ({kind: l.kind, value: l.value})),
  };
}

// Offline closure check. The consumer supplies what it holds and what it supports; no directory is contacted.
//   available:          [{id, revision, sha256, bytes?, kind?, role?}]  what is already held, per file when role is given;
//                       kind is REQUIRED on each held entry when pinnedExecutables is given (else kindUnconfirmed blocks)
//   supportedProfiles:  [{profile, version}]              capability profiles the consumer implements
//   supportedRuntimes:  [{engine, version}] | undefined   if given, a named runtime must be among them
//   pinnedExecutables:  [sha256]            | undefined   if given, every executable must be one of these digests
// The descriptor says what it expects of each dependency (sha256, bytes, kind, role), so the check never needs the held
// entry to volunteer a kind: an executable dependency is checked against the pins whether or not the held entry says so.
// Every held copy is judged; a bad copy hidden behind a good one is still reported and still blocks.
// Every list is sorted by id, revision, role, digest so two runs give the same bytes.
const byKey = (a, b) => {
  const x = [a.id ?? '', a.revision ?? '', a.role ?? '', a.sha256 ?? a.expected ?? ''], y = [b.id ?? '', b.revision ?? '', b.role ?? '', b.sha256 ?? b.expected ?? ''];
  for (let i = 0; i < 4; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  const f = String(a.found ?? ''), g = String(b.found ?? '');
  return f < g ? -1 : f > g ? 1 : 0;
};
export function checkClosure(doc, inputs) {
  must(doc);
  // A member that is absent or null is "not supplied"; an empty list is "supplied and empty" (RULES section 5).
  const o = inputs ?? {};
  const available = o.available ?? [], supportedProfiles = o.supportedProfiles ?? [];
  const supportedRuntimes = o.supportedRuntimes ?? undefined, pinnedExecutables = o.pinnedExecutables ?? undefined;
  const held = new Map();
  for (const a of available) {
    const k = a.id + '@' + a.revision + '@' + (a.role ?? '');
    if (!held.has(k)) held.set(k, []);
    held.get(k).push(a);
  }
  const missing = [], mismatched = [], sizeMismatch = [], kindMismatch = [], kindUnconfirmed = [], unpinned = [];
  const optionalMissing = [], unavailableRemote = [], unsupportedRequired = [], unsupportedOptional = [];
  const ent = (d, extra = {}) => ({id: d.id, revision: d.revision, ...(d.role !== undefined ? {role: d.role} : {}), ...extra});
  for (const d of doc.dependencies || []) {
    const copies = held.get(d.id + '@' + d.revision + '@' + (d.role ?? '')) || [];
    if (!copies.length) {
      const e = ent(d, {sha256: d.sha256, bytes: d.bytes, kind: d.kind});
      (d.need === 'required' ? missing : d.need === 'optional' ? optionalMissing : unavailableRemote).push(e);
      continue;
    }
    let good = false;
    for (const c of copies) {
      if (c.sha256 !== d.sha256) mismatched.push(ent(d, {expected: d.sha256, found: c.sha256}));
      else if (c.bytes !== undefined && c.bytes !== d.bytes) sizeMismatch.push(ent(d, {sha256: d.sha256, expected: d.bytes, found: c.bytes}));
      else if (c.kind !== undefined && c.kind !== d.kind) kindMismatch.push(ent(d, {sha256: d.sha256, expected: d.kind, found: c.kind}));
      // Pins were asked for, so the consumer must say what each held copy is: a descriptor must not be able to switch the
      // pin check off by declaring an executable as inert while the held entry stays silent.
      else if (c.kind === undefined && pinnedExecutables) kindUnconfirmed.push(ent(d, {sha256: d.sha256, expected: d.kind}));
      else good = true;
    }
    if (good && d.kind === 'executable' && pinnedExecutables && !pinnedExecutables.includes(d.sha256)) unpinned.push(ent(d, {sha256: d.sha256}));
  }
  const sup = new Set(supportedProfiles.map(p => p.profile + '@' + p.version));
  for (const q of doc.requires || []) {
    if (!sup.has(q.profile + '@' + q.version)) (q.need === 'required' ? unsupportedRequired : unsupportedOptional).push({profile: q.profile, version: q.version});
  }
  let unsupportedRuntime = null;
  if (doc.runtime && supportedRuntimes && !supportedRuntimes.some(x => x.engine === doc.runtime.engine && x.version === doc.runtime.version)) {
    unsupportedRuntime = {engine: doc.runtime.engine, version: doc.runtime.version};
  }
  if (doc.resource.kind === 'executable' && pinnedExecutables) {
    for (const a of doc.artifacts) if (!pinnedExecutables.includes(a.sha256)) unpinned.push({id: doc.resource.id, revision: doc.resource.revision, sha256: a.sha256});
  }
  for (const l of [missing, mismatched, sizeMismatch, kindMismatch, kindUnconfirmed, unpinned, optionalMissing, unavailableRemote]) l.sort(byKey);
  unsupportedRequired.sort((a, b) => (a.profile + a.version < b.profile + b.version ? -1 : 1));
  unsupportedOptional.sort((a, b) => (a.profile + a.version < b.profile + b.version ? -1 : 1));
  const ready = !missing.length && !mismatched.length && !sizeMismatch.length && !kindMismatch.length && !kindUnconfirmed.length && !unsupportedRequired.length && !unsupportedRuntime && !unpinned.length;
  return {ready, missing, mismatched, sizeMismatch, kindMismatch, kindUnconfirmed, unpinned, unsupportedRequired, unsupportedRuntime, optionalMissing, unavailableRemote, unsupportedOptional};
}

// draft.7: the byte check of a descriptor against a real tree. `found` is what the caller measured: [{name, bytes, sha256?, linked?}] (a linked file is a symlink or hard link).
// Only named artifacts can be checked. Everything is sorted by name so two runs give the same bytes. The function reads nothing itself: tree.mjs measures a directory.
//   changed:  named artifact present with another size or digest
//   missing:  named artifact not found
//   extra:    a found file the descriptor does not list
//   linked:   a found file that is a link (never trusted: its bytes are not the descriptor's to vouch for)
//   unnamed:  how many artifacts carry no name, so cannot be checked
export function checkTree(doc, found) {
  must(doc);
  // every copy of a name is kept: a LINKED copy is reported whichever position it has (a link is never trusted), and a name found more than once is ambiguous and refused (`duplicates`)
  const copies = new Map();
  for (const f of found ?? []) { if (!copies.has(f.name)) copies.set(f.name, []); copies.get(f.name).push(f); }
  const listed = new Set();
  const changed = [], missing = [], linked = [], duplicates = []; let unnamed = 0;
  for (const a of doc.artifacts) {
    if (a.name === undefined) { unnamed++; continue; }
    listed.add(a.name);
    const list = copies.get(a.name);
    if (!list) { missing.push(a.name); continue; }
    if (list.some(f => f.linked === true)) { linked.push(a.name); continue; }
    if (list.length > 1) { duplicates.push(a.name); continue; }
    const f = list[0];
    if (f.bytes !== a.bytes || (f.sha256 !== undefined && f.sha256 !== a.sha256)) changed.push(a.name);
  }
  const extra = [...copies.keys()].filter(n => !listed.has(n)).sort();
  for (const l of [changed, missing, linked, duplicates]) l.sort();
  return {ok: !changed.length && !missing.length && !extra.length && !linked.length && !duplicates.length, changed, missing, extra, linked, duplicates, unnamed};
}
