// Runs every fixture and every rule against validate.mjs. Exit 1 on any mismatch. Run from anywhere:
//   node check.mjs
// The existing-contracts check is separate (existing.mjs) so that a missing sibling repository cannot be mistaken for a pass.
import {readFileSync, readdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {dirname, join} from 'node:path';
import {createHash} from 'node:crypto';
import {validateProfile, sameResource, projectPublic, checkClosure, idConflicts, fromCpDigest, toCpDigest, Refusal} from './validate.mjs';

const here = dirname(fileURLToPath(import.meta.url));
let n = 0, fail = 0;
const same = (label, got, want) => {
  n++;
  const g = JSON.stringify(got), w = JSON.stringify(want);
  if (g !== w) { fail++; console.log('FAIL', label, '\n  got ', g, '\n  want', w); }
};
const load = f => JSON.parse(readFileSync(join(here, 'fixtures', f + '.json'), 'utf8'));
const codes = doc => validateProfile(doc).issues.map(i => i.code).sort();
const clone = x => JSON.parse(JSON.stringify(x));

// 1. every fixture file is valid
const files = readdirSync(join(here, 'fixtures')).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)).sort();
for (const f of files) same('fixture valid: ' + f, codes(load(f)), []);

// 2. mutations: each rule has a case that must produce exactly the stated code
const M = (label, base, mutate, want) => { const d = clone(load(base)); mutate(d); same(label, codes(d), want); };
const SHA = 'a'.repeat(64);
M('unknown top-level field', 'standalone-asset', d => { d.extra = 1; }, ['unknown_field']);
M('bad format string', 'standalone-asset', d => { d.format = 'cosmoshot/resource-profile/1'; }, ['bad_format']);
M('id is a digest', 'standalone-asset', d => { d.resource.id = 'resource:' + SHA; }, ['id_looks_like_digest']);
M('id contains a digest', 'standalone-asset', d => { d.resource.id = 'resource:asset/' + SHA + '-x'; }, ['id_looks_like_digest']);
M('subject namespace refused as resource id', 'standalone-asset', d => { d.resource.id = 'subject:mara'; }, ['bad_id']);
M('uppercase id refused', 'standalone-asset', d => { d.resource.id = 'resource:Asset'; }, ['bad_id']);
M('revision is a digest', 'standalone-asset', d => { d.resource.revision = SHA; }, ['revision_looks_like_digest']);
M('bad kind', 'standalone-asset', d => { d.resource.kind = 'script'; }, ['bad_kind']);
M('bad class', 'standalone-asset', d => { d.resource.class = 'thing'; }, ['bad_class']);
M('authored data cannot be executable', 'standalone-asset', d => { d.resource.kind = 'executable'; d.runtime = {engine: 'x', version: '1'}; }, ['class_kind_mismatch']);
M('application code cannot be inert', 'application-code', d => { d.resource.kind = 'inert'; }, ['class_kind_mismatch']);
M('executable needs a runtime', 'application-code', d => { delete d.runtime; }, ['executable_needs_runtime']);
M('executable needs an artifact', 'application-code', d => { d.artifacts = []; }, ['artifacts_required', 'executable_needs_artifact']);
M('model resource needs an artifact', 'private-model', d => { d.artifacts = []; delete d.locations[0].artifact; }, ['artifacts_required']);
M('service capability may have no artifact', 'live-feed', d => { d.artifacts = []; }, []);
M('uppercase digest', 'standalone-asset', d => { d.artifacts[0].sha256 = 'A'.repeat(64); }, ['bad_digest']);
M('short digest', 'standalone-asset', d => { d.artifacts[0].sha256 = 'a'.repeat(63); }, ['bad_digest']);
M('sha256: prefixed digest refused', 'standalone-asset', d => { d.artifacts[0].sha256 = 'sha256:' + SHA; }, ['bad_digest']);
M('negative bytes', 'standalone-asset', d => { d.artifacts[0].bytes = -1; }, ['bad_bytes']);
M('fractional bytes', 'standalone-asset', d => { d.artifacts[0].bytes = 1.5; }, ['bad_bytes']);
M('bad media type', 'standalone-asset', d => { d.artifacts[0].mediaType = 'png'; }, ['bad_media_type']);
M('duplicate artifact role', 'standalone-asset', d => { d.artifacts.push({...d.artifacts[0], sha256: 'b'.repeat(64)}); }, ['duplicate_artifact_role']);
M('credential in url', 'authored-metadata', d => { d.locations[0].value = 'https://u:p@cdn.example.net/x.json'; }, ['location_secret']);
M('signed query refused', 'authored-metadata', d => { d.locations[0].value = 'https://cdn.example.net/x.json?X-Amz-Signature=abc'; }, ['location_secret', 'public_location_query']);
M('token query refused', 'private-model', d => { d.locations[0].value = 'https://mirror.example.net/m.gguf?token=abc'; }, ['location_secret']);
M('fragment refused', 'private-model', d => { d.locations[0].value = 'https://mirror.example.net/m.gguf#frag'; }, ['location_secret']);
M('http refused', 'private-model', d => { d.locations[0].value = 'http://mirror.example.net/m.gguf'; }, ['bad_location']);
M('origin with path refused', 'application-code', d => { d.locations[0].value = 'https://app.example.net/a'; }, ['bad_location']);
M('location for unknown artifact', 'private-model', d => { d.locations[0].artifact = SHA; }, ['location_unknown_artifact']);
M('public location with query', 'authored-metadata', d => { d.locations[0].value = 'https://cdn.example.net/x.json?v=2'; }, ['public_location_query']);
M('17 locations', 'private-model', d => { d.locations = Array.from({length: 17}, (_, i) => ({kind: 'https-url', value: 'https://m' + i + '.example.net/x'})); }, ['too_many_locations']);
M('duplicate requirement', 'private-model', d => { d.requires.push({...d.requires[0]}); }, ['duplicate_requirement']);
M('bad need', 'private-model', d => { d.requires[0].need = 'maybe'; }, ['bad_requirement']);
M('self dependency', 'workflow', d => { d.dependencies[0].id = d.resource.id; d.dependencies[0].revision = d.resource.revision; }, ['dependency_self']);
M('duplicate dependency', 'workflow', d => { d.dependencies.push({...d.dependencies[0]}); }, ['duplicate_dependency']);
M('dependency without digest', 'workflow', d => { delete d.dependencies[0].sha256; }, ['bad_digest']);
M('dependency without bytes', 'workflow', d => { delete d.dependencies[0].bytes; }, ['bad_bytes']);
M('dependency with negative bytes', 'workflow', d => { d.dependencies[0].bytes = -1; }, ['bad_bytes']);
M('dependency without kind', 'workflow', d => { delete d.dependencies[0].kind; }, ['bad_kind']);
M('dependency with bad kind', 'workflow', d => { d.dependencies[0].kind = 'script'; }, ['bad_kind']);
M('dependency with bad need', 'workflow', d => { d.dependencies[0].need = 'maybe'; }, ['bad_dependency']);
M('optional-remote is a valid need', 'workflow', d => { d.dependencies[0].need = 'optional-remote'; }, []);
M('name with parent segment', 'workflow', d => { d.dependencies[0].name = '../etc/passwd'; }, ['bad_name']);
M('name with dot segment', 'workflow', d => { d.dependencies[0].name = 'a/./b'; }, ['bad_name']);
M('absolute name', 'workflow', d => { d.dependencies[0].name = '/etc/passwd'; }, ['bad_name']);
M('name with backslash', 'workflow', d => { d.dependencies[0].name = 'a\\b'; }, ['bad_name']);
M('name with doubled slash', 'workflow', d => { d.dependencies[0].name = 'a//b'; }, ['bad_name']);
M('name too long', 'workflow', d => { d.dependencies[0].name = 'x'.repeat(201); }, ['bad_name']);
M('name with a space', 'workflow', d => { d.dependencies[0].name = 'my file.bin'; }, ['bad_name']);
M('bad dependency role', 'workflow', d => { d.dependencies[0].role = 'Tokenizer'; }, ['bad_artifact_role']);
M('same id and revision with different roles is not a duplicate', 'application-code', d => { d.dependencies.push({...d.dependencies[1], role: 'vocab'}); }, []);
M('same id, revision and role is a duplicate', 'application-code', d => { d.dependencies.push({...d.dependencies[1]}); }, ['duplicate_dependency']);
M('unknown dependency field', 'workflow', d => { d.dependencies[0].path = 'x'; }, ['unknown_field']);
M('private metadata with a function-like value refused', 'contacts', d => { d.catalog.private = {a: undefined, b: NaN}; }, ['bad_private_metadata']);
M('private metadata too deep', 'contacts', d => { let o = {}; d.catalog.private = o; for (let i = 0; i < 10; i++) { o.x = {}; o = o.x; } }, ['bad_private_metadata']);
M('private metadata too large', 'contacts', d => { d.catalog.private = {big: 'x'.repeat(17000)}; }, ['bad_private_metadata']);
M('unknown public field', 'authored-metadata', d => { d.catalog.public.owner = 'x'; }, ['unknown_field']);
M('17 tags', 'authored-metadata', d => { d.catalog.public.tags = Array.from({length: 17}, (_, i) => 't' + i); }, ['bad_public']);
M('public text repeats a private location', 'private-model', d => { d.catalog.public = {summary: 'mirror at ' + d.locations[0].value}; }, ['public_leaks_private_location']);
M('partial crosswalk needs a note', 'private-model', d => { delete d.crosswalk[0].note; }, ['partial_needs_note']);
M('unknown crosswalk system', 'private-model', d => { d.crosswalk[0].system = 'other'; }, ['bad_crosswalk']);
M('rights too long', 'private-model', d => { d.rights.licence = 'x'.repeat(201); }, ['bad_rights']);
same('not an object', validateProfile([]).issues.map(i => i.code), ['bad_document']);
same('null', validateProfile(null).issues.map(i => i.code), ['bad_document']);
{ const d = clone(load('standalone-asset')); d.__proto__ = {x: 1}; same('prototype assignment is not an own field', codes(d), []); }
{ const d = JSON.parse('{"__proto__":{"x":1},' + JSON.stringify(load('standalone-asset')).slice(1)); same('own __proto__ key is an unknown field', codes(d), ['unknown_field']); }

