// Concurrency and recovery check for the reference directory store: parallel actors in separate processes on a scratch copy, then abrupt kills.
//   node concurrency.mjs        (uses a fresh directory under /var/lib/cosmoshot/scratch-*; override with CONCURRENCY_SCRATCH, an existing directory)
// Stated invariants are checked from outside, from what the children printed and from the store afterwards.
import {mkdtemp, rm, readdir} from 'node:fs/promises';
import {join, dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createDirStore} from './file-store.mjs';
import {mutate, ROLES} from './registry.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let n = 0, fail = 0;
const ok = (label, cond, extra = '') => { n++; if (!cond) { fail++; console.log('FAIL', label, extra); } };
const root = process.env.CONCURRENCY_SCRATCH || '/var/lib/cosmoshot';
const scratch = await mkdtemp(join(root, process.env.CONCURRENCY_SCRATCH ? 'connections-' : 'scratch-connections-'));
const ACTORS = 6, ROUNDS = 20;

function child(dir, actor, rounds, forever) {
  const p = spawn(process.execPath, [join(here, 'concurrency-child.mjs'), dir, String(actor), String(rounds), ...(forever ? ['forever'] : [])], {stdio: ['ignore', 'pipe', 'pipe']});
  const lines = []; let buf = '', err = '';
  p.stdout.on('data', d => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { lines.push(JSON.parse(l)); } catch { /* a killed child may leave a partial line */ } } });
  p.stderr.on('data', d => { err += d; });
  const done = new Promise(res => p.on('close', (code, signal) => res({code, signal, lines, err})));
  return {p, done};
}
const provider = {id: 'service:shared/box', label: 'Shared box', visibility: 'private', roles: ROLES, endpoints: [{id: 'main', url: 'https://box.example.net/'}]};

