import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createMeetingAdapter } from "../chat/meeting/adapter.mjs";

// FIXTURE evidence only: the adapter against a small stand-in for the Platform room control, and (when the Platform checkout is present)
// against Platform's own fixture room at the pinned revision. Neither is the live hosted room.
const PLATFORM = "/cosmoshot/platform/foundation/room-media/";
export const PLATFORM_PIN = "79b61203f946a058e813f50a1194b749f84a982e";

function fakeControl() {
  const rows = new Map(), log = [];
  let session = 0;
  return {
    log, rows,
    admit: (a) => (a.bad ? { ok: false, code: "bad_signature" } : { ok: true, room: a.room || "m1", session: "s" + (++session), sessionToken: "t" + session, participant: a.participant, scopes: a.scopes, policy: a.policy || { id: "p", revision: 1 }, expiresAt: 9e12, epoch: 1, entry: a.entry || "join" }),
    leave: () => ({ ok: true }),
    subscribe: (creds, fn) => { log.push(["subscribe"]); return { ok: true, unsubscribe() {}, fire: fn }; },
    registerSource: (i) => { const key = `${i.room}/p/${i.source}`; const prev = rows.get(key)?.epoch ?? 0; rows.set(key, { key, epoch: prev + 1 }); return { ok: true, sourceToken: "src-" + key + "-" + (prev + 1), row: rows.get(key) }; },
    command: (i) => { const r = rows.get(i.key); if (!r || r.epoch !== i.epoch) return { ok: false, code: "stale" }; r.epoch += 1; r.state = i.command; log.push(["command", i.key, i.command]); return { ok: true, outcome: "pending", row: { ...r } }; },
    acknowledge: (i) => { log.push(["ack", i.key, i.boundary]); return { ok: true, outcome: "enforced", settled: true }; },
  };
}
const assertion = (o = {}) => ({ participant: "ana", scopes: ["chat", "attachments", "audio", "listening"], ...o });
function make(extra = {}) {
  const control = fakeControl(), sent = [], stopped = [];
  const posts = { send: async (r) => { sent.push(r); return { ok: true, id: "i" + sent.length }; }, promote: async (r) => ({ ok: true, id: r.id }) };
  const tracks = { stop: async (key, command) => { stopped.push([key, command]); return { point: "browser-track-stopped", at: 5 }; } };
  const adapter = createMeetingAdapter({ control, tracks, posts, clock: () => 1000, ...extra });
  return { adapter, control, sent, stopped, posts };
}

test("join binds only the participant's own seat; a refused admission leaves the adapter unjoined", () => {
  const { adapter } = make();
  assert.equal(adapter.join(assertion({ bad: true })).code, "bad_signature");
  assert.equal(adapter.state().joined, false);
  assert.equal(adapter.join(assertion()).outcome, "admitted");
  assert.deepEqual(adapter.state().scopes, ["attachments", "audio", "chat", "listening"]);
});

test("a post needs its scope, names the sender, and returns the same receipt for the same operation ID", async () => {
  const { adapter, sent } = make();
  adapter.join(assertion({ scopes: ["chat"] }));
  const a = await adapter.post({ operationId: "op1", thread: "t1", audience: ["ana", "ben"] });
  assert.equal(a.outcome, "posted");
  assert.equal((await adapter.post({ operationId: "op1", thread: "t1", audience: ["ana", "ben"] })).replayed, true);
  assert.equal(sent.length, 1);
  assert.equal((await adapter.post({ thread: "t1", audience: ["ben"] })).code, "sender_not_in_audience");
  assert.equal((await adapter.post({ thread: "t1", kind: "attachment", audience: ["ana"] })).code, "scope_not_granted");
});

