// Project the one locally admitted design bound to this receiver.
import { personId, tupleDigest } from '../encounters/records.mjs';
import { handleState } from './attribution.mjs';

const empty = { entries: [], current: () => true };

export function createCharacterContext({ open }) {
  return async (thread, participant, policy, inputId) => {
    if (thread.temporary || thread.mind || participant?.kind !== 'agent' || !participant.individualId) return empty;

    const { id: receiver, individualId } = participant;
    const found = await open(individualId);
    if (!found.ok || found.record.individualId !== individualId) return empty;

    const { candidate, record, current } = found;
    if (!current()) return { entries: [], current, stale: true };
    const root = record.source.root;
    const subject = candidate.package.content.subjects.find(item => item.id === record.subject.id);
    const entries = [];
    const audience = [receiver, personId(thread.id)];
    const add = (kind, aspect, id, body, scope = audience, authoredAudience) => {
      if (typeof body !== 'string' || !body.trim()) return;
      entries.push({ id: 'admitted-context:' + tupleDigest(individualId, String(record.recordVersion), root, aspect, id),
        kind, individualId, text: body, audience: scope,
        authored: { packageRoot: root, subject: subject.id, aspect, entry: id, designId: candidate.design.designId,
          revision: candidate.design.revision, standing: candidate.design.standing, ...(authoredAudience && { audience: authoredAudience }) } });
    };
    add('design', null, subject.id, subject.summary);
    for (const aspect of subject.aspects ?? []) {
      if (aspect.scope?.kind !== 'subject' || aspect.claims?.some(claim => claim.visibility === 'author-only')) continue;
      if (aspect.definition === 'core:identity') {
        add('design', aspect.id, 'premise', aspect.value.premise);
        continue;
      }
      if (aspect.definition !== 'authored:lore-v1') continue;
      let remaining = aspect.value.budgetChars ?? 4096;
      for (const item of [...(aspect.value.entries ?? [])].sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))) {
        if (item.contexts?.length || (item.eligibleInputs?.length && !item.eligibleInputs.includes(inputId))) continue;
        const everyone = item.audience.includes('public');
        if (!everyone && !item.audience.some(handle => handleState(handle) === 'named'
          && Object.hasOwn(policy.handleMap ?? {}, handle) && policy.handleMap[handle] === receiver)) continue;
        if (item.text.length > remaining) continue;
        remaining -= item.text.length;
        add('lore', aspect.id, item.id, item.text, everyone ? audience : [receiver], item.audience);
      }
    }
    return { entries, current };
  };
}
