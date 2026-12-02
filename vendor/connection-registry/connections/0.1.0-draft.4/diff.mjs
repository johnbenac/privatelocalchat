// Differential check of decide() against a second implementation written from RULES.md alone.
//   REQUIRE_SECOND=1 node diff.mjs [cases] [seed]   a missing second implementation fails (exit 1)
//   node diff.mjs                                    a missing second implementation is SKIPPED and exits 2, never 0
// Builds seeded random registries through the public commands (so every state is one the registry can really reach; the only tampering is what passes the
// deep state check, a connection provider or an endpoint missing, which decide answers `unavailable`; a state that fails the deep check is `invalid` and is a JS-side rule), adds random
// grants and calls, runs registry.mjs's decide and second-impl/decide.py on the same input, and fails on the first difference in any
// member the specification defines. `reasons` is explanatory text and is not compared (RULES section 7).
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import * as R from './registry.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const impl = join(here, 'second-impl', 'decide.py');
const REQUIRE = process.env.REQUIRE_SECOND === '1';
const N = Number(process.argv[2] || 1500), SEED = Number(process.argv[3] || 20261119);
if (!existsSync(impl)) {
  if (REQUIRE) { console.log('FAIL second implementation missing: ' + impl); process.exit(1); }
  console.log('SKIPPED second implementation missing: ' + impl); process.exit(2);
}
let s = SEED >>> 0;
const rnd = () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)];
const chance = p => rnd() < p;
const subset = (a, min = 1) => { let r = a.filter(() => chance(0.5)); if (r.length < min) r = [pick(a)]; return r; };
const URLS = ['http://192.168.1.20:8080/v1', 'http://localhost:11434/v1', 'http://[::1]:8080/x?b=2&a=1', 'https://a.example.net/', 'https://A.Example.NET:443/v1', 'https://b.example.net:8443/x?tenant=1', 'https://c.example.net./p', 'https://d.example.net/v1/', 'https://X.example.net/', 'https://x.example.net:443/', 'https://e.example.net/a?api-version=2&tenant=z', 'https://f.example.net/a?tenant=z&api-version=2'];
const OPS = ['generate', 'embed', 'fetch'], CATS = ['chat-text', 'system-prompt', 'attachments', 'resource'];
const KINDS = ['local', 'lan', 'direct', 'rendezvous', 'relay', 'file'];
const CAPS = ['text', 'speech'];
let opn = 0;
const opid = () => 'diff-op-' + String(++opn).padStart(10, '0');
const ap = (st, cmd) => { const r = R.apply(st, cmd, opid()); return r.ok ? r.state : st; };
const FIELDS = ['decision', 'role', 'capability', 'connection', 'via', 'destination', 'grant', 'change', 'proposed', 'decisionId'];
const stable = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);
const project = o => Object.fromEntries(FIELDS.filter(k => o[k] !== undefined).map(k => [k, o[k]]));

