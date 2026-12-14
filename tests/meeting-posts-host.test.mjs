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
  assert.equal(itemId("Post-ABC_1"), "post-abc_1");
  assert.equal(itemId("x".repeat(60)).length, 40);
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
  assert.deepEqual(host.calls[1].input, { thread: "t1", text: "hi", mentions: ["ben"] });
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
  const host = fakeHost(), a = make(host);
  const m = await a.post({ operationId: "m1", thread: "t1", audience: ["ana", "ben"], body: { text: "x" } });
  const refused = await a.promote({ id: m.id, to: ["ana", "ben"], grantId: "gr1", requester: "ana", operationId: "p1" });
  assert.equal(refused.code, "message_promotion_unsupported");
  const ok = await a.promote({ id: m.id, to: ["ana", "ben"], grantId: "gr1", requester: "ana", operationId: "p2", part: "minute:a1" });
  assert.equal(ok.outcome, "promoted");
  assert.deepEqual(host.calls.at(-1).input, { newId: "p2", to: ["ana", "ben"], grantId: "gr1" });
});
