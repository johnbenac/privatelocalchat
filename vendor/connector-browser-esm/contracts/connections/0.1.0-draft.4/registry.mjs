// Connection registry 0 (draft 0.1.0-draft.3): a pure state machine. PROVISIONAL and platform-owned; not a Cyberplanetary standard.
// No network, no clock, no storage, no randomness, no globals. The host injects configuration and a store; the registry only
// computes the next state and answers whether a call may go to the selected destination. RULES.md is the specification.
import {validateProfile} from '../../resource-profiles/0.1.0-draft.6/validate.mjs';

export const STATE_FORMAT = 'cosmoshot/connection-registry/0';
export const CONFIG_FORMAT = 'cosmoshot/connection-config/0';
export const EXPORT_FORMAT = 'cosmoshot/connection-export/0';
export const ROLES = ['identity-contact', 'compute', 'data-feed', 'catalog', 'blob-store', 'distributor', 'rendezvous', 'relay'];
export const ROUTE_KINDS = ['local', 'lan', 'direct', 'rendezvous', 'relay', 'file'];
const NO_DESTINATION = ['local', 'file'];
const VISIBILITIES = ['private', 'public'];

const CONN_ID = /^conn:[a-z0-9][a-z0-9._-]{0,63}$/;
const PROVIDER_ID = /^service:[a-z0-9][a-z0-9._/-]{0,127}$/;
const ENDPOINT_ID = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const SECRET_REF = /^secret:[a-z0-9][a-z0-9._-]{0,63}$/;
const OP_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/;
const WORD = /^[a-z][a-z0-9-]{0,47}$/;
const PROFILE = /^[a-z0-9][a-z0-9._/-]{0,95}$/;
const VERSION = /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/;
const AUTH_REF = /^[A-Za-z0-9][A-Za-z0-9._:/#@+-]{0,255}$/;
// A key that names a credential is refused anywhere in a document. `secretRef` is a reference, not a credential, and is allowed.
const CREDENTIAL_KEY = /^(token|access[-_]?token|refresh[-_]?token|secret|password|passwd|authorization|api[-_]?key|apikey|credential|credentials|bearer|cookie|private[-_]?key|session[-_]?key)$/i;
const SECRET_QUERY = /(^|[-_])(sig|signature|token|secret|password|passwd|credential|key|sas|auth|access[-_]?token|x-amz-[a-z-]+|x-goog-[a-z-]+)($|[-_=])/i;
// Cosmogenitor's controller refuses these whole names (case-insensitive). The registry refuses a query name if EITHER this list OR the segment rule
// above refuses it, so an endpoint the registry accepts is one Cosmogenitor's controller accepts and not only the other way round.
const SECRET_QUERY_EXACT = new Set(['key', 'api_key', 'api-key', 'apikey', 'access_token', 'access-key', 'refresh_token', 'id_token', 'token', 'jwt', 'password', 'secret', 'client_secret', 'secret_key', 'private_key', 'authorization', 'auth', 'bearer', 'code', 'cookie', 'session', 'sessionid', 'session_id', 'signature', 'sig']);
const secretQueryName = k => SECRET_QUERY.test(k) || SECRET_QUERY_EXACT.has(k.toLowerCase());
// http is allowed only to a machine or network the caller is on: loopback, private, link-local, localhost, *.local, *.internal. The scheme is part of the identity.
function localHost(host) {
  const h = host.replace(/\.$/, '').toLowerCase();
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return true;
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(h);
  if (v4) { const a = Number(v4[1]), b = Number(v4[2]); return a === 127 || a === 10 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168); }
  if (h.startsWith('[')) { const x = h.slice(1, -1); return x === '::1' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x); }
  return false;
}
const LIMITS = {providers: 256, connections: 512, versions: 10000, grants: 2048, endpoints: 16, routes: 8, mirrors: 8, operations: 32, categories: 32, receipts: 10000};

const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const err = (code, path, message) => ({code, path, message});
const fail = (...errors) => ({ok: false, errors});
const sortedUnique = a => [...new Set(a)].sort();

// ---- canonical JSON and SHA-256 (pure, no dependencies) -----------------------------------------------------------------
export function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (isObj(v)) return '{' + Object.keys(v).sort().filter(k => v[k] !== undefined).map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v);
}
const K = new Uint32Array([0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2]);
export function sha256Hex(str) {
  const bytes = new TextEncoder().encode(str);
  const l = bytes.length, total = ((l + 9 + 63) >> 6) << 6, buf = new Uint8Array(total);
  buf.set(bytes); buf[l] = 0x80;
  const dv = new DataView(buf.buffer); dv.setUint32(total - 8, Math.floor((l * 8) / 4294967296)); dv.setUint32(total - 4, (l * 8) >>> 0);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]), w = new Uint32Array(64);
  const rr = (x, n) => (x >>> n) | (x << (32 - n));
  for (let o = 0; o < total; o += 64) {
    for (let i = 0; i < 16; i++) w[i] = dv.getUint32(o + i * 4);
    for (let i = 16; i < 64; i++) { const a = rr(w[i - 15], 7) ^ rr(w[i - 15], 18) ^ (w[i - 15] >>> 3), b = rr(w[i - 2], 17) ^ rr(w[i - 2], 19) ^ (w[i - 2] >>> 10); w[i] = (w[i - 16] + a + w[i - 7] + b) >>> 0; }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i++) {
      const t1 = (hh + (rr(e, 6) ^ rr(e, 11) ^ rr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) >>> 0, t2 = ((rr(a, 2) ^ rr(a, 13) ^ rr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += hh;
  }
  return [...h].map(x => x.toString(16).padStart(8, '0')).join('');
}

// ---- endpoint identity --------------------------------------------------------------------------------------------------
// The destination of a call: scheme, host (lower case, no trailing dot), non-default port, path and query. https only. A user
// name, a fragment or a credential-shaped query field is refused. Benign routing queries stay part of the identity.
export function endpointIdentity(value) {
  let u;
  try { u = new URL(value); } catch { return fail(err('bad_endpoint', '', 'not a URL')); }
  const errors = [];
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && localHost(u.hostname))) errors.push(err('bad_endpoint', '', 'https, or http only to loopback, a private or link-local address, localhost, *.local or *.internal'));
  if (u.username || u.password) errors.push(err('endpoint_secret', '', 'no user information in an endpoint'));
  if (u.hash) errors.push(err('endpoint_secret', '', 'no fragment in an endpoint'));
  for (const k of u.searchParams.keys()) if (secretQueryName(k)) errors.push(err('endpoint_secret', '', 'credential or signed-grant query field refused'));
  if (errors.length) return {ok: false, errors};
  const host = u.hostname.replace(/\.$/, '').toLowerCase();
  const port = u.port ? ':' + u.port : '';
  return {ok: true, identity: u.protocol + '//' + host + port + u.pathname + u.search};
}

