// The manifest indexes the exact per-store records carried by a portable file.
// Its hashes detect inconsistent bytes. Admission and authority are decided by
// the receiving stores, which must validate each record before committing it.
import { digestOf, isObj } from '../encounters/records.mjs';

export const PORTABLE_CLOSURE_FORMAT = 'plc-portable-closure/1';

const STORE_NAMES = ['characters', 'threads', 'encounters'];
const MAX_RECORDS = 10000;
const MAX_SECTION_CHARS = 16_000_000;

function describeSection(section) {
  if (!isObj(section) || section.format !== 1 || !Array.isArray(section.records) ||
      section.records.length > MAX_RECORDS) {
    throw new Error('Unsupported portable store section.');
  }
  const ids = new Set();
  let chars = 0;
  const records = [];
  for (const record of section.records) {
    if (!isObj(record) || typeof record.id !== 'string' || !record.id ||
        !isObj(record.data) || ids.has(record.id)) {
      throw new Error('Invalid or duplicate portable record identity.');
    }
    ids.add(record.id);
    const serialized = JSON.stringify(record.data);
    chars += record.id.length + serialized.length;
    if (chars > MAX_SECTION_CHARS) throw new Error('Portable store section is too large.');
    records.push({ id: record.id, digest: digestOf(serialized) });
  }
  return { format: section.format, records };
}

function describeStores(stores) {
  if (!isObj(stores) || Object.keys(stores).some(name => !STORE_NAMES.includes(name))) {
    throw new Error('Unsupported portable store.');
  }
  return Object.fromEntries(STORE_NAMES.filter(name => Object.hasOwn(stores, name))
    .map(name => [name, describeSection(stores[name])]));
}

export function buildPortableClosure(stores) {
  const snapshot = structuredClone(stores);
  return { format: PORTABLE_CLOSURE_FORMAT, manifest: describeStores(snapshot), stores: snapshot };
}

export function readPortableClosure(closure) {
  if (!isObj(closure) || closure.format !== PORTABLE_CLOSURE_FORMAT) {
    throw new Error('Unsupported portable closure format.');
  }
  const snapshot = structuredClone(closure.stores);
  const described = describeStores(snapshot);
  if (JSON.stringify(closure.manifest) !== JSON.stringify(described)) {
    throw new Error('Portable closure records differ from the manifest.');
  }
  return snapshot;
}
