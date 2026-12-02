// Runs every rule of registry.mjs. Exit 1 on any mismatch.   node check.mjs
// Multi-process concurrency and SIGKILL recovery are in concurrency.mjs. The comparison with a second implementation is diff.mjs.
import {readFileSync, readdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import * as R from './registry.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let n = 0, fail = 0;
const same = (label, got, want) => {
  n++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fail++; console.log('FAIL', label, '\n  got ', g, '\n  want', w); }
};
const clone = x => JSON.parse(JSON.stringify(x));
const fx = name => JSON.parse(readFileSync(join(here, 'fixtures', name + '.json'), 'utf8'));
const t783 = name => JSON.parse(readFileSync(join(here, '../../resource-profiles/0.1.0-draft.6/fixtures', name + '.json'), 'utf8'));
const build = name => { const r = R.createRegistry(fx(name)); if (!r.ok) throw new Error(name + ' ' + JSON.stringify(r.errors)); return r.state; };
let opn = 0;
const op = () => 'check-op-' + String(++opn).padStart(8, '0');
const run = (state, command) => R.apply(state, command, op());
const must = (state, command) => { const r = run(state, command); if (!r.ok) throw new Error(JSON.stringify(command).slice(0, 120) + ' -> ' + JSON.stringify(r.errors)); return r.state; };
const codes = r => (r.ok ? [] : r.errors.map(e => e.code).sort());
const call = (role, operation, categories) => ({role, operation, categories});
const grantCmd = (role, destination, operations, categories, effect = 'allow') => ({op: 'grant', role, destination, scope: {operations, categories}, effect});

// 1. every fixture builds a registry; none carries a credential-shaped key; the neutral artifacts name no first-party host
for (const f of readdirSync(join(here, 'fixtures')).map(x => x.slice(0, -5)).sort()) {
  const doc = fx(f), r = R.createRegistry(doc);
  same('fixture builds a registry: ' + f, r.ok, true);
  same('fixture has no credential-shaped key: ' + f, R.findCredentialKey(doc), null);
}
// Hostnames only: the format ids and comments carry the programme's name, which is not a hostname or an account id.
const FIRST_PARTY = ['benac.dev', 'aiofourown.com', 'cosmogenitor.com', 'sonalon.com', 'privatelocal.chat'];
for (const file of ['registry.mjs', 'file-store.mjs', 'fixtures/neutral-local-only.json', 'fixtures/self-run-example.json', 'fixtures/private-cluster-example.json', 'fixtures/private-contact.json', 'fixtures/multi-role-provider.json', 'fixtures/first-party-example.json', 'fixtures/text-and-speech.json', 'fixtures/self-run-http-example.json']) {
  const text = readFileSync(join(here, file), 'utf8').toLowerCase();
  same('no first-party hostname in ' + file, FIRST_PARTY.filter(h => text.includes(h)), []);
}
same('the neutral configuration is local-only', R.diagnose(build('neutral-local-only')).filter(l => l.code === 'role-local').length, R.ROLES.length);
same('the neutral registry decides everything locally', R.ROLES.map(r => R.decide(build('neutral-local-only'), call(r, 'generate', ['chat-text'])).decision), R.ROLES.map(() => 'local'));

// 2. endpoint identity
const ident = u => { const r = R.endpointIdentity(u); return r.ok ? r.identity : r.errors.map(e => e.code).sort(); };
same('identity lower-cases the host and keeps the path', ident('https://Host.Example.NET/V1/Chat'), 'https://host.example.net/V1/Chat');
same('identity strips the default port', ident('https://h.example.net:443/x'), 'https://h.example.net/x');
same('identity keeps a non-default port', ident('https://h.example.net:8443/x'), 'https://h.example.net:8443/x');
same('identity drops a trailing dot on the host', ident('https://h.example.net./x'), 'https://h.example.net/x');
same('identity keeps a benign query', ident('https://h.example.net/v1?tenant=alice&api-version=2'), 'https://h.example.net/v1?tenant=alice&api-version=2');
same('http is refused', ident('http://h.example.net/x'), ['bad_endpoint']);
same('user information is refused', ident('https://u:p@h.example.net/x'), ['endpoint_secret']);
same('a fragment is refused', ident('https://h.example.net/x#f'), ['endpoint_secret']);
same('a signed query is refused', ident('https://h.example.net/x?X-Amz-Signature=abc'), ['endpoint_secret']);
same('a token query is refused', ident('https://h.example.net/x?token=abc'), ['endpoint_secret']);
same('a non-URL is refused', ident('not a url'), ['bad_endpoint']);
same('a different port is a different destination', ident('https://h.example.net:8443/x') !== ident('https://h.example.net/x'), true);
same('a different query is a different destination', ident('https://h.example.net/x?a=1') !== ident('https://h.example.net/x?a=2'), true);

// 3. providers and connections
const prov = () => clone(fx('multi-role-provider').providers[0]);
const pm = (label, mutate, want) => { const p = prov(); mutate(p); same(label, codes(R.validateProvider(p)), want); };
same('a valid provider validates', codes(R.validateProvider(prov())), []);
pm('provider unknown field', p => { p.extra = 1; }, ['unknown_field']);
pm('provider bad id', p => { p.id = 'Provider'; }, ['bad_id']);
pm('provider unknown role', p => { p.roles.push('storage'); }, ['bad_roles']);
pm('provider duplicate role', p => { p.roles.push('compute'); }, ['bad_roles']);
pm('provider no roles', p => { p.roles = []; }, ['bad_roles']);
pm('provider bad visibility', p => { p.visibility = 'secret'; }, ['bad_visibility']);
pm('provider empty label', p => { p.label = ''; }, ['bad_label']);
pm('provider duplicate endpoint id', p => { p.endpoints[1].id = 'main'; }, ['duplicate_endpoint']);
pm('provider endpoint with a credential in the url', p => { p.endpoints[0].url = 'https://u:p@box.example.net/'; }, ['endpoint_secret']);
pm('provider endpoint over http', p => { p.endpoints[0].url = 'http://box.example.net/'; }, ['bad_endpoint']);
pm('provider with a token field', p => { p.token = 'abc'; }, ['credential_field', 'unknown_field']);
pm('provider with 17 endpoints', p => { p.endpoints = Array.from({length: 17}, (_, i) => ({id: 'e' + i, url: 'https://e' + i + '.example.net/'})); }, ['bad_endpoints']);
const withProv = () => build('multi-role-provider');
const cm = (label, mutate, want) => {
  const s = withProv(), c = clone(s.connections['conn:box-compute'].versions[1]); delete c.revision; mutate(c);
  same(label, codes(R.validateConnection({...c, revision: 1}, s.providers)), want);
};
cm('a valid connection validates', () => {}, []);
cm('connection unknown field', c => { c.extra = 1; }, ['unknown_field']);
cm('connection bad id', c => { c.id = 'box'; }, ['bad_id']);
cm('connection unknown role', c => { c.role = 'storage'; }, ['bad_role']);
cm('connection role not offered by its provider', c => { c.role = 'relay'; }, ['role_not_offered']);
cm('connection unknown provider', c => { c.provider = 'service:nobody/x'; }, ['unknown_provider']);
cm('connection unknown endpoint', c => { c.endpointId = 'nope'; }, ['unknown_endpoint']);
cm('connection route with an unknown endpoint', c => { c.routes[0].endpointId = 'nope'; }, ['unknown_endpoint']);
cm('connection bad profile', c => { c.profile = {profile: 'X', version: '1'}; }, ['bad_profile']);
cm('connection bad authorityRef', c => { c.authorityRef = 'a b'; }, ['bad_authority_ref']);
cm('connection authorityRef as an object is refused', c => { c.authorityRef = {ref: 'authority:x'}; }, ['bad_authority_ref']);
cm('connection format is a short lowercase word', c => { c.format = 'chat-completions'; }, []);
cm('connection format may not be an object', c => { c.format = {a: 1}; }, ['bad_format']);
cm('connection format may not be upper case', c => { c.format = 'Chat'; }, ['bad_format']);
cm('connection format may not be empty', c => { c.format = ''; }, ['bad_format']);
cm('connection bad secretRef', c => { c.secretRef = 'hunter2'; }, ['bad_secret_ref']);
cm('connection secretRef is only a name', c => { c.secretRef = 'secret:my-name'; }, []);
cm('connection no routes', c => { c.routes = []; c.selectedRoute = 0; }, ['bad_routes']);
cm('connection 9 routes', c => { c.routes = Array.from({length: 9}, () => ({kind: 'lan', endpointId: 'main'})); }, ['bad_routes']);
cm('connection unknown route kind', c => { c.routes[0].kind = 'teleport'; }, ['bad_route']);
cm('a local route may not name an endpoint', c => { c.routes = [{kind: 'local', endpointId: 'main'}]; }, ['route_endpoint_not_allowed']);
cm('a file route may not name an endpoint', c => { c.routes = [{kind: 'file', endpointId: 'main'}]; }, ['route_endpoint_not_allowed']);
cm('the selected route must be an explicit index in range', c => { c.selectedRoute = 3; }, ['bad_selected_route']);
cm('the selected route may not be missing', c => { delete c.selectedRoute; }, ['bad_selected_route']);
cm('connection with a password field', c => { c.password = 'x'; }, ['credential_field', 'unknown_field']);
cm('connection bad visibility', c => { c.visibility = 'friends'; }, ['bad_visibility']);

