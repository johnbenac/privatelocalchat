// SPDX-License-Identifier: AGPL-3.0-only
// T2372 / MT2: the live meeting conversation and capture-source adapter, PLC's side. Pure: no DOM, no network, nothing read at import.
// Everything outside it is a port the host page hands in:
//   control  the Platform room control (T2371): admit, leave, registerSource, command, acknowledge, snapshot, subscribe
//   media    the Platform source media (T2518): mediaGrant, listenGrant (optional; a meeting works with the room absent)
//   tracks   this browser's own capture: stop(key, command) -> { point, at } (the browser can stop only its own tracks)
//   posts    the Workspace operation binding: send(post) -> { ok, id } | { ok:false, code }, promote(request) -> { ok, id }
// The adapter holds only the participant's own current session; it never holds an operator or device credential, and nothing it keeps
// reaches a model or provider unless the caller passes an explicit choice (see forModel).

const fail = (code, extra = {}) => ({ ok: false, outcome: "refused", code, ...extra });
const unique = (list) => [...new Set(list)].sort();
const isId = (v) => typeof v === "string" && /^[A-Za-z0-9][A-Za-z0-9._~:+@-]{0,127}$/.test(v);
const intersect = (lists) => unique(lists.reduce((a, b) => a.filter((p) => b.includes(p))));
const KINDS = ["message", "attachment", "reaction", "mention"];
const LOWER = /^[a-z0-9][a-z0-9_.-]{0,39}$/; // the Workspace host port's id form: lower case, at most 40 characters
// Which seat scope each kind of post needs (MT1: chat and attachments are separate scopes).
const NEEDS = { message: "chat", reaction: "chat", mention: "chat", attachment: "attachments" };
const OWN_COMMANDS = ["pause", "stop", "withdraw", "disconnect"];

