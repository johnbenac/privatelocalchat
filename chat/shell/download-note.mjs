// The download note: one plain sentence above the composer, before anything is asked of another host. While the chosen on-device model is not on this device, a message starts its
// download, so the page says beforehand how large it is and which host it comes from (docs/APP-CONFIG.md). It informs only: no button, no step, nothing to accept.
// The sentence goes away when the model is here, while it is downloading (the progress card speaks then), offline, and with a connected provider.
import { sourceHost } from "../models/source-notice.mjs";

const size = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + " GB" : Math.max(1, Math.round(n / 1e6)) + " MB");

/** The host a language model download asks: the first personal source when the person has one, else the operator's (local-models.js uses the same order). */
export function downloadHost(lm, operatorHost = sourceHost) {
  const own = (lm.modelSources?.() ?? [])[0];
  if (!own) return operatorHost();
  try { return new URL(own.base).host; } catch { return own.label || "your own source"; }
}

/** The sentence for the current state, or "" when no download would start. */
export function downloadSentence(lm, { online = true, operatorHost = sourceHost } = {}) {
  if (!lm || !online || lm.mode !== "local" || !lm.state || lm.state.busy || lm.supported === false || lm.canPrepare === false) return "";
  const info = lm.prepareInfo?.(); // the model a message would prepare, which can differ from the one shown when this device cannot run that one
  if (!info?.modelName || !info.downloadBytes) return "";
  if (lm.state.tiers?.[info.tier]?.install?.ok !== false) return ""; // here already, or not checked yet: say nothing rather than guess
  const host = downloadHost(lm, operatorHost);
  return "Sending a message first downloads the model " + (lm.state.tiers[info.tier].info?.label || info.modelName) + ", " + size(info.downloadBytes) + ", from " + host + ", once. " +
    (host === "this host" ? "What you write stays on this device." : "That host sees the download, not what you write.");
}

export function mountDownloadNote({ h, bar, offline }) {
  const note = h("p", { class: "connection-note", id: "downloadNote", hidden: true });
  bar.parentNode.insertBefore(note, bar);
  function paint() {
    let s = "";
    try { s = downloadSentence(window.localModels, { online: offline.connection.state !== "offline" }); } catch { /* an unreadable source list: Settings, Models says so */ }
    if (note.textContent !== s) note.textContent = s;
    note.hidden = !s;
  }
  offline.connection && offline.subscribe(() => paint());
  window.addEventListener("local-model-state", paint);
  paint();
  return { note, paint };
}