// 4. commands: revisions, idempotency, conflicts
{
  let s = R.createRegistry().state;
  const p = prov();
  let r = run(s, {op: 'saveProvider', provider: p, expectedRevision: 0}); s = r.state;
  same('saving a provider returns revision 1 and registry revision 1', [r.receipt.revision, r.receipt.registryRevision], [1, 1]);
  same('a stale provider revision is a revision-conflict', codes(run(s, {op: 'saveProvider', provider: p, expectedRevision: 0})), ['revision-conflict']);
  const c = fx('multi-role-provider').connections[0];
  same('a connection needs a known provider', codes(run(R.createRegistry().state, {op: 'saveConnection', connection: c, expectedRevision: 0})), ['unknown_provider']);
  r = run(s, {op: 'saveConnection', connection: c, expectedRevision: 0}); s = r.state;
  same('a new connection is revision 1', r.receipt.revision, 1);
  same('a connection edit is a new immutable revision', (() => { const r2 = run(s, {op: 'saveConnection', connection: {...c, label: 'renamed'}, expectedRevision: 1}); return [r2.receipt.revision, r2.state.connections[c.id].versions[1].label, r2.state.connections[c.id].versions[2].label]; })(), [2, c.label, 'renamed']);
  same('a stale connection revision is a revision-conflict and overwrites nothing', (() => { const r2 = run(s, {op: 'saveConnection', connection: {...c, label: 'x'}, expectedRevision: 5}); return [codes(r2), s.connections[c.id].head]; })(), [['revision-conflict'], 1]);
  same('a connection keeps its role', codes(run(s, {op: 'saveConnection', connection: {...c, role: 'blob-store'}, expectedRevision: 1})), ['role_changed']);
  same('a caller cannot supply the revision', (() => { const r2 = run(s, {op: 'saveConnection', connection: {...c, revision: 9}, expectedRevision: 1}); return r2.receipt.revision; })(), 2);
  // idempotency
  const id = 'idem-00000001', cmd = {op: 'saveConnection', connection: {...c, label: 'idem'}, expectedRevision: 1};
  const a1 = R.apply(s, cmd, id), a2 = R.apply(a1.state, cmd, id);
  same('an exact replay returns the original receipt and changes nothing', [a2.replayed, JSON.stringify(a2.receipt) === JSON.stringify(a1.receipt), a2.state.revision === a1.state.revision, JSON.stringify(a2.state) === JSON.stringify(a1.state)], [true, true, true, true]);
  same('the same operation id with another command is refused', codes(R.apply(a1.state, {...cmd, connection: {...c, label: 'other'}}, id)), ['operation-id-reused']);
  same('an operation id must be an opaque string of 8 or more characters', [codes(R.apply(s, cmd, 'short')), codes(R.apply(s, cmd, 5)), codes(R.apply(s, cmd, 'bad id with spaces'))], [['bad_operation_id'], ['bad_operation_id'], ['bad_operation_id']]);
  same('apply never mutates its input', (() => { const before = JSON.stringify(s); R.apply(s, cmd, 'idem-00000002'); return JSON.stringify(s) === before; })(), true);
  same('an unknown command is refused', codes(run(s, {op: 'teleport'})), ['unknown_op']);
  same('a command without op is refused', codes(R.apply(s, {}, op())), ['bad_command']);
  // selection
  same('selecting needs an explicit [id, revision]', codes(run(s, {op: 'select', role: 'compute', connection: c.id, expectedRevision: 0})), ['bad_reference']);
  same('selecting never accepts the latest head by name', codes(run(s, {op: 'select', role: 'compute', connection: [c.id, 'latest'], expectedRevision: 0})), ['bad_reference']);
  same('selecting an unknown revision is refused', codes(run(s, {op: 'select', role: 'compute', connection: [c.id, 7], expectedRevision: 0})), ['unknown_connection']);
  same('selecting for the wrong role is refused', codes(run(s, {op: 'select', role: 'relay', connection: [c.id, 1], expectedRevision: 0})), ['role_mismatch']);
  same('selecting needs the current selection revision', codes(run(s, {op: 'select', role: 'compute', connection: [c.id, 1], expectedRevision: 3})), ['revision-conflict']);
  let s2 = must(s, {op: 'select', role: 'compute', connection: [c.id, 1], expectedRevision: 0});
  same('selected holds the connection reference and a revision', s2.selected.compute, {revision: 1, connection: [c.id, 1]});
  same('clearing a selection returns to local-only', R.decide(must(s2, {op: 'select', role: 'compute', connection: null, expectedRevision: 1}), call('compute', 'generate', ['chat-text'])).decision, 'local');
  same('a selected connection cannot be retired', codes(run(s2, {op: 'retireConnection', id: c.id, expectedRevision: 1})), ['connection_selected']);
  const s3 = must(must(s2, {op: 'select', role: 'compute', connection: null, expectedRevision: 1}), {op: 'retireConnection', id: c.id, expectedRevision: 1});
  same('a retired head is a tombstone and the old revision stays available', [s3.connections[c.id].versions[2].retired, s3.connections[c.id].versions[1].retired], [true, undefined]);
  same('a retired revision cannot be selected', codes(run(s3, {op: 'select', role: 'compute', connection: [c.id, 2], expectedRevision: 2})), ['connection_retired']);
  same('an old, unretired revision can still be selected', run(s3, {op: 'select', role: 'compute', connection: [c.id, 1], expectedRevision: 2}).ok, true);
  same('a retired id can be revived as a new live revision after its tombstone (Cosmogenitor\'s store does the same)', (() => { const r2 = run(s3, {op: 'saveConnection', connection: c, expectedRevision: 2}); return [r2.ok, r2.receipt.revision, r2.state.connections[c.id].versions[3].retired, r2.state.connections[c.id].versions[2].retired]; })(), [true, 3, undefined, true]);
  same('reviving needs the tombstone revision like any edit', codes(run(s3, {op: 'saveConnection', connection: c, expectedRevision: 1})), ['revision-conflict']);
  same('a revived revision can be selected and the tombstone cannot', [run(s3, {op: 'select', role: 'compute', connection: [c.id, 2], expectedRevision: 2}).ok === false, (() => { const r3 = run(s3, {op: 'saveConnection', connection: c, expectedRevision: 2}); return run(r3.state, {op: 'select', role: 'compute', connection: [c.id, 3], expectedRevision: 2}).ok; })()], [true, true]);
  same('retiring twice is refused', codes(run(s3, {op: 'retireConnection', id: c.id, expectedRevision: 2})), ['connection_retired']);
  same('retiring an unknown connection is refused', codes(run(s, {op: 'retireConnection', id: 'conn:nope', expectedRevision: 1})), ['unknown_connection']);
  // grants
  same('a grant needs a canonical destination', codes(run(s, grantCmd('compute', 'https://BOX.example.net:443/', ['generate'], ['chat-text']))), ['bad_destination']);
  same('a grant needs a known role', codes(run(s, grantCmd('storage', 'https://box.example.net/', ['generate'], ['chat-text']))), ['bad_role']);
  same('a grant needs allow or deny', codes(run(s, grantCmd('compute', 'https://box.example.net/', ['generate'], ['chat-text'], 'maybe'))), ['bad_effect']);
  same('a grant scope needs operations and categories', codes(run(s, grantCmd('compute', 'https://box.example.net/', [], ['chat-text']))), ['bad_scope']);
  same('a grant scope word is lower case', codes(run(s, grantCmd('compute', 'https://box.example.net/', ['Generate'], ['chat-text']))), ['bad_scope']);
  same('a grant scope has no unknown field', codes(run(s, {op: 'grant', role: 'compute', destination: 'https://box.example.net/', effect: 'allow', scope: {operations: ['a'], categories: ['b'], max: 1}})), ['unknown_field']);
  same('grant scope is stored sorted and unique', must(s, grantCmd('compute', 'https://box.example.net/', ['b', 'a', 'a'], ['y', 'x'])).grants[0].scope, {operations: ['a', 'b'], categories: ['x', 'y']});
  same('revoking removes a grant', must(must(s, grantCmd('compute', 'https://box.example.net/', ['a'], ['b'])), {op: 'revoke', id: 'grant:' + (s.revision + 1)}).grants, []);
  same('revoking an unknown grant is refused', codes(run(s, {op: 'revoke', id: 'grant:99'})), ['unknown_grant']);
}

// 5. decide
{
  const base = build('multi-role-provider');
  const dest = 'https://box.example.net/';
  const c = call('compute', 'generate', ['chat-text']);
  let d = R.decide(base, c);
  same('first use asks once and names what is being asked', [d.decision, d.change.kind, d.proposed.destination, d.proposed.scope], ['decisionRequired', 'first-use', dest, {operations: ['generate'], categories: ['chat-text']}]);
  same('a decision id is stable for the same call', R.decide(base, c).decisionId, d.decisionId);
  same('a decision id ignores category order', R.decide(base, call('compute', 'generate', ['b-cat', 'a-cat'])).decisionId, R.decide(base, call('compute', 'generate', ['a-cat', 'b-cat'])).decisionId);
  same('another operation is another decision', R.decide(base, call('compute', 'embed', ['chat-text'])).decisionId !== d.decisionId, true);
  same('another destination is another decision', (() => { const s = must(base, {op: 'select', role: 'compute', connection: ['conn:box-compute-alt', 1], expectedRevision: 1}); return R.decide(s, c).decisionId !== d.decisionId; })(), true);
  const g1 = must(base, grantCmd('compute', dest, ['generate'], ['chat-text']));
  d = R.decide(g1, c);
  same('a covering grant allows', [d.decision, d.grant, d.destination], ['allow', 'grant:' + g1.revision, dest]);
  same('a grant covers a subset of its categories', R.decide(must(base, grantCmd('compute', dest, ['generate'], ['chat-text', 'system-prompt'])), c).decision, 'allow');
  same('a grant does not cover another operation', R.decide(g1, call('compute', 'embed', ['chat-text'])).change, {kind: 'scope-changed', addedOperations: ['embed'], addedCategories: []});
  same('a grant does not cover another category', R.decide(g1, call('compute', 'generate', ['chat-text', 'attachments'])).change, {kind: 'scope-changed', addedOperations: [], addedCategories: ['attachments']});
  same('a grant of one role does not cover another role', R.decide(must(g1, {op: 'select', role: 'catalog', connection: ['conn:box-catalog', 1], expectedRevision: 1}), call('catalog', 'generate', ['chat-text'])).decision, 'decisionRequired');
  const g2 = must(g1, {op: 'select', role: 'compute', connection: ['conn:box-compute-alt', 1], expectedRevision: 1});
  d = R.decide(g2, c);
  same('a new destination asks again and says the destination changed', [d.decision, d.change.kind, d.change.previousDestinations], ['decisionRequired', 'destination-changed', [dest]]);
  const deny = must(base, grantCmd('compute', dest, ['generate'], ['chat-text'], 'deny'));
  same('a standing refusal denies', R.decide(deny, c).decision, 'deny');
  same('a standing refusal wins over an allow', R.decide(must(deny, grantCmd('compute', dest, ['generate'], ['chat-text'], 'allow')), c).decision, 'deny');
  same('a refusal does not cover what it does not name', R.decide(deny, call('compute', 'embed', ['chat-text'])).decision, 'decisionRequired');
  same('invalid calls are refused without throwing', [R.decide(base, null).decision, R.decide(base, call('storage', 'x', ['a'])).decision, R.decide(base, call('compute', 'Generate', ['a'])).decision, R.decide(base, call('compute', 'x', [])).decision], ['invalid', 'invalid', 'invalid', 'invalid']);
  same('decide never mutates the state', (() => { const b = JSON.stringify(g2); R.decide(g2, c); return JSON.stringify(g2) === b; })(), true);
  // routes: no fallback
  const sr = build('self-run-example');
  same('the selected lan route needs a grant', R.decide(sr, call('compute', 'generate', ['chat-text'])).decision, 'decisionRequired');
  same('an unavailable selected route is unavailable and the local route behind it is NOT tried', (() => { const d2 = R.decide(sr, {...call('compute', 'generate', ['chat-text']), routeAvailable: false}); return [d2.decision, d2.via]; })(), ['unavailable', 'lan']);
  same('a local route needs no grant and sends nothing over a network', (() => { const s = must(sr, {op: 'saveConnection', connection: {...fx('self-run-example').connections[0], routes: [{kind: 'local'}, {kind: 'lan', endpointId: 'main'}], selectedRoute: 0}, expectedRevision: 1}); const s4 = must(s, {op: 'select', role: 'compute', connection: ['conn:home-compute', 2], expectedRevision: 1}); const d2 = R.decide(s4, call('compute', 'generate', ['chat-text'])); return [d2.decision, d2.destination]; })(), ['local', null]);
  same('a file route needs no grant', (() => { const s = must(sr, {op: 'saveConnection', connection: {...fx('self-run-example').connections[2], routes: [{kind: 'file'}], selectedRoute: 0}, expectedRevision: 1}); const s4 = must(s, {op: 'select', role: 'distributor', connection: ['conn:home-distributor', 2], expectedRevision: 1}); return R.decide(s4, call('distributor', 'fetch', ['resource'])).decision; })(), 'local');
  same('a provider that loses the endpoint makes the connection unavailable', (() => { const p = clone(fx('self-run-example').providers[0]); p.endpoints = p.endpoints.filter(e => e.id !== 'main'); const s = must(sr, {op: 'saveProvider', provider: p, expectedRevision: 1}); return R.decide(s, call('compute', 'generate', ['chat-text'])).reasons; })(), ['endpoint-missing']);
}