// ---- document validation ------------------------------------------------------------------------------------------------
export function findCredentialKey(v, path = '') {
  if (Array.isArray(v)) { for (let i = 0; i < v.length; i++) { const r = findCredentialKey(v[i], path + '/' + i); if (r) return r; } return null; }
  if (isObj(v)) { for (const k of Object.keys(v)) { if (CREDENTIAL_KEY.test(k)) return path + '/' + k; const r = findCredentialKey(v[k], path + '/' + k); if (r) return r; } }
  return null;
}
const closed = (o, keys, path, errors) => { for (const k of Object.keys(o)) if (!keys.includes(k)) errors.push(err('unknown_field', path + '/' + k, 'unknown field')); };

export function validateProvider(p) {
  const errors = [];
  if (!isObj(p)) return fail(err('bad_provider', '', 'provider is an object'));
  closed(p, ['id', 'label', 'visibility', 'roles', 'endpoints'], '', errors);
  if (typeof p.id !== 'string' || !PROVIDER_ID.test(p.id)) errors.push(err('bad_id', '/id', 'provider id is service: plus a lowercase name'));
  if (typeof p.label !== 'string' || !p.label.length || p.label.length > 120) errors.push(err('bad_label', '/label', '1 to 120 characters'));
  if (!VISIBILITIES.includes(p.visibility)) errors.push(err('bad_visibility', '/visibility', 'private or public'));
  if (!Array.isArray(p.roles) || !p.roles.length || p.roles.some(r => !ROLES.includes(r)) || new Set(p.roles).size !== p.roles.length) errors.push(err('bad_roles', '/roles', 'one or more distinct known roles'));
  if (!Array.isArray(p.endpoints) || !p.endpoints.length || p.endpoints.length > LIMITS.endpoints) errors.push(err('bad_endpoints', '/endpoints', '1 to 16 endpoints'));
  else {
    const seen = new Set();
    p.endpoints.forEach((e, i) => {
      const path = '/endpoints/' + i;
      if (!isObj(e)) return errors.push(err('bad_endpoint', path, 'endpoint is an object'));
      closed(e, ['id', 'url'], path, errors);
      if (typeof e.id !== 'string' || !ENDPOINT_ID.test(e.id)) errors.push(err('bad_id', path + '/id', 'endpoint id is a short lowercase label'));
      else if (seen.has(e.id)) errors.push(err('duplicate_endpoint', path + '/id', 'endpoint ids are unique')); else seen.add(e.id);
      const r = typeof e.url === 'string' ? endpointIdentity(e.url) : fail(err('bad_endpoint', '', 'url is a string'));
      if (!r.ok) for (const x of r.errors) errors.push(err(x.code, path + '/url', x.message));
    });
  }
  const cred = findCredentialKey(p); if (cred) errors.push(err('credential_field', cred, 'a credential-shaped field is refused'));
  return errors.length ? {ok: false, errors} : {ok: true};
}

