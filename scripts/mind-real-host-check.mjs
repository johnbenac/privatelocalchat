// OPTIONAL, not part of npm test: the conversation with a mind (docs/MIND-CONVERSATION.md) against a REAL Sonalon host process, in a real browser, through the whole of T443's
// receiving clauses that a person can see: available, sent with five receipts and her one word, a replayed message id (deduplication), a participant the host does not admit
// (refusal), the body gone (unavailable), the host gone (unreachable, nothing written in her place), and the host started again on the same address and store (reconnect: nothing
// shown twice, the old message still known, a new message delivered).
//
//   node scripts/mind-real-host-check.mjs --sonalon <checkout> [--carrier <dir>] [--report <file>]
//
// WHAT IT IS: a CHECKED SOURCE of Sonalon (a checkout of its repository at the commit the report names), a scripted provider (no model, no network), the carrier of the platform
// repository loaded by path. WHAT IT IS NOT: the published adapter (T440 is not started), a real model, a second computer, https, a phone, or a relay. The report says so in its own
// header and records the commits and hashes, so a reader can tell the checked source from a published revision. Exit 0 only when every scenario passed.
// The checkout needs its own node_modules at contracts/fabric (ajv) and the carrier needs `ws` next to it (SONALON_CARRIER_DIR, default as Sonalon's carrier-load.mjs).
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch } from '../tests/e2e/harness.mjs';

const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const repo = path.resolve(arg('sonalon', '/var/lib/cosmoshot/stt-exec/t952/sonalon'));
const carrierDir = arg('carrier', process.env.SONALON_CARRIER_DIR || '');
const reportPath = arg('report', null);
const OFFSET = Number(process.env.E2E_PORT_OFFSET || 0);   // the browser harness moves its server by this
const PORT = 18462 + OFFSET, CARRIER_PORT = 18463 + OFFSET, MSG_PORT = 18464 + OFFSET;
const origin = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'mind-real-host-'));
const fixture = { resident: 'individual:room-1-resident', encounter: 'enc:plc:real-1', admitted: ['p:plc:tester-1'], limit: 2000 };
const url = (p) => 'file://' + path.join(repo, p);
const git = (cwd, ...a) => { try { return execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).trim(); } catch { return null; } };
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const runConfigSource = path.join(repo, 'tests/support/host-node-run-config.mjs');
let cfg = readFileSync(runConfigSource, 'utf8')
  .replace('"../../fabric/tests/integration/rig.mjs"', JSON.stringify(url('fabric/tests/integration/rig.mjs')))
  .replace('"./test-scenes.mjs"', JSON.stringify(url('tests/support/test-scenes.mjs')))
  .replace('"../../fabric/mind/provider/mock.mjs"', JSON.stringify(url('fabric/mind/provider/mock.mjs')))
  .replace('"../../fabric/mind/provider/openai-compatible.mjs"', JSON.stringify(url('fabric/mind/provider/openai-compatible.mjs')))
  .replace('origin: "https://plc.example"', 'origin: ' + JSON.stringify(origin) + ', port: ' + MSG_PORT);
const cfgPath = path.join(dir, 'run-config.mjs'); writeFileSync(cfgPath, cfg);

const results = [], notes = [];
const note = (m) => { notes.push(m); console.log(m); };
const pass = (name, detail = '') => { results.push({ name, ok: true, detail }); console.log('PASS', name, detail ? '(' + detail + ')' : ''); };
const fail = (name, detail) => { results.push({ name, ok: false, detail }); console.log('FAIL', name, detail); };
const check = (name, cond, detail = '') => (cond ? pass(name, detail) : fail(name, detail));

