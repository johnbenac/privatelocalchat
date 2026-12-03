// A local model can use a private feed once for a named recipient. Its answer
// belongs to that recipient's ledger, and never enters the shared transcript.
import { messagesForInference } from '../../conversation-messages.mjs';
import { assistantId, audienceWithin, digestOf, encounterId, isId, personId, tupleDigest } from './records.mjs';

const source = 'plc:scoped-receiver-reply';
const refuse = (code, message) => ({ ok: false, code, message });
const cancelled = () => refuse('cancelled', 'The private reply was stopped.');
const bindingChanged = () => refuse('local-model-changed', 'The selected on-device model changed. The private reply was not published.');
const provenanceUnavailable = () => refuse('provenance-unavailable', 'The saved sources for this reply could not be verified.');
const localKinds = new Set(['local-cpu', 'local-webgpu']);

function selectedModel(models) {
  const model = models();
  const load = model?.state?.load;
  const info = load?.info;
  if (model?.mode !== 'local' || !model.ready || load?.state !== 'ready' || !isId(load.tier)
      || model.selectedTier !== load.tier || !localKinds.has(info?.capabilities?.kind)
      || !isId(info.modelId) || !isId(info.runtime) || typeof model.generate !== 'function') return null;
  return { model, generate: model.generate, tier: load.tier, modelId: info.modelId, runtime: info.runtime };
}

function sourceEvents(composed, events, receiver, prompt) {
  if (composed.error || composed.receiver !== receiver || !composed.items.length || composed.view.systemPrompt
      || composed.view.summary || Object.keys(composed.options.attachmentText).length) return null;
  // This bounded path has durable provenance only for ledger events and attributed
  // transcript text. Other composer inputs may be legitimate but cannot be cited here.
  const selected = new Map();
  const visited = new Set();
  const pending = [];
  const transcript = [], preamble = [];
  let addressedPrompt = false;
  for (const item of composed.items) {
    const p = item.provenance;
    if (!p || !isId(p.eventId)) return null;
    const event = events.get(p.eventId);
    if (!event || event.content?.text !== item.text) return null;
    if (p.source === 'transcript' && item.kind === 'message' && p.messageId === event.message) {
      transcript.push([p.messageId, item.role, item.text]);
      if (p.messageId === prompt.id && item.role === 'user') addressedPrompt = true;
    } else if (p.source === 'ledger-event' && item.kind === 'event' && !event.message && p.standing === event.standing) {
      preamble.push('Report (standing: ' + event.standing + '):\n' + item.text);
    } else return null;
    pending.push(p.eventId);
  }
  const view = composed.view.messages;
  if (!addressedPrompt || view.some(message => message.attachments?.length || message.tools?.length)
      || JSON.stringify(view.map(m => [m.id, m.role, m.content])) !== JSON.stringify(transcript)
      || JSON.stringify(composed.options.preamble) !== JSON.stringify(preamble)) return null;
  while (pending.length) {
    const id = pending.pop();
    if (visited.has(id)) continue;
    visited.add(id);
    const event = events.get(id);
    if (!event || event.state !== 'final' || typeof event.content?.text !== 'string'
        || event.content.digest !== digestOf(event.content.text)
        || !audienceWithin({ scope: 'list', participants: [receiver] }, event.audience)) return null;
    selected.set(id, event.content.digest);
    pending.push(...(event.derivedFrom ?? []));
  }
  return selected;
}

function recordedReply(event, { thread, receiver, occurrence, modelLabel, derivedFrom }) {
  return event?.encounter === encounterId(thread.id)
    && event.occ.source === occurrence.source && event.occ.id === occurrence.id
    && event.speaker === assistantId(thread.id) && event.expression === 'model'
    && event.modality === 'text' && event.state === 'final' && !event.message && !event.inTranscript
    && event.authority === 'none' && event.observed === false && event.runtime?.label === modelLabel
    && event.audience.scope === 'list' && event.audience.participants.length === 1
    && event.audience.participants[0] === receiver && event.derivedFrom?.length === derivedFrom.length
    && derivedFrom.every(id => event.derivedFrom.includes(id));
}