export function validateConnection(c, providers) {
  const errors = [];
  if (!isObj(c)) return fail(err('bad_connection', '', 'connection is an object'));
  closed(c, ['id', 'revision', 'role', 'provider', 'endpointId', 'profile', 'authorityRef', 'format', 'capability', 'routes', 'selectedRoute', 'secretRef', 'mirrors', 'label', 'visibility'], '', errors);
  if (typeof c.id !== 'string' || !CONN_ID.test(c.id)) errors.push(err('bad_id', '/id', 'connection id is conn: plus a lowercase name'));
  if (c.revision !== undefined && (!Number.isSafeInteger(c.revision) || c.revision < 1)) errors.push(err('bad_revision', '/revision', 'revision is a positive integer'));
  if (!ROLES.includes(c.role)) errors.push(err('bad_role', '/role', 'unknown role'));
  if (typeof c.provider !== 'string' || !PROVIDER_ID.test(c.provider)) errors.push(err('bad_id', '/provider', 'provider id is service: plus a lowercase name'));
  if (typeof c.endpointId !== 'string' || !ENDPOINT_ID.test(c.endpointId)) errors.push(err('bad_id', '/endpointId', 'endpoint id is a short lowercase label'));
  if (!isObj(c.profile) || typeof c.profile.profile !== 'string' || !PROFILE.test(c.profile.profile) || typeof c.profile.version !== 'string' || !VERSION.test(c.profile.version)) errors.push(err('bad_profile', '/profile', 'declared profile is {profile, version}'));
  else closed(c.profile, ['profile', 'version'], '/profile', errors);
  if (c.authorityRef !== null && c.authorityRef !== undefined && (typeof c.authorityRef !== 'string' || !AUTH_REF.test(c.authorityRef))) errors.push(err('bad_authority_ref', '/authorityRef', 'authorityRef is null or a reference string whose form another contract defines'));
  if (c.capability !== undefined && c.capability !== null && (typeof c.capability !== 'string' || !WORD.test(c.capability))) errors.push(err('bad_capability', '/capability', 'capability is null or a short lowercase word'));
  if (c.format !== undefined && (typeof c.format !== 'string' || !WORD.test(c.format))) errors.push(err('bad_format', '/format', 'format is a short lowercase word the host adapter understands'));
  if (c.secretRef !== null && c.secretRef !== undefined && (typeof c.secretRef !== 'string' || !SECRET_REF.test(c.secretRef))) errors.push(err('bad_secret_ref', '/secretRef', 'secretRef is null or secret: plus a name'));
  if (typeof c.label !== 'string' || !c.label.length || c.label.length > 120) errors.push(err('bad_label', '/label', '1 to 120 characters'));
  if (!VISIBILITIES.includes(c.visibility)) errors.push(err('bad_visibility', '/visibility', 'private or public'));
  if (!Array.isArray(c.routes) || !c.routes.length || c.routes.length > LIMITS.routes) errors.push(err('bad_routes', '/routes', '1 to 8 route choices'));
  else {
    c.routes.forEach((r, i) => {
      const path = '/routes/' + i;
      if (!isObj(r)) return errors.push(err('bad_route', path, 'route is an object'));
      closed(r, ['kind', 'endpointId'], path, errors);
      if (!ROUTE_KINDS.includes(r.kind)) errors.push(err('bad_route', path + '/kind', 'unknown route kind'));
      else if (NO_DESTINATION.includes(r.kind) && r.endpointId !== undefined) errors.push(err('route_endpoint_not_allowed', path + '/endpointId', r.kind + ' has no network destination'));
      else if (!NO_DESTINATION.includes(r.kind) && r.endpointId === undefined) errors.push(err('route_needs_endpoint', path + '/endpointId', r.kind + ' is a network route and names the endpoint it uses'));
      else if (!NO_DESTINATION.includes(r.kind) && (typeof r.endpointId !== 'string' || !ENDPOINT_ID.test(r.endpointId))) errors.push(err('bad_id', path + '/endpointId', 'endpoint id is a short lowercase label'));
    });
    if (!Number.isSafeInteger(c.selectedRoute) || c.selectedRoute < 0 || c.selectedRoute >= c.routes.length) errors.push(err('bad_selected_route', '/selectedRoute', 'the selected route is an explicit index into routes'));
  }
  if (c.mirrors !== undefined) {
    if (c.role !== 'distributor') errors.push(err('mirrors_not_allowed', '/mirrors', 'only a distributor connection has mirrors'));
    else if (!Array.isArray(c.mirrors) || c.mirrors.length > LIMITS.mirrors) errors.push(err('bad_mirrors', '/mirrors', 'mirrors is an ordered array of up to 8'));
    else {
      const seen = new Set();
      c.mirrors.forEach((m, i) => {
        const path = '/mirrors/' + i;
        if (!isObj(m) || typeof m.provider !== 'string' || !PROVIDER_ID.test(m.provider) || typeof m.endpointId !== 'string' || !ENDPOINT_ID.test(m.endpointId)) return errors.push(err('bad_mirror', path, 'a mirror is {provider, endpointId}'));
        closed(m, ['provider', 'endpointId'], path, errors);
        const key = m.provider + '#' + m.endpointId;
        if (seen.has(key) || (m.provider === c.provider && m.endpointId === c.endpointId)) errors.push(err('duplicate_mirror', path, 'a mirror is listed once and is not the primary endpoint')); else seen.add(key);
      });
    }
  }
  const cred = findCredentialKey(c); if (cred) errors.push(err('credential_field', cred, 'a credential-shaped field is refused'));
  if (providers && !errors.length) {
    const p = providers[c.provider];
    if (!p) errors.push(err('unknown_provider', '/provider', 'the provider is not in the registry'));
    else {
      if (!p.value.roles.includes(c.role)) errors.push(err('role_not_offered', '/role', 'the provider does not offer this role'));
      const ids = new Set(p.value.endpoints.map(e => e.id));
      if (!ids.has(c.endpointId)) errors.push(err('unknown_endpoint', '/endpointId', 'the provider has no such endpoint'));
      c.routes.forEach((r, i) => { if (r.endpointId !== undefined && !ids.has(r.endpointId)) errors.push(err('unknown_endpoint', '/routes/' + i + '/endpointId', 'the provider has no such endpoint')); });
      (c.mirrors || []).forEach((m, i) => {
        const mp = providers[m.provider];
        if (!mp) errors.push(err('unknown_provider', '/mirrors/' + i + '/provider', 'the mirror provider is not in the registry'));
        else {
          if (!mp.value.roles.includes('distributor')) errors.push(err('role_not_offered', '/mirrors/' + i + '/provider', 'the mirror provider does not offer the distributor role'));
          if (!mp.value.endpoints.some(e => e.id === m.endpointId)) errors.push(err('unknown_endpoint', '/mirrors/' + i + '/endpointId', 'the mirror provider has no such endpoint'));
        }
      });
    }
  }
  return errors.length ? {ok: false, errors} : {ok: true};
}

export function validateScope(s, path = '/scope') {
  const errors = [];
  if (!isObj(s)) return [err('bad_scope', path, 'scope is {operations, categories}')];
  closed(s, ['operations', 'categories'], path, errors);
  for (const [k, max] of [['operations', LIMITS.operations], ['categories', LIMITS.categories]]) {
    if (!Array.isArray(s[k]) || !s[k].length || s[k].length > max || s[k].some(x => typeof x !== 'string' || !WORD.test(x))) errors.push(err('bad_scope', path + '/' + k, '1 to ' + max + ' short lowercase words'));
  }
  return errors;
}

// ---- state --------------------------------------------------------------------------------------------------------------
export function emptyState() {
  return {format: STATE_FORMAT, revision: 0, providers: {}, connections: {}, selected: {}, grants: [], receipts: {}};
}
const clone = x => JSON.parse(JSON.stringify(x));

// Host-injected configuration: providers, connections and selected connections the host ships. The neutral configuration is local-only.
export function createRegistry(config = {format: CONFIG_FORMAT, providers: [], connections: [], selected: {}}) {
  const errors = [];
  if (!isObj(config) || config.format !== CONFIG_FORMAT) return fail(err('bad_format', '/format', 'format must be ' + CONFIG_FORMAT));
  closed(config, ['format', 'providers', 'connections', 'selected'], '', errors);
  const cred = findCredentialKey(config); if (cred) errors.push(err('credential_field', cred, 'a credential-shaped field is refused'));
  if (errors.length) return {ok: false, errors};
  let state = emptyState(), n = 0;
  const step = (command) => {
    const r = apply(state, command, 'config-' + String(++n).padStart(6, '0'));
    if (!r.ok) { errors.push(...r.errors.map(e => ({...e, path: '/' + command.op + e.path}))); return false; }
    state = r.state; return true;
  };
  for (const p of config.providers || []) if (!step({op: 'saveProvider', provider: p, expectedRevision: 0})) return {ok: false, errors};
  for (const c of config.connections || []) if (!step({op: 'saveConnection', connection: c, expectedRevision: 0})) return {ok: false, errors};
  for (const [slot, ref] of Object.entries(config.selected || {})) { const i = slot.indexOf(':'); if (!step({op: 'select', role: i < 0 ? slot : slot.slice(0, i), ...(i < 0 ? {} : {capability: slot.slice(i + 1)}), connection: ref, expectedRevision: 0})) return {ok: false, errors}; }
  return {ok: true, state};
}

