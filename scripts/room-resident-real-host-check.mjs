// OPTIONAL, not part of npm test (T2088, docs/ROOM-RESIDENT.md): the room resident adapter against a REAL Sonalon host and body (the installed T440 own-host release, or a checked source), a SCRIPTED
// provider (the body's speech reports), loopback HTTP, no network. Node legs: her words once, a replayed cause, an interrupted utterance, not admitted, the body gone, the host gone, the host started
// again on the same store. Browser leg (unless --no-browser): the direct private room with two named humans shows her public, attributed reply once to both.
//
//   node scripts/room-resident-real-host-check.mjs --sonalon <installed dir> [--sonalon-commit <sha>] [--no-browser] [--report <file>]
//
// The installed tree needs its own `npm ci --ignore-scripts` (root and contracts/fabric). Evidence kind in the report: checked-source/installed-release loopback with a scripted provider,
// NOT a natural reply, NOT hosted, NOT published-adapter. Exit 0 only when every check passed. Run the Node 22 binary; nice it on a loaded box.
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createInterface } from 'node:readline';
import { setTimeout as sleep } from 'node:timers/promises';
import { createResidentAgent, messageIdFor } from './room-resident/resident.mjs';
import { startResidentTurnEndpoint } from './room-resident/turn-endpoint.mjs';

const arg = (name, fallback = null) => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : fallback; };
const repo = path.resolve(arg('sonalon') ?? (() => { throw new Error('Pass --sonalon <installed dir or checked source>'); })());
const reportPath = arg('report');
const browser = !process.argv.includes('--no-browser');
const OFFSET = Number(process.env.E2E_PORT_OFFSET || 0);
const CARRIER_PORT = 18473 + OFFSET, MSG_PORT = 18474 + OFFSET;
const carrierDir = process.env.SONALON_CARRIER_DIR || path.join(repo, 'contracts/carrier/0.1.0-draft.1');
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const here = path.dirname(fileURLToPath(import.meta.url));
const RESIDENT = 'individual:room-1-resident', ENC = 'enc:plc:room-t2088', PARTICIPANT = 'p:plc:room-t2088';
const CAUSES = ['real-cause-1', 'real-cause-2'];
const [id1, id2] = CAUSES.map((c) => messageIdFor(c, ENC));
const reports = [
  { kind: 'speech-report', causes: [id1], units: [{ text: 'A cup,' }, { text: 'I think.' }], status: 'completed', delivered: 'A cup, I think.' },
  { kind: 'speech-report', causes: [id2], units: [{ text: 'The river is wide' }], status: 'interrupted', delivered: 'The river is wide and' },
];
const fixture = { resident: RESIDENT, encounter: ENC, admitted: [PARTICIPANT], limit: 2000, reports, draft: 'a draft she has not said' };
const dir = mkdtempSync(path.join(process.env.PLC_REAL_HOST_SCRATCH || tmpdir(), 'room-resident-real-'));
const cfgPath = path.join(dir, 'run-config.mjs');
writeFileSync(cfgPath, `import config from ${JSON.stringify(pathToFileURL(path.join(repo, 'tests/support/host-node-run-config.mjs')).href)};
export default async function () { const cfg = await config(); return { ...cfg, messageEndpoint: { ...cfg.messageEndpoint, port: ${MSG_PORT} } }; }\n`);

