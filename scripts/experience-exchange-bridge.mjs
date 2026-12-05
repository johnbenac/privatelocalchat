// Opt-in, same-origin bridge for one operator-controlled local browser app.
// The pinned native client owns the recipient credential and stream.
export const EXPERIENCE_BRIDGE_PATH = '/plc-experience/v1/';
const BODY_LIMIT = 64 * 1024;
const BYTE_LIMIT = 512 * 1024;
const OPERATIONS = new Map([
  ['profile', [[], []]],
  ['open', [[], ['checkpoint']]],
  ['read', [['entry', 'receipt'], ['previous']]],
  ['admit', [['entry', 'receipt', 'decision'], []]],
  ['reconcile', [['entry', 'receipt'], []]],
  ['checkpoint', [['entry', 'receipt'], []]],
  ['resnapshot', [[], []]],
]);

const noCache = {
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, { ...noCache, 'Content-Type': 'application/json; charset=utf-8' }).end(body);
}

function fail(res, status, code) {
  json(res, status, { code });
}

async function bodyOf(req, allowed) {
  const chunks = [];
  let length = 0;
  // Destroying the stream on an early break can prevent a typed reply. Limit
  // retained bytes and close the request when a bound is exceeded.
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > BODY_LIMIT) return null;
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    return null;
  }
  const [required, optional] = allowed;
  if (!body || typeof body !== 'object' || Array.isArray(body) ||
      required.some(key => !Object.hasOwn(body, key)) ||
      Object.keys(body).some(key => !required.includes(key) && !optional.includes(key))) return null;
  return body;
}

export function exactLocalOrigin(req) {
  const authority = '127.0.0.1:' + req.socket.localPort;
  return req.socket.localAddress === '127.0.0.1' && req.headers.host === authority &&
    req.headers.origin === 'http://' + authority && req.headers['sec-fetch-site'] === 'same-origin';
}

export function createExperienceExchangeBridge(client, selected = null) {
  const profile = selected && {
    scope: { stream: selected.stream, publisher: selected.publisher,
      recipient: selected.recipient, epoch: selected.epoch },
    sourceSystem: selected.sourceSystem,
  };
  // An independently checked read is required for each accepted decision.
  // A restarted bridge can reread a still-available artifact or reconcile
  // an already confirmed outcome. It creates no durable local effects.
  const proofs = new Map();

  async function execute(action, body, signal) {
    if (action === 'open') return client.open({ checkpoint: body.checkpoint, signal });
    if (action === 'resnapshot') return client.resnapshot({ signal });
    const pair = { entry: body.entry, receipt: body.receipt };
    const fingerprint = pair.receipt?.fingerprint;
    if (action === 'read') {
      const { bytes, verified } = await client.read(pair, { previous: body.previous, signal });
      if (!(bytes instanceof Uint8Array) || bytes.byteLength > BYTE_LIMIT) {
        throw Object.assign(new Error('Invalid artifact bytes.'), { code: 'bridge-upstream-response', status: 502 });
      }
      if (!proofs.has(fingerprint) && proofs.size >= 128) proofs.delete(proofs.keys().next().value);
      proofs.set(fingerprint, verified);
      return bytes;
    }
    if (action === 'admit') {
      const verified = proofs.get(fingerprint);
      if (body.decision === 'accepted' && !verified) {
        throw Object.assign(new Error('Read the artifact before accepting.'), { code: 'artifact-unverified', status: 409 });
      }
      return client.admit(pair, { decision: body.decision, verified, signal });
    }
    return client[action](pair, { signal });
  }

  return async function bridge(req, res) {
    if (!req.url.startsWith(EXPERIENCE_BRIDGE_PATH)) return false;
    if (!exactLocalOrigin(req)) {
      fail(res, 403, 'bridge-origin-refused');
      return true;
    }
    const action = req.url.slice(EXPERIENCE_BRIDGE_PATH.length);
    const allowed = OPERATIONS.get(action);
    if (!allowed) {
      fail(res, 404, 'bridge-action-refused');
      return true;
    }
    if (req.method !== 'POST' || req.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json' ||
        req.headers.authorization || req.headers.cookie) {
      fail(res, 400, 'bridge-request-refused');
      return true;
    }
    const body = await bodyOf(req, allowed);
    if (!body) {
      res.setHeader('Connection', 'close');
      fail(res, 400, 'bridge-body-refused');
      return true;
    }
    if (action === 'profile') {
      if (profile) json(res, 200, profile);
      else fail(res, 404, 'bridge-profile-unavailable');
      return true;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    res.once('close', abort);
    try {
      const result = await execute(action, body, controller.signal);
      if (res.destroyed) return true;
      if (action === 'read') {
        res.writeHead(200, { ...noCache, 'Content-Type': 'application/octet-stream',
          'Content-Length': result.byteLength }).end(result);
      } else {
        json(res, 200, result);
      }
    } catch (error) {
      if (!res.destroyed) {
        const typed = typeof error?.code === 'string' && /^[a-z][a-z0-9_-]{0,79}$/.test(error.code);
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status < 600
          ? error.status : 502;
        fail(res, status, typed ? error.code : 'bridge-upstream-unavailable');
      }
    } finally {
      res.removeListener('close', abort);
    }
    return true;
  };
}
