import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { runWitness, witnessPermit } from './t33-witness.mjs';

const [operatorPath, invitationPath, agreedCutoff] = process.argv.slice(2);
const read = async file => JSON.parse(await readFile(file));
const report = value => console.log(JSON.stringify(value));
const profileRoot = '/media/Vivarium/browser-profiles/plc-t33-';
const stateRoot = '/var/lib/cosmoshot/t33-witness-state';
let profile;
let browser;
let stage = 'handoff-refused';
try {
  const [host, invite] = await Promise.all([read(operatorPath), read(invitationPath)]);
  const deadline = host.deadlineEpochMs;
  const endpoints = [new URL(invite.receiverOrigin), new URL(invite.bridgeOrigin)];
  const [receiver, bridge] = endpoints;
  const scope = { audience: invite.audience, encounter: invite.encounter, resource: invite.resource };
  const selectedHosts = ['t1797-receiver.invalid', 't1797-bridge.invalid'];
  if (!Number.isSafeInteger(deadline) || String(deadline) !== agreedCutoff
      || deadline <= Date.now() + 1000 || deadline > Date.now() + 12 * 60 * 1000
      || host.profile !== 't33' || host.resident?.model !== 'local:qwen3-8-27b-gsq-rco'
      || typeof host.resident?.marker !== 'string' || !/^[A-Za-z0-9_-]{1,120}$/.test(host.resident.marker)
      || !endpoints.every((url, index) => url.protocol === 'https:' && url.hostname === selectedHosts[index])
      || host.receiverOrigin !== receiver.origin || host.bridgeOrigin !== bridge.origin
      || invite.receiverOrigin !== receiver.origin || invite.bridgeOrigin !== bridge.origin
      || invite.profile !== host.profile || invite.deadlineEpochMs !== deadline
      || !host.participants?.some(person => person.participantId === invite.participantId
        && person.epoch === invite.epoch)
      || !Object.values(scope).every(value => typeof value === 'string' && value.length > 0)
      || !/^[a-f0-9]{64}$/.test(invite.bearer)) throw new Error();

  const permit = witnessPermit(stateRoot, deadline);
  const previous = permit.read();
  if (previous.reserved) {
    report({ result: 'duplicate-replacement-refused', original: previous.original });
    process.exitCode = 2;
  } else {
    stage = 'startup-failed';
    profile = await mkdtemp(profileRoot);
    const database = profile + '/.pki/nssdb';
    await mkdir(database, { recursive: true });
    const importCA = fileURLToPath(new URL('./t33-witness-profile-ca.py', import.meta.url));
    execFileSync('/usr/bin/python3', [importCA, database, host.caFile], { stdio: 'ignore', timeout: 2000 });
    const routing = selectedHosts.map(hostname => 'MAP ' + hostname + ' 127.0.0.1').join(', ');
    browser = await chromium.launchPersistentContext(profile + '/chromium', {
      timeout: 15000, env: { ...process.env, HOME: profile }, serviceWorkers: 'block',
      args: ['--host-resolver-rules=' + routing, '--no-proxy-server', '--use-mock-keychain', '--disable-gpu'],
    });
    browser.setDefaultTimeout(10000);
    stage = 'witness-failed';
    const result = await runWitness(browser, {
      receiverOrigin: receiver.origin, bridgeOrigin: bridge.origin, bearer: invite.bearer,
      scope, deadline, permit, report,
      invitation: 'What would you like to talk about today? (' + host.resident.marker + ')',
    });
    report(result);
    process.exitCode = result.result === 'public-reply-replayed-once' ? 0 : 2;
  }
} catch {
  report({ result: stage });
  process.exitCode = 1;
} finally {
  await browser?.close();
  if (profile) await rm(profile, { recursive: true, force: true });
}
