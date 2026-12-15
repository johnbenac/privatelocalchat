import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExperienceMailboxClient } from '../chat/encounters/experience-mailbox-client.mjs';
import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { createExperienceExchangeBridge } from './experience-exchange-bridge.mjs';
import { createPeerIntakeBridge } from './peer-intake-bridge.mjs';
import { createPrivateTransferBridge } from './private-transfer-bridge.mjs';
import { startServer } from './serve.mjs';

async function protectedText(file, appDir, limit) {
  const canonical = await realpath(file);
  const relative = path.relative(appDir, canonical);
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
    throw new Error('Exchange configuration and credentials must live outside the served app.');
  }
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size < 1 || stat.size > limit || (stat.mode & 0o077)) {
      throw new Error('Exchange configuration and credentials require a private, bounded file.');
    }
    const buffer = Buffer.alloc(limit + 1);
    let bytes = 0;
    while (bytes <= limit) {
      const { bytesRead } = await handle.read(buffer, bytes, buffer.length - bytes, bytes);
      if (!bytesRead) break;
      bytes += bytesRead;
    }
    if (bytes > limit) throw new Error('Exchange configuration is too large.');
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes));
  } finally {
    await handle.close();
  }
}

// Re-read on every use: revoking or changing the grant file takes effect at once.
async function transferAuthority(config, configFile, appDir) {
  const base = path.dirname(await realpath(configFile));
  const read = async name => (await protectedText(path.resolve(base, name), appDir, 8192)).trim();
  return async () => {
    try {
      const grant = JSON.parse(await protectedText(path.resolve(base, config.grantFile), appDir, 16 * 1024));
      const key = Buffer.from(await read(config.keyFile), 'base64url');
      const bearer = config.bearerFile ? await read(config.bearerFile) : undefined;
      return key.length === 32 ? { grant, key, bearer } : null;
    } catch { return null; }
  };
}

function directListener(bridge, { host = '127.0.0.1', port }) {
  const server = createServer(async (req, res) => {
    try {
      const request = new Request('http://' + (req.headers.host || host) + req.url, { method: req.method,
        headers: req.headers, body: req.method === 'POST' ? Readable.toWeb(req) : undefined, duplex: 'half' });
      const response = await bridge.direct(request);
      res.writeHead(response.status, Object.fromEntries(response.headers)).end(Buffer.from(await response.arrayBuffer()));
    } catch { res.writeHead(404).end(); }
  });
  return new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, host, () => resolve(server)); });
}

export async function serveExperienceExchange({ dir, configFile, port = 0, fetchImpl } = {}) {
  if (!dir || !configFile || !Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('Choose an app build, private exchange configuration, and optional loopback port.');
  }
  const appDir = await realpath(dir);
  const config = JSON.parse(await protectedText(configFile, appDir, 16 * 1024));
  const transfer = config?.transfer;
  const hasMailbox = typeof config?.bearerFile === 'string' && config.bearerFile;
  const peerStore = config?.peerIntake?.storeDir;
  if (!hasMailbox && !transfer && !peerStore) throw new Error('Choose a protected recipient credential file.');
  const handlers = [];
  if (hasMailbox) {
    const bearerFile = path.resolve(path.dirname(await realpath(configFile)), config.bearerFile);
    const bearer = (await protectedText(bearerFile, appDir, 8192)).trim();
    const client = createExperienceMailboxClient({ origin: config.origin, scope: config.scope, bearer, fetchImpl });
    handlers.push(createExperienceExchangeBridge(client, config.scope));
  }
  if (peerStore) {
    // The store is written by the operator's receive CLI, outside the served app; this only reads it.
    handlers.push(createPeerIntakeBridge({ storeDir: path.resolve(path.dirname(await realpath(configFile)), peerStore) }).handle);
  }
  let listener = null;
  if (transfer) {
    if (typeof transfer.grantFile !== 'string' || typeof transfer.keyFile !== 'string') {
      throw new Error('A private transfer needs a protected grant file and pair key file.');
    }
    // optional: the one private endpoint a selection may be sent to ({ origin, bearerFile }); read again on every use
    const base = path.dirname(await realpath(configFile));
    const sendTarget = transfer.send ? async () => {
      try {
        const bearer = (await protectedText(path.resolve(base, transfer.send.bearerFile), appDir, 8192)).trim();
        return typeof transfer.send.origin === 'string' ? { origin: transfer.send.origin, bearer } : null;
      } catch { return null; }
    } : null;
    const bridge = createPrivateTransferBridge({ authority: await transferAuthority(transfer, configFile, appDir), sendTarget });
    handlers.push(bridge.handle);
    if (transfer.receive) listener = await directListener(bridge, transfer.receive);
  }
  const started = await startServer({ dir: appDir, port, host: '127.0.0.1', quiet: true,
    handleRequest: async (req, res) => { for (const handle of handlers) if (await handle(req, res)) return true; return false; } });
  if (listener) started.server.once('close', () => listener.close());
  return { ...started, directPort: listener?.address().port ?? null };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [, , dir, configFile, port = '0'] = process.argv;
    const started = await serveExperienceExchange({ dir, configFile, port: Number(port) });
    console.log('PLC exchange bridge: http://127.0.0.1:' + started.port);
  } catch {
    console.error('Could not start the PLC exchange bridge. Check the build, private configuration and recipient credential.');
    process.exitCode = 1;
  }
}