// A state from a host store is untrusted input: check its outline before use. This is a shape check, not a proof that every record is
// valid; the registry's own commands only ever produce valid records.
export function validateState(state) {
  const errors = [];
  if (!isObj(state) || state.format !== STATE_FORMAT) return [err('bad_state', '', 'not a registry state')];
  if (!Number.isSafeInteger(state.revision) || state.revision < 0) errors.push(err('bad_state', '/revision', 'revision is a non-negative integer'));
  for (const k of ['providers', 'connections', 'selected', 'receipts']) if (!isObj(state[k])) errors.push(err('bad_state', '/' + k, k + ' is an object'));
  if (!Array.isArray(state.grants)) errors.push(err('bad_state', '/grants', 'grants is an array'));
  return errors;
}

const deepCache = new WeakMap();
// The deep check, remembered per state object: a state is an immutable value (apply returns a new one), so the answer for an object does not change.
function stateErrors(state) {
  if (!isObj(state)) return validateState(state);
  if (!deepCache.has(state)) deepCache.set(state, validateStateDeep(state));
  return deepCache.get(state);
}
// A fuller check, used before every mutation: every provider, every connection revision, every selected slot, every grant and every receipt must be well
// formed. A store that was edited by hand or by another program is refused before anything is applied on top of it.
export function validateStateDeep(state) {
  const outline = validateState(state); if (outline.length) return outline;
  const errors = [];
  const bad = (path, message) => errors.push(err('bad_state', path, message));
  for (const [id, p] of Object.entries(state.providers)) if (!isObj(p) || !Number.isSafeInteger(p.revision) || !isObj(p.value) || p.value.id !== id || !validateProvider(p.value).ok) bad('/providers/' + id, 'not a valid provider');
  for (const [id, c] of Object.entries(state.connections)) {
    if (!isObj(c) || !Number.isSafeInteger(c.head) || !isObj(c.versions) || !isObj(c.versions[c.head])) { bad('/connections/' + id, 'not a valid connection history'); continue; }
    for (const [n, v] of Object.entries(c.versions)) {
      if (!isObj(v)) { bad('/connections/' + id + '/' + n, 'not a connection record'); continue; }
      const {retired, ...rest} = v;
      if (v.id !== id || v.revision !== Number(n) || !validateConnection(rest, null).ok) bad('/connections/' + id + '/' + n, 'not a valid connection record');
    }
  }
  for (const [slot, sel] of Object.entries(state.selected)) {
    const ref = isObj(sel) ? sel.connection : undefined;
    const ok = isObj(sel) && Number.isSafeInteger(sel.revision) && (ref === null || (Array.isArray(ref) && ref.length === 2 && Object.hasOwn(state.connections, ref[0]) && isObj(state.connections[ref[0]].versions) && Object.hasOwn(state.connections[ref[0]].versions, ref[1])));
    if (!ok) bad('/selected/' + slot, 'not a valid selected connection');
  }
  state.grants.forEach((g, i) => {
    const ok = isObj(g) && typeof g.id === 'string' && ROLES.includes(g.role) && typeof g.destination === 'string' && (g.effect === 'allow' || g.effect === 'deny') && validateScope(g.scope).length === 0;
    if (!ok) bad('/grants/' + i, 'not a valid grant');
  });
  for (const [id, r] of Object.entries(state.receipts)) if (!isObj(r) || typeof r.signature !== 'string' || !isObj(r.receipt)) bad('/receipts/' + id, 'not a valid receipt');
  return errors;
}

// ---- mutations ----------------------------------------------------------------------------------------------------------
// apply(state, command, operationId) -> {ok, state, receipt, replayed} or {ok:false, errors}. Pure: it never mutates its input.
// Every mutation carries an operationId. An exact replay returns the original receipt and changes nothing. The same id with
// another command is refused. A stale expectedRevision is refused with revision-conflict; it never overwrites.
export function apply(state, command, operationId) {
  { const bad = stateErrors(state); if (bad.length) return {ok: false, errors: bad}; }
  if (typeof operationId !== 'string' || !OP_ID.test(operationId)) return fail(err('bad_operation_id', '/operationId', 'an opaque unique id of 8 to 128 characters'));
  if (!isObj(command) || typeof command.op !== 'string') return fail(err('bad_command', '', 'a command is {op, ...}'));
  const signature = canonical(command);
  const prior = Object.hasOwn(state.receipts, operationId) ? state.receipts[operationId] : undefined;
  if (prior) return prior.signature === signature ? {ok: true, state, receipt: prior.receipt, replayed: true} : fail(err('operation-id-reused', '/operationId', 'this operation id was used for a different command'));
  const next = clone(state);
  const handlers = {saveProvider, saveConnection, retireConnection, select, grant, revoke, import: importDocument};
  const h = handlers[command.op];
  if (!h) return fail(err('unknown_op', '/op', 'unknown command'));
  const out = h(next, command);
  if (!out.ok) return out;
  next.revision = state.revision + 1;
  const receipt = {operationId, op: command.op, registryRevision: next.revision, ...out.receipt};
  if (Object.keys(next.receipts).length >= LIMITS.receipts) return fail(err('receipts_full', '', 'the receipt table is full'));
  next.receipts[operationId] = {signature, receipt};
  return {ok: true, state: next, receipt, replayed: false};
}
const conflict = (what, expected, actual) => fail(err('revision-conflict', '/expectedRevision', what + ' is at revision ' + actual + ', not ' + expected));

