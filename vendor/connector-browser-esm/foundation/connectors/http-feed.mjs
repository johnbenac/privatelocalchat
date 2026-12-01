import {decide, endpointIdentity, selectedConnection} from '../../contracts/connections/0.1.0-draft.4/registry.mjs';
import {connect} from '../../contracts/connectors/0.1.0-draft.1/connector.mjs';

function sleep(ms, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, {once: true});
  });
}

function endpoint(raw) {
  const url = new URL(raw);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) ||
      url.username || url.password || url.hash || url.search) throw new TypeError('invalid feed endpoint');
  return url;
}

async function readJson(response, maxBytes) {
  if (!response.body) throw new Error('missing source response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let size = 0, text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > maxBytes) throw new Error('source response too large');
      text += decoder.decode(value, {stream: true});
    }
  } catch (error) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

// A read-only HTTP pull transport. The selected source must apply the requested
// projection and support full state-source messages at its two pinned URLs.
export function httpFeed({descriptor, policy, snapshotUrl, changesUrl, bearer, timeoutMs = 10000, maxBytes = 1048576, authorize}) {
  const source = structuredClone(descriptor), selection = structuredClone(policy);
  const snapshot = endpoint(snapshotUrl), changes = endpoint(changesUrl);
  if (snapshot.origin !== changes.origin || source.class !== 'feed' || source.declaration.delta !== 'full' ||
      source.declaration.resume !== 'from-cursor' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 ||
      !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new TypeError('invalid HTTP feed configuration');
  const consumer = connect(source, selection);
  const defaultHeaders = {Accept: 'application/json', ...(bearer === undefined ? {} : {Authorization: 'Bearer ' + bearer})};
  let pending;

  async function pull(signal) {
    const status = consumer.status();
    const baseline = status.cursor === null || status.phase === 'resyncing';
    const url = new URL(baseline ? snapshot : changes);
    for (const kind of selection.select.kinds) url.searchParams.append('kind', kind);
    for (const [kind, fields] of Object.entries(selection.select.fields ?? {})) {
      for (const field of fields) url.searchParams.append('field', JSON.stringify([kind, field]));
    }
    if (!baseline) url.searchParams.set('after', status.cursor);
    const timeout = AbortSignal.timeout(timeoutMs);
    try {
      const grant = authorize ? await authorize() : null;
      if (authorize && !grant) return {ok: false, code: 'source_grant_required', observations: [], status: consumer.lost()};
      const headers = grant?.bearer === undefined ? defaultHeaders :
        {Accept: 'application/json', Authorization: 'Bearer ' + grant.bearer};
      const response = await fetch(url, {method: 'GET', headers, redirect: 'error', credentials: 'omit',
        cache: 'no-store', referrerPolicy: 'no-referrer', signal: signal ? AbortSignal.any([signal, timeout]) : timeout});
      if (response.status !== 200 && (baseline || response.status !== 410)) {
        void response.body?.cancel().catch(() => {});
        throw new Error('source read failed');
      }
      const message = await readJson(response, maxBytes);
      const expected = baseline ? 'snapshot' : response.status === 410 ? 'too-old' : 'changes';
      if (message?.type !== expected || (!baseline && message.after !== status.cursor)) throw new Error('unexpected source message');
      const records = baseline ? message.records : message.changes;
      if (records && (!Array.isArray(records) || records.some(record => {
        if (!selection.select.kinds.includes(record?.kind)) return true;
        const fields = selection.select.fields?.[record.kind];
        return fields && record.data !== null && record.data !== undefined &&
          (typeof record.data !== 'object' || Array.isArray(record.data) || Object.keys(record.data).some(key => !fields.includes(key)));
      }))) throw new Error('source returned data outside the selection');
      if (authorize && (await authorize(false))?.identity !== grant.identity) {
        return {ok: false, code: 'source_grant_required', observations: [], status: consumer.lost()};
      }
      const result = consumer.receive(message);
      if (!result.ok) throw new Error('invalid state-source message');
      return {...result, status: consumer.status()};
    } catch (error) {
      if (signal?.aborted) throw signal.reason;
      return {ok: false, code: 'source_unavailable', observations: [], status: consumer.lost()};
    }
  }

  const poll = signal => {
    if (pending) return pending;
    pending = pull(signal).finally(() => { pending = undefined; });
    return pending;
  };

  return Object.freeze({
    poll,
    status: consumer.status,
    async *subscribe({intervalMs = 1000, signal} = {}) {
      if (!Number.isSafeInteger(intervalMs) || intervalMs < 1) throw new TypeError('invalid poll interval');
      while (!signal?.aborted) {
        yield await poll(signal);
        await sleep(intervalMs, signal);
      }
    },
  });
}

// The app owns registry state and secret resolution. A registered destination
// names the exact feed base, which exposes only its snapshot and changes paths.
export function registeredHttpFeed({descriptor, policy, baseUrl, capability, readRegistry, resolveSecret, timeoutMs, maxBytes}) {
  const base = endpoint(baseUrl);
  if (!base.pathname.endsWith('/') || typeof readRegistry !== 'function') {
    throw new TypeError('invalid registered HTTP feed configuration');
  }
  const destination = endpointIdentity(base.href).identity;
  const call = {role: 'data-feed', operation: 'read', capability, categories: [...policy.select.kinds]};
  const currentGrant = async () => {
    const state = await readRegistry();
    const decision = decide(state, call);
    if (decision.decision !== 'allow' || decision.destination !== destination) return null;
    return {
      identity: JSON.stringify([decision.connection, decision.grant]),
      secretRef: selectedConnection(state, call.role, capability).secretRef,
    };
  };
  const authorize = async (includeSecret = true) => {
    const grant = await currentGrant();
    if (!grant?.secretRef || !includeSecret) return grant;
    const bearer = await resolveSecret?.(grant.secretRef);
    if (typeof bearer !== 'string' || !bearer || /[\r\n]/.test(bearer) ||
        (await currentGrant())?.identity !== grant.identity) return null;
    return {identity: grant.identity, bearer};
  };
  return httpFeed({descriptor, policy, timeoutMs, maxBytes, authorize,
    snapshotUrl: new URL('snapshot', base).href, changesUrl: new URL('changes', base).href});
}
