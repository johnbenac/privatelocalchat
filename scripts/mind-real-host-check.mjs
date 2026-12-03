// OPTIONAL, not part of npm test: the conversation with a mind (docs/MIND-CONVERSATION.md) against a REAL Sonalon host process, in a real browser, through the whole of T443's
// receiving clauses that a person can see: available, sent with five receipts and her one word, a replayed message id (deduplication), a participant the host does not admit
// (refusal), the body gone (unavailable), the host gone (unreachable, nothing written in her place), and the host started again on the same address and store (reconnect: nothing
// shown twice, the old message still known, a new message delivered).
//
//   node scripts/mind-real-host-check.mjs --sonalon <checkout> [--sonalon-commit <sha>] [--case baseline|F03|F08] [--carrier <dir>] [--report <file>]
//
// For an installed release, pass its --release-archive and --release-manifest, plus the published --release-sha256 and --release-manifest-sha256.
// Both modes use the scripted provider and loopback. The report records the exact installation or checked source, carrier and fixture hashes.
// Exit 0 only when every check in the selected scenario passed.
// The checkout needs its own node_modules at contracts/fabric (ajv) and the carrier needs `ws` next to it (SONALON_CARRIER_DIR, default as Sonalon's carrier-load.mjs).
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseRecords } from '../chat/channel/http-transport.mjs';
import { createInterface } from 'node:readline';
import { randomUUID, createHash } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { launch } from '../tests/e2e/harness.mjs';
import { newProfileDir } from '../tests/e2e/profile-root.mjs';

const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const checkout = arg('sonalon');
if (!checkout) throw new Error('Pass --sonalon <checkout> for the exact Sonalon source to check');
const repo = path.resolve(checkout);
const manifestPath = arg('release-manifest');
const carrierDir = path.resolve(arg('carrier', manifestPath
  ? path.join(repo, 'contracts/carrier/0.1.0-draft.1')
  : process.env.SONALON_CARRIER_DIR || '/cosmoshot/platform/contracts/carrier/0.1.0-draft.1'));
const reportPath = arg('report', null);
const OFFSET = Number(process.env.E2E_PORT_OFFSET || 0);   // the browser harness moves its server by this
const PORT = 18462 + OFFSET, CARRIER_PORT = 18463 + OFFSET, MSG_PORT = 18464 + OFFSET;
const origin = `http://127.0.0.1:${PORT}`;
const scenario = arg('case', 'baseline');
const contractFiles = { F03: 'F03-uncertain-then-resolved.json', F08: 'F08-reply.json' };
if (scenario !== 'baseline' && !Object.hasOwn(contractFiles, scenario)) throw new Error('Unknown scenario: ' + scenario);
const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, ...a], { encoding: 'utf8' }).trim();
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
let release;
if (manifestPath) {
  const archive = arg('release-archive');
  const expected = arg('release-sha256');
  const manifestPin = arg('release-manifest-sha256');
  if (!manifestPin || sha(manifestPath) !== manifestPin) throw new Error('Pin the exact published manifest with --release-manifest-sha256');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  if (!archive || !expected || sha(archive) !== expected || manifest.archive_sha256 !== expected) {
    throw new Error('Release archive must match the pinned --release-sha256');
  }
  const listed = new Set();
  for (const file of manifest.files) {
    if (!file.path || path.isAbsolute(file.path) || file.path.split('/').includes('..') || listed.has(file.path)) {
      throw new Error('Invalid manifest filename');
    }
    const bytes = readFileSync(path.join(repo, file.path));
    if (bytes.length !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
      throw new Error('Installed file differs from its release manifest: ' + file.path);
    }
    listed.add(file.path);
  }
  if (!listed.has('SOURCE.json') || carrierDir !== path.join(repo, 'contracts/carrier/0.1.0-draft.1')) {
    throw new Error('Use the installed release source and bundled carrier');
  }
  const source = JSON.parse(readFileSync(path.join(repo, 'SOURCE.json'), 'utf8'));
  release = { package: source.package, version: source.version, sourceCommit: source.source.commit,
    archiveSha256: expected, manifestSha256: sha(manifestPath), carrierRevision: source.carrier.platformRevision };
}
const sonalonCommit = release?.sourceCommit ?? git(repo, 'rev-parse', 'HEAD');
const expectedCommit = arg('sonalon-commit');
if (expectedCommit && sonalonCommit !== expectedCommit) throw new Error('Sonalon source is at ' + sonalonCommit + ', expected ' + expectedCommit);
if (!release && git(repo, 'status', '--porcelain', '--untracked-files=no')) throw new Error('Sonalon checkout has modified tracked files');
const contractPath = scenario === 'baseline' ? null : path.join(repo, 'docs/contracts/message-handoff/fixtures', contractFiles[scenario]);
const contract = contractPath ? JSON.parse(readFileSync(contractPath, 'utf8')) : null;
const messages = contract?.steps.filter((step) => step.message?.kind === 'message').map((step) => step.message) ?? [];
const reports = contract?.steps.filter((step) => step.host?.kind === 'speech-report').map((step) => step.host) ?? [];
const fixture = contract ? {
  ...contract.initial, encounter: messages[0].encounter, reports,
  draft: contract.steps.find((step) => step.host?.kind === 'composing')?.host.text,
} : { resident: 'individual:room-1-resident', encounter: 'enc:plc:real-1', admitted: ['p:plc:tester-1'], limit: 2000 };
const runConfigSource = path.join(repo, 'tests/support/host-node-run-config.mjs');
const dir = mkdtempSync(path.join(process.env.PLC_REAL_HOST_SCRATCH || tmpdir(), 'mind-real-host-'));
const cfgPath = path.join(dir, 'run-config.mjs');
// Keep the restart check on one endpoint port while using Sonalon's checked-in fixture configuration.
writeFileSync(cfgPath, `import config from ${JSON.stringify(pathToFileURL(runConfigSource).href)};
export default async function () {
  const cfg = await config();
  return { ...cfg, messageEndpoint: { ...cfg.messageEndpoint, port: ${MSG_PORT} } };
}
`);