const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok: Boolean(ok), detail }); console.log(ok ? 'PASS' : 'FAIL', name, detail ? '(' + detail + ')' : ''); };
const children = new Set();
function launchChild(file, env) {
  const child = spawn(process.env.SONALON_NODE || process.execPath, [path.join(repo, file), ...(file.includes('main.mjs') ? [cfgPath] : [])], { cwd: repo,
    env: { PATH: '/usr/bin:/bin', HOME: dir, TMPDIR: dir, DIR: dir, SONALON_CARRIER_DIR: carrierDir, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const lines = [], errs = []; children.add(child);
  child.on('exit', () => children.delete(child));
  child.stderr.on('data', (d) => errs.push(String(d)));
  createInterface({ input: child.stdout }).on('line', (l) => { try { lines.push(JSON.parse(l)); } catch { /* not a milestone */ } });
  return { child, lines, errs, wait: async (ev, ms = 180000) => { const end = Date.now() + ms; while (Date.now() < end) { const f = lines.find((x) => x.ev === ev); if (f) return f; if (child.exitCode !== null) throw new Error(file + ' exited before ' + ev + ': ' + errs.join('').slice(0, 600)); await sleep(100); } throw new Error('timeout waiting for ' + ev); } };
}
const token = randomUUID();
async function startHost() {
  const h = launchChild('fabric/host-node/main.mjs', { CONTROL: path.join(dir, 'ctl.sock'), MODEL: 'script', PORT: String(CARRIER_PORT), TOKEN: token, MESSAGE_FIXTURE: JSON.stringify(fixture), MESSAGE_ORIGIN: 'http://127.0.0.1:1' });
  return { h, ready: await h.wait('ready') };
}
const startBody = (ready) => launchChild('tests/support/host-node-body-process.mjs', { TOKEN: token, URL: 'ws://127.0.0.1:' + ready.port + '/', ISSUER_KEY: ready.issuerKey, SPEECH_REPORTS: JSON.stringify(reports) });
const stop = async (c) => { if (c.child.exitCode === null) { c.child.kill('SIGKILL'); await new Promise((r) => c.child.once('exit', r)); } };
const publicWords = (h) => h.h.lines.filter((l) => l.ev === 'public' && l.type === 'utterance').length;
const config = (address, extra = {}) => ({ id: 'ada-resident', label: 'Ada', resident: { individualId: RESIDENT }, encounter: ENC, participant: { id: PARTICIPANT, name: 'Room' }, address, replyWaitMs: 60000, pollMs: 150, ...extra });

let host, body;
const header = { what: 'room resident adapter against a real Sonalon host and body, scripted provider, loopback', evidence: 'loopback, scripted provider: plumbing and attribution only; not a natural reply, not hosted, not published-adapter',
  plc: { adapterSha256: sha(path.join(here, 'room-resident/resident.mjs')) }, sonalon: { path: repo, commit: process.env.SONALON_COMMIT || arg('sonalon-commit'),
    source: (() => { try { return JSON.parse(readFileSync(path.join(repo, 'SOURCE.json'), 'utf8')); } catch { return null; } })(),
    messageEndpointSha256: sha(path.join(repo, 'fabric/host-node/message-endpoint.mjs')) }, node: process.version };
console.log('SOURCE: ' + JSON.stringify(header));
try {
  host = await startHost(); body = startBody(host.ready); await host.h.wait('started');
  const address = host.ready.messageEndpoint.replace(/\/message-handoff$/, '');
  const agent = createResidentAgent(config(address));
  const dump = async () => { const r = await fetch(address + '/message-handoff', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'status-query', messageId: id1 }) }); console.log('STATUS', (await r.text()).slice(0, 800)); console.log('HOSTLINES', JSON.stringify(host.h.lines.slice(-12)).slice(0, 1500), 'BODY', JSON.stringify(body.lines.slice(-6)).slice(0, 600), body.errs.join('').slice(0, 400)); };
  // 1. her words, once, from the configured resident
  const first = await agent.reply({ text: 'River: What is on the table?', cause: CAUSES[0] });
  check('her delivered words come back from the real host', first.text === 'A cup, I think.' && first.status === 'completed', JSON.stringify(first));
  if (!first.text && process.env.DEBUG_DUMP) await dump();
  const spoken = publicWords(host);
  const again = await agent.reply({ text: 'River: What is on the table?', cause: CAUSES[0] });
  await sleep(1500);
  check('the same cause again: the same one reply, the host says nothing more', again.text === first.text && again.occ.id === first.occ.id && publicWords(host) === spoken, 'utterances ' + spoken + ' -> ' + publicWords(host));
  const fresh = createResidentAgent(config(address));
  const recovered = await fresh.reply({ text: 'River: What is on the table?', cause: CAUSES[0], recovery: true });
  check('an adapter that remembers nothing recovers the original outcome by id (no new utterance)', recovered.text === first.text && publicWords(host) === spoken);
  fresh.close();
  // 2. interrupted
  const cut = await agent.reply({ text: 'River: Tell me about the river.', cause: CAUSES[1] });
  check('an interrupted utterance: the delivered words exactly, with the plain sentence', cut.text === 'The river is wide and' && cut.status === 'interrupted' && /was interrupted/.test(cut.mark ?? ''), JSON.stringify(cut));
  // 3. not admitted
  const stranger = createResidentAgent(config(address, { participant: { id: 'p:plc:not-admitted' } }));
  await stranger.reply({ text: 'x', cause: 'stranger-1' }).then(() => check('a participant the host does not admit is refused', false), (e) => check('a participant the host does not admit is refused', e.state === 'refused', e.state));
  stranger.close();
  // 4. no message with no report: silence is an outcome
  const quiet = createResidentAgent(config(address, { replyWaitMs: 2500 }));
  const silent = await quiet.reply({ text: 'River: Anything else?', cause: 'real-cause-quiet' });
  check('delivered, nothing spoken: silence, nothing made up', silent.state === 'silent', JSON.stringify(silent));
  quiet.close();
  // 5. the body gone, the host gone, the host back on the same store
  await stop(body);
  await new Promise((resolve) => setTimeout(resolve, 500));
  await agent.reply({ text: 'River: Hello?', cause: 'real-cause-bodyless' }).then(() => check('the body gone: not running', false), (e) => check('the body gone: said as not running or unconfirmed, never a reply', ['unavailable', 'unconfirmed'].includes(e.state), e.state));
  await stop(host.h);
  await agent.reply({ text: 'River: Hello?', cause: 'real-cause-hostless' }).then(() => check('the host gone: no answer', false), (e) => check('the host gone: no answer said as such', ['unreachable', 'unconfirmed'].includes(e.state), e.state));
  host = await startHost(); body = startBody(host.ready); await host.h.wait('started');
  check('restart: the same message address', host.ready.messageEndpoint === address + '/message-handoff', host.ready.messageEndpoint);
  const spokenBefore = publicWords(host);
  const afterRestart = await createResidentAgent(config(address)).reply({ text: 'River: What is on the table?', cause: CAUSES[0], recovery: true });
  check('restart: the host still answers the original outcome for the original id, nothing said again', afterRestart.text === 'A cup, I think.' && publicWords(host) === spokenBefore, JSON.stringify(afterRestart.text));
  agent.close();

  // 6. the room: two named humans, the real resident, one public attributed reply (direct private room)
  if (browser) {
    process.env.PLC_ROOM_TEST_PROFILES ||= '/media/Atelier/t2088-profiles';
    process.env.PLC_ROOM_TEST_SCRATCH ||= '/media/Atelier/t2088-scratch';
    const { sendRoomText, withPrivateRoomBrowser } = await import('../tests/helpers/private-room-browser.mjs');
    await stop(body); await stop(host.h);
    // a fresh host whose scripted utterance is for the first room turn: compute the cause the endpoint will derive (it hashes the turn's messages)
    const turnMessages = [{ role: 'user', content: 'River: Ada, what is on the table?' }];
    const roomCause = createHash('sha256').update(JSON.stringify(turnMessages)).digest('hex');
    const roomId = messageIdFor(roomCause, ENC);
    reports.unshift({ kind: 'speech-report', causes: [roomId], units: [{ text: 'A cup' }, { text: 'and a book.' }], status: 'completed', delivered: 'A cup and a book.' });
    fixture.reports = reports;   // the scripted provider starts from the first report on every start: the room's report goes first
    host = await startHost(); body = startBody(host.ready); await host.h.wait('started');
    const endpoint = await startResidentTurnEndpoint(config(address));
    try {
      await withPrivateRoomBrowser({ agents: [{ id: 'ada-resident', label: 'Ada', endpoint: endpoint.url, instructions: '' }] }, async ({ joinHuman }) => {
        const river = await joinHuman('River'), ash = await joinHuman('Ash');
        await sendRoomText(river.page, 'Ada, what is on the table?', 'ada-resident');
        const lines = [];
        for (const { page } of [river, ash]) {
          await page.locator('#events [data-speaker="ada-resident"]').getByText('A cup and a book.').waitFor({ timeout: 60000 });
          lines.push(await page.locator('#events [data-speaker="ada-resident"]').allInnerTexts());
        }
        await sleep(2000);
        const once = (await river.page.locator('#events [data-speaker="ada-resident"]').count()) === 1 && (await ash.page.locator('#events [data-speaker="ada-resident"]').count()) === 1;
        check('the room shows the real host resident\'s public reply once, attributed to Ada, to both named humans', once && lines[0][0] === lines[1][0] && lines[0][0] === 'Ada (agent)\nA cup and a book.', JSON.stringify(lines));
      });
    } finally { await endpoint.close(); }
  }
} catch (error) {
  check('the run completed', false, String(error?.stack || error).slice(0, 800));
} finally {
  for (const c of children) c.kill('SIGKILL');
  const ok = results.length > 0 && results.every((r) => r.ok);
  if (reportPath) writeFileSync(reportPath, JSON.stringify({ header, ok, results }, null, 2));
  rmSync(dir, { recursive: true, force: true });
  console.log(ok ? 'room-resident real host: all checks passed' : 'room-resident real host: FAILED');
  process.exit(ok ? 0 : 1);
}
