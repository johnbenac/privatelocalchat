/** Portable workflow contracts. Pure inspection and binding resolution; no execution or I/O. */
import {CONTENT_SCHEMA, checkJSON, validateSchema, validateContentRecords, createRegistry} from './content.mjs';
import {checkCompatibility} from './providers.mjs';

export const WORKFLOW_FORMAT = 'cosmogenitor/workflow/0';
/** Format 1 adds the presentation vocabulary (hero, stage, choice, advanced) and its rules. Format 0 stays valid and unchanged. */
export const WORKFLOW_FORMAT_1 = 'cosmogenitor/workflow/1';
const clone = value => JSON.parse(JSON.stringify(value));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value, key);
const text = value => typeof value === 'string' && value.trim().length > 0;
const key = value => JSON.stringify([value.id, value.version]);
const issue = (code, path, message) => ({code, path, message});
const string = {type: 'string', minLength: 1};
const strings = {type: 'array', items: string, uniqueItems: true};
const bool = {type: 'boolean'};
const array = items => ({type: 'array', items});
const record = (properties, required = [], additionalProperties = false) => ({type: 'object', properties, required, additionalProperties});
const identity = record({id: string, version: string}, ['id', 'version']);
const port = record({kind: string, many: bool, optional: bool, profiles: strings, definition: string, owner: string, context: string,
  media: string, role: string, default: true, constraints: record({min: {type: 'number'}, max: {type: 'number'},
    enum: {type: 'array', minItems: 1}, minItems: {type: 'integer', minimum: 0}, maxItems: {type: 'integer', minimum: 0}})}, ['kind']);
const ports = {type: 'object', additionalProperties: port};
const projection = record({mode: {enum: ['identity', 'author-intent', 'lived']}, paths: {type: 'array', items: {type: 'string'}, uniqueItems: true},
  instance: string}, ['mode']);
const binding = record({input: string, step: string, output: string, value: true, fallback: true, projection}, []);
const bindings = {type: 'object', additionalProperties: binding};
const condition = record({source: binding, operator: {enum: ['equals', 'present']}, value: true}, ['source', 'operator']);
const model = record({id: string, revision: string, parameterBindings: {type: 'object', additionalProperties: string},
  evidence: record({status: {enum: ['declared', 'tested']}, record: string}, ['status'])}, ['id', 'revision', 'evidence']);
const provider = record({kind: string, mode: {enum: ['sync', 'job']}, models: {...array(model), minItems: 1},
  requireTested: bool, parameters: bindings, parameterBindings: {type: 'object', additionalProperties: string},
  inputRoles: {type: 'object', additionalProperties: string}, locations: strings, adapter: identity},
['kind', 'mode', 'models', 'parameters', 'parameterBindings', 'inputRoles', 'locations', 'adapter']);
const receiver = record({adapter: identity, mode: {enum: ['sync', 'job']}, locations: strings, receiverIdentity: string},
  ['adapter', 'mode', 'locations']);
// Runtime validation selects the union branch by step mode and binding shape.
const targetPart = {type: ['string', 'object'], anyOf: [string, binding]};
const step = record({id: string, operation: {type: ['object', 'string'], anyOf: [identity, string]}, mode: {enum: ['local', 'human', 'provider', 'workflow', 'operation']},
  target: record({kind: targetPart, id: targetPart}, ['kind', 'id']), expectedRevision: binding, receiver, parameters: bindings,
  inputs: ports, outputs: ports, bindings, after: strings, when: condition, provider, workflow: identity,
  adapter: identity, config: {type: 'object'}, tiers: strings, review: record({required: bool, instruction: string}, ['required', 'instruction'])},
['id', 'operation', 'mode', 'inputs', 'outputs', 'bindings']);
const node = record({id: string, component: identity, title: string, guidance: string,
  bindings: {type: 'object', additionalProperties: record({source: binding, access: {enum: ['read', 'write']}}, ['source', 'access'])},
  actions: array(record({label: string, command: {enum: ['run', 'approve', 'reject', 'cancel', 'select']}, step: string}, ['label', 'command', 'step'])),
  when: condition, layout: {enum: ['stack', 'split', 'grid']}, children: array({$ref: '#/$defs/node'}),
  responsive: record({columns: {type: 'integer', minimum: 1, maximum: 4}, collapseBelow: {type: 'integer', minimum: 240, maximum: 1600}})},
['id', 'component', 'title', 'bindings', 'actions']);

/** Authoritative structural schema; distributed JSON is generated from this value. */
export const WORKFLOW_SCHEMA = record({format: {enum: [WORKFLOW_FORMAT, WORKFLOW_FORMAT_1]}, identity, title: string, summary: string,
  dependencies: array(record({id: string, version: string, required: bool}, ['id', 'version', 'required'])),
  inputs: ports, outputs: ports, result: bindings, steps: array(step),
  tiers: {...strings, minItems: 1}, resources: array(record({id: string, sha256: string, mediaType: string,
    size: {type: 'integer', minimum: 0}, purpose: string}, ['id', 'sha256', 'mediaType', 'size', 'purpose'])),
  extensions: array(record({kind: {enum: ['operation', 'component', 'adapter', 'semantic']}, id: string,
    version: string, required: bool, contract: {type: 'object'}, metadata: true}, ['kind', 'id', 'version', 'required', 'contract'])),
  presentation: record({layout: {enum: ['stack', 'split', 'grid']}, children: array({$ref: '#/$defs/node'}),
    eyebrow: string, emptyText: string, primaryLabel: string, runsHere: string,
    states: record(Object.fromEntries(['empty', 'error', 'progress', 'unsupported', 'review'].map(k => [k, string])),
      ['empty', 'error', 'progress', 'unsupported', 'review'])}, ['layout', 'children', 'states']), metadata: true},
['format', 'identity', 'title', 'summary', 'dependencies', 'inputs', 'outputs', 'result', 'steps', 'tiers', 'extensions', 'presentation']);
WORKFLOW_SCHEMA.$schema = 'https://json-schema.org/draft/2020-12/schema';
WORKFLOW_SCHEMA.$id = 'urn:cosmogenitor:workflow:0';
WORKFLOW_SCHEMA.$defs = {node};

const scalarKinds = ['string', 'number', 'boolean', 'json'];
const collections = {subject: 'subjects', aspect: 'aspects', expression: 'expressions', asset: 'assets',
  reference: 'references', context: 'contexts', judgment: 'judgments', instance: 'instances'};
