// T3426: the hosted copy (chat/recovery/hosted-copy.mjs) against Platform's own module and a real library service on this machine, in a real browser. Each device is a browser profile of its own;
// the page has another origin than the service. A small relay between them records every byte and can hold a request, so that a page is closed at an exact moment. Synthetic chats only.
//
// OPT-IN: it does nothing unless PLC_PLATFORM_FOUNDATION names a copy of Platform's `foundation` folder that has private-archive/hosted-browser.mjs (CI never sets it):
//   PLC_PLATFORM_FOUNDATION=<.../foundation> PLC_HOSTED_SCRATCH=<a new folder on a disk> [PLC_HOSTED_ROUNDS=20] [PLC_HOSTED_ONLY=<part of a name>] node tests/e2e/hosted-copy.e2e.mjs
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { createServer, request as httpRequest } from 'node:http';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MESSAGES } from '../../chat/recovery/hosted-copy.mjs';

const FOUNDATION = process.env.PLC_PLATFORM_FOUNDATION, SCRATCH = process.env.PLC_HOSTED_SCRATCH;
if (!FOUNDATION || !SCRATCH) { console.log('SKIP hosted-copy: it needs Platform\'s module and a scratch folder; set PLC_PLATFORM_FOUNDATION and PLC_HOSTED_SCRATCH to run it'); process.exit(0); }
const ROUNDS = Number(process.env.PLC_HOSTED_ROUNDS || 5), ONLY = process.env.PLC_HOSTED_ONLY || '', MARK = 'MARKED-CHAT-WORDS';
const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'), foundation = path.resolve(FOUNDATION), scratch = path.resolve(SCRATCH);
const { chromium } = createRequire(import.meta.url)('playwright');
mkdirSync(scratch, { recursive: true });
const listen = (server, port = 0) => new Promise((r) => server.listen(port, '127.0.0.1', () => r(server.address().port)));

// ---- the page: the app's own modules, Platform's module beside them ----
const imports = JSON.parse(readFileSync(path.join(foundation, 'library/wire.importmap.json'), 'utf8')).imports;
const map = JSON.stringify({ imports: Object.fromEntries(Object.entries(imports).map(([k, v]) => [k, v.replace('./', '/platform/library/')])) });
const PAGE = `<!doctype html><title>hosted copy proof</title><script type="importmap">${map}</script><script type="module">
  import * as platform from '/platform/private-archive/hosted-browser.mjs';
  import { app } from '/app/chat/vault/vault-store.mjs'; import { createHostedCopy, newRecoveryKey, RECORD_KEY } from '/app/chat/recovery/hosted-copy.mjs'; import { hostedHost } from '/app/tests/data/hosted-copy-host.mjs';
  window.APP_BUILD = { version: '0', commit: 'proof' };
  const page = hostedHost(app), copy = createHostedCopy({ platform, storage: app, content: page.content });
  const more = { newRecoveryKey, write: (id, ...words) => page.write(id, ...words), said: () => page.said(), chats: () => page.chats(), record: () => JSON.parse(app.local.getItem(RECORD_KEY)), everything: async () => JSON.stringify([await page.backups.buildBackup(true), page.chats()]), stored: () => JSON.stringify(Object.entries(localStorage)) };
  window.hosted = async (name, args) => { try { return { ok: (await (more[name] ?? copy[name])(...args)) ?? null }; } catch (e) { return { code: e.code ?? String(e), message: e.message, text: String(e.stack) + JSON.stringify(e), kid: e.kid, administrator: e.administrator, detail: e.detail }; } };
</script>`;
const pages = createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]); if (url === '/') { res.setHeader('Content-Type', 'text/html'); res.end(PAGE); return; }
  const [, root, rest] = /^\/(app|platform)\/([\w@/.+-]+\.m?js)$/.exec(url) || []; const file = root && !rest.includes('..') && path.join(root === 'app' ? APP : foundation, rest);
  if (!file || !existsSync(file)) { res.writeHead(404).end(); return; } res.setHeader('Content-Type', 'text/javascript'); res.end(readFileSync(file));
});
const site = 'http://127.0.0.1:' + await listen(pages);

