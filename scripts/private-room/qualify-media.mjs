import assert from 'node:assert/strict';
import { sendRoomText, withPrivateRoomBrowser } from '../../tests/helpers/private-room-browser.mjs';

await withPrivateRoomBrowser({ media: true }, async ({ room, joinHuman, agent, providerCalls }) => {
  const river = await joinHuman('River');
  const ash = await joinHuman('Ash');
  assert.notEqual(river.id, ash.id);

  // Existing direct-room text and bound provider work before joining audio.
  await sendRoomText(river.page, 'Text before media', agent.id);
  await ash.page.locator(`#events [data-speaker="${agent.id}"]`).getByText(/I can see the selected text turn\./).waitFor();
  assert.equal(providerCalls.length, 1);
  assert.match(providerCalls[0].messages.at(-1).content, /^River: Text before media$/);

  for (const { page } of [river, ash]) {
    await page.locator('#joinMedia').click();
    await page.waitForFunction(() => !document.querySelector('#sendMediaSample').disabled);
  }

  const received = ash.page.locator(`#mediaFrames [data-principal="${river.id}"]`);
  const expected = Array.from({ length: 320 }, (_, i) =>
    (Math.round(3200 * Math.sin(2 * Math.PI * 440 * i / 16000)) || 0) / 32768);
  async function checkAudio({ frameCount }) {
    await received.waitFor();
    assert.match(await received.textContent(), /^River · audio received$/);
    assert.equal(await received.getAttribute('data-samples'), '320');
    assert.equal(await received.getAttribute('data-seq'), '0');
    const observed = await ash.page.evaluate(() => window.roomMediaProof);
    assert.equal(observed.rendered.length, frameCount);
    assert.deepEqual(observed.rendered.at(-1), expected);
    assert.equal(observed.capture, 0);
    assert.equal(await river.page.evaluate(() => window.roomMediaProof.capture), 0);
    return {
      stream: BigInt(await received.getAttribute('data-stream')),
      epoch: await received.getAttribute('data-epoch'),
    };
  }
  await river.page.locator('#sendMediaSample').click();
  const initial = await checkAudio({ frameCount: 1 });
  assert.equal(providerCalls.length, 1, 'Live audio did not invoke the text provider');

  // Explicit receiver leave/rejoin keeps the text link and permits new media.
  await ash.page.locator('#leaveMedia').click();
  await ash.page.waitForFunction(() => document.querySelector('#sendMediaSample').disabled);
  await sendRoomText(ash.page, 'Text after leaving media');
  await river.page.getByText(/Text after leaving media/).waitFor();
  await ash.page.locator('#reconnectMedia').click();
  await ash.page.waitForFunction(() => !document.querySelector('#sendMediaSample').disabled);

  await river.page.locator('#reconnectMedia').click();
  await river.page.waitForFunction(() => !document.querySelector('#sendMediaSample').disabled);
  await river.page.locator('#sendMediaSample').click();
  const newer = await checkAudio({ frameCount: 2 });
  assert.ok(newer.stream > initial.stream, 'Reconnect assigned a newer relay stream');
  assert.equal(newer.epoch, initial.epoch);
  assert.equal(providerCalls.length, 1, 'Reconnect and media delivery did not invoke the text provider');

  assert.equal(await room.revokeMedia(river.id), true);
  await river.page.waitForFunction(() => document.querySelector('#sendMediaSample').disabled);
  await river.page.getByText('Audio authorization ended.', { exact: true }).waitFor();
  await river.page.locator('#reconnectMedia').click();
  await river.page.getByText('Audio authorization refused.', { exact: true }).waitFor();
  assert.equal(await river.page.locator('#sendMediaSample').isDisabled(), true);
  await sendRoomText(river.page, 'Text after media withdrawal');
  await ash.page.getByText(/Text after media withdrawal/).waitFor();
  assert.equal(providerCalls.length, 1);
  console.log('PASS selected direct room: two isolated browser participants, named bound text agent, audio attribution and reconnect, and independent text after media withdrawal');
});

await withPrivateRoomBrowser({ media: true }, async ({ joinHuman, takeOwnership, providerCalls }) => {
  const river = await joinHuman('River');
  const ash = await joinHuman('Ash');
  for (const { page } of [river, ash]) {
    await page.locator('#joinMedia').click();
    await page.waitForFunction(() => !document.querySelector('#sendMediaSample').disabled);
  }

  const source = ash.page.locator(`#mediaFrames [data-principal="${river.id}"]`);
  await river.page.locator('#sendMediaSample').click();
  await source.waitFor();
  assert.equal(await ash.page.evaluate(() => window.roomMediaProof.rendered.length), 1);
  assert.equal(await river.page.evaluate(() => window.roomMediaProof.rendered.length), 0);

  await takeOwnership();
  for (const { page } of [river, ash]) {
    const send = page.locator('#sendMediaSample');
    assert.equal(await send.isEnabled(), true, 'The prior socket is still open before its next frame');
    await send.click();
    await page.waitForFunction(() => document.querySelector('#sendMediaSample').disabled);
  }

  assert.equal(await ash.page.evaluate(() => window.roomMediaProof.rendered.length), 1);
  assert.equal(await river.page.evaluate(() => window.roomMediaProof.rendered.length), 0);
  assert.equal(providerCalls.length, 0);
  console.log('PASS competing host: prior owner sockets cut off on the next frame, with no additional renders or provider calls');
});