const tiers = ['phone', 'laptop', 'own-server', 'spark', 'platform'];
const p = (kind, extra = {}) => ({kind, ...extra});
export const CORE_WORKFLOW_CATALOG = {
  operations: [
    {id: 'core:edit', version: '0', modes: ['human'], inputs: {current: p('$T', {optional: true}), instruction: p('string')}, outputs: {result: p('$T')}},
    {id: 'core:study', version: '0', modes: ['human'], inputs: {candidates: p('$T', {many: true})}, outputs: {notes: p('string')}},
    {id: 'core:select', version: '0', modes: ['human'], actions: ['select'], inputs: {candidates: p('$T', {many: true})}, outputs: {selected: p('$T')}},
    {id: 'core:review', version: '0', modes: ['human'], actions: ['approve', 'reject'], inputs: {candidate: p('$T')}, outputs: {approved: p('boolean')}},
    {id: 'core:provider', version: '0', modes: ['provider'], dynamic: true},
    {id: 'core:operation', version: '0', modes: ['operation'], dynamic: true},
    {id: 'core:workflow', version: '0', modes: ['workflow'], dynamic: true},
    {id: 'core:project', version: '0', modes: ['local'], inputs: {source: p('$T')}, outputs: {result: p('$U')}}
  ],
  components: [
    {id: 'core:section', version: '0', slots: {}},
    {id: 'core:field', version: '0', slots: {value: {kinds: scalarKinds, many: false, access: ['read', 'write']}}},
    {id: 'core:subject-editor', version: '0', slots: {value: {kinds: ['subject', 'aspect'], many: false, access: ['read', 'write']}}},
    {id: 'core:reference-board', version: '0', slots: {items: {kinds: ['reference'], many: true, access: ['read', 'write']}}},
    {id: 'core:comparison', version: '0', slots: {candidates: {kinds: ['expression', 'asset', 'subject'], many: true, access: ['read']}}},
    {id: 'core:audition', version: '0', slots: {candidates: {kinds: ['expression', 'asset'], media: 'audio', many: true, access: ['read']}}},
    {id: 'core:timeline', version: '0', slots: {result: {kinds: ['expression', 'asset'], media: 'video', many: false, access: ['read']}}},
    {id: 'core:review', version: '0', slots: {candidate: {kinds: [...scalarKinds, ...Object.keys(collections)], access: ['read']}}},
    {id: 'core:answer', version: '0', slots: {}},
    {id: 'core:status', version: '0', slots: {}},
    {id: 'core:results', version: '0', slots: {result: {kinds: [...scalarKinds, ...Object.keys(collections)], access: ['read']}}},
    // Format 1 vocabulary (version 1): containers and one enumeration control; their rules are enforced in formatOneRules.
    {id: 'core:hero', version: '1', slots: {}},
    {id: 'core:stage', version: '1', slots: {}},
    {id: 'core:choice', version: '1', slots: {value: {kinds: ['string'], many: false, access: ['read', 'write']}}},
    {id: 'core:advanced', version: '1', slots: {}}
  ], adapters: [], semantics: []
};
function freeze(value) { if (value && typeof value === 'object') { for (const item of Object.values(value)) freeze(item); Object.freeze(value); } return value; }
freeze(WORKFLOW_SCHEMA); freeze(CORE_WORKFLOW_CATALOG);
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
const canonical = value => Array.isArray(value) ? value.map(canonical) : object(value) ?
  Object.fromEntries(Object.keys(value).sort().map(k => [k, canonical(value[k])])) : value;
