import {SpeechEndpointAdapter, classifySpeechEndpointError, endpointSpeechBody, endpointSpeechURL,
  EndpointSpeechError} from './speech-endpoint.mjs';

/** Bind the host's pinned provider validators once. See tests/provider-openai-compatible.test.mjs for provenance. */
export function bindOpenAICompatible({checkCompatibility, endpointIdentity, validateRequest, PROVIDER_CONTRACT}) {
  class AdapterFault extends Error {
    constructor(kind, code, extra = {}) {
      super(code); this.name = 'AdapterFault'; this.class = kind; this.code = code;
      Object.assign(this, extra);
    }
  }
  function fault(kind, code, extra) { return new AdapterFault(kind, code, extra); }
  /** Add an explicit action under the configured base; preserve destination path and query. */
  function providerActionURL(endpoint, action) {
    if (!['models', 'chat/completions', 'audio/speech', 'images/generations'].includes(action)) throw fault('unsupported', 'unknown-api-action');
    const url = new URL(endpointIdentity(endpoint));
    url.pathname = `${url.pathname.replace(/\/$/, '')}/${action}`;
    return url.href;
  }
  /** The largest picture accepted from a provider, decoded. The type comes from the bytes, never from what the server claims. */
  const IMAGE_MAX_BYTES = 20 * 1024 * 1024;
  function sniffImage(b) {
    if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return 'image/png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length >= 12 && String.fromCharCode(b[0], b[1], b[2], b[3]) === 'RIFF' && String.fromCharCode(b[8], b[9], b[10], b[11]) === 'WEBP') return 'image/webp';
    return null;
  }
  function abortFault(signal) {
    const why = signal?.reason;
    return fault('aborted', 'deliberate-abort', {abort: {
      deliberate: why?.deliberate === true && ['human', 'mind', 'supervisor'].includes(why.by),
      by: why?.by, reason: typeof why?.reason === 'string' ? why.reason : 'abort',
    }});
  }
  function headersFor(settings, credentials, json = false) {
    const token = credentials?.get(settings.provider.endpoint) ?? '';
    return {...(json ? {'Content-Type': 'application/json'} : {}), ...(token ? {Authorization: `Bearer ${token}`} : {})};
  }
  const networkOptions = Object.freeze({mode: 'cors', credentials: 'omit', redirect: 'error',
    referrerPolicy: 'no-referrer', cache: 'no-store'});
  function statusFault(response, submitted) {
    if ([401, 403].includes(response.status)) return fault('provider-unavailable', 'provider-auth-refused');
    if (response.status === 429) return fault('provider-unavailable', 'provider-capacity-refused');
    return fault('runtime-fault', 'provider-http-failure', {ambiguous: submitted && response.status >= 500});
  }
  function exactSelection(settings, request) {
    if (settings.selection?.providerId !== request.providerId ||
        settings.selection?.model?.id !== request.model?.id ||
        settings.selection?.model?.revision !== request.model?.revision)
      throw fault('invalid-request', 'selection-changed');
    if (validateRequest(request).length) throw fault('invalid-request', 'request-invalid');
  }
  function requestStep(request) {
    const inputRoles = request.kind === 'speech' ? ['utterance-text'] : ['prompt-text'];
    return {id: request.stepId, kind: request.kind, mode: request.mode,
      inputRoles, models: [{...request.model}], parameters: request.parameters,
      parameterBindings: Object.fromEntries(Object.keys(request.parameters).map(k => [k, k]))};
  }
  function prepare(settings, request) {
    exactSelection(settings, request);
    if (!checkCompatibility(requestStep(request), settings.provider, settings.selection).ok)
      throw fault('unsupported', 'selected-model-incompatible');
    if (request.mode !== 'sync') throw fault('unsupported', 'job-api-not-supported');
    if (!['text', 'speech', 'image'].includes(request.kind)) throw fault('unsupported', 'capability-not-supported');
    if (request.kind === 'text') {
      if(Object.keys(request.inputs).some(key=>key!=='messages'))throw fault('unsupported','text-input-role-unsupported');
      const messages = request.inputs.messages;
      if (!Array.isArray(messages) || !messages.length || messages.some(m => !m ||
        !['system', 'user', 'assistant'].includes(m.role) || typeof m.content !== 'string' || Object.keys(m).some(key=>!['role','content'].includes(key))))
        throw fault('invalid-request', 'text-messages-required');
      const allowed = ['temperature', 'top_p', 'max_tokens', 'seed', 'stop'];
      if (Object.keys(request.parameters).some(k => !allowed.includes(k))) throw fault('unsupported', 'text-parameter-unsupported');
      if (request.parameters.stop !== undefined && !(typeof request.parameters.stop === 'string' ||
        Array.isArray(request.parameters.stop) && request.parameters.stop.every(s => typeof s === 'string')))
        throw fault('invalid-request', 'stop-parameter-invalid');
      return {action: 'chat/completions', body: {model: request.model.id, messages, stream: false,
        ...request.parameters}};
    }
    if (request.kind === 'image') {
      // One prompt only. A reference image or any other role is refused: it is never dropped silently (reference inputs are a later task).
      if (Object.keys(request.inputs).some(key => key !== 'prompt')) throw fault('unsupported', 'image-input-role-unsupported');
      if (typeof request.inputs.prompt !== 'string' || !request.inputs.prompt.trim()) throw fault('invalid-request', 'image-prompt-required');
      if (Object.keys(request.parameters).some(k => k !== 'size')) throw fault('unsupported', 'image-parameter-unsupported');
      if (request.parameters.size !== undefined && !(typeof request.parameters.size === 'string' && /^[0-9]{3,4}x[0-9]{3,4}$/.test(request.parameters.size)))
        throw fault('invalid-request', 'image-size-invalid');
      return {action: 'images/generations', body: {model: request.model.id, prompt: request.inputs.prompt, n: 1, response_format: 'b64_json', ...request.parameters}};
    }
    if(Object.keys(request.inputs).some(key=>key!=='text'))throw fault('unsupported','speech-input-role-unsupported');
    const allowed = ['voice', 'response_format', 'speed', 'instructions'];
    if (Object.keys(request.parameters).some(k => !allowed.includes(k))) throw fault('unsupported', 'speech-parameter-unsupported');
    try {
      return {action: 'audio/speech', body: endpointSpeechBody({...request.parameters,
        model: request.model.id, text: request.inputs.text})};
    } catch (error) {
      if (error instanceof EndpointSpeechError) throw fault(error.class, error.code);
      throw error;
    }
  }
  /** Pure API plan. A model listing or this validation never proves inference availability. */
  function validateOpenAICompatibleSubmission(settings,request){
   try{
    const configured=structuredClone(settings),exact=structuredClone(request);
    if(configured?.adapter!=='openai-compatible')throw fault('invalid-request','provider-adapter-invalid');
    const plan=prepare(configured,exact);
    const url=exact.kind==='speech'?endpointSpeechURL(configured.provider.endpoint):
      providerActionURL(configured.provider.endpoint,plan.action);
    return{settings:configured,request:exact,plan:{...plan,url}};
   }catch(error){throw new AdapterFault(error instanceof AdapterFault?error.class:'invalid-request',error instanceof AdapterFault?error.code:'provider-settings-invalid',{submitted:false})}
  }
  /** Caller supplies approved capability metadata; listing a model does not infer its semantics. */
  function createOpenAICompatibleAdapter({fetch: fetcher = globalThis.fetch, credentials,
    crypto = globalThis.crypto, now = () => new Date().toISOString()} = {}) {
    return {
      async check(settings, {signal} = {}) {
        if (signal?.aborted) throw abortFault(signal);
        let response;
        try {
          response = await fetcher(providerActionURL(settings.provider.endpoint, 'models'),
            {...networkOptions, method: 'GET', headers: headersFor(settings, credentials), signal});
        } catch {
          if (signal?.aborted) throw abortFault(signal);
          throw fault('provider-unavailable', 'browser-connection-failed');
        }
        if ([404, 405].includes(response.status)) return {state: 'unverified', code: 'model-list-unsupported', inferenceProven: false};
        if (!response.ok) throw statusFault(response, false);
        let body;
        try { body = await response.json(); } catch { throw fault('output-invalid', 'model-list-invalid'); }
        if (!Array.isArray(body?.data)) throw fault('output-invalid', 'model-list-invalid');
        const models = [...new Set(body.data.filter(x => typeof x?.id === 'string').map(x => x.id))];
        return {state: models.includes(settings.selection.model.id) ? 'accessible' : 'incompatible',
          code: models.includes(settings.selection.model.id) ? 'model-list-accessible' : 'selected-model-not-listed',
          models, inferenceProven: false};
      },
      async generate(settings, request, {signal, onProgress = () => {}} = {}) {
        if (signal?.aborted) throw abortFault(signal);
        const{settings:configured,request:exact,plan}=validateOpenAICompatibleSubmission(settings,request);
        const startedAt = now();
        onProgress({requestId: exact.requestId, providerId: exact.providerId, phase: 'submitting', progress: null});
        let bytes, mimeType;
        if (exact.kind === 'speech') {
          const adapter = new SpeechEndpointAdapter({fetch: fetcher, credentials});
          const {endpoint, location} = configured.provider;
          const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(endpoint).hostname);
          const locality = loopback ? 'device-loopback' :
            ['lan', 'own-endpoint', 'peer'].includes(location) ? 'self-hosted' : 'third-party';
          try {
            await adapter.load({endpoint, model: configured.selection.model, destination: {locality}});
            ({audio: bytes, mimeType} = await adapter.invoke('synthesize',
              {model: exact.model, text: exact.inputs.text, ...exact.parameters}, signal));
          } catch (error) {
            if (signal?.aborted) throw abortFault(signal);
            const issue = classifySpeechEndpointError(error);
            if (issue) throw fault(issue.class === 'refused' ? 'provider-unavailable' : issue.class, issue.code,
              {submitted: issue.submitted ?? false, ambiguous: issue.ambiguous,
                ...(issue.ambiguous ? {requestId: exact.requestId} : {})});
            throw error;
          } finally {
            await adapter.unload();
          }
        } else {
          let response;
          try {
            response = await fetcher(plan.url, {
              ...networkOptions, method: 'POST', headers: headersFor(configured, credentials, true),
              body: JSON.stringify(plan.body), signal,
            });
          } catch {
            if (signal?.aborted) throw abortFault(signal);
            throw fault('runtime-fault', 'submission-outcome-unknown', {ambiguous: true, requestId: exact.requestId});
          }
          if (!response.ok) throw statusFault(response, true);
          try {
            if (exact.kind === 'text') {
              const data = await response.json(), choice = data?.choices?.[0];
              if (data.model !== undefined && data.model !== exact.model.id) throw fault('output-invalid', 'provider-reported-different-model');
              if (choice?.finish_reason === 'length') throw fault('output-truncated', 'text-output-truncated');
              if (typeof choice?.message?.content !== 'string' || !choice.message.content.trim()) throw fault('output-invalid', 'text-output-invalid');
              bytes = new TextEncoder().encode(choice.message.content); mimeType = 'text/plain;charset=utf-8';
            } else if (exact.kind === 'image') {
              // Only inline bytes are accepted: a returned address would mean a second, unplanned fetch.
              const data = await response.json(), item = data?.data?.[0];
              if (!Array.isArray(data?.data) || data.data.length !== 1) throw fault('output-invalid', 'image-output-count-invalid');
              if (typeof item?.url === 'string' && typeof item?.b64_json !== 'string') throw fault('output-invalid', 'image-output-url-unsupported');
              if (typeof item?.b64_json !== 'string') throw fault('output-invalid', 'image-output-invalid');
              if (item.b64_json.length > Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 4) throw fault('output-invalid', 'image-output-too-large');
              let binary; try { binary = atob(item.b64_json); } catch { throw fault('output-invalid', 'image-output-invalid'); }
              if (!binary.length) throw fault('output-invalid', 'image-output-empty');
              if (binary.length > IMAGE_MAX_BYTES) throw fault('output-invalid', 'image-output-too-large');
              bytes = Uint8Array.from(binary, c => c.charCodeAt(0));
              mimeType = sniffImage(bytes);
              if (!mimeType) throw fault('output-invalid', 'image-output-not-image');
            }
          } catch (error) {
            if (error instanceof AdapterFault) throw error;
            if (signal?.aborted) throw abortFault(signal);
            throw fault('output-invalid', 'response-unreadable');
          }
        }
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
        const assetHash = `sha256:${Array.from(digest, x => x.toString(16).padStart(2, '0')).join('')}`;
        const receipt = {...exact, source: ['device', 'lan', 'own-endpoint'].includes(configured.provider.location) ? 'own' : 'outside',
          startedAt, completedAt: now(), outputs: [{kind: exact.kind, assetHash}]};
        onProgress({requestId: exact.requestId, providerId: exact.providerId, phase: 'complete', progress: 1});
        return {result: {state: 'succeeded', requestId: exact.requestId, providerId: exact.providerId, receipt},
          assets: [{assetHash, kind: exact.kind, bytes, mimeType}]};
      },
    };
  }

  /** Conservative user-declared defaults; model listing never upgrades these to tested semantics. */
  function openAICompatibleSettings({id, kind, endpoint, location, model, revision = 'user-declared'}) {
    if (!['text', 'speech', 'image'].includes(kind) || !['lan', 'own-endpoint', 'external', 'platform', 'peer'].includes(location) ||
        typeof id !== 'string' || !id || typeof model !== 'string' || !model || typeof revision !== 'string' || !revision)
      throw new AdapterFault('invalid-request', 'provider-configuration-invalid');
    const selected = {id: model, revision};
    const parameters = kind === 'text'
      ? {temperature: {min: 0, max: 2}, top_p: {min: 0, max: 1}, max_tokens: {integer: true, min: 1}, seed: {integer: true}, stop: {}}
      : kind === 'image' ? {size: {}}
      : {voice: {}, response_format: {enum: ['mp3', 'wav', 'opus', 'aac', 'flac', 'pcm']}, speed: {min: 0.25, max: 4}, instructions: {}};
    return {adapter: 'openai-compatible', selection: {providerId: id, model: selected}, provider: {
      contract: PROVIDER_CONTRACT, id, endpoint: endpointIdentity(endpoint), location,
      browserCallable: true, capabilities: [{kind, model: selected, modes: ['sync'],
        inputRoles: [kind === 'speech' ? 'utterance-text' : 'prompt-text'], parameters,
        evidence: {status: 'declared'}, connection: 'not-yet-tested'}],
    }};
  }
  return Object.freeze({AdapterFault, providerActionURL, IMAGE_MAX_BYTES, sniffImage,
    validateOpenAICompatibleSubmission, createOpenAICompatibleAdapter, openAICompatibleSettings});
}