const results = [], notes = [];
const note = (m) => { notes.push(m); console.log(m); };
const pass = (name, detail = '') => { results.push({ name, ok: true, detail }); console.log('PASS', name, detail ? '(' + detail + ')' : ''); };
const fail = (name, detail) => { results.push({ name, ok: false, detail }); console.log('FAIL', name, detail); };
const check = (name, cond, detail = '') => (cond ? pass(name, detail) : fail(name, detail));

const children = new Set();
function launchChild(file, args, env) {
  const child = spawn(process.env.SONALON_NODE || process.execPath, [path.join(repo, file), ...args], { cwd: repo, env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, DIR: dir, ...(carrierDir ? { SONALON_CARRIER_DIR: carrierDir } : {}), ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [], errs = []; children.add(child);
  child.on('exit', () => children.delete(child));
  child.stderr.on('data', (d) => errs.push(String(d)));
  createInterface({ input: child.stdout }).on('line', (l) => { try { lines.push(JSON.parse(l)); } catch { /* not a milestone */ } });
  return { child, lines, errs, wait: async (ev, ms = 25000) => { const end = Date.now() + ms; while (Date.now() < end) { const f = lines.find((x) => x.ev === ev); if (f) return f; if (child.exitCode !== null) throw new Error(file + ' exited before ' + ev + ': ' + errs.join('').slice(0, 600)); await sleep(100); } throw new Error('timeout waiting for ' + ev + ' from ' + file); } };
}
const token = randomUUID();
async function startHost() {
  const h = launchChild('fabric/host-node/main.mjs', [cfgPath], { CONTROL: path.join(dir, 'ctl.sock'), MODEL: 'script', PORT: String(CARRIER_PORT), TOKEN: token, MESSAGE_FIXTURE: JSON.stringify(fixture), MESSAGE_ORIGIN: origin });
  const ready = await h.wait('ready');
  return { h, ready };
}
async function startBody(ready) {
  const b = launchChild('tests/support/host-node-body-process.mjs', [], { TOKEN: token, URL: 'ws://127.0.0.1:' + ready.port + '/', ISSUER_KEY: ready.issuerKey, SPEECH_REPORTS: JSON.stringify(reports) });
  return b;
}
const stop = async (c, signal = 'SIGKILL') => { if (c.child.exitCode === null) { c.child.kill(signal); await new Promise((r) => c.child.once('exit', r)); } };

const header = {
  what: release
    ? 'PLC conversation screen against the installed Sonalon own-host release, scripted provider and loopback HTTP'
    : 'PLC conversation screen against checked Sonalon source, scripted provider and loopback HTTP',
  ...(release ? { release } : {}),
  plc: { commit: git(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), 'rev-parse', 'HEAD'),
    runnerSha256: sha(fileURLToPath(import.meta.url)),
  },
  scenario,
  sonalon: { path: repo, commit: sonalonCommit, runConfigSha256: sha(runConfigSource),
    messageEndpointSha256: sha(path.join(repo, 'fabric/host-node/message-endpoint.mjs')),
    ...(contractPath ? { contractFixtureSha256: sha(contractPath) } : {}),
  },
  carrier: { dir: carrierDir, files: Object.fromEntries(['carrier.mjs', 'client.mjs', 'server.mjs'].map((file) => [file, sha(path.join(carrierDir, file))])) },
  node: process.version,
  browserEngine: process.env.PLC_E2E_ENGINE || 'chromium',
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
async function checkBaseline(page, posts) {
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
  const errorsBeforeOutage = t.errors.length;
  await stop(host.h);
  await page.click('#mindStatus button:has-text("Try again")').catch(() => {});
  await page.waitForFunction(() => /^No answer from the host at /.test([...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('')), null, { timeout: 70000 }).catch(() => {});
  const noAnswer = await statusText(page);
  check('host gone: "No answer from the host", never "failed"', /^No answer from the host at /.test(noAnswer) && !/failed/i.test(noAnswer), noAnswer.slice(0, 140));
  check('host gone: the composer stays off and no word of hers appears', await page.locator('#mindInput').isDisabled() && (await threadMind(page)).messages.length === before);
  if (header.browserEngine === 'webkit') {
    const endpointWithoutScheme = endpointUrl.replace(/^http:\/\//, '');
    const expectedOutageErrors = new Set([
      'Could not connect to 127.0.0.1: Connection refused',
      `/${endpointWithoutScheme} due to access control checks.`
    ]);
    const unexpected = t.errors.slice(errorsBeforeOutage).filter(error => !expectedOutageErrors.has(error));
    t.errors.splice(errorsBeforeOutage, Infinity, ...unexpected);
  }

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

  await checkRefusal(page);
}

async function checkRefusal(page) {
  await page.click('#mindConnection');
  await page.waitForSelector('#mind-setup-participant', { timeout: 15000 });
  await page.fill('#mind-setup-participant', 'p:plc:stranger');
  await page.click('.app-dialog button:has-text("Save")');
  await waitStatus(page, /^Connected to /, 40000).catch(() => {});
  await page.fill('#mindInput', 'Let me in'); await page.click('#mindSend');
  await page.waitForFunction(() => /does not know this participant id/.test([...document.querySelectorAll('#mindStatus .mind-live-text')].map((n) => n.textContent).join('')), null, { timeout: 40000 }).catch(() => {});
  const refusedStatus = await statusText(page);
  check('refusal is announced as an alert', /does not know this participant id/.test(await page.locator('#mindStatusAssertive[role=alert]').innerText()));
  check('not admitted: the host refuses an unknown participant and the screen says so', /does not know this participant id/.test(refusedStatus), refusedStatus.slice(0, 140));
  check('not admitted: composer off, the message marked refused, nothing said in her place', await page.locator('#mindInput').isDisabled() && await page.locator('#mindLog .mind-msg.person[data-marker="refused"]').count() >= 1);
}

async function sendWords(page, words) {
  await page.fill('#mindInput', words);
  await page.click('#mindSend');
}

async function checkUncertain(page) {
  let canCheck = false;
  await page.exposeFunction('releaseF03Status', () => { canCheck = true; });
  const hasDelivery = (records, id) => ['accepted', 'delivered'].every((state) => records.some((record) =>
    record.kind === 'receipt' && record.messageId === id && record.state === state));

  for (const [index, { words }] of messages.entries()) {
    const recorded = index === 0;
    const attempts = [];
    let droppedReceipts = [];
    let hiddenId = null;
    canCheck = false;

    // Lose one original POST response after delivery, and discard the other POST before delivery.
    // Hold automatic status answers until the screen exposes Check status.
    const loseResponse = async (route) => {
      const request = route.request();
      const frame = request.method() === 'POST' ? request.postDataJSON() : null;
      if (frame?.kind === 'message' && frame.words === words) {
        attempts.push(frame);
        if (attempts.length === 1) {
          hiddenId = frame.id;
          if (recorded) droppedReceipts = parseRecords(await (await route.fetch()).text());
          return route.abort();
        }
      }
      if (frame?.kind === 'status-query' && frame.messageId === hiddenId && !canCheck) return route.abort();
      return route.continue();
    };
    await page.route(endpointUrl, loseResponse);
    try {
      await sendWords(page, words);
      const row = page.locator('#mindLog .mind-msg.person').filter({ hasText: words });
      const action = row.getByRole('button', { name: 'Check status' });
      await action.waitFor();
      if (recorded) check('F03: the host accepted and delivered before its answer was dropped',
        hasDelivery(droppedReceipts, hiddenId), hiddenId);
      check('F03: PLC shows an unknown outcome for the ' + (recorded ? 'recorded' : 'unrecorded') + ' message',
        await row.getAttribute('data-marker') === 'unknown');

      // Release the loss at the visible click so automatic queries cannot settle it beforehand.
      await action.evaluate((button) => button.addEventListener('click', () => window.releaseF03Status(), { capture: true, once: true }));
      const response = page.waitForResponse((reply) => {
        if (reply.url() !== endpointUrl || reply.request().method() !== 'POST') return false;
        const request = reply.request().postDataJSON();
        return request.kind === 'status-query' && request.messageId === hiddenId;
      });
      await action.click();
      const records = parseRecords(await (await response).text());
      const outcome = records.find((record) => record.kind === 'status' && record.messageId === hiddenId);
      check('F03: Check status retrieved the real host’s ' + (recorded ? 'original accepted and delivered states' : 'unrecorded status'),
        outcome?.known === recorded && (recorded
          ? ['accepted', 'delivered'].every((state) => outcome.states.includes(state))
          : outcome.states.length === 0), hiddenId);
      const resend = row.getByRole('button', { name: 'Send again' });
      if (!recorded) {
        check('F03: confirmed absence gives an accessible explicit resend', await resend.isVisible());
        await resend.click();
      } else {
        check('F03: a known original has no resend action', await resend.count() === 0);
      }
      await row.locator('.mind-meter i[data-on="1"]').nth(1).waitFor({ state: 'attached' });
      check('F03: ' + (recorded ? 'one accepted send and one local record' : 'resend uses the unchanged frame and creates one local record'),
        attempts.length === (recorded ? 1 : 2) && (recorded || JSON.stringify(attempts[0]) === JSON.stringify(attempts[1])) &&
        (await threadMind(page)).messages.filter((message) => message.id === hiddenId).length === 1, 'send attempts: ' + attempts.length);
    } finally {
      await page.unroute(endpointUrl, loseResponse);
    }
  }
}

async function checkInterruption(page) {
  const completed = reports.find((report) => report.status === 'completed');
  const interrupted = reports.find((report) => report.status === 'interrupted');
  await sendWords(page, messages[0].words);
  const reply = (words) => page.locator('#mindLog .mind-msg.mind').filter({ hasText: words });
  const completeRow = reply(completed.delivered);
  await completeRow.waitFor();
  check('F08: the first reply was delivered whole without an interruption mark',
    await completeRow.locator('.mind-text').innerText() === completed.delivered &&
    await completeRow.getAttribute('data-marker') !== 'interrupted');
  await sendWords(page, messages[1].words);
  const row = reply(interrupted.delivered);
  await row.waitFor();
  check('F08: the real host’s interrupted reply is shown once with exactly its delivered words',
    await row.count() === 1 && await row.getAttribute('data-marker') === 'interrupted' &&
    await row.locator('.mind-text').innerText() === interrupted.delivered &&
    /was interrupted/.test(await row.locator('.mind-marker').innerText()), interrupted.delivered);
  const announced = page.locator('#mindAnnounce[role=status][aria-live=polite]');
  await announced.filter({ hasText: /replied, and was interrupted/ }).waitFor({ state: 'attached' });
  check('F08: the interrupted reply uses the polite status announcer',
    /replied, and was interrupted/.test(await announced.innerText()));
  const matching = (await threadMind(page)).messages.filter((message) => message.role === 'assistant' && message.content === interrupted.delivered);
  check('F08: the interrupted ending and a single occurrence were stored',
    matching.length === 1 && matching[0].mind?.status === 'interrupted' && Boolean(matching[0].mind?.occ));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('#mindScreen:not([hidden])').waitFor();
  await row.waitFor();
  check('F08: reload keeps the delivered words and the interruption mark once',
    await row.count() === 1 && await row.getAttribute('data-marker') === 'interrupted' &&
    await row.locator('.mind-text').innerText() === interrupted.delivered);
}

let failedHard = null;
try {
  host = await startHost();
  endpointUrl = host.ready.messageEndpoint;
  note('host ready: ' + new URL(endpointUrl).origin + new URL(endpointUrl).pathname);
  body = await startBody(host.ready);
  await host.h.wait('started');
  t = await launch({ port: PORT - OFFSET, profileDir: newProfileDir('mind-real-host-' + scenario) });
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

  if (scenario === 'F03') {
    await checkUncertain(page);
    await checkRefusal(page);
  }
  else if (scenario === 'F08') await checkInterruption(page);
  else await checkBaseline(page, posts);
  // Headless WebKit logs an error when it ignores this viewport hint.
  const pageErrors = header.browserEngine === 'webkit'
    ? t.errors.filter(error => error !== 'Viewport argument key "interactive-widget" not recognized and ignored.')
    : t.errors;
  check('no page errors during the run', pageErrors.length === 0, pageErrors.join(' | ').slice(0, 300));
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
