import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createExperienceMailboxClient } from '../chat/encounters/experience-mailbox-client.mjs';
import { createExperienceExchangeBridge } from './experience-exchange-bridge.mjs';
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

export async function serveExperienceExchange({ dir, configFile, port = 0, fetchImpl } = {}) {
  if (!dir || !configFile || !Number.isSafeInteger(port) || port < 0 || port > 65535) {
    throw new Error('Choose an app build, private exchange configuration, and optional loopback port.');
  }
  const appDir = await realpath(dir);
  const config = JSON.parse(await protectedText(configFile, appDir, 16 * 1024));
  if (!config || typeof config.bearerFile !== 'string' || !config.bearerFile) {
    throw new Error('Choose a protected recipient credential file.');
  }
  const bearerFile = path.resolve(path.dirname(await realpath(configFile)), config.bearerFile);
  const bearer = (await protectedText(bearerFile, appDir, 8192)).trim();
  const client = createExperienceMailboxClient({ origin: config.origin, scope: config.scope, bearer, fetchImpl });
  return startServer({ dir: appDir, port, host: '127.0.0.1', quiet: true,
    handleRequest: createExperienceExchangeBridge(client, config.scope) });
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