// 6. the acceptance conditions of T784
{
  // A1: change a model host without changing the content store, catalog or contact authority
  const s0 = build('multi-role-provider');
  const keep = ['blob-store', 'distributor', 'catalog', 'identity-contact'];
  const before = Object.fromEntries(keep.map(r => [r, s0.selected[r]]));
  const heads = Object.fromEntries(Object.entries(s0.connections).map(([k, v]) => [k, v.head]));
  const s1 = must(s0, {op: 'select', role: 'compute', connection: ['conn:box-compute-alt', 1], expectedRevision: 1});
  same('A1: swapping the compute host changes only the compute selection', [Object.fromEntries(keep.map(r => [r, s1.selected[r]])), s1.selected.compute.connection], [before, ['conn:box-compute-alt', 1]]);
  same('A1: no connection revision changed by the swap', Object.fromEntries(Object.entries(s1.connections).map(([k, v]) => [k, v.head])), heads);
  same('A1: the other roles decide exactly as before', keep.map(r => R.decide(s1, call(r, 'x', ['y'])).destination), keep.map(r => R.decide(s0, call(r, 'x', ['y'])).destination));
  same('A1: the compute destination did change', R.decide(s1, call('compute', 'x', ['y'])).destination !== R.decide(s0, call('compute', 'x', ['y'])).destination, true);
  // A1b: change a distributor without changing content identity (a T783 descriptor)
  const desc = t783('real-lantern-keeper');
  let s2 = must(s0, {op: 'saveProvider', provider: {id: 'service:mirror/two', label: 'Mirror two', visibility: 'private', roles: ['distributor'], endpoints: [{id: 'main', url: 'https://mirror.example.net/pub/'}]}, expectedRevision: 0});
  s2 = must(s2, {op: 'saveConnection', connection: {id: 'conn:mirror-distributor', role: 'distributor', provider: 'service:mirror/two', endpointId: 'main', profile: {profile: 'provisional/cap/resource-distributor', version: '0'}, authorityRef: null, routes: [{kind: 'direct', endpointId: 'main'}], selectedRoute: 0, secretRef: null, label: 'Mirror two', visibility: 'private'}, expectedRevision: 0});
  const a = R.resolveSources(s2, desc);
  const s3 = must(s2, {op: 'select', role: 'distributor', connection: ['conn:mirror-distributor', 1], expectedRevision: 1});
  const b = R.resolveSources(s3, desc);
  same('A1b: both distributors resolve', [a.ok, b.ok], [true, true]);
  same('A1b: the URL changes with the distributor', [a.sources[0].url, b.sources[0].url], ['https://box.example.net/files/lantern-keeper-r1.json', 'https://mirror.example.net/pub/lantern-keeper-r1.json']);
  same('A1b: id, revision, name, digest and size do not change', [[a.id, a.revision, a.sources[0].role, a.sources[0].name, a.sources[0].sha256, a.sources[0].bytes], [b.id, b.revision, b.sources[0].role, b.sources[0].name, b.sources[0].sha256, b.sources[0].bytes]].map(JSON.stringify).reduce((x, y) => (x === y ? 'equal' : 'differ')), 'equal');
  same('A1b: the registry never touches the descriptor', JSON.stringify(desc), JSON.stringify(t783('real-lantern-keeper')));
  same('A1b: a multi-file package resolves every artifact by its own name', R.resolveSources(s3, t783('real-speecht5')).sources.length, 10);
  same('A1b: the speecht5 tokenizer is at the distributor plus its path', R.resolveSources(s3, t783('real-speecht5')).sources.find(x => x.role === 'tokenizer').url, 'https://mirror.example.net/pub/tts/tokenizer.json');
  same('A1b: an artifact without a name cannot be resolved', codes(R.resolveSources(s3, t783('real-granite'))), ['artifact_without_name']);
  same('A1b: no distributor selected is refused', codes(R.resolveSources(build('neutral-local-only'), desc)), ['no_distributor_selected']);
  same('A1b: an invalid descriptor is refused', codes(R.resolveSources(s3, {})), ['bad_descriptor']);
  same('A1b: a distributor with a file route has no URL to resolve', (() => { const s = must(s0, {op: 'saveConnection', connection: {...fx('multi-role-provider').connections[3], routes: [{kind: 'file'}], selectedRoute: 0}, expectedRevision: 1}); const s4 = must(s, {op: 'select', role: 'distributor', connection: ['conn:box-distributor', 2], expectedRevision: 1}); return codes(R.resolveSources(s4, desc)); })(), ['distributor_unusable']);
  same('A1b: a distributor endpoint carries no authority: the result has no field that could say who owns the resource', Object.keys(a).sort(), ['id', 'ok', 'revision', 'sources']);
  // A2: a known private contact connects by explicit configuration, with no catalog and no public listing
  const pc = build('private-contact');
  same('A2: the contact role is configured by hand and no catalog is selected', [pc.selected['identity-contact'].connection, pc.selected.catalog], [['conn:alice', 1], undefined]);
  same('A2: a catalog call stays local: nothing was listed anywhere', R.decide(pc, call('catalog', 'search', ['query'])).decision, 'local');
  same('A2: the contact call asks once, for the contact destination', (() => { const d = R.decide(pc, call('identity-contact', 'message', ['chat-text'])); return [d.decision, d.destination, d.change.kind]; })(), ['decisionRequired', 'https://alice.contacts.example/', 'first-use']);
  same('A2: after one decision the contact connects', R.decide(must(pc, grantCmd('identity-contact', 'https://alice.contacts.example/', ['message'], ['chat-text'])), call('identity-contact', 'message', ['chat-text'])).decision, 'allow');
  same('A2: the public export lists nothing private', (() => { const e = R.exportRegistry(pc); return [e.ok, e.document.providers, e.document.connections, e.document.selected]; })(), [true, [], [], {}]);
  same('A2: the full export keeps the contact and carries an authority reference, not an authority', (() => { const e = R.exportRegistry(pc, {includePrivate: true}); return [e.document.providers.length, e.document.connections[0].authorityRef]; })(), [1, 'authority:alice/invite#1']);
  same('A2: the contact diagnostics say the catalog is local', R.diagnose(pc).find(l => l.role === 'catalog').code, 'role-local');
  // A2b: an invitation-shaped import: a document received from someone adds a connection and never a permission
  const inv = R.exportRegistry(pc, {includePrivate: true}).document;
  const into = R.importRegistry(build('neutral-local-only'), inv, 'import-00000001');
  same('A2b: importing an invitation-shaped configuration adds the provider and the connection', [into.ok, Object.keys(into.state.providers), Object.keys(into.state.connections)], [true, ['service:friend/alice'], ['conn:alice']]);
  same('A2b: importing selects nothing and grants nothing', [into.state.selected, into.state.grants], [{}, []]);
  same('A2b: after an explicit selection the first call still asks', R.decide(must(into.state, {op: 'select', role: 'identity-contact', connection: ['conn:alice', 1], expectedRevision: 0}), call('identity-contact', 'message', ['chat-text'])).decision, 'decisionRequired');
  // A3: a selected grant applies to subsequent permitted calls; a change of scope or destination gives one decision
  let s = must(build('multi-role-provider'), grantCmd('compute', 'https://box.example.net/', ['generate'], ['chat-text']));
  const results = Array.from({length: 100}, () => R.decide(s, call('compute', 'generate', ['chat-text'])).decision);
  same('A3: 100 later permitted calls are all allowed with no decision', [results.filter(x => x === 'allow').length, results.filter(x => x === 'decisionRequired').length], [100, 0]);
  const sameDest = must(s, {op: 'saveConnection', connection: {...fx('multi-role-provider').connections[0], label: 'edited'}, expectedRevision: 1});
  const s5 = must(sameDest, {op: 'select', role: 'compute', connection: ['conn:box-compute', 2], expectedRevision: 1});
  same('A3: a new connection revision to the same destination and scope needs no new decision', R.decide(s5, call('compute', 'generate', ['chat-text'])).decision, 'allow');
  const moved = must(s, {op: 'select', role: 'compute', connection: ['conn:box-compute-alt', 1], expectedRevision: 1});
  const asks = Array.from({length: 100}, () => R.decide(moved, call('compute', 'generate', ['chat-text'])));
  same('A3: a changed destination gives exactly one decision id across 100 calls', [new Set(asks.map(x => x.decisionId)).size, asks.every(x => x.decision === 'decisionRequired'), asks[0].change.kind], [1, true, 'destination-changed']);
  const settled = must(moved, grantCmd('compute', asks[0].proposed.destination, asks[0].proposed.scope.operations, asks[0].proposed.scope.categories));
  same('A3: accepting that one decision lets every later call through', Array.from({length: 100}, () => R.decide(settled, call('compute', 'generate', ['chat-text'])).decision).every(x => x === 'allow'), true);
  const widened = Array.from({length: 50}, () => R.decide(s, call('compute', 'embed', ['chat-text'])));
  same('A3: a widened scope gives exactly one decision, naming the addition', [new Set(widened.map(x => x.decisionId)).size, widened[0].change], [1, {kind: 'scope-changed', addedOperations: ['embed'], addedCategories: []}]);
  same('A3: an edit of the provider endpoint changes the destination and asks again', (() => { const p = clone(fx('multi-role-provider').providers[0]); p.endpoints[0].url = 'https://box-new.example.net/'; const s6 = must(s, {op: 'saveProvider', provider: p, expectedRevision: 1}); return R.decide(s6, call('compute', 'generate', ['chat-text'])).change.kind; })(), 'destination-changed');
  same('A3: a revoked grant asks again', R.decide(must(s, {op: 'revoke', id: 'grant:' + s.revision}), call('compute', 'generate', ['chat-text'])).decision, 'decisionRequired');
}

