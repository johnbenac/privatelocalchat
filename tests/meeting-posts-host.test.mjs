import test from "node:test";
import assert from "node:assert/strict";
import { createHostPosts, itemId } from "../chat/meeting/posts-host.mjs";
import { createMeetingAdapter } from "../chat/meeting/adapter.mjs";

// A stand-in for Workspace's hostPort (7159a2d docs/t2375.md): the same request and result shapes, no behaviour of its own beyond
// remembering parts. FIXTURE evidence for the binding's shapes; the real host port is Workspace's.
function fakeHost(overrides = {}) {
  const calls = [], parts = new Map();
  return { calls, async dispatch(r) {
    calls.push(r);
    if (overrides[r.action]) return overrides[r.action](r);
    if (r.expectedRevision !== 0 && (parts.get(r.part) ?? 0) !== r.expectedRevision) return { status: "conflicted", currentRevision: parts.get(r.part) ?? 0 };
    parts.set(r.part, (parts.get(r.part) ?? 0) + 1);
    return { status: "committed", partRevision: parts.get(r.part) };
  } };
}
const seat = { ok: true, room: "m1", session: "s1", sessionToken: "t", participant: "ana", scopes: ["chat", "attachments"], policy: { id: "p", revision: 1 }, expiresAt: 9e12, epoch: 1, entry: "join" };
function make(host) {
  const control = { admit: () => seat, leave: () => ({ ok: true }), subscribe: () => ({ ok: false }) };
  const adapter = createMeetingAdapter({ control, tracks: { stop: async () => null }, posts: createHostPosts(host), clock: () => 1 });
  adapter.join({});
  return adapter;
}

test("itemId makes a Workspace id from an operation id and refuses what cannot be one", () => {
  assert.match(itemId("Post-ABC_1"), /^post-abc_1-[a-z0-9]{7}$/, "a changed id gets a hash so it cannot collide");
  assert.equal(itemId("post-abc_1"), "post-abc_1");
  assert.equal(itemId("x".repeat(60)).length <= 40, true);
  assert.notEqual(itemId("x".repeat(60) + "a"), itemId("x".repeat(60) + "b"), "cut IDs do not collide");
  assert.notEqual(itemId("Post-1"), itemId("post-1"), "case-folded IDs do not collide");
  assert.equal(itemId("---"), null);
});

test("thread, post, reply, react and attach reach the host port as the documented actions", async () => {
  const host = fakeHost(), a = make(host);
  assert.equal((await a.openThread({ operationId: "th1", thread: "t1", audience: ["ana", "ben"] })).outcome, "posted");
  const m1 = await a.post({ operationId: "m1", thread: "t1", audience: ["ana", "ben"], body: { text: "hi", mentions: ["ben"] } });
  assert.equal(m1.outcome, "posted");
  const reply = await a.post({ operationId: "m2", thread: "t1", audience: ["ana"], parents: [m1.id], body: { text: "ok" } });
  assert.equal(reply.outcome, "posted");
  assert.equal((await a.post({ operationId: "r1", thread: "t1", kind: "reaction", audience: ["ana", "ben"], parents: [m1.id], body: { reaction: "+1" } })).outcome, "posted");
  assert.equal((await a.post({ operationId: "a1", thread: "t1", kind: "attachment", audience: ["ana"], parents: [m1.id], body: { ref: { part: "minute:d1" } } })).outcome, "posted");
  assert.deepEqual(host.calls.map((c) => [c.action, c.part]), [["thread", "thread:t1"], ["post", "message:m1"], ["reply", "message:m2"], ["react", "message:m1"], ["attach", "message:m1"]]);
  assert.deepEqual(host.calls[0].input, { kind: "private", audience: ["ana", "ben"] });
  assert.deepEqual(host.calls[1].input, { thread: "t1", text: "hi", audience: ["ana", "ben"], mentions: ["ben"] }, "the requested set is always forwarded");
  assert.deepEqual(host.calls[2].input, { to: "m1", text: "ok", audience: ["ana"] });
});

test("a private thread's audience is a ceiling: a wider post is refused before the host sees it", async () => {
  const host = fakeHost(), a = make(host);
  await a.openThread({ operationId: "th1", thread: "t1", audience: ["ana", "ben"] });
  const n = host.calls.length;
  const r = await a.post({ thread: "t1", audience: ["ana", "ben", "cy"] });
  assert.equal(r.code, "audience_wider_than_thread");
  assert.equal(host.calls.length, n);
});

test("host refusals, conflicts and unknown results map to refused, refused and unresolved", async () => {
  const a = make(fakeHost({ post: () => ({ status: "refused", reason: "locked" }) }));
  assert.equal((await a.post({ operationId: "x1", thread: "t1", audience: ["ana"] })).code, "locked");
  const b = make(fakeHost({ post: () => ({ status: "unknown", reason: "storage" }) }));
  assert.equal((await b.post({ operationId: "x2", thread: "t1", audience: ["ana"] })).outcome, "unresolved");
  const c = make(fakeHost({ post: () => { throw new Error("down"); } }));
  assert.equal((await c.post({ operationId: "x3", thread: "t1", audience: ["ana"] })).outcome, "unresolved");
});

