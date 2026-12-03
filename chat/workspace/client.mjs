// Browser client for the selected Workspace core and private catalog profiles.
const CORE = '/workspace-connection/core';
const CATALOG = '/workspace-connection/catalog/v1/catalog';
const LIMIT = 4 * 1024 * 1024;
const TYPE = 'text/plain; charset=utf-8';
const PROFILE = 'workspace.core';

const segment = value => {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._~:+@-]{0,255}$/.test(value)) {
    throw new TypeError('Invalid Workspace identifier.');
  }
  return encodeURIComponent(value);
};

async function digest(bytes) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return 'sha256:' + Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

export class WorkspaceError extends Error {
  constructor(code, status, currentRevision) {
    super(code);
    this.code = code;
    this.status = status;
    this.currentRevision = currentRevision;
  }
}

async function readBounded(response, limit) {
  const reader = response.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new WorkspaceError('limit_exceeded', response.status);
      chunks.push(value);
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export function createWorkspaceClient(config, { fetchRequest = fetch, signal } = {}) {
  const { installation, workspace, audience, grant, epoch, source, catalogEpoch } = config;
  for (const id of [installation, workspace, audience, grant, source]) segment(id);
  for (const value of [epoch, catalogEpoch]) {
    if (!Number.isSafeInteger(value) || value < 0) throw new TypeError('Invalid Workspace grant epoch.');
  }
  for (const bearer of [config.catalogBearer, config.workspaceBearer]) {
    if (typeof bearer !== 'string' || !bearer.length || /[^\x21-\x7e]/.test(bearer)) {
      throw new TypeError('Supply scoped Workspace and catalog credentials.');
    }
  }
  if (config.catalogBearer === config.workspaceBearer) throw new TypeError('Use separate catalog and Workspace credentials.');
  const coreHeaders = { Authorization: 'Bearer ' + config.workspaceBearer,
    'Workspace-Grant': grant, 'Workspace-Grant-Epoch': String(epoch) };
  const catalogHeaders = { Authorization: 'Bearer ' + config.catalogBearer,
    'Workspace-Audience': audience, 'Workspace-Grant-Epoch': String(catalogEpoch) };
  const base = CORE + '/workspace/v1';
  const scoped = base + '/' + segment(workspace);

  async function request(path, { method = 'GET', headers = coreHeaders, body, binary = false, guard } = {}) {
    if (guard && !guard()) throw new WorkspaceError('selection_changed', 409);
    const timeout = AbortSignal.timeout(15000);
    const response = await fetchRequest(path, {
      method, redirect: 'error', credentials: 'omit', cache: 'no-store',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { ...headers, ...(body === undefined || body instanceof Uint8Array ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined || body instanceof Uint8Array ? body : JSON.stringify(body),
    });
    if (binary && response.ok) return readBounded(response, LIMIT);
    let value;
    try {
      value = JSON.parse(new TextDecoder().decode(await readBounded(response, LIMIT)));
    } catch (error) {
      if (error instanceof WorkspaceError) throw error;
      throw new WorkspaceError('unavailable', response.status);
    }
    if (!response.ok) throw new WorkspaceError(value?.code || 'unavailable', response.status, value?.currentRevision);
    return value;
  }

  async function connect() {
    const descriptor = await request(CORE + '/.well-known/workspace', { headers: {} });
    if (descriptor.installation !== installation || descriptor.protocol !== 'workspace/1'
      || descriptor.capabilities !== '/workspace/v1/capabilities') throw new WorkspaceError('installation_mismatch', 409);
    const capabilities = await request(base + '/capabilities');
    if (!capabilities.offers?.some(offer => offer.profile === PROFILE && offer.version === '1')) {
      throw new WorkspaceError('extension_unavailable', 406);
    }
    const negotiated = await request(base + '/negotiate', { method: 'POST',
      body: { protocols: ['workspace/1'], requires: [{ profile: PROFILE, version: '1' }] } });
    if (negotiated.installation !== installation
      || !negotiated.selected?.some(offer => offer.profile === PROFILE && offer.version === '1')) {
      throw new WorkspaceError('extension_unavailable', 406);
    }
  }

  async function list() {
    const result = await request(CATALOG, { headers: catalogHeaders });
    if (result.source !== source || result.profile !== 'workspace.private-projection/1' || !Array.isArray(result.items)) {
      throw new WorkspaceError('catalog_mismatch', 409);
    }
    return result.items;
  }

  const lookup = id => request(CATALOG + '/records/' + segment(id), { headers: catalogHeaders });
  async function readExact(id, revision) {
    const root = scoped + '/resources/artifact/' + segment(id) + '/revisions/' + segment(revision);
    const { reference, representations } = await request(root);
    if (reference?.resource?.workspace !== workspace || reference.resource.kind !== 'artifact'
      || reference.resource.id !== id || reference.revision !== revision
      || !/^sha256:[a-f0-9]{64}$/.test(reference.digest)) throw new WorkspaceError('integrity_mismatch', 409);
    const representation = representations?.find(entry => entry.digest === reference.digest);
    if (!Number.isSafeInteger(representation?.length) || representation.length < 0 || representation.length > LIMIT) {
      throw new WorkspaceError('integrity_mismatch', 409);
    }
    const bytes = await request(root + '/bytes/' + segment(reference.digest), { binary: true });
    if (await digest(bytes) !== reference.digest || bytes.byteLength !== representation.length) {
      throw new WorkspaceError('integrity_mismatch', 409);
    }
    return { reference, bytes, mediaType: representation.mediaType };
  }

  async function attach(record) {
    const selected = record.source;
    const matches = fresh => selected && fresh?.id === record.id && fresh.revision === record.revision
      && fresh.source?.resource === selected.resource && fresh.source?.revision === selected.revision
      && fresh.source?.digest === selected.digest;
    if (!matches(await lookup(record.id))) throw new WorkspaceError('selection_changed', 409);
    const attachment = await readExact(selected.resource, selected.revision);
    if (attachment.reference.digest !== selected.digest || !matches(await lookup(record.id))) {
      throw new WorkspaceError('selection_changed', 409);
    }
    return attachment;
  }

  async function stage(operation, bytes, guard) {
    const { target, operationId } = operation;
    const representation = { digest: await digest(bytes), length: bytes.byteLength, mediaType: TYPE };
    const { transfer, partSize } = await request(scoped + '/transfers', {
      method: 'POST', guard, body: { operationId: operationId + '-stage', resource: target, audience, grant, epoch, representation },
    });
    if (!Number.isSafeInteger(partSize) || partSize < 1 || partSize > 65536) throw new WorkspaceError('invalid_response', 502);
    const path = scoped + '/transfers/' + segment(transfer);
    for (let offset = 0; offset < bytes.byteLength; offset += partSize) {
      const part = bytes.subarray(offset, offset + partSize);
      await request(path + '/parts/' + (offset / partSize), { method: 'PUT', body: part, guard,
        headers: { ...coreHeaders, 'Content-Type': 'application/octet-stream', 'Workspace-Part-Digest': await digest(part) } });
    }
    const completed = await request(path + '/complete', {
      method: 'POST', guard, body: { operationId: operationId + '-finish', digest: representation.digest },
    });
    if (completed.state !== 'complete') throw new WorkspaceError('invalid_response', 502);
    return { transfer, representation };
  }

  function prepare({ action, id, revision, title, text, guard }) {
    if (!['create', 'revise', 'comment', 'archive'].includes(action)) throw new TypeError('Unknown Workspace action.');
    segment(id);
    if (action !== 'create') segment(revision);
    const target = { workspace, kind: 'artifact', id };
    const operationId = crypto.randomUUID();
    const operation = { operationId, action: 'artifact.' + action,
      profile: PROFILE, profileVersion: '1', target, expectedRevision: action === 'create' ? null : revision,
      audience, grant, epoch };
    const writesBytes = action === 'create' || action === 'revise';
    const bytes = writesBytes ? new TextEncoder().encode(text) : null;
    if (bytes?.byteLength > LIMIT) throw new WorkspaceError('limit_exceeded', 413);
    let body;
    let running;
    function receipt(result) {
      if (result?.operationId !== operationId || !['committed', 'unknown', 'rejected'].includes(result.outcome)) {
        throw new WorkspaceError('invalid_response', 502);
      }
      if (result.outcome === 'committed') {
        const reference = result.result?.resource;
        if (reference?.resource?.workspace !== workspace || reference.resource.kind !== 'artifact'
          || reference.resource.id !== id || typeof reference.revision !== 'string'
          || !/^sha256:[a-f0-9]{64}$/.test(reference.digest)
          || (writesBytes && reference.digest !== body?.input.representation.digest)
          || (action === 'comment' && reference.revision !== revision)) {
          throw new WorkspaceError('invalid_response', 502);
        }
      }
      return result;
    }
    async function execute() {
      if (!body) {
        const input = writesBytes ? await stage(operation, bytes, guard) : action === 'comment' ? { text } : {};
        if (action === 'create') input.title = title;
        body = { ...operation, input };
      }
      return receipt(await request(scoped + '/operations', { method: 'POST', body, guard }));
    }
    return {
      operationId,
      execute() {
        running ??= execute().finally(() => { running = undefined; });
        return running;
      },
      receipt: async () => receipt(await request(scoped + '/operations/' + operationId, { guard })),
    };
  }

  return { connect, list, lookup, readExact, attach, prepare };
}
