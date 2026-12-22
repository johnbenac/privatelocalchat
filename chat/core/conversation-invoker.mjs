// Selected execution with injected model verification, document projection and transport.
import { newId } from '../threads.mjs';
import { buildApiRequest, readApiStream, errorDetail } from '../provider/api-formats.mjs';

// The local text subset of the T785 envelope. The provider below it receives
// only its own format, so local attempt identifiers and credentials stay apart.
export function textInvocationRequest({ attemptId, retryOf, model, revision = 'unversioned', messages }) {
  return {
    contract: 'platform/invocation/0', operationId: attemptId,
    ...(retryOf ? { retryOf } : {}),
    kind: 'text', model: { id: model, revision }, mode: 'sync', stream: true,
    inputs: { messages }, parameters: {}
  };
}

export function createConversationInvoker({ prepareProviderMessages = messages => messages,
  fetchRequest, baseUrl, verifyLocalExecution }) {
  return async function invoke(messages, { signal, onText = () => {}, execution, markDispatched = null, observe = null,
    attemptId = globalThis.crypto?.randomUUID?.() ?? newId(), retryOf } = {}) {
    const scheduled = markDispatched !== null;
    if (execution.kind === 'local') {
      let finishReason = 'stop';
      const models = scheduled ? execution.models : verifyLocalExecution(execution);
      const loaded = models.state?.load;
      if (loaded?.state === 'ready' && execution.tier != null && loaded.tier !== execution.tier) {
        throw Object.assign(new Error('The selected on-device model is no longer loaded.'), { code: 'local-model-changed' });
      }
      markDispatched?.();
      const request = textInvocationRequest({ attemptId, retryOf, model: execution.model || 'local',
        revision: execution.artifact || 'unversioned', messages });
      const text = await models.generate(request.inputs.messages, { signal, onToken: onText,
        attemptId: request.operationId, retryOf: request.retryOf,
        ...(scheduled ? { binding: execution } : {}),
        onFinish: info => { finishReason = info?.finishReason || 'stop'; } });
      return { text, finishReason };
    }
    const { endpoint, model, format, authStyle, token } = execution;
    if (!endpoint) throw new Error('Endpoint is not configured.');
    if (!model) throw new Error('Model is not selected.');
    // The provider's API format (Chat Completions, Responses or Anthropic Messages) decides the address, the key header, the body and how the answer is read: chat/provider/api-formats.mjs
    const invocation = textInvocationRequest({ attemptId, retryOf, model,
      messages: await prepareProviderMessages(messages) });
    const parts = invocation.inputs.messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
    const pictures = parts.filter(part => part?.type === 'image_url').length;
    const post = async stream => {
      let request;
      try { request = buildApiRequest({ format, endpoint, model: invocation.model.id, messages: invocation.inputs.messages, token, authStyle, stream, base: baseUrl() }); }
      catch (err) { throw new Error('Invalid endpoint: ' + err.message); }
      signal?.throwIfAborted();
      markDispatched?.();
      // observe only watches (request-recorder.mjs): unlike markDispatched it does not change how a refused request is handled
      const answered = observe?.({ url: request.url, pictures });
      const response = await fetchRequest(request.url, { ...request.init, signal });
      answered?.(response.status);
      return response;
    };
    let response = await post(true);
    if (!scheduled && !response.ok && (response.status === 400 || response.status === 422)) response = await post(false); // a provider that rejects streaming
    if (!response.ok) {
      let detail = '';
      try { detail = errorDetail(await response.clone().json()); } catch { /* body is not JSON */ }
      const error = new Error('API responded with status ' + response.status + (detail ? ': ' + detail : ''));
      error.status = response.status;
      if (response.status === 401 || response.status === 403) error.isAuthError = true;
      throw error;
    }
    const result = await readApiStream(format, response, { signal, requireTerminal: scheduled, onDelta: (delta, full) => onText(full) });
    return { text: result.text, finishReason: result.finishReason };
  };
}
