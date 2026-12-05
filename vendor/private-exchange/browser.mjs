// Browser-safe entry of private-exchange (T846 for PLC): the pure thread-adapter functions plus an
// objectIdentity that uses WebCrypto (or an injected hash). No node:* import and no Buffer anywhere
// in this module's import graph; bytes are Uint8Array. Sealing, opening and direct transfer stay in
// the Node entry (index.mjs): in a page, the bridge opens the packet and hands over the verified rows.
export {
  ExchangeRefusal, applyDecisions, checkThread, checkedFormat, previewTransfer, renderThread,
} from './foundation/private-exchange/thread-core.mjs';

const hex = bytes => Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');

/** {sha256: 'sha256:<hex>', byteCount}. `hash` may be injected: async bytes => Uint8Array(32). */
export async function objectIdentity(bytes, {hash = null, subtle = globalThis.crypto?.subtle} = {}) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = hash ? await hash(view) : subtle ? new Uint8Array(await subtle.digest('SHA-256', view)) : null;
  if (!(digest instanceof Uint8Array) || digest.length !== 32) throw new TypeError('no SHA-256 available');
  return {sha256: 'sha256:' + hex(digest), byteCount: view.byteLength};
}
