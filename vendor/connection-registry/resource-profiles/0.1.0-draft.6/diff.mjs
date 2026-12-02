// Differential check of the closure report against a second implementation written from RULES.md alone.
//   REQUIRE_SECOND=1 node diff.mjs [cases] [seed]    a missing second implementation fails (exit 1)
//   node diff.mjs                                     a missing second implementation is SKIPPED and exits 2, never 0
// Generates seeded random descriptors and holdings (missing, wrong digest, wrong size, wrong or unstated kind, duplicate copies,
// roles, every `need`, unsupported profiles and runtimes, pins), runs validate.mjs's checkClosure and second-impl/closure.py on the
// same input, and fails on the first difference in any report byte. A difference means the specification is ambiguous or one of
// the two implementations is wrong; either is fixed before acceptance.
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {execFileSync} from 'node:child_process';
import {validateProfile, checkClosure} from './validate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const impl = join(here, 'second-impl', 'closure.py');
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
const hex = c => c.repeat(64);
const DIG = ['a', 'b', 'c', 'd', 'e'].map(hex);
const IDS = ['resource:m/one', 'resource:m/two', 'resource:a/tok', 'resource:a/worker', 'app:x/core', 'service:s/feed'];
const REVS = ['r1', 'r2'], ROLES = [undefined, undefined, 'tokenizer', 'vocab'], KINDS = ['inert', 'executable'], NEEDS = ['required', 'optional', 'optional-remote'];
const stable = v => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x)) ? Object.fromEntries(Object.keys(x).sort().map(y => [y, x[y]])) : x);

function genDoc() {
  const kind = pick(['inert', 'executable']), cls = kind === 'executable' ? 'application-code' : pick(['authored-data', 'model-resource', 'workflow-procedure']);
  const doc = {format: 'cosmoshot/resource-profile/0', resource: {id: 'resource:t/subject', kind, class: cls, revision: 'r1'},
    artifacts: [{role: 'primary', sha256: pick(DIG), bytes: 10, mediaType: 'application/json'}]};
  if (kind === 'executable') doc.runtime = {engine: 'eng', version: pick(['1', '2'])};
  else if (chance(0.4)) doc.runtime = {engine: 'eng', version: pick(['1', '2'])};
  const seen = new Set(), deps = [], n = Math.floor(rnd() * 5);
  for (let i = 0; i < n; i++) {
    const d = {id: pick(IDS), revision: pick(REVS), sha256: pick(DIG), bytes: pick([0, 10, 99]), kind: pick(KINDS), need: pick(NEEDS)};
    const role = pick(ROLES); if (role) d.role = role;
    const key = d.id + '@' + d.revision + '@' + (d.role ?? '');
    if (!seen.has(key)) { seen.add(key); deps.push(d); }
  }
  if (deps.length || chance(0.3)) doc.dependencies = deps;
  const req = [], rs = new Set();
  for (let i = 0; i < Math.floor(rnd() * 4); i++) { const q = {profile: pick(['p/a', 'p/b', 'p/c']), version: pick(['1', '2']), need: pick(['required', 'optional'])}; const k = q.profile + '@' + q.version; if (!rs.has(k)) { rs.add(k); req.push(q); } }
  if (req.length) doc.requires = req;
  return doc;
}
function genHeld(doc) {
  const held = [];
  for (const d of doc.dependencies || []) {
    const copies = chance(0.15) ? 0 : chance(0.15) ? 2 : 1;
    for (let i = 0; i < copies; i++) {
      const h = {id: d.id, revision: d.revision, sha256: d.sha256, bytes: d.bytes};
      if (d.role) h.role = d.role;
      if (chance(0.2)) h.sha256 = pick(DIG);
      if (chance(0.2)) h.bytes = pick([0, 9, 10, 99, 100]); else if (chance(0.15)) delete h.bytes;
      if (chance(0.5)) h.kind = chance(0.8) ? d.kind : pick(KINDS);
      held.push(h);
    }
  }
  if (chance(0.3)) held.push({id: pick(IDS), revision: pick(REVS), sha256: pick(DIG), bytes: 10, kind: pick(KINDS)});
  if (chance(0.2)) held.reverse();
  return held;
}
let bad = 0;
const shapes = new Set();
for (let i = 0; i < N; i++) {
  const doc = genDoc();
  if (!validateProfile(doc).valid) continue;
  const input = {doc, available: genHeld(doc), supportedProfiles: ['p/a', 'p/b', 'p/c'].flatMap(p => ['1', '2'].map(v => ({profile: p, version: v}))).filter(() => chance(0.6))};
  if (chance(0.5)) input.supportedRuntimes = [{engine: 'eng', version: pick(['1', '2'])}].filter(() => chance(0.8));
  if (chance(0.6)) input.pinnedExecutables = DIG.filter(() => chance(0.5));
  const js = checkClosure(doc, input);
  let py;
  try { py = JSON.parse(execFileSync('/usr/bin/python3', [impl], {input: JSON.stringify(input), encoding: 'utf8', maxBuffer: 1 << 24})); }
  catch (e) { console.log('FAIL case', i, 'second implementation crashed:', String(e.stderr || e.message).slice(-300)); bad++; if (bad > 3) break; continue; }
  const a = stable(JSON.parse(JSON.stringify(js))), b = stable(py);
  shapes.add(Object.keys(js).filter(k => Array.isArray(js[k]) && js[k].length).join(',') + (js.ready ? '+ready' : ''));
  if (a !== b) { bad++; console.log('DIFF case', i, '\n input', JSON.stringify(input), '\n js   ', a, '\n py   ', b); if (bad > 3) break; }
}
console.log(bad ? `${bad} differences` : `${N} generated cases: reports identical byte for byte; ${shapes.size} distinct report shapes seen`);
process.exit(bad ? 1 : 0);