test("a private reply keeps the intersection of its parents and a wider audience is refused, not clamped", async () => {
  const { adapter, sent } = make();
  adapter.join(assertion());
  const root = await adapter.post({ thread: "t", audience: ["ana", "ben", "cy"] });
  const narrow = await adapter.post({ thread: "t", audience: ["ana", "ben"], parents: [root.id] });
  assert.equal(narrow.outcome, "posted");
  const wide = await adapter.post({ thread: "t", audience: ["ana", "ben", "cy"], parents: [narrow.id] });
  assert.equal(wide.code, "audience_wider_than_parents");
  assert.deepEqual(wide.ceiling, ["ana", "ben"]);
  assert.equal(sent.length, 2);
  assert.equal((await adapter.post({ thread: "t", audience: ["ana"], parents: ["nope"] })).code, "unknown_parent");
});

test("an item from someone else is replied to only if this person can see it", async () => {
  const { adapter } = make();
  adapter.join(assertion());
  assert.equal(adapter.observe({ id: "x1", kind: "message", audience: ["ben", "cy"], thread: "t" }).code, "not_visible");
  assert.equal(adapter.observe({ id: "x2", kind: "message", audience: ["ana", "ben"], thread: "t" }).ok, true);
  assert.equal((await adapter.post({ thread: "t", audience: ["ana", "cy"], parents: ["x2"] })).code, "audience_wider_than_parents");
});

test("a transport failure is unresolved and a retry sends the frozen request again, not a rebuilt one", async () => {
  let fail = true; const sent = [];
  const { adapter } = make({ posts: { send: async (r) => { sent.push(structuredClone(r)); if (fail) throw new Error("down"); return { ok: true, id: "z" }; }, promote: async () => ({ ok: true }) } });
  adapter.join(assertion());
  const first = await adapter.post({ operationId: "o9", thread: "t", audience: ["ana"], body: "one" });
  assert.equal(first.outcome, "unresolved");
  fail = false;
  const again = await adapter.post({ operationId: "o9", thread: "t", audience: ["ana"], body: "two" });
  assert.equal(again.outcome, "posted");
  assert.equal(sent.length, 2);
  assert.deepEqual(sent[1], sent[0], "the identical frozen request, including operationId and expectedRevision");
  assert.equal((await adapter.post({ operationId: "o9", thread: "t", audience: ["ana"] })).replayed, true);
  assert.equal(sent.length, 2, "once posted, a repeat is a replay");
});

test("the receipt reports the delivered audience when the host delivers wider than asked", async () => {
  const { adapter } = make({ posts: { send: async () => ({ ok: true, id: "w", audience: ["ana", "ben"] }), promote: async () => ({ ok: true }) } });
  adapter.join(assertion());
  const r = await adapter.post({ thread: "t", audience: ["ana"] });
  assert.deepEqual(r.audience, ["ana", "ben"]);
  assert.equal(r.audienceDiffers, true);
  assert.deepEqual(r.requested, ["ana"]);
});

test("promotion needs a new ID, the person as requester, and a grant; the receipt is returned", async () => {
  const { adapter } = make();
  adapter.join(assertion());
  const item = await adapter.post({ thread: "t", audience: ["ana", "ben"] });
  assert.equal((await adapter.promote({ id: item.id, to: ["ana", "ben"], grantId: "g1", requester: "ben", operationId: "p1" })).code, "requester_not_self");
  assert.equal((await adapter.promote({ id: item.id, to: ["ana", "ben"], grantId: "g1", requester: "ana", operationId: item.id })).code, "id_not_new");
  const r = await adapter.promote({ id: item.id, to: ["ana", "ben"], grantId: "g1", requester: "ana", operationId: "p1" });
  assert.equal(r.outcome, "promoted");
  assert.equal((await adapter.promote({ id: item.id, to: ["ana", "ben"], grantId: "g1", requester: "ana", operationId: "p1" })).replayed, true);
});

test("nothing reaches a model without an explicit choice for that item", async () => {
  const { adapter } = make();
  adapter.join(assertion());
  const item = await adapter.post({ thread: "t", audience: ["ana"] });
  assert.equal(adapter.forModel(item.id).code, "explicit_choice_required");
  assert.equal(adapter.forModel(item.id, { explicit: true }).ok, true);
});