// 3. identity: two distributors, same bytes
same('two distributors are the same resource', sameResource(load('distributor-a'), load('distributor-b')), true);
{ const b = clone(load('distributor-b')); b.artifacts[0].sha256 = 'c'.repeat(64); same('different bytes are not the same resource', sameResource(load('distributor-a'), b), false); }
{ const b = clone(load('distributor-b')); b.resource.revision = 'v2'; same('different revision is not the same resource', sameResource(load('distributor-a'), b), false); }
{ const a = projectPublic(load('distributor-a')), b = projectPublic(load('distributor-b'));
  same('public projections differ only in location and text', [a.id === b.id, a.artifacts[0].sha256 === b.artifacts[0].sha256, a.locations[0].value !== b.locations[0].value], [true, true, true]); }
{ const m = load('private-model'), e = clone(m); e.resource.kind = 'executable';
  same('same bytes as inert versus executable are not the same resource', sameResource(m, e), false);
  const c = clone(load('workflow')); c.resource.class = 'model-resource'; const w = load('workflow');
  same('same id and bytes under another class are not the same resource', sameResource(w, c), false); }
try { sameResource({}, load('distributor-a')); same('invalid input refuses', 'ok', 'Refusal'); } catch (e) { same('invalid input refuses', e instanceof Refusal, true); }

