import { createServer } from 'node:http';
import { once } from 'node:events';
import { pathToFileURL } from 'node:url';
import { createConversationCore } from '../chat/core/conversation-core.mjs';
import { createConversationInvoker } from '../chat/core/conversation-invoker.mjs';
import { isFormat } from '../chat/provider/api-formats.mjs';

const LOOPBACK = '127.0.0.1';
const MAX_BODY = 256 * 1024;
const MAX_MESSAGES = 100;
const MAX_ATTACHMENTS = 10;
const RESPONSE_TIMEOUT = 120_000;

class RequestError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
  }
}

function hasOnly(value, keys) {
  return value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).every(key => keys.includes(key));
}

function boundedText(value, max) {
  return typeof value === 'string' && value.length <= max;
}

function readTurn(value) {
  const invalid = () => { throw new RequestError(400, 'invalid-turn'); };
  if (!hasOnly(value, ['systemPrompt', 'messages'])
    || (value.systemPrompt !== undefined && !boundedText(value.systemPrompt, 16_384))
    || !Array.isArray(value.messages) || !value.messages.length || value.messages.length > MAX_MESSAGES) invalid();

  const attachmentText = {};
  const messages = value.messages.map((entry, position) => {
    if (!hasOnly(entry, ['role', 'content', 'attachments']) || !['user', 'assistant'].includes(entry.role)
      || !boundedText(entry.content, 65_536)) invalid();
    const message = { role: entry.role, content: entry.content };
    if (entry.attachments !== undefined) {
      if (entry.role !== 'user' || !Array.isArray(entry.attachments)
        || entry.attachments.length > MAX_ATTACHMENTS) invalid();
      message.attachments = entry.attachments.map((attachment, index) => {
        if (!hasOnly(attachment, ['name', 'text']) || !boundedText(attachment.name, 200)
          || !attachment.name.trim() || /[\r\n]/.test(attachment.name)
          || !boundedText(attachment.text, 65_536)) invalid();
        const id = `attachment-${position}-${index}`;
        attachmentText[id] = attachment.text;
        return { id, name: attachment.name };
      });
    }
    return message;
  });

  const last = messages.at(-1);
  if (last.role !== 'user' || (!last.content.trim() && !last.attachments?.length)) invalid();
  return { thread: { systemPrompt: value.systemPrompt, messages }, context: { attachmentText } };
}

async function readJson(request) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new RequestError(415, 'json-required');
  }
  if (Number(request.headers['content-length']) > MAX_BODY) throw new RequestError(413, 'turn-too-large');

  const chunks = [];
  let size = 0;
  // Breaking from an ordinary stream iterator destroys the socket before the refusal is sent.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RequestError(413, 'turn-too-large');
    chunks.push(chunk);
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)));
  } catch {
    throw new RequestError(400, 'invalid-json');
  }
}

function providerBinding({ endpoint, model, format = 'chat', authStyle = '', token = '' }) {
  const url = new URL(endpoint);
  const literalLoopback = url.hostname === LOOPBACK || url.hostname === '[::1]';
  if (!(url.protocol === 'https:' || (url.protocol === 'http:' && literalLoopback))
    || url.username || url.password || url.hash || url.search
    || typeof model !== 'string' || !model.trim() || !isFormat(format)
    || !['', 'bearer', 'api-key', 'x-api-key'].includes(authStyle)) {
    throw new Error('Choose a model and an HTTPS or literal loopback HTTP provider.');
  }
  // The operator supplies the endpoint and passes credentials separately.
  return Object.freeze({ kind: 'api', endpoint: url.href, model, format, authStyle, token });
}

function reply(response, status, payload) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
    'connection': 'close'
  });
  response.end(JSON.stringify(payload));
}

/** Run the PLC core using the operator's selected provider. The caller supplies only turn text. */
export async function startPrivateConversationHost(config, { port = 18172 } = {}) {
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error('Invalid private host port.');
  const execution = providerBinding(config);
  const invoke = createConversationInvoker({
    fetchRequest: (url, options) => fetch(url, { ...options, redirect: 'error' }),
    baseUrl: () => execution.endpoint
  });
  const core = createConversationCore({ invoke });

  const server = createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, async (request, response) => {
    const address = server.address();
    const host = request.headers.host || '';
    if (!address || host !== `${LOOPBACK}:${address.port}` || request.headers.origin !== undefined
      || request.headers['sec-fetch-site'] !== undefined || request.socket.remoteAddress !== LOOPBACK) {
      return reply(response, 403, { error: 'local-client-required' });
    }
    if (request.url !== '/v1/turn') return reply(response, 404, { error: 'unknown-route' });
    if (request.method !== 'POST') return reply(response, 405, { error: 'post-required' });

    const disconnected = new AbortController();
    const timeout = AbortSignal.timeout(RESPONSE_TIMEOUT);
    const signal = AbortSignal.any([timeout, disconnected.signal]);
    response.once('close', () => disconnected.abort());

    try {
      const { thread, context } = readTurn(await readJson(request));
      const result = await core.runTurn(thread, { context, execution, signal, onText() {} });
      if (!response.destroyed) reply(response, 200, result);
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof RequestError) return reply(response, error.status, { error: error.message });
      if (timeout.aborted) return reply(response, 504, { error: 'provider-timeout' });
      reply(response, 502, { error: 'provider-unavailable' });
    }
  });
  const listening = once(server, 'listening');
  server.listen({ host: LOOPBACK, port, exclusive: true });
  await listening;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const server = await startPrivateConversationHost({
      endpoint: process.env.PLC_TURN_PROVIDER,
      model: process.env.PLC_TURN_MODEL,
      format: process.env.PLC_TURN_FORMAT,
      authStyle: process.env.PLC_TURN_AUTH_STYLE,
      token: process.env.PLC_TURN_TOKEN
    }, { port: Number(process.env.PLC_TURN_PORT ?? 18172) });
    console.log(`Private PLC turn host on http://${LOOPBACK}:${server.address().port}/v1/turn`);
  } catch {
    console.error('Could not start the private PLC turn host. Check its port, provider and model settings.');
    process.exitCode = 1;
  }
}
