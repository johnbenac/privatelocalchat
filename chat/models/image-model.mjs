// The page's side of the on-device image model (Tiny SD): choose it, download it, check it, remove it. It joins three shared pieces and adds nothing of its own:
//   the file-set installer   (runtime/providers/file-set-installer.mjs: sha256-verified files, the unet's two parts joined and checked, resume, remove)
//   the download recovery    (runtime/providers/prepare-device.mjs: one durable request, a Web Lock, offline and another-tab phases, a bounded retry for the image kind)
//   the device policy        (runtime/providers/device-policy.mjs: no WebGPU is the only thing that stops it; everything else is advice with the number behind it)
// This card does not draw and does not load the engine: `loadState` is always "unloaded" here, and the memory manager's resident for this model is chat/models/image-resident.mjs.
//
//   const image = createImageModel({ files, source, getEnv, storage, ask });
//   await image.init();                    // inspect the saved files, arm the recovery (a download left pending by a reload goes on by itself)
//   image.subscribe((snap) => ...);        // the snapshot (below) on every change; chat/models/models-view.mjs turns it into a row
//   await image.download();                // asks first (the size and the licence notice), then fetches; resolves when the request is made
//   await image.remove();                  // -> { freedBytes }
//
// Everything the page owns is passed in (no globals): `files` and `source` (chat/models/image-files.mjs), `getEnv()` (the capability probe's record), `storage` for the one
// download-request key, `ask(title, message, label)` (the page's own dialog, never the browser's), and the clock and lock for tests.
import { createFileSetHost, setIdOf } from "../../runtime/providers/file-set-installer.mjs";
import { createDownloadRecovery } from "../../runtime/providers/prepare-device.mjs";
import { deviceVerdict } from "../../runtime/providers/device-policy.mjs";
import { hasher, sha256Hex } from "./image-files.mjs";
import { TINY_SD_REF, TINY_SD_LICENCE, TINY_SD_LICENCE_FILE, tinySdManifest } from "./image-manifest.mjs";
import { webKitBrowser } from "../pictures/pictures-model.mjs";

/** The storage key of the pending download request (classified in chat/vault/key-classes.mjs), and the Web Lock name that keeps two tabs from downloading at once. */
export const IMAGE_INTENT_KEY = "plc.imageDownloadIntent.v1";
export const IMAGE_LOCK_NAME = "plc:image-download:v1";
const GB = (n) => (n / 1e9).toFixed(2) + " GB";

/** What the person is told before the first byte: the size and where the files go, that nothing leaves the device, and the licence. Never "free" or "fast". */
export function consentText({ label, downloadBytes, remainingBytes }) {
  const left = remainingBytes > 0 && remainingBytes < downloadBytes ? `${GB(remainingBytes)} still to download (${GB(downloadBytes)} in all)` : `The download is ${GB(downloadBytes)}`;
  return `${label} draws pictures on this device. ${left}, and it is saved in this browser. Your prompts and pictures are not sent anywhere. ` +
    `${label} is licensed under ${TINY_SD_LICENCE}: its use restrictions apply to everyone who uses it, and the licence text is saved beside the files.`;
}

// The shared policy gates only on WebGPU. Tiny SD's engine also refuses an adapter without 16-bit shader numbers (chat/pictures/picture-worker.mjs), and in Safari on a
// Mac the drawing ended the page 2 of 2 times, so in both the model is not offered: no 1.09 GB download that can never draw. The other advice stays advice.
export function canRun(verdict, userAgent = "") {
  if (!verdict || verdict.ok === false) return verdict;
  if (verdict.advisory?.some((a) => a.code === "no-shader-f16")) return { ...verdict, ok: false, reason: "no-shader-f16" };
  if (webKitBrowser(userAgent)) return { ...verdict, ok: false, reason: "safari" };
  return verdict;
}

