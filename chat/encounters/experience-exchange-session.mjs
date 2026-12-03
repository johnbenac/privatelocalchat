import { composeContext } from '../context/composer.mjs';
import { messagesForInference } from '../../conversation-messages.mjs';
import { encounterId, tupleDigest } from './records.mjs';
import { createBrowserExperienceExchange } from './experience-exchange-browser.mjs';
import { createExperienceExchangeReceiver } from './experience-exchange-receiver.mjs';
import { createExperienceExchangeStore } from './experience-exchange-store.mjs';
import { validateExperienceMailboxPair } from './experience-mailbox-client.mjs';

const fault = code => Object.assign(new Error('Experience exchange: ' + code), { code });
const SCOPE = ['stream', 'publisher', 'recipient', 'epoch'];
const LOCAL_RUNTIMES = new Set(['local-cpu', 'local-webgpu']);

export function mailboxReportItems(report, recipient) {
  const id = event => 'mailbox:' + tupleDigest(report.id, report.revision, event);
  if (!report.audience.includes(recipient)) return [];
  const eligible = report.events.filter(event => event.audience.includes(recipient));
  const older = new Set(eligible.flatMap(event => [event.corrects, event.supersedes]).filter(Boolean));
  return eligible.filter(event => !older.has(event.id) && typeof event.content?.text === 'string')
    .map(event => ({
      id: id(event.id), text: event.content.text, audience: [recipient], standing: 'reported',
      speaker: event.speaker, derivedFrom: event.derivedFrom.map(id),
    }));
}

export function createExperienceExchangeSession({ encounters, currentThread, models, fetchImpl }) {
  return async function createSession(thread, receiver) {
    const selected = currentThread();
    const participant = encounters.facade.participants({ thread }).find(value => value.id === receiver);
    if (selected?.id !== thread || selected.temporary || !participant || participant.kind !== 'agent') throw fault('choose-saved-recipient');
    let active = true;
    const cancellation = new AbortController();
    const signal = cancellation.signal;
    const guard = () => active && currentThread()?.id === thread && !currentThread()?.temporary &&
      encounters.facade.participants({ thread }).some(value => value.id === receiver && value.individualId === participant.individualId);
    const { scope, sourceSystem } = await createBrowserExperienceExchange({ fetchImpl }).profile({ signal });
    if (!guard()) throw fault('receiver-approval-changed');
    const remote = createBrowserExperienceExchange({ recipient: scope.recipient, fetchImpl });
    const bridge = Object.fromEntries(Object.entries(remote).map(([name, call]) => [
      name, (...args) => name === 'open' || name === 'resnapshot'
        ? call({ ...args[0], signal }) : call(args[0], { ...args[1], signal }),
    ]));
    const store = createExperienceExchangeStore({
      mutateLedger: encounters.commit.mutateLedger, snapshot: encounters.snapshot,
      thread, receiver, scope, sourceSystem, guard,
    });
    const bound = await store.bind();
    if (!bound.ok) throw fault(bound.code);
    const controller = createExperienceExchangeReceiver({ bridge, scope, store, guard });
    async function checkCurrent(view) {
      const service = await bridge.resnapshot();
      if (!SCOPE.every(key => service.scope?.[key] === scope[key]) ||
          service.checkpoint < view.result.checkpoint.position || !view.current()) throw fault('source-changed');
      for (const { report, position, receipt } of view.result.reports) {
        const row = service.entries.find(item => item.receipt?.position === position);
        if (!row?.available || row.outcome?.decision !== 'accepted' ||
            row.receipt?.fingerprint !== receipt?.fingerprint || row.receipt?.operationId !== receipt?.operationId ||
            row.entry?.reportId !== report.id || row.entry?.revision !== report.revision) throw fault('source-changed');
        await validateExperienceMailboxPair(row, scope);
      }
    }
    let asking = false;
    return Object.freeze({
      scope, receiver: controller,
      disconnect() { active = false; cancellation.abort(); },
      async ask(question) {
        if (asking) throw fault('receiver-busy');
        if (typeof question !== 'string' || !question.trim() || question.length > 4000) throw fault('write-a-question');
        const localModel = models();
        const load = localModel?.state?.load;
        const model = load?.info?.modelId;
        const tier = load?.tier;
        const artifact = localModel?.artifactFor?.(tier);
        if (localModel?.mode !== 'local' || !localModel.ready || load?.state !== 'ready' ||
            tier !== localModel.selectedTier || !tier || !model || !artifact ||
            !LOCAL_RUNTIMES.has(load.info.capabilities?.kind) || typeof localModel.generate !== 'function') {
          throw fault('on-device-model-required');
        }
        const binding = { tier, model, artifact };
        const modelStillCurrent = () => models() === localModel && localModel.mode === 'local' &&
          localModel.ready && localModel.selectedTier === tier && localModel.state?.load?.tier === tier &&
          localModel.state?.load?.info?.modelId === model && localModel.artifactFor(tier) === artifact;
        asking = true;
        try {
          const view = store.visible();
          if (!view.ok || !view.result.reports.length) throw fault('no-confirmed-report');
          await checkCurrent(view);
          const reports = view.result.reports.flatMap(({ report }) => mailboxReportItems(report, scope.recipient));
          const composed = await composeContext({
            receiver, encounter: { id: encounterId(thread), msgs: {} },
            ledger: { participants: { [receiver]: participant }, events: {} },
            reports, policy: { handleMap: { [scope.recipient]: receiver } },
          });
          if (composed.error || !composed.items.some(item => item.kind === 'report') ||
              !view.current() || !modelStillCurrent()) throw fault('source-changed');
          const request = messagesForInference({
            ...composed.view, messages: [{ role: 'user', content: question.trim() }],
          }, composed.options);
          await checkCurrent(view);
          if (!view.current() || !modelStillCurrent()) throw fault('source-changed');
          const text = await localModel.generate(request, { signal, binding });
          await checkCurrent(view);
          if (!modelStillCurrent() || typeof text !== 'string' || !text.trim()) throw fault('private-reply-unconfirmed');
          return { text };
        } finally { asking = false; }
      },
    });
  };
}
