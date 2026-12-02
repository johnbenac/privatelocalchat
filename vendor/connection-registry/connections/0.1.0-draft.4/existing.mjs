// Existing contracts stay as they are: Cosmogenitor's named provider-settings and T208 tests pass unchanged on a CLEAN tree at the pinned
// commit, the guarded files still have the baseline hashes in cosmogenitor-baseline.json, running the tests changes nothing, and the T783
// draft this contract reuses still verifies against its own manifest.
//   node existing.mjs                      makes its own shallow clean clone of the pinned commit in a scratch directory and removes it
//   COSMOGENITOR_DIR=/path node existing.mjs   uses a clean checkout you made (its HEAD must be the pinned commit)
//   REQUIRE_EXISTING=1 node existing.mjs   a missing repository or a failed clone fails (exit 1); without it they are SKIPPED (exit 2), never 0
// It writes nothing except its own scratch clone.
import {readFileSync, existsSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const REQUIRE = process.env.REQUIRE_EXISTING === '1';
const here = dirname(fileURLToPath(import.meta.url));
const base = JSON.parse(readFileSync(join(here, 'cosmogenitor-baseline.json'), 'utf8'));
const t783 = join(here, '../../resource-profiles/0.1.0-draft.6');
const sha = b => createHash('sha256').update(b).digest('hex');
let n = 0, fail = 0, skipped = 0;
const ok = (label, cond, extra = '') => { n++; if (!cond) { fail++; console.log('FAIL', label, extra); } };
const run = (cmd, args, cwd, env) => { try { return {code: 0, out: execFileSync(cmd, args, {cwd, stdio: 'pipe', maxBuffer: 64 << 20, env: {...process.env, ...env}}).toString()}; } catch (e) { return {code: e.status ?? 1, out: String(e.stdout || '').slice(-500) + String(e.stderr || '').slice(-500)}; } };
const GIT = {GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: 'ssh -o BatchMode=yes -o ConnectTimeout=30'};

let dir = process.env.COSMOGENITOR_DIR, scratch = null;
try {
  if (!dir) {
    const root = existsSync('/var/lib/cosmoshot') ? '/var/lib/cosmoshot' : undefined;
    scratch = await mkdtemp(join(root || '/tmp', 'scratch-connections-existing-'));
    dir = join(scratch, 'repo');
    let r = run('git', ['init', '-q', dir], scratch, GIT);
    r = r.code === 0 ? run('git', ['remote', 'add', 'origin', base.repository], dir, GIT) : r;
    r = r.code === 0 ? run('git', ['fetch', '-q', '--depth', '1', 'origin', base.commit], dir, GIT) : r;
    r = r.code === 0 ? run('git', ['checkout', '-q', 'FETCH_HEAD'], dir, GIT) : r;
    if (r.code !== 0) { dir = null; if (REQUIRE) ok('clean clone of the pinned commit', false, r.out); else { skipped++; console.log('SKIPPED cosmogenitor: could not clone the pinned commit: ' + r.out.trim().slice(0, 200)); } }
  }
  if (dir) {
    const head = run('git', ['rev-parse', 'HEAD'], dir).out.trim();
    ok('the checkout is the pinned commit ' + base.commit.slice(0, 8), head === base.commit, head);
    ok('the checkout is clean before the run', run('git', ['status', '--porcelain', '--untracked-files=no'], dir).out.trim() === '');
    for (const [f, h] of Object.entries(base.guarded)) ok('guarded file has its baseline hash: ' + f, existsSync(join(dir, f)) && sha(readFileSync(join(dir, f))) === h);
    for (const f of base.pureTests) ok('named test present: ' + f, existsSync(join(dir, 'site/tests', f)));
    const present = base.pureTests.filter(f => existsSync(join(dir, 'site/tests', f)));
    const r = run(process.execPath, ['--test', ...present.map(f => join('site/tests', f))], dir);
    const pass = /# pass (\d+)/.exec(r.out), failed = /# fail (\d+)/.exec(r.out);
    ok('all ' + present.length + ' named pure tests pass unchanged (' + (pass ? pass[1] : '?') + ' tests)', r.code === 0 && failed && failed[1] === '0', r.out.slice(-400));
    ok('running the tests changed no tracked file', run('git', ['status', '--porcelain', '--untracked-files=no'], dir).out.trim() === '');
    for (const [f, h] of Object.entries(base.guarded)) ok('guarded file still has its baseline hash after the run: ' + f, sha(readFileSync(join(dir, f))) === h);
    console.log('  ran ' + present.length + ' of ' + base.pureTests.length + ' named pure tests at ' + base.commit.slice(0, 8) + '; ' + base.browserTest);
  }
} finally { if (scratch) await rm(scratch, {recursive: true, force: true}); }

// The T783 pin this contract imports: its manifest must still verify (the registry imports validateProfile from it).
if (!existsSync(join(t783, 'SHA256SUMS'))) ok('T783 draft.6 present', false, t783);
else {
  ok('T783 draft.6 manifest verifies (the registry imports its validator)', run('sha256sum', ['-c', 'SHA256SUMS'], t783).code === 0);
  ok('T783 draft.6 check.mjs still passes', run(process.execPath, ['check.mjs'], t783).code === 0);
}
console.log(`${n} checks, ${fail} failed, ${skipped} skipped`);
process.exit(fail ? 1 : (skipped && !REQUIRE ? 2 : 0));