test("message promotion is refused (Workspace promotes minutes only) and a minute is mapped to promote", async () => {
  const host = fakeHost({ promote: () => ({ status: "committed", partRevision: 4 }) }), a = make(host);
  const m = await a.post({ operationId: "m1", thread: "t1", audience: ["ana", "ben"], body: { text: "x" } });
  const refused = await a.promote({ id: m.id, to: ["ana", "ben"], grantId: "gr1", requester: "ana", operationId: "p1" });
  assert.equal(refused.code, "message_promotion_unsupported");
  const ok = await a.promote({ id: m.id, to: ["ana", "ben"], grantId: "gr1", requester: "ana", operationId: "p2", part: "minute:a1", expectedRevision: 3 });
  assert.equal(ok.outcome, "promoted");
  const zero = await a.promote({ id: m.id, to: ["ana"], grantId: "gr1", requester: "ana", operationId: "p3", part: "minute:a1", expectedRevision: 0 });
  assert.equal(zero.code, "invalid_request");
  assert.equal(host.calls.at(-1).expectedRevision, 3);
  assert.deepEqual(host.calls.at(-1).input, { newId: "p2", to: ["ana", "ben"], grantId: "gr1" });
});

// Cross-check against Workspace's real sessions service and hostPort (7159a2d, test/fixture-2375.mjs: synthetic producers, real domain).
// Skipped when the Workspace checkout is absent. Fixture evidence, not a hosted meeting.
import { existsSync } from "node:fs";
const WS = "/cosmoshot/workspace/";
test("against Workspace's real hostPort: private thread, post, reply, react, attach, and a refused message promotion", { skip: (!existsSync(WS + "test/fixture-2375.mjs") && "Workspace checkout not present") || (Number(process.versions.node.split(".")[0]) < 22 && "needs Node 22 (node:sqlite); this box has Node 20, so this cross-check has NOT been run") }, async () => {
  const { openProtocolCoreStore } = await import(WS + "src/protocol-core-store.mjs");
  const { hostPort } = await import(WS + "src/office-sessions.mjs");
  const { setup } = await import(WS + "test/fixture-2375.mjs");
  const store = openProtocolCoreStore(":memory:");
  const f = setup(store);
  const port = hostPort(f.service, { actor: "ben", resource: f.resource });
  const adapter = createMeetingAdapter({ control: { admit: () => ({ ...seat, participant: "ben" }), leave: () => ({ ok: true }), subscribe: () => ({ ok: false }) }, tracks: { stop: async () => null }, posts: createHostPosts(port), clock: () => 1 });
  adapter.join({});
  const th = await adapter.openThread({ operationId: "th-ben", thread: "t-ben", audience: ["ana", "ben"] });
  assert.equal(th.outcome, "posted", JSON.stringify(th));
  const m = await adapter.post({ operationId: "m-ben-1", thread: "t-ben", audience: ["ana", "ben"], body: { text: "hello", mentions: ["ana"] } });
  assert.equal(m.outcome, "posted", JSON.stringify(m));
  const r = await adapter.post({ operationId: "m-ben-2", thread: "t-ben", audience: ["ben"], parents: [m.id], body: { text: "note to self" } });
  assert.equal(r.outcome, "posted", JSON.stringify(r));
  const re = await adapter.post({ operationId: "re-ben-1", thread: "t-ben", kind: "reaction", audience: ["ana", "ben"], parents: [m.id], body: { reaction: "+1" } });
  assert.equal(re.outcome, "posted", JSON.stringify(re));
  const at = await adapter.post({ operationId: "at-ben-1", thread: "t-ben", kind: "attachment", audience: ["ben"], parents: [m.id], body: { ref: { part: "minute:d1" } } });
  assert.equal(at.outcome, "posted", JSON.stringify(at));
  assert.equal((await adapter.promote({ id: m.id, to: ["ana"], grantId: "gr1", requester: "ben", operationId: "pr1" })).code, "message_promotion_unsupported");
  const replay = await adapter.post({ operationId: "m-ben-1", thread: "t-ben", audience: ["ana", "ben"], body: { text: "hello", mentions: ["ana"] } });
  assert.equal(replay.replayed, true);
});

test("a plain post reaches the whole thread so a narrower recipient set is refused; a parent's revision follows an attachment", async () => {
  const host = fakeHost(), a = make(host);
  await a.openThread({ operationId: "th1", thread: "t1", audience: ["ana", "ben"] });
  const narrow = await a.post({ operationId: "n1", thread: "t1", audience: ["ana"], body: { text: "x" } });
  assert.equal(narrow.code, "post_reaches_whole_thread");
  const m = await a.post({ operationId: "m1", thread: "t1", audience: ["ana", "ben"], body: { text: "x" } });
  await a.post({ operationId: "a1", thread: "t1", kind: "attachment", audience: ["ana"], parents: [m.id], body: { ref: { part: "minute:d1" } } });
  await a.post({ operationId: "r1", thread: "t1", kind: "reaction", audience: ["ana", "ben"], parents: [m.id], body: { reaction: "+1" } });
  assert.deepEqual(host.calls.filter((c) => c.part === "message:m1").map((c) => [c.action, c.expectedRevision]), [["post", 0], ["attach", 1], ["react", 2]]);
});