const cleanType = value => Object.fromEntries(Object.entries(value).filter(([k]) => !['default', 'constraints', 'optional', 'many'].includes(k)));
function assignable(source, target) {
  return source.kind === target.kind && !!source.many === !!target.many &&
    (!source.optional || !!target.optional || own(source, 'default')) &&
    (!target.media || target.media === source.media) && (!target.role || target.role === source.role) &&
    (!target.definition || target.definition === source.definition) &&
    (target.profiles || []).every(id => source.profiles?.includes(id));
}
function catalogFor(options, errors) {
  const result = clone(CORE_WORKFLOW_CATALOG);
  if (options.catalog === undefined) return result;
  const unsafe = checkJSON(options.catalog); if (unsafe.length || !object(options.catalog)) { errors.push(...unsafe, issue('catalog', '', 'Supply a data-only installed contract catalog.')); return result; }
  for (const group of Object.keys(result)) {
    const entries = options.catalog[group] || [];
    if (!Array.isArray(entries)) { errors.push(issue('catalog', group, 'Catalog entries must be lists.')); continue; }
    for (const entry of entries) {
      if (!object(entry) || !text(entry.id) || !text(entry.version) || result[group].some(e => key(e) === key(entry))) { errors.push(issue('catalog', group, 'Installed extension identities must be unique and exact.')); continue; }
      const signature = group === 'operations' ? record({id: string, version: string, modes: strings, actions: strings, dynamic: bool, inputs: ports, outputs: ports}, ['id', 'version', 'modes', 'inputs', 'outputs']) : group === 'components' ?
        record({id: string, version: string, slots: {type: 'object', additionalProperties: record({kinds: strings, many: bool, media: string, access: strings}, ['kinds', 'access'])}}, ['id', 'version', 'slots']) : record({id: string, version: string, contract: true}, ['id', 'version']);
      if (validateSchema(entry, signature).errors.length) { errors.push(issue('catalog', group, 'Supply a complete operation signature, component slots, or adapter identity.')); continue; }
      result[group].push(clone(entry));
    }
  }
  return result;
}
function structural(pkg) {
  const unsafe = checkJSON(pkg); if (unsafe.length) return unsafe;
  const errors = validateSchema(pkg, WORKFLOW_SCHEMA).errors;
  function portable(v, path = '') {
    if (!v || typeof v !== 'object') return;
    for (const [k, child] of Object.entries(v)) {
      if (/^(?:api[_-]?key|authorization|password|secret|credentials?|access[_-]?token|refresh[_-]?token|token|endpoint|base[_-]?url|service[_-]?url|providerConfig|connectionConfig)$/iu.test(k) ||
          /(?:url|uri|hostname|host|locator|endpoint)$/iu.test(k) && typeof child === 'string' && /^(?:https?|wss?):\/\//iu.test(child)) errors.push(issue('not-portable', `${path}/${k}`, 'Keep credentials, provider configuration and live service locators outside workflow packages.'));
      portable(child, `${path}/${k}`);
    }
  }
  portable(pkg); return errors;
}

/** Validate one package plus an explicitly supplied dependency set; never fetch missing packages. */

const V1 = {hero: 'core:hero', stage: 'core:stage', choice: 'core:choice', advanced: 'core:advanced'};
const isV1 = (node, name) => node.component.id === V1[name] && node.component.version === '1';
const usesV1 = nodes => nodes.some(n => Object.keys(V1).some(name => isV1(n, name)) || usesV1(n.children || []));
/** Format 1 presentation rules, stated in plain words naming the part and what to do. Format 0 packages never reach the strict rules. */
function formatOneRules(pkg, fail) {
  const top = pkg.presentation.children, optional = ['eyebrow', 'emptyText', 'primaryLabel', 'runsHere'].filter(k => own(pkg.presentation, k));
  if (pkg.format !== WORKFLOW_FORMAT_1) {
    if (usesV1(top)) fail('presentation-format', 'presentation', 'This package uses the hero, stage, choice or advanced parts, which belong to format 1. Set its format to "' + WORKFLOW_FORMAT_1 + '".');
    for (const k of optional) fail('presentation-format', `presentation/${k}`, 'The presentation word "' + k + '" belongs to format 1. Set the package format to "' + WORKFLOW_FORMAT_1 + '".');
    return;
  }
  const stages = top.filter(n => isV1(n, 'stage'));
  if (stages.length !== 1) fail('stage-count', 'presentation', stages.length ? 'This presentation has ' + stages.length + ' stages; it needs exactly one: the one place where the person types and presses the main button.' : 'This presentation has no stage; it needs exactly one: the one place where the person types and presses the main button.');
  const heroes = top.filter(n => isV1(n, 'hero'));
  if (heroes.length > 1) fail('hero-count', 'presentation', 'This presentation has ' + heroes.length + ' hero parts; use at most one.');
  else if (heroes.length === 1 && !isV1(top[0], 'hero')) fail('hero-position', `presentation/${heroes[0].id}`, 'Move the hero part "' + heroes[0].title + '" to the first place: it is the invitation people see first.');
  const nested = (nodes, name, inside = false) => nodes.flatMap(n => (isV1(n, name) && inside ? [n] : []).concat(nested(n.children || [], name, inside || true)));
  for (const n of nested(top, 'stage')) fail('stage-nested', `presentation/${n.id}`, 'The stage "' + n.title + '" sits inside another part; the stage must be at the top level.');
  const walk = (nodes, zone) => { for (const n of nodes) {
    const here = isV1(n, 'stage') ? 'stage' : isV1(n, 'advanced') ? 'advanced' : zone;
    const writes = Object.entries(n.bindings).filter(([, b]) => b.access === 'write');
    if (writes.length && here !== 'stage' && here !== 'advanced') fail('field-outside-stage', `presentation/${n.id}`, 'The field "' + n.title + '" is outside the stage. Move it into the stage, or into an advanced part if it is technical.');
    if (isV1(n, 'choice')) {
      if (here !== 'stage') fail('choice-outside-stage', `presentation/${n.id}`, 'The choice "' + n.title + '" must be inside the stage.');
      const input = n.bindings.value?.source?.input, type = input && pkg.inputs[input];
      if (!type || !Array.isArray(type.constraints?.enum) || !type.constraints.enum.length) fail('choice-options', `presentation/${n.id}`, 'The choice "' + n.title + '" needs an input that lists its options: add "constraints": {"enum": [...]} to that input.');
    }
    walk(n.children || [], here);
  } };
  walk(top, 'top');
}

export function validateWorkflow(pkg, options = {}) {
  const errors = structural(pkg), warnings = [], unsupported = [], order = [];
  if (errors.length) return {valid: false, supported: false, executionReady: false, errors, warnings, unsupported, order};
  if (!object(options)) return {valid: false, supported: false, executionReady: false, errors: [issue('options', '', 'Supply inspection options as a record.')], warnings, unsupported, order};
  const catalog = catalogFor(options, errors), packages = options.packages || [];
  const packageSafe = Array.isArray(packages) && !checkJSON(packages).length;
  if (!packageSafe) errors.push(issue('dependencies', '', 'Supply dependency packages as data-only list.'));
  const all = new Map([[key(pkg.identity), pkg]]), available = packageSafe ? packages : [];
  for (const dep of available) {
    const failures = structural(dep); if (failures.length) { errors.push(...failures.map(e => ({...e, path: `/packages${e.path}`}))); continue; }
    const id = key(dep.identity); if (all.has(id)) errors.push(issue('duplicate-package', id, 'Package identity/version must be unambiguous.')); else all.set(id, dep);
  }
  const analyzed = new Set();
  function analyze(current, trail = []) {
    const packageKey = key(current.identity);
    if (trail.includes(packageKey)) { errors.push(issue('composition-cycle', packageKey, 'Subworkflow dependencies must be acyclic.')); return; }
    if (analyzed.has(packageKey)) return; analyzed.add(packageKey);
    const prefix = packageKey;
    const fail = (code, path, message) => errors.push(issue(code, `${prefix}/${path}`, message));
    const block = (code, path, message) => unsupported.push(issue(code, `${prefix}/${path}`, message));
    const safeId = id => text(id) && !['__proto__', 'constructor', 'prototype'].includes(id) && !id.startsWith('sha256:');
    const localId = id => safeId(id) && /^[A-Za-z][A-Za-z0-9._-]*$/u.test(id);
    if (!safeId(current.identity.id) || !current.identity.id.includes(':')) fail('identity', 'identity', 'Use a namespaced package identity independent from content hashes.');
    if (current.tiers.some(t => !tiers.includes(t))) block('device-tier', 'tiers', 'Unknown device tier requires explicit support.');
    const deps = new Map();
    for (const d of current.dependencies) {
      if (deps.has(key(d))) fail('duplicate-dependency', 'dependencies', 'Dependency identities must be unique.'); deps.set(key(d), d);
      if (!all.has(key(d))) (d.required ? block : (code, path, message) => warnings.push(issue(code, `${prefix}/${path}`, message)))('missing-dependency', 'dependencies', 'Install this exact package dependency before use.');
      else analyze(all.get(key(d)), [...trail, packageKey]);
    }
    const steps = new Map();
    for (const s of current.steps) { if (!localId(s.id) || steps.has(s.id)) fail('step-id', 'steps', 'Step IDs must be safe unique local names without composition path separators.'); steps.set(s.id, s); }
    const edges = new Map(current.steps.map(s => [s.id, new Set()]));
    function validatePort(type, path) {
      if (![...scalarKinds, ...Object.keys(collections)].includes(type.kind)) block('port-kind', path, 'Install semantics for this unfamiliar port kind.');
      if (type.profiles && type.kind !== 'subject') fail('port-type', path, 'Profiles qualify subject ports.');
      if (type.definition && type.kind !== 'aspect') fail('port-type', path, 'Definitions qualify aspect ports.');
      if (type.media && !['asset', 'expression', 'reference'].includes(type.kind)) fail('port-type', path, 'Media qualifies representation, expression or reference ports.');
      if (type.constraints?.min > type.constraints?.max || type.constraints?.minItems > type.constraints?.maxItems) fail('constraints', path, 'Minimum exceeds maximum.');
      if (own(type, 'default') && !literalMatches(type.default, type, null)) fail('default', path, 'Default must match its declared type; content references require runtime library checking.');
    }
    function sourceType(binding, path, consumer) {
      const count = ['input', 'step', 'value'].filter(k => own(binding, k)).length;
      if (count !== 1 || (!!binding.step !== !!binding.output) || (binding.output && !binding.step)) { fail('binding', path, 'Choose exactly an input, step/output, or literal source.'); return null; }
      let type;
      if (binding.input) { type = current.inputs[binding.input]; if (!type) fail('binding-reference', path, 'Workflow input does not exist.'); }
      if (binding.step) {
        const producer = steps.get(binding.step); type = producer?.outputs[binding.output];
        if (!type) fail('binding-reference', path, 'Step output does not exist.');
        else { if (consumer) edges.get(consumer)?.add(binding.step); type = {...type, optional: !!type.optional || !!producer.when}; }
      }
      if (own(binding, 'fallback')) {
        if (!type || !literalMatches(binding.fallback, {...type, optional: false}, null)) fail('fallback', path, 'Fallback must match the source type.');
        if (type) type = {...type, optional: false};
      }
      if (binding.projection && (!type || !['subject', 'aspect'].includes(type.kind))) fail('projection', path, 'Only subject/aspect bindings have content projections.');
      if (binding.projection) {
        const spec = binding.projection;
        if (spec.mode === 'identity' ? spec.paths !== undefined || spec.instance !== undefined :
          !spec.paths?.length || (spec.mode === 'lived' ? !spec.instance : spec.instance !== undefined)) fail('projection', path, 'Identity carries only an ID; authored/lived projection requires paths and only lived projection names an instance.');
      }
      return type;
    }
    function bind(binding, target, path, consumer) {
      const source = sourceType(binding, path, consumer);
      if (own(binding, 'value')) { if (!literalMatches(binding.value, target, null)) fail('binding-type', path, 'Literal does not match the target port.'); }
      else if (source && !assignable(source, target)) fail('binding-type', path, 'Source kind, cardinality, optionality, semantic role or qualifiers do not satisfy target.');
    }
    function when(condition, path, consumer) {
      if (!condition) return;
      const source = sourceType(condition.source, `${path}/source`, consumer);
      if (condition.source.projection) fail('condition', path, 'Conditions test typed values or presence, not implicit content projections.');
      if (condition.operator === 'equals' && (!own(condition, 'value') || !source || !scalarKinds.slice(0, 3).includes(source.kind) || !literalMatches(condition.value, {...source, optional: false}, null))) fail('condition', path, 'Equality compares a declared scalar source with a matching literal.');
      if (condition.operator === 'present' && own(condition, 'value')) fail('condition', path, 'Presence conditions have no comparison literal.');
    }
    for (const [name, type] of Object.entries(current.inputs)) validatePort(type, `inputs/${name}`);
    for (const [name, type] of Object.entries(current.outputs)) validatePort(type, `outputs/${name}`);
    for (const s of current.steps) {
      const path = `steps/${s.id}`, external = s.mode === 'operation';
      const operationIdentity = external ? {id: 'core:operation', version: '0'} : s.operation;
      if (external ? typeof s.operation !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(s.operation) || s.operation === 'infer' : validateSchema(s.operation, identity).errors.length) {
        fail('operation-mode', path, 'Use an operation word for receivers and an exact operation identity for other steps.');
        continue;
      }
      const operation = catalog.operations.find(o => key(o) === key(operationIdentity));
      if (s.tiers?.some(t => !tiers.includes(t) || !current.tiers.includes(t))) fail('device-tier', path, 'Step tiers must be understood package tiers.');
      for (const [name, type] of [...Object.entries(s.inputs), ...Object.entries(s.outputs)]) validatePort(type, `${path}/ports/${name}`);
      if (!operation) block('missing-operation', path, 'Install the exact reusable operation contract and implementation.');
      if (!CORE_WORKFLOW_CATALOG.operations.some(o => key(o) === key(operationIdentity)) && !current.extensions.some(e => e.kind === 'operation' && e.required && key(e) === key(s.operation))) fail('operation-declaration', path, 'Custom operations need a required exact portable signature declaration.');
      if (operation && !operation.modes.includes(s.mode)) fail('operation-mode', path, 'Operation does not support this mode.');
      else if (operation && !operation.dynamic) {
        const vars = new Map();
        for (const group of ['inputs', 'outputs']) {
          for (const name of Object.keys(s[group])) if (!own(operation[group], name)) fail('operation-port', path, 'Operation does not declare this port.');
          for (const [name, type] of Object.entries(operation[group])) {
            const actual = s[group][name]; if (!actual) { fail('operation-port', path, 'Declare every operation port, including optional typed ports.'); continue; }
            if (!!type.many !== !!actual.many || !!type.optional !== !!actual.optional) fail('operation-signature', path, 'Operation port cardinality/optionality differs.');
            if (type.kind.startsWith('$')) { const previous = vars.get(type.kind); if (previous && !same(previous, cleanType(actual))) fail('operation-signature', path, 'Generic input/output types must agree.'); else vars.set(type.kind, cleanType(actual)); }
            else if (type.kind !== actual.kind) fail('operation-signature', path, 'Operation port type differs.');
          }
        }
      }
      for (const [name, type] of Object.entries(s.inputs)) {
        if (type.owner && (!['aspect', 'expression', 'binding'].includes(type.kind) || s.inputs[type.owner]?.kind !== 'subject' || s.inputs[type.owner]?.many)) fail('port-owner', path, 'Owner qualifier names a scalar subject input in this step.');
        if (type.context && (s.inputs[type.context]?.kind !== 'context' || s.inputs[type.context]?.many)) fail('port-context', path, 'Context qualifier names a scalar context input in this step.');
        const b = s.bindings[name]; if (!b && !type.optional && !own(type, 'default')) fail('missing-binding', `${path}/${name}`, 'Required step input needs an explicit binding.');
        if (b) bind(b, type, `${path}/${name}`, s.id);
      }
      for (const name of Object.keys(s.bindings)) if (!own(s.inputs, name)) fail('binding-reference', path, 'Binding names an undeclared step input.');
      for (const id of s.after || []) if (!steps.has(id)) fail('step-reference', path, 'Ordering dependency does not exist.'); else edges.get(s.id).add(id);
      when(s.when, `${path}/when`, s.id);
      if (s.review && (s.mode !== 'human' || !s.review.required)) fail('review', path, 'Review points are explicit required human pauses.');
      if ((s.mode === 'provider') !== !!s.provider || (s.mode === 'workflow') !== !!s.workflow) fail('execution', path, 'Provider/subworkflow declarations must match the execution mode.');
      if (external !== !!s.receiver || external !== !!s.target ||
          (!external && (s.expectedRevision || s.parameters)) || (external && s.adapter)) fail('execution', path, 'Receiver and target declarations belong to operation steps.');
      if (external && s.receiver && s.target) {
        if (!s.receiver.locations.length || s.receiver.locations.some(l => !['device', 'lan', 'own-endpoint', 'external', 'platform', 'peer'].includes(l))) fail('receiver-location', path, 'Declare supported receiver locations.');
        if (Object.keys(s.outputs).length !== 1 || s.outputs.result?.kind !== 'json' || s.outputs.result.many) fail('operation-output', path, 'Declare the typed receiver result as a result JSON port.');
        for (const [name, b] of [...Object.entries(s.target), ['expectedRevision', s.expectedRevision], ...Object.entries(s.parameters || {})]) {
          if (b === undefined || (typeof b === 'string' && own(s.target, name))) continue;
          if (!object(b) || validateSchema(b, binding).errors.length || b.projection) { fail('operation-binding', path, 'Bind operation fields to plain values.'); continue; }
          sourceType(b, `${path}/${name}`, s.id);
        }
      }
      const adapter = s.receiver?.adapter || s.provider?.adapter || s.adapter;
      if ((s.operation.id === 'core:project' || s.mode === 'provider') && !adapter) fail('adapter', path, 'Projection/provider steps require an exact adapter contract.');
      if (adapter) {
        const declaration = current.extensions.find(e => e.kind === 'adapter' && key(e) === key(adapter) && e.required);
        if (!declaration) fail('adapter-declaration', path, 'Every used adapter needs an exact required data-only extension contract.');
        else if (declaration.contract.mode !== (external ? 'operation' : s.provider ? 'provider' : 'local') || (s.provider && declaration.contract.kind !== s.provider.kind)) fail('adapter-contract', path, 'Adapter mode/capability must match this operation.');
      }
      if (s.provider) {
        const provider = s.provider;
        if (!provider.locations.length || provider.locations.some(l => !['device', 'lan', 'own-endpoint', 'external', 'platform', 'peer'].includes(l))) fail('provider-location', path, 'Declare supported provider locations.');
        const models = new Set(); for (const m of provider.models) {
          const id = JSON.stringify([m.id, m.revision]); if (models.has(id)) fail('model', path, 'Compatible exact model revisions must be distinct.'); models.add(id);
          if (m.evidence.status === 'tested' && !m.evidence.record) fail('model-evidence', path, 'Tested compatibility needs an evidence record, whose adequacy still requires review.');
        }
        for (const [name, role] of Object.entries(provider.inputRoles)) if (!s.inputs[name] || s.inputs[name].role !== role) fail('semantic-role', path, 'Every model input role must match its explicitly typed input port.');
        for (const [name, type] of Object.entries(s.inputs)) {
          if (type.role && provider.inputRoles[name] !== type.role) fail('semantic-role', path, 'Every semantic input needs an explicit model role binding.');
          if (['subject', 'aspect'].includes(type.kind) && (!s.bindings[name]?.projection || (type.kind === 'subject' && s.bindings[name].projection.mode !== 'identity'))) fail('unsafe-content-projection', path, 'Providers receive subject IDs only or explicitly selected safe aspect projections.');
        }
        const names = Object.keys(provider.parameters);
        for (const mapping of [provider.parameterBindings, ...provider.models.filter(m => m.parameterBindings).map(m => m.parameterBindings)]) {
          const targets = Object.values(mapping);
          if (!same([...names].sort(), Object.keys(mapping).sort()) || new Set(targets).size !== targets.length) fail('parameter-binding', path, 'Bind every workflow parameter exactly once to a distinct provider parameter.');
        }
        for (const [name, b] of Object.entries(provider.parameters)) {
          const type = sourceType(b, `${path}/parameters/${name}`, s.id);
          if (type && (!scalarKinds.slice(0, 3).includes(type.kind) || type.many || type.optional)) fail('parameter-type', path, 'Provider parameters must be present scalars.');
          if (b.projection) fail('parameter-type', path, 'Content projections are provider inputs, not scalar parameters.');
        }
      }
      if (s.workflow) {
        if (!deps.has(key(s.workflow))) fail('undeclared-dependency', path, 'Subworkflow must name an exact declared dependency.');
        const child = all.get(key(s.workflow));
        if (child) {
          if (!same(child.inputs, s.inputs) || !same(child.outputs, s.outputs)) fail('composition-signature', path, 'Subworkflow step ports must match the package input/output contract exactly.');
        } else block('missing-subworkflow', path, 'Install the exact child package; no replacement is selected.');
      }
    }
    const visited = new Set(), visiting = new Set();
    function visit(id) { if (visiting.has(id)) { fail('step-cycle', id, 'Data/order/condition dependencies must be acyclic.'); return; } if (visited.has(id)) return; visiting.add(id); for (const dep of edges.get(id) || []) visit(dep); visiting.delete(id); visited.add(id); if (current === pkg) order.push(id); }
    for (const id of [...steps.keys()].sort()) visit(id);
    for (const [name, type] of Object.entries(current.outputs)) { if (!current.result[name]) fail('result-binding', name, 'Workflow outputs need explicit result bindings.'); else bind(current.result[name], type, `result/${name}`); }
    for (const name of Object.keys(current.result)) if (!current.outputs[name]) fail('result-binding', name, 'Result names an undeclared output.');
    const extensions = new Set();
    for (const ext of current.extensions) {
      const id = `${ext.kind}/${key(ext)}`; if (extensions.has(id)) fail('extension', id, 'Extension declarations must be unique.'); extensions.add(id);
      const group = {operation: 'operations', component: 'components', adapter: 'adapters', semantic: 'semantics'}[ext.kind];
      const found = catalog[group].find(e => key(e) === key(ext));
      if (!found && ext.kind === 'adapter' && ext.required) {
        block('missing-adapter', id, `Required adapter ${ext.id} (version ${ext.version}) is unavailable on this device.`);
      } else if (!found) (ext.required ? block : (code, path, message) => warnings.push(issue(code, `${prefix}/${path}`, message)))('unsupported-extension', id, 'Extension data retained; its semantics are not installed.');
      else if (!same(ext.contract, found.contract || Object.fromEntries(Object.entries(found).filter(([k]) => !['id', 'version'].includes(k))))) fail('extension-contract', id, 'Package declaration differs from the installed reusable extension contract.');
    }
    const uiIds = new Set();
    function presentation(nodes) { for (const n of nodes) {
      if (!localId(n.id) || uiIds.has(n.id)) fail('presentation-id', n.id, 'Presentation IDs must be safe unique local names.'); uiIds.add(n.id);
      const component = catalog.components.find(c => key(c) === key(n.component));
      if (!component) block('missing-component', n.id, 'Install this reusable component; there is no special workflow screen fallback.');
      if (!CORE_WORKFLOW_CATALOG.components.some(c => key(c) === key(n.component)) && !current.extensions.some(e => e.kind === 'component' && e.required && key(e) === key(n.component))) fail('component-declaration', n.id, 'Custom components need a required exact portable slot contract.');
      if (n.component.id === 'core:answer' && n.component.version === '0') {
        const runs = n.actions.filter(a => a.command === 'run'), cancels = n.actions.filter(a => a.command === 'cancel');
        if (Object.keys(n.bindings).length) fail('answer-bindings', n.id, 'A human answer view derives fields from the targeted step outputs and has no bound data slots.');
        if (runs.length !== 1 || cancels.length > 1 || n.actions.length !== runs.length + cancels.length || cancels.some(a => a.step !== runs[0]?.step)) fail('answer-actions', n.id, 'Declare exactly one human run action and optionally one cancel for that same step.');
        if (runs.length === 1) {
          const target = steps.get(runs[0].step), operation = target && catalog.operations.find(o => key(o) === key(target.operation));
          if (!target || target.mode !== 'human') fail('answer-target', n.id, 'An answer view must target a declared human step.');
          else if (!operation) block('answer-operation', n.id, 'Install the exact human operation contract before answering this step.');
          else if (!operation.modes.includes('human')) fail('answer-operation', n.id, 'The installed operation does not declare human execution.');
        }
      }
      for (const [slot, b] of Object.entries(n.bindings)) {
        const type = sourceType(b.source, `presentation/${n.id}/${slot}`), contract = component?.slots[slot];
        if (component && !contract) fail('component-slot', n.id, 'Component does not declare this binding slot.');
        if (type && contract && (!contract.kinds.includes(type.kind) || (contract.many !== undefined && contract.many !== !!type.many) || (contract.media && type.media !== contract.media) || !contract.access.includes(b.access))) fail('component-type', n.id, 'Component slot kind/media/cardinality/access does not accept this source.');
        if (own(b.source, 'value')) fail('component-binding', n.id, 'Component data slots bind typed ports, not untyped literals.');
        if (b.access === 'write' && !b.source.input) fail('component-write', n.id, 'Writable slots edit declared workflow inputs; engine outputs remain owned by steps.');
        if (b.source.projection) fail('component-binding', n.id, 'UI slots edit/view content by typed ID, not provider projections.');
      }
      for (const action of n.actions) {
        const target = steps.get(action.step);
        if (!target) fail('action-reference', n.id, 'Component action must name a declared step.');
        else if (['approve', 'reject'].includes(action.command) && !target.review) fail('action-type', n.id, 'Approval actions require a declared human review point.');
        else if (['select', 'approve', 'reject'].includes(action.command) && !catalog.operations.find(o => key(o) === key(target.operation))?.actions?.includes(action.command)) fail('action-type', n.id, 'Action requires an operation contract that declares this typed human command.');
      }
      when(n.when, `presentation/${n.id}/when`); presentation(n.children || []);
    } }
    presentation(current.presentation.children);
    formatOneRules(current, fail);
    const resources = new Set();
    for (const resource of current.resources || []) { if (resources.has(resource.id) || !safeId(resource.id) || !/^sha256:[a-f0-9]{64}$/u.test(resource.sha256) || !Number.isSafeInteger(resource.size)) fail('resource', resource.id, 'Resources require unique stable IDs, exact SHA-256 and safe byte lengths.'); resources.add(resource.id); }
  }
  analyze(pkg);
  return {valid: !errors.length, supported: !unsupported.length, executionReady: !errors.length && !unsupported.length,
    errors, warnings, unsupported, order: [...new Set(order)]};
}

function pointer(value, path) {
  if (typeof path !== 'string' || (path && !path.startsWith('/')) || /~(?![01])/u.test(path)) return {found: false};
  for (const part of path === '' ? [] : path.slice(1).split('/').map(p => p.replace(/~1/g, '/').replace(/~0/g, '~'))) {
    if (['__proto__', 'constructor', 'prototype'].includes(part) || !value || typeof value !== 'object' || !own(value, part)) return {found: false}; value = value[part];
  }
  return {found: true, value};
}
function contentIndex(document) {
  const index = new Map();
  for (const [kind, collection] of Object.entries(collections)) if (kind !== 'aspect') for (const item of document[collection] || []) {
    index.set(item.id, {kind, value: item}); if (kind === 'subject') for (const aspect of item.aspects || []) index.set(aspect.id, {kind: 'aspect', value: aspect, owner: item});
  }
  return index;
}
function literalMatches(value, type, index) {
  if (value === undefined) return !!type.optional;
  if (type.many) return Array.isArray(value) && value.every(v => literalMatches(v, {...type, many: false}, index)) &&
    (!own(type.constraints || {}, 'minItems') || value.length >= type.constraints.minItems) && (!own(type.constraints || {}, 'maxItems') || value.length <= type.constraints.maxItems);
  let valid = false;
  if (scalarKinds.includes(type.kind)) valid = type.kind === 'json' || (typeof value === type.kind && (type.kind !== 'number' || Number.isFinite(value)));
  else if (collections[type.kind]) {
    valid = typeof value === 'string' && /^[a-z][a-z0-9.-]*:[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(value) && !value.startsWith('sha256:');
    if (valid && index) { const entry = index.get(value); valid = entry?.kind === type.kind &&
      (!type.definition || entry.value.definition === type.definition) && (type.profiles || []).every(p => entry.value.profiles?.includes(p)) &&
      (entry.kind !== 'reference' || !type.role || entry.value.role === type.role);
      if (valid && type.media) {
        const media = (entry, seen = new Set()) => {
          if (!entry || seen.has(entry.value.id)) return false; seen.add(entry.value.id);
          if (entry.kind === 'asset') return entry.value.mediaType?.startsWith(`${type.media}/`);
          if (entry.kind === 'expression') return (entry.value.assets || []).some(id => media(index.get(id), seen));
          if (entry.kind === 'reference') return media(index.get(entry.value.target), seen);
          return false;
        };
        valid = media(entry);
      }
    }
  }
  const rule = type.constraints || {};
  return valid && (!own(rule, 'min') || typeof value === 'number' && value >= rule.min) &&
    (!own(rule, 'max') || typeof value === 'number' && value <= rule.max) && (!rule.enum || rule.enum.some(v => same(v, value)));
}

/** Advisory bounded matching against an already validated retained library snapshot. */
export const WORKFLOW_VALUE_LIMITS = Object.freeze({lookups: 64, bytes: 16 * 1024 * 1024});
export async function matchesWorkflowValue(value, type, options = {}) {
  const errors = [], result = () => ({matches: !errors.length, errors});
  if (checkJSON(type).length || validateSchema(type, port).errors.length) return {matches: false, errors: [issue('value-type', '', 'Supply a declared plain workflow port type.')]};
  type = clone(type);
  if (![...scalarKinds, ...Object.keys(collections)].includes(type.kind)) errors.push(issue('port-kind', '', 'This unfamiliar port kind has no installed matching semantics.'));
  if (type.profiles && type.kind !== 'subject' || type.definition && type.kind !== 'aspect' || type.media && !['asset', 'expression', 'reference'].includes(type.kind) || (type.owner || type.context) && !['aspect', 'expression'].includes(type.kind)) errors.push(issue('port-type', '', 'These qualifiers do not apply to this port kind.'));
  if (type.constraints?.min > type.constraints?.max || type.constraints?.minItems > type.constraints?.maxItems) errors.push(issue('constraints', '', 'Minimum exceeds maximum.'));
  // The callback is trusted local I/O, never executable package data. Inspect options
  // descriptors before accessing it; it is deliberately excluded from JSON checking.
  if (!object(options) || ![Object.prototype, null].includes(Object.getPrototypeOf(options)) || Object.getOwnPropertySymbols(options).length || Object.entries(Object.getOwnPropertyDescriptors(options)).some(([k,d]) => !['lookup', 'inputs'].includes(k) || !own(d, 'value') || !d.enumerable)) return {matches: false, errors: [issue('value-options', '', 'Supply a snapshot lookup callback and plain sibling inputs.')]};
  const {lookup, inputs = {}} = options;
  if ((value !== undefined && checkJSON(value).length) || checkJSON(inputs).length || !object(inputs)) errors.push(issue('value-data', '', 'Supply bounded plain values and sibling input data.'));
  if (errors.length) return result();
  value = value === undefined ? undefined : clone(value);
  const siblings = clone(inputs), document = {format: 'cosmogenitor/content/0'}, requested = new Set(), records = new Map();
  let bytes = 0;
  const countBytes = data => { bytes += new TextEncoder().encode(JSON.stringify(data)).length; if (bytes > WORKFLOW_VALUE_LIMITS.bytes) { errors.push(issue('value-limit', '', 'Matching exceeds the bounded value/content budget.')); return false; } return true; };
  if (!countBytes({type, inputs: siblings, ...(value === undefined ? {} : {value})})) return result();
  async function load(id, media = false) {
    if (typeof id !== 'string' || requested.has(id) || errors.length) return;
    if (requested.size >= WORKFLOW_VALUE_LIMITS.lookups) { errors.push(issue('value-limit', '', 'Unable to verify within 64 snapshot lookups; this advisory limit does not prove the selection invalid.')); return; }
    requested.add(id);
    if (typeof lookup !== 'function') { errors.push(issue('value-lookup', '', 'Content types require a retained snapshot lookup.')); return; }
    let row;
    try { row = await lookup(id); } catch { errors.push(issue('value-lookup', '', 'The retained snapshot could not resolve selected content.')); return; }
    if (!row) { errors.push(issue('value-missing', '', 'Selected content or its media dependency is absent from this snapshot.')); return; }
    if (checkJSON(row).length || !object(row) || !Object.values(collections).includes(row.collection) || row.collection === 'aspects' || !object(row.value) || row.id !== row.value.id || !countBytes(row)) { errors.push(issue('value-content', '', 'Lookup must return a bounded canonical content record.')); return; }
    const envelope = {format: 'cosmogenitor/content/0', [row.collection]: [row.value]};
    if (validateSchema(envelope, CONTENT_SCHEMA).errors.length || row.id !== id && !(row.collection === 'subjects' && row.value.aspects?.some(a => a.id === id))) { errors.push(issue('value-content', '', 'Lookup returned malformed content or a different identity.')); return; }
    const tuple = JSON.stringify([row.collection, row.id]), prior = records.get(tuple);
    if (prior && !same(prior, row.value)) { errors.push(issue('value-snapshot', '', 'Lookup changed a record within the retained snapshot.')); return; }
    if (!prior) { records.set(tuple, clone(row.value)); (document[row.collection] ||= []).push(clone(row.value)); }
    if (media && row.collection === 'expressions') for (const asset of row.value.assets || []) {
      await load(asset, true);
      // Media is existential in literalMatches: one actual representation proves
      // compatibility. Do not consume the budget exploring unrelated alternatives.
      if (literalMatches(row.id, {kind: 'expression', media: type.media}, contentIndex(document))) break;
    }
    if (media && row.collection === 'references') await load(row.value.target, true);
  }
  if (collections[type.kind] && value !== undefined) {
    for (const id of type.many && Array.isArray(value) ? value : [value]) await load(id, !!type.media);
    for (const q of ['owner', 'context']) if (type[q]) await load(siblings[type[q]]);
  }
  if (errors.length) return result();
  const index = contentIndex(document);
  if (!literalMatches(value, type, index)) errors.push(issue('value-mismatch', '', 'Value does not match the declared kind, cardinality, qualifiers or constraints.'));
  if (collections[type.kind] && value !== undefined) for (const q of ['owner', 'context']) if (type[q]) {
    const expected = siblings[type[q]], expectedKind = q === 'owner' ? 'subject' : 'context';
    if (!literalMatches(expected, {kind: expectedKind}, index)) { errors.push(issue('value-' + q, '', 'Bind the named subject/context sibling input before selecting this content.')); continue; }
    for (const id of type.many && Array.isArray(value) ? value : [value]) {
      const entry = index.get(id); if (!entry) continue;
      const matches = q === 'owner' ? entry.kind === 'aspect' ? entry.owner.id === expected : entry.value.subjects?.includes(expected) : entry.kind === 'aspect' ? entry.value.scope.kind !== 'context' || entry.value.scope.id === expected : entry.value.contexts?.includes(expected);
      if (!matches) errors.push(issue('value-' + q, '', 'Selected content differs from the explicitly bound subject/context.'));
    }
  }
  return result();
}

function validateReturnedPorts(ports, inputPorts, values, options, report) {
  const errors = [...report.errors], warnings = [...report.warnings], unsupported = [...report.unsupported];
  let executionBlocked = !report.executionReady;
  const result = () => ({valid: !errors.length, supported: !unsupported.length,
    executionReady: !errors.length && !executionBlocked, errors, warnings, unsupported});
  if (!report.valid) return result();
  let {document, registry, inputs = {}} = options;
  errors.push(...checkJSON(values), ...checkJSON(inputs));
  if (!object(values) || !object(inputs)) errors.push(issue('output-values', '', 'Supply plain named return values and explicit local input values.'));
  if (errors.length) return result();
  let contentReport;
  try { registry = createRegistry(registry); contentReport = validateContentRecords(document, registry); }
  catch { errors.push(issue('output-content', '', 'Supply a valid working content document and registry.')); return result(); }
  errors.push(...contentReport.errors); warnings.push(...contentReport.warnings); unsupported.push(...contentReport.unsupported);
  executionBlocked ||= !contentReport.executionReady;
  if (!contentReport.valid) return result();
  const index = contentIndex(document);
  for (const name of Object.keys(values)) if (!own(ports, name)) errors.push(issue('output-key', name, 'Returned value names an undeclared output.'));
  for (const [name, type] of Object.entries(ports)) {
    if (!own(values, name)) { if (!type.optional) errors.push(issue('output-missing', name, 'Return this required output explicitly; output defaults are not manufactured.')); continue; }
    if (!literalMatches(values[name], type, index)) { errors.push(issue('output-type', name, 'Returned value does not match the declared kind, cardinality, content qualifiers or constraints.')); continue; }
    for (const qualifier of ['owner', 'context']) if (type[qualifier]) {
      if (!['aspect', 'expression'].includes(type.kind)) { errors.push(issue(`output-${qualifier}-type`, name, 'Owner/context qualifiers apply to aspect or expression returns.')); continue; }
      const inputName = type[qualifier], inputType = inputPorts[inputName], value = own(inputs, inputName) ? inputs[inputName] : inputType?.default;
      if (!inputType || inputType.kind !== (qualifier === 'owner' ? 'subject' : 'context') || inputType.many || value === undefined || !literalMatches(value, inputType, index)) {
        errors.push(issue(`output-${qualifier}-input`, name, 'Bind the declared local subject/context input before checking this output.')); continue;
      }
      for (const id of type.many ? values[name] : [values[name]]) {
        const entry = index.get(id); if (!entry) continue;
        if (qualifier === 'owner' && (entry.kind === 'aspect' ? entry.owner.id !== value : entry.kind === 'expression' ? !entry.value.subjects?.includes(value) : true)) errors.push(issue('output-owner', name, 'Returned content belongs to a different subject than the explicitly bound owner.'));
        if (qualifier === 'context' && (entry.kind === 'aspect' && entry.value.scope.kind === 'context' ? entry.value.scope.id !== value : entry.kind === 'expression' ? !entry.value.contexts?.includes(value) : !['aspect'].includes(entry.kind))) errors.push(issue('output-context', name, 'Returned content does not match the explicitly bound portrayal context.'));
      }
    }
  }
  return result();
}

/** Validate declared step returns against the actual working content graph; no admission or execution. */
export function validateStepOutputs(pkg, stepId, values, options = {}) {
  const report = validateWorkflow(pkg, options);
  if (!report.valid) return validateReturnedPorts({}, {}, values, options, report);
  const step = pkg.steps.find(s => s.id === stepId);
  if (!step) return {valid: false, supported: report.supported, executionReady: false,
    errors: [issue('output-step', '', 'Choose a declared local step before validating its returned values.')], warnings: report.warnings, unsupported: report.unsupported};
  return validateReturnedPorts(step.outputs, step.inputs, values, options, report);
}

/** Validate final public workflow values with the same returned-port semantics. */
export function validateWorkflowResults(pkg, values, options = {}) {
  const report = validateWorkflow(pkg, options);
  return validateReturnedPorts(report.valid ? pkg.outputs : {}, report.valid ? pkg.inputs : {}, values, options, report);
}

/** Resolve current step inputs only. Content projections are selected and checked at dispatch time. */
export function resolveStepBindings(pkg, stepId, {inputs = {}, outputs = {}, document, registry, ...options} = {}) {
  const report = validateWorkflow(pkg, options), errors = [...report.errors];
  if (!report.valid) return {ok: false, errors};
  if (checkJSON(inputs).length || checkJSON(outputs).length || !object(inputs) || !object(outputs)) return {ok: false, errors: [issue('runtime-values', '', 'Supply plain runtime input/output maps.')]};
  let checkedRegistry, contentReport;
  try { checkedRegistry = createRegistry(registry); contentReport = validateContentRecords(document, checkedRegistry); } catch { return {ok: false, errors: [issue('content', '', 'Supply a valid content document and registry.')]}; }
  if (!contentReport.valid || !contentReport.executionReady) return {ok: false, errors: [...contentReport.errors, ...contentReport.unsupported]};
  const index = contentIndex(document), step = pkg.steps.find(s => s.id === stepId);
  if (!step) return {ok: false, errors: [issue('step-reference', stepId, 'Step does not exist.')]};
  for (const [name, type] of Object.entries(pkg.inputs)) if (!literalMatches(own(inputs, name) ? inputs[name] : type.default, type, index)) errors.push(issue('runtime-type', name, 'Workflow input is missing or does not identify the declared typed content.'));
  function resolve(b, path) {
    let value = b.input ? (own(inputs, b.input) ? inputs[b.input] : pkg.inputs[b.input]?.default) : b.step ? outputs[b.step]?.[b.output] : b.value;
    if (value === undefined && own(b, 'fallback')) value = b.fallback;
    if (value !== undefined && b.projection) {
      const project = id => {
        const entry = index.get(id), spec = b.projection;
        if (!entry) { errors.push(issue('projection-reference', path, 'Projection source is absent.')); return null; }
        if (spec.mode === 'identity') return id;
        const aspect = entry.kind === 'aspect' ? entry.value : null;
        if (!aspect || !Array.isArray(spec.paths) || !spec.paths.length) { errors.push(issue('projection', path, 'Select explicit aspect paths.')); return null; }
        const definition = checkedRegistry.aspectDefinitions.find(d => d.id === aspect.definition);
        const overlaps = (a, b) => a === '' || b === '' || a === b || a.startsWith(b + '/') || b.startsWith(a + '/');
        const selected = [];
        for (const pathValue of spec.paths) {
          const found = pointer(aspect.value, pathValue), claims = (aspect.claims || []).filter(c => overlaps(pathValue, c.path));
          if (!found.found || definition?.privatePaths?.some(p => overlaps(p, pathValue)) || claims.some(c => c.visibility === 'author-only')) { errors.push(issue('private-projection', path, 'Selected path is absent or intersects author-only material.')); continue; }
          if (spec.mode === 'lived' && (!spec.instance || aspect.scope.kind !== 'instance' || aspect.scope.id !== spec.instance || !claims.some(c => c.path === '' || c.path === pathValue || pathValue.startsWith(c.path + '/')) || claims.some(c => c.standing !== 'lived' || c.instance !== spec.instance))) { errors.push(issue('lived-projection', path, 'Lived projection needs matching instance scope and event-backed claims covering every selected value.')); continue; }
          if (spec.mode === 'author-intent' && claims.some(c => c.standing === 'lived')) { errors.push(issue('author-intent', path, 'Lived claims require explicit instance projection.')); continue; }
          selected.push({path: pathValue, value: clone(found.value)});
        }
        return {aspect: id, mode: spec.mode, ...(spec.instance ? {instance: spec.instance} : {}), selected};
      };
      value = Array.isArray(value) ? value.map(project) : project(value);
    }
    return value;
  }
  const values = {};
  const rawValues = {};
  for (const [name, type] of Object.entries(step.inputs)) {
    const b = step.bindings[name], raw = b ? resolve({...b, projection: undefined}, name) : type.default;
    rawValues[name] = raw;
    if (!literalMatches(raw, type, index)) errors.push(issue('runtime-type', name, 'Step input does not match typed content or constraints.'));
    if (raw !== undefined) values[name] = b?.projection ? resolve(b, name) : clone(raw);
  }
  for (const [name, type] of Object.entries(step.inputs)) for (const id of type.many ? Array.isArray(rawValues[name]) ? rawValues[name] : [] : [rawValues[name]]) {
    const entry = index.get(id); if (!entry) continue;
    if (type.owner && (entry.kind === 'aspect' ? entry.owner.id !== rawValues[type.owner] : entry.kind === 'expression' && !entry.value.subjects?.includes(rawValues[type.owner]))) errors.push(issue('content-owner', name, 'Selected content does not belong to the explicitly bound subject.'));
    if (type.context && (entry.kind === 'aspect' && entry.value.scope.kind === 'context' ? entry.value.scope.id !== rawValues[type.context] : entry.kind === 'expression' && !entry.value.contexts?.includes(rawValues[type.context]))) errors.push(issue('content-context', name, 'Selected content does not match the explicitly bound portrayal context.'));
  }
  const parameters = {};
  for (const [name, b] of Object.entries(step.provider?.parameters || {})) {
    const value = resolve(b, name); if (value === undefined || value === null || !['string', 'number', 'boolean'].includes(typeof value)) errors.push(issue('parameter-type', name, 'Provider parameter is not a present scalar.')); else parameters[name] = value;
  }
  let operationFields;
  if (step.mode === 'operation') {
    const target = Object.fromEntries(Object.entries(step.target).map(([name, b]) => [name, typeof b === 'string' ? b : resolve(b, name)]));
    const expectedRevision = step.expectedRevision && resolve(step.expectedRevision, 'expectedRevision');
    for (const [name, b] of Object.entries(step.parameters || {})) {
      const value = resolve(b, name);
      if (value !== undefined) parameters[name] = value;
    }
    operationFields = {target, ...(expectedRevision === undefined ? {} : {expectedRevision})};
  }
  return errors.length ? {ok: false, errors} : {ok: true, errors: [], inputs: values, parameters, ...operationFields};
}

/** Inspect packages and explicit per-step selections. Never choose a provider or substitute a model. */
export function inspectWorkflow(pkg, options = {}) {
  const report = validateWorkflow(pkg, options); if (!report.valid) return report;
  return {...report, identity: clone(pkg.identity), title: pkg.title, summary: pkg.summary, tiers: [...pkg.tiers],
    dependencies: clone(pkg.dependencies), inputs: clone(pkg.inputs), outputs: clone(pkg.outputs),
    requirements: pkg.steps.map(s => ({step: s.id, operation: clone(s.operation), mode: s.mode,
      ...(s.provider ? {provider: clone(s.provider)} : {}), ...(s.receiver ? {receiver: clone(s.receiver)} : {}), ...(s.workflow ? {workflow: clone(s.workflow)} : {})})),
    presentation: clone(pkg.presentation)};
}

/** Conditions never treat an unfinished producer as an absent result. No scheduling is performed. */
export function evaluateStepCondition(pkg, stepId, {inputs = {}, outputs = {}, completedSteps = [], ...options} = {}) {
  const report = validateWorkflow(pkg, options);
  if (!report.valid) return {ok: false, eligible: false, pending: false, errors: report.errors};
  const step = pkg.steps.find(s => s.id === stepId);
  if (!step || !object(inputs) || !object(outputs) || !Array.isArray(completedSteps) || checkJSON([inputs, outputs, completedSteps]).length) return {ok: false, eligible: false, pending: false, errors: [issue('condition-values', stepId, 'Supply a declared step and safe runtime condition values.')]};
  if (!step.when) return {ok: true, eligible: true, pending: false, errors: []};
  const {source, operator, value: expected} = step.when;
  if (source.step && !completedSteps.includes(source.step)) return {ok: true, eligible: false, pending: true, errors: []};
  const type = source.input ? pkg.inputs[source.input] : source.step ? pkg.steps.find(s => s.id === source.step)?.outputs[source.output] : null;
  let value = source.input ? own(inputs, source.input) ? inputs[source.input] : type?.default : source.step ? outputs[source.step]?.[source.output] : source.value;
  if (value === undefined && own(source, 'fallback')) value = source.fallback;
  if (value !== undefined && type && !literalMatches(value, {...type, optional: true}, null)) return {ok: false, eligible: false, pending: false, errors: [issue('condition-type', stepId, 'Condition value does not match its declared type.')]};
  if (operator === 'equals' && value === undefined) return {ok: false, eligible: false, pending: false, errors: [issue('condition-missing', stepId, 'An equality condition needs its declared scalar value.')]};
  return {ok: true, eligible: operator === 'present' ? value !== undefined : same(value, expected), pending: false, errors: []};
}

export function resolveWorkflow(pkg, {selections = {}, providers = [], inputs = {}, outputs = {}, document, registry, ...options} = {}) {
  const report = inspectWorkflow(pkg, options), errors = [...report.errors], missing = [...report.unsupported], bindings = [];
  if (!report.valid) return {...report, ready: false, missing, bindings};
  if (checkJSON(selections).length || checkJSON(providers).length || !object(selections) || !Array.isArray(providers)) return {...report, ready: false, errors: [issue('selection', '', 'Supply explicit safe selections and provider list.')], missing, bindings};
  const providerIds = new Set(); for (const provider of providers) { if (!object(provider) || !text(provider.id) || providerIds.has(provider.id)) errors.push(issue('provider-identity', '', 'Provider declarations must have unambiguous identities.')); providerIds.add(provider?.id); }
  const providerSteps = new Set();
  function walk(current, prefix, currentInputs) {
    const packages = (options.packages || []).filter(p => key(p.identity) !== key(current.identity));
    const localOutputs = Object.fromEntries(current.steps.map(s => [s.id, outputs[`${prefix}${s.id}`]]).filter(([,v]) => v !== undefined));
    for (const s of current.steps) {
      const path = `${prefix}${s.id}`;
      if (s.workflow) {
        const child = (options.packages || []).find(p => key(p.identity) === key(s.workflow));
        if (child) {
          const bound = resolveStepBindings(current, s.id, {inputs: currentInputs, outputs: localOutputs, document, registry, ...options, packages});
          if (!bound.ok) missing.push(...bound.errors.map(e => ({...e, path: `${path}/${e.path}`})));
          walk(child, `${path}/`, bound.ok ? bound.inputs : {});
        }
      }
      if (!s.provider) continue;
    providerSteps.add(path);
    const selection = selections[path], provider = providers.find(p => p.id === selection?.providerId);
    if (!selection || !provider) { missing.push(issue('provider-selection', path, 'Choose an explicit provider and exact model revision.')); continue; }
    const declared = s.provider.models.find(m => m.id === selection.model?.id && m.revision === selection.model?.revision);
    if (s.provider.requireTested && declared?.evidence.status !== 'tested') { missing.push(issue('workflow-tested', path, 'Workflow/model compatibility is declared only; provide reviewed tested evidence or deliberately revise the requirement.')); continue; }
    if (!s.provider.locations.includes(provider.location)) { missing.push(issue('provider-location', path, 'Selected provider location is outside this step contract.')); continue; }
    const bound = resolveStepBindings(current, s.id, {inputs: currentInputs, outputs: localOutputs, document, registry, ...options, packages});
    if (!bound.ok) { missing.push(...bound.errors.map(e => ({...e, path: `${path}/${e.path}`}))); continue; }
    const compatible = checkCompatibility({id: s.id, kind: s.provider.kind, mode: s.provider.mode,
      models: s.provider.models, inputRoles: [...new Set(Object.values(s.provider.inputRoles))], requireTested: !!s.provider.requireTested,
      parameters: bound.parameters, parameterBindings: declared?.parameterBindings || s.provider.parameterBindings}, provider, selection);
    if (!compatible.ok) missing.push(...(compatible.issues || compatible).map(e => ({...e, path: `${path}/${e.path}`})));
    else bindings.push({step: path, ...compatible.binding, inputs: bound.inputs, workflowEvidence: clone(declared.evidence)});
    }
  }
  walk(pkg, '', inputs);
  for (const id of Object.keys(selections)) if (!providerSteps.has(id)) errors.push(issue('selection-reference', id, 'Selection must identify a provider step, including its subworkflow path.'));
  return {...report, ready: !errors.length && !missing.length, errors, missing, bindings};
}

/** Bounded local package parsing; duplicate JSON properties are rejected before inspection. */
export function parseWorkflow(source, options = {}) {
  const error = message => ({package: null, report: {valid: false, supported: false, executionReady: false,
    errors: [issue('workflow-json', '', message)], warnings: [], unsupported: [], order: []}});
  if (typeof source !== 'string' || source.length > 2 * 1024 * 1024 || new TextEncoder().encode(source).length > 2 * 1024 * 1024) return error('Workflow JSON exceeds the 2 MiB package limit.');
  let pkg; try { pkg = JSON.parse(source); } catch { return error('Malformed workflow JSON.'); }
  const stack = [];
  for (const token of source.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g) || []) {
    if (token === '{') stack.push({object: true, key: true, keys: new Set()});
    else if (token === '[') stack.push({object: false});
    else if (token === '}' || token === ']') stack.pop();
    else if (token === ',' && stack.at(-1)?.object) stack.at(-1).key = true;
    else if (token.startsWith('"') && stack.at(-1)?.object && stack.at(-1).key) {
      const frame = stack.at(-1), name = JSON.parse(token); if (frame.keys.has(name)) return error('Duplicate workflow JSON property.'); frame.keys.add(name); frame.key = false;
    }
  }
  const report = validateWorkflow(pkg, options); return {package: report.valid ? pkg : null, report};
}
