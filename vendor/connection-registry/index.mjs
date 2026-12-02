// connection-registry 1.0.0: the accepted T784 portable connection registry and its T783 dependency, re-exported from one place.
// The two accepted trees underneath (connections/0.1.0-draft.4 and resource-profiles/0.1.0-draft.6) are byte-identical to the
// platform repository at the commits recorded in PACKAGE.json; nothing here edits them. Pure: no network, clock or randomness
// except in createDirStore, which writes to a directory the host names.
export * from './connections/0.1.0-draft.4/registry.mjs';
export {createDirStore} from './connections/0.1.0-draft.4/file-store.mjs';
export {validateProfile, checkClosure, sameResource, idConflicts, projectPublic, fromCpDigest, toCpDigest} from './resource-profiles/0.1.0-draft.6/validate.mjs';
