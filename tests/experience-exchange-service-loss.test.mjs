// T728: the shipped receiving path (real mailbox client, receiver and store, in-memory storage and locks) against the
// PLC-operated DISPOSABLE T1922 reference mailbox on 127.0.0.1, with the service lost, restarted and tabs dropped.
// 20 rounds; each round decides one more revision and ends in one of three ways. Invariants after EVERY round:
//   S1  the stored operation ids are exactly operation 1..n, each once (no duplicate, no gap)
//   S2  the local cursor, the service checkpoint and n agree once the round is recovered
//   S3  the local report for the report id is the latest revision's text, and nothing is pending
//   S4  a decision lost with the service (or whose acknowledgement was lost) is confirmed by a fresh receiver on a fresh store,
//       never decided twice (the service decision for the receipt stays the one decision)
// Skips (like the browser witness) when the pinned T1922 archive is absent.
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { createExperienceMailboxClient } from '../chat/encounters/experience-mailbox-client.mjs';
import { createExperienceExchangeReceiver } from '../chat/encounters/experience-exchange-receiver.mjs';
import { createExperienceExchangeStore } from '../chat/encounters/experience-exchange-store.mjs';
import { encodeSelectedReport, digestText, readSelectedReport } from '../chat/encounters/selected-report-wire.mjs';
import { PINNED_ARCHIVE, startExchangeFixture } from './helpers/experience-exchange-fixture.mjs';
import { fakeLocks, memStorage, openTab, thread } from './helpers/encounters-env.mjs';
import { personId } from '../chat/encounters/records.mjs';

const archive = process.env.PLC_T1922_ARCHIVE || PINNED_ARCHIVE;
const present = await access(archive).then(() => true, () => false);
const ROUNDS = 20;
const localThread = 'service-loss-chat';
const receiver = personId(localThread);

test('20 rounds of service loss, restart and dropped tabs keep one operation per position', { skip: !present && 'T1922 archive absent', timeout: 120_000 }, async () => {
  const scratch = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot', 'scratch-t728-node-'));
  const fixture = await startExchangeFixture(scratch, archive, { selectedText: 'round 1 text', privateText: 'private text', maxObjects: 40 });
  try {
    const bearer = (await readFile(join(scratch, 'recipient.token'), 'utf8')).trim();
    const sourceSystem = fixture.report.source.system;
    const scope = { stream: fixture.scope.stream, publisher: fixture.scope.publisher, recipient: fixture.scope.recipient, epoch: fixture.scope.epoch };
    const storage = memStorage(), locks = fakeLocks();
    const first = openTab({ storage, locks });
    first.threads.push(thread(localThread));
    assert.equal((await first.save()).ok, true);
    const client = () => createExperienceMailboxClient({ origin: fixture.origin, scope: { ...scope, sourceSystem }, bearer, timeoutMs: 3000 });
    // A "tab": its own client, store and receiver over the shared storage. `lose` makes the bridge fail after the service acted.
    const tab = ({ loseAdmitAcknowledgement = false } = {}) => {
      const actor = openTab({ storage, locks });
      const real = client();
      // What scripts/experience-exchange-bridge.mjs does: keep the proof of each verified read for the decision that follows.
      const proofs = new Map();
      const bridge = { ...real,
        async read(pair, options) { const result = await real.read(pair, options); proofs.set(pair.receipt.fingerprint, result.verified); return result; },
        async admit(pair, options) {
          const done = await real.admit(pair, { ...options, verified: proofs.get(pair.receipt.fingerprint) });
          if (loseAdmitAcknowledgement) throw Object.assign(new Error('lost'), { code: 'unavailable' });
          return done;
        } };
      const store = createExperienceExchangeStore({ mutateLedger: actor.commit.mutateLedger, snapshot: actor.store.read,
        thread: localThread, receiver, scope, sourceSystem, guard: () => true });
      return { store, receiver: createExperienceExchangeReceiver({ bridge, scope, store }) };
    };
    const author = fixture.report.events[0];
    let latest = fixture.report;
    const recipient = fixture.report.audience[0];
    const publishNext = async round => {
      const text = 'round ' + round + ' text';
      const { integrity, ...payload } = latest;
      const event = { id: 'event:round-' + round, occ: { source: 'test:producer', id: 'event:round-' + round, digest: await digestText(text) },
        speaker: author.speaker, audience: author.audience, sourceAudience: author.sourceAudience, standing: 'correction',
        expression: author.expression, modality: 'text', outcome: author.outcome, content: { text, digest: await digestText(text) },
        clock: { domain: author.clock.domain, position: author.clock.position + round }, corrects: round === 2 ? author.id : 'event:round-' + (round - 1),
        supersedes: null, derivedFrom: [], causes: [] };
      const bytes = await encodeSelectedReport({ ...payload, revision: round, previous: integrity.digest, events: [...payload.events, event] }, { recipient });
      const read = await readSelectedReport(bytes, { recipient, previous: { id: latest.id, revision: round - 1, digest: integrity.digest,
        source: { system: latest.source.system, encounter: latest.source.encounter } } });
      assert.equal(read.ok, true, JSON.stringify(read));
      await fixture.publish({ operationId: 'round:' + round, position: round, revision: round, previous: integrity.digest, bytes });
      latest = read.report;
      return text;
    };
    const modes = ['stop-service', 'lost-acknowledgement', 'clean'];
    for (let round = 1; round <= ROUNDS; round++) {
      const mode = modes[round % 3];
      const text = round === 1 ? 'round 1 text' : await publishNext(round);
      const operationId = round === 1 ? 'original:1' : 'round:' + round;
      const a = tab({ loseAdmitAcknowledgement: mode === 'lost-acknowledgement' });
      const review = await a.receiver.preview();
      assert.equal(review.kind, 'review', 'round ' + round);
      if (mode === 'stop-service') {
        await fixture.stop();
        await assert.rejects(a.receiver.decide(review, 'accepted'));
        await fixture.restart();
      } else if (mode === 'lost-acknowledgement') {
        await assert.rejects(a.receiver.decide(review, 'accepted'));
      } else {
        await a.receiver.decide(review, 'accepted');
      }
      // the tab that decided is gone; a fresh one on a fresh store recovers (S4)
      const b = tab();
      const state = await b.receiver.recover();
      assert.equal(state.pending, null, 'round ' + round + ' S3');
      const view = b.store.visible().result;
      const ids = (await b.store.read()).result;
      assert.equal(ids.checkpoint.position, round, 'round ' + round + ' S2');
      assert.equal((await fixture.request('open', {})).checkpoint.position, round, 'round ' + round + ' S2 service');
      const stored = JSON.parse(storage.getItem('plc.encounters.v1')).encounters['enc:' + localThread].privateExperienceExchange;
      const [slot] = Object.values(stored);
      assert.deepEqual(slot.operations.map(operation => operation.receipt.position), Array.from({ length: round }, (_, i) => i + 1), 'round ' + round + ' S1');
      assert.equal(new Set(slot.operations.map(operation => operation.receipt.operationId)).size, round);
      assert.equal(slot.operations.at(-1).receipt.operationId, operationId);
      assert.ok(view.reports[0].report.events.some(event => event.content?.text === text), 'round ' + round + ' S3 latest text');
      assert.equal((await fixture.request('reconcile', { receipt: slot.operations.at(-1).receipt })).decision, 'accepted');
    }
  } finally {
    await fixture.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
