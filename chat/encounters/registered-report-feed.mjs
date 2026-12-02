// Build the Platform registry view from the app-owned approval. Its grant is
// reconstructed only while the saved selection still matches this feed session.
import { CONFIG_FORMAT } from '../../vendor/connector-browser-esm/contracts/connections/0.1.0-draft.4/registry.mjs';

export function createRegisteredReportFeed({ registry, createRegistry, apply, registeredHttpFeed, resolveSecret }) {
  const empty = createRegistry({ format: CONFIG_FORMAT, providers: [], connections: [], selected: {} });
  if (!empty.ok) throw new Error('The feed registry could not be initialized.');

  return function openFeed({ feed, revision }) {
    const { approval, baseUrl, secretRef, label } = feed;
    const { sourceId, sourceAudience, policyId, policyRevision } = approval;
    const kinds = ['report'];
    const provider = 'service:plc/receiver-report';
    const connection = 'conn:receiver-report';
    const configured = createRegistry({
      format: CONFIG_FORMAT,
      providers: [{ id: provider, label, visibility: 'private', roles: ['data-feed'],
        endpoints: [{ id: 'main', url: baseUrl }] }],
      connections: [{ id: connection, label, visibility: 'private', role: 'data-feed', provider,
        endpointId: 'main', profile: { profile: 'provisional/cap/state-feed', version: '0' },
        routes: [{ kind: 'lan', endpointId: 'main' }], selectedRoute: 0,
        ...(secretRef ? { secretRef } : {}) }],
      selected: { 'data-feed': [connection, 1] }
    });
    if (!configured.ok) throw new Error('The selected feed address could not be registered.');
    const allowed = apply(configured.state, {
      op: 'grant', role: 'data-feed', destination: baseUrl, effect: 'allow',
      scope: { operations: ['read'], categories: kinds }
    }, 'plc-selected-receiver-feed');
    if (!allowed.ok) throw new Error('The selected feed grant is invalid.');

    return registeredHttpFeed({
      baseUrl, resolveSecret,
      descriptor: {
        contract: 'platform/connector/1', sourceId, class: 'feed', audience: sourceAudience, access: 'read', upload: false,
        declaration: { contract: 'platform/state-source/1', sourceId, kinds, delta: 'full', stream: true, resume: 'from-cursor' }
      },
      policy: { policyId, sourceId, revision: policyRevision, audience: sourceAudience,
        select: { kinds, fields: { report: ['text'] } }, mapping: { owner: 'plc', name: 'context' } },
      async readRegistry() {
        const current = await registry.withFeed(feed.id, () => true, { expectedRevision: revision });
        return current.ok && current.value === true ? allowed.state : empty.state;
      }
    });
  };
}
