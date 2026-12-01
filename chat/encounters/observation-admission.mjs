// PLC's admission seam for connectors draft.1 at Platform commit
// 05f456953bd2738e2514a016d2f51660450e1d16. Only the trusted host supplies
// approval. The observation carries neither authority nor the PLC audience.
import { encounterId, isId, tupleDigest } from './records.mjs';

const SOURCE_ID = /^[A-Za-z0-9][A-Za-z0-9._:~-]{0,127}$/;
const SOURCE_WORD = /^[a-z][a-z0-9-]{0,47}$/;
const MAX_TEXT_LENGTH = 16 * 1024;

const identifier = value => typeof value === 'string' && SOURCE_ID.test(value);
const word = value => typeof value === 'string' && SOURCE_WORD.test(value);
const revision = value => Number.isSafeInteger(value) && value > 0;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const refuse = code => ({ ok: false, code });

/** Build a connector cognition boundary from one explicit local approval. */
export function createObservationAdmission({ encounters, approval } = {}) {
  if (!record(approval) || !identifier(approval.sourceId) || !identifier(approval.policyId)
      || !revision(approval.policyRevision) || !word(approval.kind) || !word(approval.sourceAudience)
      || !isId(approval.thread) || !isId(approval.speaker) || !Array.isArray(approval.audience)
      || !approval.audience.length || approval.audience.length > 64
      || !approval.audience.every(isId) || new Set(approval.audience).size !== approval.audience.length
      || typeof encounters?.participants !== 'function' || typeof encounters?.receive !== 'function') {
    throw new TypeError('Observation admission requires local source, policy, speaker and audience approval.');
  }

  const { sourceId, policyId, policyRevision, sourceAudience, kind, thread, speaker } = approval;
  const audience = [...approval.audience];
  const encounter = encounterId(thread);

  return Object.freeze({
    async admit(observation) {
      if (!record(observation) || observation.type !== 'observation' || observation.standing !== 'observation'
          || !identifier(observation.id) || !revision(observation.revision) || typeof observation.deleted !== 'boolean') {
        return refuse('invalid-observation');
      }
      if (observation.sourceId !== sourceId || observation.policyId !== policyId
          || observation.policyRevision !== policyRevision || observation.kind !== kind
          || observation.audience !== sourceAudience) return refuse('observation-not-approved');
      if (observation.freshness !== 'current' || observation.continuity !== 'unbroken'
          || (observation.afterGap !== undefined && observation.afterGap !== false)) {
        return refuse('observation-continuity-unproven');
      }
      if (observation.deleted) return refuse('observation-deletion-unmapped');
      const text = record(observation.data) && Object.hasOwn(observation.data, 'text')
        ? observation.data.text : null;
      if (typeof text !== 'string' || text.length > MAX_TEXT_LENGTH || !text.trim()) return refuse('observation-text-unmapped');

      const participants = new Set(encounters.participants({ thread }).map(participant => participant.id));
      if (!participants.has(speaker)) return refuse('observation-speaker-unregistered');
      if (!audience.every(participant => participants.has(participant))) return refuse('observation-audience-unregistered');

      const received = await encounters.receive({
        thread, speaker, audience: [...audience], expression: 'external', modality: 'text',
        standing: 'reported', transcript: false, authority: 'none', observed: false, text,
        occurrence: {
          source: 'connector:' + sourceId,
          id: tupleDigest('connector-observation', sourceId, kind, observation.id, observation.revision)
        }
      });
      if (!received.ok) return refuse(received.code);

      // Occurrences are deduplicated across the ledger. A change of local mapping
      // does not move the original report or give the new mapping its receipt.
      const event = received.event;
      if (event.encounter !== encounter || event.speaker !== speaker || event.audience.scope !== 'list'
          || event.audience.participants.length !== audience.length
          || !audience.every(participant => event.audience.participants.includes(participant))
          || event.standing !== 'reported' || event.expression !== 'external'
          || event.modality !== 'text' || event.inTranscript || event.authority !== 'none' || event.observed) {
        return refuse('observation-mapping-conflict');
      }
      return { ok: true, duplicate: received.duplicate };
    }
  });
}