// 4. selected public projection never carries private data
{ const p = projectPublic(load('private-model'));
  same('private location is not projected', p.locations, []);
  same('private metadata is not projected', JSON.stringify(p).includes('LAN mirror'), false);
  const q = projectPublic(load('authored-metadata'));
  same('public location is projected', q.locations.length, 1);
  same('public title projected', q.title, 'Lantern keeper'); }

// 5. offline closure report: exact triples, no directory, fail closed
{ const wf = load('workflow'), model = load('private-model');
  const D = wf.dependencies;
  const held = d => ({id: d.id, revision: d.revision, sha256: d.sha256, bytes: d.bytes, kind: d.kind, ...(d.role ? {role: d.role} : {})});
  const triple = d => ({id: d.id, revision: d.revision, sha256: d.sha256, bytes: d.bytes, kind: d.kind});
  const profiles = [{profile: 'provisional/cap/text-generation', version: '0'}];
  let r = checkClosure(wf, {available: [], supportedProfiles: profiles});
  same('missing required model reported as exact entry', r.missing, [triple(D[0])]);
  same('missing optional asset is not blocking', [r.optionalMissing, r.ready], [[triple(D[1])], false]);
  r = checkClosure(wf, {available: [held(D[0])], supportedProfiles: profiles});
  same('ready with required model present', [r.ready, r.missing, r.mismatched, r.sizeMismatch], [true, [], [], []]);
  r = checkClosure(wf, {available: [{...held(D[0]), sha256: 'd'.repeat(64)}], supportedProfiles: profiles});
  same('digest mismatch reported with expected and found', r.mismatched, [{id: D[0].id, revision: D[0].revision, expected: D[0].sha256, found: 'd'.repeat(64)}]);
  same('digest mismatch blocks', r.ready, false);
  r = checkClosure(wf, {available: [{...held(D[0]), bytes: D[0].bytes - 1}], supportedProfiles: profiles});
  same('truncated copy is a size mismatch and blocks', [r.ready, r.sizeMismatch.map(x => [x.expected, x.found])], [false, [[D[0].bytes, D[0].bytes - 1]]]);
  r = checkClosure(wf, {available: [{...held(D[0]), kind: 'executable'}], supportedProfiles: profiles});
  same('held kind that disagrees with the descriptor blocks', [r.ready, r.kindMismatch.map(x => [x.expected, x.found])], [false, [['inert', 'executable']]]);
  r = checkClosure(wf, {available: [held(D[0])], supportedProfiles: []});
  same('unsupported required profile blocks', [r.ready, r.unsupportedRequired], [false, [{profile: 'provisional/cap/text-generation', version: '0'}]]);
  r = checkClosure(model, {supportedProfiles: [{profile: 'provisional/cap/opfs-storage', version: '1'}]});
  same('unsupported optional profile does not block', [r.ready, r.unsupportedOptional.length], [true, 1]);
  r = checkClosure(model, {supportedProfiles: [{profile: 'provisional/cap/opfs-storage', version: '1'}], supportedRuntimes: [{engine: 'wllama', version: 'other'}]});
  same('unsupported runtime blocks', [r.ready, r.unsupportedRuntime], [false, {engine: 'wllama', version: 'native-destroy-20261030-v1'}]);
  const app = load('application-code');
  const [aModel, aTok, aFont, aWorker] = app.dependencies;
  const allHeld = [held(aTok), held(aWorker)];
  r = checkClosure(app, {available: allHeld, pinnedExecutables: []});
  same('unpinned executable artifact and dependency both reported', [r.ready, r.unpinned.map(x => x.id)], [false, ['app:example/chat-core', 'resource:authored/example-worker']]);
  r = checkClosure(app, {available: allHeld, pinnedExecutables: [app.artifacts[0].sha256, aWorker.sha256]});
  same('pinned executables accepted', [r.ready, r.unpinned], [true, []]);
  // fail closed: when pins are supplied, a held entry that says nothing about its kind is not trusted to be what the descriptor says
  const noKind = allHeld.map(({kind, ...rest}) => rest);
  r = checkClosure(app, {available: noKind, pinnedExecutables: [app.artifacts[0].sha256, aWorker.sha256]});
  same('with pins supplied a held entry without a kind blocks as unconfirmed', [r.ready, r.kindUnconfirmed.map(x => x.id).sort()], [false, ['resource:authored/example-tokenizer', 'resource:authored/example-worker']]);
  same('unconfirmed entries carry the kind the descriptor expects', r.kindUnconfirmed.find(x => x.id === 'resource:authored/example-worker').expected, 'executable');
  r = checkClosure(app, {available: noKind});
  same('without pins supplied no kind is demanded of held entries', r.ready, true);
  // a descriptor cannot switch the pin check off by calling an executable inert
  { const lie = clone(wf); lie.dependencies[0].kind = 'inert';
    const exe = {id: lie.dependencies[0].id, revision: lie.dependencies[0].revision, sha256: lie.dependencies[0].sha256, bytes: lie.dependencies[0].bytes};
    r = checkClosure(lie, {available: [{...exe, kind: 'executable'}], pinnedExecutables: []});
    same('held entry says executable, descriptor says inert: kindMismatch blocks', [r.ready, r.kindMismatch.map(x => [x.expected, x.found])], [false, [['inert', 'executable']]]);
    r = checkClosure(lie, {available: [exe], pinnedExecutables: []});
    same('held entry silent, descriptor says inert, pins supplied: blocks as unconfirmed', [r.ready, r.kindUnconfirmed.length], [false, 1]); }
  { const exe = {id: aWorker.id, revision: aWorker.revision, sha256: aWorker.sha256, bytes: aWorker.bytes, kind: 'executable'};
    r = checkClosure({...app, dependencies: [aWorker]}, {available: [exe], pinnedExecutables: [app.artifacts[0].sha256]});
    same('held executable not among the pins is unpinned', [r.ready, r.unpinned.map(x => x.id)], [false, [aWorker.id]]);
    r = checkClosure({...app, dependencies: [aWorker]}, {available: [exe], pinnedExecutables: [app.artifacts[0].sha256, aWorker.sha256]});
    same('held executable among the pins is ready', r.ready, true); }
  r = checkClosure(app, {available: allHeld});
  same('optional-remote missing is declared unavailable, not failing', [r.ready, r.unavailableRemote.map(x => x.id), r.optionalMissing.map(x => x.id)], [true, ['resource:asset/example-font'], ['resource:model/example-chat-small']]);
  r = checkClosure(app, {available: [held(aWorker)]});
  same('missing required tokenizer is named by role and fails', [r.ready, r.missing.map(x => [x.id, x.role])], [false, [['resource:authored/example-tokenizer', 'tokenizer']]]);
  r = checkClosure(app, {available: [{...held(aTok), role: 'vocab'}, held(aWorker)]});
  same('a held file with another role does not satisfy the tokenizer', [r.ready, r.missing.length], [false, 1]);
  // duplicate held copies: a bad copy cannot hide behind a good one, in either order
  const bad = {...held(aTok), sha256: 'e'.repeat(64)};
  for (const order of [[held(aTok), bad, held(aWorker)], [bad, held(aTok), held(aWorker)]]) {
    r = checkClosure(app, {available: order});
    same('a bad duplicate copy is reported and blocks regardless of order', [r.ready, r.mismatched.map(x => x.found)], [false, ['e'.repeat(64)]]);
  }
  r = checkClosure(app, {available: [held(aTok), held(aTok), held(aWorker)]});
  same('identical duplicate copies do not block', r.ready, true);
  // deterministic order
  const shuffled = [...wf.dependencies].reverse();
  const w2 = {...wf, dependencies: shuffled};
  same('report bytes do not depend on dependency order', JSON.stringify(checkClosure(w2, {})), JSON.stringify(checkClosure(wf, {})));
  const many = {...app, dependencies: [...app.dependencies].reverse()};
  same('report bytes do not depend on dependency order (second shape)', JSON.stringify(checkClosure(many, {pinnedExecutables: []})), JSON.stringify(checkClosure(app, {pinnedExecutables: []})));
  r = checkClosure(load('live-feed'), {supportedProfiles: [{profile: 'provisional/cap/feed-read', version: '1'}]});
  same('service descriptor with no artifacts and no dependencies is ready', r.ready, true); }


