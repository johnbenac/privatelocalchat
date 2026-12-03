import { buildPortableClosure, readPortableClosure } from './portable-closure.mjs';
import { portableThread } from './portable-threads.mjs';

export const RICH_BACKUP_FORMAT = 'plc-backup/2';

function section(entries) {
  return { format: 1, records: entries.map(([id, data]) => ({ id, data })) };
}

// The legacy backup remains its own format. In a rich backup the manifest
// binds the transcript as well as the records that refer to it.
export function buildRichBackup(legacy, { characters, encounters }) {
  const { threads, ...extras } = legacy;
  const stores = {
    threads: section(threads.filter(thread => !thread.temporary)
      .map(thread => [thread.id, portableThread(thread)])),
    characters: section(characters.map(record => [record.individualId, record])),
    encounters: section(Object.entries(encounters)),
  };
  return { ...extras, format: RICH_BACKUP_FORMAT, closure: buildPortableClosure(stores) };
}

export function readRichBackup(file) {
  if (file?.format !== RICH_BACKUP_FORMAT) throw new Error('Unsupported rich backup format.');
  const stores = readPortableClosure(file.closure);
  if (!stores.threads || !stores.characters || !stores.encounters) {
    throw new Error('A required rich backup store is missing.');
  }
  const threads = stores.threads.records.map(({ id, data }) => {
    if (data.id !== id) throw new Error('Conversation identity differs from the manifest.');
    return portableThread(data);
  });
  const characters = stores.characters.records.map(({ id, data }) => {
    if (data.individualId !== id) throw new Error('Character identity differs from the manifest.');
    return data;
  });
  const encounters = Object.fromEntries(stores.encounters.records.map(({ id, data }) => [id, data]));
  return { threads, characters, encounters };
}
