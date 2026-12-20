// Only included when the site configures identity providers. Nothing in an
// imported statement supplies trust, a destination or a network request.
import { profile, verifyDiscovery, verifyKeySet } from '../../vendor/identity/issuer-verifier/issuer.mjs';
import { verifyStatement, LIMITS, CONFIRMATION_TEXT } from './correspondence-draft.mjs';
import { allowedEndpoints } from './identity-flow.mjs';

const verified = new WeakSet();
export const isVerifiedCorrespondence = proof => verified.has(proof);
const bytes = value => new TextEncoder().encode(value).length;
const fileLimit = 64 * 1024;

function freeze(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

export async function verifyCorrespondence({ providers, links, cache, now, text }) {
  try {
    if (typeof text !== 'string' || text.length > fileLimit || bytes(text) > fileLimit) return null;
    const bundle = profile.parseSigned(text);
    if (!Array.isArray(bundle.halves) || bundle.halves.length !== 2) return null;
    const issuers = Object.create(null);
    const cached = Object.create(null);
    const seconds = Math.floor(now / 1000);
    let audience;
    for (const half of bundle.halves) {
      const signedText = typeof half === 'string' ? half : JSON.stringify(half);
      if (bytes(signedText) > LIMITS.halfText) return null;
      const { record } = profile.parseSigned(signedText);
      const provider = providers.find(item => item.issuer === record.issuer);
      if (!provider || issuers[record.issuer] || typeof record.statementId !== 'string') return null;
      audience ??= provider.clientId;
      if (provider.clientId !== audience) return null;
      const entry = await cache.read(provider);
      if (!entry || entry.issuer !== provider.issuer || entry.id !== provider.id ||
          entry.fetchedAt > now || entry.expiresAt <= now) return null;
      const policy = { rootKeys: provider.rootKeys, now: seconds, skew: 0 };
      const keySet = verifyKeySet(entry.keySet, policy);
      if (!keySet.ok || keySet.subject !== provider.issuer) return null;
      const doc = verifyDiscovery(entry.discovery, { ...policy, keySet });
      if (!doc.ok || !doc.suites.includes('S1') || !allowedEndpoints(doc.endpoints, {
        identityOrigin: provider.issuer, serviceOrigin: provider.endpoints?.serviceOrigin ?? provider.issuer
      })) return null;
      issuers[provider.issuer] = { rootKeys: provider.rootKeys };
      cached[provider.issuer] = { keySet: entry.keySet, fetchedAt: Math.floor(entry.fetchedAt / 1000) };
    }
    const result = verifyStatement(bundle, { trust: { issuers }, cache: cached, audience, now: seconds });
    if (!result.ok) return null;
    const linkIds = result.pair.map(({issuer, subject}) => {
      const provider = providers.find(item => item.issuer === issuer);
      return links.find(link => link.issuer === provider.id && link.subject === subject)?.id;
    });
    if (!linkIds.every(Boolean) || result.expires * 1000 <= now) return null;
    const proof = freeze({id: result.id, statementId: result.statementId,
      linkIds, links: linkIds.map(id => ({...links.find(link => link.id === id)})), validUntil: result.expires * 1000, bundle});
    verified.add(proof);
    return proof;
  } catch {
    return null;
  }
}

export function correspondenceActions({ providers, links, cache, dialogs }) {
  const describe = (proof, saved) => proof.linkIds.map(id => {
    const link = saved.find(item => item.id === id);
    const provider = providers.find(item => item.id === link.issuer);
    return provider.label + ' (' + provider.issuer + ') · ' + link.subject;
  }).join(' and ');
  async function inspect(text, saved) {
    return verifyCorrespondence({ providers, links: saved, cache, now: Date.now(), text });
  }
  return {
    async receipts(saved) {
      const rows = [];
      for (const item of links.confirmations()) {
        const proof = await inspect(JSON.stringify(item.bundle), saved);
        if (proof && proof.id === item.id && proof.linkIds.every((id, i) => item.linkIds[i] === id)) {
          rows.push(describe(proof, saved));
        }
      }
      return rows;
    },
    async accept(file) {
      if (!file || file.size > fileLimit) return false;
      const text = new TextDecoder('utf-8', {fatal: true}).decode(await file.arrayBuffer());
      const before = await links.read();
      const proof = before.ok && await inspect(text, before.links);
      if (!proof || links.confirmations().some(item => item.statementId === proof.statementId)) return false;
      if (!await dialogs.confirm('Confirm both sign-ins?', describe(proof, before.links) +
        '\n\n' + CONFIRMATION_TEXT + '\n\nThis device saves only a receipt. Your accounts and chats stay separate.', 'Confirm')) return null;
      const after = await links.read();
      const fresh = after.ok && await inspect(text, after.links);
      if (!fresh || !proof.linkIds.every((id, i) => fresh.linkIds[i] === id)) return false;
      return (await links.confirm(fresh)).ok;
    }
  };
}
