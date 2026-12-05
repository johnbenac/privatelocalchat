// The intake port of rich-character admission (board task T222, architecture scope; T1648).
//
// ONE route-independent door through which a RESOLVED, immutable package reaches review, whatever place it came from:
//
//   source.kind   what the caller supplies                          what the port does
//   'file'        { text }       a chosen package file's text       the file route (bytes inline, or external bytes through the caller's own opener)
//   'catalogue'   { text }       a package a chosen catalogue gave  the same file route (T707 will be a caller of this, not a new admission)
//   'peer'        { text }       a package a chosen peer offered    the same file route (T1643: chat/characters/peer-offers.mjs is a caller of this, not a new admission)
//   'link'        { hash }       an address fragment                the fragment route: a LINK CANNOT CARRY BYTES, so it is metadata only (see below)
//   'store'       { stored }     a record's stored source           reopen through the same producer validators; never fetches
//
// reviewIntake({ source, subjectId?, purpose?, targetIndividualId?, crypto?, openExternal?, hasherFactory? })
//   -> null (a link that carries no package) | { ok: true, candidate } | { ok: false, code, message, errors? }
//
// What the port guarantees (docs/CHARACTER-PACKAGE.md, "The intake port"):
//   * The SAME package text gives the SAME review through 'file', 'catalogue' and 'peer': one validation, one set of limits, one set of refusals.
//   * The source kind is PROVENANCE ONLY. It is recorded on the candidate as `candidate.intake = { kind }` and nowhere else: it never changes
//     identity (a local individual id is still made by the local store), authority, standing, purpose or what is stored. It is NOT part of the
//     stored record (the store keeps the verified meaning, never this label).
//   * The 'link' route keeps its limit on purpose: an address carries no bytes, so a package with resources must come by another route. This is a
//     property of an address, not of admission, and it is stated here and refused (`fragment-assets`), never hidden.
//   * Nothing here fetches an address, reads storage, starts a model or admits anything: the person's review and the store's transaction stay what admit.
//
// Pure like the package reader it wraps.

import { reviewCharacterPackageFile, reviewCharacterPackageFragment, reopenCharacterSource } from './character-package.mjs';

/** The kinds of source the port knows and what each supplies. */
export const INTAKE_SOURCES = Object.freeze({
  file: Object.freeze({ supplies: 'text', bytes: 'inline, or external through the caller\'s own opener' }),
  catalogue: Object.freeze({ supplies: 'text', bytes: 'inline, or external through the caller\'s own opener' }),
  peer: Object.freeze({ supplies: 'text', bytes: 'inline, or external through the caller\'s own opener' }),
  link: Object.freeze({ supplies: 'hash', bytes: 'none: an address carries no bytes' }),
  store: Object.freeze({ supplies: 'stored', bytes: 'the bytes the record already holds' }),
});

const refuse = (code, message) => ({ ok: false, code, message });

function stamp(result, kind) {
  if (!result || !result.ok) return result;
  result.candidate.intake = Object.freeze({ kind, note: 'Where the package came from. Provenance only: it never chooses, matches or continues a character and is not stored.' });
  return result;
}

export async function reviewIntake({ source, subjectId, purpose, targetIndividualId, crypto, openExternal, hasherFactory } = {}) {
  const kind = source && typeof source === 'object' ? source.kind : undefined;
  if (typeof kind !== 'string' || !Object.hasOwn(INTAKE_SOURCES, kind)) return refuse('source', 'This package came from a place this version does not accept. Nothing was added.');
  const shared = { subjectId, ...(purpose !== undefined ? { purpose } : {}), ...(targetIndividualId !== undefined ? { targetIndividualId } : {}), crypto };
  const supplies = INTAKE_SOURCES[kind].supplies;
  if (supplies === 'text') {
    if (typeof source.text !== 'string') return refuse('not-json', 'This is not a character package file.');
    return stamp(await reviewCharacterPackageFile(source.text, { ...shared, openExternal, hasherFactory }), kind);
  }
  if (supplies === 'hash') {
    const reviewed = await reviewCharacterPackageFragment(source.hash, { ...shared, openExternal, hasherFactory });
    return reviewed === null ? null : stamp(reviewed, kind);
  }
  // a stored source: reopened through the same validators; the bytes it holds are the only bytes it can use
  if (!source.stored || typeof source.stored !== 'object') return refuse('source', 'There is no saved package to reopen. Nothing was added.');
  return stamp(await reopenCharacterSource(source.stored, { subjectId, crypto, ...(purpose !== undefined ? { purpose } : {}) }), kind);
}
