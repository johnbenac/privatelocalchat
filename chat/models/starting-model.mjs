// Which model the model pill shows when the person has not chosen one. The catalogue's starting model (Qwen3.5-2B) is right where its files can be
// had, but a copy that holds other models only (an offline appliance with just the tiny SmolLM2-135M, or a browser that already has one downloaded) would
// show a model that is "Not downloaded" and cannot answer. Then the model that is present stands in, so chat works without a hand-made choice.
//
// This is a computed starting point, never a choice: it is not written to storage (plc.models.v1 holds only what the person chose), a saved choice is never
// replaced, nothing is downloaded, and the connected provider is never involved. Pure apart from the injected `fetcher`.

/** The order a present model is taken in: the same order the preparer prefers an installed model (runtime/providers/auto-tier.mjs). */
export const STARTING_ORDER = Object.freeze(["light", "granite", "mini", "nano", "default"]);

/**
 * The tier to show instead of the selected one, or null to leave things as they are.
 *  selection  {tier, chosenBy}: the host's selection; anything chosen by the person (chosenBy "human") is never replaced
 *  installed  tier -> true when its files are saved on this device
 *  served     tier -> true when the configured model source (this copy's own host) has its files
 *  supported  (tier) => can this device run it
 *  exclude    tiers never taken (the person's registered private model)
 */
export function chooseStartingTier({ selection, installed = {}, served = {}, supported = () => true, exclude = [], order = STARTING_ORDER } = {}) {
  if (!selection?.tier || selection.chosenBy === "human") return null;
  if (installed[selection.tier] || served[selection.tier]) return null;
  const usable = order.filter((t) => t !== selection.tier && !exclude.includes(t) && supported(t));
  return usable.find((t) => installed[t]) ?? usable.find((t) => served[t]) ?? null;
}

const PROBE_MS = 2500;

/** The promise's answer, or a rejection after `ms`, even when the fetcher ignores its abort signal. */
function withinTime(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("timed out")), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/**
 * Which tiers does this copy's own host serve? Only a source on the page's own origin is asked (an appliance or a self-hosted copy): a source elsewhere is never
 * contacted for this, so a normal site makes no extra request. A tier counts when its first and its largest file answer a HEAD request, and the size agrees where the
 * server states one. Downloads still check every file against its pin; this only decides what to show.
 *   tierFiles  (tier) => [{url, bytes, scope}]
 */
export async function probeServedTiers({ tiers, tierFiles, origin, fetcher = fetch, timeoutMs = PROBE_MS }) {
  const result = {};
  await Promise.all(tiers.map(async (tier) => {
    result[tier] = false;
    try {
      const files = tierFiles(tier).filter((f) => f.scope !== "webllm/wasm");
      if (!files.length) return;
      const largest = files.reduce((a, b) => (b.bytes > a.bytes ? b : a));
      const picks = [...new Set([files[0], largest])];
      const urls = picks.map((f) => new URL(f.url, origin));
      if (urls.some((u) => u.origin !== origin)) return;
      const answers = await Promise.all(urls.map((u) => withinTime(fetcher(u.href, { method: "HEAD", cache: "no-store", signal: AbortSignal.timeout(timeoutMs) }), timeoutMs)));
      result[tier] = answers.every((r, i) => {
        if (!r.ok) return false;
        const length = r.headers.get("content-length");
        return length === null || r.headers.get("content-encoding") || Number(length) === picks[i].bytes;
      });
    } catch { /* unreachable or offline: not served */ }
  }));
  return result;
}
