// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { openThread } from '../../tools/resident-thread/open.mjs';
import { threadReader } from '../../tools/resident-thread/reader.mjs';

const thread = 'th_' + '2'.repeat(32);
const messages = [];
const post = (speaker, text, reply_to = null) =>
  messages.push({
    thread_id: thread,
    id: messages.length + 1,
    speaker: 't963-' + speaker,
    text,
    reply_to,
    at: new Date().toISOString(),
  });
post('john', 'Question');
const methods = [];
let hosts = [true, false],
  code = 200;
const read = threadReader({
  base: 'https://example.invalid',
  thread,
  session: () => 'test-session',
  fetchPage: async (url, opts) => {
    methods.push(opts.method);
    if (code !== 200) return new Response('', { status: code });
    const after = Number(url.searchParams.get('since'));
    return Response.json({ messages: messages.slice(after), cursor: String(messages.length), more: false });
  },
});
const { browser, page } = await openThread({ headless: true, read, hosts: () => hosts });
try {
  page.setDefaultTimeout(15000);
  const rows = page.locator('.mind-msg');
  const ids = () => rows.evaluateAll((list) => list.map((n) => n.dataset.id));
  const status = (sentence) => page.locator('#mindStatus').getByText(sentence, { exact: true }).waitFor();
  await status('Theo is running. Lucia is unavailable.');
  assert.deepEqual(await page.locator('.mind-label').allTextContents(), ['John']);
  hosts = [true, true];
  post('resident-a', '<b>Reply</b>', 1);
  post('resident-b', 'Another thought', 2);
  post('resident-a', 'A separate thought');
  await rows.nth(3).waitFor();
  await status('Theo is running. Lucia is running.');
  const labels = await page.locator('.mind-label').allTextContents();
  assert.deepEqual(labels.slice(0, 2), ['John', 'Theo']);
  assert.match(labels[2], /^Unprompted · Lucia · /);
  assert.match(labels[3], /^Unprompted · Theo · /);
  assert.equal(await page.locator('.mind-text b, form').count(), 0);
  assert.equal(await page.locator('.mind-text').nth(1).textContent(), '<b>Reply</b>');
  const before = await ids();
  assert.equal(new Set(before).size, 4);
  code = 503;
  await status('The private thread is unavailable.');
  assert.deepEqual(await ids(), before);
  code = 200;
  await page.getByRole('button', { name: 'Reconnect' }).click();
  await status('Theo is running. Lucia is running.');
  assert.deepEqual(await ids(), before);
  await page.reload();
  await rows.nth(3).waitFor();
  assert.deepEqual(await ids(), before);
  hosts = [false, false];
  await status('Theo is unavailable. Lucia is unavailable.');
  code = 403;
  await status('Access to the private thread was refused.');
  assert.equal(await rows.count(), 0);
  assert.deepEqual([...new Set(methods)], ['GET']);
  console.log(
    'PASS private thread labels, spontaneous messages, no sends, replay, reload, host loss and revocation',
  );
} finally {
  await browser.close();
}