const children = new Set();
function launchChild(file, args, env) {
  const child = spawn(process.execPath, [path.join(repo, file), ...args], { cwd: repo, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, DIR: dir, ...(carrierDir ? { SONALON_CARRIER_DIR: carrierDir } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [], errs = []; children.add(child);
  child.on('exit', () => children.delete(child));
  child.stderr.on('data', (d) => errs.push(String(d)));
  createInterface({ input: child.stdout }).on('line', (l) => { try { lines.push(JSON.parse(l)); } catch { /* not a milestone */ } });
  return { child, lines, errs, wait: async (ev, ms = 25000) => { const end = Date.now() + ms; while (Date.now() < end) { const f = lines.find((x) => x.ev === ev); if (f) return f; if (child.exitCode !== null) throw new Error(file + ' exited before ' + ev + ': ' + errs.join('').slice(0, 600)); await sleep(100); } throw new Error('timeout waiting for ' + ev + ' from ' + file); } };
}
const token = randomUUID();
async function startHost() {
  const h = launchChild('fabric/host-node/main.mjs', [cfgPath], { CONTROL: path.join(dir, 'ctl.sock'), MODEL: 'script', PORT: String(CARRIER_PORT), TOKEN: token, MESSAGE_FIXTURE: JSON.stringify(fixture) });
  const ready = await h.wait('ready');
  return { h, ready };
}
async function startBody(ready) {
  const b = launchChild('tests/support/host-node-body-process.mjs', [], { TOKEN: token, URL: 'ws://127.0.0.1:' + ready.port + '/', ISSUER_KEY: ready.lookup.key, SPEECH_REPORTS: '[]' });
  return b;
}
const stop = async (c, signal = 'SIGKILL') => { if (c.child.exitCode === null) { c.child.kill(signal); await new Promise((r) => c.child.once('exit', r)); } };

const header = {
  what: 'the PLC conversation screen against a CHECKED SOURCE of the Sonalon host (real host and body processes, scripted provider, loopback, no network): NOT the published adapter (T440 not started), not a real model, not a second computer',
  plc: { commit: git(path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'), 'rev-parse', 'HEAD') },
  sonalon: { path: repo, commit: arg('sonalon-commit', git(repo, 'rev-parse', 'HEAD')), runConfigSha256: sha(runConfigSource), messageEndpointSha256: sha(path.join(repo, 'fabric/host-node/message-endpoint.mjs')) },
  carrier: { dir: carrierDir || '(default)' },
  node: process.version,
};
note('SOURCE: ' + JSON.stringify(header));

let t, host, body, endpointUrl;
const statusText = (page) => page.evaluate(() => [...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('').trim());
const waitStatus = (page, re, ms = 40000) => page.waitForFunction((src) => new RegExp(src).test([...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('').trim()), re.source, { timeout: ms });
const lane = (page, cls) => page.locator(`#mindLog .mind-msg.${cls} .mind-text`).allInnerTexts();
const threadMind = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('chatThreads') || '[]').find((x) => x.mind));
const publicWords = () => host.h.lines.filter((l) => l.ev === 'public' && l.type === 'utterance').length;
async function postRaw(bodyText) {
  const r = await fetch(endpointUrl, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: bodyText });
  return (await r.text()).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
let failedHard = null;
try {
  host = await startHost();
  endpointUrl = host.ready.messageEndpoint;
  note('host ready: ' + new URL(endpointUrl).origin + new URL(endpointUrl).pathname);
  body = await startBody(host.ready);
  await host.h.wait('started');
  t = await launch({ port: PORT - OFFSET });
  const { page } = t;
  const posts = [];
  page.on('request', (r) => { if (r.url() === endpointUrl && r.method() === 'POST') posts.push(r.postData() || ''); });

  // ---- set up and open the conversation as a person does -------------------------------------------------------------------------------------------------------------------------
  await page.click('#shellPlus');
  await page.locator('.shell-pop-row', { hasText: 'Talk with a mind on this computer' }).click();
  const endpoint = new URL(endpointUrl);
  const setup = { name: 'Real host', address: endpoint.origin, resident: fixture.resident, encounter: fixture.encounter, participant: fixture.admitted[0], timeoutSeconds: 8 };
  for (const [k, v] of Object.entries(setup)) await page.fill('#mind-setup-' + k, String(v));
  await page.click('.app-dialog button:has-text("Check")');
  await page.waitForFunction(() => /answered|No answer|not running|does not know|refused|not a web/.test((document.getElementById('mindCheckResult')?.textContent || '') + (document.getElementById('mindCheckAlert')?.textContent || '')), null, { timeout: 25000 });
  const checkSaid = await page.evaluate(() => (document.getElementById('mindCheckResult')?.textContent || '') + (document.getElementById('mindCheckAlert')?.textContent || ''));
  check('Check: the real host answered', /answered/.test(checkSaid), checkSaid.trim().slice(0, 120));
  await page.click('.app-dialog button:has-text("Open the conversation")');
  await page.waitForSelector('#mindScreen:not([hidden])');
  await waitStatus(page, /^Connected to /);
  check('available: connected, composer on', !(await page.locator('#mindInput').isDisabled()), await statusText(page));

  // ---- a message: five receipts, her word once ------------------------------------------------------------------------------------------------------------------------------------
  await page.fill('#mindInput', 'Hello, can you hear me?'); await page.click('#mindSend');
  await page.waitForFunction(() => document.querySelectorAll('#mindLog .mind-msg.person .mind-meter i[data-on="1"]').length === 5, null, { timeout: 40000 }).catch(() => {});
  const stages = await page.locator('#mindLog .mind-msg.person .mind-meter i[data-on="1"]').count();
  check('receipts: at least accepted, delivered and exposed on a real host (the scripted resident never reaches interpreted or saved: honest 3 of 5), none called failed', stages >= 3 && !/failed/i.test(await page.locator('#mindLog .mind-msg.person').first().innerText()), stages + ' of 5');
  await page.waitForSelector('#mindLog .mind-msg.mind, #mindLog .mind-msg.unasked', { timeout: 40000 }).catch(() => {});
  const words1 = [...await lane(page, 'mind'), ...await lane(page, 'unasked')];
  check('her word: exactly one, the host\'s own words', words1.length === 1, JSON.stringify(words1));
  const messagePosts = () => posts.filter((x) => { try { return JSON.parse(x).kind === 'message'; } catch { return false; } });
  const firstPost = messagePosts()[0] ? JSON.parse(messagePosts()[0]) : null;
  const sentId = firstPost?.id;
  check('the message carries one id and the participant and the audience of the connection', Boolean(sentId) && firstPost?.from?.participant?.id === fixture.admitted[0], sentId);
  const spoken0 = publicWords();

  // ---- deduplication: the same id again returns the original outcome and nothing more is said ---------------------------------------------------------------------------------------
  const replay = await postRaw(messagePosts()[0]);
  const accepted = replay.filter((r) => r.kind === 'receipt' && r.state === 'accepted').length;
  check('replayed id: the host returns the original receipts (one accepted, none refused)', accepted === 1 && !replay.some((r) => r.kind === 'refusal') && replay.every((r) => r.messageId === sentId || r.kind === 'reply'), replay.map((r) => r.kind + ':' + (r.state || r.class || '')).join(','));
  await sleep(2500);
  check('replayed id: no second word is said and none appears on the screen', publicWords() === spoken0 && ([...await lane(page, 'mind'), ...await lane(page, 'unasked')]).length === 1, 'host utterances ' + spoken0 + ' -> ' + publicWords());

  // ---- a changed text under the same id is refused (id reused with different content) ----------------------------------------------------------------------------------------------
  const tampered = JSON.parse(messagePosts()[0]); tampered.words = tampered.words + ' (changed)';
  const refusedTamper = await postRaw(JSON.stringify(tampered));
  check('same id with other words is refused, not delivered', refusedTamper.some((r) => r.kind === 'refusal'), refusedTamper.map((r) => r.kind + ':' + (r.class || '')).join(','));

  // ---- the body goes away: the resident is not running, nothing can be sent, nobody answers in her place ------------------------------------------------------------------------------
  const before = (await threadMind(page)).messages.length;
  await stop(body);
  await page.click('#mindStatus button:has-text("Try again")').catch(() => {});
  await page.waitForFunction(() => /not running|No answer|tab is closed/.test([...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('')), null, { timeout: 60000 }).catch(() => {});
  const goneStatus = await statusText(page);
  check('body gone: the status says she is not running (or no answer), not "connected"', /not running|No answer|tab is closed/.test(goneStatus) && !/^Connected to/.test(goneStatus), goneStatus.slice(0, 120));
  check('body gone: the composer is off', await page.locator('#mindInput').isDisabled());
  const afterGone = (await threadMind(page)).messages.length;
  check('body gone: nothing was written in her place', afterGone === before, before + ' -> ' + afterGone);

  // ---- the host goes away: no answer at all ---------------------------------------------------------------------------------------------------------------------------------------------
  await stop(host.h);
  await page.click('#mindStatus button:has-text("Try again")').catch(() => {});
  await page.waitForFunction(() => /^No answer from the host at /.test([...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('')), null, { timeout: 70000 }).catch(() => {});
  const noAnswer = await statusText(page);
  check('host gone: "No answer from the host", never "failed"', /^No answer from the host at /.test(noAnswer) && !/failed/i.test(noAnswer), noAnswer.slice(0, 140));
  check('host gone: the composer stays off and no word of hers appears', await page.locator('#mindInput').isDisabled() && (await threadMind(page)).messages.length === before);

  // ---- reconnect: the host started again on the same address and store -------------------------------------------------------------------------------------------------------------
  host = await startHost();
  check('restart: the same message address', host.ready.messageEndpoint === endpointUrl, host.ready.messageEndpoint);
  body = await startBody(host.ready);
  await host.h.wait('started');
  await page.click('#mindStatus button:has-text("Try again")').catch(() => {});
  await waitStatus(page, /^Connected to /, 60000).catch(() => {});
  const back = await statusText(page);
  check('reconnect: connected again without changing the connection', /^Connected to /.test(back), back);
  const replay2 = await postRaw(messagePosts()[0]);
  const states2 = replay2.filter((r) => r.kind === 'receipt').map((r) => r.state);
  check('reconnect: the host still knows the old message by its id (stored, not re-delivered)', states2.includes('accepted') && states2.includes('delivered') && !replay2.some((r) => r.kind === 'refusal'), states2.join(','));
  await sleep(3000);
  const words2 = [...await lane(page, 'mind'), ...await lane(page, 'unasked')];
  check('reconnect: her earlier word is shown once, nothing was re-shown', words2.length === 1, JSON.stringify(words2));
  const stored = (await threadMind(page)).messages.filter((m) => m.role === 'assistant' && m.mind?.occ).length;
  check('reconnect: her word is stored once', stored === 1, 'stored occurrences ' + stored);
  await page.fill('#mindInput', 'Are you still there?'); await page.click('#mindSend');
  await page.waitForFunction(() => document.querySelectorAll('#mindLog .mind-msg.person').length === 2, null, { timeout: 20000 }).catch(() => {});
  await page.waitForFunction(() => [...document.querySelectorAll('#mindLog .mind-msg.person')].pop()?.querySelectorAll('.mind-meter i[data-on="1"]').length >= 2, null, { timeout: 40000 }).catch(() => {});
  const newStages = await page.locator('#mindLog .mind-msg.person').last().locator('.mind-meter i[data-on="1"]').count();
  check('reconnect: a new message is accepted and delivered by the restarted host', newStages >= 2, newStages + ' stages');

  // ---- not admitted: the participant the host does not know -----------------------------------------------------------------------------------------------------------------------------
  await page.click('#mindConnection');
  await page.waitForSelector('#mind-setup-participant', { timeout: 15000 });
  await page.fill('#mind-setup-participant', 'p:plc:stranger');
  await page.click('.app-dialog button:has-text("Save")');
  await waitStatus(page, /^Connected to /, 40000).catch(() => {});
  await page.fill('#mindInput', 'Let me in'); await page.click('#mindSend');
  await page.waitForFunction(() => /does not know this participant id/.test([...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('')), null, { timeout: 40000 }).catch(() => {});
  const refusedStatus = await statusText(page);
  check('not admitted: the host refuses an unknown participant and the screen says so', /does not know this participant id/.test(refusedStatus), refusedStatus.slice(0, 140));
  check('not admitted: composer off, the message marked refused, nothing said in her place', await page.locator('#mindInput').isDisabled() && await page.locator('#mindLog .mind-msg.person[data-marker="refused"]').count() >= 1);
  // TODO (T1650, needs Sonalon; NOT done, nothing below is claimed): two cases cannot be run against the REAL host process yet.
  //   (1) an INTERRUPTED reply: Sonalon must supply a scripted provider/body setup that makes the real host produce an utterance reported with status "interrupted" (the contract fixture F08 has it as data;
  //       no real-host fixture exists: Sonalon card T440, not started). Then check that the screen shows the delivered words exactly, marks the reply interrupted and stores the ending.
  //   (2) an answer DROPPED AFTER ACCEPTING: Sonalon must supply a test double outside the product (the host takes an injected adapterFactory and carrier: a wrapper that accepts the message and closes the link
  //       before the reply). Then check that the message is shown as unknown, Check status finds it known, and Send again repeats the SAME id once with her answer shown once.
  //   Until then both are covered only by the SCRIPTED fake host (tests/e2e/mind-conversation.e2e.mjs, tests/mind-reply-ending.test.mjs).
  check('no page errors during the run', t.errors.length === 0, t.errors.join(' | ').slice(0, 300));
} catch (error) { failedHard = error; fail('the run itself', error.message); }
finally {
  await t?.close().catch(() => {});
  for (const c of children) if (c.exitCode === null) c.kill('SIGTERM');
  await sleep(1500); for (const c of children) if (c.exitCode === null) c.kill('SIGKILL');
  const ok = results.length > 0 && results.every((r) => r.ok) && !failedHard;
  const report = { ...header, finishedAt: new Date().toISOString(), allPassed: ok, results, notes };
  if (reportPath) writeFileSync(reportPath, JSON.stringify(report, null, 2));
  console.log(ok ? 'REAL-HOST CHECK: ALL ' + results.length + ' PASS' : 'REAL-HOST CHECK: FAILED (' + results.filter((r) => !r.ok).map((r) => r.name).join('; ') + ')');
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* temp */ }
  process.exit(ok ? 0 : 1);
}
