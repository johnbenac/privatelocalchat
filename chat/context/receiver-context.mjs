// The host side of the context composer: gathers what one conversation holds (the records through the encounters facade, the person's memory and preferences, admitted designs, reports,
// documents) and hands it to the pure composer (chat/context/composer.mjs). It keeps nothing and writes nothing; every call reads afresh. The sender uses it only when a request is made
// FOR a receiving individual other than the default assistant (chat/core/sender.mjs buildInferenceMessages options.receiver); ordinary chat never comes here (docs/CONTEXT-COMPOSER.md).
//
// createReceiverContext({ encounters, memory(), prefs(), designs?(thread, receiver), reports?(thread, receiver), packageReports?(thread, receiver, policy), documents?(thread, view), policy?(thread, receiver), stages? })
//   -> async ({ thread, view, receiver }) -> the composer's result
//   encounters: the facade (window.plcApp.encounters): project, participants, events
import { composeContext } from './composer.mjs';
import { encounterId } from '../encounters/records.mjs';

export function createReceiverContext(host) {
  const { encounters, memory = () => null, prefs = () => null, designs = () => [], reports = () => [], packageReports, documents = () => [], policy = () => ({}), stages } = host;
  return async function receiverContext({ thread, view, receiver, scheduledScope, includePackageReports = true }) {
    const shown = {};
    for (const [id, info] of Object.entries(encounters.project(thread.id) || {})) if (info && !info.legacy && info.event) shown[id] = info.event;
    const known = scheduledScope && new Set(scheduledScope.events);
    const events = encounters.events({ thread: thread.id }).filter(event => event.occ.source !== 'plc:package-report-reply'
      && (!known || known.has(event.id)
        || (event.speaker === receiver && event.occ.source === 'plc:conversation-queue'
          && event.occ.id.startsWith(scheduledScope.run + '-'))));
    const ledger = {
      participants: Object.fromEntries(encounters.participants({ thread: thread.id }).map((p) => [p.id, p])),
      events: Object.fromEntries(events.map((e) => [e.id, e])),
    };
    const chosen = policy(thread, receiver) || {};
    const retained = includePackageReports && packageReports
      ? await packageReports(thread, receiver, chosen) : null;
    const result = await composeContext({
      receiver, encounter: { id: encounterId(thread.id), msgs: shown }, ledger, thread: { id: thread.id, temporary: Boolean(thread.temporary), systemPrompt: thread.systemPrompt },
      messages: view.messages, summary: view.summary || null, documents: await documents(thread, view), design: await designs(thread, receiver), reports: [...await reports(thread, receiver), ...(retained?.entries ?? [])],
      memory: memory(), preferences: prefs(), policy: chosen, stages,
    });
    const usedReports = result.items.filter(item => item.provenance?.packageRoot).map(item => item.id);
    if (usedReports.length) {
      const policyProof = JSON.stringify(chosen);
      const individual = ledger.participants[receiver]?.individualId;
      result.reportsCurrent = () => JSON.stringify(policy(thread, receiver) || {}) === policyProof
        && retained.current(usedReports)
        && encounters.participants({ thread: thread.id }).some(p => p.id === receiver && p.individualId === individual);
    }
    const pending = (result.items ?? []).map(item => item.provenance?.eventId).filter(Boolean);
    const checked = new Set();
    let scheduledRestricted = false;
    while (pending.length) {
      const id = pending.pop();
      if (checked.has(id)) continue;
      checked.add(id);
      const event = ledger.events[id];
      const source = event?.occ?.source;
      if (source?.startsWith('connector:') || source === 'plc:scoped-receiver-reply') {
        return { ...result, feedRestricted: true, scheduledRestricted };
      }
      if (source === 'plc:conversation-queue') scheduledRestricted = true;
      pending.push(...(event?.derivedFrom ?? []));
    }
    return { ...result, feedRestricted: false, scheduledRestricted };
  };
}