export function createImageModel({
  manifest = tinySdManifest(), files, source, getEnv = async () => ({}), userAgent = () => globalThis.navigator?.userAgent || "", maxTouchPoints = () => globalThis.navigator?.maxTouchPoints || 0,
  storage, ask = async () => false, filesAvailable = () => true, intentKey = IMAGE_INTENT_KEY, lockName = IMAGE_LOCK_NAME, recoveryOptions = {}, getLoadState = () => "unloaded",
} = {}) {
  if (!files || !source) throw new TypeError("createImageModel needs files and source (chat/models/image-files.mjs)");
  if (!storage) throw new TypeError("createImageModel needs a storage for the download request");
  const ref = manifest.descriptor.resource.id.split("/").pop() || TINY_SD_REF, setId = setIdOf(manifest);
  const host = createFileSetHost({ kind: "image", manifests: { [ref]: manifest }, files, source, sha256: sha256Hex, hasher });
  // This recovery serves the image kind only. Its text slot (host and tiers) is required by the shared code and is never used: it points at the same host, behind a load that does
  // nothing, because "downloaded" must not become "loaded" here (the engine load is T1595 and T1596).
  const quiet = { ...host, load: async () => host.getState() };
  const subs = new Set();
  let recoveryState = { pending: false, phase: "idle" }, verdict = null, envError = null, inspected = false, lastRemoval = null;
  const notify = () => { const s = snapshot(); for (const fn of [...subs]) { try { fn(s); } catch { /* a subscriber's failure is its own */ } } };
  const recovery = createDownloadRecovery({
    host: quiet, storage, intentKey, tiers: [ref], lockName, kinds: { image: { host: quiet, tiers: [ref], installRetry: { maxRetries: 2 } } },
    onState: (s) => { recoveryState = s; notify(); }, beforeInstall: async () => true, ...recoveryOptions,
  });
  recoveryState = recovery.state;
  // when a transfer ends (finished, stopped or failed) read the saved files again, so the row shows what is really kept, not what was there when it began
  let wasBusy = null;
  host.subscribe((s) => { const ended = wasBusy === "install" && !s.busy; wasBusy = s.busy; if (ended) host.inspect(ref).catch(() => {}); else notify(); });

  function snapshot() {
    const s = host.getState(), tier = s.tiers[ref], info = tier.info, remaining = info.remainingBytes;
    const present = Math.max(0, info.downloadBytes - remaining), installed = tier.install.ok === true;
    return {
      ref, kind: "image", label: info.label, setId, licence: TINY_SD_LICENCE,
      sizeBytes: info.downloadBytes, remainingBytes: remaining, bytesOnDevice: present, installed, missing: [...tier.install.missing],
      busy: s.busy, transfer: s.transfer, loadState: getLoadState(), // "ready" only while the memory manager's resident holds the engine (chat/models/image-resident.mjs)
      recovery: { ...recoveryState }, inspected,
      device: verdict ? { ok: verdict.ok, reason: verdict.reason, advisory: verdict.advisory } : null, deviceError: envError, filesAvailable: filesAvailable(), removal: lastRemoval,
    };
  }
  async function judge() {
    try { verdict = canRun(deviceVerdict({ kind: "image", env: await getEnv(), userAgent: userAgent(), maxTouchPoints: maxTouchPoints() }), userAgent()); envError = null; }
    catch (e) { verdict = null; envError = String(e?.message || e); }
  }

  return {
    ref, setId, manifest,
    snapshot, notifyState: notify,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    /** Read what is saved (lengths only, cheap), judge the device, arm the recovery: a request left pending by a reload or another tab goes on by itself. */
    async init() {
      await host.selectTier(ref);
      await host.inspect(ref).catch(() => {}); // a store that cannot be read leaves the set "not downloaded" and says so through filesAvailable
      inspected = true;
      await judge();
      recovery.resume();
      notify();
      return snapshot();
    },
    /** Ask first, then fetch. Resolves `{started:false}` when the person declines or the device cannot run it. Never loads anything. */
    async download() {
      if (!filesAvailable() || verdict?.ok === false) return { started: false, reason: !filesAvailable() ? "no-storage" : verdict.reason };
      const snap = snapshot();
      if (snap.installed) return { started: false, reason: "installed" };
      if (!snap.recovery.pending) {
        const ok = await ask("Download " + snap.label + "?", consentText({ label: snap.label, downloadBytes: snap.sizeBytes, remainingBytes: snap.remainingBytes }), "Download");
        if (!ok) return { started: false, reason: "declined" };
      }
      lastRemoval = null;
      recovery.start(ref, { kind: "image" });
      return { started: true };
    },
    /** Stop a download. Files already verified are kept (a later Download goes on from them). */
    cancel() { recovery.cancel(); host.cancelTransfer(); },
    /** Read every saved file back against its pin; a damaged one is removed. Resolves the names that were removed. */
    async check() {
      const before = new Set(snapshot().missing);
      await host.verify(ref);
      const snap = snapshot();
      return { removed: snap.missing.filter((n) => !before.has(n)), installed: snap.installed };
    },
    /** Free the storage of the set. Says how much was freed (the verified files that were there). */
    async remove() {
      const before = snapshot().bytesOnDevice;
      recovery.cancel();
      await host.remove(ref);
      await host.inspect(ref).catch(() => {});
      lastRemoval = { freedBytes: before, at: Date.now() };
      notify();
      return { freedBytes: before };
    },
    /** The licence text saved beside the weights (null until it is downloaded). */
    async readLicence() {
      const bytes = await files.read(setId, TINY_SD_LICENCE_FILE);
      return bytes ? new TextDecoder().decode(bytes) : null;
    },
    /** The page's signals: a connection that came back, a tab that came back, a request another tab changed. */
    wake() { recovery.wake(); },
    synchronize() { recovery.synchronize(); },
    async refresh() { await host.inspect(ref).catch(() => {}); await judge(); notify(); },
  };
}