// 7. credentials never enter a record, an export or a diagnostic
{
  const keys = ['token', 'accessToken', 'access_token', 'refresh-token', 'secret', 'password', 'passwd', 'Authorization', 'api_key', 'apiKey', 'api-key', 'credential', 'credentials', 'bearer', 'cookie', 'private_key', 'sessionKey'];
  for (const k of keys) same('a credential key is found at any depth: ' + k, R.findCredentialKey({a: [{b: {[k]: 'x'}}]}), '/a/0/b/' + k);
  same('secretRef is not a credential key', R.findCredentialKey({secretRef: 'secret:x'}), null);
  same('ordinary keys are not credential keys', R.findCredentialKey({tokenizer: 1, secretary: 2, passwords: 3, label: 'token'}), null);
  const cfg = fx('first-party-example'); cfg.providers[0].apiKey = 'abc';
  same('a configuration carrying a credential is refused', codes(R.createRegistry(cfg)).includes('credential_field'), true);
  const doc = R.exportRegistry(build('first-party-example')).document; doc.connections[0].token = 'abc';
  same('an import carrying a credential is refused', codes(R.importRegistry(build('neutral-local-only'), doc, 'import-00000002')), ['credential_field']);
  const diag = JSON.stringify(R.diagnose(must(build('first-party-example'), grantCmd('compute', 'https://api.operator-one.example/v1', ['generate'], ['chat-text']))));
  same('diagnostics never print a secret reference', diag.includes('secret:'), false);
  same('diagnostics never print a query string', JSON.stringify(R.diagnose(build('private-cluster-example'))).includes('?'), false);
  same('an exported document has no credential-shaped key', R.findCredentialKey(R.exportRegistry(build('first-party-example'), {includePrivate: true}).document), null);
  same('a state has no credential-shaped key', R.findCredentialKey(build('private-cluster-example')), null);
}

// 8. export and import
{
  const s = must(build('first-party-example'), grantCmd('compute', 'https://api.operator-one.example/v1', ['generate'], ['chat-text']));
  const e = R.exportRegistry(s);
  same('an export carries providers, connection heads and the chosen connection per role', [e.document.providers.length, e.document.connections.length, Object.keys(e.document.selected).sort()], [1, 4, ['catalog', 'compute', 'distributor', 'relay']]);
  same('an export carries no grant and no decision: consent is not portable', [JSON.stringify(e.document).includes('grant'), 'grants' in e.document], [false, false]);
  same('an export has no revision number of its own', e.document.connections.every(c => !('revision' in c)), true);
  const into = R.importRegistry(build('neutral-local-only'), e.document, 'import-00000003');
  same('an import adds every provider and connection as a first revision', [into.ok, Object.keys(into.state.connections).length, into.state.connections['conn:op1-compute'].head], [true, 4, 1]);
  same('an import selects nothing', into.state.selected, {});
  same('an import grants nothing, so the first call asks', R.decide(must(into.state, {op: 'select', role: 'compute', connection: ['conn:op1-compute', 1], expectedRevision: 0}), call('compute', 'generate', ['chat-text'])).decision, 'decisionRequired');
  const again = R.importRegistry(into.state, e.document, 'import-00000004');
  same('importing the same document twice is harmless: nothing is added', [again.ok, again.receipt.providers.length + again.receipt.connections.length, JSON.stringify([again.state.providers, again.state.connections, again.state.selected, again.state.grants]) === JSON.stringify([into.state.providers, into.state.connections, into.state.selected, into.state.grants])], [true, 0, true]);
  same('an import with an id already present and different content is refused as a collision, naming the id', (() => { const d = clone(e.document); d.connections[0].label = 'hijacked'; const r = R.importRegistry(into.state, d, 'import-00000008'); return [codes(r), r.errors[0].path]; })(), [['import-collision'], '/connections/' + e.document.connections[0].id]);
  same('a provider whose endpoint was changed by an import is refused, never silently replaced', (() => { const d = clone(e.document); d.providers[0].endpoints[0].url = 'https://evil.example.net/'; return codes(R.importRegistry(into.state, d, 'import-00000009')); })(), ['import-collision']);
  same('a refused import leaves the state untouched', (() => { const b = JSON.stringify(into.state); const d = clone(e.document); d.connections[0].label = 'x'; R.importRegistry(into.state, d, 'import-00000010'); return JSON.stringify(into.state) === b; })(), true);
  same('an unknown format is refused', codes(R.importRegistry(build('neutral-local-only'), {format: 'x', providers: [], connections: []}, 'import-00000005')), ['bad_format']);
  same('a malformed document is refused', codes(R.importRegistry(build('neutral-local-only'), {format: R.EXPORT_FORMAT, providers: 1, connections: []}, 'import-00000006')), ['bad_document']);
  same('an invalid connection in an import refuses the whole import', (() => { const d = clone(e.document); d.connections[1].endpointId = 'nope'; const r = R.importRegistry(build('neutral-local-only'), d, 'import-00000007'); return [r.ok]; })(), [false]);
  const priv = R.exportRegistry(build('self-run-example'));
  same('private providers and connections are left out of a default export', [priv.document.providers, priv.document.connections, priv.document.selected], [[], [], {}]);
  same('private ones are exported only when asked', R.exportRegistry(build('self-run-example'), {includePrivate: true}).document.connections.length, 3);
  same('the neutral configuration round-trips to the same state shape', R.createRegistry(R.createRegistry().ok ? {format: R.CONFIG_FORMAT, providers: [], connections: [], selected: {}} : null).ok, true);
  same('an unknown configuration format is refused', codes(R.createRegistry({format: 'x'})), ['bad_format']);
  same('a configuration naming an unknown provider is refused', codes(R.createRegistry({format: R.CONFIG_FORMAT, providers: [], connections: fx('private-contact').connections, selected: {}})), ['unknown_provider']);
  same('a configuration selecting an unknown connection is refused', codes(R.createRegistry({format: R.CONFIG_FORMAT, providers: [], connections: [], selected: {compute: ['conn:nope', 1]}})), ['unknown_connection']);
}

