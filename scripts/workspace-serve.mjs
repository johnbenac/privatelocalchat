// Serve the neutral app and two operator-selected Workspace service origins on loopback.
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { startServer } from './serve.mjs';

const ROOT = '/workspace-connection/';
const SEGMENT = '[A-Za-z0-9](?:[A-Za-z0-9_.~-]|%(?:2B|3A|40))*';
const CORE_ROUTES = {
  GET: new RegExp('^(?:/\\.well-known/workspace|/workspace/v1/capabilities|/workspace/v1/' + SEGMENT
    + '/(?:operations/' + SEGMENT + '|resources/artifact/' + SEGMENT + '/revisions/' + SEGMENT
    + '(?:/bytes/' + SEGMENT + ')?))$'),
  POST: new RegExp('^/workspace/v1/(?:negotiate|' + SEGMENT + '/(?:operations|transfers(?:/' + SEGMENT + '/complete)?))$'),
  PUT: new RegExp('^/workspace/v1/' + SEGMENT + '/transfers/' + SEGMENT + '/parts/[0-9]+$'),
};
const CATALOG_ROUTE = new RegExp('^/v1/catalog(?:/records/' + SEGMENT + ')?$');
const BYTES_ROUTE = new RegExp('/revisions/' + SEGMENT + '/bytes/' + SEGMENT + '$');
const FORWARDED = ['authorization', 'workspace-grant', 'workspace-grant-epoch', 'workspace-audience',
  'workspace-part-digest', 'content-type'];
const BODY_LIMIT = 65536;

function upstreamOrigin(value) {
  const url = new URL(value);
  if (url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))) {
    throw new TypeError('Use a fixed HTTPS origin or a numeric loopback HTTP origin.');
  }
  return url;
}

function reply(res, status, code) {
  res.writeHead(status, responseHeaders('application/json'));
  res.end(JSON.stringify({ code }));
}

function responseHeaders(type) {
  return { 'Content-Type': type, 'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox" };
}

async function readBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > BODY_LIMIT) {
      req.resume();
      return null;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export function workspaceHandler({ core, catalog, localOrigin }) {
  const coreOrigin = upstreamOrigin(core);
  const catalogOrigin = upstreamOrigin(catalog);
  return async (req, res) => {
    if (!req.url.startsWith(ROOT)) return false;
    const [service, ...parts] = req.url.slice(ROOT.length).split('/');
    const path = '/' + parts.join('/');
    const expected = new URL(localOrigin());
    const selected = service === 'core' ? coreOrigin : service === 'catalog' ? catalogOrigin : null;
    const allowed = service === 'core' ? Object.hasOwn(CORE_ROUTES, req.method) && CORE_ROUTES[req.method].test(path)
      : req.method === 'GET' && CATALOG_ROUTE.test(path);
    if (!selected || !allowed || req.headers.host !== expected.host
      || (req.headers.origin && req.headers.origin !== expected.origin)
      || req.headers['sec-fetch-mode'] === 'navigate'
      || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin')) {
      reply(res, 404, 'not_found');
      return true;
    }
    // Do not normalize or follow a path that leaves the exact route selected above.
    const target = new URL(path, selected);
    if (target.origin !== selected.origin || target.pathname !== path) {
      reply(res, 404, 'not_found');
      return true;
    }
    const headers = {};
    for (const name of FORWARDED) if (typeof req.headers[name] === 'string') headers[name] = req.headers[name];
    if (path === '/.well-known/workspace') delete headers.authorization;
    let body;
    if (req.method !== 'GET') {
      const type = req.method === 'PUT' ? 'application/octet-stream' : 'application/json';
      if (headers['content-type'] !== type) {
        reply(res, 400, 'invalid_request');
        return true;
      }
      body = await readBody(req);
      if (!body) {
        reply(res, 413, 'limit_exceeded');
        return true;
      }
      headers['content-length'] = body.length;
    }
    const transport = target.protocol === 'https:' ? httpsRequest : httpRequest;
    const upstream = transport(target, { method: req.method, headers, signal: AbortSignal.timeout(12000) }, incoming => {
      const status = incoming.statusCode;
      const bytes = status === 200 && req.method === 'GET' && BYTES_ROUTE.test(path);
      const type = incoming.headers['content-type']?.split(';')[0].trim();
      if ((status >= 300 && status < 400) || (!bytes && type !== 'application/json')) {
        incoming.resume();
        reply(res, 502, 'unavailable');
        return;
      }
      const response = responseHeaders(bytes ? 'application/octet-stream' : 'application/json');
      if (bytes) response['Content-Disposition'] = 'attachment';
      res.writeHead(status, response);
      incoming.on('error', error => res.destroy(error));
      incoming.pipe(res);
    });
    upstream.on('error', error => {
      if (res.headersSent) res.destroy(error);
      else if (!res.destroyed) reply(res, 502, 'unavailable');
    });
    res.on('close', () => upstream.destroy());
    upstream.end(body);
    return true;
  };
}

export async function serveWorkspace({ dir, core, catalog, port = 0 } = {}) {
  if (!dir || !Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new TypeError('Choose the app folder and a numeric loopback port.');
  }
  let boundPort = port;
  const started = await startServer({ dir, port, host: '127.0.0.1', quiet: true,
    handleRequest: workspaceHandler({ core, catalog, localOrigin: () => 'http://127.0.0.1:' + boundPort }) });
  boundPort = started.port;
  return started;
}

if (process.argv[1] && await realpath(resolve(process.argv[1])).catch(() => null) === fileURLToPath(import.meta.url)) {
  try {
    const [, , dir, core, catalog, port = '0'] = process.argv;
    const { port: boundPort } = await serveWorkspace({ dir, core, catalog, port: Number(port) });
    console.log('PLC Workspace: http://127.0.0.1:' + boundPort);
  } catch {
    console.error('Cannot serve Workspace. Usage: node workspace-serve.mjs APP_DIR CORE_ORIGIN CATALOG_ORIGIN [PORT]');
    process.exitCode = 1;
  }
}
