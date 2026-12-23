// Platform's library service on this machine, with synthetic accounts, for the suites that prove the hosted copy (docs/HOSTED-COPY.md). `foundation` is a copy of Platform's foundation folder.
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

/** `publicOrigin`: the address the service believes it has, when a test forwards that address to `local`. `origins`: the web origins of the pages that may use it. -> { address, local, tokens, folder, stop() } */
export async function startHostedService({ foundation, folder, origins, accounts = ['person'], publicOrigin }) {
  mkdirSync(folder, { recursive: true });
  const probe = createServer(); await new Promise((r) => probe.listen(0, '127.0.0.1', r)); const { port } = probe.address(); await new Promise((r) => probe.close(r));
  const local = 'http://127.0.0.1:' + port, address = publicOrigin ?? local, config = path.join(folder, `library-${process.pid}-${port}.json`), data = path.join(folder, `data-${process.pid}-${port}`);
  const operator = (...args) => execFileSync(process.execPath, [path.join(foundation, 'library/operator.mjs'), ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  operator('init', config, address, data);
  const written = JSON.parse(readFileSync(config, 'utf8')); written.config.browserOrigins = origins; written.listen.port = port; writeFileSync(config, JSON.stringify(written), { mode: 0o600 });
  const tokens = accounts.map((id) => operator('add-principal', config, id));   // the service reads its accounts when it starts
  const service = spawn(process.execPath, [path.join(foundation, 'library/node-server.mjs'), config], { stdio: ['ignore', 'pipe', 'ignore'] });
  await new Promise((ok, no) => { service.stdout.on('data', (d) => /listening/.test(d) && ok()); service.on('exit', () => no(new Error('the library service did not start'))); });
  service.unref(); service.stdout.unref();   // a suite that fails before stop() still ends
  return { address, local, tokens, folder: data, stop: () => service.kill() };
}