function genState() {
  let st = R.createRegistry().state;
  const providers = [];
  for (let i = 0; i < 1 + Math.floor(rnd() * 3); i++) {
    const eps = Array.from({length: 1 + Math.floor(rnd() * 3)}, (_, k) => ({id: 'e' + k, url: pick(URLS)}));
    const p = {id: 'service:diff/p' + i, label: 'P' + i, visibility: pick(['private', 'public']), roles: subset(R.ROLES), endpoints: eps};
    const before = st; st = ap(st, {op: 'saveProvider', provider: p, expectedRevision: 0}); if (st !== before) providers.push(p);
  }
  const made = [];
  for (const p of providers) for (const role of p.roles) {
    for (let k = 0; k < Math.floor(rnd() * 3); k++) {
      const routes = Array.from({length: 1 + Math.floor(rnd() * 3)}, () => { const kind = pick(KINDS); return ['local', 'file'].includes(kind) ? {kind} : {kind, endpointId: pick(p.endpoints).id}; });
      const cap = chance(0.35) ? pick(CAPS) : undefined;
      const c = {id: 'conn:' + p.id.split('/')[1] + '-' + role + '-' + k, role, ...(cap ? {capability: cap} : {}), provider: p.id, endpointId: pick(p.endpoints).id, profile: {profile: 'provisional/cap/x', version: '1'}, authorityRef: null, routes, selectedRoute: Math.floor(rnd() * routes.length), secretRef: null, label: 'c', visibility: 'private'};
      const before = st; st = ap(st, {op: 'saveConnection', connection: c, expectedRevision: 0});
      if (st !== before) { made.push(c); if (chance(0.3)) st = ap(st, {op: 'saveConnection', connection: {...c, selectedRoute: Math.floor(rnd() * routes.length)}, expectedRevision: 1}); }
    }
  }
  for (const role of R.ROLES) {
    const mine = made.filter(c => c.role === role);
    if (!mine.length || chance(0.25)) continue;
    for (const cap of [undefined, ...CAPS]) {
      const cs = mine.filter(c => c.capability === cap);
      if (!cs.length || chance(0.25)) continue;
      const c = pick(cs), head = st.connections[c.id].head;
      st = ap(st, {op: 'select', role, ...(cap ? {capability: cap} : {}), connection: [c.id, chance(0.7) ? head : 1], expectedRevision: 0});
    }
  }
  // Grants at the destination the role really reaches, so that allow, deny and the scope-changed branches are exercised often.
  for (const slot of Object.keys(st.selected)) {
    const [role, cap] = slot.split(':');
    const probe = R.decide(st, {role, ...(cap ? {capability: cap} : {}), operation: 'generate', categories: ['chat-text']});
    if (!probe.destination || chance(0.3)) continue;
    for (let g = 0; g < 1 + Math.floor(rnd() * 2); g++) st = ap(st, {op: 'grant', role, destination: probe.destination, scope: {operations: subset(OPS), categories: subset(CATS)}, effect: chance(0.15) ? 'deny' : 'allow'});
  }
  const dests = [...new Set(Object.values(st.providers).flatMap(p => p.value.endpoints.map(e => R.endpointIdentity(e.url).identity)))].concat(['https://other.example.net/']);
  for (let g = 0; g < Math.floor(rnd() * 6); g++) {
    st = ap(st, {op: 'grant', role: pick(R.ROLES), destination: pick(dests), scope: {operations: subset(OPS), categories: subset(CATS)}, effect: chance(0.2) ? 'deny' : 'allow'});
  }
  if (chance(0.1) && Object.keys(st.providers).length) { st = JSON.parse(JSON.stringify(st)); delete st.providers[pick(Object.keys(st.providers))]; }   // a corrupted store: provider-missing
  if (chance(0.1) && Object.keys(st.providers).length) { st = JSON.parse(JSON.stringify(st)); const p = st.providers[pick(Object.keys(st.providers))]; if (p.value.endpoints.length > 1) p.value.endpoints = p.value.endpoints.slice(1); }   // endpoint removed (the provider stays valid): endpoint-missing
  return st;
}
function genCall(state) {
  const r = rnd();
  if (r >= 0.13 && chance(0.5) && state.grants.length) {   // a call shaped like a real grant, sometimes just inside it and sometimes just outside
    const g = pick(state.grants), cats = chance(0.7) ? g.scope.categories.filter(() => chance(0.7)) : [...g.scope.categories, pick(CATS)];
    const c = {role: g.role, operation: chance(0.8) ? pick(g.scope.operations) : pick(OPS), categories: cats.length ? cats : [pick(g.scope.categories)]};
    const slots = Object.keys(state.selected).filter(k => k.split(':')[0] === g.role);
    if (slots.length && chance(0.9)) { const cap = pick(slots).split(':')[1]; if (cap) c.capability = cap; } else if (chance(0.2)) c.capability = pick(CAPS);
    if (chance(0.1)) c.routeAvailable = chance(0.5);
    return c;
  }
  if (r < 0.05) return {role: 'storage', operation: 'generate', categories: ['chat-text']};
  if (r < 0.1) return {role: pick(R.ROLES), operation: 'generate', categories: []};
  if (r < 0.13) return {role: pick(R.ROLES), operation: 'Generate', categories: ['chat-text']};
  const slotKeys = Object.keys(state.selected);
  const c = {role: pick(R.ROLES), operation: pick(OPS), categories: chance(0.2) ? [...subset(CATS), ...subset(CATS)] : subset(CATS)};
  if (slotKeys.length && chance(0.5)) { const [role, cap] = pick(slotKeys).split(':'); c.role = role; if (cap) c.capability = cap; } else if (chance(0.3)) c.capability = pick(CAPS);
  if (chance(0.25)) c.routeAvailable = chance(0.5);
  if (chance(0.06)) c.routeAvailable = pick(['false', 0, null, 'true', 1]);   // never a quiet 'available'
  if (chance(0.03)) c.capability = pick(['Text', '', 5]);
  return c;
}
let bad = 0;
const outcomes = {};
for (let i = 0; i < N; i++) {
  const state = genState(), call = genCall(state);
  const js = R.decide(state, call);
  let py;
  try { py = JSON.parse(execFileSync('/usr/bin/python3', [impl], {input: JSON.stringify({state, call}), encoding: 'utf8', maxBuffer: 1 << 24})); }
  catch (e) { console.log('FAIL case', i, 'second implementation crashed:', String(e.stderr || e.message).slice(-300)); bad++; if (bad > 3) break; continue; }
  outcomes[js.decision] = (outcomes[js.decision] || 0) + 1;
  if (stable(project(JSON.parse(JSON.stringify(js)))) !== stable(project(py))) {
    bad++; console.log('DIFF case', i, '\n call ', JSON.stringify(call), '\n js   ', stable(project(js)), '\n py   ', stable(project(py)));
    if (bad > 3) break;
  }
}
console.log(bad ? `${bad} differences` : `${N} generated cases identical in every specified member; outcomes: ${JSON.stringify(outcomes)}`);
process.exit(bad ? 1 : 0);
