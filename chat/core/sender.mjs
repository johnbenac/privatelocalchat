// Sending: a message goes out, the reply is written into its bubble as it streams, and a bubble's own buttons (edit, retry, continue, regenerate, copy, branch...) work.
// It decides when to send and what to show; the engines are local-models.js (on this device) or the connected provider (an OpenAI-compatible request).
// createSender(host) returns { scheduleSave, flushSave, setGenerating, runReply, buildInferenceMessages, contextOptions, handleSendMessage, sendToApi, beginEdit,
// handleMessageAction, extensionFor }.
//
// host: g (the running answer: gen, controller, busy, with setters), M(), moduleBase(), currentThreadId(), and the page capabilities named in the destructure below
// (threads, the messages view, the provider settings, documents, the event list)
import { newId } from '../threads.mjs';
import { createConversationCore } from './conversation-core.mjs';
import { createConversationInvoker } from './conversation-invoker.mjs';
import { countData, createRequestRecorder, declaredByItems } from './request-recorder.mjs';
import { assistantId, audienceWithin, digestOf, personId } from '../encounters/records.mjs';

export function createSender(host) {
  const { saveThreads, persistThreads: persist, updateChatAvailability, updateSendButtonDisabled, getThread, STATUS, messagesView, providerName, renderMessages, events,
    schedulePaint, modelLabel, provider, updateAuthGuidance, isAuthError, buildAuthErrorMessage, renderThreadList, CONTINUE_PROMPT, getChatState,
    triggerEndpointGuidance, messageInput, docsUi, currentThread, threadTitleInput, growComposer, persistDraftNow, authTokenFor,
    deriveChatCompletionsUrl, showToast, el, copyText, downloadText, messageActionHandlers, offline } = host;
  const g = host.g;
  function captureExecution() {
    const models = window.localModels;
    const label = modelLabel();
    if (!models || models.mode === 'local') {
      const tier = models?.selectedTier;
      const info = models?.state?.tiers?.[tier]?.info;
      return Object.freeze({ kind: 'local', models, tier, model: info?.modelId,
        artifact: tier ? models.artifactFor?.(tier) : null, label });
    }
    const { endpoint, model } = provider.config;
    const { format, authStyle } = endpoint && model ? provider.apiSettings() : {};
    return Object.freeze({ kind: 'api', endpoint, model, format, authStyle, label,
      providerName: providerName(), token: endpoint && model ? authTokenFor(endpoint) : null });
  }

  function verifyLocalExecution(binding) {
    const models = window.localModels;
    if (!models) throw new Error('Inference controls have not initialized. Reload the app before sending.');
    const tier = models.selectedTier;
    const info = models.state?.tiers?.[tier]?.info;
    if (models !== binding.models || models.mode !== 'local'
        || (binding.tier != null && tier !== binding.tier)
        || (binding.model != null && info?.modelId !== binding.model)
        || (binding.artifact != null && models.artifactFor?.(tier) !== binding.artifact)) {
      throw Object.assign(new Error('The on-device model changed. Nothing was sent to another model.'), { code: 'local-model-changed' });
    }
    return models;
  }

  const conversation = createConversationCore({ invoke: createConversationInvoker({
    prepareProviderMessages: messages => docsUi.apiMessages(messages),
    fetchRequest: (...args) => fetch(...args),
    baseUrl: () => window.location.href,
    verifyLocalExecution
  }) });

  let saveTimer = null;
  const scheduleSave = () => { if (saveTimer) return; saveTimer = window.setTimeout(async () => { saveTimer = null; try { await saveThreads(); } catch { /* save failure is reported via onResult */ } }, 800); };
  const flushSave = async () => { if (saveTimer) { window.clearTimeout(saveTimer); saveTimer = null; } try { await saveThreads(); } catch { /* save failure is reported via onResult */ } };

  // "What was sent" (request-recorder.mjs): each request of an answer is recorded on its prompt. A resend is saved at once, a response with the next save.
  const recordRequests = (thread, before, execution) => {
    const prompt = thread.messages.slice(0, before).findLast(m => m.role === 'user');
    if (!prompt || !execution.endpoint || !execution.model) return null;
    return createRequestRecorder(prompt, { endpoint: execution.endpoint, base: window.location?.href, model: execution.model, key: execution.token,
      changed: again => { if (again) flushSave(); else scheduleSave(); } });
  };

  function setGenerating(on) {
    g.busy = on;
    document.getElementById('stopGeneration').hidden = !on;
    updateChatAvailability();
    updateSendButtonDisabled();
  }

  /**
   * Write one assistant reply for a conversation.
   *  new         a fresh assistant message after the last prompt
   *  regenerate  another answer to the same prompt; the earlier one stays as a version
   *  retry       the same request again, in place (nothing was produced the first time)
   *  continue    append to a stopped, cut-off or failed answer
   */
  async function runReply(threadId, { mode = 'new', message = null, receiver = null, feedId = null, prompt = null, localOnly = false, execution = null } = {}) {
    const thread = getThread(threadId);
    if (!thread || g.gen) return { ok: false, code: 'busy' };
    if (feedId !== null) {
      if (typeof host.scopedReceiverReply !== 'function') {
        return { ok: false, code: 'feed-reply-scope-unavailable' };
      }
      const controller = new AbortController();
      g.gen = { threadId, messageId: prompt?.id, controller };
      g.controller = controller;
      setGenerating(true);
      try {
        return await host.scopedReceiverReply({ thread, receiver, feedId, mode, message: prompt, signal: controller.signal });
      } finally {
        g.gen = null;
        g.controller = null;
        setGenerating(false);
      }
    }
    execution ??= captureExecution();
    if (localOnly && execution.kind !== 'local') return { ok: false, code: 'local-model-required' };
    const local = execution.kind === 'local';
    const S = STATUS();
    contextSources = [];
    const needsPrep = local && execution.models && !execution.models.ready;
    const reply = conversation.openReply({ thread, message, mode, model: host.M().model,
      status: needsPrep ? S.PREPARING : S.STREAMING, streamingStatus: S.STREAMING });
    const { message: msg, base: baseText } = reply;
    if (needsPrep) messagesView.prep = { messageId: msg.id, progress: { phase: 'starting' }, card: null, question: thread.messages[thread.messages.indexOf(msg) - 1]?.content || '' };
    const controller = new AbortController();
    g.gen = { threadId, messageId: msg.id, controller };
    g.controller = controller;
    const generationStatus = document.getElementById('generationStatus');
    generationStatus.hidden = false;
    generationStatus.textContent = needsPrep ? 'Getting on-device chat ready…' : local ? messagesView.generatingLabel() : 'Waiting for ' + execution.providerName + '…';
    setGenerating(true);
    // A request to a provider is composed before the start is saved, so that save already says what is about to go out. One for a receiving individual is composed
    // again after it, because the choices of what that receiver may see are read right before sending.
    const sent = local ? null : recordRequests(thread, thread.messages.indexOf(msg), execution);
    let composed = null;
    if (sent) {
      try {
        composed = { context: await buildInferenceMessages(thread, thread.messages.indexOf(msg), mode, { receiver, sharedReply: true, onData: sent.count }) };
        sent.open();
      } catch (error) { composed = { error }; }
    }
    // Dispatch only after the selected host repository confirms the start.
    const started = await reply.saveStart(() => persist(threadId, startWords[mode]));
    if (!started.saved) {
      sent?.close();
      messagesView.prep = null; g.gen = null; g.controller = null;
      generationStatus.textContent = 'Not started. Nothing was sent to the model and nothing was changed.';
      setGenerating(false);
      if (threadId === host.currentThreadId()) messagesView.renderMessages(thread, { keepScroll: true });
      return { ok: false, code: started.code || 'not-saved' };
    }
    if (threadId === host.currentThreadId()) messagesView.renderMessages(thread, { keepScroll: false });
    events.emit('reply:start', thread, msg);
    const index = thread.messages.indexOf(msg);
    let streamed = '', finished = { ok: true };
    const onText = full => {
      streamed = full;
      reply.setText(full);
      host.M().model.syncActiveVersion(msg);
      generationStatus.textContent = (local ? (messagesView.generatingLabel() + ' ') : 'Receiving the response… ') + full.length + ' characters written';
      messagesView.schedulePaint(threadId, msg);
      scheduleSave();
      events.emit('reply:text', thread, streamed);
    };
    try {
      if (needsPrep) {
        // First message on this device: get a model (download once, load) while showing what is happening, then answer.
        await verifyLocalExecution(execution).ensureReady({ signal: controller.signal, onProgress: p => {
          if (!messagesView.prep) return;
          messagesView.prep.progress = p; messagesView.prep.card?.update(p);
          generationStatus.textContent = p.phase === 'download' ? 'Downloading the chat model' + (p.modelName ? ' ' + p.modelName : '') + '… ' + Math.round((p.fraction || 0) * 100) + '%' : p.phase === 'load' ? 'Loading the chat model' + (p.modelName ? ' ' + p.modelName : '') + ' into memory…' : 'Getting on-device chat ready…';
        } });
        messagesView.prep = null;
        msg.status = S.STREAMING;
        generationStatus.textContent = messagesView.generatingLabel();
        if (threadId === host.currentThreadId()) messagesView.renderMessages(thread, { keepScroll: false });
      }
      if (composed?.error) throw composed.error;
      const context = structuredClone(composed && receiver == null ? composed.context
        : await buildInferenceMessages(thread, index, mode, { receiver, sharedReply: true, onData: sent?.count }));
      let result, retryOf;
      for (let attempt = 0; ; attempt++) {
        const attemptId = globalThis.crypto?.randomUUID?.() ?? newId();
        try {
          result = await sendToApi(context, controller.signal, onText, execution, null, { attemptId, retryOf, observe: sent?.post });
          break;
        }
        catch (err) {
          // A model that was only just loaded can fail its very first request. That is the app's problem to retry, not the person's.
          const transient = local && err?.code !== 'local-model-changed' && attempt === 0 && !streamed && err?.name !== 'AbortError' && !['context-overflow', 'invalid-request', 'aborted'].includes(err?.class);
          if (!transient) throw err;
          retryOf = attemptId;
          console.warn('Retrying the first request once:', err);
          generationStatus.textContent = 'Getting the model ready again…';
          await verifyLocalExecution(execution).ensureReady({ signal: controller.signal });
        }
      }
      reply.setText(result.text);
      if (result.finishReason === 'length') msg.status = S.LENGTH; else delete msg.status;
      generationStatus.textContent = msg.status === S.LENGTH ? 'The response reached the context limit.' : 'Response complete.';
      msg.model = execution.label;
      if (!local && provider.config.endpoint === execution.endpoint) provider.authErrors = 0;
      if (!local && provider.config.endpoint === execution.endpoint) offline?.noteRequest(true);
      updateAuthGuidance();
    } catch (err) {
      if (err?.name !== 'AbortError' && err?.code !== 'cancelled') console.error(err);
      const partial = typeof err?.partialText === 'string' ? err.partialText : streamed;
      reply.setText(partial);
      if (err?.name === 'AbortError' || err?.code === 'cancelled') {
        msg.status = S.STOPPED;
        generationStatus.textContent = err?.code === 'cancelled' ? 'The download was stopped. Your message is still here.' : 'Response stopped. The partial response has been kept.';
      } else {
        msg.status = S.FAILED;
        if (local && ['out-of-memory', 'load-failed'].includes(err?.class)) window.plcMemoryReady?.().then(m => m.offerFailure?.('chat', 'the chat model')).catch(() => {});
        const errorText = err && typeof err.message === 'string' && err.message ? err.message : 'Unknown error';
        // A request that never got an answer is the connection, not the provider: say so in words, and tell the connection layer. Only when the
        // connection layer agrees that the app is offline is it called "offline"; a stream that dropped on a working connection is "could not reach".
        const sameEndpoint = !local && provider.config.endpoint === execution.endpoint;
        const networkFailure = sameEndpoint && offline?.isNetworkError(err);
        if (networkFailure) offline.noteRequest(false, err);
        const isOffline = networkFailure && offline.connection.state === 'offline' && offline.providerPlace() === 'internet';
        msg.error = isOffline ? offline.reason('provider') : networkFailure ? offline.reason('unreachable') : isAuthError(err) ? buildAuthErrorMessage(errorText) : errorText;
        if (isOffline) msg.errorKind = 'offline'; else delete msg.errorKind;
        generationStatus.textContent = 'The response was interrupted. ' + (networkFailure ? msg.error : errorText);
        if (sameEndpoint) provider.authErrors = isAuthError(err) ? Math.min(provider.authErrors + 1, 3) : 0;
      }
      updateAuthGuidance();
      // A stop that produced nothing leaves nothing behind.
      if (msg.status === S.STOPPED && !msg.content.trim()) {
        if (mode === 'regenerate' && msg.versions) {
          msg.versions.pop();
          if (msg.versions.length > 1) host.M().model.selectVersion(msg, msg.versions.length - 1); else { const v = msg.versions[0]; msg.content = v.content; if (v.status) msg.status = v.status; else delete msg.status; delete msg.versions; delete msg.versionIndex; }
        } else if (mode === 'new') {
          thread.messages.splice(thread.messages.indexOf(msg), 1);
        } else { msg.status = baseText ? S.STOPPED : S.FAILED; }
      }
    } finally {
      sent?.close();
      if (messagesView.prep?.messageId === msg.id) messagesView.prep = null;
      if (contextSources.length) msg.sources = contextSources; else if (mode !== 'continue') delete msg.sources;
      host.M().model.syncActiveVersion(msg);
      g.gen = null; g.controller = null;
      host.M().model.touch(thread);
      if (saveTimer) { window.clearTimeout(saveTimer); saveTimer = null; }
      let ended; try { ended = await persist(threadId, 'The answer is on screen but was not saved'); } catch { ended = { saved: false }; }
      // an answer that could not be stored stays in this tab (the baseline did not move, so the next save of this chat tries again) and says so where the status is read
      if (!ended.saved) generationStatus.textContent += ' It could not be saved yet; it is tried again with the next change.';
      finished = { ok: true, saved: ended.saved };
      if (threadId === host.currentThreadId()) messagesView.renderMessages(thread, { keepScroll: true });
      setGenerating(false);
      renderThreadList();
      events.emit('reply:end', thread, msg);
    }
    return finished;
  }
  const startWords = { new: 'Your message was not answered', regenerate: 'The new answer was not started', retry: 'The retry was not started', continue: 'The continuation was not started' };
  let contextSources = [];

  // options.receiver: the participant id of a receiving individual OTHER than the conversation's default assistant (or the person). Then, and only then, the request is composed for that receiver
  // (chat/context/composer.mjs: filtered before anything is retrieved, summarised or projected) and the global collectors (memory, preferences, folder text, documents) are NOT asked.
  // No receiver, or the default assistant: exactly the request this function has always built.
  async function buildInferenceMessages(thread, index, mode, { receiver = null, sharedReply = false, captureInputs, scheduledScope, onData } = {}) {
    const continuationPrompt = mode === 'continue' ? CONTINUE_PROMPT : undefined;
    const view = { ...thread, messages: thread.messages.slice(0, mode === 'continue' ? index + 1 : index) };
    // the answer being continued is already written: it is context, not a reply in progress
    if (mode === 'continue') view.messages[index] = { ...view.messages[index], status: undefined };
    if (receiver != null && receiver !== assistantId(thread.id) && receiver !== personId(thread.id)) {
      // fail closed: a request for a receiving individual is never built without the composer
      if (typeof host.receiverContext !== 'function') throw Object.assign(new Error('No context composer is available, so nothing was sent for this receiver.'), { code: 'composer-unavailable' });
      const composed = await host.receiverContext({ thread, view, receiver, scheduledScope,
        includePackageReports: Boolean(captureInputs) });
      if (composed.error) throw Object.assign(new Error(composed.error.message), { code: composed.error.code });
      if (sharedReply && composed.feedRestricted) {
        throw new Error('Private feed material needs a reply saved for the selected recipient.');
      }
      if (sharedReply && !captureInputs && composed.scheduledRestricted) {
        throw new Error('A scoped sequence reply can only be used in another scoped turn.');
      }
      captureInputs?.(composed.items, composed.sourcesCurrent);
      contextSources = composed.options.sources;
      const messages = conversation.compose(composed.view, composed.options, { continuationPrompt });
      onData?.(countData({ messages, view: composed.view, options: composed.options, declared: declaredByItems(composed.items ?? []) }));
      return messages;
    }
    const options = await contextOptions(thread, view);
    contextSources = options.sources;
    const messages = conversation.compose(view, options, { continuationPrompt });
    onData?.(countData({ messages, view, options, declared: options.counts }));
    return messages;
  }
  async function contextOptions(thread, view) {
    const out = { preamble: [], attachmentText: {}, sources: [], counts: {} };
    for (const part of await events.collect('context:collect', thread, view)) {
      if (part?.preamble) out.preamble.push(...part.preamble);
      if (part?.attachmentText) Object.assign(out.attachmentText, part.attachmentText);
      if (part?.sources) out.sources.push(...part.sources);
      for (const [kind, n] of Object.entries(part?.counts ?? {})) out.counts[kind] = (out.counts[kind] ?? 0) + n;
    }
    return out;
  }

  // One send at a time: while this tab's own message is waiting for its save, a second press (or Enter) is ignored, so an unsent message can never be pushed twice.
  let sending = false;
  // The identity of a send whose outcome is UNKNOWN (the write may be stored, its acknowledgement failed). The retry of the SAME thread, words and attachments is the same message (same id and time),
  // so a store that already holds it takes it as unchanged: no duplicate. Memory only: a reload forgets it (the stored message then simply shows in the chat, which the unknown sentence asks the person to check).
  let pendingSend = null;
  const attachmentKey = (list) => list.map((a) => a?.id ?? '').join('\u0001');
  async function handleSendMessage(event) {
    event.preventDefault();
    if (g.gen || sending) return;
    const state = getChatState();
    if (!state.ready) {
      if (!state.hasEndpoint) triggerEndpointGuidance();
      updateChatAvailability();
      return;
    }
    events.emit('send:before');
    const typed = messageInput.value, text = typed.trim();
    if (!text && !docsUi.attachments.count()) { messageInput.focus(); return; }
    const thread = currentThread();
    if (!thread) return;
    const plan = host.schedule?.planFor(thread);
    const receiverChoice = host.selectedReceiver?.(thread) ?? {};
    if (plan && (receiverChoice.localOnly || receiverChoice.feedId != null || text.startsWith('/'))) {
      showToast('Clear the single reply selection or disarm the turns before sending.');
      return;
    }
    if (receiverChoice.invalid) {
      showToast('The selected reply route could not be verified. Your draft is still here.');
      return;
    }
    if (receiverChoice.localOnly && text.startsWith('/')) {
      showToast('Commands need the ordinary chat route. Your draft is still here.');
      return;
    }
    if (receiverChoice.localOnly && window.localModels?.mode !== 'local') {
      showToast('Choose an on-device model before sending to a receiving individual.');
      return;
    }
    if (receiverChoice.feedId != null && typeof host.scopedReceiverReply !== 'function') {
      showToast('A private feed reply cannot be saved with the selected audience.');
      return;
    }
    sending = true;
    try {
      const execution = !plan && receiverChoice.feedId == null ? captureExecution() : null;
      if (!receiverChoice.localOnly && await events.intercept('send:intercept', text, thread)) return;
      // The person's input is NOT taken from the screen until the message is stored: the composer text, the attachments and the title stay as they are while the save is awaited,
      // so a refusal has nothing to put back and newer typing is never overwritten.
      const taken = docsUi.attachments.count() ? docsUi.attachments.take() : [];
      const userMessage = host.M().model.makeMessage('user', text, taken.length ? { attachments: taken } : {});
      const same = pendingSend && pendingSend.thread === thread.id && pendingSend.text === text && pendingSend.attachments === attachmentKey(taken);
      if (same) { userMessage.id = pendingSend.id; userMessage.at = pendingSend.at; } else pendingSend = null;
      await events.emitAwait('prompt:ready', userMessage);
      const updatedBefore = thread.updatedAt, titleBefore = thread.title;
      thread.messages.push(userMessage);
      let derived = null;
      if (thread.messages.filter(m => m.role === 'user').length === 1 && host.M().model.hasDefaultTitle(thread)) {
        derived = host.M().model.deriveTitle(text) || null;
        if (derived) { thread.title = derived; threadTitleInput.value = thread.title; }
      }
      host.M().model.touch(thread);
       const outcome = await persist(thread.id, 'Your message was not sent');
        pendingSend = (same && !outcome.saved) || outcome.unknown ? { thread: thread.id, text, attachments: attachmentKey(taken), id: userMessage.id, at: userMessage.at } : null;
       if (!outcome.saved) {
         // Only this send is taken back, in this tab's own memory (nothing is written to storage): the message by id, a title derived for it, the attachments it took. The composer was never cleared.


         if (!outcome.unknown) { const at = thread.messages.indexOf(userMessage); if (at >= 0) thread.messages.splice(at, 1); }
         if (derived && thread.title === derived) { thread.title = titleBefore; if (thread.id === host.currentThreadId()) threadTitleInput.value = titleBefore; }
         thread.updatedAt = updatedBefore;
         if (taken.length) docsUi.attachments.restore(taken);
         if (thread.id === host.currentThreadId()) messagesView.renderMessages(thread, { keepScroll: true });
         messageInput.focus();
         return;
       }
      // stored: now (and only now) the composer lets go of the words that were sent, and only if it is still exactly what was sent. A composer that changed while the save was awaited
      // (appended to, or Select All and replaced) is the person's newer text: it stays WHOLE. An equal prefix is not proof of what the person did, so nothing is sliced off it.
      if (thread.id === host.currentThreadId()) {            // (the person may have opened another chat meanwhile: that chat's composer is not ours to touch)
        if (messageInput.value === typed) messageInput.value = '';
        growComposer();
        persistDraftNow(thread.id);
      }
      renderThreadList();
      messagesView.renderMessages(thread);
      if (plan) {
        const started = host.schedule.start(plan, userMessage);
        if (!started.ok) showToast(started.message);
        return;
      }
      const result = await runReply(thread.id, { ...receiverChoice, prompt: userMessage, execution });
      if (result?.ok) receiverChoice.consume?.();
      if (receiverChoice.feedId != null) {
        showToast(result?.ok ? 'Reply saved for the selected recipient.' : 'The private feed reply was not saved.');
      }
    } finally { sending = false; }
  }

  function sendToApi(messages, signal, onText, execution = captureExecution(), markDispatched = null, identity) {
    return conversation.invoke(messages, { signal, onText, execution, markDispatched, ...identity });
  }

  async function runScheduledReply({ id, threadId, receiver, individualId, signal, current = () => true }, execution, prompt, scheduledScope) {
    const thread = getThread(threadId);
    if (!thread || thread.mind || thread.temporary || g.gen || g.busy) return { status: 'failed', code: 'conversation-unavailable' };
    if (!receiver || receiver === assistantId(threadId) || receiver === personId(threadId)) {
      return { status: 'failed', code: 'participant-changed' };
    }
    if (signal.aborted || !current()) return { status: 'cancelled' };
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel, { once: true });
    g.gen = { threadId, controller };
    g.controller = controller;
    setGenerating(true);
    let dispatched = false, saving = false, memoryLease, sent = null;
    try {
      if (execution.kind === 'local') {
        if (window.localModels !== execution.models) return { status: 'failed', code: 'local-model-changed' };
        memoryLease = await execution.models.prepareBoundModel(execution, controller.signal);
      }
      const position = thread.messages.findIndex(message => message.id === prompt.id);
      const currentPrompt = thread.messages[position];
      if (!currentPrompt || currentPrompt.role !== 'user' || currentPrompt.content !== prompt.content
          || JSON.stringify(currentPrompt.attachments ?? []) !== JSON.stringify(prompt.attachments ?? [])) {
        return { status: 'failed', code: 'prompt-changed' };
      }
      const settled = new Set(scheduledScope.events);
      let data;
      let inputs = [], sourcesCurrent = () => true;
      const context = structuredClone(await buildInferenceMessages(thread, position + 1, 'new', {
        receiver, sharedReply: true, scheduledScope, onData: counts => { data = counts; }, captureInputs: (items, currentSources) => { inputs = items; if (currentSources) sourcesCurrent = currentSources; }
      }));
      if (!inputs.some(item => item.provenance?.messageId === prompt.id)) {
        return { status: 'failed', code: 'prompt-not-permitted' };
      }
      // recorded and saved before the last checks below, so nothing waits between those checks and the request
      if (execution.kind === 'api' && (sent = recordRequests(thread, position + 1, execution))) {
        sent.count(data); sent.open();
        const noted = await persist(threadId, 'The reply was not started');
        if (!noted.saved) { sent.close(); sent = null; return { status: 'failed', code: 'not-saved' }; }
      }
      const usedReports = inputs.some(item => item.provenance?.packageRoot);
      const usedCharacter = inputs.some(item => item.provenance?.authored?.packageRoot);
      const derivedFrom = [...new Set(inputs.flatMap(item => [
        item.provenance?.eventId, ...(item.provenance?.packageRoot ? [] : item.provenance?.derivedFrom ?? [])
      ]).filter(Boolean))];
      const person = personId(threadId);
      const eventsById = new Map(host.scheduledEvents(threadId).map(event => [event.id, event]));
      if (derivedFrom.some(id => !eventsById.has(id))) return { status: 'failed', code: 'context-changed' };
      const together = { scope: 'list', participants: [receiver, person] };
      const receiverOnly = { scope: 'list', participants: [receiver] };
      if (inputs.some(item => {
        const eventId = item.provenance?.eventId;
        return eventId && eventsById.get(eventId)?.content?.digest !== digestOf(item.text);
      })) return { status: 'failed', code: 'context-changed' };
      const canShowPerson = !usedReports && derivedFrom.every(id => audienceWithin(together, eventsById.get(id).audience))
        && inputs.every(({ provenance }) => {
          const audience = provenance?.audience;
          if (provenance?.eventId || audience === 'encounter' || audience === 'chosen-by-owner') return true;
          if (Array.isArray(audience)) return audience.includes(person);
          if (audience && typeof audience === 'object') return audienceWithin(together, audience);
          return audience === 'follows-message';
        });
      const eventProof = event => JSON.stringify([event.content?.digest, event.state, event.standing, event.audience, event.supersedes]);
      const inputProof = derivedFrom.map(id => [id, eventProof(eventsById.get(id))]);
      const inputIds = new Set(derivedFrom);
      const corrected = events => events.some(event => event.state === 'final' && !settled.has(event.id)
        && (inputIds.has(event.corrects) || inputIds.has(event.supersedes))
        && audienceWithin(receiverOnly, event.audience));
      if (host.scheduledParticipant(threadId, receiver)?.individualId !== individualId
          || corrected([...eventsById.values()])) return { status: 'failed', code: 'context-changed' };
      controller.signal.throwIfAborted();
      if (!current()) return { status: 'cancelled' };
      const result = await sendToApi(context, controller.signal, () => {}, execution, () => {
        if (!current()) controller.abort();
        controller.signal.throwIfAborted();
        if (!sourcesCurrent()) throw Object.assign(new Error('Sharing choices or a saved source changed.'), { code: 'context-changed' });
        dispatched = true;
      }, { attemptId: id, observe: sent?.post });
      controller.signal.throwIfAborted();
      if (typeof result.text !== 'string' || !result.text.trim() || !['stop', 'length'].includes(result.finishReason)) {
        return { status: 'failed', code: 'no-final-reply' };
      }
      if (!sourcesCurrent()) return { status: 'failed', code: 'context-changed' };
      saving = true;
      const saved = await host.receiveScheduledReply({
        thread: threadId, speaker: receiver, expression: 'model', modality: 'text', standing: 'recorded',
        authority: 'none', observed: false,
        text: result.text, outcome: result.finishReason === 'length' ? 'length' : 'complete',
        derivedFrom, audience: canShowPerson ? [receiver, person] : [receiver], runtime: execution.label,
        occurrence: { source: usedReports ? 'plc:package-report-reply'
          : usedCharacter ? 'plc:admitted-context-reply' : 'plc:conversation-queue', id }
      }, { guard: ledger => !controller.signal.aborted && current() && sourcesCurrent() && ledger.participants[receiver]?.individualId === individualId
        && !corrected(Object.values(ledger.events)) && inputProof.every(([eventId, proof]) =>
          ledger.events[eventId] && eventProof(ledger.events[eventId]) === proof) });
      return saved.ok ? { status: 'completed', ...(canShowPerson ? { text: result.text } : {}) }
        : { status: 'uncertain', code: saved.code || 'reply-save-unconfirmed' };
    } catch (error) {
      if (saving) return { status: 'uncertain', code: 'reply-save-unconfirmed' };
      if (controller.signal.aborted) {
        return dispatched && execution.kind === 'api'
          ? { status: 'uncertain', code: 'provider-cancel-unconfirmed' } : { status: 'cancelled' };
      }
      if (dispatched && execution.kind === 'api' && (!error.status || error.status >= 500 || [408, 409].includes(error.status))) {
        return { status: 'uncertain', code: 'provider-outcome-unconfirmed' };
      }
      return { status: 'failed', code: error.code || 'reply-failed' };
    } finally {
      if (sent) {
        sent.close();
        if (saveTimer) { window.clearTimeout(saveTimer); saveTimer = null; }
        try { await persist(threadId, 'What was sent was not recorded'); } catch { /* the next save tries again */ }
        if (threadId === host.currentThreadId()) messagesView.showSent(thread.messages.find(m => m.id === prompt.id) ?? prompt);
      }
      memoryLease?.release();
      signal.removeEventListener('abort', cancel);
      g.gen = null;
      g.controller = null;
      setGenerating(false);
    }
  }

  const EXT = { javascript: 'js', js: 'js', typescript: 'ts', ts: 'ts', python: 'py', py: 'py', html: 'html', css: 'css', json: 'json', bash: 'sh', sh: 'sh', shell: 'sh', markdown: 'md', md: 'md', csv: 'csv', sql: 'sql', c: 'c', cpp: 'cpp', java: 'java', go: 'go', rust: 'rs', yaml: 'yml', yml: 'yml', xml: 'xml', text: 'txt' };
  const extensionFor = lang => EXT[String(lang || '').toLowerCase()] || 'txt';

  function beginEdit(thread, msg, node) {
    if (g.gen) { showToast('Wait for the reply to finish, or press Stop.'); return; }
    const body = node.querySelector('.message-body');
    const actions = node.querySelector('.message-actions');
    const index = thread.messages.indexOf(msg);
    const box = el('div', 'edit-box');
    const area = el('textarea'); area.value = msg.content; area.setAttribute('aria-label', 'Edit your prompt');
    const row = el('div', 'row');
    const cancel = el('button', null, 'Cancel'); cancel.type = 'button';
    const save = el('button', null, 'Save and resend'); save.type = 'button';
    if (index < thread.messages.length - 1) row.appendChild(el('span', 'muted', 'Everything after this prompt is replaced by the new reply. You can undo.'));
    row.append(cancel, save); box.append(area, row);
    body.replaceChildren(box);
    if (actions) actions.hidden = true;
    area.focus();
    cancel.addEventListener('click', () => messagesView.renderMessages(thread, { keepScroll: true }));
    let saving = false;     // a second press while the edit is being stored does nothing (one edit, one resend)
    save.addEventListener('click', async () => {
      const text = area.value.trim();
      if (!text || saving || g.gen) return;
      saving = true; save.disabled = true;
      try {
        const updatedBefore = thread.updatedAt;
        const previous = host.M().model.editPrompt(thread, index, text);
        if (!previous) return;
        await events.emitAwait('prompt:ready', thread.messages[index]);
        host.M().model.touch(thread);
        const outcome = await persist(thread.id, 'Your edit was not saved or sent');
        if (!outcome.saved) {
          // taken back in this tab's memory only; the edit box stays open with the person's words, nothing is sent to the model
          host.M().model.undoEditPrompt(thread, index, previous); thread.updatedAt = updatedBefore;
          return;
        }
        messagesView.renderMessages(thread);
        const undo = async () => {
          if (g.gen && g.gen.threadId === thread.id) { g.gen.controller.abort(); while (g.gen) await new Promise(r => window.setTimeout(r, 20)); }
          host.M().model.undoEditPrompt(thread, index, previous);
          await events.emitAwait('prompt:ready', thread.messages[index]);
          host.M().model.touch(thread);
          const undone = await persist(thread.id, 'The undo was not saved');
          renderThreadList();
          if (thread.id === host.currentThreadId()) messagesView.renderMessages(thread);
          showToast(undone.saved ? 'Edit undone' : 'Edit undone on screen only (not saved yet)');
        };
        showToast('Prompt updated', 9000, { label: 'Undo', run: undo });
        runReply(thread.id);
      } finally { saving = false; save.disabled = false; }
    });
  }

  const changing = new Set();     // messages whose version / context change is being stored
  async function handleMessageAction(action, id, btn, node) {
    const thread = currentThread();
    if (!thread) return;
    if (action === 'copy-code' || action === 'download-code') {
      const block = btn.closest('.code-block');
      const code = block?.querySelector('pre code')?.textContent ?? '';
      if (action === 'copy-code') copyText(code, 'Code copied');
      else downloadText('code.' + extensionFor(block?.querySelector('.code-lang')?.textContent), code);
      return;
    }
    const msg = host.M().model.findMessage(thread, id);
    if (!msg) return;
    const S = STATUS();
    switch (action) {
      case 'copy-message': copyText(msg.content, msg.role === 'assistant' ? 'Answer copied' : 'Copied'); break;
      case 'edit-message': beginEdit(thread, msg, node); break;
      case 'regenerate': if (!g.gen) runReply(thread.id, { mode: 'regenerate', message: msg }); break;
      case 'retry': if (!g.gen) runReply(thread.id, { mode: 'retry', message: msg }); break;
      case 'continue': if (!g.gen) runReply(thread.id, { mode: 'continue', message: msg }); break;
      case 'prev-version': case 'next-version':
        if (changing.has(msg.id)) break;                               // one change per message at a time: a second press while the first is being stored does nothing
        { const OWN = ['versionIndex', 'content', 'status', 'error', 'errorKind'];   // the only fields a version selection changes: the only ones a refusal puts back
          const was = OWN.map(k => [k, k in msg, msg[k] === undefined ? undefined : JSON.parse(JSON.stringify(msg[k]))]);   // their exact before-image, taken before the selection
          if (host.M().model.selectVersion(msg, msg.versionIndex + (action === 'next-version' ? 1 : -1))) {
            changing.add(msg.id); const chosen = msg.versionIndex;
            messagesView.renderMessages(thread, { keepScroll: true });
            let o; try { o = await persist(thread.id, 'The chosen version was not saved'); } catch { o = { saved: false }; } finally { changing.delete(msg.id); }
            // a refused selection is taken back in this tab (never written); only if the message is still on the version this press chose (otherwise newer work is not overwritten)
            // (newer fields of the message that this press did not touch, written meanwhile by anything else, are never erased)
            if (!o.saved && msg.versionIndex === chosen && !g.gen) { for (const [k, had, v] of was) { if (had) msg[k] = v; else delete msg[k]; } }
            if (!o.saved) messagesView.renderMessages(thread, { keepScroll: true });
          } }
        break;
      case 'toggle-context': {
        if (changing.has(msg.id)) break;
        const wasExcluded = Boolean(msg.excluded);
        if (wasExcluded) delete msg.excluded; else msg.excluded = true;
        const toggled = Boolean(msg.excluded);
        changing.add(msg.id);
        messagesView.renderMessages(thread, { keepScroll: true });
        let o2; try { o2 = await persist(thread.id, 'The change was not saved'); } catch { o2 = { saved: false }; } finally { changing.delete(msg.id); }
        if (!o2.saved) { if (Boolean(msg.excluded) === toggled) { if (wasExcluded) msg.excluded = true; else delete msg.excluded; } messagesView.renderMessages(thread, { keepScroll: true }); }
        break;
      }
      default: if (messageActionHandlers[action]) await messageActionHandlers[action](thread, msg, btn, node);
    }
  }
  return { scheduleSave, flushSave, setGenerating, runReply, buildInferenceMessages, contextOptions, handleSendMessage, sendToApi, beginEdit, handleMessageAction, extensionFor, captureExecution, runScheduledReply };
}
