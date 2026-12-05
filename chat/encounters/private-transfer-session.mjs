import { composeContext } from '../context/composer.mjs';
import { messagesForInference } from '../../conversation-messages.mjs';
import { encounterId } from './records.mjs';
import { createBrowserPrivateTransfer } from './private-transfer-browser.mjs';
import { createPrivateTransferReceiver } from './private-transfer-receiver.mjs';
import { createPrivateTransferStore } from './private-transfer-store.mjs';
import { mailboxReportItems } from './experience-exchange-session.mjs';

const fault = code => Object.assign(new Error('Private transfer: ' + code), { code });
const LOCAL_RUNTIMES = new Set(['local-cpu', 'local-webgpu']);

// A sealed file or a private endpoint, received for one saved conversation and
// one named agent. Same answers as the mailbox: private to that individual.
export function createPrivateTransferSession({ encounters, currentThread, models, fetchImpl }) {
  return async function createSession(thread, receiver) {
    const selected = currentThread();
    const participant = encounters.facade.participants({ thread }).find(value => value.id === receiver);
    if (selected?.id !== thread || selected.temporary || !participant || participant.kind !== 'agent') throw fault('choose-saved-recipient');
    let active = true;
    const cancellation = new AbortController();
    const signal = cancellation.signal;
    const guard = () => active && currentThread()?.id === thread && !currentThread()?.temporary &&
      encounters.facade.participants({ thread }).some(value => value.id === receiver && value.individualId === participant.individualId);
    const remote = createBrowserPrivateTransfer({ fetchImpl });
    const profile = await remote.profile({ signal });
    if (!guard()) throw fault('receiver-approval-changed');
    const scope = { sender: profile.sender, recipient: profile.recipient, epoch: profile.epoch };
    const bridge = {
      inbox: () => remote.inbox({ signal }), read: pair => remote.read(pair, { signal }),
      discard: pair => remote.discard(pair, { signal }), importFile: bytes => remote.importFile(bytes, { signal }),
    };
    if (typeof profile.sourceSystem !== 'string') throw fault('scope-refused');
    const store = createPrivateTransferStore({
      mutateLedger: encounters.commit.mutateLedger, snapshot: encounters.snapshot,
      thread, receiver, scope, sourceSystem: profile.sourceSystem, guard,
    });
    const bound = await store.bind();
    if (!bound.ok) throw fault(bound.code);
    const controller = createPrivateTransferReceiver({ bridge, store, recipient: scope.recipient, guard });
    let asking = false;
    return Object.freeze({
      scope: { publisher: scope.sender, recipient: scope.recipient, epoch: scope.epoch },
      receiver: controller,
      importFile: bytes => bridge.importFile(bytes),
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
          const text = await localModel.generate(request, { signal, binding });
          if (!view.current() || !modelStillCurrent() || typeof text !== 'string' || !text.trim()) throw fault('private-reply-unconfirmed');
          return { text };
        } finally { asking = false; }
      },
    });
  };
}