// 6. the real fixtures are honest about their bytes: each pins the exact digest and size of the committed snapshot copy
{ const snaps = {'real-lantern-keeper': 'lantern-keeper-r1.json', 'real-ferry-clerk': 'ferry-clerk-r1.json', 'real-feed-cosmogenitor-v2': 'cosmogenitor-v2.json',
    'real-feed-cosmogenitor-v2-earlier': 'cosmogenitor-v2-earlier-1659GMT.json', 'real-feed-sonalon-v1': 'sonalon-discovery-v1.json'};
  for (const [fx, file] of Object.entries(snaps)) {
    const bytes = readFileSync(join(here, 'snapshots', file)), a = load(fx).artifacts[0];
    same(fx + ' pins the snapshot digest and size', [a.sha256, a.bytes], [createHash('sha256').update(bytes).digest('hex'), bytes.length]);
  }
  const x = load('real-feed-cosmogenitor-v2'), y = load('real-feed-cosmogenitor-v2-earlier');
  same('one logical feed at two times has one id and two revisions and digests', [x.resource.id === y.resource.id, x.resource.revision !== y.resource.revision, x.artifacts[0].sha256 !== y.artifacts[0].sha256], [true, true, true]);
  same('the same logical feed at two times is not the same resource', sameResource(x, y), false);
  same('the live-service descriptor pins no bytes', load('real-service-aiofourown-listings').artifacts, []); }
