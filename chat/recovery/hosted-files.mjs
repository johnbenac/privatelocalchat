// What a person keeps or carries by hand for the hosted copy (docs/HOSTED-COPY.md): one JSON text each, `plc-hosted-copy/1` (chat/transfer/file-formats.mjs), told apart by `kind`. Pure.
//
//   recovery     { address, library, recoveryKey, kit }   kept in a safe place; SECRET: with the token it opens the copy and can replace every device
//   invitation   { address, library }                     from the managing device to a new one: where the copy is
//   request      { library, code, request }               from the new device back: its keys, to be let in
//   answer       { library, kit }                         from the managing device: the new device is in
// The token is in none of them.
import { FILE_FORMATS, checkFormat } from '../transfer/file-formats.mjs';
import { HostedCopyError } from './hosted-copy.mjs';

const FIELDS = { recovery: { address: 'string', library: 'string', recoveryKey: 'string', kit: 'object' }, invitation: { address: 'string', library: 'string' }, request: { library: 'string', code: 'string', request: 'object' }, answer: { library: 'string', kit: 'object' } };
export const writeHostedFile = (kind, content) => JSON.stringify({ format: `plc-hosted-copy/${FILE_FORMATS['plc-hosted-copy'].current}`, kind, ...Object.fromEntries(Object.keys(FIELDS[kind]).map((k) => [k, content[k]])) }, null, 1);

/** The fields of a text of this kind; a HostedCopyError with one plain sentence for anything else. */
export function readHostedFile(kind, text) {
  let data; try { data = JSON.parse(text); } catch { throw new HostedCopyError('file_unreadable'); }
  const format = checkFormat(data);
  if (format.name !== 'plc-hosted-copy') throw new HostedCopyError('file_unreadable');
  if (format.state === 'newer') throw new HostedCopyError('file_newer');
  if (data.kind !== kind) throw new HostedCopyError(Object.hasOwn(FIELDS, data.kind) ? 'file_other' : 'file_unreadable');
  if (!Object.entries(FIELDS[kind]).every(([k, type]) => data[k] && typeof data[k] === type)) throw new HostedCopyError('file_unreadable');
  return data;
}
