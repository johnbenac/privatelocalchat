// A conversation with a mind on this computer (chat/mind/, docs/MIND-CONVERSATION.md), in a real browser against a SCRIPTED FAKE HOST (tests/helpers/mind-fake-host.mjs: the message handoff over HTTP,
// one route, NDJSON, CORS and CORP for the page). The suite drives the screen as a person does (visible controls only) and checks the sentences of the design, that the composer is off with a reason
// whenever she is not Available, that nothing appears in her lane that the host did not send, that a word is shown and stored once however often it is polled, and that deleting the chat
// leaves none of her words in storage. Port 18451 (this suite's own).
import { launch, assert } from './harness.mjs';
import { startFakeHost } from '../helpers/mind-fake-host.mjs';
import { setTimeout as sleep } from 'node:timers/promises';

const PORT = 18451;
const ok = (m) => console.log('PASS', m);
const REACH = 'Reached on this computer only. Phones and other computers cannot reach it.';
const S = {
  available: 'Connected to Ada on this computer.',
  unavailable: 'The host is not running, or its tab is closed. Nothing can be sent.',
  unknown: 'Sent, but the host did not confirm. It may or may not have arrived, and an answer may be on its way. Check the status first. If you send it again, the host gets the same message, so it can tell it is the same one.',
  notAdmitted: 'The host does not know this participant id. Nothing was sent. Check the id, or ask whoever runs the host to admit you.'
};
const t = await launch({ port: PORT });
const { page, context } = t;
const host = await startFakeHost({ origin: t.origin, encounterOf: 'enc:e2e-1' });
const extras = [];   // pages and servers to close
const status = async (p = page) => (await p.locator('#mindStatus .mind-live-text').allInnerTexts()).join('').trim();
const waitStatus = (text, p = page, timeout = 40000) => p.waitForFunction((x) => [...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('').trim() === x, text, { timeout });
const waitUnreachable = (p = page, timeout = 45000) => p.waitForFunction(() => /^No answer from the host at /.test([...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('').trim()), null, { timeout });
const lane = async (cls, p = page) => p.locator(`#mindLog .mind-msg.${cls} .mind-text`).allInnerTexts();
const openSetupFromPlus = async (p = page) => { await p.click('#shellPlus'); await p.locator('.shell-pop-row', { hasText: 'Talk with a mind on this computer' }).click(); await p.waitForSelector('#mind-setup-address'); };
const fill = async (fields, p = page) => { for (const [k, v] of Object.entries(fields)) await p.fill('#mind-setup-' + k, String(v)); };
const sendText = async (text, p = page) => { await p.fill('#mindInput', text); await p.click('#mindSend'); };
const stored = (p = page) => p.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage } }));
const threadsOf = (p = page) => p.evaluate(() => JSON.parse(localStorage.getItem('chatThreads') || '[]'));
const CONFIG = { name: 'Ada', address: host.address, resident: 'individual:fake-1', encounter: 'enc:e2e-1', participant: 'p:e2e-1', timeoutSeconds: 3 };
try {
  // ---- the entry, the setup dialog and its Check -----------------------------------------------------------------------------------------------------------------------------
  await page.waitForSelector('#shellPlus');
  await page.waitForFunction(() => Boolean(window.plcShell?.registry?.get('plus', 'mind')), null, { timeout: 60000 });   // the feature attaches itself a moment after the shell
  await page.click('#shellPlus');
  const row = page.locator('.shell-pop-row', { hasText: 'Talk with a mind on this computer' });
  await row.waitFor({ timeout: 20000 });
  assert(await row.isVisible() && await row.isEnabled(), 'the entry is in the plus menu and can be opened here');
  await page.keyboard.press('Escape');
  await page.click('button[aria-label="Explore"]');
  assert(await page.locator('.shell-pop-row', { hasText: 'Talk with a mind on this computer' }).isVisible(), 'the entry is in Explore');
  await page.keyboard.press('Escape');
  ok('the entry is in the plus menu and in Explore');

  await openSetupFromPlus();
  assert(await page.locator('.app-dialog [role=dialog] h2, .app-dialog .sheet h2').first().innerText() === 'A mind', 'setup opens in the app dialog');
  await fill({ ...CONFIG, address: 'not an address' });
  await page.click('#mindCheck');
  await page.waitForFunction(() => /not a web address/.test(document.getElementById('mindCheckAlert').textContent));
  await fill({ address: host.address });
  host.setMode('status-refuses-not-admitted');
  await page.click('#mindCheck');
  await page.waitForFunction((x) => document.getElementById('mindCheckAlert').textContent === x, S.notAdmitted);
  assert((await page.locator('#mindCheckAlert').getAttribute('role')) === 'alert', 'a failure of the check is announced assertively');
  host.setMode('unavailable');
  await page.click('#mindCheck');
  await page.waitForFunction((x) => document.getElementById('mindCheckAlert').textContent === x, S.unavailable);
  host.setMode('ok');
  const before = host.received.length;
  await page.click('#mindCheck');
  await page.waitForFunction(() => /The host answered\./.test(document.getElementById('mindCheckResult').textContent));
  assert(host.received.length === before && host.log.every((f) => f?.kind === 'status-query'), 'the check sent no words: only status queries reached the host');
  await page.click('.app-dialog button:has-text("Open the conversation")');
  await page.waitForSelector('#mindScreen:not([hidden])');
  ok('setup: the check says what the host said, and sends nothing but a question');

  // ---- the thread ------------------------------------------------------------------------------------------------------------------------------------------------------------
  await waitStatus(S.available);
  assert(await page.locator('#mindScreen h1').innerText() === 'Ada', 'the name is the h1 of the screen');
  assert(await page.locator('#mindReach').innerText() === REACH, 'the fixed sub-line');
  assert(await page.locator('h1:not([aria-hidden="true"])').count() === 1, 'one h1 for assistive technology as well');
  assert(await page.locator('#mindStatus').isVisible() && await page.locator('#mindStatusPolite').getAttribute('aria-live') === 'polite', 'the status line is a polite live region');
  assert(!(await page.locator('#mindInput').isDisabled()), 'composer is on when she is available');
  assert(await page.locator('#messageForm').isHidden(), "the app's own composer (the model's) is not on this screen");
  assert(await page.locator('#mindLog .mind-msg').count() === 0, 'nothing in either lane before anyone says anything: no placeholder, no typing dots');
  ok('thread: one h1, the fixed sub-line, the status line, an empty log');

  // ---- accept, deliver, reply; her word is shown once however often it is polled ------------------------------------------------------------------------------------------------
  await sendText('ZEBRA-first question');
  await page.waitForSelector('#mindLog .mind-msg.person');
  await page.waitForFunction(() => /Saved/.test(document.querySelector('#mindLog .mind-msg.person .mind-receipt-word')?.textContent || ''));
  assert(await page.locator('#mindLog .mind-msg.person .mind-meter i[data-on="1"]').count() === 5, 'five dots when all five receipts are in');
  await page.locator('#mindLog .mind-msg.person summary').click();
  assert(await page.locator('#mindLog .mind-msg.person .mind-receipt-list li[data-reached="1"]').count() === 5, 'the Receipts list shows all five reached, each with a time');
  const mid = host.lastMessageId();
  assert(await page.inputValue('#mindInput') === '', 'the draft is cleared once the message is kept');
  assert((await lane('mind')).length === 0, 'she has not spoken: her lane is empty (the host sent nothing)');
  host.say(mid, 'ZEBRA-reply from the host', { occId: 'occ-r1' });
  await page.waitForSelector('#mindLog .mind-msg.mind');
  await sleep(4500);   // several polls return the SAME occurrence
  assert(JSON.stringify(await lane('mind')) === JSON.stringify(['ZEBRA-reply from the host']), 'her word is shown once: ' + JSON.stringify(await lane('mind')));
  assert((await page.locator('#mindLog .mind-msg.mind .mind-label').innerText()) === 'Ada', 'her words carry her name as the label');
  const apiRequests = await (await fetch(`http://127.0.0.1:${t.api.port}/__requests`)).json();
  assert(apiRequests.filter((r) => /chat\/completions|responses|messages/.test(r.url)).length === 0, 'no model was called for any of this');
  ok('a message with five receipts, her reply once');

  // ---- storage: both sides are ordinary messages of the thread; a reload shows no word twice and keeps the thread ------------------------------------------------------------------
  let th = (await threadsOf()).find((x) => x.mind);
  assert(th && th.messages.length === 2 && th.messages[1].mind.occ.id === 'occ-r1' && th.messages[0].role === 'user', 'the thread holds both sides, hers with her occurrence key: ' + JSON.stringify(th?.messages?.map((m) => m.role)));
  await page.reload();
  await page.waitForSelector('#mindScreen:not([hidden])');
  await waitStatus(S.available);
  await sleep(3500);
  assert(JSON.stringify(await lane('mind')) === JSON.stringify(['ZEBRA-reply from the host']) && JSON.stringify(await lane('person')) === JSON.stringify(['ZEBRA-first question']), 'after a reload nothing is twice and nothing is lost');
  th = (await threadsOf()).find((x) => x.mind);
  assert(th.messages.length === 2, 'and the stored thread still has two messages, not more');
  ok('reload: the thread is kept and no word is shown or stored twice');

  // ---- an unasked word arrives while the person is writing ----------------------------------------------------------------------------------------------------------------------
  await page.focus('#mindInput');
  await page.keyboard.type('half a sent', { delay: 5 });
  const hostMessages = host.received.length;
  host.unasked('ZEBRA-unasked word', { occId: 'unasked-1' });
  await page.waitForSelector('#mindLog .mind-msg.unasked');
  assert(await page.evaluate(() => document.activeElement?.id) === 'mindInput', 'focus stays in the composer: ' + await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)));
  assert(await page.inputValue('#mindInput') === 'half a sent', 'the draft is not altered');
  assert(/^Unprompted · Ada · \d{1,2}[:.]\d{2}/.test(await page.locator('#mindLog .mind-msg.unasked .mind-label').innerText()), 'the fixed label: ' + await page.locator('#mindLog .mind-msg.unasked .mind-label').innerText());
  assert((await page.locator('#mindAnnounce').innerText()) === 'Ada said something' && await page.locator('#mindAnnounce').getAttribute('aria-live') === 'polite', 'announced politely');
  await sleep(3200);
  assert(host.received.length === hostMessages, 'nothing was sent in answer: an unasked word is not answered automatically');
  assert((await lane('unasked')).length === 1, 'shown once');
  await page.fill('#mindInput', '');
  ok('an unasked word: own label and edge, announced politely, no focus stolen, no draft touched, nothing answers it');

  // ---- the page header follows the chat; three of five receipts is calm --------------------------------------------------------------------------------------------------------------
  assert((await page.inputValue('#threadTitleInput')) === 'Ada' && await page.locator('#threadTitleInput').isVisible(), 'the top bar shows the thread title');
  assert(await page.locator('#modeBadge').isVisible() && (await page.locator('#modeBadge').innerText()).trim().length > 0, 'and the pill, as for any other chat');
  host.stateCount = 3;
  await sendText('ZEBRA-partial receipts');
  await page.waitForFunction(() => document.querySelectorAll('#mindLog .mind-msg.person').length === 2 && document.querySelectorAll('#mindLog .mind-msg.person:last-of-type .mind-meter i[data-on="1"]').length === 3);
  await sleep(4000);
  const last = page.locator('#mindLog .mind-msg.person').last();
  assert(await last.locator('.mind-meter i[data-on="1"]').count() === 3 && (await last.locator('.mind-receipt-word').innerText()) === 'Shown to the mind', 'the highest stage reached is shown');
  assert((await last.locator('.mind-receipt').getAttribute('data-loud')) === '' && !(await last.getAttribute('data-marker')), 'with no alarm');
  await last.locator('summary').click();
  assert((await last.locator('.mind-receipt-list li[data-reached=""]').allInnerTexts()).every((x) => /not reached yet/.test(x)) && await last.locator('.mind-receipt-list li[data-reached=""]').count() === 2, 'the Receipts list says not reached yet');
  assert((await status()) === S.available && !(await page.locator('#mindInput').isDisabled()), 'and she is still available');
  host.stateCount = 5;
  ok('header, and three of five receipts without alarm');

  // ---- the setup's answer is visible after Check, on a phone-sized and a desktop-sized window -------------------------------------------------------------------------------------------
  for (const [w, hgt] of [[390, 844], [1280, 800]]) {
    await page.setViewportSize({ width: w, height: hgt });
    await page.click('#mindConnection');
    await page.waitForSelector('#mind-setup-address');
    await page.fill('#mind-setup-address', 'not an address');
    await page.click('#mindCheck');
    await page.waitForFunction(() => /not a web address/.test(document.getElementById('mindCheckAlert').textContent));
    const box = await page.locator('#mindCheckAlert').boundingBox(), body = await page.locator('.app-dialog .sheet').boundingBox();
    assert(box && body && box.y >= body.y - 1 && box.y + box.height <= Math.min(body.y + body.height, hgt) + 1, `${w}x${hgt}: the answer is inside the visible part of the dialog (${JSON.stringify(box)} in ${JSON.stringify(body)})`);
    const checkBox = await page.locator('#mindCheck').boundingBox();
    assert(box.y >= checkBox.y + checkBox.height - 1, 'directly under the Check button');
    assert((await page.locator('#mindCheckAlert').getAttribute('aria-live')) === 'assertive', 'still assertive');
    await page.click('.app-dialog button:has-text("Cancel")');
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  ok('setup: Check and its answer together, visible at 390x844 and 1280x800');

  // ---- UNAVAILABLE: the host refuses; the composer is off with the reason ------------------------------------------------------------------------------------------------------
  host.setMode('unavailable');
  await waitStatus(S.unavailable);
  assert(await page.locator('#mindInput').isDisabled() && await page.locator('#mindSend').isDisabled(), 'composer is disabled, not hidden');
  assert(await page.locator('#mindInput').isVisible(), 'and still there');
  assert(/Nothing can be sent/.test(await page.locator('#mindReason').innerText()), 'with the reason written beside it: ' + await page.locator('#mindReason').innerText());
  assert(await page.locator('#mindStatusAssertive').getAttribute('role') === 'alert' && (await page.locator('#mindStatusAssertive').innerText()) === S.unavailable, 'a failure is in the assertive region');
  assert(await page.locator('#mindStatus button', { hasText: 'Check again' }).isVisible(), 'Check again');
  host.setMode('ok');
  await page.click('#mindStatus button:has-text("Check again")');
  await waitStatus(S.available);
  assert(!(await page.locator('#mindInput').isDisabled()), 'it re-enables when available again');
  ok('UNAVAILABLE: sentence, disabled composer with a reason, Check again');

  // ---- UNREACHABLE: no answer at all (the port is closed; then a host that never answers) ----------------------------------------------------------------------------------------------
  await host.stop();
  await waitUnreachable();
  assert((await status()) === `No answer from the host at ${host.address}. Nothing was sent. It may be slow, or the address may be wrong.`, 'unreachable sentence: ' + await status());
  assert(await page.locator('#mindInput').isDisabled(), 'composer off');
  assert(await page.locator('#mindStatus button', { hasText: 'Try again' }).isVisible() && await page.locator('#mindStatus button', { hasText: 'Change address' }).isVisible(), 'Try again and Change address');
  assert(!/failed|unavailable/i.test(await status()), 'unreachable is not called failed or unavailable');
  await host.start();
  await page.click('#mindStatus button:has-text("Try again")');
  await waitStatus(S.available);
  host.setMode('silent');
  await waitUnreachable(page, 60000);
  host.setMode('ok');
  await page.click('#mindStatus button:has-text("Try again")');
  await waitStatus(S.available);
  ok('UNREACHABLE: a closed port and a silent host both say no answer; Try again recovers');

  // ---- OUTCOME UNKNOWN: the host has the message, the answer never comes back -----------------------------------------------------------------------------------------------------
  host.setMode('blackhole-after-receive');
  await page.fill('#mindInput', 'ZEBRA-are you there');
  await page.click('#mindSend');
  await waitStatus(S.unknown, page, 60000);
  const unknownMsg = page.locator('#mindLog .mind-msg.person[data-marker="unknown"]');
  assert(await unknownMsg.count() === 1, 'a hatched marker is on THAT message');
  const unknownText = (await unknownMsg.innerText());
  assert(!/failed/i.test(unknownText) && !/\bSaved\b|\bDelivered\b/.test(unknownText), 'it is never called failed, and no receipt is claimed: ' + unknownText);
  assert(await page.locator('#mindInput').isDisabled(), 'composer is off while the outcome is unknown');
  assert(await page.locator('#mindStatus button', { hasText: 'Check status' }).isVisible(), 'Check status');
  await page.click('#mindStatus button:has-text("Check status")');
  await sleep(4500);
  assert((await status()) === S.unknown, 'with the host still silent, the answer is still unknown');
  host.setMode('ok');
  await page.waitForFunction(() => !document.querySelector('#mindLog .mind-msg[data-marker="unknown"]'), null, { timeout: 20000 });
  await waitStatus(S.available);
  assert(host.received.filter((m) => m.words === 'ZEBRA-are you there').length === 1, 'the host had it once: nothing was sent twice');
  ok('OUTCOME UNKNOWN: a silent Check status keeps the marker, then polling recovers with no resend');

  // ---- NOT ADMITTED --------------------------------------------------------------------------------------------------------------------------------------------------------------
  host.setMode('not-admitted');
  await sendText('ZEBRA-let me in');
  await waitStatus(S.notAdmitted);
  assert(await page.locator('#mindInput').isDisabled(), 'composer off when not admitted');
  assert(await page.locator('#mindLog .mind-msg.person[data-marker="refused"]').count() === 1, 'the refused message says so');
  host.setMode('ok');
  await page.click('#mindStatus button:has-text("Change connection")');
  await page.waitForSelector('#mind-setup-address');
  assert(await page.inputValue('#mind-setup-participant') === 'p:e2e-1', 'the setup shows the saved connection');
  await page.fill('#mind-setup-participant', 'p:e2e-2');
  await page.click('.app-dialog button:has-text("Save")');
  await waitStatus(S.available);
  assert(!(await page.locator('#mindInput').isDisabled()), 'after the connection is changed she can be written to again');
  ok('NOT ADMITTED: sentence, refused marker, Change connection opens the setup, saving clears it');

  // ---- two tabs polling the same thread never duplicate a word ------------------------------------------------------------------------------------------------------------------------
  await sendText('ZEBRA-two tabs question');
  await page.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.person')].some(row =>
    row.textContent.includes('ZEBRA-two tabs question') && row.querySelectorAll('.mind-meter i[data-on="1"]').length >= 2));
  const twoTabsMessage = host.received.at(-1);
  assert(twoTabsMessage.words === 'ZEBRA-two tabs question' && twoTabsMessage.from.participant.id === 'p:e2e-2',
    'the two-tab reply is addressed to the new connection');
  const second = await context.newPage(); extras.push(second);
  await second.goto(t.origin + '/');
  await second.waitForSelector('#mindScreen:not([hidden])', { timeout: 20000 });
  await waitStatus(S.available, second);
  host.say(twoTabsMessage.id, 'ZEBRA-two tabs word', { occId: 'occ-two' });
  await page.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.mind .mind-text')].some((n) => n.textContent === 'ZEBRA-two tabs word'));
  await second.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.mind .mind-text')].some((n) => n.textContent === 'ZEBRA-two tabs word'));
  await sleep(4000);
  const copies = (await threadsOf()).find((x) => x.mind).messages.filter((m) => m.mind?.occ?.id === 'occ-two').length;
  assert(copies === 1, 'the stored thread has the word once: ' + copies);
  assert((await lane('mind', page)).filter((x) => x === 'ZEBRA-two tabs word').length === 1 && (await lane('mind', second)).filter((x) => x === 'ZEBRA-two tabs word').length === 1, 'and each tab shows it once');
  await second.close();
  ok('two tabs: one stored word, one shown word each');

  // ---- a reply that did not come through whole (T1650). SCRIPTED: the interrupted utterance of Sonalon's contract fixture F08 (units as delivered, delivered text "The river is wide and"), played by the fake host.
  // No real host process produced it; scripts/mind-real-host-check.mjs has no interrupted case until Sonalon supplies one (T440).
  const MARK_INTERRUPTED = 'Ada was interrupted. These are the words that came through before it stopped.';
  await sendText('ZEBRA-tell me about the river');
  await page.waitForFunction(() => document.querySelectorAll('#mindLog .mind-msg.person').length >= 4);
  while (host.received.at(-1)?.words !== 'ZEBRA-tell me about the river') await sleep(100);
  const midRiver = host.lastMessageId();
  host.say(midRiver, 'A cup, I think.', { occId: 'occ-whole', status: 'completed', units: [{ text: 'A cup,' }, { text: 'I think.' }] });
  await page.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.mind .mind-text')].some((n) => n.textContent === 'A cup, I think.'));
  host.say(midRiver, 'The river is wide and', { occId: 'occ-interrupted', status: 'interrupted', units: [{ text: 'The river is wide' }] });
  await page.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.mind .mind-text')].some((n) => n.textContent === 'The river is wide and'));
  const interrupted = page.locator('#mindLog .mind-msg.mind[data-marker="interrupted"]');
  assert(await interrupted.count() === 1, 'exactly one reply is marked interrupted');
  assert(await interrupted.locator('.mind-text').innerText() === 'The river is wide and', 'the words are exactly the words delivered: no ellipsis, no units joined, nothing added: ' + await interrupted.locator('.mind-text').innerText());
  const markEl = interrupted.locator('.mind-marker');
  assert(await markEl.isVisible() && await markEl.innerText() === MARK_INTERRUPTED, 'and it says plainly that it stopped: ' + await markEl.innerText());
  assert((await page.locator('#mindAnnounce').innerText()) === 'Ada replied, and was interrupted', 'announced as interrupted: ' + await page.locator('#mindAnnounce').innerText());
  // the mark is the one sentence that tells the person her words stopped: it must be readable in EVERY theme the app has (light and dark, set by data-theme) from the REAL computed colours, at a readable size,
  // and it must wrap, not overflow, at 200 percent text on a narrow screen (WCAG 1.4.3 contrast 4.5:1, 1.4.4 resize text)
  const measured = {};
  for (const theme of ['light', 'dark']) {
    measured[theme] = await page.evaluate((th) => {
      const root = document.documentElement; const was = root.dataset.theme; root.dataset.theme = th;
      const el = document.querySelector('#mindLog .mind-msg.mind[data-marker="interrupted"] .mind-marker');
      const cv = document.createElement('canvas'); cv.width = cv.height = 1; const g = cv.getContext('2d', { willReadFrequently: true });
      const rgba = (css, over = [255, 255, 255]) => { g.clearRect(0, 0, 1, 1); g.fillStyle = '#ffffff'; g.fillRect(0, 0, 1, 1); g.fillStyle = css; g.fillRect(0, 0, 1, 1); const d = g.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; };
      const lum = ([r, b2, c]) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(b2) + 0.0722 * f(c); };
      const cs = getComputedStyle(el);
      let bgEl = el, bg = 'rgba(0, 0, 0, 0)';
      while (bgEl && /rgba\(.*, 0\)$|transparent/.test(bg)) { bg = getComputedStyle(bgEl).backgroundColor; bgEl = bgEl.parentElement; }
      const fg = rgba(cs.color), back = rgba(bg);
      const hi = Math.max(lum(fg), lum(back)), lo = Math.min(lum(fg), lum(back));
      const out = { theme: th, ratio: Math.round(((hi + 0.05) / (lo + 0.05)) * 100) / 100, fontPx: parseFloat(cs.fontSize), weight: cs.fontWeight, color: cs.color, background: bg, pageBackground: getComputedStyle(document.body).backgroundColor };
      if (was === undefined) delete root.dataset.theme; else root.dataset.theme = was;
      return out;
    }, theme);
  }
  console.log('MARK CONTRAST (measured from computed colours): ' + JSON.stringify(measured));
  for (const th of ['light', 'dark']) assert(measured[th].ratio >= 4.5, `the mark has contrast ${measured[th].ratio}:1 in the ${th} theme (needs 4.5:1): ${JSON.stringify(measured[th])}`);
  assert(measured.light.color !== measured.dark.color && measured.light.background !== measured.dark.background, 'the two themes really differ for the mark itself, so both were measured: ' + JSON.stringify([measured.light.color, measured.dark.color]));
  assert(measured.light.fontPx >= 16, 'the mark is 1rem or larger: ' + measured.light.fontPx);
  const vp = page.viewportSize() || { width: 1280, height: 800 };
  await page.setViewportSize({ width: 390, height: 800 });
  await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
  await sleep(300);
  const wrap = await page.evaluate(() => {
    const el = document.querySelector('#mindLog .mind-msg.mind[data-marker="interrupted"] .mind-marker'); const li = el.closest('.mind-msg'); const log = document.getElementById('mindLog');
    const r = el.getBoundingClientRect(), lr = li.getBoundingClientRect(); const lh = parseFloat(getComputedStyle(el).lineHeight) || parseFloat(getComputedStyle(el).fontSize) * 1.3;
    return { markerRight: r.right, boxRight: lr.right, viewport: innerWidth, lines: Math.round(r.height / lh), scrollW: el.scrollWidth, clientW: el.clientWidth, logOverflow: log.scrollWidth - log.clientWidth, docOverflow: document.documentElement.scrollWidth - innerWidth };
  });
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; });
  await page.setViewportSize(vp);
  console.log('MARK AT 200 PERCENT TEXT, 390 px wide: ' + JSON.stringify(wrap));
  assert(wrap.markerRight <= wrap.boxRight + 1 && wrap.scrollW <= wrap.clientW + 1 && wrap.logOverflow <= 1 && wrap.docOverflow <= 1, 'at 200 percent text the mark wraps inside its message and nothing scrolls sideways: ' + JSON.stringify(wrap));
  assert(wrap.lines >= 2, 'it really wrapped onto more than one line: ' + JSON.stringify(wrap));
  // T1662: at 200 percent text (the root font-size set to 200 percent: this emulates large text, not the browser's own text zoom) the screen must stay usable on a phone in BOTH themes: the header stacks and never
  // clips the Connection button, the conversation log keeps at least 40 percent of the viewport (the screen scrolls instead of squeezing it), the page never scrolls sideways, and the reply-ending mark is not heavier than her words
  const LAYOUT = {};
  for (const width of [320, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((th) => { document.documentElement.dataset.theme = th; document.documentElement.style.fontSize = '200%'; }, theme);
    await sleep(350);
    LAYOUT[`${width}-${theme}`] = await page.evaluate(() => {
      const box = (e) => { const b = e.getBoundingClientRect(); return { left: Math.round(b.left), right: Math.round(b.right), top: Math.round(b.top), bottom: Math.round(b.bottom), h: Math.round(b.height) }; };
      const conn = document.getElementById('mindConnection'); const head = document.querySelector('#mindScreen .mind-head'); const log = document.getElementById('mindLog');
      const mark = document.querySelector('#mindLog .mind-msg.mind[data-marker="interrupted"] .mind-marker'); const words = document.querySelector('#mindLog .mind-msg.mind[data-marker="interrupted"] .mind-text');
      const titles = document.querySelector('#mindScreen .mind-titles');
      return { vw: innerWidth, vh: innerHeight, conn: box(conn), head: box(head), titles: box(titles), log: box(log), screen: box(document.getElementById('mindScreen')), composer: box(document.getElementById('mindComposer')),
        docOverflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, connBesideTitles: conn.getBoundingClientRect().top < titles.getBoundingClientRect().bottom - 1,
        markWeight: Number(getComputedStyle(mark).fontWeight), wordsWeight: Number(getComputedStyle(words).fontWeight) };
    });
  }
  await page.evaluate(() => { document.documentElement.style.fontSize = ''; delete document.documentElement.dataset.theme; });
  await page.setViewportSize(vp);
  console.log('LAYOUT AT 200 PERCENT TEXT (root font-size 200 percent, 800 px high): ' + JSON.stringify(LAYOUT));
  for (const [key, m] of Object.entries(LAYOUT)) {
    assert(m.docOverflow <= 1, `${key}: the page does not scroll sideways: ${JSON.stringify(m)}`);
    assert(m.conn.left >= 0 && m.conn.right <= m.vw, `${key}: the Connection button is wholly inside the viewport (right ${m.conn.right} of ${m.vw}): ${JSON.stringify(m.conn)}`);
    assert(!m.connBesideTitles, `${key}: the Connection button sits below the title lines, never beside them: ${JSON.stringify(m)}`);
    assert(Math.abs((m.conn.right - m.conn.left) - (m.head.right - m.head.left)) <= 2, `${key}: the Connection button spans the whole header width, below the title lines (button ${m.conn.right - m.conn.left} px, header ${m.head.right - m.head.left} px)`);
    assert(m.conn.right - m.conn.left >= m.vw * 0.6, `${key}: on a phone at large text the Connection button is wide, not a small corner button: ${m.conn.right - m.conn.left} px of ${m.vw}`);
    assert(m.log.h >= m.vh * 0.4 - 1, `${key}: the conversation log keeps at least 40 percent of the viewport (${m.log.h} px of ${m.vh}): ${JSON.stringify(m.log)}`);
    assert(m.head.h <= m.vh * 0.5, `${key}: the header takes at most half of the viewport (measured 372 px at 320 and 286 px at 390 of 800; it was 445 before T1662) (${m.head.h} px of ${m.vh})`);
    assert(m.markWeight <= 500 && m.markWeight >= m.wordsWeight, `${key}: the reply-ending mark is not heavier than 500 (${m.markWeight}) so her words stay the main thing (words ${m.wordsWeight})`);
  }
  const whole = page.locator('#mindLog .mind-msg.mind', { has: page.locator('.mind-text', { hasText: 'A cup, I think.' }) });
  assert(await whole.getAttribute('data-marker') === '' && !(await whole.locator('.mind-marker').isVisible()), 'a reply that came through whole carries no mark');
  assert(!(await page.locator('#mindLog .mind-msg.mind', { has: page.locator('.mind-text', { hasText: 'ZEBRA-reply from the host' }) }).locator('.mind-marker').isVisible()), 'nor does the first reply of the chat');
  const laneBefore = (await lane("mind")).length;
  host.say(midRiver, '', { occId: 'occ-failed-empty', status: 'failed' });
  await sleep(3500);
  assert((await lane("mind")).length === laneBefore, 'a failed utterance with no delivered words shows nothing in her lane: nothing is made up for her');
  let thr = (await threadsOf()).find((x) => x.mind);
  const stInt = thr.messages.find((m) => m.mind?.occ?.id === 'occ-interrupted');
  assert(stInt && stInt.content === 'The river is wide and' && stInt.mind.status === 'interrupted', 'the ending is stored with the words: ' + JSON.stringify(stInt?.mind));
  assert(thr.messages.filter((m) => m.mind?.occ?.id === 'occ-interrupted').length === 1, 'stored once');
  await page.reload();
  await page.waitForSelector('#mindScreen:not([hidden])');
  await waitStatus(S.available);
  await sleep(3500);
  assert(await page.locator('#mindLog .mind-msg.mind[data-marker="interrupted"] .mind-marker').innerText() === MARK_INTERRUPTED, 'after a reload the mark is still under the words');
  assert((await lane('mind')).filter((x) => x === 'The river is wide and').length === 1, 'and shown once');
  ok('SCRIPTED (fixture F08): an interrupted reply shows the delivered words exactly, says it was interrupted, is announced so, is stored and kept across a reload; a whole reply has no mark; a failed one with no words shows nothing');

  // ---- an UNCERTAIN outcome where the host never recorded the message: Check status says so, Send again repeats the SAME message, her answer is shown once -------------------------------------------
  host.setMode('silent');
  await page.fill('#mindInput', 'ZEBRA-did you hear me');
  await page.click('#mindSend');
  await waitStatus(S.unknown, page, 60000);
  const uncertain = page.locator('#mindLog .mind-msg.person[data-marker="unknown"]');
  assert(await uncertain.count() === 1, 'the message is marked unknown');
  assert(/may or may not have arrived/.test(await status()) && !/fail/i.test(await uncertain.innerText()), 'it is not called failed: ' + await uncertain.innerText());
  assert(await uncertain.getByRole('button', { name: 'Send again' }).count() === 0, 'silence grants no resend');
  await page.reload();
  await waitStatus(S.unknown);
  host.setMode('ok');
  await page.click('#mindStatus button:has-text("Check status")');
  await uncertain.locator('button:has-text("Send again")').waitFor({ timeout: 15000 });
  await uncertain.locator('button:has-text("Send again")').click();
  await waitStatus(S.available);
  while (!host.received.some((m) => m.words === 'ZEBRA-did you hear me')) await sleep(100);
  const frames = host.log.filter((f) => f?.kind === 'message' && f.words === 'ZEBRA-did you hear me');
  assert(frames.length >= 2, 'the host was asked at least twice (the held attempt and the repeat): ' + frames.length);
  assert(new Set(frames.map((f) => f.id)).size === 1 && new Set(frames.map((f) => f.occ?.id)).size === 1, 'every attempt carried the SAME message id and the same occurrence: ' + JSON.stringify(frames.map((f) => [f.id, f.occ?.id])));
  assert(host.received.filter((m) => m.words === 'ZEBRA-did you hear me').length === 1, 'the host recorded it once');
  thr = (await threadsOf()).find((x) => x.mind);
  assert(thr.messages.filter((m) => m.role === 'user' && m.content === 'ZEBRA-did you hear me').length === 1, 'the chat holds it once');
  host.say(host.lastMessageId(), 'ZEBRA-I heard you', { occId: 'occ-heard' });
  await page.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.mind .mind-text')].some((n) => n.textContent === 'ZEBRA-I heard you'));
  await sleep(4200);
  assert((await lane('mind')).filter((x) => x === 'ZEBRA-I heard you').length === 1, 'her answer is shown once after the repeat');
  ok('SCRIPTED UNCERTAIN OUTCOME: unknown is said as unknown, Check status finds no record, Send again repeats the same message id once, her answer is shown once');

  // ---- nothing in her lane that the host did not send --------------------------------------------------------------------------------------------------------------------------------
  const sentByHost = new Set(['ZEBRA-reply from the host', 'ZEBRA-unasked word', 'ZEBRA-two tabs word', 'A cup, I think.', 'The river is wide and', 'ZEBRA-I heard you']);
  const shown = [...(await lane('mind')), ...(await lane('unasked'))];
  assert(shown.every((x) => sentByHost.has(x)) && shown.length === 6, 'her lane holds only what the host sent: ' + JSON.stringify(shown));
  ok('nothing appears in her lane that the host did not send');

  host.setMode('silent');
  await sendText('ZEBRA-old connection');
  await waitStatus(S.unknown);
  const oldId = host.log.find(frame => frame.kind === 'message' && frame.words === 'ZEBRA-old connection').id;
  const replacement = await startFakeHost({ origin: t.origin, encounterOf: 'enc:e2e-alternate' });
  extras.push(replacement);
  await page.click('#mindConnection');
  await fill({ address: replacement.address, participant: 'p:e2e-new', encounter: 'enc:e2e-alternate', resident: 'individual:fake-2' });
  await page.click('.app-dialog button:has-text("Save")');
  await waitStatus(S.available);
  const earlier = page.locator('#mindLog .mind-msg.person').filter({ hasText: 'ZEBRA-old connection' });
  assert(await earlier.getAttribute('data-marker') === 'unknown' && await earlier.getByRole('button').count() === 0,
    'old unknown message offers no recovery actions on a different connection');
  await page.reload();
  await waitStatus(S.available);
  await sendText('ZEBRA-new connection');
  await page.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.person')]
    .some(row => row.textContent.includes('ZEBRA-new connection') && row.querySelectorAll('.mind-meter i[data-on="1"]').length >= 2));
  assert(await earlier.getByRole('button').count() === 0 && !replacement.log.some(frame =>
    frame.messageId === oldId || frame.id === oldId || frame.after?.includes(oldId)),
  'changed endpoint receives no old message, status query or causal predecessor, including after reload');
  ok('connection edit and reload preserve old history without carrying its IDs or resend authority to the new host');

  // ---- deleting the chat leaves none of her words anywhere in storage -----------------------------------------------------------------------------------------------------------------
  const wordsOf = ['ZEBRA-reply from the host', 'ZEBRA-unasked word', 'ZEBRA-two tabs word', 'ZEBRA-first question', 'ZEBRA-are you there', 'ZEBRA-let me in', 'ZEBRA-tell me about the river', 'ZEBRA-did you hear me', 'A cup, I think.', 'The river is wide and', 'ZEBRA-I heard you'];
  const beforeStore = await stored();
  assert(wordsOf.filter((w) => beforeStore.includes(w)).length >= 3, 'control: the words are in storage while the chat exists');
  assert(/"plc\.mind\.v1"/.test(beforeStore), 'control: the bookkeeping key exists');
  const th0 = (await threadsOf()).find((x) => x.mind);
  await page.locator('#threadList li.selected .thread-menu-btn').click();
  await page.locator('.thread-menu button', { hasText: 'Delete' }).click();
  await page.waitForFunction(() => !document.querySelector('#mindScreen') || document.querySelector('#mindScreen').hidden, null, { timeout: 8000 }).catch(async (e) => { console.log('DEBUG', await page.evaluate(() => JSON.stringify({ cur: localStorage.getItem('plc.activeThread.v1'), titles: JSON.parse(localStorage.getItem('chatThreads')).map((t) => [t.id, t.title, t.deletedAt, !!t.mind]), toast: document.getElementById('toast')?.textContent, dlg: document.querySelectorAll('.app-dialog').length }))); throw e; });
  await page.click('button[aria-label="This device menu"]'); await page.click('.shell-pop-row:has-text("Settings")');
  await page.evaluate(() => window.plcShell.openSettings('data'));
  await page.click('.set-row:has-text("Recently deleted") button');
  await page.keyboard.press('Escape');
  await page.locator('#threadList li[data-id]').first().locator('.thread-menu-btn').click();
  await page.locator('.thread-menu button', { hasText: 'Delete permanently' }).click();
  await page.locator('.app-dialog button:has-text("Delete permanently")').click();
  await page.waitForFunction((id) => !JSON.parse(localStorage.getItem('chatThreads') || '[]').some((x) => x.id === id), th0.id);
  await sleep(1200);
  const afterStore = await stored();
  assert(wordsOf.every((w) => !afterStore.includes(w)), 'none of her words (or the person\'s) is left in storage: ' + wordsOf.filter((w) => afterStore.includes(w)));
  const mindKey = await page.evaluate(() => localStorage.getItem('plc.mind.v1'));
  assert(mindKey === null || !mindKey.includes(th0.id), 'the bookkeeping entry of the chat is gone with it');
  const dbs = await page.evaluate(async () => (await indexedDB.databases?.() || []).map((d) => d.name));
  assert(!dbs.some((n) => /mind/i.test(n)), 'no database of its own');
  ok('deleting the chat removes her words from every store');

  // ---- a phone: the entry is there and can be opened (a relay reaches a mind from anywhere); "On this computer" cannot be chosen there, with its sentence, and the network is never tried ----------
  const phoneCtx = await t.browser.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 800 }, serviceWorkers: 'block', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1' }); // an explicit phone user agent: WebKit's isMobile keeps the desktop one, and the page tells a phone by its user agent
  const phone = await phoneCtx.newPage(); extras.push(phone);
  await phone.addInitScript(() => localStorage.setItem('plc.lockSplash.v1', 'off'));
  const hostLog = host.log.length;
  await phone.goto(t.origin + '/');
  await phone.waitForSelector('#shellPlus');
  await phone.waitForFunction(() => Boolean(window.plcShell));
  await phone.click('#shellPlus');
  const prow = phone.locator('.shell-pop-row', { hasText: 'Talk with a mind on this computer' });
  assert(await prow.isVisible() && await prow.isEnabled(), 'on a phone the entry is shown and can be opened');
  assert((await prow.innerText()).includes('reached through a relay'), 'with the sentence about the relay: ' + await prow.innerText());
  assert((await prow.boundingBox()).height >= 44, 'a finger-sized target');
  await prow.click(); await phone.waitForSelector('#mind-setup-relayAddress');
  assert(await phone.locator('#mind-setup-via-relay').isChecked() && await phone.locator('#mind-setup-via-computer').isDisabled(), 'the relay is chosen and "On this computer" cannot be');
  assert((await phone.locator('#mindHowNote').innerText()) === REACH, 'and the sentence says why');
  assert(host.log.length === hostLog, 'and the host was never asked');
  await phoneCtx.close();
  ok('a phone: the entry opens the relay setup, "On this computer" is off with its sentence, nothing tried');

  // ---- the page on another origin than the one the host allows: exact-origin CORS, then the right origin ------------------------------------------------------------------------
  const other = `http://localhost:${PORT + Number(process.env.E2E_PORT_OFFSET || 0)}`;
  const strict = await startFakeHost({ origin: t.origin, encounterOf: 'enc:e2e-1' });
  const lenient = await startFakeHost({ origin: other, encounterOf: 'enc:e2e-1' });
  extras.push({ close: async () => { await strict.close(); await lenient.close(); } });
  const lp = await context.newPage(); extras.push(lp);
  await lp.goto(other + '/');
  await lp.waitForFunction(() => Boolean(window.plcShell), null, { timeout: 20000 });
  await openSetupFromPlus(lp);
  await fill({ ...CONFIG, address: strict.address }, lp);
  await lp.click('.app-dialog button:has-text("Check")');
  await lp.waitForFunction(() => /^No answer from the host at /.test(document.getElementById('mindCheckAlert').textContent), null, { timeout: 15000 });
  await fill({ address: lenient.address }, lp);
  await lp.click('.app-dialog button:has-text("Check")');
  await lp.waitForFunction(() => /The host answered\./.test(document.getElementById('mindCheckResult').textContent), null, { timeout: 15000 });
  await lp.click('.app-dialog button:has-text("Open the conversation")');
  await lp.waitForSelector('#mindScreen:not([hidden])');
  await waitStatus(S.available, lp);
  ok('another origin: a host that allows the exact origin is reached, one that allows another is not');
} finally {
  for (const p of extras) await p.close().catch(() => {});
  await host.close().catch(() => {});
  if (t.errors.length) console.log('page errors:', t.errors.join(' | '));
  await t.close();
}