// SpeechT5: no composite digest is an artifact; every artifact is a real file with a unique role
{ const p = load('real-speecht5');
  same('speecht5 has the manifest and nine files', [p.artifacts.length, p.artifacts[0].role], [10, 'manifest']);
  same('speecht5 artifact roles are unique', new Set(p.artifacts.map(a => a.role)).size, 10);
  same('speecht5 artifacts all carry a readable name', p.artifacts.every(a => typeof a.name === 'string'), true); }
M('artifact name with parent segment', 'standalone-asset', d => { d.artifacts[0].name = '../x'; }, ['bad_name']);
M('artifact name absolute', 'standalone-asset', d => { d.artifacts[0].name = '/x'; }, ['bad_name']);
M('artifact name is optional', 'standalone-asset', d => { d.artifacts[0].name = 'images/portrait.png'; }, []);


// 7. gaps named by the independent review
M('optional-remote is not a capability need', 'private-model', d => { d.requires[0].need = 'optional-remote'; }, ['bad_requirement']);
M('executable service capability with no artifact is refused', 'live-feed', d => { d.resource.kind = 'executable'; d.runtime = {engine: 'x', version: '1'}; }, ['executable_needs_artifact']);
M('artifact name with dot segment', 'standalone-asset', d => { d.artifacts[0].name = 'a/./b'; }, ['bad_name']);
M('artifact name with backslash', 'standalone-asset', d => { d.artifacts[0].name = 'a\\b'; }, ['bad_name']);
M('artifact name with doubled slash', 'standalone-asset', d => { d.artifacts[0].name = 'a//b'; }, ['bad_name']);
M('artifact name too long', 'standalone-asset', d => { d.artifacts[0].name = 'x'.repeat(201); }, ['bad_name']);
M('artifact name with a space', 'standalone-asset', d => { d.artifacts[0].name = 'my file'; }, ['bad_name']);
M('public location for an unknown artifact', 'authored-metadata', d => { d.locations[0].artifact = SHA; }, ['location_unknown_artifact']);
M('empty crosswalk note on a partial entry', 'private-model', d => { d.crosswalk[0].note = ''; }, ['bad_crosswalk', 'partial_needs_note']);
M('derived data is inert only', 'real-feed-sonalon-v1', d => { d.resource.kind = 'executable'; d.runtime = {engine: 'x', version: '1'}; }, ['class_kind_mismatch']);
{ const a = clone(load('real-speecht5')), b = clone(load('real-speecht5')); b.artifacts.reverse();
  same('artifact order does not change identity', sameResource(a, b), true); }
{ const wf = load('workflow'), t = wf.dependencies[0];
  const w2 = {...wf, dependencies: [{...t, need: 'optional-remote'}, wf.dependencies[1]]};
  const r = checkClosure(w2, {available: [{id: t.id, revision: t.revision, sha256: 'f'.repeat(64), bytes: t.bytes, kind: t.kind}], supportedProfiles: [{profile: 'provisional/cap/text-generation', version: '0'}]});
  same('a mismatched held copy of an optional-remote dependency still blocks', [r.ready, r.mismatched.length], [false, 1]); }
