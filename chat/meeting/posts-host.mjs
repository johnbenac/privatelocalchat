// SPDX-License-Identifier: AGPL-3.0-only
// T2372: the `posts` port of the meeting adapter, bound to the Workspace host port (Workspace 7159a2d, docs/t2375.md sections 1, 2, 5):
//   hostPort.dispatch({ action, operationId, expectedRevision, part, input }) -> { status: committed|refused|conflicted|unknown|read, ... }
// Parts are `kind:id` with ids matching ^[a-z0-9][a-z0-9_.-]{0,39}$; a creating action names the new item's part with expectedRevision 0.
// Pure: the host port is passed in. Nothing here holds a credential; the server binds actor and resource inside the host port.

const ID = /^[a-z0-9][a-z0-9_.-]{0,39}$/;
const refused = (code, extra = {}) => ({ ok: false, code, ...extra });

/** Workspace item ids are lower case and at most 40 characters; derive one from the operation ID so a retry reaches the same item. */
export function itemId(operationId) {
  const raw = String(operationId);
  const base = raw.toLowerCase().replace(/[^a-z0-9_.-]/g, "-").replace(/^[^a-z0-9]+/, "");
  if (!base) return null;
  if (base === raw && base.length <= 40) return ID.test(base) ? base : null;
  // Changed or cut: add a short hash of the original so two long or odd operation IDs never share an item (FNV-1a, 32 bits).
  let h = 0x811c9dc5;
  for (const ch of raw) h = Math.imul(h ^ ch.codePointAt(0), 0x01000193) >>> 0;
  const id = base.slice(0, 31) + "-" + h.toString(36).padStart(7, "0");
  return ID.test(id) ? id : null;
}

function outcome(result, id) {
  switch (result?.status) {
    case "committed": return { ok: true, id, revision: result.partRevision ?? 1, ...(Array.isArray(result.audience) ? { audience: result.audience } : {}) };
    case "refused": return refused(result.reason || "refused");
    case "conflicted": return refused(result.reason || "conflicted", { currentRevision: result.currentRevision });
    default: return null; // unknown (storage) or no answer: unresolved, retried with the same operation ID
  }
}

export function createHostPosts(hostPort) {
  if (typeof hostPort?.dispatch !== "function") throw new TypeError("a host port with dispatch() is required");
  const run = async (request) => { try { return await hostPort.dispatch(request); } catch { return null; } };

  return {
    /** The adapter's post request -> thread / post / reply / react / attach. Mentions are a field of a post and never add recipients. */
    async send(request) {
      const { operationId, thread, kind, audience, parents = [], body = {}, expectedRevision = 0 } = request;
      const id = itemId(operationId);
      if (!id || !ID.test(thread)) return refused("invalid_request");
      if (kind === "thread") {
        const input = body.private === false ? { kind: "meeting" } : { kind: "private", audience };
        return outcome(await run({ action: "thread", operationId, expectedRevision: 0, part: "thread:" + thread, input }), thread);
      }
      if (kind === "message" || kind === "mention") {
        const input = { thread, text: body.text, audience, ...(body.mentions ? { mentions: body.mentions } : {}), ...(body.links ? { links: body.links } : {}) };
        if (parents.length) {
          const reply = { to: parents[parents.length - 1], text: body.text, audience };      // audience may only narrow
          return outcome(await run({ action: "reply", operationId, expectedRevision: 0, part: "message:" + id, input: reply }), id);
        }
        return outcome(await run({ action: "post", operationId, expectedRevision: 0, part: "message:" + id, input }), id);
      }
      if (kind === "reaction") {
        if (!parents.length) return refused("invalid_request");
        return outcome(await run({ action: "react", operationId, expectedRevision, part: "message:" + parents[0], input: { reaction: body.reaction } }), parents[0]);
      }
      if (kind === "attachment") {
        if (!parents.length || !body.ref) return refused("invalid_request");
        return outcome(await run({ action: "attach", operationId, expectedRevision, part: "message:" + parents[0], input: { id, ref: body.ref, audience } }), id);
      }
      return refused("invalid_request");
    },

    /** Promotion is to minutes only in the Workspace host port today; a message is refused here, never mapped to something else. */
    async promote({ id, from, to, grantId, part, expectedRevision }) {
      if (typeof part !== "string" || !part.startsWith("minute:")) return refused("message_promotion_unsupported", { advice: "Workspace promotes minutes only" });
      const newId = itemId(id);
      if (!newId || !Number.isSafeInteger(expectedRevision) || expectedRevision < 1) return refused("invalid_request", { detail: "promotion needs the current minute revision, never zero" });
      return outcome(await run({ action: "promote", operationId: id, expectedRevision, part, input: { newId, to, grantId } }), newId);
    },
  };
}
