// T2778: PLC meeting adapter (chat/meeting) against a hosted Platform room: two sources of one person over PCM/WSS, a scoped withdrawal, and a reconnect at a higher epoch.
// Platform runs the hosted relay and a same-host loopback control RPC for a time-boxed window (T2778 notes). The control token is read from a 0600 file into this process
// only and is passed to curl on stdin, never in argv, a log or the result. The result is labelled hosted-synthetic: the room and issuer are Platform's fixtures.
//   node scripts/private-room/qualify-meeting-hosted.mjs <scratch-dir> [--info]
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { request as httpsRequest } from 'node:https';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createMeetingAdapter } from '../../chat/meeting/adapter.mjs';
import { decodeRoomPcmFrame, ROOM_PCM_BYTES, ROOM_PCM_PROTOCOL } from '../../chat/voice/room-pcm.mjs';
const WebSocket = createRequire(import.meta.url)('ws');

const dir = process.argv[2];
const ORIGIN = 'http://127.0.0.1:18371';
const HOST = 'relay.aiofourown.com';
const RPC = 'http://127.0.0.1:27881';
const token = readFileSync(join(dir, 'control.token'), 'utf8').trim();
const log = [];
const note = (step, detail = {}) => { const row = { at: new Date().toISOString(), step, ...detail }; log.push(row); console.log(JSON.stringify(row)); };

