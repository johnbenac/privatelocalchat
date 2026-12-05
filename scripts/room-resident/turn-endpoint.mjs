// SPDX-License-Identifier: AGPL-3.0-only
// The resident as a selected agent of the DIRECT private room (docs/PRIVATE-ROOM.md, docs/ROOM-RESIDENT.md): a loopback /v1/turn endpoint of the shape the room already calls for
// its agents ({ systemPrompt, messages } in, { text, finishReason } out), answered by the Sonalon resident instead of a model. The room configuration points an agent's `endpoint` here;
// nothing else in the room changes, so the model agents stay the default. Like the private conversation host: loopback only, no browser origin, a Host header check.
// The room never redispatches a turn, so the endpoint never makes one up: no reply is a 502/503/504 (the room says uncertain), and the message id is made from the turn, so asking again
// is the same message to the host.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createResidentAgent } from './resident.mjs';

const MAX_BODY = 256 * 1024;

export async function startResidentTurnEndpoint(config, { port = 0, agent = createResidentAgent(config) } = {}) {
  const server = createServer(async (req, res) => {
    const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };
    if (req.method !== 'POST' || req.url !== '/v1/turn') return send(404, { error: 'not found' });
    if (req.headers.origin || req.headers.host !== '127.0.0.1:' + server.address().port) return send(403, { error: 'forbidden' });
    const chunks = []; let bytes = 0;
    for await (const chunk of req) { bytes += chunk.length; if (bytes > MAX_BODY) return send(413, { error: 'too large' }); chunks.push(chunk); }
    let turn;
    try { turn = JSON.parse(Buffer.concat(chunks)); } catch { return send(400, { error: 'invalid json' }); }
    const last = Array.isArray(turn?.messages) ? turn.messages.at(-1) : null;
    if (typeof last?.content !== 'string' || !last.content.trim() || last.role !== 'user') return send(400, { error: 'the last message must be the person\'s' });
    const controller = new AbortController();
    res.on('close', () => { if (!res.writableEnded) controller.abort(); });
    try {
      const answer = await agent.reply({ text: last.content, cause: createHash('sha256').update(JSON.stringify(turn.messages)).digest('hex'), signal: controller.signal });
      if (answer.state === 'silent') return send(200, { text: '', finishReason: 'silent' });
      const text = answer.mark ? answer.text + '\n\n' + answer.mark : answer.text;   // the direct room has only text: the sentence about the ending goes under her words
      return send(200, { text, finishReason: answer.status === 'completed' ? 'stop' : answer.status });
    } catch (error) {
      const status = { unavailable: 503, unreachable: 504, refused: 403 }[error?.state] ?? 502;
      return send(status, { error: error?.state ?? 'unconfirmed' });
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve); });
  return { url: 'http://127.0.0.1:' + server.address().port + '/v1/turn', agent, close: () => new Promise((resolve) => { agent.close(); server.closeAllConnections?.(); server.close(resolve); }) };
}