export function createMeetingAdapter({ control, media = null, tracks, posts, clock = Date.now, newId } = {}) {
  if (!control || !tracks || !posts) throw new TypeError("control, tracks and posts are required");
  let counter = 0;
  const makeId = newId || ((prefix) => `${prefix}-${clock().toString(36)}-${(++counter).toString(36)}`);
  let seat = null;               // { creds:{room,session,token}, participant, scopes:Set, policy, expiresAt, epoch }
  let world = null;              // { room, policyId }: a successor world is never silently re-bound
  let worldChanged = false;
  const sources = new Map();     // key -> { key, source, producer, audience, epoch, sourceToken, state, boundary, enforcement }
  const items = new Map();       // item id -> { id, kind, audience, thread, revision }
  const threads = new Map();     // thread id -> audience (a private thread is opened with its audience; nothing in it may be wider)
  const pending = new Map();     // operationId -> the frozen request of a post that is not yet resolved
  const receipts = new Map();    // operationId -> receipt (idempotent replay)
  const listeners = new Set();
  let unsubscribe = null;
  const emit = (event) => { for (const fn of listeners) { try { fn(event); } catch { /* a listener must not break the adapter */ } } };

  const needSeat = () => (worldChanged ? fail("world_changed", { advice: "world changed, reconnect" }) : seat ? null : fail("not_joined"));

  function bind(result, entry) {
    // `result` is the host's answer to admit(): the seat and the token for this one session, nothing wider.
    seat = {
      creds: { room: result.room, session: result.session, token: result.sessionToken }, participant: result.participant,
      scopes: new Set(result.scopes), policy: result.policy, expiresAt: result.expiresAt, epoch: result.epoch, entry,
    };
    world = { room: result.room, policyId: result.policy?.id };
  }

  function watch() {
    unsubscribe?.();
    const sub = control.subscribe?.({ ...seat.creds }, (event) => onControlEvent(event));
    unsubscribe = sub?.ok ? sub.unsubscribe : null;
  }

  function onControlEvent(event) {
    if (event.type === "policy.changed" && world && event.policy?.id !== world.policyId) worldChanged = true;
    const seen = event.source;                         // the control layer's view of one source (T2371): key, epoch, state, boundary, enforcement
    const row = seen?.key ? sources.get(seen.key) : null;
    if (row && seen.epoch >= row.epoch) {              // a stale event never rewrites a newer epoch
      row.epoch = seen.epoch;
      if (event.type === "source.acknowledged" && seen.boundary) {
        // What ANOTHER holder (the resident, the recorder) reported. It is kept apart from this browser's own track proof, and says who said it.
        row.reported = { producer: seen.boundary.producer, point: seen.boundary.point, at: seen.boundary.at, operationId: event.operationId ?? seen.operationId ?? null, enforcement: seen.enforcement ?? null };
      }
    }
    emit(event);
  }

  /** Present the signed admission the world issued for this person. `entry` is join | late-join | reconnect. */
  function join(assertion) {
    if (worldChanged) return fail("world_changed", { advice: "world changed, reconnect" });
    const result = control.admit(assertion);
    if (!result?.ok) return fail(result?.code || "admission_refused");
    if (world && (world.room !== result.room || world.policyId !== result.policy?.id)) { worldChanged = true; return fail("world_changed", { advice: "world changed, reconnect" }); }
    bind(result, result.entry);
    watch();
    return { ok: true, outcome: "admitted", participant: seat.participant, session: seat.creds.session, entry: seat.entry, scopes: [...seat.scopes].sort(), epoch: seat.epoch };
  }

  /** A person who has a saved connection to a world that has since been replaced is told so and never re-bound by the adapter. */
  function reconnect(assertion) {
    if (!seat && !world) return fail("not_joined");
    const previous = new Map(sources);
    const result = join(assertion);
    if (!result.ok) return result;
    // Every source needs a fresh registration with a fresh grant; the control layer keeps the epoch monotonic, so the preserved
    // source identity returns with a higher epoch and the old token cannot act on it.
    const back = [];
    for (const old of previous.values()) {
      if (old.state === "withdraw" || old.state === "stop") continue; // a stopped source does not resume by itself
      const again = registerSource({ source: old.source, producer: old.producer, audience: old.audience, consent: old.consent, scope: old.scope, operationId: makeId("reg") });
      back.push({ key: old.key, previousEpoch: old.epoch, ok: again.ok, epoch: again.epoch, code: again.code });
    }
    return { ...result, sources: back };
  }

  function leave() {
    const gate = needSeat();
    if (gate) return gate;
    const result = control.leave({ ...seat.creds, intentId: makeId("leave") });
    unsubscribe?.();
    unsubscribe = null;
    if (!result?.ok) return fail(result?.code || "leave_refused");
    seat = null;
    return { ok: true, outcome: "left" };
  }

  // ---- capture sources ------------------------------------------------------------------------------------------------------------
  function registerSource({ source, producer, audience, consent, scope = "audio", operationId }) {
    const gate = needSeat();
    if (gate) return gate;
    if (!isId(source) || !isId(producer) || !isId(consent) || !Array.isArray(audience) || !audience.length || !audience.every(isId)) return fail("bad_request");
    const result = control.registerSource({ ...seat.creds, intentId: operationId || makeId("reg"), source, producer, scope, audience: unique(audience), consent });
    if (!result?.ok) return fail(result?.code || "registration_refused");
    const key = result.row?.key ?? `${seat.creds.room}/${seat.participant}/${source}`;
    const row = { key, source, producer, audience: unique(audience), consent, scope, epoch: result.row?.epoch ?? 1, sourceToken: result.sourceToken, state: "live", boundary: null, enforcement: null };
    sources.set(key, row);
    return { ok: true, outcome: "registered", key, epoch: row.epoch, audience: row.audience };
  }

  /** The media this person sends for one source: the grant is for the current live epoch only. */
  function mediaFor(key) {
    const row = sources.get(key);
    if (!row || !media) return fail(media ? "unknown_source" : "no_media");
    return media.mediaGrant({ key, sourceToken: row.sourceToken });
  }

  /**
   * Pause, stop, withdraw or disconnect ONE of this person's sources. The command goes to the control layer, and this browser stops its own
   * track and says so. The acknowledgement names where enforcement happened: "this browser's track", never another device or the recorder.
   */
  async function controlSource(key, command, { operationId } = {}) {
    const gate = needSeat();
    if (gate) return gate;
    const row = sources.get(key);
    if (!row) return fail("unknown_source");
    if (!OWN_COMMANDS.includes(command)) return fail("bad_request");
    const opId = operationId || makeId("op");
    const issued = control.command({ ...seat.creds, intentId: opId, key, epoch: row.epoch, command });
    if (!issued?.ok) return fail(issued?.code || "command_refused", { key });
    const next = issued.row ?? {};
    row.state = command;
    row.epoch = next.epoch ?? row.epoch + 1;
    const stopped = await tracks.stop(key, command);
    if (!stopped?.point) return { ok: true, outcome: "pending", key, operationId: opId, enforcement: null };   // pending stays pending
    const ack = control.acknowledge({ key, operationId: opId, epoch: row.epoch - 1, producer: row.producer, boundary: stopped.point, at: stopped.at ?? clock(), sourceToken: row.sourceToken });
    if (!ack?.ok) return { ok: true, outcome: "pending", key, operationId: opId, enforcement: null, code: ack?.code };
    row.boundary = { point: stopped.point, at: stopped.at ?? clock(), producer: row.producer };
    row.enforcement = { where: "this-browser-track", point: stopped.point };
    return { ok: true, outcome: ack.settled === false ? "late" : "enforced", key, operationId: opId, enforcement: row.enforcement, settled: ack.settled !== false };
  }

  // ---- conversation ---------------------------------------------------------------------------------------------------------------
  function known(id) { return items.get(id) ?? null; }

  /**
   * message.send / reply / reaction / mention / attachment.add with the exact recipient set and an operation ID.
   * A reply or derived attachment can only narrow its parents' audience; a wider one is refused, never clamped. Returns a receipt:
   * posted | refused | unresolved. The same operationId always returns the same receipt.
   */
  async function post({ operationId, thread, kind = "message", audience, parents = [], body }) {
    const gate = needSeat();
    if (gate) return gate;
    const opId = operationId || makeId("post");
    const prior = receipts.get(opId);
    // An unresolved post is retried by sending the FROZEN original request again (same operationId, same expectedRevision), never a rebuilt one.
    if (prior?.outcome === "unresolved" && pending.has(opId)) return finishPost(opId, pending.get(opId));
    if (prior) return { ...prior, replayed: true };
    const settle = (receipt) => { receipts.set(opId, receipt); return receipt; };
    if (!KINDS.includes(kind) || !isId(thread) || !Array.isArray(audience) || !audience.length || !audience.every(isId)) return settle({ ...fail("bad_request"), operationId: opId });
    if (!seat.scopes.has(NEEDS[kind])) return settle({ ...fail("scope_not_granted"), operationId: opId });
    const wanted = unique(audience);
    // The sender is always inside what they send; private audience follows every parent.
    if (!wanted.includes(seat.participant)) return settle({ ...fail("sender_not_in_audience"), operationId: opId });
    const parentItems = parents.map(known);
    if (parentItems.some((p) => !p)) return settle({ ...fail("unknown_parent"), operationId: opId });
    if (parentItems.some((p) => p.thread !== thread)) return settle({ ...fail("parent_in_other_thread"), operationId: opId });
    if (parentItems.length) {
      const ceiling = intersect(parentItems.map((p) => p.audience));
      if (!wanted.every((p) => ceiling.includes(p))) return settle({ ...fail("audience_wider_than_parents", { ceiling }), operationId: opId });
    }
    const ceilingOfThread = threads.get(thread);
    if (ceilingOfThread && !wanted.every((p) => ceilingOfThread.includes(p))) return settle({ ...fail("audience_wider_than_thread", { ceiling: ceilingOfThread }), operationId: opId });
    // A plain post reaches the whole thread: never report narrower recipients than were delivered. Narrowing is a reply; an exact set is a private thread.
    if (ceilingOfThread && !parentItems.length && (kind === "message" || kind === "mention") && (wanted.length !== ceilingOfThread.length || !wanted.every((p, i) => p === ceilingOfThread[i]))) return settle({ ...fail("post_reaches_whole_thread", { audience: ceilingOfThread }), operationId: opId });
    const request = { meeting: seat.creds.room, operationId: opId, thread, audience: wanted, parents: [...parents], kind, expectedRevision: parentItems[0]?.revision ?? 0, ...(body !== undefined ? { body } : {}) };
    pending.set(opId, { request, kind, wanted, thread, parents: [...parents] });
    return finishPost(opId, pending.get(opId));
  }

  async function finishPost(opId, { request, kind, wanted, thread, parents }) {
    const settle = (receipt) => { receipts.set(opId, receipt); return receipt; };
    let sent;
    try { sent = await posts.send(request); } catch { sent = null; }
    if (!sent) return settle({ ok: false, outcome: "unresolved", operationId: opId, advice: "Retry with the same operationId; the same request is sent again." });
    pending.delete(opId);
    if (!sent.ok) return settle({ ...fail(sent.code || "post_refused"), operationId: opId });
    // Report what the host says it delivered, never what was asked for: a narrower claim than the delivery would be a false privacy statement.
    const delivered = Array.isArray(sent.audience) && sent.audience.length ? unique(sent.audience) : wanted;
    const differs = delivered.length !== wanted.length || delivered.some((p, i) => p !== wanted[i]);
    if (kind !== "reaction") items.set(sent.id, { id: sent.id, kind, audience: delivered, thread, revision: sent.revision ?? 1 });
    const parent = parents.length ? known(parents[0]) : null;
    if ((kind === "reaction" || kind === "attachment") && parent) parent.revision = sent.parentRevision ?? sent.revision ?? parent.revision; // the parent message moves on when something is added to it
    return settle({ ok: true, outcome: "posted", operationId: opId, id: sent.id, audience: delivered, ...(differs ? { audienceDiffers: true, requested: wanted } : {}), thread, kind });
  }

  /** thread.open: a meeting thread (everyone present) or a private one with its exact audience, which every later post must stay inside. */
  async function openThread({ operationId, thread, audience = null }) {
    const gate = needSeat();
    if (gate) return gate;
    const opId = operationId || makeId("thread");
    const prior = receipts.get(opId);
    if (prior) return { ...prior, replayed: true };
    if (!LOWER.test(thread || "")) return fail("bad_request");
    const priv = Array.isArray(audience);
    if (priv && (!audience.length || !audience.every(isId) || !audience.includes(seat.participant))) return fail("bad_request");
    if (!seat.scopes.has("chat")) return fail("scope_not_granted");
    let sent;
    try { sent = await posts.send({ meeting: seat.creds.room, operationId: opId, thread, kind: "thread", audience: priv ? unique(audience) : [seat.participant], parents: [], body: { private: priv } }); } catch { sent = null; }
    const receipt = !sent ? { ok: false, outcome: "unresolved", operationId: opId }
      : sent.ok ? { ok: true, outcome: "posted", operationId: opId, id: thread, audience: priv ? unique(audience) : null, thread, kind: "thread" }
      : { ...fail(sent.code || "thread_refused"), operationId: opId };
    receipts.set(opId, receipt);
    if (receipt.ok && priv) threads.set(thread, receipt.audience);
    return receipt;
  }

  /** A thread this adapter did not open (a late join): load its audience from the host's view so later posts are held to it. */
  function observeThread({ thread, audience }) {
    if (!LOWER.test(thread || "") || !Array.isArray(audience) || !audience.includes(seat?.participant)) return fail("not_visible");
    threads.set(thread, unique(audience));
    return { ok: true };
  }

  /** Record an item that arrived from someone else, so a reply to it inherits its audience. Only what the host says this person may see. */
  function observe({ id, kind, audience, thread }) {
    if (!isId(id) || !isId(thread) || !Array.isArray(audience) || !audience.includes(seat?.participant)) return fail("not_visible");
    items.set(id, { id, kind, audience: unique(audience), thread });
    return { ok: true };
  }

  /** Promotion to common minutes or requests: a separate grant, a new ID, and a receipt from the Workspace binding. */
  async function promote({ id, to, grantId, requester, operationId, part, expectedRevision }) {
    const gate = needSeat();
    if (gate) return gate;
    const item = known(id);
    if (!item) return fail("unknown_item");
    if (!isId(grantId) || !isId(requester) || !Array.isArray(to) || !to.length || !to.every(isId)) return fail("bad_request");
    if (requester !== seat.participant) return fail("requester_not_self");
    const opId = operationId || makeId("promote");
    const prior = receipts.get(opId);
    if (prior) return { ...prior, replayed: true };
    if (opId === id || items.has(opId)) return fail("id_not_new");
    let sent;
    try { sent = await posts.promote({ id: opId, from: id, to: unique(to), grantId, requester, meeting: seat.creds.room, part: part ?? null, expectedRevision }); } catch { sent = null; }
    const receipt = !sent ? { ok: false, outcome: "unresolved", operationId: opId }
      : sent.ok ? { ok: true, outcome: "promoted", operationId: opId, id: sent.id ?? opId, from: id, to: unique(to) }
      : { ...fail(sent.code || "promotion_refused"), operationId: opId };
    receipts.set(opId, receipt);
    if (receipt.ok) items.set(receipt.id, { id: receipt.id, kind: "message", audience: unique(to), thread: item.thread });
    return receipt;
  }

  /** Nothing from a private exchange reaches a model or provider except by the person's explicit choice for that item. */
  function forModel(id, { explicit } = {}) {
    const item = known(id);
    if (!item) return fail("unknown_item");
    if (explicit !== true) return fail("explicit_choice_required");
    return { ok: true, id, audience: item.audience };
  }

  return {
    join, reconnect, leave, registerSource, mediaFor, controlSource, openThread, observeThread, post, observe, promote, forModel,
    onEvent(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    source: (key) => { const r = sources.get(key); return r ? { key: r.key, state: r.state, epoch: r.epoch, boundary: r.boundary, enforcement: r.enforcement, reported: r.reported ?? null, audience: [...r.audience] } : null; },
    /** The exact operation, message, source and participant mappings this adapter holds, for the retained record. No bodies, no tokens. */
    mappings: () => ({
      meeting: seat?.creds.room ?? world?.room ?? null, participant: seat?.participant ?? null, session: seat?.creds.session ?? null,
      operations: [...receipts.values()].map((r) => ({ operationId: r.operationId, outcome: r.outcome, id: r.id ?? null, code: r.code ?? null, audience: r.audience ?? null })),
      items: [...items.values()].map((i) => ({ id: i.id, kind: i.kind, thread: i.thread, audience: [...i.audience] })),
      sources: [...sources.values()].map((r) => ({ key: r.key, source: r.source, producer: r.producer, epoch: r.epoch, state: r.state, audience: [...r.audience], browser: r.boundary ? { ...r.boundary, where: r.enforcement?.where } : null, reported: r.reported ?? null })),
    }),
    state: () => ({ joined: Boolean(seat), worldChanged, participant: seat?.participant ?? null, scopes: seat ? [...seat.scopes].sort() : [], sources: [...sources.keys()] }),
  };
}
