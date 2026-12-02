// One actor of concurrency.mjs. Runs in its own process against the shared directory store.
//   node concurrency-child.mjs <dir> <actor> <rounds> [forever]
// Prints one JSON line per accepted mutation and one per refusal, so the parent can check every invariant from outside.
import {createDirStore} from './file-store.mjs';
import {mutate, ROLES} from './registry.mjs';

const [dir, actorArg, roundsArg, forever] = process.argv.slice(2);
const actor = Number(actorArg), rounds = Number(roundsArg), role = ROLES[actor % ROLES.length];
const store = createDirStore(dir, {keep: 1e9});
const out = o => process.stdout.write(JSON.stringify(o) + '\n');
const base = {role, provider: 'service:shared/box', endpointId: 'main', profile: {profile: 'provisional/cap/x', version: '1'}, authorityRef: null,
  routes: [{kind: 'lan', endpointId: 'main'}], selectedRoute: 0, secretRef: null, visibility: 'private'};
const conn = (id, label, r = role) => ({...base, id, label, role: r});
let n = 0;
const op = () => `act${actor}-op${String(++n).padStart(6, '0')}-${process.pid}`;
async function head(id) { const {state} = await store.read(); return state.connections[id] ? state.connections[id].head : 0; }
async function selRev() { const {state} = await store.read(); return state.selected[role] ? state.selected[role].revision : 0; }
async function run(command) {
  const id = op(); const r = await mutate(store, command, id, {attempts: 400, backoff});
  if (r.ok) out({kind: 'accepted', actor, operationId: id, op: command.op, registryRevision: r.receipt.registryRevision, receipt: r.receipt});
  else out({kind: 'refused', actor, operationId: id, op: command.op, code: r.errors[0].code});
  return r;
}
// A jittered backoff, injected by this host (the registry itself has no clock or randomness).
const backoff = i => new Promise(res => setTimeout(res, Math.random() * Math.min(60, 2 * (i + 1))));
const own = `conn:actor-${actor}`;
for (let i = 0; i < rounds || forever; i++) {
  await run({op: 'saveConnection', connection: conn(own, 'own ' + i), expectedRevision: await head(own)});
  await run({op: 'select', role, connection: [own, await head(own)], expectedRevision: await selRev()});
  // every actor also edits the one shared connection; some of these must lose, and must say so
  await run({op: 'saveConnection', connection: conn('conn:shared', 'shared ' + actor + '/' + i, 'data-feed'), expectedRevision: await head('conn:shared')});
}
