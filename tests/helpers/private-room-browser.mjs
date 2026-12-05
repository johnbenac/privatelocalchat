import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { startPrivateRoom } from '../../scripts/private-room/host.mjs';

export async function withPrivateRoomBrowser(options, run) {
  const profile = await mkdtemp(join(process.env.PLC_ROOM_TEST_PROFILES || '/media/Vivarium',
    't1899-browser-'));
  let scratch, room, successor, provider, caughtError;
  const contexts = [];
  const providerCalls = [];
  try {
    scratch = await mkdtemp(join(process.env.PLC_ROOM_TEST_SCRATCH || '/var/lib/cosmoshot',
      'scratch-t1899-browser-'));
    provider = createServer(async (request, response) => {
      try {
        if (request.method !== 'POST' || request.url !== '/v1/turn') {
          response.writeHead(404).end();
          return;
        }
        const body = [];
        for await (const chunk of request) body.push(chunk);
        providerCalls.push(JSON.parse(Buffer.concat(body)));
        response.writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ text: 'I can see the selected text turn.' }));
      } catch {
        response.writeHead(400).end();
      }
    });
    provider.listen(0, '127.0.0.1');
    await once(provider, 'listening');
    const agent = {
      id: 'room-observer',
      label: 'Room Observer',
      endpoint: 'http://127.0.0.1:' + provider.address().port + '/v1/turn',
      instructions: 'Observe the selected text turn.',
    };
    const config = {
      platformRoot: process.env.PLC_ROOM_PLATFORM || '/cosmoshot/platform',
      database: join(scratch, 'room.sqlite'),
      room: 'media-proof-room',
      agents: [agent],
      ...options,
    };
    room = await startPrivateRoom(config);

    async function joinHuman(name) {
      const context = await chromium.launchPersistentContext(join(profile, String(contexts.length)), {
        timeout: 30_000,
        args: ['--no-sandbox'],
      });
      contexts.push(context);
      await context.addInitScript(() => {
        const proof = { rendered: [], capture: 0 };
        Object.defineProperty(window, 'roomMediaProof', { value: proof });
        const start = AudioBufferSourceNode.prototype.start;
        AudioBufferSourceNode.prototype.start = function (...args) {
          const result = start.apply(this, args);
          if (this.buffer) proof.rendered.push(Array.from(this.buffer.getChannelData(0)));
          return result;
        };
        const devices = navigator.mediaDevices;
        if (devices) {
          const acquire = devices.getUserMedia.bind(devices);
          devices.getUserMedia = (...args) => {
            proof.capture++;
            return acquire(...args);
          };
        }
      });
      const page = context.pages()[0] ?? await context.newPage();
      page.setDefaultTimeout(Number(process.env.PLC_ROOM_TEST_TIMEOUT) || 10_000);
      const response = await page.goto(room.url);
      if (options.media) {
        const policy = await response.headerValue('permissions-policy');
        if (policy !== 'microphone=(), camera=(), display-capture=()') {
          throw new Error('The media room did not refuse browser capture capabilities.');
        }
      }
      const holder = page.getByLabel('Your holder key');
      await page.waitForFunction(() => document.querySelector('#holder').value.length === 43);
      const invite = await room.invite(name, await holder.inputValue());
      await page.getByLabel('Invitation').fill(JSON.stringify(invite));
      await page.getByRole('button', { name: 'Join', exact: true }).click();
      await page.getByText('Connected directly.', { exact: true }).waitFor();
      return { page, id: invite.invitation.body.id, name };
    }

    async function takeOwnership() {
      if (successor) throw new Error('A competing host is already running.');
      successor = await startPrivateRoom({ ...config, pagePort: 0, carrierPort: 0 });
      return successor;
    }

    await run({ room, joinHuman, agent, providerCalls, takeOwnership });
  } catch (error) {
    caughtError = error;
    throw error;
  } finally {
    const results = await Promise.allSettled(contexts.map(context => context.close()));
    const cleanups = [
      () => successor?.close(),
      () => room?.close(),
      () => provider?.listening && new Promise((resolve, reject) => provider.close(error => {
        if (error) reject(error);
        else resolve();
      })),
      () => rm(profile, { recursive: true, force: true }),
      () => scratch && rm(scratch, { recursive: true, force: true }),
    ];
    for (const cleanup of cleanups) {
      try { await cleanup(); }
      catch (reason) { results.push({ status: 'rejected', reason }); }
    }
    const errors = results.filter(result => result.status === 'rejected');
    if (!caughtError && errors.length) throw new AggregateError(errors.map(error => error.reason));
  }
}

export async function sendRoomText(page, text, agentId = '') {
  await page.getByLabel('Audience').selectOption('room');
  await page.getByLabel('Reply from').selectOption(agentId);
  await page.getByLabel('Message', { exact: true }).fill(text);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
}