function saveProvider(s, c) {
  const v = validateProvider(c.provider); if (!v.ok) return v;
  if (!Number.isSafeInteger(c.expectedRevision) || c.expectedRevision < 0) return fail(err('bad_revision', '/expectedRevision', 'expectedRevision is a non-negative integer'));
  const cur = s.providers[c.provider.id];
  const actual = cur ? cur.revision : 0;
  if (actual !== c.expectedRevision) return conflict('provider ' + c.provider.id, c.expectedRevision, actual);
  if (!cur && Object.keys(s.providers).length >= LIMITS.providers) return fail(err('too_many_providers', '', 'too many providers'));
  s.providers[c.provider.id] = {revision: actual + 1, value: clone(c.provider)};
  return {ok: true, receipt: {provider: c.provider.id, revision: actual + 1}};
}
function saveConnection(s, c) {
  if (!isObj(c.connection)) return fail(err('bad_connection', '/connection', 'connection is an object'));
  const input = {...c.connection}; delete input.revision;
  const v = validateConnection({...input, revision: 1}, s.providers); if (!v.ok) return v;
  if (!Number.isSafeInteger(c.expectedRevision) || c.expectedRevision < 0) return fail(err('bad_revision', '/expectedRevision', 'expectedRevision is a non-negative integer'));
  const cur = s.connections[input.id];
  if (cur && cur.versions[cur.head].role !== input.role) return fail(err('role_changed', '/connection/role', 'a connection keeps its role; make a new connection'));
  const actual = cur ? cur.head : 0;
  if (actual !== c.expectedRevision) return conflict('connection ' + input.id, c.expectedRevision, actual);
  if (!cur && Object.keys(s.connections).length >= LIMITS.connections) return fail(err('too_many_connections', '', 'too many connections'));
  const rev = actual + 1;
  if (!s.connections[input.id]) s.connections[input.id] = {head: 0, versions: {}};
  s.connections[input.id].versions[rev] = {...input, revision: rev};
  s.connections[input.id].head = rev;
  return {ok: true, receipt: {connection: input.id, revision: rev}};
}
function retireConnection(s, c) {
  const cur = typeof c.id === 'string' ? s.connections[c.id] : undefined;
  if (!cur) return fail(err('unknown_connection', '/id', 'no such connection'));
  const head = cur.versions[cur.head];
  if (head.retired) return fail(err('connection_retired', '/id', 'already retired'));
  if (cur.head !== c.expectedRevision) return conflict('connection ' + c.id, c.expectedRevision, cur.head);
  for (const [role, sel] of Object.entries(s.selected)) if (sel.connection && sel.connection[0] === c.id) return fail(err('connection_selected', '/id', 'selected for ' + role + ': clear that selection first'));
  const rev = cur.head + 1;
  cur.versions[rev] = {...head, revision: rev, retired: true};
  cur.head = rev;
  return {ok: true, receipt: {connection: c.id, revision: rev, retired: true}};
}
function select(s, c) {
  if (!ROLES.includes(c.role)) return fail(err('bad_role', '/role', 'unknown role'));
  if (c.capability !== undefined && c.capability !== null && (typeof c.capability !== 'string' || !WORD.test(c.capability))) return fail(err('bad_capability', '/capability', 'capability is a short lowercase word'));
  const slot = slotKey(c.role, c.capability);
  if (!Number.isSafeInteger(c.expectedRevision) || c.expectedRevision < 0) return fail(err('bad_revision', '/expectedRevision', 'expectedRevision is a non-negative integer'));
  const curSel = s.selected[slot];
  const actual = curSel ? curSel.revision : 0;
  if (actual !== c.expectedRevision) return conflict('selection for ' + c.role, c.expectedRevision, actual);
  if (c.connection === null) { s.selected[slot] = {revision: actual + 1, connection: null}; return {ok: true, receipt: {role: c.role, ...(c.capability ? {capability: c.capability} : {}), connection: null, revision: actual + 1}}; }
  if (!Array.isArray(c.connection) || c.connection.length !== 2 || typeof c.connection[0] !== 'string' || !Number.isSafeInteger(c.connection[1])) return fail(err('bad_reference', '/connection', 'a connection is chosen by [id, revision], never by the latest head'));
  const cur = s.connections[c.connection[0]];
  const ver = cur && cur.versions[c.connection[1]];
  if (!ver) return fail(err('unknown_connection', '/connection', 'no such connection revision'));
  if (ver.retired) return fail(err('connection_retired', '/connection', 'a retired revision cannot be selected'));
  if (ver.role !== c.role) return fail(err('role_mismatch', '/connection', 'the connection is for ' + ver.role + ', not ' + c.role));
  if ((ver.capability ?? null) !== (c.capability ?? null)) return fail(err('capability_mismatch', '/capability', 'the connection has capability ' + (ver.capability ?? 'none') + ', the slot has ' + (c.capability ?? 'none')));
  s.selected[slot] = {revision: actual + 1, connection: [c.connection[0], c.connection[1]]};
  return {ok: true, receipt: {role: c.role, ...(c.capability ? {capability: c.capability} : {}), connection: [c.connection[0], c.connection[1]], revision: actual + 1}};
}
function grant(s, c) {
  if (!ROLES.includes(c.role)) return fail(err('bad_role', '/role', 'unknown role'));
  if (c.effect !== 'allow' && c.effect !== 'deny') return fail(err('bad_effect', '/effect', 'allow or deny'));
  if (typeof c.destination !== 'string') return fail(err('bad_destination', '/destination', 'a canonical endpoint identity'));
  const id = endpointIdentity(c.destination);
  if (!id.ok || id.identity !== c.destination) return fail(err('bad_destination', '/destination', 'must be a canonical endpoint identity, as the registry reports it'));
  const e = validateScope(c.scope); if (e.length) return {ok: false, errors: e};
  if (s.grants.length >= LIMITS.grants) return fail(err('too_many_grants', '', 'too many grants'));
  const scope = {operations: sortedUnique(c.scope.operations), categories: sortedUnique(c.scope.categories)};
  const gid = 'grant:' + (s.revision + 1);
  s.grants.push({id: gid, role: c.role, destination: c.destination, scope, effect: c.effect, createdAtRevision: s.revision + 1});
  return {ok: true, receipt: {grant: gid}};
}
function revoke(s, c) {
  const i = s.grants.findIndex(g => g.id === c.id);
  if (i < 0) return fail(err('unknown_grant', '/id', 'no such grant'));
  s.grants.splice(i, 1);
  return {ok: true, receipt: {revoked: c.id}};
}

// A slot is where one selected connection lives: the role alone, or the role with a capability facet (for example `compute:speech`), so one role
// can have several independent selections when a host keeps separate defaults per capability. A call names its capability when it needs one.
export const slotKey = (role, capability) => (capability ? role + ':' + capability : role);