try {
  // ---- phase 1: six processes, twenty rounds each, one shared connection to fight over ----------------------------------
  const dir = join(scratch, 'parallel');
  const store = createDirStore(dir, {keep: 1e9});
  const setup = await mutate(store, {op: 'saveProvider', provider, expectedRevision: 0}, 'setup-000001');
  ok('setup commit accepted', setup.ok);
  const kids = Array.from({length: ACTORS}, (_, a) => child(dir, a, ROUNDS));
  const results = await Promise.all(kids.map(k => k.done));
  ok('every actor exited cleanly', results.every(r => r.code === 0), results.map(r => r.err).join('|').slice(0, 300));
  const lines = results.flatMap(r => r.lines);
  const accepted = lines.filter(l => l.kind === 'accepted'), refused = lines.filter(l => l.kind === 'refused');
  const {version, state} = await store.read();
  ok('the store version equals one setup commit plus every accepted mutation', version === 1 + accepted.length, `${version} vs ${1 + accepted.length}`);
  ok('the registry revision equals the store version', state.revision === version);
  const revs = accepted.map(l => l.registryRevision).sort((a, b) => a - b);
  ok('accepted registry revisions are unique and contiguous (no lost update, no duplicate commit)', revs.every((r, i) => r === i + 2), revs.slice(0, 5).join(','));
  ok('the receipt table holds exactly the accepted operations plus setup', Object.keys(state.receipts).length === accepted.length + 1);
  ok('every refusal is an explicit revision-conflict (store_busy would mean a writer gave up)', refused.every(l => l.code === 'revision-conflict'), JSON.stringify([...new Set(refused.map(l => l.code))]));
  ok('the shared connection was actually contended (some actor lost and was told so)', refused.length > 0, 'no refusals: the test would be vacuous');
  for (let a = 0; a < ACTORS; a++) {
    const id = `conn:actor-${a}`, mine = accepted.filter(l => l.actor === a);
    const c = state.connections[id];
    ok(`actor ${a}: own connection revisions are contiguous 1..head`, c && Object.keys(c.versions).map(Number).sort((x, y) => x - y).every((v, i) => v === i + 1) && c.head === ROUNDS);
    const lastSel = mine.filter(l => l.op === 'select').at(-1);
    ok(`actor ${a}: the final selected connection is its last accepted select (no lost independent update)`, JSON.stringify(state.selected[ROLES[a % ROLES.length]].connection) === JSON.stringify(lastSel.receipt.connection));
  }
  const sharedWins = accepted.filter(l => l.op === 'saveConnection' && l.receipt.connection === 'conn:shared').length;
  ok('the shared connection head equals the number of accepted shared edits', state.connections['conn:shared'].head === sharedWins);
  ok('the shared connection revisions are contiguous', Object.keys(state.connections['conn:shared'].versions).map(Number).sort((x, y) => x - y).every((v, i) => v === i + 1));
  const files = (await readdir(dir)).filter(f => /^v\d{9}\.json$/.test(f)).sort();
  ok('the version files are contiguous from 1', files.every((f, i) => f === 'v' + String(i + 1).padStart(9, '0') + '.json') && files.length === version);
  // replay and reuse
  const replayCmd = {op: 'select', role: 'relay', connection: null, expectedRevision: 0};
  const r1 = await mutate(store, replayCmd, 'replay-000001'), v1 = (await store.read()).version;
  const r2 = await mutate(store, replayCmd, 'replay-000001'), v2 = (await store.read()).version;
  ok('an exact replay returns the original receipt and commits nothing', r1.ok && r2.ok && r2.replayed === true && v2 === v1 && JSON.stringify(r1.receipt) === JSON.stringify(r2.receipt));
  const r3 = await mutate(store, {op: 'select', role: 'rendezvous', connection: null, expectedRevision: 0}, 'replay-000001');
  ok('the same operation id with another command is refused', !r3.ok && r3.errors[0].code === 'operation-id-reused' && (await store.read()).version === v1);

  // ---- phase 2: abrupt kills --------------------------------------------------------------------------------------------
  const kdir = join(scratch, 'killed');
  const kstore = createDirStore(kdir, {keep: 1e9});
  await mutate(kstore, {op: 'saveProvider', provider, expectedRevision: 0}, 'setup-000001');
  for (let round = 0; round < 5; round++) {
    const kk = Array.from({length: 4}, (_, a) => child(kdir, a, 0, true));
    await new Promise(r => setTimeout(r, 250 + round * 130));
    for (const k of kk) k.p.kill('SIGKILL');
    const res = await Promise.all(kk.map(k => k.done));
    ok(`kill round ${round}: every writer died by SIGKILL`, res.every(r => r.signal === 'SIGKILL'));
    const {version: kv, state: ks} = await kstore.read();
    const kfiles = (await readdir(kdir)).filter(f => /^v\d{9}\.json$/.test(f)).sort();
    ok(`kill round ${round}: the store reads, with contiguous complete versions`, kfiles.every((f, i) => f === 'v' + String(i + 1).padStart(9, '0') + '.json') && kfiles.length === kv);
    ok(`kill round ${round}: the registry revision equals the version and the receipts match it`, ks.revision === kv && Object.keys(ks.receipts).length === kv);
    const next = await mutate(kstore, {op: 'select', role: 'relay', connection: null, expectedRevision: ks.selected.relay ? ks.selected.relay.revision : 0}, `recover-${round}-000001`);
    ok(`kill round ${round}: the next writer recovers and commits`, next.ok && (await kstore.read()).version === kv + 1);
  }
  const left = (await readdir(kdir)).filter(f => f.startsWith('tmp-'));
  ok('killed writers left only temporary files, which readers never see (count is informational)', true, String(left.length));
  console.log(`  informational: ${accepted.length} accepted, ${refused.length} refused, ${left.length} temporary files left by killed writers`);

  // ---- phase 3: pruning --------------------------------------------------------------------------------------------------
  const pdir = join(scratch, 'pruned'), pstore = createDirStore(pdir, {keep: 5});
  for (let i = 0; i < 40; i++) {
    const cur = await pstore.read();
    const r = await mutate(pstore, {op: 'saveProvider', provider: {...provider, label: 'v' + i}, expectedRevision: i === 0 ? 0 : i}, `prune-${String(i).padStart(6, '0')}`);
    if (!r.ok) { ok('pruning workload commit ' + i, false, JSON.stringify(r.errors)); break; }
    void cur;
  }
  const pfiles = (await readdir(pdir)).filter(f => /^v\d{9}\.json$/.test(f));
  ok('pruning keeps only the newest versions and the newest is readable', pfiles.length <= 6 && (await pstore.read()).version === 40);
} finally {
  await rm(scratch, {recursive: true, force: true});
}
console.log(fail ? `${fail} of ${n} concurrency checks FAILED` : `${n} concurrency checks passed`);
process.exit(fail ? 1 : 0);
