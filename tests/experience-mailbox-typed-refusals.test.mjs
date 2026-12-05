import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';
import { createExperienceMailboxClient } from '../chat/encounters/experience-mailbox-client.mjs';
import { createExperienceExchangeBridge, EXPERIENCE_BRIDGE_PATH } from '../scripts/experience-exchange-bridge.mjs';
import { refusalText } from '../chat/encounters/experience-exchange-ui.mjs';

// The live mailbox (T2050) names two refusals with an underscore. They must reach the person as their own sentences.
const FULL = 'This mailbox is full, so nothing new can be added now. Your item is kept; try again later.';
const STALE = 'The shared mailbox cannot confirm its state right now, so nothing new is accepted. What you already received can still be read.';
const scope = { stream: 'plc-t820-report', publisher: 'cosmogenitor-bridge', recipient: 'plc-t820-receiver', epoch: 1, sourceSystem: 'plc:t820' };
const cases = [['mailbox_full', 507, FULL], ['stale_witness', 503, STALE]];

for (const [code, status, sentence] of cases) {
  test('typed ' + code + ' keeps its code through the client, the bridge and the page text', async () => {
    const fetchImpl = async () => Response.json({ code }, { status });
    const client = createExperienceMailboxClient({ origin: 'https://experience-mailbox.aiofourown.com', scope, bearer: 'x'.repeat(40), fetchImpl });
    await assert.rejects(client.open(), { code, status });
    const bridge = createExperienceExchangeBridge({ open: async () => { throw Object.assign(new Error('x'), { code, status }); } }, scope);
    const host = createServer(async (req, res) => { if (!await bridge(req, res)) res.writeHead(404).end(); });
    host.listen(0, '127.0.0.1');
    await once(host, 'listening');
    const origin = 'http://127.0.0.1:' + host.address().port;
    try {
      const response = await fetch(origin + EXPERIENCE_BRIDGE_PATH + 'open', { method: 'POST', body: '{}',
        headers: { Origin: origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' } });
      assert.equal(response.status, status);
      assert.deepEqual(await response.json(), { code });
    } finally { await new Promise(resolve => host.close(resolve)); }
    assert.equal(refusalText({ code }), sentence);
  });
}
