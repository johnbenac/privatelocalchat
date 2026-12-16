/**
 * Workflow resource exchange: validate exact workflow-set bytes without a registry, provider or network.
 * `readWorkflowResource(bytes)` returns a detached validated set or throws `WorkflowRegistryError` with a stable `code`.
 */
import {checkJSON} from './content.mjs';
import {WORKFLOW_FORMAT, WORKFLOW_FORMAT_1, parseWorkflow, validateWorkflow} from './workflows.mjs';
export const WORKFLOW_SET_FORMAT = 'cosmogenitor/workflow-set/0';
export const WORKFLOW_RESOURCE_MAX_BYTES = 1024 * 1024;
const MAX_SET_BYTES = 16 * 1024 * 1024, MAX_PACKAGES = 256;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, fields) => object(value) && Object.keys(value).every(k => fields.includes(k));
const identity = value => exact(value, ['id', 'version']) && typeof value.id === 'string' && value.id && typeof value.version === 'string' && value.version;
const key = value => JSON.stringify([value.id, value.version]);
export class WorkflowRegistryError extends Error {
  constructor(code, message, details = []) { super(message); this.name = 'WorkflowRegistryError'; this.code = code; this.details = details; }
}
const fail = (code, message, details) => { throw new WorkflowRegistryError(code, message, details); };
function safe(value) { const issues = checkJSON(value); if (issues.length) fail('workflow-data', 'Use bounded plain workflow data.', issues); }
function bounded(value) { safe(value); const encoded = new TextEncoder().encode(JSON.stringify(value)); if (encoded.length > MAX_SET_BYTES) fail('workflow-limit', 'Choose a workflow set smaller than 16 MiB.'); }
function id(value) { safe(value); if (!identity(value)) fail('workflow-identity', 'Choose an exact workflow ID and version.'); return key(value); }
/** Decode a workflow set or one workflow package (as a one-root set); `resource: true` applies the exchange resource rules. */
export function decodeWorkflowSet(source, {resource = false} = {}) {
  if (typeof source === 'string') {
    if (source.length > MAX_SET_BYTES || new TextEncoder().encode(source).length > MAX_SET_BYTES) fail('workflow-limit', 'Choose a workflow set smaller than 16 MiB.');
    let parsed; try { parsed = JSON.parse(source); } catch { fail('workflow-json', 'Choose a valid workflow JSON file.'); }
    const stack = [];
    for (const token of source.match(/"(?:\\.|[^"\\])*"|[{}\[\],:]|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g) || []) {
      if (token === '{') stack.push({object: true, key: true, keys: new Set()});
      else if (token === '[') stack.push({object: false});
      else if (token === '}' || token === ']') stack.pop();
      else if (token === ',' && stack.at(-1)?.object) stack.at(-1).key = true;
      else if (token.startsWith('"') && stack.at(-1)?.object && stack.at(-1).key) {
        const frame = stack.at(-1), name = JSON.parse(token); if (frame.keys.has(name)) fail('workflow-json', 'Remove duplicate JSON properties.'); frame.keys.add(name); frame.key = false;
      }
    }
    source = parsed;
  }
  bounded(source);
  if (resource && source?.format !== WORKFLOW_SET_FORMAT) fail('workflow-format', 'This version cannot read the workflow resource format.');
  const set = source?.format === WORKFLOW_SET_FORMAT ? source : {format: WORKFLOW_SET_FORMAT, packages: [source], roots: [source?.identity]};
  if (!exact(set, ['format', 'packages', 'roots']) || !Array.isArray(set.packages) || !set.packages.length || set.packages.length > MAX_PACKAGES || !Array.isArray(set.roots) || !set.roots.length) fail('workflow-set', 'A workflow set needs packages and explicit root identities.');
  const seen = new Set();
  for (const pkg of set.packages) {
    if (resource && ![WORKFLOW_FORMAT, WORKFLOW_FORMAT_1].includes(pkg?.format)) fail('workflow-format', 'This version cannot read a package in the workflow resource.');
    const report = parseWorkflow(JSON.stringify(pkg)).report;
    if (!report.valid) fail('workflow-invalid', 'This workflow contains invalid declarations.', report.errors);
    const k = id(pkg.identity); if (seen.has(k)) fail('workflow-duplicate', 'The file repeats an exact workflow identity.'); seen.add(k);
  }
  const roots = new Set();
  for (const root of set.roots) { const k = id(root); if (roots.has(k) || !seen.has(k)) fail('workflow-roots', 'Every unique root must identify a package in this file.'); roots.add(k); }
  return structuredClone(set);
}

/** Validate exact exchange payload bytes without opening a registry or checking host capabilities. */
export function readWorkflowResource(bytes) {
  if (!(bytes instanceof Uint8Array)) fail('workflow-data', 'Supply the exact workflow resource bytes.');
  if (bytes.byteLength > WORKFLOW_RESOURCE_MAX_BYTES) fail('workflow-limit', 'A workflow resource can contain up to 1 MiB.');
  let text;
  try { text = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes); }
  catch { fail('workflow-json', 'Choose a workflow resource encoded as UTF-8.'); }
  const set = decodeWorkflowSet(text, {resource: true});
  if (set.roots.length !== 1) fail('workflow-roots', 'Each workflow resource needs one selected root.');
  const packages = new Map(set.packages.map(pkg => [key(pkg.identity), pkg]));
  const root = packages.get(key(set.roots[0]));
  const pending = [root];
  const reachable = new Set();
  while (pending.length) {
    const pkg = pending.pop();
    const pkgKey = key(pkg.identity);
    if (reachable.has(pkgKey)) continue;
    reachable.add(pkgKey);
    for (const dep of pkg.dependencies) {
      const dependency = packages.get(key(dep));
      if (dependency) pending.push(dependency);
      else if (dep.required) fail('workflow-missing', 'The workflow resource needs an exact dependency.', [dep]);
    }
  }
  if (reachable.size !== packages.size) fail('workflow-set', 'The workflow resource includes packages outside the selected roots and their dependencies.');
  const report = validateWorkflow(root, {packages: set.packages.filter(item => item !== root)});
  if (!report.valid) fail('workflow-invalid', 'Workflow dependencies or declarations disagree.', report.errors);
  return set;
}

/** Encode the native workflow set returned by registry.exportPackages for exchange. */
export function encodeWorkflowResource(set) {
  safe(set);
  const bytes = new TextEncoder().encode(JSON.stringify(set));
  readWorkflowResource(bytes);
  return bytes;
}
