// T2372: the meeting adapter stops this browser's OWN capture track and proves it, and the other source's track keeps running.
// Real Chromium with its fake microphone; the room (control) is a stand-in, so this is fixture evidence for the browser half only.
import './no-reminder.mjs'; // the not-locked reminder waits for a choice: off in every context, as the harness does
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");
const adapterSource = readFileSync(new URL("../../chat/meeting/adapter.mjs", import.meta.url), "utf8");
const server = createServer((req, res) => {
  if (req.url === "/adapter.mjs") return res.writeHead(200, { "content-type": "text/javascript" }).end(adapterSource);
  res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><title>t</title>");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const origin = "http://127.0.0.1:" + server.address().port;
const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
let code = 1;
try {
  const page = await (await browser.newContext({ permissions: ["microphone"] })).newPage();
  await page.goto(origin + "/");
  const result = await page.evaluate(async (url) => {
    const { createMeetingAdapter } = await import(url);
    const streams = { a: await navigator.mediaDevices.getUserMedia({ audio: true }), b: await navigator.mediaDevices.getUserMedia({ audio: true }) };
    const rows = new Map(); let session = 0; const acks = [];
    const control = {
      admit: (a) => ({ ok: true, room: "m1", session: "s" + ++session, sessionToken: "t", participant: "ana", scopes: ["audio", "chat"], policy: { id: "p", revision: 1 }, expiresAt: 9e12, epoch: 1, entry: "join" }),
      leave: () => ({ ok: true }), subscribe: () => ({ ok: false }),
      registerSource: (i) => { const key = "m1/ana/" + i.source; rows.set(key, { key, epoch: 1 }); return { ok: true, sourceToken: "st-" + i.source, row: rows.get(key) }; },
      command: (i) => { const r = rows.get(i.key); r.epoch += 1; return { ok: true, row: { ...r } }; },
      acknowledge: (i) => { acks.push(i); return { ok: true, settled: true }; },
    };
    const tracks = { stop: async (key) => { const t = streams[key.endsWith("/a") ? "a" : "b"].getAudioTracks()[0]; t.stop(); return { point: "browser-track-stopped:" + t.readyState, at: Date.now() }; } };
    const adapter = createMeetingAdapter({ control, tracks, posts: { send: async () => ({ ok: true, id: "x" }) } });
    adapter.join({});
    const a = adapter.registerSource({ source: "a", producer: "pa", audience: ["ben"], consent: "c1" });
    const b = adapter.registerSource({ source: "b", producer: "pb", audience: ["ben"], consent: "c2" });
    const before = [streams.a, streams.b].map((s) => s.getAudioTracks()[0].readyState);
    const out = await adapter.controlSource(a.key, "withdraw");
    const after = [streams.a, streams.b].map((s) => s.getAudioTracks()[0].readyState);
    return { before, after, outcome: out.outcome, where: out.enforcement?.where, ackedKeys: acks.map((x) => x.key), other: adapter.source(b.key).state };
  }, origin + "/adapter.mjs");
  console.log(JSON.stringify(result));
  const ok = result.before.join() === "live,live" && result.after.join() === "ended,live" && result.outcome === "enforced" && result.where === "this-browser-track" && result.ackedKeys.length === 1 && result.ackedKeys[0].endsWith("/a") && result.other === "live";
  if (!ok) throw new Error("E2E assertion failed: " + JSON.stringify(result));
  code = 0;
  console.log("ok meeting-tracks");
} catch (e) { console.error(e.message); } finally { await browser.close(); server.close(); }
process.exit(code);