same('the three feed fixtures are derived data and the presets are authored data',
  ['real-feed-cosmogenitor-v2', 'real-feed-cosmogenitor-v2-earlier', 'real-feed-sonalon-v1', 'real-lantern-keeper', 'real-ferry-clerk'].map(f => load(f).resource.class),
  ['derived-data', 'derived-data', 'derived-data', 'authored-data', 'authored-data']);


// 8. cyberplanetary's review: digest spelling and id conflicts
{ const hex = 'ab'.repeat(32);
  same('CP spelling converts to the canonical hex', fromCpDigest('sha256:' + hex), hex);
  same('canonical hex converts to the CP spelling', toCpDigest(hex), 'sha256:' + hex);
  same('conversion round-trips', fromCpDigest(toCpDigest(hex)), hex);
  same('bare hex is not the CP spelling', fromCpDigest(hex), null);
  same('uppercase is refused by the conversion', fromCpDigest('sha256:' + hex.toUpperCase()), null);
  same('short digest is refused by the conversion', toCpDigest('ab'), null);
  same('another algorithm prefix is refused by the conversion', fromCpDigest('sha512:' + hex), null);
  same('non-strings are refused by the conversion', [fromCpDigest(null), toCpDigest(7)], [null, null]); }
{ const a = load('distributor-a'), b = load('distributor-b');
  same('identical sets from two distributors are not a conflict', idConflicts([a, b]), []);
  const c = clone(b); c.artifacts[0].sha256 = 'c'.repeat(64);
  same('same id and revision with different bytes is a conflict', idConflicts([a, c]).map(x => [x.id, x.revision, x.variants.length]), [['resource:asset/example-portrait', 'v1', 2]]);
  same('the conflict names both digests', idConflicts([a, c])[0].variants.flatMap(v => v.sha256s).sort(), [a.artifacts[0].sha256, 'c'.repeat(64)].sort());
  same('conflict report does not depend on input order', JSON.stringify(idConflicts([a, c])), JSON.stringify(idConflicts([c, a])));
  const d = clone(c); d.resource.revision = 'v2';
  same('a different revision is not a conflict', idConflicts([a, d]), []);
  const e = clone(b); e.resource.kind = 'executable'; e.resource.class = 'model-resource'; e.runtime = {engine: 'x', version: '1'};
  const f = clone(a); f.resource.class = 'model-resource';
  same('same id, revision and bytes but another kind is a conflict', idConflicts([f, e]).length, 1);
  try { idConflicts([{}]); same('invalid descriptor refuses', 'ok', 'Refusal'); } catch (x) { same('invalid descriptor refuses', x instanceof Refusal, true); }
  same('a single descriptor has no conflict', idConflicts([a]), []); }


