import { request } from 'node:http';
import { Transform } from 'node:stream';

export async function startRoomMedia(relay, room, current) {
  const upstream = new URL(await relay.listen());
  const epochs = new Map();
  const paths = new Set(['join', 'socket'].map(action => '/room-media/v1/rooms/' + encodeURIComponent(room) + '/' + action));
  const belongs = req => paths.has(req.url);
  const ownsRoom = () => {
    try { return current(); } catch { return false; }
  };

  function headers(req, port) {
    const host = '127.0.0.1:' + port;
    const origin = 'http://' + host;
    if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) return null;
    return { ...req.headers, host: upstream.host, origin: upstream.origin };
  }

  return {
    issue(principal) {
      const grant = relay.issueGrant({ room, principal, role: 'participate', expectedEpoch: epochs.get(principal) ?? 0, ttlMs: 5 * 60_000 });
      if (grant.ok) epochs.set(principal, grant.epoch);
      return grant;
    },
    revoke(principal) {
      const expectedEpoch = epochs.get(principal);
      if (expectedEpoch === undefined) return false;
      const result = relay.revokeGrant({room, principal, role: 'participate', expectedEpoch});
      if (result.ok) epochs.set(principal, result.epoch);
      return result.ok;
    },
    close: () => relay.close(),
    forward(req, res, port) {
      if (!belongs(req)) return false;
      const forwarded = headers(req, port);
      if (!forwarded || !ownsRoom()) {
        res.writeHead(403).end();
        return true;
      }
      const proxy = request(new URL(req.url, upstream), {method: req.method, headers: forwarded}, response => {
        if (!ownsRoom()) {
          response.resume();
          return res.writeHead(403).end();
        }
        res.writeHead(response.statusCode, response.headers);
        response.pipe(res);
      });
      res.on('close', () => proxy.destroy());
      proxy.on('error', () => {
        if (!res.headersSent) res.writeHead(502);
        res.end();
      });
      req.pipe(proxy);
      return true;
    },
    upgrade(req, socket, head, port) {
      const refuse = () => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      const forwarded = belongs(req) && headers(req, port);
      if (!forwarded || !ownsRoom() || !req.url.endsWith('/socket') || !req.headers.origin) return refuse();
      const proxy = request(new URL(req.url, upstream), {headers: forwarded});
      socket.on('error', () => proxy.destroy());
      socket.on('close', () => proxy.destroy());
      proxy.on('response', response => {
        response.resume();
        refuse();
      });
      proxy.on('error', refuse);
      proxy.on('upgrade', (response, connected, pending) => {
        if (!ownsRoom()) {
          connected.destroy();
          return refuse();
        }
        socket.once('close', () => connected.destroy());
        connected.on('error', () => socket.destroy());
        connected.on('close', () => socket.destroy());
        const lines = ['HTTP/1.1 101 Switching Protocols'];
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          lines.push(response.rawHeaders[i] + ': ' + response.rawHeaders[i + 1]);
        }
        socket.write(lines.join('\r\n') + '\r\n\r\n');
        if (pending.length) socket.write(pending);
        if (head.length) connected.write(head);
        const guarded = () => new Transform({
          transform(chunk, encoding, done) {
            if (ownsRoom()) return done(null, chunk);
            done();
            socket.destroy();
            connected.destroy();
          },
        });
        socket.pipe(guarded()).pipe(connected);
        connected.pipe(guarded()).pipe(socket);
      });
      proxy.end();
    },
  };
}