test("stopping one source stops that browser track and the other source continues; the acknowledgement names where it happened", async () => {
  const { adapter, control, stopped } = make();
  adapter.join(assertion());
  const a = adapter.registerSource({ source: "mic-phone", producer: "pp", audience: ["ben"], consent: "c1" });
  const b = adapter.registerSource({ source: "mic-laptop", producer: "pl", audience: ["ben"], consent: "c2" });
  const result = await adapter.controlSource(a.key, "stop");
  assert.equal(result.outcome, "enforced");
  assert.deepEqual(result.enforcement, { where: "this-browser-track", point: "browser-track-stopped" });
  assert.deepEqual(stopped, [[a.key, "stop"]]);
  assert.equal(adapter.source(b.key).state, "live");
  assert.equal(adapter.source(a.key).state, "stop");
  assert.equal(control.log.some((l) => l[0] === "ack" && l[1] === a.key), true);
  assert.equal(control.log.some((l) => l[0] === "ack" && l[1] === b.key), false);
});

test("a stop with no track proof stays pending, and a stale command is refused by the control layer", async () => {
  const { adapter } = make({ tracks: { stop: async () => null } });
  adapter.join(assertion());
  const a = adapter.registerSource({ source: "mic", producer: "pp", audience: ["ben"], consent: "c" });
  const r = await adapter.controlSource(a.key, "pause");
  assert.equal(r.outcome, "pending");
  assert.equal(r.enforcement, null);
  assert.equal((await adapter.controlSource("nope", "stop")).code, "unknown_source");
  assert.equal((await adapter.controlSource(a.key, "revoke")).code, "bad_request");
});

test("reconnect asks for a fresh admission, re-registers live sources at a higher epoch, and does not resume a stopped one", async () => {
  const { adapter } = make();
  adapter.join(assertion());
  const live = adapter.registerSource({ source: "mic-a", producer: "pa", audience: ["ben"], consent: "c" });
  const gone = adapter.registerSource({ source: "mic-b", producer: "pb", audience: ["ben"], consent: "c" });
  await adapter.controlSource(gone.key, "withdraw");
  const back = adapter.reconnect(assertion({ entry: "reconnect" }));
  assert.equal(back.entry, "reconnect");
  assert.equal(back.sources.length, 1);
  assert.equal(back.sources[0].key, live.key);
  assert.ok(back.sources[0].epoch > back.sources[0].previousEpoch);
  assert.equal(adapter.source(gone.key).state, "withdraw");
});

test("a successor world is never re-bound silently", () => {
  const { adapter } = make();
  adapter.join(assertion());
  assert.equal(adapter.join(assertion({ room: "m2" })).code, "world_changed");
  assert.equal(adapter.state().worldChanged, true);
  assert.equal(adapter.join(assertion()).advice, "world changed, reconnect");
});

test("media for a source needs the media port, and the room being absent does not break chat", async () => {
  const { adapter } = make();
  adapter.join(assertion());
  const a = adapter.registerSource({ source: "mic", producer: "pp", audience: ["ben"], consent: "c" });
  assert.equal(adapter.mediaFor(a.key).code, "no_media");
  assert.equal((await adapter.post({ thread: "t", audience: ["ana"] })).outcome, "posted");
});

