import {MAX_PACKET_BYTES, MEDIA_TYPE, openTransfer, transferStillAuthorized} from './transfer.mjs';

const path = '/v1/private-resource-exchange';
const fail = (status, code) => Response.json({ok: false, code}, {status});
const receipt = value => Response.json(value, {headers: {'Cache-Control': 'no-store'}});

async function readPacket(request) {
  const reader = request.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return Buffer.concat(chunks, size);
      size += value.byteLength;
      if (size > MAX_PACKET_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

// Host authenticates the request against its independently selected recipient
// and publisher binding, and returns the current scoped key. This callback is
// read-only. Application admission is a subsequent local operation.
export async function receiveDirectTransfer(request, {authorize, now = Date.now, onVerified}) {
  const url = new URL(request.url);
  if (url.pathname !== path || url.search) return fail(404, 'not_found');
  if (request.method !== 'POST' || request.headers.get('content-type') !== MEDIA_TYPE) {
    return fail(415, 'unsupported_transfer');
  }
  const bound = await authorize(request);
  if (!bound) return fail(404, 'not_found');
  const packet = await readPacket(request);
  if (!packet) return fail(413, 'invalid_transfer_body');
  // Do not use a grant snapshot obtained before receiving a slow body.
  const verified = await authorize(request);
  if (!verified || !(verified.key instanceof Uint8Array) || verified.key.length !== 32) {
    return fail(404, 'not_found');
  }
  const key = Buffer.from(verified.key);
  const opened = await openTransfer(packet, {grant: verified.grant, key, now: now()});
  if (!opened.ok) return fail(404, 'not_found');
  // A policy change during integrity or report validation must fence delivery.
  const current = await authorize(request);
  if (!current || !(current.key instanceof Uint8Array) ||
      !key.equals(current.key) ||
      !transferStillAuthorized(opened, current.grant, now())) return fail(404, 'not_found');
  onVerified(opened);
  // This is acknowledgement of exact bytes only. The receiver does not
  // serialize opened content, current authority, or an admission result here.
  return receipt({ok: true, kind: 'transfer-verified', operationId: opened.operationId});
}

function endpoint(origin) {
  const url = new URL(origin);
  if (url.origin !== origin || url.username || url.password ||
      !(url.protocol === 'https:' || url.protocol === 'http:' && url.hostname === '127.0.0.1')) {
    throw new TypeError('expected configured HTTPS or loopback origin');
  }
  return new URL(path, url);
}

export function sendDirectTransfer(origin, packet, {bearer, signal}) {
  if (!(packet instanceof Uint8Array) || packet.byteLength > MAX_PACKET_BYTES ||
      typeof bearer !== 'string' || !/^[A-Za-z0-9_-]{32,128}$/u.test(bearer)) {
    throw new TypeError('invalid transfer packet or scoped credential');
  }
  return fetch(endpoint(origin), {
    method: 'POST', redirect: 'error',
    headers: {'Content-Type': MEDIA_TYPE, Authorization: 'Bearer ' + bearer},
    body: packet, signal,
  });
}