// 9. supplied versus not supplied (found by the second implementation)
{ const app = load('application-code'), [aModel, aTok, aFont, aWorker] = app.dependencies;
  const held = d => ({id: d.id, revision: d.revision, sha256: d.sha256, bytes: d.bytes, kind: d.kind, ...(d.role ? {role: d.role} : {})});
  const base = {available: [held(aTok), held(aWorker)]};
  same('null pins mean not supplied', checkClosure(app, {...base, pinnedExecutables: null}).ready, true);
  same('absent pins mean not supplied', checkClosure(app, base).ready, true);
  same('empty pins mean supplied and empty: executables are unpinned', checkClosure(app, {...base, pinnedExecutables: []}).ready, false);
  same('null runtimes mean not supplied', checkClosure(app, {...base, supportedRuntimes: null}).unsupportedRuntime, null);
  same('empty runtimes mean supplied and empty: the named runtime is unsupported', checkClosure(app, {...base, supportedRuntimes: []}).unsupportedRuntime, {engine: 'browser-es2022', version: '1'});
  same('null available and null profiles are empty', checkClosure(load('live-feed'), {available: null, supportedProfiles: null}).unsupportedRequired.length, 1);
  same('no second argument at all is allowed', checkClosure(load('contacts')).ready, true); }


// 10. second independent review of draft.4
M('public location on loopback ipv4', 'authored-metadata', d => { d.locations[0].value = 'https://127.0.0.1/x.json'; }, ['public_location_private_host']);
M('public location on ipv6 loopback', 'authored-metadata', d => { d.locations[0].value = 'https://[::1]/x.json'; }, ['public_location_private_host']);
M('public location on localhost', 'authored-metadata', d => { d.locations[0].value = 'https://localhost/x.json'; }, ['public_location_private_host']);
M('public location on localhost with a trailing dot', 'authored-metadata', d => { d.locations[0].value = 'https://localhost./x.json'; }, ['public_location_private_host']);
M('public location on a decimal ipv4 form of loopback', 'authored-metadata', d => { d.locations[0].value = 'https://2130706433/x.json'; }, ['public_location_private_host']);
M('public location on a private ipv4', 'authored-metadata', d => { d.locations[0].value = 'https://10.1.2.3/x.json'; }, ['public_location_private_host']);
M('public location on a 192.168 address', 'authored-metadata', d => { d.locations[0].value = 'https://192.168.0.5/x.json'; }, ['public_location_private_host']);
M('public location on link-local', 'authored-metadata', d => { d.locations[0].value = 'https://169.254.169.254/x.json'; }, ['public_location_private_host']);
M('public location on an ipv6 unique-local address', 'authored-metadata', d => { d.locations[0].value = 'https://[fd00::1]/x.json'; }, ['public_location_private_host']);
M('public location on a .local name', 'authored-metadata', d => { d.locations[0].value = 'https://printer.local/x.json'; }, ['public_location_private_host']);
M('a private location on a LAN address is allowed', 'private-model', d => { d.locations[0].value = 'https://192.168.1.20/models/m.gguf'; }, []);
M('a public location on a real host is allowed', 'authored-metadata', d => { d.locations[0].value = 'https://93.184.216.34/x.json'; }, []);
M('crosswalk may name all five systems', 'private-model', d => { d.crosswalk = ['t415', 't208', 't437', 't452', 'runtime-manifest'].map(system => ({system, ref: system + ' ref', correspondence: 'exact'})); }, []);
M('two locations may serve one artifact', 'authored-metadata', d => { d.locations.push({kind: 'https-url', value: 'https://mirror.example.net/x.json', artifact: d.artifacts[0].sha256}); }, []);
{ const d = clone(load('standalone-asset')); delete d.locations; delete d.rights;
  const p = projectPublic(d);
  same('a minimal descriptor projects with no text, locations or rights', [p.locations, 'rights' in p, 'title' in p], [[], false, false]); }
{ const m = load('private-model');
  same('supported runtimes supplied but the descriptor names none: not blocking', checkClosure(load('contacts'), {supportedRuntimes: []}).unsupportedRuntime, null);
  const wf = load('application-code'), tok = wf.dependencies[1];
  const r = checkClosure(wf, {available: [{id: tok.id, revision: tok.revision, sha256: tok.sha256, bytes: tok.bytes, kind: tok.kind}]});
  same('a held file without the role the descriptor names does not satisfy it', r.missing.some(x => x.id === tok.id && x.role === 'tokenizer'), true); }


// 11. draft.6: mediaType is part of artifact identity, name is a label (cyberplanetary's re-read)
{ const a = load('distributor-a'), b = clone(load('distributor-b'));
  b.artifacts[0].mediaType = 'application/octet-stream';
  same('same bytes under another mediaType are not the same resource', sameResource(a, b), false);
  same('same bytes under another mediaType are an id conflict', idConflicts([a, b]).map(x => [x.id, x.variants.length]), [['resource:asset/example-portrait', 2]]);
  const c = clone(load('distributor-b')); c.artifacts[0].name = 'other/name.png';
  same('a different artifact name is only a label: still the same resource', sameResource(a, c), true);
  same('a different artifact name is not a conflict', idConflicts([a, c]), []); }

console.log(fail ? `${fail} of ${n} checks FAILED` : `${n} checks passed`);
process.exit(fail ? 1 : 0);