// Cross-check against Platform's own fixture room (needs the Platform checkout and Node 22; skipped otherwise).
const havePlatform = existsSync(PLATFORM + "fixtures.mjs");
test("against Platform's fixture room: two sources of one person, one is withdrawn, the other continues", { skip: !havePlatform && "Platform checkout not present" }, async () => {
  const { createFixtureWorld } = await import(PLATFORM + "fixtures.mjs");
  const { createSourceMedia } = await import(PLATFORM + "source-media.mjs");
  const w = createFixtureWorld();
  const source = createSourceMedia({ control: w.control, mediaOptions: undefined });
  const tracks = { stop: async () => ({ point: "browser-track-stopped", at: w.clock() }) };
  const posts = { send: async () => ({ ok: true, id: "m" }), promote: async (r) => ({ ok: true, id: r.id }) };
  const adapter = createMeetingAdapter({ control: w.control, media: source, tracks, posts, clock: w.clock });
  const admitted = adapter.join(w.assertion("admit", { participant: "ana", session: "ana-phone", kind: "member", entry: "join", scopes: ["listening", "audio", "chat"], visibleTo: ["ben"], policy: { id: "policy-private-us", revision: 1 }, seatExpiresAt: w.clock() + 600000 }));
  assert.equal(admitted.outcome, "admitted", JSON.stringify(admitted));
  const one = adapter.registerSource({ source: "mic-phone", producer: "producer-phone", audience: ["ben"], consent: "c-phone" });
  const two = adapter.registerSource({ source: "mic-laptop", producer: "producer-laptop", audience: ["ben"], consent: "c-laptop" });
  assert.equal(one.ok && two.ok, true, JSON.stringify([one, two]));
  const result = await adapter.controlSource(one.key, "withdraw");
  assert.equal(result.outcome, "enforced", JSON.stringify(result));
  assert.equal(adapter.source(two.key).state, "live");
  w.control.close();
});

test("a resident's simulated acknowledgement is kept apart from this browser's proof, and a stale one never rewrites a newer epoch", async () => {
  const control = fakeControl(); let fire = null;
  control.subscribe = (creds, fn) => { fire = fn; return { ok: true, unsubscribe() {} }; };
  const { adapter } = make({ control });
  adapter.join(assertion());
  const a = adapter.registerSource({ source: "mic", producer: "res-1", audience: ["ben"], consent: "c" });
  await adapter.controlSource(a.key, "pause");                      // epoch 2 after the command
  fire({ type: "source.acknowledged", operationId: "op-r", source: { key: a.key, epoch: 2, boundary: { producer: "res-1", point: "before-forward", at: 7 }, enforcement: { producer: { boundary: "before-forward" } } } });
  const s = adapter.source(a.key);
  assert.equal(s.reported.producer, "res-1");
  assert.equal(s.reported.point, "before-forward");
  assert.equal(s.enforcement.where, "this-browser-track", "the browser's own proof is a separate field");
  fire({ type: "source.acknowledged", source: { key: a.key, epoch: 1, boundary: { producer: "old", point: "x", at: 1 } } });
  assert.equal(adapter.source(a.key).reported.producer, "res-1", "an older epoch's acknowledgement is ignored");
  assert.equal(adapter.source(a.key).epoch, 2);
});

test("mappings lists operations, items and sources without bodies or tokens", async () => {
  const { adapter } = make();
  adapter.join(assertion());
  const p = await adapter.post({ operationId: "o1", thread: "t", audience: ["ana", "ben"], body: "secret words" });
  adapter.registerSource({ source: "mic", producer: "pp", audience: ["ben"], consent: "c" });
  const m = adapter.mappings();
  assert.equal(m.operations[0].operationId, "o1");
  assert.equal(m.items[0].id, p.id);
  assert.equal(m.sources[0].source, "mic");
  const text = JSON.stringify(m);
  assert.equal(text.includes("secret words"), false);
  assert.equal(text.includes("src-"), false, "no source token");
  assert.equal(text.includes('"t1"') && text.includes("token"), false);
});

test("a thread opened by someone else is loaded from the host view, and a post in it must match its audience", async () => {
  const { adapter, sent } = make();
  adapter.join(assertion());
  assert.equal(adapter.observeThread({ thread: "t-priv", audience: ["ben", "cy"] }).code, "not_visible");
  assert.equal(adapter.observeThread({ thread: "t-priv", audience: ["ana", "ben"] }).ok, true);
  assert.equal((await adapter.post({ thread: "t-priv", audience: ["ana"] })).code, "post_reaches_whole_thread");
  assert.equal(sent.length, 0);
});
