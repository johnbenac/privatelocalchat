// Offline check of the pinned vectors against correspondence.mjs: node check.mjs. A consumer (T1635) runs the same function against its own vendored copy.
import {readFileSync} from 'node:fs';
import {verifyStatement} from '../../../chat/connections/correspondence-draft.mjs';

export function runVectors(v = JSON.parse(readFileSync(new URL('./fixtures/vectors.json', import.meta.url), 'utf8'))) {
  const base = {trust: v.trust, cache: v.cache, audience: v.audience, now: v.now}, results = [];
  const check = (name, r, expect) => results.push({name, pass: expect.ok === true ? r.ok === true && r.statementId === expect.statementId : r.ok === false && r.code === expect.code, got: r.ok ? 'ok' : r.code});
  check('valid', verifyStatement(v.valid.bundle, base), v.valid.expect);
  check('valid, halves as signed text', verifyStatement(v.textForm.bundle, base), v.valid.expect);
  for (const x of v.refusals) {
    const o = x.opts ?? {}, opts = {...base};
    if ('now' in o) opts.now = o.now; if ('audience' in o) opts.audience = o.audience; if (o.revocations) opts.revocations = o.revocations;
    if (o.trustOnly) opts.trust = {issuers: Object.fromEntries(Object.entries(v.trust.issuers).filter(([k]) => o.trustOnly.includes(k)))};
    if (o.cacheFetchedAt) opts.cache = Object.fromEntries(Object.entries(v.cache).map(([k, c]) => [k, {...c, fetchedAt: o.cacheFetchedAt}]));
    if (o.dropCache) opts.cache = Object.fromEntries(Object.entries(v.cache).filter(([k]) => k !== o.dropCache));
    check(x.name, verifyStatement(x.bundle, opts), {code: x.expect});
  }
  return results;
}
if (import.meta.url === `file://${process.argv[1]}`) { const r = runVectors(); for (const x of r) console.log(x.pass ? 'ok  ' : 'FAIL', x.name, x.pass ? '' : '(got ' + x.got + ')'); process.exit(r.every(x => x.pass) ? 0 : 1); }