// ---- reading ------------------------------------------------------------------------------------------------------------
export function selectedConnection(state, role, capability) {
  const slot = slotKey(role, capability);
  const sel = Object.hasOwn(state.selected, slot) ? state.selected[slot] : undefined;
  if (!sel || !sel.connection) return null;
  const c = state.connections[sel.connection[0]];
  return c ? c.versions[sel.connection[1]] || null : null;
}
function routeDestination(state, conn) {
  const route = conn.routes[conn.selectedRoute];
  if (NO_DESTINATION.includes(route.kind)) return {route, destination: null};
  const p = state.providers[conn.provider];
  if (!p) return {route, error: 'provider-missing'};
  // A network route names its own endpoint: there is no implicit endpoint, so a relayed or rendezvous route never borrows the destination (and the grants) of another.
  const ep = route.endpointId === undefined ? undefined : p.value.endpoints.find(e => e.id === route.endpointId);
  if (!ep) return {route, error: 'endpoint-missing'};
  const id = endpointIdentity(ep.url);
  return id.ok ? {route, destination: id.identity} : {route, error: 'endpoint-invalid'};
}
const covers = (g, call) => g.scope.operations.includes(call.operation) && call.categories.every(x => g.scope.categories.includes(x));

// One reading of a call, shared by decide and decideCandidates. A call is {role, operation, categories, capability?, routeAvailable?}. `routeAvailable`, if
// present, must be a boolean: any other value is an invalid call, never a quiet "available".
function readCall(call) {
  if (!isObj(call) || !ROLES.includes(call.role) || typeof call.operation !== 'string' || !WORD.test(call.operation)
    || !Array.isArray(call.categories) || !call.categories.length || call.categories.some(x => typeof x !== 'string' || !WORD.test(x))) return null;
  if (call.capability !== undefined && call.capability !== null && (typeof call.capability !== 'string' || !WORD.test(call.capability))) return null;
  if (call.routeAvailable !== undefined && typeof call.routeAvailable !== 'boolean') return null;
  return {role: call.role, operation: call.operation, categories: sortedUnique(call.categories), capability: call.capability || undefined, routeAvailable: call.routeAvailable};
}
// Judge one call at one destination against the standing grants: deny, allow, or the one decision (with what changed).
function judge(state, role, destination, operation, categories, base) {
  const mine = state.grants.filter(g => g.role === role && g.destination === destination);
  const denied = mine.find(g => g.effect === 'deny' && covers(g, {operation, categories}));
  if (denied) return {...base, decision: 'deny', destination, grant: denied.id, reasons: ['a standing refusal covers this call']};
  const allowed = mine.find(g => g.effect === 'allow' && covers(g, {operation, categories}));
  if (allowed) return {...base, decision: 'allow', destination, grant: allowed.id, reasons: ['a standing grant covers this call']};
  const allows = state.grants.filter(g => g.role === role && g.effect === 'allow');
  const here = allows.filter(g => g.destination === destination);
  let change;
  if (here.length) {
    const ops = new Set(here.flatMap(g => g.scope.operations)), cats = new Set(here.flatMap(g => g.scope.categories));
    const addedOperations = ops.has(operation) ? [] : [operation], addedCategories = categories.filter(x => !cats.has(x));
    // Two grants can together name every operation and category of the call while no single grant covers it. The registry never combines grants (that
    // would allow an operation on categories neither grant allows), so it asks, and says that it is the combination that no grant covers.
    change = {kind: 'scope-changed', addedOperations, addedCategories, ...(addedOperations.length === 0 && addedCategories.length === 0 ? {combination: true} : {})};
  } else if (allows.length) change = {kind: 'destination-changed', previousDestinations: sortedUnique(allows.map(g => g.destination))};
  else change = {kind: 'first-use'};
  const proposed = {role, destination, scope: {operations: [operation], categories}};
  const decisionId = 'decision:' + sha256Hex(canonical(proposed)).slice(0, 32);
  return {...base, decision: 'decisionRequired', destination, decisionId, change, proposed, reasons: ['no standing grant covers ' + operation + ' at this destination']};
}

// decide(state, call) answers one call and never throws: local, allow, deny, unavailable, decisionRequired or invalid. It never mutates anything and
// never picks another route.
export function decide(state, call) {
  try {
    if (stateErrors(state).length) return {decision: 'invalid', reasons: ['the state is not a registry state']};
    const c = readCall(call);
    if (!c) return {decision: 'invalid', reasons: ['a call is {role, operation, categories}, with a known role, short lowercase words, an optional capability word and an optional boolean routeAvailable']};
    const cap = c.capability ? {capability: c.capability} : {};
    const conn = selectedConnection(state, c.role, c.capability);
    if (!conn) return {decision: 'local', role: c.role, ...cap, via: 'no-connection', destination: null, reasons: ['no connection is selected for ' + c.role + (c.capability ? ' (' + c.capability + ')' : '') + ': the work stays local']};
    const rd = routeDestination(state, conn);
    const base = {role: c.role, ...cap, connection: [conn.id, conn.revision], via: rd.route.kind};
    if (rd.error) return {...base, decision: 'unavailable', destination: null, reasons: [rd.error]};
    if (rd.destination === null) return {...base, decision: 'local', destination: null, reasons: [rd.route.kind + ' route: nothing leaves this device over a network']};
    if (c.routeAvailable === false) return {...base, decision: 'unavailable', destination: rd.destination, reasons: ['the selected route is not available; no other route is tried']};
    return judge(state, c.role, rd.destination, c.operation, c.categories, base);
  } catch { return {decision: 'invalid', reasons: ['the state could not be read']}; }
}

// diagnose: user-readable lines, deterministic, never a secret. One line per role, then one per grant.
export function diagnose(state) {
  try { return diagnoseUnsafe(state); } catch { return [{code: 'bad-state', text: 'The registry state could not be read.'}]; }
}
function diagnoseUnsafe(state) {
  if (stateErrors(state).length) return [{code: 'bad-state', text: 'The registry state could not be read.'}];
  const lines = [];
  for (const role of ROLES) {
    const slots = [role, ...Object.keys(state.selected).filter(k => k.startsWith(role + ':')).sort()];
    for (const slot of slots) {
      const cap = slot === role ? null : slot.slice(role.length + 1), name = role + (cap ? ' (' + cap + ')' : '');
      const conn = selectedConnection(state, role, cap);
      if (!conn) { lines.push({code: 'role-local', role, ...(cap ? {capability: cap} : {}), text: name + ': no connection selected; the work stays on this device.'}); continue; }
      const rd = routeDestination(state, conn);
      if (rd.error) { lines.push({code: 'role-unavailable', role, ...(cap ? {capability: cap} : {}), text: name + ': "' + conn.label + '" (revision ' + conn.revision + ') cannot be used: ' + rd.error + '.'}); continue; }
      const where = rd.destination === null ? 'a ' + rd.route.kind + ' route with no network destination' : rd.destination + ' over a ' + rd.route.kind + ' route';
      const n = state.grants.filter(g => g.role === role && g.destination === rd.destination).length;
      const mirrors = (conn.mirrors || []).map(m => { const p = state.providers[m.provider], ep = p && p.value.endpoints.find(e => e.id === m.endpointId), id = ep && endpointIdentity(ep.url); return id && id.ok ? id.identity : m.provider + '#' + m.endpointId + ' (unavailable)'; });
      lines.push({code: 'role-connected', role, ...(cap ? {capability: cap} : {}), text: name + ': "' + conn.label + '" (revision ' + conn.revision + ') through ' + where + (rd.destination === null ? '.' : '; ' + n + ' standing grant' + (n === 1 ? '' : 's') + ' for this destination.') + (mirrors.length ? ' Mirrors, tried in this order after it, each needing its own grant: ' + mirrors.join(', ') + '.' : '')});
    }
  }
  for (const g of [...state.grants].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    lines.push({code: 'grant', role: g.role, text: g.role + ': ' + g.effect + ' ' + g.scope.operations.join(', ') + ' of ' + g.scope.categories.join(', ') + ' at ' + g.destination + ' (' + g.id + ').'});
  }
  return lines;
}

