import { readFile } from 'node:fs/promises';
import { request as httpsRequest } from 'node:https';
import { managedRoomActions } from './managed-guest.mjs';
import { renderManagedGuestPage } from './managed-guest-page.mjs';
import { createManagedRoomAuthority, createManagedRoomRelay, openManagedRoomStore } from './managed-room-relay.mjs';

const guestAssets = [
  '/scripts/managed-guest.mjs',
  '/scripts/managed-group-room-ui.mjs',
  '/scripts/managed-guest-ui.mjs',
];

export function pinnedRoomFetch(ca, { lookup } = {}) {
  return (url, options) => new Promise((resolve, reject) => {
    const request = httpsRequest(url, { ...options, ca, lookup }, response => {
      response.once('error', reject);
      response.once('aborted', () => reject(new Error('Room checker response aborted')));
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error('Room checker did not confirm authority'));
        return;
      }
      const chunks = [];
      let bytes = 0;
      response.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 8192) response.destroy(new RangeError('Invalid room checker reply'));
        else chunks.push(chunk);
      });
      response.once('end', () => resolve(new Response(Buffer.concat(chunks))));
    });
    request.on('error', reject);
    request.end(options.body);
  });
}

export async function createManagedRoomReceiver({
  receiverOrigin, bridgeOrigin, caFile, scope, database, agents, lookup,
  hostHandler, residentProfile,
}) {
  const profile = { ...scope, receiverOrigin, bridgeOrigin, actions: managedRoomActions };
  const guestPage = renderManagedGuestPage(profile);
  const residentPage = residentProfile && renderManagedGuestPage({ ...residentProfile, receiverOrigin, bridgeOrigin });
  const ca = await readFile(caFile);
  const assets = new Map(await Promise.all(guestAssets.map(async path =>
    [path, await readFile(new URL('..' + path, import.meta.url))])));
  const store = openManagedRoomStore(database, scope);
  const handleRoom = createManagedRoomRelay({ origin: receiverOrigin, scope, repository: store, agents,
    authorize: createManagedRoomAuthority({ receiverOrigin, bridgeOrigin, fetchRequest: pinnedRoomFetch(ca, { lookup }) }) });
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' };
  const send = (body, type) => new Response(body, { headers: { ...headers, 'Content-Type': type } });
  async function handle(request) {
    const url = new URL(request.url);
    if (url.origin !== receiverOrigin) return new Response(null, { status: 403, headers });
    const room = await handleRoom(request);
    if (room) return room;
    if (request.method === 'GET') {
      if (url.pathname === '/guest') return send(guestPage, 'text/html; charset=utf-8');
      if (url.pathname === '/resident' && residentPage) return send(residentPage, 'text/html; charset=utf-8');
      if (assets.has(url.pathname)) return send(assets.get(url.pathname), 'text/javascript; charset=utf-8');
      const host = await hostHandler?.(request);
      if (host) return host;
    }
    return new Response(null, { status: 404, headers });
  }
  handle.close = () => store.close();
  return handle;
}
