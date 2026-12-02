// Acceptance 1: existing authored fixtures and discovery formats still validate under their original meanings,
// and this contract changed none of their bytes.
//   REQUIRE_EXISTING=1 node existing.mjs     missing sibling repositories fail (exit 1)
//   node existing.mjs                        missing repositories are reported as SKIPPED and exit 2, never 0
// For each real file named by the owning team it (1) records the file's SHA-256, (2) wraps the file in a profile
// descriptor and validates it, (3) runs the owner's own tests unchanged, (4) records every SHA-256 again and fails
// if any byte moved. Uses the node binary that runs this script. It writes nothing.
import {readFileSync, readdirSync, existsSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join, basename} from 'node:path';
import {validateProfile} from './validate.mjs';

const REQUIRE = process.env.REQUIRE_EXISTING === '1';
const COSMO = process.env.COSMOGENITOR_DIR || '/cosmoshot/cosmogenitor';
const AOO = process.env.AIOFOWN_DIR || '/cosmoshot/aiofourown';
const sha = b => createHash('sha256').update(b).digest('hex');
let fail = 0, skipped = 0, n = 0;
const ok = (label, cond, extra = '') => { n++; if (!cond) { fail++; console.log('FAIL', label, extra); } };

function snapshot(files) { return Object.fromEntries(files.map(f => [f, sha(readFileSync(f))])); }
function run(cmd, args, cwd) {
  try { execFileSync(cmd, args, {cwd, stdio: 'pipe', maxBuffer: 64 << 20}); return {code: 0}; }
  catch (e) { return {code: e.status ?? 1, out: String(e.stdout || '').slice(-600) + String(e.stderr || '').slice(-600)}; }
}
function wrap(file, kind) {
  const bytes = readFileSync(file);
  return {format: 'cosmoshot/resource-profile/0',
    resource: {id: 'resource:authored/' + basename(file).toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, ''), kind: 'inert', class: 'authored-data', revision: kind},
    artifacts: [{role: 'primary', sha256: sha(bytes), bytes: bytes.length, mediaType: 'application/json'}]};
}

// Cosmogenitor: T415 plain and rich, the two consumer projections, examples, the three model manifests.
const cDir = join(COSMO, 'site/content');
if (!existsSync(cDir)) {
  if (REQUIRE) { ok('cosmogenitor repository present', false, cDir); } else { skipped++; console.log('SKIPPED cosmogenitor: ' + cDir + ' missing'); }
} else {
  const files = [
    ...['emma-minimal', 'emma-rich', 'emma.sonalon-design', 'emma.sonalon-place'].map(f => join(cDir, 'bundles', f + '.json')),
    ...['mara-library', 'minimal-mention', 'beacon-definitions'].map(f => join(cDir, 'examples', f + '.json')),
    ...['granite-4.0-h-350m-q4-k-m', 'smollm2-135m-q4-k-m', 'speecht5-cmu-slt'].map(f => join(cDir, 'models', f + '.json')),
    join(cDir, 'bundles/bundle.schema.json'), join(cDir, 'content.schema.json'),
  ].filter(f => { const e = existsSync(f); ok('cosmogenitor fixture present: ' + basename(f), e, f); return e; });
  const before = snapshot(files);
  for (const f of files) { const r = validateProfile(wrap(f, 'r1')); ok('wrapped profile valid: ' + basename(f), r.valid, JSON.stringify(r.issues)); }
  // The real-model fixtures in this folder pin exact bytes of the owner's files. Drift in the owner's file fails here.
  const here = new URL('./fixtures/', import.meta.url);
  for (const [fx, file] of [['real-granite', 'granite-4.0-h-350m-q4-k-m'], ['real-smollm2', 'smollm2-135m-q4-k-m'], ['real-speecht5', 'speecht5-cmu-slt']]) {
    const p = join(cDir, 'models', file + '.json');
    if (!existsSync(p)) continue;
    const prof = JSON.parse(readFileSync(new URL(fx + '.json', here), 'utf8')), live = JSON.parse(readFileSync(p, 'utf8'));
    const m = live.manifest || live, bytes = readFileSync(p);
    const byRole = Object.fromEntries(prof.artifacts.map(a => [a.role, a]));
    const own = byRole.preset || byRole.manifest;
    ok(fx + ': manifest-file artifact is recomputed from the live file (digest and size)', own && own.sha256 === sha(bytes) && own.bytes === bytes.length);
    ok(fx + ': revision matches the live manifest', prof.resource.revision === m.revision);
    ok(fx + ': original id recorded in the t208 crosswalk', prof.crosswalk.some(x => x.system === 't208' && x.ref.includes(m.id)));
    if (live.files) {
      // browser-model-package/1: the composite package digest is NOT an artifact; each live file is one, with its real hash.
      ok(fx + ': no artifact carries the composite package digest', !prof.artifacts.some(a => a.sha256 === live.sha256));
      ok(fx + ': every live file is an artifact with the same bytes and sha256', live.files.every(f => byRole[f.role] && byRole[f.role].sha256 === f.sha256 && byRole[f.role].bytes === f.bytes && byRole[f.role].name === f.path));
      ok(fx + ': no artifact is missing from the live files', prof.artifacts.length === live.files.length + 1);
    } else {
      const main = byRole.weights;
      ok(fx + ': weights artifact equals the live manifest bytes and sha256', main && main.sha256 === m.sha256 && main.bytes === m.bytes);
    }
  }
  const tests = ['content.test.mjs', 'content-examples.test.mjs', 'bundles.test.mjs', 'providers.test.mjs'].map(t => join('site/tests', t));
  const r = run(process.execPath, ['--test', ...tests], COSMO);
  ok("cosmogenitor's own tests pass unchanged", r.code === 0, r.out || '');
  const after = snapshot(files);
  ok('cosmogenitor fixture bytes unchanged', JSON.stringify(before) === JSON.stringify(after));
}

// aiofourown: draft.7 of discovery formats, from inside its folder, manifest verified before and after.
const aDir = join(AOO, 'contracts/discovery-formats/0.1.0-draft.7');
if (!existsSync(aDir)) {
  if (REQUIRE) { ok('aiofourown draft.7 present', false, aDir); } else { skipped++; console.log('SKIPPED aiofourown: ' + aDir + ' missing'); }
} else {
  const all = () => readdirSync(aDir, {recursive: true, withFileTypes: true}).filter(d => d.isFile()).map(d => join(d.parentPath ?? d.path, d.name)).sort();
  const before = snapshot(all());
  const m1 = run('sha256sum', ['-c', 'SHA256SUMS'], aDir);
  ok('aiofourown SHA256SUMS verifies before', m1.code === 0, m1.out || '');
  const c = run(process.execPath, ['check.mjs'], aDir);
  ok("aiofourown draft.7 check.mjs passes unchanged", c.code === 0, c.out || '');
  const m2 = run('sha256sum', ['-c', 'SHA256SUMS'], aDir);
  ok('aiofourown SHA256SUMS verifies after', m2.code === 0, m2.out || '');
  ok('aiofourown folder bytes unchanged', JSON.stringify(before) === JSON.stringify(snapshot(all())));
}

console.log(`${n} checks, ${fail} failed, ${skipped} skipped`);
process.exit(fail ? 1 : (skipped && !REQUIRE ? 2 : 0));