// ---- export and import: configuration only -----------------------------------------------------------------------------
// An export carries providers, connection heads and the selected connection per role. It never carries a credential and never carries a grant: consent
// is not portable, so an import leads to decisions, not to permissions. Private providers and connections are left out unless asked.
export function exportRegistry(state, opts) {
  try { return exportUnsafe(state, opts); } catch { return fail(err('bad_state', '', 'the state could not be read')); }
}
function exportUnsafe(state, {includePrivate = false} = {}) {
  { const bad = stateErrors(state); if (bad.length) return {ok: false, errors: bad}; }
  const providers = Object.values(state.providers).map(p => p.value).filter(p => includePrivate || p.visibility === 'public').sort((a, b) => (a.id < b.id ? -1 : 1));
  const ids = new Set(providers.map(p => p.id));
  const connections = Object.values(state.connections).map(c => c.versions[c.head]).filter(v => !v.retired && ids.has(v.provider) && (includePrivate || v.visibility === 'public')).map(v => { const {revision, ...rest} = v; return rest; }).sort((a, b) => (a.id < b.id ? -1 : 1));
  const keep = new Set(connections.map(c => c.id));
  const selected = {};
  for (const [role, sel] of Object.entries(state.selected)) if (sel.connection && keep.has(sel.connection[0])) selected[role] = sel.connection[0];
  const doc = {format: EXPORT_FORMAT, providers, connections, selected};
  return findCredentialKey(doc) ? fail(err('credential_field', '', 'refusing to export a credential-shaped field')) : {ok: true, document: doc};
}
// importRegistry adds providers and connections as first revisions and never changes a selection or a grant. It does not replace:
// a document entry whose id is already present with identical content is skipped (importing twice is harmless), and one whose id is
// present with different content is refused as an import-collision naming the ids. The person edits an existing record explicitly.
// It is one command ({op: 'import', document}), so it is atomic against a store like any other: all of it applies, or none.
const stripRev = c => { const {revision, retired, ...rest} = c; return rest; };
function importDocument(s, c) {
  const doc = c.document;
  if (!isObj(doc) || doc.format !== EXPORT_FORMAT) return fail(err('bad_format', '/document/format', 'format must be ' + EXPORT_FORMAT));
  const cred = findCredentialKey(doc); if (cred) return fail(err('credential_field', cred, 'a credential-shaped field is refused'));
  if (!Array.isArray(doc.providers) || !Array.isArray(doc.connections)) return fail(err('bad_document', '/document', 'providers and connections are arrays'));
  const collisions = [];
  for (const p of doc.providers) { const cur = isObj(p) && Object.hasOwn(s.providers, p.id) ? s.providers[p.id] : null; if (cur && canonical(cur.value) !== canonical(p)) collisions.push(err('import-collision', '/providers/' + p.id, 'a different provider with this id is already present')); }
  for (const x of doc.connections) { const cur = isObj(x) && Object.hasOwn(s.connections, x.id) ? s.connections[x.id] : null; if (cur && canonical(stripRev(cur.versions[cur.head])) !== canonical(x)) collisions.push(err('import-collision', '/connections/' + x.id, 'a different connection with this id is already present')); }
  if (collisions.length) return {ok: false, errors: collisions};
  const added = {providers: [], connections: []};
  for (const p of doc.providers) {
    if (isObj(p) && Object.hasOwn(s.providers, p.id)) continue;
    const r = saveProvider(s, {provider: p, expectedRevision: 0}); if (!r.ok) return r;
    added.providers.push(p.id);
  }
  for (const x of doc.connections) {
    if (isObj(x) && Object.hasOwn(s.connections, x.id)) continue;
    const r = saveConnection(s, {connection: x, expectedRevision: 0}); if (!r.ok) return r;
    added.connections.push(x.id);
  }
  return {ok: true, receipt: added};
}
export function importRegistry(state, doc, operationId) { return apply(state, {op: 'import', document: doc}, operationId); }

// ---- stores and the mutate loop ------------------------------------------------------------------------------------------
// A store is {read() -> {version, state}, commit({expectedVersion, state}) -> void, throws {code:'store-conflict'} when another
// writer got there first}. The commit must publish the whole state atomically. mutate retries on a store conflict by re-reading and
// re-applying: independent changes both land; a change to the same object is refused by its expectedRevision, never overwritten.
export function createMemoryStore(initial = emptyState()) {
  let version = 0, state = clone(initial);
  return {
    async read() { await Promise.resolve(); return {version, state: clone(state)}; },
    async commit({expectedVersion, state: next}) {
      await Promise.resolve();
      if (expectedVersion !== version) { const e = new Error('store-conflict'); e.code = 'store-conflict'; throw e; }
      state = clone(next); version += 1;
    },
  };
}
// `backoff(attempt)` is host-injected (the registry itself has no clock or randomness): an async function awaited after a store conflict, for
// example a short jittered sleep, so that contending writers converge instead of retrying in lockstep. The default waits for nothing.
export async function mutate(store, command, operationId, {attempts = 64, backoff} = {}) {
  for (let i = 0; i < attempts; i++) {
    const {version, state} = await store.read();
    const r = apply(state, command, operationId);
    if (!r.ok || r.replayed) return r;
    try { await store.commit({expectedVersion: version, state: r.state}); return r; }
    catch (e) { if (e && e.code === 'store-conflict') { if (backoff) await backoff(i); continue; } throw e; }
  }
  return fail(err('store_busy', '', 'could not commit after ' + attempts + ' attempts'));
}

