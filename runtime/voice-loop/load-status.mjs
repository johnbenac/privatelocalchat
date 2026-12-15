// SPDX-License-Identifier: AGPL-3.0-only
// The words for loading a model or a voice, one vocabulary for every download. Copied in shape from Private Local Chat's chat/models/models-view.mjs (stateLine, sizeText):
// states none / downloading / testing / downloaded / loading / loaded / busy / failed. Pure: no page code.

export const sizeText = (n) => (n >= 1e9 ? (n / 1e9).toFixed(2) + " GB" : n >= 1e6 ? (n / 1e6 < 10 ? (n / 1e6).toFixed(1) : Math.round(n / 1e6)) + " MB" : Math.max(1, Math.round((n || 0) / 1e3)) + " KB");

/** vm: { state, sizeBytes?, bytesOnDevice?, progress? (0..1), progressNote?, error? } */
export function stateLine(vm) {
  switch (vm.state) {
    case "none": return "Not downloaded" + (vm.sizeBytes ? " (" + sizeText(vm.sizeBytes) + ")" : "");
    case "downloading": return vm.progressNote || (vm.progress != null ? "Downloading " + Math.round(vm.progress * 100) + "%" : "Downloading…");
    case "testing": return "Testing on this device…";
    case "downloaded": return "Downloaded" + (vm.bytesOnDevice || vm.sizeBytes ? " (" + sizeText(vm.bytesOnDevice || vm.sizeBytes) + ")" : "") + " · not in memory";
    case "loading": return "Loading into memory…";
    case "loaded": return "In memory, ready";
    case "busy": return "Working now";
    case "failed": return "Failed" + (vm.error ? ": " + String(vm.error).replace(/[.\s]*$/, "") : "") + ". Tap to try again.";
    default: return "";
  }
}