// Synchronous control facade: the adapter's control port is synchronous, so each call is one curl run (token via stdin config).
function rpc(name, body = {}) {
  const config = `header = "Authorization: Bearer ${token}"\nheader = "Content-Type: application/json"\n`;
  const r = spawnSync('curl', ['-sS', '--max-time', '10', '-X', 'POST', '--config', '-', '--data-binary', JSON.stringify(body), RPC + '/' + name], { input: config, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('control rpc failed: ' + name + ' ' + (r.stderr || '').replace(token, '***').slice(0, 200));
  return JSON.parse(r.stdout);
}
const control = Object.fromEntries(['admit', 'leave', 'registerSource', 'command', 'acknowledge', 'snapshot', 'events'].map((n) => [n, (a) => rpc(n, a)]));
const media = { mediaGrant: (a) => rpc('mediaGrant', a), listenGrant: (a) => rpc('listenGrant', a) };

function post(path, capability) {
  return new Promise((resolve, reject) => {
    const req = httpsRequest({ host: HOST, path, method: 'POST', headers: { Origin: ORIGIN, Authorization: 'Bearer ' + capability, 'Content-Length': 0 } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject); req.end();
  });
}
// One relay seat: join (ticket), socket, ready; collects frames and the close code.
async function seat(label, grant) {
  const joined = await post(grant.joinPath, grant.capability);
  if (joined.status !== 200) throw new Error(`${label}: join ${joined.status} ${joined.body.slice(0, 80)}`);
  const { ticket } = JSON.parse(joined.body);
  const ws = new WebSocket('wss://' + HOST + grant.socketPath, [ROOM_PCM_PROTOCOL, 'ticket.' + ticket], { origin: ORIGIN });
  const s = { label, ws, frames: [], closeCode: null, ready: null };
  s.closed = new Promise((resolve) => ws.on('close', (code) => { s.closeCode = code; resolve(code); }));
  await new Promise((resolve, reject) => {
    ws.on('error', reject);
    ws.on('message', (data, isBinary) => {
      if (!isBinary && !s.ready) { try { s.ready = JSON.parse(data.toString()); } catch {} if (s.ready?.type === 'ready') resolve(); return; }
      const bytes = Buffer.from(data);
      const f = decodeRoomPcmFrame(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      if (f) s.frames.push({ principal: f.principal, epoch: f.epoch, stream: f.stream, seq: f.seq, t: Date.now() });
    });
    setTimeout(() => reject(new Error(label + ': no ready')), 10000);
  });
  return s;
}
const frame = () => { const b = Buffer.alloc(ROOM_PCM_BYTES); for (let i = 0; i < 320; i++) b.writeInt16LE(Math.round(3200 * Math.sin(2 * Math.PI * 440 * i / 16000)), i * 2); return b; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function burst(s, n) { let sent = 0; for (let i = 0; i < n; i++) { if (s.ws.readyState !== 1) break; s.ws.send(frame()); sent++; await sleep(20); } return sent; }
const by = (frames, principal) => frames.filter((f) => f.principal === principal);

const info = rpc('info');
note('info', { room: info.room, issuer: info.issuer, powers: info.powers, startsAt: info.startsAt, endsAt: info.endsAt });
if (process.argv.includes('--info')) process.exit(0);

const out = { label: 'hosted-synthetic (Platform fixture room and issuer, not a production operator room)', origin: ORIGIN, host: HOST, checks: {} };
const batch = rpc('assertions');
if (!batch.ok) throw new Error('assertions refused: ' + batch.code);
const room = info.room;
const A = batch.assertions;

const stopsSeen = [];
const phoneRef = {};
const mk = (name, ref) => createMeetingAdapter({
  control, media,
  tracks: { stop: async (key, command) => { const s = ref.seat; if (!s) return null; const code = await Promise.race([s.closed, sleep(3000).then(() => null)]); stopsSeen.push({ name, key, command, relayCloseCode: code }); if (code === null) { s.ws.close(1000); return null; } return { point: 'sender-socket-closed-by-relay:' + code, at: Date.now() }; } },
  posts: { send: async () => ({ ok: false, code: 'not_used' }), promote: async () => ({ ok: false, code: 'not_used' }) },
});
const laptopRef = {};
const phone = mk('phone', phoneRef), laptop = mk('laptop', laptopRef);

out.checks.admit = { phone: phone.join(A.phone).outcome, laptop: laptop.join(A.laptop).outcome };
const sp = phone.registerSource({ source: 'mic-phone', producer: 'producer-phone', audience: ['ben'], consent: 'c-phone' });
const sl = laptop.registerSource({ source: 'mic-laptop', producer: 'producer-laptop', audience: ['ben'], consent: 'c-laptop' });
out.checks.register = { phone: { ok: sp.ok, epoch: sp.epoch, code: sp.code }, laptop: { ok: sl.ok, epoch: sl.epoch, code: sl.code } };
note('registered', out.checks.register);
if (!sp.ok || !sl.ok) throw new Error('registration refused');

// The listener (ben) is a plain seat: PLC's adapter is the sender side, so this seat only listens.
const lis = rpc('admit', A.listener);
const listenGrant = rpc('listenGrant', { room, session: lis.session, token: lis.sessionToken, key: sp.key });
note('listen grant', { ok: listenGrant.ok, code: listenGrant.code });
const listener = await seat('listener', listenGrant);
const gp = phone.mediaFor(sp.key), gl = laptop.mediaFor(sl.key);
note('media grants', { phone: gp.ok ? { epoch: gp.sourceEpoch } : gp.code, laptop: gl.ok ? { epoch: gl.sourceEpoch } : gl.code });
phoneRef.seat = await seat('phone', gp);
laptopRef.seat = await seat('laptop', gl);
out.checks.ready = { phone: phoneRef.seat.ready, laptop: laptopRef.seat.ready, listener: listener.ready };

// 1. both sources deliver, attributed and epoch-stamped
const before = { phone: await burst(phoneRef.seat, 20), laptop: await burst(laptopRef.seat, 20) };
await sleep(800);
out.checks.bothDeliver = { sent: before, heard: { phone: by(listener.frames, sp.source ?? 'mic-phone').length, laptop: by(listener.frames, 'mic-laptop').length }, epochs: { phone: [...new Set(by(listener.frames, 'mic-phone').map((f) => f.epoch))], laptop: [...new Set(by(listener.frames, 'mic-laptop').map((f) => f.epoch))] } };
note('both deliver', out.checks.bothDeliver);

// 2. scoped withdrawal of the phone source only
const w = await phone.controlSource(sp.key, 'withdraw');
const phoneFramesAtWithdraw = by(listener.frames, 'mic-phone').length;
await sleep(500);
const afterSent = await burst(laptopRef.seat, 20);
await sleep(800);
const regrant = phone.mediaFor(sp.key);
out.checks.withdrawal = {
  result: { outcome: w.outcome, enforcement: w.enforcement }, phoneSocketCloseCode: phoneRef.seat.closeCode, relayStops: stopsSeen,
  phoneFramesAfterWithdraw: by(listener.frames, 'mic-phone').length - phoneFramesAtWithdraw,
  laptopFramesAfter: by(listener.frames, 'mic-laptop').length, laptopSentAfter: afterSent, laptopSocketOpen: laptopRef.seat.ws.readyState === 1,
  phoneMediaRegrantRefused: regrant.ok === false ? regrant.code : 'NOT REFUSED',
};
note('withdrawal', out.checks.withdrawal);

// 3. reconnect: a fresh admission, the live source returns at a higher epoch, the old grant cannot act
const oldLaptopSocket = laptopRef.seat;
const re = laptop.reconnect(A.reconnect);
const rs = re.sources?.[0];
await sleep(500);
const g2 = laptop.mediaFor(sl.key);
let after = null;
if (g2.ok) {
  laptopRef.seat = await seat('laptop-reconnected', g2);
  const n = await burst(laptopRef.seat, 20); await sleep(800);
  after = { sent: n, epochs: [...new Set(by(listener.frames, 'mic-laptop').map((f) => f.epoch))] };
}
out.checks.reconnect = { entry: re.entry, ok: re.ok, source: rs, grantEpoch: g2.ok ? g2.sourceEpoch : g2.code, oldSocketCloseCode: oldLaptopSocket.closeCode, delivery: after };
note('reconnect', out.checks.reconnect);

// teardown
for (const s of [phoneRef.seat, laptopRef.seat, listener, oldLaptopSocket]) try { s.ws.close(1000); } catch {}
out.checks.leave = { laptop: laptop.leave().outcome, listener: rpc('leave', { room, session: lis.session, token: lis.sessionToken, intentId: 'leave-l' }).ok };
out.log = log;
const target = join('/cosmoshot/store/privatelocalchat/qualification', 't2778-' + new Date().toISOString().replace(/[:.]/g, '-'));
mkdirSync(target, { recursive: true });
writeFileSync(join(target, 'result.json'), JSON.stringify(out, null, 2));
console.log('RESULT ' + target);
process.exit(0);