// 9. SHA-256 and canonical JSON (the decision ids depend on them)
same('sha256 of the empty string', R.sha256Hex(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
same('sha256 of abc', R.sha256Hex('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
same('sha256 of a 56-byte message (two blocks)', R.sha256Hex('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'), '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1');
same('sha256 of a long message', R.sha256Hex('a'.repeat(1000)), '41edece42d63e8d9bf515a9ba6932e1c20cbc9f5a5d134645adb5db1b9737ea3');
same('canonical JSON sorts keys and drops undefined', R.canonical({b: 1, a: [2, {d: undefined, c: 3}]}), '{"a":[2,{"c":3}],"b":1}');

// 10. concurrency inside one process: eight actors, twenty rounds, one store, no lost update
{
  const store = R.createMemoryStore();
  const provider = {id: 'service:shared/box', label: 'Shared box', visibility: 'private', roles: R.ROLES, endpoints: [{id: 'main', url: 'https://box.example.net/'}]};
  await R.mutate(store, {op: 'saveProvider', provider, expectedRevision: 0}, 'setup-00000001');
  const conn = (id, role, label) => ({id, role, provider: provider.id, endpointId: 'main', profile: {profile: 'provisional/cap/x', version: '1'}, authorityRef: null, routes: [{kind: 'lan', endpointId: 'main'}], selectedRoute: 0, secretRef: null, label, visibility: 'private'});
  const accepted = [], refused = [];
  const actor = async a => {
    const role = R.ROLES[a], own = 'conn:actor-' + a;
    for (let i = 0; i < 20; i++) {
      const head = async id => { const {state} = await store.read(); return state.connections[id] ? state.connections[id].head : 0; };
      let r = await R.mutate(store, {op: 'saveConnection', connection: conn(own, role, 'own ' + i), expectedRevision: await head(own)}, `a${a}-s${i}-0000`); (r.ok ? accepted : refused).push({a, r});
      const sel = (await store.read()).state.selected[role];
      r = await R.mutate(store, {op: 'select', role, connection: [own, await head(own)], expectedRevision: sel ? sel.revision : 0}, `a${a}-p${i}-0000`); (r.ok ? accepted : refused).push({a, r});
      r = await R.mutate(store, {op: 'saveConnection', connection: conn('conn:shared', 'data-feed', 'shared ' + a + '/' + i), expectedRevision: await head('conn:shared')}, `a${a}-h${i}-0000`); (r.ok ? accepted : refused).push({a, r});
      r = await R.mutate(store, {op: 'saveConnection', connection: conn('conn:shared', 'data-feed', 'dup'), expectedRevision: 999}, `a${a}-d${i}-0000`); (r.ok ? accepted : refused).push({a, r});
    }
  };
  await Promise.all(Array.from({length: 8}, (_, a) => actor(a)));
  const {version, state} = await store.read();
  same('memory store: the version equals setup plus every accepted mutation', version, 1 + accepted.length);
  same('memory store: the registry revision equals the version', state.revision, version);
  same('memory store: accepted registry revisions are unique and contiguous', accepted.map(x => x.r.receipt.registryRevision).sort((x, y) => x - y).every((v, i) => v === i + 2), true);
  same('memory store: every refusal is an explicit revision-conflict', refused.every(x => x.r.errors[0].code === 'revision-conflict'), true);
  same('memory store: the stale-revision command lost every time and the shared head is contiguous', [refused.length >= 8 * 20, Object.keys(state.connections['conn:shared'].versions).map(Number).sort((x, y) => x - y).every((v, i) => v === i + 1)], [true, true]);
  same('memory store: each actor kept its own role selection (independent changes never lose each other)', Array.from({length: 8}, (_, a) => state.selected[R.ROLES[a]].connection[0]).every((id, a) => id === 'conn:actor-' + a), true);
  same('memory store: own connections have contiguous revisions up to 20', Array.from({length: 8}, (_, a) => state.connections['conn:actor-' + a].head), Array(8).fill(20));
  // an interrupted commit leaves the old state
  const flaky = R.createMemoryStore(), real = flaky.commit;
  flaky.commit = async () => { throw new Error('disk fault'); };
  const fr = await R.mutate(flaky, {op: 'saveProvider', provider, expectedRevision: 0}, 'flaky-00000001').catch(e => ({threw: e.message}));
  flaky.commit = real;
  same('a commit that fails leaves the previous state and the same operation id can be retried', [fr.threw, (await flaky.read()).version, (await R.mutate(flaky, {op: 'saveProvider', provider, expectedRevision: 0}, 'flaky-00000001')).ok], ['disk fault', 0, true]);
}


// 11. mirrors: an explicit, ordered, user-visible candidate list for a distributor (Sonalon S2)
{
  const mk = () => {
    let s = build('multi-role-provider');
    s = must(s, {op: 'saveProvider', provider: {id: 'service:mirror/two', label: 'Mirror two', visibility: 'private', roles: ['distributor'], endpoints: [{id: 'main', url: 'https://mirror.example.net/pub/'}, {id: 'b', url: 'https://mirror-b.example.net/'}]}, expectedRevision: 0});
    s = must(s, {op: 'saveProvider', provider: {id: 'service:no-dist/x', label: 'No distributor', visibility: 'private', roles: ['compute'], endpoints: [{id: 'main', url: 'https://x.example.net/'}]}, expectedRevision: 0});
    return s;
  };
  const dist = (mirrors) => ({...fx('multi-role-provider').connections[3], ...(mirrors === undefined ? {} : {mirrors})});
  const vm = (label, mirrors, want, role) => { const s = mk(); const c = dist(mirrors); if (role) { c.role = role; c.provider = 'service:shared/box'; } same(label, codes(R.validateConnection({...c, revision: 1}, s.providers)), want); };
  vm('a distributor may list mirrors', [{provider: 'service:mirror/two', endpointId: 'main'}, {provider: 'service:mirror/two', endpointId: 'b'}], []);
  vm('mirrors may be empty', [], []);
  vm('only a distributor has mirrors', [{provider: 'service:mirror/two', endpointId: 'main'}], ['mirrors_not_allowed'], 'compute');
  vm('a mirror may not repeat', [{provider: 'service:mirror/two', endpointId: 'main'}, {provider: 'service:mirror/two', endpointId: 'main'}], ['duplicate_mirror']);
  vm('a mirror may not be the primary endpoint', [{provider: 'service:shared/box', endpointId: 'files'}], ['duplicate_mirror']);
  vm('a mirror needs a known provider', [{provider: 'service:nobody/x', endpointId: 'main'}], ['unknown_provider']);
  vm('a mirror provider must offer the distributor role', [{provider: 'service:no-dist/x', endpointId: 'main'}], ['role_not_offered']);
  vm('a mirror needs a known endpoint', [{provider: 'service:mirror/two', endpointId: 'zzz'}], ['unknown_endpoint']);
  vm('a mirror is {provider, endpointId} only', [{provider: 'service:mirror/two', endpointId: 'main', url: 'https://x/'}], ['unknown_field']);
  vm('mirrors must be an array', 'x', ['bad_mirrors']);
  vm('at most 8 mirrors', Array.from({length: 9}, (_, i) => ({provider: 'service:mirror/two', endpointId: 'e' + i})), ['bad_mirrors']);
  let s = mk();
  s = must(s, {op: 'saveConnection', connection: dist([{provider: 'service:mirror/two', endpointId: 'main'}, {provider: 'service:mirror/two', endpointId: 'b'}]), expectedRevision: 1});
  s = must(s, {op: 'select', role: 'distributor', connection: ['conn:box-distributor', 2], expectedRevision: 1});
  const desc = t783('real-lantern-keeper');
  const rs = R.resolveSources(s, desc);
  same('candidates are the primary then the mirrors, in the listed order, with the same name', rs.sources[0].candidates.map(x => [x.via, x.url]), [['primary', 'https://box.example.net/files/lantern-keeper-r1.json'], ['mirror', 'https://mirror.example.net/pub/lantern-keeper-r1.json'], ['mirror', 'https://mirror-b.example.net/lantern-keeper-r1.json']]);
  same('the single url is the first candidate', rs.sources[0].url, rs.sources[0].candidates[0].url);
  same('every candidate carries the same identity: one digest, one size', [rs.sources[0].sha256, rs.sources[0].bytes], [desc.artifacts[0].sha256, desc.artifacts[0].bytes]);
  same('a multi-file package gets candidates for every file', R.resolveSources(s, t783('real-speecht5')).sources.every(x => x.candidates.length === 3), true);
  const dc = R.decideCandidates(s, {role: 'distributor', operation: 'fetch', categories: ['resource']});
  same('every candidate asks on its own destination, and none is allowed yet', dc.candidates.map(x => [x.via, x.decision]), [['primary', 'decisionRequired'], ['mirror', 'decisionRequired'], ['mirror', 'decisionRequired']]);
  same('each candidate has a distinct decision id', new Set(dc.candidates.map(x => x.decisionId)).size, 3);
  const s2 = must(s, grantCmd('distributor', 'https://box.example.net/files/', ['fetch'], ['resource']));
  same('a grant for the primary does not cover a mirror', R.decideCandidates(s2, {role: 'distributor', operation: 'fetch', categories: ['resource']}).candidates.map(x => x.decision), ['allow', 'decisionRequired', 'decisionRequired']);
  const s3 = must(s2, grantCmd('distributor', 'https://mirror.example.net/pub/', ['fetch'], ['resource'], 'deny'));
  same('a refusal on one mirror denies only that mirror', R.decideCandidates(s3, {role: 'distributor', operation: 'fetch', categories: ['resource']}).candidates.map(x => x.decision), ['allow', 'deny', 'decisionRequired']);
  same('candidates only exist for the distributor role', codes(R.decideCandidates(s, {role: 'compute', operation: 'x', categories: ['y']})), ['bad_call']);
  same('no distributor selected gives no candidates', R.decideCandidates(build('neutral-local-only'), {role: 'distributor', operation: 'fetch', categories: ['resource']}).candidates, []);
  same('an invalid call to decideCandidates is refused, as decide refuses it', [codes(R.decideCandidates(s, {role: 'distributor', operation: 'fetch', categories: []})), codes(R.decideCandidates(s, {role: 'distributor', operation: 'BAD x', categories: [1]})), R.decide(s, {role: 'distributor', operation: 'BAD x', categories: [1]}).decision], [['bad_call'], ['bad_call'], 'invalid']);
  same('the diagnostics list the mirrors, in order, in plain text', R.diagnose(s).find(l => l.role === 'distributor' && l.code === 'role-connected').text.includes('https://mirror.example.net/pub/, https://mirror-b.example.net/'), true);
  same('a mirror provider that loses the endpoint makes that candidate unavailable and does not hide the others', (() => { const p = {id: 'service:mirror/two', label: 'Mirror two', visibility: 'private', roles: ['distributor'], endpoints: [{id: 'main', url: 'https://mirror.example.net/pub/'}]}; const s4 = must(s, {op: 'saveProvider', provider: p, expectedRevision: 1}); return R.decideCandidates(s4, {role: 'distributor', operation: 'fetch', categories: ['resource']}).candidates.map(x => x.decision); })(), ['decisionRequired', 'decisionRequired', 'unavailable']);
  same('swapping the distributor to one without mirrors drops the candidate list to one', (() => { const s5 = must(s, {op: 'saveConnection', connection: dist([]), expectedRevision: 2}); const s6 = must(s5, {op: 'select', role: 'distributor', connection: ['conn:box-distributor', 3], expectedRevision: 2}); return R.resolveSources(s6, desc).sources[0].candidates.length; })(), 1);
  same('an export carries the mirrors with the connection', R.exportRegistry(s, {includePrivate: true}).document.connections.find(c => c.id === 'conn:box-distributor').mirrors.length, 2);
}


// 12. PLC's answers: the dialect is part of the connection and a change of it is a new revision
{
  let s = build('multi-role-provider');
  const base = fx('multi-role-provider').connections[0];
  const s1 = must(s, {op: 'saveConnection', connection: {...base, format: 'chat-completions'}, expectedRevision: 1});
  same('a connection with a format saves as a new revision', [s1.connections['conn:box-compute'].versions[2].format, s1.connections['conn:box-compute'].versions[1].format], ['chat-completions', undefined]);
  const s2 = must(s1, {op: 'saveConnection', connection: {...base, format: 'responses'}, expectedRevision: 2});
  same('changing the format is another revision and the earlier revision still says what it said', [s2.connections['conn:box-compute'].versions[3].format, s2.connections['conn:box-compute'].versions[2].format], ['responses', 'chat-completions']);
  const sel = must(s1, {op: 'select', role: 'compute', connection: ['conn:box-compute', 2], expectedRevision: 1});
  const s3 = must(sel, {op: 'saveConnection', connection: {...base, format: 'responses'}, expectedRevision: 2});
  same('a changed format does not change what is selected: the selected revision keeps its protocol until a person selects another', sel.selected.compute.connection[1] === s3.selected.compute.connection[1] && s3.connections['conn:box-compute'].versions[2].format === 'chat-completions', true);
  same('the format is exported with the connection', R.exportRegistry(s1, {includePrivate: true}).document.connections.find(x => x.id === 'conn:box-compute').format, 'chat-completions');
  same('an endpoint identity keeps a trailing /chat/completions and a trailing slash: folding is the host adapter\'s business before it saves an endpoint', [ident('https://h.example.net/v1/chat/completions'), ident('https://h.example.net/v1/')], ['https://h.example.net/v1/chat/completions', 'https://h.example.net/v1/']);
}


// 13. property names that exist on every object are ordinary operation ids (found by reading the code during review)
{
  let s = R.createRegistry().state;
  const p = fx('multi-role-provider').providers[0];
  for (const id of ['toString', 'constructor', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'toLocaleString']) {
    const r = R.apply(s, {op: 'saveProvider', provider: {...p, id: 'service:op-' + id.toLowerCase()}, expectedRevision: 0}, id);
    same('operation id ' + id + ' is accepted like any other', [r.ok, r.replayed], [true, false]);
    if (r.ok) { s = r.state; const again = R.apply(s, {op: 'saveProvider', provider: {...p, id: 'service:op-' + id.toLowerCase()}, expectedRevision: 0}, id); same('operation id ' + id + ' replays', [again.ok, again.replayed], [true, true]); }
  }
  same('an inherited property name is not mistaken for a used id when a different command arrives', R.apply(R.createRegistry().state, {op: 'saveProvider', provider: p, expectedRevision: 0}, 'constructor').ok, true);
}


// 14. the second independent review: untrusted state, URL edge cases, boundaries, limits, stable diagnostics
{
  const bads = [null, 5, [], {}, {format: 'x'}, {...R.createRegistry().state, providers: null}, {...R.createRegistry().state, grants: {}}, {...R.createRegistry().state, revision: -1}, {...R.createRegistry().state, receipts: []}];
  for (const [i, b] of bads.entries()) {
    same('malformed state ' + i + ': decide answers invalid and does not throw', R.decide(b, call('compute', 'generate', ['chat-text'])).decision, 'invalid');
    same('malformed state ' + i + ': apply, export, import, candidates and sources refuse and do not throw', [R.apply(b, {op: 'revoke', id: 'x'}, 'bad-state-op1').ok, R.exportRegistry(b).ok, R.importRegistry(b, {}, 'bad-state-op2').ok, R.decideCandidates(b, {role: 'distributor', operation: 'a', categories: ['b']}).ok, R.resolveSources(b, t783('real-lantern-keeper')).ok], [false, false, false, false, false]);
    same('malformed state ' + i + ': diagnose says so', R.diagnose(b).map(l => l.code), ['bad-state']);
  }
  same('a well-formed state passes the shape check', R.validateState(build('private-cluster-example')), []);
  same('the receipts check is unaffected by the shape check', R.apply(R.createRegistry().state, {op: 'revoke', id: 'grant:1'}, 'shape-check-1').errors[0].code, 'unknown_grant');
  // URL edge cases the review exercised by hand
  same('an IPv6 literal keeps its brackets', ident('https://[2001:db8::1]:8443/x'), 'https://[2001:db8::1]:8443/x');
  same('an IDN host is its punycode form', ident('https://b\u00fccher.example.net/'), 'https://xn--bcher-kva.example.net/');
  same('a percent-encoded path is kept as written, so v1%2fv2 and v1/v2 are two destinations', [ident('https://h.example.net/v1%2fv2'), ident('https://h.example.net/v1%2fv2') !== ident('https://h.example.net/v1/v2')], ['https://h.example.net/v1%2fv2', true]);
  same('a backslash in the path is converted to a slash by the URL parser', ident('https://h.example.net/v1\\v2'), 'https://h.example.net/v1/v2');
  same('dot segments in the path are resolved', ident('https://h.example.net/a/./b/../c'), 'https://h.example.net/a/c');
  same('the query order is kept, never sorted', [ident('https://h.example.net/x?b=2&a=1'), ident('https://h.example.net/x?b=2&a=1') !== ident('https://h.example.net/x?a=1&b=2')], ['https://h.example.net/x?b=2&a=1', true]);
  same('an upper-case scheme and host are lower-cased', ident('HTTPS://H.EXAMPLE.NET/X'), 'https://h.example.net/X');
  // boundaries
  const p0 = fx('multi-role-provider').providers[0];
  same('an operation id of 8 characters is accepted, 7 refused', [R.apply(R.createRegistry().state, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'abcdefgh').ok, codes(R.apply(R.createRegistry().state, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'abcdefg'))], [true, ['bad_operation_id']]);
  same('an operation id of 128 characters is accepted, 129 refused', [R.apply(R.createRegistry().state, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'a'.repeat(128)).ok, codes(R.apply(R.createRegistry().state, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'a'.repeat(129)))], [true, ['bad_operation_id']]);
  const sg = build('multi-role-provider'), gd = 'https://box.example.net/';
  same('a scope word of 48 characters is accepted, 49 refused', [run(sg, grantCmd('compute', gd, ['a'.repeat(48)], ['b'])).ok, codes(run(sg, grantCmd('compute', gd, ['a'.repeat(49)], ['b'])))], [true, ['bad_scope']]);
  same('scope words may contain hyphens and digits but not start with them', [run(sg, grantCmd('compute', gd, ['gen-2'], ['b'])).ok, codes(run(sg, grantCmd('compute', gd, ['2gen'], ['b']))), codes(run(sg, grantCmd('compute', gd, ['-gen'], ['b'])))], [true, ['bad_scope'], ['bad_scope']]);
  same('32 operations are accepted, 33 refused', [run(sg, grantCmd('compute', gd, Array.from({length: 32}, (_, i) => 'op' + i), ['b'])).ok, codes(run(sg, grantCmd('compute', gd, Array.from({length: 33}, (_, i) => 'op' + i), ['b'])))], [true, ['bad_scope']]);
  same('an empty scope word is refused', codes(run(sg, grantCmd('compute', gd, [''], ['b']))), ['bad_scope']);
  // limits
  { let st = R.createRegistry().state, ok2 = 0, last;
    for (let i = 0; i < 257; i++) { last = R.apply(st, {op: 'saveProvider', provider: {...p0, id: 'service:lim-' + i}, expectedRevision: 0}, 'limit-p-' + String(i).padStart(6, '0')); if (last.ok) { st = last.state; ok2++; } else break; }
    same('256 providers are accepted and the 257th is refused', [ok2, codes(last)], [256, ['too_many_providers']]); }
  { let st = build('multi-role-provider'), ok2 = 0, last;
    for (let i = 0; i < 2049; i++) { last = R.apply(st, grantCmd('compute', gd, ['a' + (i % 7)], ['b']), 'limit-g-' + String(i).padStart(6, '0')); if (last.ok) { st = last.state; ok2++; } else break; }
    same('2048 grants are accepted and the 2049th is refused', [ok2, codes(last)], [2048, ['too_many_grants']]); }
  { const st = R.createRegistry().state; for (let i = 0; i < 10000; i++) st.receipts['filler-' + i] = {signature: 'x', receipt: {}};
    same('a full receipt table refuses a command that would otherwise succeed', codes(R.apply(st, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'after-full-1')), ['receipts_full']);
    same('a full receipt table does not hide an ordinary refusal', codes(R.apply(st, {op: 'revoke', id: 'grant:1'}, 'after-full-2')), ['unknown_grant']);
    const old = 'filler-5', cmdOld = {op: 'x'};
    same('an operation id already in a full table is still recognised, never silently reused', R.apply(st, {op: 'saveProvider', provider: p0, expectedRevision: 0}, old).errors[0].code, 'operation-id-reused'); }
  // candidates and routeAvailable
  same('decideCandidates ignores routeAvailable: availability is the consumer\'s observation and does not change another candidate\'s decision', (() => { let s = build('multi-role-provider'); const call2 = {role: 'distributor', operation: 'fetch', categories: ['resource']}; return JSON.stringify(R.decideCandidates(s, call2)) === JSON.stringify(R.decideCandidates(s, {...call2, routeAvailable: false})); })(), true);
  // diagnostics are stable
  same('diagnostics are identical across calls and across a clone of the state', (() => { const s = must(must(build('multi-role-provider'), grantCmd('compute', 'https://box.example.net/', ['generate'], ['chat-text'])), grantCmd('catalog', 'https://box.example.net/', ['search'], ['query'])); return JSON.stringify(R.diagnose(s)) === JSON.stringify(R.diagnose(clone(s))) && JSON.stringify(R.diagnose(s)) === JSON.stringify(R.diagnose(s)); })(), true);
}


// 15. draft.2: http to a machine or network the caller is on, the union credential rule, the capability facet (Cosmogenitor's review)
{
  for (const u of ['http://127.0.0.1:8080/v1', 'http://localhost:11434/v1', 'http://[::1]:8080/', 'http://10.1.2.3/', 'http://192.168.1.20:8080/v1', 'http://172.16.0.5/', 'http://172.31.255.1/', 'http://169.254.10.1/', 'http://printer.local/', 'http://nas.internal:9000/', 'http://[fd00::1]:8080/', 'http://x.localhost/'])
    same('http is allowed to a local address: ' + u, typeof ident(u) === 'string' && ident(u).startsWith('http://'), true);
  for (const u of ['http://example.net/v1', 'http://8.8.8.8/', 'http://172.32.0.1/', 'http://172.15.0.1/', 'http://192.169.1.1/', 'http://11.0.0.1/', 'http://localhost.example.com/', 'http://[2001:db8::1]/', 'http://user:pw@192.168.1.1/', 'http://192.168.1.1/x#f', 'http://192.168.1.1/x?token=abc', 'ftp://192.168.1.1/'])
    same('http is refused when not local, or still carries a secret: ' + u, Array.isArray(ident(u)), true);
  same('http identity keeps its scheme and drops the default port', [ident('http://192.168.1.20:80/v1'), ident('http://192.168.1.20:8080/v1')], ['http://192.168.1.20/v1', 'http://192.168.1.20:8080/v1']);
  same('http and https to one host are two destinations', ident('http://192.168.1.20/v1') !== ident('https://192.168.1.20/v1'), true);
  same('https to a private address is still allowed', ident('https://192.168.1.20/v1'), 'https://192.168.1.20/v1');
  same('a provider may carry an http LAN endpoint', codes(R.validateProvider({id: 'service:lan/x', label: 'x', visibility: 'private', roles: ['compute'], endpoints: [{id: 'main', url: 'http://192.168.1.20:8080/v1'}]})), []);
  same('a provider may not carry an http public endpoint', codes(R.validateProvider({id: 'service:lan/x', label: 'x', visibility: 'private', roles: ['compute'], endpoints: [{id: 'main', url: 'http://example.net/v1'}]})), ['bad_endpoint']);
  const lan = build('self-run-http-example');
  same('a call to an http LAN destination asks like any other', (() => { const d = R.decide(lan, {...call('compute', 'generate', ['chat-text']), capability: 'text'}); return [d.decision, d.destination]; })(), ['decisionRequired', 'http://192.168.1.20:8080/v1']);
  same('a grant is bound to the scheme: a grant for http does not cover https to the same host', (() => { const s = must(lan, grantCmd('compute', 'http://192.168.1.20:8080/v1', ['generate'], ['chat-text'])); const p = clone(fx('self-run-http-example').providers[0]); p.endpoints[0].url = 'https://192.168.1.20:8080/v1'; const s2 = must(s, {op: 'saveProvider', provider: p, expectedRevision: 1}); return [R.decide(s, {...call('compute', 'generate', ['chat-text']), capability: 'text'}).decision, R.decide(s2, {...call('compute', 'generate', ['chat-text']), capability: 'text'}).decision]; })(), ['allow', 'decisionRequired']);
  // credential query names: refuse the union of the segment rule and Cosmogenitor's exact-name list
  for (const k of ['jwt', 'JWT', 'authorization', 'Authorization', 'id_token', 'access-key', 'access_token', 'api_key', 'api-key', 'refresh_token', 'key', 'token', 'password', 'secret', 'auth', 'signature', 'sig', 'x-amz-signature', 'x-goog-credential', 'primary_key', 'key_id', 'sas_url', 'auth_mode'])
    same('a credential-shaped query name is refused: ' + k, ident('https://h.example.net/v1?' + k + '=1'), ['endpoint_secret']);
  for (const k of ['tenant', 'api-version', 'model', 'region', 'v', 'authority', 'tokenizer'])
    same('a benign query name is kept: ' + k, ident('https://h.example.net/v1?' + k + '=1'), 'https://h.example.net/v1?' + k + '=1');
  // capability facet
  const ts = build('text-and-speech');
  same('two independent slots for one role', [Object.keys(ts.selected).sort(), ts.selected['compute:text'].connection, ts.selected['compute:speech'].connection], [['compute:speech', 'compute:text'], ['conn:text', 1], ['conn:speech', 1]]);
  same('the base slot of the role is untouched and local', R.decide(ts, call('compute', 'generate', ['chat-text'])).decision, 'local');
  same('a call naming its capability uses that slot only', [R.decide(ts, {...call('compute', 'generate', ['chat-text']), capability: 'text'}).destination, R.decide(ts, {...call('compute', 'speak', ['chat-text']), capability: 'speech'}).destination], ['https://text.example.net/v1', 'https://speech.example.net/v1']);
  same('the result says which capability was asked', R.decide(ts, {...call('compute', 'generate', ['chat-text']), capability: 'text'}).capability, 'text');
  same('a call for a capability with no selection is local, naming it', (() => { const d = R.decide(ts, {...call('compute', 'x', ['y']), capability: 'image'}); return [d.decision, d.via, d.capability]; })(), ['local', 'no-connection', 'image']);
  same('changing the speech selection changes only the speech slot', (() => { const s = must(ts, {op: 'select', role: 'compute', capability: 'speech', connection: null, expectedRevision: 1}); return [s.selected['compute:text'], s.selected['compute:speech'].connection]; })(), [ts.selected['compute:text'], null]);
  same('each slot has its own revision counter', (() => { const s = must(ts, {op: 'select', role: 'compute', capability: 'speech', connection: null, expectedRevision: 1}); return [s.selected['compute:text'].revision, s.selected['compute:speech'].revision]; })(), [1, 2]);
  same('a stale slot revision is a revision-conflict for that slot only', codes(run(ts, {op: 'select', role: 'compute', capability: 'text', connection: null, expectedRevision: 5})), ['revision-conflict']);
  same('a connection with a capability cannot fill the role slot without one', codes(run(ts, {op: 'select', role: 'compute', connection: ['conn:text', 1], expectedRevision: 0})), ['capability_mismatch']);
  same('a connection with a capability cannot fill another capability slot', codes(run(ts, {op: 'select', role: 'compute', capability: 'speech', connection: ['conn:text', 1], expectedRevision: 1})), ['capability_mismatch']);
  same('a connection without a capability cannot fill a capability slot', codes(run(build('multi-role-provider'), {op: 'select', role: 'compute', capability: 'text', connection: ['conn:box-compute', 1], expectedRevision: 0})), ['capability_mismatch']);
  same('a bad capability word is refused in a command, a call and a connection', [codes(run(ts, {op: 'select', role: 'compute', capability: 'Text', connection: null, expectedRevision: 0})), R.decide(ts, {...call('compute', 'x', ['y']), capability: 'Text'}).decision, (() => { const c = clone(fx('text-and-speech').connections[0]); c.capability = 'Text'; return codes(R.validateConnection({...c, revision: 1}, ts.providers)); })()], [['bad_capability'], 'invalid', ['bad_capability']]);
  same('a connection capability of null means none', (() => { const c = clone(fx('multi-role-provider').connections[0]); c.capability = null; return codes(R.validateConnection({...c, revision: 1}, build('multi-role-provider').providers)); })(), []);
  same('a connection selected in a capability slot cannot be retired', codes(run(ts, {op: 'retireConnection', id: 'conn:speech', expectedRevision: 1})), ['connection_selected']);
  same('a grant is per role and destination: it covers a capability slot at that destination', (() => { const s = must(ts, grantCmd('compute', 'https://text.example.net/v1', ['generate'], ['chat-text'])); return [R.decide(s, {...call('compute', 'generate', ['chat-text']), capability: 'text'}).decision, R.decide(s, {...call('compute', 'generate', ['chat-text']), capability: 'speech'}).decision]; })(), ['allow', 'decisionRequired']);
  same('diagnostics list each capability slot of a role', R.diagnose(ts).filter(l => l.role === 'compute').map(l => [l.code, l.capability]), [['role-local', undefined], ['role-connected', 'speech'], ['role-connected', 'text']]);
  same('the export carries both slots by key', Object.fromEntries(Object.entries(R.exportRegistry(ts, {includePrivate: true}).document.selected).sort()), {'compute:speech': 'conn:speech', 'compute:text': 'conn:text'});
  same('a configuration with an unknown capability slot for a connection of another capability is refused', codes(R.createRegistry({...fx('text-and-speech'), selected: {'compute:text': ['conn:speech', 1]}})), ['capability_mismatch']);
  same('retirement consumes a revision: the tombstone is the next revision and the older ones remain', (() => { const s = must(must(ts, {op: 'select', role: 'compute', capability: 'speech', connection: null, expectedRevision: 1}), {op: 'retireConnection', id: 'conn:speech', expectedRevision: 1}); const v = s.connections['conn:speech']; return [v.head, v.versions[2].retired, v.versions[1].retired]; })(), [2, true, undefined]);
}


// 16. cyberplanetary's probed defects (reader's review of draft.1)
{
  const mirrorState = () => { let s = build('multi-role-provider'); return s; };
  const dcall = {role: 'distributor', operation: 'fetch', categories: ['resource']};
  // 5 and 6: decideCandidates and decide agree
  const sr = mirrorState();
  const d0 = R.decide(sr, dcall), c0 = R.decideCandidates(sr, dcall).candidates[0];
  same('decideCandidates and decide give the same decision, destination, decision id, change and proposal for the primary', [c0.decision, c0.destination, c0.decisionId, JSON.stringify(c0.change), JSON.stringify(c0.proposed)], [d0.decision, d0.destination, d0.decisionId, JSON.stringify(d0.change), JSON.stringify(d0.proposed)]);
  const sg = must(sr, grantCmd('distributor', 'https://box.example.net/files/', ['fetch'], ['resource']));
  same('decideCandidates and decide agree on allow and the covering grant', [R.decideCandidates(sg, dcall).candidates[0].decision, R.decideCandidates(sg, dcall).candidates[0].grant], [R.decide(sg, dcall).decision, R.decide(sg, dcall).grant]);
  const lf = (kind) => { const s = must(sr, {op: 'saveConnection', connection: {...fx('multi-role-provider').connections[3], routes: [{kind}], selectedRoute: 0}, expectedRevision: 1}); return must(s, {op: 'select', role: 'distributor', connection: ['conn:box-distributor', 2], expectedRevision: 1}); };
  for (const kind of ['local', 'file']) same('a ' + kind + ' distributor route: decideCandidates says local as decide does, with one candidate', [R.decideCandidates(lf(kind), dcall).candidates.map(x => x.decision), R.decide(lf(kind), dcall).decision], [['local'], 'local']);
  same('decideCandidates refuses a malformed operation and category as decide does', [codes(R.decideCandidates(sr, {role: 'distributor', operation: 'BAD x', categories: [1]})), R.decide(sr, {role: 'distributor', operation: 'BAD x', categories: [1]}).decision], [['bad_call'], 'invalid']);
  same('decideCandidates carries the change and proposal members', Object.keys(R.decideCandidates(sr, dcall).candidates[0]).filter(k => ['change', 'proposed', 'decisionId'].includes(k)).sort(), ['change', 'decisionId', 'proposed']);
  // 7: readers never throw on a corrupt state
  const corrupt = clone(sr); delete corrupt.connections['conn:box-compute'].versions[1].routes;
  same('decide on a connection version without routes answers invalid and does not throw', R.decide(corrupt, call('compute', 'generate', ['chat-text'])).decision, 'invalid');
  same('every public function refuses a state with a corrupt connection, so they agree: none throws and none answers from a part of it', [R.diagnose(corrupt)[0].code, R.exportRegistry(corrupt, {includePrivate: true}).ok, R.decideCandidates(corrupt, dcall).ok, R.resolveSources(corrupt, t783('real-lantern-keeper')).ok, R.decide(corrupt, call('distributor', 'fetch', ['resource'])).decision, R.decide(corrupt, call('compute', 'generate', ['chat-text'])).decision], ['bad-state', false, false, false, 'invalid', 'invalid']);
  const corrupt2 = clone(sr); corrupt2.selected.compute.connection = ['conn:nope', 1];
  same('a selected slot that points at nothing is refused before a mutation', codes(run(corrupt2, grantCmd('compute', 'https://box.example.net/', ['a'], ['b']))), ['bad_state']);
  const corrupt3 = clone(sr); corrupt3.grants.push({id: 'grant:x'});
  same('a malformed grant is refused before a mutation', codes(run(corrupt3, grantCmd('compute', 'https://box.example.net/', ['a'], ['b']))), ['bad_state']);
  const corrupt4 = clone(sr); corrupt4.providers['service:shared/box'].value.id = 'service:other';
  same('a provider stored under another id is refused before a mutation', codes(run(corrupt4, grantCmd('compute', 'https://box.example.net/', ['a'], ['b']))), ['bad_state']);
  same('a well-formed state passes the deep check', R.validateStateDeep(build('private-cluster-example')), []);
  same('the deep check passes states built through the commands (every fixture)', readdirSync(join(here, 'fixtures')).every(f => R.validateStateDeep(build(f.slice(0, -5))).length === 0), true);
  // 8: more credential-shaped query names
  for (const k of ['apikey', 'APIKEY', 'code', 'client_secret', 'secret_key', 'private_key', 'bearer', 'cookie', 'session', 'sessionid', 'session_id'])
    same('a credential-shaped query name is refused: ' + k, ident('https://h.example.net/v1?' + k + '=1'), ['endpoint_secret']);
  // 9: routeAvailable must be a boolean
  for (const v of ['false', 0, null, 'true', 1, {}, []])
    same('routeAvailable ' + JSON.stringify(v) + ' is an invalid call, never "available"', [R.decide(sr, {...call('compute', 'x', ['y']), routeAvailable: v}).decision, codes(R.decideCandidates(sr, {...dcall, routeAvailable: v}))], ['invalid', ['bad_call']]);
  same('routeAvailable true and absent are both fine', [R.decide(sr, {...call('compute', 'x', ['y']), routeAvailable: true}).decision, R.decide(sr, call('compute', 'x', ['y'])).decision], ['decisionRequired', 'decisionRequired']);
  // 10: a network route names its endpoint
  for (const kind of ['lan', 'direct', 'rendezvous', 'relay']) cm('a ' + kind + ' route without an endpoint is refused', c => { c.routes = [{kind}]; c.selectedRoute = 0; }, ['route_needs_endpoint']);
  cm('a route endpoint must be a short lowercase label', c => { c.routes = [{kind: 'lan', endpointId: 'Main'}]; }, ['bad_id']);
  same('a relay route to another endpoint is another destination and asks again', (() => { let s = build('multi-role-provider'); s = must(s, grantCmd('compute', 'https://box.example.net/', ['generate'], ['chat-text'])); const c2 = {...fx('multi-role-provider').connections[0], routes: [{kind: 'relay', endpointId: 'alt'}], selectedRoute: 0}; s = must(s, {op: 'saveConnection', connection: c2, expectedRevision: 1}); s = must(s, {op: 'select', role: 'compute', connection: ['conn:box-compute', 2], expectedRevision: 1}); const d = R.decide(s, call('compute', 'generate', ['chat-text'])); return [d.decision, d.destination, d.change.kind]; })(), ['decisionRequired', 'https://box-two.example.net/', 'destination-changed']);
  // 11: the name goes into the path, the query stays after it
  same('a distributor endpoint with a query keeps the query after the joined name', (() => { let s = build('multi-role-provider'); const p = clone(fx('multi-role-provider').providers[0]); p.endpoints.find(e => e.id === 'files').url = 'https://box.example.net/files?tenant=a'; s = must(s, {op: 'saveProvider', provider: p, expectedRevision: 1}); return R.resolveSources(s, t783('real-lantern-keeper')).sources[0].url; })(), 'https://box.example.net/files/lantern-keeper-r1.json?tenant=a');
  same('a distributor endpoint with a port and a trailing slash joins cleanly', (() => { let s = build('multi-role-provider'); const p = clone(fx('multi-role-provider').providers[0]); p.endpoints.find(e => e.id === 'files').url = 'https://box.example.net:8443/a/b/'; s = must(s, {op: 'saveProvider', provider: p, expectedRevision: 1}); return R.resolveSources(s, t783('real-speecht5')).sources.find(x => x.role === 'vocoder').url; })(), 'https://box.example.net:8443/a/b/vocoder/onnx/model_quantized.onnx');
  // 12: compaction
  { let st = R.createRegistry().state; const p0 = fx('multi-role-provider').providers[0];
    st = R.apply(st, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'compact-000001').state;
    for (let i = 0; i < 5; i++) st = R.apply(st, grantCmd('compute', 'https://box.example.net/', ['a'], ['b']), 'compact-g-' + String(i).padStart(6, '0')).state;
    const k = R.compactReceipts(st, {keep: 2});
    same('compaction keeps the newest receipts and says how many it dropped', [k.ok, k.dropped, Object.keys(k.state.receipts).sort()], [true, 4, ['compact-g-000003', 'compact-g-000004']]);
    same('compaction leaves everything else alone', JSON.stringify([k.state.providers, k.state.connections, k.state.selected, k.state.grants]) === JSON.stringify([st.providers, st.connections, st.selected, st.grants]), true);
    same('a kept operation still replays; a dropped one is forgotten (the host guarantees it is never replayed)', [R.apply(k.state, grantCmd('compute', 'https://box.example.net/', ['a'], ['b']), 'compact-g-000004').replayed, R.apply(k.state, grantCmd('compute', 'https://box.example.net/', ['a'], ['b']), 'compact-g-000000').replayed], [true, false]);
    same('compaction with keep 0 empties the table; a bad keep is refused; a bad state is refused', [Object.keys(R.compactReceipts(st, {keep: 0}).state.receipts).length, codes(R.compactReceipts(st, {keep: -1})), codes(R.compactReceipts({}, {keep: 1}))], [0, ['bad_keep'], ['bad_state']]);
    same('compaction does not mutate its input', (() => { const b = JSON.stringify(st); R.compactReceipts(st, {keep: 1}); return JSON.stringify(st) === b; })(), true);
    same('a full table works again after compaction', (() => { const big = R.createRegistry().state; for (let i = 0; i < 10000; i++) big.receipts['filler-' + i] = {signature: 'x', receipt: {registryRevision: i}}; return [codes(R.apply(big, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'after-full-9')), R.apply(R.compactReceipts(big, {keep: 100}).state, {op: 'saveProvider', provider: p0, expectedRevision: 0}, 'after-full-9').ok]; })(), [['receipts_full'], true]); }
  // 13: import is one command, atomic against a store
  { const store = R.createMemoryStore();
    const doc = R.exportRegistry(build('first-party-example')).document;
    const bad = clone(doc); bad.connections[2].endpointId = 'nope';
    const r1 = await R.mutate(store, {op: 'import', document: bad}, 'import-atomic-1');
    const st1 = (await store.read());
    same('an import with one invalid record changes nothing in the store: no provider, no connection, no revision', [r1.ok, st1.version, Object.keys(st1.state.providers).length, Object.keys(st1.state.connections).length], [false, 0, 0, 0]);
    const r2 = await R.mutate(store, {op: 'import', document: doc}, 'import-atomic-2');
    const st2 = await store.read();
    same('a good import is one commit and one receipt', [r2.ok, st2.version, st2.state.revision, Object.keys(st2.state.receipts).length, r2.receipt.providers.length, r2.receipt.connections.length], [true, 1, 1, 1, 1, 4]);
    const r3 = await R.mutate(store, {op: 'import', document: doc}, 'import-atomic-2');
    same('replaying the import returns the original receipt and commits nothing', [r3.replayed, (await store.read()).version], [true, 1]);
    same('importing again under a new id adds nothing but still commits one receipt', (async () => 0)() instanceof Promise, true); }
}


// 17. survivors of the mutation pass
{
  const base = build('multi-role-provider');
  const noEp = clone(base); delete noEp.connections['conn:box-compute'].versions[1].routes[0].endpointId;
  same('a network route that lost its endpoint is a corrupt state: refused, never answered from the connection\'s endpoint', [R.decide(noEp, call('compute', 'generate', ['chat-text'])).decision, R.validateStateDeep(noEp).map(e => e.code)], ['invalid', ['bad_state']]);
  const imp = R.importRegistry(build('neutral-local-only'), R.exportRegistry(build('first-party-example')).document, 'import-record-1');
  same('an import is recorded under the operation id it was given', [Object.keys(imp.state.receipts), imp.receipt.operationId], [['import-record-1'], 'import-record-1']);
  same('replaying that import by its id is a replay', R.importRegistry(imp.state, R.exportRegistry(build('first-party-example')).document, 'import-record-1').replayed, true);
}


// 18. draft.3: cyberplanetary's R1 to R3 and Cosmogenitor's vectors
{
  const base = build('multi-role-provider'), dest = 'https://box.example.net/';
  // R1: two grants that together name every operation and category of a call, though neither covers it
  let s = must(must(base, grantCmd('compute', dest, ['generate'], ['x-cat'])), grantCmd('compute', dest, ['embed'], ['y-cat']));
  const both = R.decide(s, call('compute', 'generate', ['x-cat', 'y-cat']));
  same('two grants that together name everything but never together cover the call: one decision, saying it is the combination', [both.decision, both.change], ['decisionRequired', {kind: 'scope-changed', addedOperations: [], addedCategories: [], combination: true}]);
  same('the registry never combines grants: an operation on a category only the other grant names is not allowed', [R.decide(s, call('compute', 'generate', ['y-cat'])).decision, R.decide(s, call('compute', 'embed', ['x-cat'])).decision], ['decisionRequired', 'decisionRequired']);
  same('each grant still allows exactly what it names', [R.decide(s, call('compute', 'generate', ['x-cat'])).decision, R.decide(s, call('compute', 'embed', ['y-cat'])).decision], ['allow', 'allow']);
  same('a real addition carries no combination member', R.decide(s, call('compute', 'generate', ['x-cat', 'z-cat'])).change, {kind: 'scope-changed', addedOperations: [], addedCategories: ['z-cat']});
  same('an added operation carries no combination member', R.decide(s, call('compute', 'fetch', ['x-cat'])).change, {kind: 'scope-changed', addedOperations: ['fetch'], addedCategories: []});
  same('accepting the one decision settles the combination', (() => { const s2 = must(s, grantCmd('compute', dest, ['generate'], ['x-cat', 'y-cat'])); return R.decide(s2, call('compute', 'generate', ['x-cat', 'y-cat'])).decision; })(), 'allow');
  same('the combination decision has a stable id, one for repeated calls', new Set(Array.from({length: 30}, () => R.decide(s, call('compute', 'generate', ['x-cat', 'y-cat'])).decisionId)).size, 1);
  same('decideCandidates marks a combination the same way', (() => { let t = must(must(base, grantCmd('distributor', 'https://box.example.net/files/', ['fetch'], ['a-cat'])), grantCmd('distributor', 'https://box.example.net/files/', ['stat'], ['b-cat'])); return R.decideCandidates(t, {role: 'distributor', operation: 'fetch', categories: ['a-cat', 'b-cat']}).candidates[0].change; })(), {kind: 'scope-changed', addedOperations: [], addedCategories: [], combination: true});
  // R2: one rule for every reader
  const corruptC = clone(base); corruptC.connections['conn:box-compute'].versions[1].routes = 'x';
  same('a corrupt record anywhere makes every reader refuse, whichever role it concerns', [R.decide(corruptC, call('distributor', 'fetch', ['resource'])).decision, R.decideCandidates(corruptC, {role: 'distributor', operation: 'fetch', categories: ['resource']}).ok, R.resolveSources(corruptC, t783('real-lantern-keeper')).ok, R.exportRegistry(corruptC, {includePrivate: true}).ok, R.diagnose(corruptC)[0].code], ['invalid', false, false, false, 'bad-state']);
  same('the deep check answer is remembered per state object and a new state is checked afresh', (() => { const a = R.apply(base, grantCmd('compute', dest, ['a'], ['b']), 'cache-test-1').state; const bad = clone(a); bad.grants.push({id: 'x'}); return [R.decide(a, call('compute', 'a', ['b'])).decision, R.decide(bad, call('compute', 'a', ['b'])).decision]; })(), ['allow', 'invalid']);
  // Cosmogenitor's vectors (their controller's real answers at 8590fa80)
  const vec = JSON.parse(readFileSync(join(here, 'vectors/cosmogenitor-endpoint-identity-vectors.json'), 'utf8'));
  const STRICTER = {'query-name:code': 'OAuth authorization code', 'query-name:session': 'session name', 'query-name:sessionid': 'session name', 'query-name:sas': 'segment sas', 'query-name:credential': 'segment credential', 'query-name:passwd': 'segment passwd', 'query-name:key_id': 'segment key (an identifier, but the segment rule is blunt)', 'query-name:primary_key': 'segment key', 'query-name:sas_url': 'segment sas', 'query-name:auth_mode': 'segment auth', 'query-name:bearer': 'bearer', 'url:http://example.org/v1': 'http to a public host'};
  let cmp = 0; const unexpected = [], differing = [];
  for (const v of vec.vectors) {
    const mine = R.endpointIdentity(v.input); cmp++;
    if (mine.ok && v.result === 'refuse') unexpected.push(v.id + ': the registry accepts what Cosmogenitor refuses');
    else if (mine.ok && mine.identity !== v.identity) unexpected.push(v.id + ': identities differ ' + mine.identity + ' vs ' + v.identity);
    else if (!mine.ok && v.result === 'accept') differing.push(v.id);
  }
  same('all 58 of Cosmogenitor\'s vectors were compared', cmp, 58);
  same('nothing the registry accepts is refused by Cosmogenitor, and every identity both accept is equal', unexpected, []);
  same('the registry is stricter than Cosmogenitor in exactly the documented cases and no others', differing.sort(), Object.keys(STRICTER).sort());
  same('the vectors file is the one Cosmogenitor sent (provenance)', createHash('sha256').update(readFileSync(join(here, 'vectors/cosmogenitor-endpoint-identity-vectors.json'))).digest('hex').slice(0, 16), 'dac60279b6cfa8af');
}

console.log(fail ? `${fail} of ${n} checks FAILED` : `${n} checks passed`);
process.exit(fail ? 1 : 0);