export function createScopedReceiverReply({ encounters, receiverFeed, receiverContext,
  models = () => globalThis.window?.localModels, modelEvents = globalThis.window } = {}) {
  const running = new Set();

  return async function scopedReceiverReply({ thread, receiver, feedId, mode, message, signal }) {
    if (signal?.aborted) return cancelled();
    if (mode !== 'new' || !isId(message?.id) || message.role !== 'user' || thread?.temporary || thread?.mind
        || !isId(thread?.id) || !isId(feedId) || receiver === assistantId(thread.id) || receiver === personId(thread.id)) {
      return refuse('unsupported-reply', 'A private feed reply requires a new message in a saved chat and a named receiver.');
    }
    const ref = { thread: thread.id };
    const recipient = encounters.participants(ref).find(p => p.id === receiver);
    if (recipient?.kind !== 'agent' || !isId(recipient.individualId)) {
      return refuse('unknown-receiver', 'The private reply needs a registered receiving individual.');
    }
    const binding = selectedModel(models);
    if (!binding) return refuse('local-model-required', 'Load the selected on-device model before using a private feed.');
    const modelLabel = binding.modelId + ' · ' + binding.runtime;
    if (modelLabel.length > 160) return bindingChanged();
    const attemptId = tupleDigest(source, thread.id, message.id, feedId, receiver);
    if (running.has(attemptId)) return refuse('busy', 'This private reply is already in progress.');
    const sameModel = () => {
      const current = selectedModel(models);
      return current && Object.keys(binding).every(key => current[key] === binding[key]);
    };
    let modelMoved = false;
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const trackModel = () => {
      if (sameModel()) return;
      modelMoved = true;
      controller.abort();
    };
    const stillBound = () => !modelMoved && !signal?.aborted && !controller.signal.aborted && sameModel();
    const status = () => modelMoved || !sameModel() ? bindingChanged() : cancelled();

    running.add(attemptId);
    signal?.addEventListener('abort', cancel, { once: true });
    modelEvents?.addEventListener('local-model-state', trackModel);
    try {
      let prepared;
      try {
        prepared = await receiverFeed.prepare({ feedId, receiver, thread, signal: controller.signal });
      } catch {
        return stillBound() ? refuse('feed-unavailable', 'The selected private feed could not be used for this receiver.') : status();
      }
      if (!stillBound()) return status();
      const promptIndex = thread.messages.findIndex(m => m.id === message.id);
      const namespace = encounters.ledgerState();
      if (promptIndex < 0 || !namespace.ok) return provenanceUnavailable();
      const events = () => new Map(encounters.events(ref).map(e => [e.id, e]));
      if (!Number.isSafeInteger(prepared?.revision) || prepared.revision < 0) return provenanceUnavailable();
      const occurrence = { source, id: tupleDigest(attemptId, prepared.revision) };
      const scopedResult = (event, duplicate) => ({ ok: true, thread: thread.id, receiver, eventId: event.id, duplicate });
      if (!await prepared.confirm()) return refuse('feed-changed', 'The selected private feed changed.');
      if (!stillBound()) return status();
      const storedEvents = events();
      const existing = [...storedEvents.values()].find(e => e.occ.source === source && e.occ.id === occurrence.id);
      if (existing) {
        const derivedFrom = existing.derivedFrom ?? [];
        const hasPrompt = derivedFrom.some(id => storedEvents.get(id)?.message === message.id);
        return hasPrompt && recordedReply(existing, { thread, receiver, modelLabel, occurrence, derivedFrom })
          ? scopedResult(existing, true) : provenanceUnavailable();
      }
      const view = { ...thread, messages: thread.messages.slice(0, promptIndex + 1) };
      const composed = await receiverContext({ thread, view, receiver, includePackageReports: false });
      const dependencies = sourceEvents(composed, events(), receiver, message);
      if (!dependencies) return provenanceUnavailable();
      const derivedFrom = [...dependencies.keys()];
      const receipt = { thread, receiver, modelLabel, occurrence, derivedFrom };
      const settledBeforeCompose = new Set([...storedEvents.values()]
        .filter(e => e.state === 'final').map(e => e.id));
      const recipientAudience = { scope: 'list', participants: [receiver] };
      const currentProvenance = (verifiedLedger = null) => {
        const current = verifiedLedger ? new Map(Object.values(verifiedLedger.events)
          .filter(e => e.encounter === encounterId(thread.id)).map(e => [e.id, e])) : events();
        const state = verifiedLedger ? { ok: true, epoch: verifiedLedger.epoch } : encounters.ledgerState();
        if (!state.ok || state.epoch !== namespace.epoch) return false;
        if (!derivedFrom.every(id => {
          const event = current.get(id);
          return event?.state === 'final' && event.content?.digest === dependencies.get(id)
            && digestOf(event.content.text) === dependencies.get(id) && audienceWithin(recipientAudience, event.audience);
        })) return false;
        // An older event remains present after a correction. A newly final
        // replacement of any input is enough to invalidate this attempt.
        return ![...current.values()].some(event => event.state === 'final' && !settledBeforeCompose.has(event.id)
          && (dependencies.has(event.corrects) || dependencies.has(event.supersedes))
          && audienceWithin(recipientAudience, event.audience));
      };
      if (!await prepared.confirm()) return refuse('feed-changed', 'The selected private feed changed.');
      if (!stillBound()) return status();
      if (!currentProvenance()) return provenanceUnavailable();

      const request = messagesForInference(composed.view, composed.options);
      let finishReason;
      const text = await binding.generate.call(binding.model, request, {
        signal: controller.signal,
        onFinish: value => { finishReason = value.finishReason; }
      });
      if (!stillBound()) return status();
      if (typeof text !== 'string' || !text.trim() || !['stop', 'length'].includes(finishReason)) {
        return refuse('no-final-reply', 'The model did not produce a final private reply.');
      }

      const stored = await prepared.withCurrent(async registryGuard => {
        const authority = () => stillBound() && registryGuard();
        if (!authority()) return status();
        if (!currentProvenance()) return provenanceUnavailable();
        const guard = ledger => authority() && currentProvenance(ledger);
        const received = await encounters.receive({
          thread: thread.id, speaker: assistantId(thread.id), audience: [receiver], expression: 'model',
          modality: 'text', standing: 'recorded', text, occurrence, derivedFrom, transcript: false,
          authority: 'none', observed: false, runtime: modelLabel, outcome: finishReason === 'length' ? 'length' : 'complete',
        }, { guard });
        if (!received.ok) return refuse(received.code, received.message ?? 'The private reply could not be confirmed.');
        if (!guard() || !recordedReply(received.event, receipt)) {
          return refuse('reply-unconfirmed', 'The stored private reply could not be confirmed for this request.');
        }
        return scopedResult(received.event, Boolean(received.duplicate));
      });
      return stored.ok ? stored.value : refuse('feed-changed', 'The selected private feed changed.');
    } catch {
      return stillBound() ? refuse('private-reply-failed', 'The private reply could not be completed.') : status();
    } finally {
      running.delete(attemptId);
      signal?.removeEventListener('abort', cancel);
      modelEvents?.removeEventListener('local-model-state', trackModel);
    }
  };
}