// ---- the relay and the service ----
const seen = [], wire = { hold: null }; let behind = 0;
const relay = createServer(async (req, res) => {
  const parts = []; for await (const p of req) parts.push(p); const body = Buffer.concat(parts); if (process.env.PLC_HOSTED_LOG) console.log('  ', Date.now() % 1e6, req.method, decodeURIComponent(req.url).replace(/[0-9a-f-]{30,}/g, '*').slice(0, 90)); seen.push(Buffer.from(`${req.method} ${decodeURIComponent(req.url)} ${JSON.stringify(req.headers)}\n`), body);
  const api = req.method !== 'OPTIONS'; if (api && await wire.hold?.('before', req)) { req.socket.destroy(); return; }
  const up = httpRequest({ host: '127.0.0.1', port: behind, method: req.method, path: req.url, headers: req.headers, agent: false }, async (r) => {
    const got = []; for await (const p of r) got.push(p); if (api && await wire.hold?.('after', req)) { req.socket.destroy(); return; } if (!res.destroyed) res.writeHead(r.statusCode, r.headers).end(Buffer.concat(got));
  }); up.on('error', () => req.socket.destroy()); up.end(body);
});
const address = 'http://127.0.0.1:' + await listen(relay), config = path.join(scratch, `library-${process.pid}.json`), operator = (...a) => execFileSync(process.execPath, [path.join(foundation, 'library/operator.mjs'), ...a], { encoding: 'utf8' }).trim();
{ const probe = createServer(); behind = await listen(probe); await new Promise((r) => probe.close(r)); }
operator('init', config, address, path.join(scratch, `data-${process.pid}`));
{ const c = JSON.parse(readFileSync(config, 'utf8')); c.config.browserOrigins = [site]; c.listen.port = behind; writeFileSync(config, JSON.stringify(c), { mode: 0o600 }); }
const tokens = []; const newToken = (id) => { const t = operator('add-principal', config, id); tokens.push(t); return t; };
const TOKEN = newToken('person'), OTHER = newToken('stranger');   // the service reads its principals when it starts
const service = spawn(process.execPath, [path.join(foundation, 'library/node-server.mjs'), config], { stdio: ['ignore', 'pipe', 'inherit'] });
await new Promise((ok, no) => { service.stdout.on('data', (d) => /listening/.test(d) && ok()); service.on('exit', () => no(new Error('the service did not start'))); });
const browser = await chromium.launch();

// ---- a device ----
const secrets = new Map();   // name -> text; none may be in anything that left a page except the token in the Authorization header
async function device(name) {
  const context = await browser.newContext(); let page = null;
  const open = async () => { page = await context.newPage(); page.setDefaultTimeout(60000); await page.goto(site); await page.waitForFunction(() => window.hosted, null, { timeout: 60000 }); };
  const raw = async (call, ...args) => { if (!page || page.isClosed()) await open(); return page.evaluate(([call, args]) => window.hosted(call, args), [call, args]); };
  const errors = [];
  const d = { name, errors, raw, open, close: () => page.close(), page: () => page, context,
    async refused(code, call, ...args) { const r = await raw(call, ...args); assert.equal(r.code, code, `${name} ${call}: ${JSON.stringify(r).slice(0, 400)}`); assert.equal(r.message, MESSAGES[code]); errors.push(r.text); return r; } };
  for (const call of ['start', 'publishNow', 'restore', 'proposeThisDevice', 'acceptDevice', 'join', 'revokeDevice', 'recover', 'status', 'kit', 'approveDevice', 'deleteOlder', 'setToken', 'newRecoveryKey', 'write', 'said', 'chats', 'record', 'everything', 'stored'])
    d[call] = async (...args) => { const r = await raw(call, ...args); assert.ok('ok' in r, `${name} ${call}: ${JSON.stringify(r).slice(0, 600)}`); return r.ok; };
  d.noteSecrets = async () => { const { seeds } = await d.record(); for (const [k, v] of Object.entries(seeds)) secrets.set(`${name} ${k} ${v.slice(0, 4)}`, v); };
  await open(); return d;
}
async function start(name) {
  const a = await device(name); await a.write('first ' + name, `${MARK} first`); const recoveryKey = await a.newRecoveryKey();
  const { kit } = await a.start({ address, token: TOKEN, recoveryKey }); await a.noteSecrets(); const seeds = Buffer.from(recoveryKey.split('.')[1], 'base64url'); for (let i = 0; i < 3; i++) secrets.set(`recovery ${name} ${i}`, seeds.subarray(i * 32, i * 32 + 32).toString('base64url'));
  return Object.assign(a, { kit, recoveryKey });
}
async function letIn(a, name) {
  const b = await device(name), { request, code } = await b.proposeThisDevice({ address, token: TOKEN, library: a.kit.library }); await b.noteSecrets();
  a.kit = await a.acceptDevice(request, { code }); await b.join({ kit: a.kit }); return Object.assign(b, { code });
}
const words = (list) => [...new Set(list)].sort();
const results = []; let failed = 0;
async function part(name, fn) {
  if (!name.includes(ONLY)) return; const t = Date.now();
  try { const note = await fn(); results.push(`PASS ${name} (${((Date.now() - t) / 1000).toFixed(1)} s)${note ? ': ' + note : ''}`); } catch (e) { failed++; results.push(`FAIL ${name}: ${e.stack}`); } finally { wire.hold = null; }
  console.log(results.at(-1));
}

