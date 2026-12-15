import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assistantId, emptyLedger, encounterId, ensureEncounter, personId, recordEvent } from '../../chat/encounters/records.mjs';
import { exportSelectedReport } from '../../chat/encounters/selected-report.mjs';
import { readSelectedReport } from '../../chat/encounters/selected-report-wire.mjs';

const ARCHIVE_SHA = 'fb83b6ee0d0bdcf90c9473fe2f674cd27db8ba769c41c97238654025b971b66b';
export const PINNED_ARCHIVE = '/cosmoshot/store/platform/t1922-experience-mailbox-20261203/experience-mailbox-v1.tar.gz';
export const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');

export async function startExchangeFixture(scratch, archive, { selectedText, privateText, maxObjects = 16 }) {
  assert.equal(digest(await readFile(archive)), 'sha256:' + ARCHIVE_SHA);
  const source = join(scratch, 'mailbox-source');
  await mkdir(source);
  execFileSync('tar', ['-xzf', archive, '-C', source], { stdio: 'pipe' });
  const importSource = file => import(pathToFileURL(join(source, 'foundation/experience-mailbox', file)).href);
  const [{ startMailboxServer, authorizer }, { openMailbox }, { encodeExchangeEntry }] = await Promise.all([
    importSource('node-server.mjs'), importSource('store.mjs'),
    import(pathToFileURL(join(source, 'contracts/experience-exchange/1/reference.mjs')).href),
  ]);
  const entryText = entry => new TextDecoder().decode(encodeExchangeEntry(entry));
  const ledger = emptyLedger();
  const thread = 'experience-source';
  const encounter = encounterId(thread);
  const recipient = personId(thread);
  ensureEncounter(ledger, thread);
  for (const [index, text, audience] of [[1, selectedText, [recipient]], [2, privateText, [assistantId(thread)]]]) {
    const result = recordEvent(ledger, {
      encounter, speaker: recipient, occurrence: { source: 'test:producer', id: 'event:' + index },
      standing: 'recorded', expression: 'person', modality: 'text', text,
      audience: { scope: 'list', participants: audience },
    });
    assert.equal(result.ok, true, JSON.stringify(result));
  }
  const exported = await exportSelectedReport(ledger, { encounterId: encounter, recipientIds: [recipient] });
  assert.equal(exported.ok, true, JSON.stringify(exported));
  const { bytes } = exported;
  const validated = await readSelectedReport(bytes, { recipient });
  assert.equal(validated.ok, true);
  const report = validated.report;
  assert.deepEqual(report.events.map(event => event.content.text), [selectedText]);
  const scope = {
    stream: 'plc:browser-fixture', publisher: 'operator:publisher', recipient, epoch: 1,
    sourceSystem: report.source.system,
  };
  const publisher = randomBytes(32).toString('base64url');
  const recipientToken = randomBytes(32).toString('base64url');
  const config = { principals: [[scope.publisher, publisher], [recipient, recipientToken]].map(([id, token]) => ({
    id, tokenSha256: digest(token).slice('sha256:'.length), maxObjects, maxBytes: 1024 * 1024,
  })) };
  const store = openMailbox(join(scratch, 'mailbox.sqlite'));
  const server = startMailboxServer(store, authorizer(config));
  const close = async () => {
    try {
      if (server.listening) await new Promise(resolve => server.close(resolve));
    } finally { store.close(); }
  };
  try {
    store.provision({ ...scope, expiresAt: Date.now() + 15 * 60_000 });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const origin = 'http://127.0.0.1:' + server.address().port;
    const request = async (action, body, token = recipientToken) => {
      const url = origin + '/experience-exchange/v1/streams/' + encodeURIComponent(scope.stream) + '/' + action;
      const response = await fetch(url, {
        method: 'POST', body: JSON.stringify(body),
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      });
      const data = await response.json();
      if (!response.ok) throw Object.assign(new Error(data.code), { status: response.status, code: data.code });
      return data;
    };
    const envelope = {
      format: 'cosmoshot/experience-exchange/1', stream: scope.stream, publisher: scope.publisher, recipient, epoch: scope.epoch,
      operationId: 'original:1', position: 1, kind: 'put', reportId: report.id,
      revision: report.revision, previous: report.previous,
      object: { sha256: digest(bytes), byteCount: bytes.length }, inReplyTo: null,
    };
    const receipt = await request('store', {
      entry: entryText(envelope), bytes: Buffer.from(bytes).toString('base64url'),
    }, publisher);
    const configFile = join(scratch, 'bridge.json');
    await Promise.all([
      writeFile(join(scratch, 'recipient.token'), recipientToken, { mode: 0o600 }),
      writeFile(configFile, JSON.stringify({ origin, scope, bearerFile: 'recipient.token' }), { mode: 0o600 }),
    ]);
    const port = server.address().port;
    // Service loss and return on the same address, and revocation, for the offline suite. The store (the
    // mailbox's own database) survives a stop, as a restarted real service's would.
    const stop = async () => {
      if (!server.listening) return;
      await new Promise(resolve => { server.close(resolve); server.closeAllConnections?.(); });
    };
    const restart = async () => {
      if (server.listening) return;
      server.listen(port, '127.0.0.1');
      await once(server, 'listening');
    };
    const publish = ({ operationId, position, kind = 'put', revision, previous, bytes = null, reportId = report.id }) =>
      request('store', {
        entry: entryText({ ...envelope, operationId, position, kind, reportId, revision, previous,
          object: bytes ? { sha256: digest(bytes), byteCount: bytes.length } : null }),
        bytes: bytes ? Buffer.from(bytes).toString('base64url') : null,
      }, publisher);
    return {
      origin, configFile, scope, report, receipt, request, close, stop, restart, publish,
      revoke: () => store.revoke(scope.stream),
      async withdraw() {
        return request('store', {
          entry: entryText({ ...envelope, operationId: 'withdrawal:2', position: 2, kind: 'tombstone',
            revision: report.revision + 1, previous: report.integrity.digest, object: null }),
          bytes: null,
        }, publisher);
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
