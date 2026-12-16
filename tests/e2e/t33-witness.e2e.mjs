import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:https';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { renderManagedGuestPage } from '../../scripts/managed-guest-page.mjs';
import { installWitness, runWitness, witnessPermit } from '../../scripts/t33-witness.mjs';

const scratch = await mkdtemp('/var/lib/cosmoshot/scratch-t33-browser-');
const browserRoot = await mkdtemp('/media/Vivarium/browser-profiles/plc-t33-fixture-');
const profiles = [];
const scripts = new Map();
for (const name of ['managed-guest-ui.mjs', 'managed-guest.mjs']) {
  scripts.set('/scripts/' + name, await readFile(new URL('../../scripts/' + name, import.meta.url)));
}
const scope = { audience: 'fixture-guests', encounter: 'fixture-encounter', resource: 'fixture-resource' };
const profileId = 'fixture-only';
const participantId = 'fixture-participant';
const bearer = 'a'.repeat(64);
const operationPath = '/v1/managed-guests/';
const deadRequests = [];
const sent = [];
const reopened = [];
let subscriptions = 0;
let origin;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function nativeId({ id, text }) {
  const value = hash(['platform/hosted-encounter/1', profileId, participantId, scope.encounter, 0, id,
    hash(['echo', text])]);
  return [value.slice(0, 8), value.slice(8, 12), '8' + value.slice(13, 16),
    '8' + value.slice(17, 20), value.slice(20, 32)].join('-');
}

execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
  '-subj', '/CN=127.0.0.1', '-addext', 'subjectAltName=IP:127.0.0.1', '-out', join(scratch, 'cert'), '-keyout', join(scratch, 'key')],
{ stdio: 'ignore' });
const server = createServer({ key: await readFile(join(scratch, 'key')), cert: await readFile(join(scratch, 'cert')) },
  async (request, response) => {
    const reply = (status, value) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    if (request.url === '/resident') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      return response.end(renderManagedGuestPage({ receiverOrigin: origin, bridgeOrigin: origin,
        ...scope, actions: ['read', 'work'], wireProfileId: profileId }));
    }
    if (scripts.has(request.url)) {
      response.writeHead(200, { 'Content-Type': 'text/javascript' });
      return response.end(scripts.get(request.url));
    }
    if (!request.url.startsWith(operationPath)) return reply(404, {});
    const buffers = [];
    for await (const chunk of request) buffers.push(chunk);
    const fields = JSON.parse(Buffer.concat(buffers));
    const operation = request.url.slice(operationPath.length);
    if (operation === 'join') return reply(200, { ok: true, session: 'synthetic', participantId, epoch: 0 });
    if (operation === 'reconnect') return reply(200, { ok: true, state: 'open' });
    if (operation === 'work') {
      sent.push(fields.id);
      if (sent.length === 1) {
        deadRequests.push({ id: fields.id, native: nativeId(fields) });
        // Side effect exists but the browser cannot infer its outcome.
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.flushHeaders();
        setTimeout(() => response.destroy(), 25);
        return;
      }
      return reply(200, { ok: true });
    }
    if (operation !== 'subscribe') return reply(404, {});
    reopened.push(fields.id);
    subscriptions++;
    if (subscriptions === 1) return response.destroy();
    const match = deadRequests.find(value => value.id === fields.id);
    if (!match) return reply(403, { ok: false, state: 'denied' });
    response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    response.end(JSON.stringify({ ok: true, progress: { id: match.native, state: 'recorded', pending: false,
      states: ['accepted', 'delivered', 'exposed'], replies: [{ kind: 'reply', id: 'fixture-public-occurrence',
        encounter: scope.encounter, causes: [match.native], audience: { kind: 'encounter' },
        expression: 'said', delivered: 'A synthetic public reply.', speaker: 'synthetic-resident' }],
    } }) + '\n');
  });

async function context(name) {
  const home = join(browserRoot, name);
  const database = join(home, '.pki', 'nssdb');
  await mkdir(database, { recursive: true });
  const importer = fileURLToPath(new URL('../../scripts/t33-witness-profile-ca.py', import.meta.url));
  execFileSync('/usr/bin/python3', [importer, database, join(scratch, 'cert')]);
  const browser = await chromium.launchPersistentContext(join(home, 'chromium'), {
    serviceWorkers: 'block', timeout: 30000, args: ['--disable-gpu'],
    env: { ...process.env, HOME: home },
  });
  profiles.push(browser);
  browser.setDefaultTimeout(3000);
  return browser;
}

try {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = 'https://127.0.0.1:' + server.address().port;
  const deadline = Date.now() + 60000;
  const permit = witnessPermit(join(scratch, 'permits'), deadline, 'active-driver');
  const reports = [];
  const driver = await context('active-driver');
  const fixturePage = driver.pages()[0];
  const fixtureErrors = [];
  fixturePage.on('pageerror', error => fixtureErrors.push(error.message));
  fixturePage.on('requestfailed', request => fixtureErrors.push(request.url() + ': ' + request.failure()?.errorText));
  const result = await runWitness(driver, { receiverOrigin: origin, bridgeOrigin: origin,
    scope, deadline, permit, bearer, invitation: 'Synthetic invitation.', pollMs: 30,
    report: value => reports.push(value) });
  assert.equal(result.result, 'public-reply-replayed-once', JSON.stringify({ result, reports,
    fixtureErrors, text: await fixturePage.locator('body').textContent({ timeout: 1000 }).catch(() => '') }));
  assert.equal(sent.length, 1);
  assert.equal(result.original, sent[0]);
  assert.ok(reopened.length >= 3 && reopened.every(id => id === sent[0]));
  assert.deepEqual(reports.find(value => value.stage === 'reopen-receipts')?.states,
    ['accepted', 'delivered', 'exposed']);
  assert.match(JSON.stringify(reports), /dispatch-recorded/);
  assert.doesNotMatch(JSON.stringify(reports), /Synthetic invitation|synthetic public reply|synthetic-resident/);
  await driver.close();

  const fallback = await context('late-replacement');
  const duplicateReports = [];
  const replacementPage = fallback.pages()[0];
  const replacementPermit = witnessPermit(join(scratch, 'permits'), deadline, 'late-replacement');
  assert.deepEqual(replacementPermit.reserve(), { allowed: false, reserved: true, original: sent[0] });
  await installWitness(fallback, { bridgeOrigin: origin, scope, permit: replacementPermit, deadline,
    report: value => duplicateReports.push(value) });
  await replacementPage.goto(origin + '/resident#invite=' + bearer);
  await replacementPage.getByRole('status').getByText('Joined as a guest.').waitFor();
  await replacementPage.getByRole('textbox', { name: 'Message' }).fill('This replacement must be stopped.');
  await replacementPage.getByRole('button', { name: 'Send' }).click();
  await replacementPage.getByRole('status').getByText(/Delivery is uncertain/).waitFor();
  assert.equal(sent.length, 1);
  assert.deepEqual(duplicateReports, [{ stage: 'duplicate-replacement-refused', original: sent[0] }]);
  console.log('PASS actual guest page: unknown work outcome, failed reopen, same-ID replay, one rendered reply, and late replacement refused');
} finally {
  await Promise.allSettled(profiles.map(profile => profile.close()));
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
  await rm(browserRoot, { recursive: true, force: true });
  await rm(scratch, { recursive: true, force: true });
}