try {
  await part('codes: every code in Platform\'s tables has a sentence', async () => {
    const codes = ['README.md', 'BROWSER.md'].flatMap((f) => readFileSync(path.join(foundation, 'private-archive', f), 'utf8').split('\n').filter((l) => /^\| `[a-z_`, ]+ \|/.test(l)).flatMap((l) => [...l.split('|')[1].matchAll(/`([a-z_]+)`/g)].map((m) => m[1])));
    assert.ok(codes.length > 30); assert.deepEqual(codes.filter((c) => !MESSAGES[c]), []); return codes.length + ' codes';
  });

  await part('turns: a second device joins and restores, both save in turn', async () => {
    const a = await start('turn-a'), b = await letIn(a, 'turn-b'); assert.deepEqual(await b.said(), [`${MARK} first`]);
    for (let i = 0; i < 3; i++) for (const d of [a, b]) { await d.write(`${d.name} ${i}`, `${MARK} ${d.name} ${i}`); await d.publishNow(); }
    await a.restore(); const all = words(await b.said()); assert.equal(all.length, 7); assert.deepEqual(words(await a.said()), all);
    const status = await b.status({ ask: true }); assert.equal(status.newer, false); assert.equal(status.devices.length, 2); assert.equal(status.manages, false); assert.equal(status.recovery, true);
  });

  await part('same moment: two devices save at once, each with two tabs', async () => {
    const a = await start('race-a'), b = await letIn(a, 'race-b'), wrote = [`${MARK} first`]; let most = 0;
    for (let i = 0; i < ROUNDS; i++) {
      await Promise.all([a, b].map(async (d) => { const w = `${MARK} race ${d.name} ${i}`; wrote.push(w); await d.write(`${d.name} ${i}`, w); const second = await d.context.newPage(); await second.goto(site); await second.waitForFunction(() => window.hosted);
        const [mine, other] = await Promise.all([d.publishNow(), second.evaluate(() => window.hosted('publishNow', []))]); assert.ok(other.ok, JSON.stringify(other).slice(0, 300)); most = Math.max(most, mine.tries, other.ok.tries); await second.close(); }));
    }
    const c = await letIn(a, 'race-c'); assert.deepEqual(words(await c.said()), words(wrote), 'a fresh device finds every chat in the newest copy'); return `${ROUNDS} rounds, at most ${most} tries`;
  });

  await part('one chat on two devices: it goes on in place, and stays two only when both went on differently', async () => {
    const a = await start('chat-a'), b = await letIn(a, 'chat-b'), id = 'first chat-a', said = [`${MARK} first`], now = async (d) => (await d.chats()).map((t) => t.said);
    for (let i = 0; i < 6; i++) { const d = [a, b][i % 2]; await d.restore(); await d.write(id, `${MARK} turn ${i}`); said.push(`${MARK} turn ${i}`); await d.publishNow(); }
    await a.restore(); for (const d of [a, b]) assert.deepEqual(await now(d), [said]);
    // both at the same moment, without a restore before
    await Promise.all([a, b].map(async (d) => { await d.write(id, `${MARK} ${d.name}`); await d.publishNow(); })); await a.publishNow(); await b.publishNow(); await a.restore();
    const lines = [a, b].map((d) => [...said, `${MARK} ${d.name}`].join()).sort(); for (const d of [a, b]) assert.deepEqual((await now(d)).map(String).sort(), lines);
    for (let i = 0; i < 4; i++) for (const d of [a, b]) { await d.write(id, `${MARK} ${d.name} ${i}`); await d.publishNow(); }
    await a.restore(); for (const d of [a, b]) { const got = await now(d); assert.equal(got.length, 2, 'copies go on'); assert.deepEqual(got.map((t) => t.length), [12, 12]); }
    assert.deepEqual((await now(a)).map(String).sort(), (await now(b)).map(String).sort()); return '14 saves, one chat until both went on, then two';
  });

  await part('closed page: the copy before stays readable, and the next page goes on', async () => {
    const a = await start('close-a'), b = await letIn(a, 'close-b'), at = {
      'before the first byte is uploaded': (when, r) => when === 'before' && r.method === 'PUT', 'after the upload': (when, r) => when === 'after' && r.method === 'PUT',
      'before the commit': (when, r) => when === 'before' && /\/commits$/.test(r.url), 'after the commit, before its answer': (when, r) => when === 'after' && /\/commits$/.test(r.url) && r.method === 'POST' };
    const wrote = [`${MARK} first`]; let i = 0;
    for (const [name, hit] of Object.entries(at)) {
      const w = `${MARK} close ${i++}`; await a.write(`close ${i}`, w); let reached; const there = new Promise((r) => { reached = r; });
      wire.hold = async (when, req) => { if (!hit(when, req)) return false; wire.hold = null; reached(); await a.page().waitForEvent('close', { timeout: 30000 }).catch(() => {}); await new Promise((r) => setTimeout(r, 1000)); return true; };   // cut only once the browser has given the request up: it sends one again whose line breaks
      a.raw('publishNow').catch(() => {}); await there; await a.close();
      await b.restore(); const got = words(await b.said()); if (name.startsWith('after the commit')) assert.deepEqual(got, words([...wrote, w]), name); else assert.deepEqual(got, words(wrote), name);
      wrote.push(w); await a.publishNow(); await b.restore(); assert.deepEqual(words(await b.said()), words(wrote), name + ', then again');
    }
    return Object.keys(at).join('; ');
  });

  await part('removed device: it cannot read a later copy', async () => {
    const a = await start('out-a'), b = await letIn(a, 'out-b'), stays = await letIn(a, 'out-c'); await b.write('b', `${MARK} from b`); await b.publishNow(); await b.refused('not_administrator', 'revokeDevice', (await a.status()).code);
    a.kit = await a.revokeDevice(b.code); await a.write('later', `${MARK} later`); await a.publishNow(); assert.ok((await a.said()).includes(`${MARK} from b`));
    await b.refused('key_refused', 'restore'); assert.ok(!(await b.said()).includes(`${MARK} later`)); await b.refused('key_refused', 'publishNow');
    await stays.write('c', `${MARK} from c`); await stays.publishNow(); await a.restore(); assert.ok((await a.said()).includes(`${MARK} from c`), 'the device that stays goes on with the new key');
  });

  await part('recovery: every device lost; a wrong key and a wrong token change nothing', async () => {
    const a = await start('lost-a'), b = await letIn(a, 'lost-b'); await b.write('b', `${MARK} from b`); await b.publishNow(); const kit = a.kit, before = await a.status({ ask: true });
    const c = await device('found-c'), nothing = await c.stored(); await c.write('own', `${MARK} own`); const own = await c.stored();
    const attempt = (more) => ({ address, token: TOKEN, recoveryKey: a.recoveryKey, kit, ...more });
    await c.refused('recovery_mismatch', 'recover', attempt({ recoveryKey: await c.newRecoveryKey() })); await c.refused('unauthorized', 'recover', attempt({ token: 'not-the-token' })); await c.refused('not_found', 'recover', attempt({ token: OTHER }));
    await c.refused('unauthorized', 'start', { address, token: 'not-the-token', recoveryKey: null }); await c.refused('unauthorized', 'proposeThisDevice', { address, token: 'not-the-token', library: kit.library });
    assert.equal(await c.stored(), own); assert.notEqual(own, nothing); const after = await a.status({ ask: true }); assert.deepEqual([after.head, after.sequence], [before.head, before.sequence]);
    await a.setToken('not-the-token'); const record = JSON.stringify(await a.record()), said = await a.said(); await a.refused('unauthorized', 'publishNow'); await a.refused('unauthorized', 'restore'); assert.equal(JSON.stringify(await a.record()), record); assert.deepEqual(await a.said(), said); await b.close();
    const got = await c.recover(attempt()); await c.noteSecrets(); assert.deepEqual(words(await c.said()), words([`${MARK} first`, `${MARK} from b`, `${MARK} own`])); assert.ok(got.kit); await c.publishNow();
    const d = await letIn(Object.assign(c, { kit: got.kit }), 'found-d'); assert.deepEqual(words(await d.said()), words(await c.said()));
    await a.setToken(TOKEN); const old = await a.raw('restore'); assert.equal(old.code, 'signer_unknown', 'the lost device is out'); assert.equal(old.administrator, true); a.errors.push(old.text); return 'the lost device gets ' + old.code + (old.detail ? ' (' + old.detail + ')' : '');
  });

  await part('nothing readable leaves: seeds, recovery key, token and chats', async () => {
    const e = await start('leak'); const f = await letIn(e, 'leak-2'); await f.write('x', `${MARK} x`); await f.publishNow(); const backup = await f.everything(), shown = JSON.stringify([await f.status({ ask: true }), await f.kit(), e.kit]); const bad = await f.refused('kit_invalid', 'recover', { address, token: TOKEN, recoveryKey: e.recoveryKey, kit: {} });
    const sent = Buffer.concat(seen), headers = seen.filter((_, i) => i % 2 === 0).map(String), bodies = Buffer.concat(seen.filter((_, i) => i % 2 === 1));
    assert.ok(secrets.size >= 9 && sent.length > 100000 && sent.includes('cosmoshot/hosted-copy/1'));
    const forms = (b) => [b, Buffer.from(b.toString('base64url')), Buffer.from(b.toString('hex')), Buffer.from(b.toString('base64').replace(/=+$/, ''))];
    for (const [name, text] of secrets) for (const f of forms(Buffer.from(text, 'base64url'))) { assert.equal(sent.includes(f), false, name); for (const t of [backup, shown, bad.text]) assert.equal(Buffer.from(t).includes(f), false, name + ' shown'); }
    for (const f of forms(Buffer.from(MARK))) assert.equal(sent.includes(f), false, 'chat text');
    // the service must be told the token: in the Authorization header, and nowhere else
    for (const t of tokens) { assert.equal(bodies.includes(t), false); for (const h of headers) assert.equal(h.replace(`"authorization":"Bearer ${t}"`, '').includes(t), false); for (const text of [backup, shown, bad.text]) assert.equal(text.includes(t), false); }
    return `${secrets.size} secrets, ${seen.length / 2} requests, ${sent.length} bytes`;
  });
} finally {
  await browser.close(); service.removeAllListeners('exit'); const gone = new Promise((r) => service.on('exit', r)); service.kill('SIGTERM'); for (const s of [relay, pages]) { s.closeAllConnections(); s.close(); } setTimeout(() => service.kill('SIGKILL'), 5000).unref(); await gone;
}
console.log(failed ? `${failed} FAILED` : `hosted-copy: ${results.length} parts passed`); process.exit(failed ? 1 : 0);