// ---- candidates: the primary endpoint of the selected distributor, then its mirrors, in the listed order --------------------------------
function candidateDestinations(state, conn) {
  const rd = routeDestination(state, conn);
  if (rd.error) return {route: rd.route, error: rd.error};
  if (rd.destination === null) return {route: rd.route, local: true};
  const out = [{destination: rd.destination, via: 'primary', provider: conn.provider, endpointId: rd.route.endpointId}];
  for (const m of conn.mirrors || []) {
    const p = state.providers[m.provider], ep = p && p.value.endpoints.find(e => e.id === m.endpointId);
    const id = ep ? endpointIdentity(ep.url) : null;
    out.push(id && id.ok ? {destination: id.identity, via: 'mirror', provider: m.provider, endpointId: m.endpointId} : {destination: null, via: 'mirror', provider: m.provider, endpointId: m.endpointId, error: 'mirror-unavailable'});
  }
  return {route: rd.route, candidates: out};
}
// decideCandidates answers one call for every candidate of the selected distributor, by the same reading and the same judgement as decide, so each
// mirror needs its own grant and an invalid call is refused. `routeAvailable` is read (it must be a boolean) and otherwise ignored: whether a candidate
// can be reached is the consumer's own observation and does not change another candidate's decision.
export function decideCandidates(state, call) {
  try {
    { const bad = stateErrors(state); if (bad.length) return {ok: false, errors: bad}; }
    const c = readCall(call);
    if (!c || c.role !== 'distributor') return fail(err('bad_call', '', 'a call for candidates is a valid call with the distributor role'));
    const conn = selectedConnection(state, 'distributor', c.capability);
    if (!conn) return {ok: true, candidates: []};
    const cap = c.capability ? {capability: c.capability} : {};
    const cd = candidateDestinations(state, conn);
    if (cd.error) return {ok: true, candidates: [{index: 0, role: 'distributor', ...cap, connection: [conn.id, conn.revision], via: cd.route.kind, decision: 'unavailable', destination: null, reasons: [cd.error]}]};
    if (cd.local) return {ok: true, candidates: [{index: 0, role: 'distributor', ...cap, connection: [conn.id, conn.revision], via: cd.route.kind, decision: 'local', destination: null, reasons: [cd.route.kind + ' route: nothing leaves this device over a network']}]};
    return {ok: true, candidates: cd.candidates.map((x, index) => {
      const base = {index, role: 'distributor', ...cap, connection: [conn.id, conn.revision], via: x.via, provider: x.provider, endpointId: x.endpointId};
      return x.error ? {...base, decision: 'unavailable', destination: null, reasons: [x.error]} : judge(state, 'distributor', x.destination, c.operation, c.categories, base);
    })};
  } catch { return fail(err('bad_state', '', 'the state could not be read')); }
}

// ---- resolving sources: a distributor connection plus a T783 descriptor ------------------------------------------------
// The URL of each artifact is the selected distributor's endpoint plus the artifact's `name` (a safe relative path) added to the endpoint's PATH, with the
// endpoint's query kept after it, then the same at each mirror, in order. Swapping the distributor changes the URLs and nothing else: id, revision, digest and
// size come from the descriptor. A distributor endpoint is a locator and has no say over identity. Every candidate must yield the bytes the descriptor
// pins; trying the next candidate is therefore not a behavioural fallback, and a size or digest mismatch is a typed error for the consumer to report,
// never a silent skip.
function joinName(destination, rel) {
  const u = new URL(destination);
  u.pathname = u.pathname.replace(/\/+$/, '') + '/' + rel;
  return u.protocol + '//' + u.host + u.pathname + u.search;
}
export function resolveSources(state, descriptor) {
  try {
    { const bad = stateErrors(state); if (bad.length) return {ok: false, errors: bad}; }
    const v = validateProfile(descriptor);
    if (!v.valid) return fail(err('bad_descriptor', '', 'the descriptor is not a valid resource profile'));
    const conn = selectedConnection(state, 'distributor');
    if (!conn) return fail(err('no_distributor_selected', '', 'no distributor connection is selected'));
    const cd = candidateDestinations(state, conn);
    if (cd.error) return fail(err('distributor_unusable', '', cd.error));
    if (cd.local) return fail(err('distributor_unusable', '', 'the selected route has no network destination'));
    const out = [];
    for (const a of descriptor.artifacts) {
      if (a.name === undefined) return fail(err('artifact_without_name', '/artifacts/' + a.role, 'an artifact needs a name to be resolved'));
      const rel = a.name.split('/').map(encodeURIComponent).join('/');
      const candidates = cd.candidates.filter(x => x.destination !== null).map(x => ({url: joinName(x.destination, rel), destination: x.destination, via: x.via, provider: x.provider, endpointId: x.endpointId}));
      out.push({role: a.role, name: a.name, sha256: a.sha256, bytes: a.bytes, url: candidates[0].url, candidates, via: [conn.id, conn.revision]});
    }
    out.sort((x, y) => (x.role < y.role ? -1 : x.role > y.role ? 1 : 0));
    return {ok: true, id: descriptor.resource.id, revision: descriptor.resource.revision, sources: out};
  } catch { return fail(err('bad_state', '', 'the state could not be read')); }
}

// compactReceipts drops the oldest receipts when a host knows no operation it dropped will ever be replayed (the table otherwise stops at 10000 and refuses
// new commands loudly, because silently forgetting an operation id would let a replay apply twice). It returns a new state and how many it dropped.
export function compactReceipts(state, {keep = 1000} = {}) {
  const bad = validateState(state); if (bad.length) return {ok: false, errors: bad};
  if (!Number.isSafeInteger(keep) || keep < 0) return fail(err('bad_keep', '/keep', 'keep is a non-negative integer'));
  const entries = Object.entries(state.receipts).sort((a, b) => a[1].receipt.registryRevision - b[1].receipt.registryRevision);
  const drop = entries.slice(0, Math.max(0, entries.length - keep));
  const next = clone(state);
  for (const [id] of drop) delete next.receipts[id];
  return {ok: true, state: next, dropped: drop.length};
}
