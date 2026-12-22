// "Save model file" (Settings > Models, docs/APP-CONFIG.md): hand the installed file of a one-file model to the browser's download, so the person can carry it to another device and install it
// there with "Select local model files" and "Install selected files", with no model host asked. Pure apart from what is passed in; it writes nothing and keeps no record of what was saved.
//
// A model is offered only when it is ONE file, and its licence lets a copy be passed on, and, where the licence says its text travels with a copy, this app ships that exact text.
import { LICENCE_TEXTS } from "../../runtime/providers/catalog-tiers.mjs";
import { rightsForLicence } from "../../runtime/providers/manifest-view.mjs";
import { sha256OfBlob } from "../../runtime/providers/hash-blob.mjs";
import { createCacheApiBackend } from "../../runtime/providers/cache-api-backend.mjs";

/** The licence text of each model that can be saved: the publisher's own text in ops/cloudflare/licenses/, which the build copies to chat/models/licences/ after checking it against LICENCE_TEXTS. */
export const SHIPPED_LICENCES = Object.freeze({ nano: "smollm2-135m-instruct.txt", mini: "granite-4.0-h-350m.txt" });

const refuse = (code, message) => Object.assign(new Error(message), { name: "ModelFileError", code });
const HEX64 = /^[0-9a-f]{64}$/;

/** The person's own file name, safe to give to a download: no folders or control characters, and the ending the import control looks for. */
function ownFileName(label) {
  const name = String(label || "").replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, "_").replace(/^\.+/, "").trim() || "model";
  return /\.gguf$/i.test(name) ? name : name + ".gguf";
}

/**
 * What saving a model would hand over, or null when it is not offered. `files` is the catalogue's list for the tier ({path, bytes, sha256, url}); `info` its catalogue entry;
 * `own` is true for the person's own GGUF. An owner's gated model (info.provenance "owner-supplied-pinned") is not offered: its terms are between that owner and each person who accepts them.
 */
export function savableModel({ tier, info, files, own = false }) {
  if (!info || files?.length !== 1 || info.provenance === "owner-supplied-pinned") return null;
  const [{ path, bytes, sha256, url, scope }] = files;
  if (scope !== "opfs" || !Number.isSafeInteger(bytes) || !HEX64.test(sha256 ?? "")) return null;
  const model = { tier, label: info.label, bytes, sha256, url };
  if (own) return { ...model, own: true, name: ownFileName(info.label), licence: null, licenceLine: "Licence: not known to this app, because the file is your own" };
  const { redistribution } = rightsForLicence(info.license);
  if (redistribution === "allowed") return { ...model, name: path, licence: null, licenceLine: "Licence: " + info.license };
  if (redistribution !== "allowed-with-notice" || !Object.hasOwn(SHIPPED_LICENCES, tier)) return null;
  return { ...model, name: path, licenceLine: "Licence: " + info.license + ". Its text is saved with the model file",
    licence: { ...LICENCE_TEXTS[tier], name: path.replace(/\.gguf$/i, "") + "-LICENSE.txt", url: new URL("./licences/" + SHIPPED_LICENCES[tier], import.meta.url).href } };
}

/**
 * The name the on-device engine stores a file under: the SHA-1 of the file's catalogue address, "_", and the last part of that address. This repeats urlToFileName in the vendored
 * runtime/providers/vendor/wllama/v1q/wllama.js, because the provider has no call that reads an installed file. tests/model-file-export.test.mjs runs the vendored rule beside this one and fails
 * if they differ.
 */
export async function storedFileName(url) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-1", new TextEncoder().encode(url)));
  return Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") + "_" + url.split("/").pop();
}

/** The installed file as a File or Blob that still reads from storage, or null: in OPFS, else in the Cache API that browsers without OPFS use. */
export async function readInstalledFile(url, { storage = globalThis.navigator?.storage, fallback = createCacheApiBackend() } = {}) {
  const key = await storedFileName(url);
  try {
    const folder = await (await storage.getDirectory()).getDirectoryHandle("cache");
    return await (await folder.getFileHandle(key)).getFile();
  } catch { return fallback.isSupported() ? fallback.read(key) : null; }
}

async function licenceBlob(licence, { fetchFile, hash }) {
  const response = await fetchFile(licence.url).catch(() => null);
  const blob = response?.ok ? await response.blob() : null;
  if (!blob || blob.size !== licence.bytes || await hash(blob) !== licence.sha256) {
    throw refuse("licence-unavailable", "The model's licence text could not be read, so nothing was saved. Reload the app and try again.");
  }
  return blob;
}

/**
 * Check the installed file against its pinned size and SHA-256 (in chunks, in a worker) and hand it over under its original name, with its licence text first when it needs one.
 * `handOver(blob, name)` starts one browser download. Nothing is handed over unless everything checks out.
 */
export async function saveModelFile(model, { handOver, read = readInstalledFile, hash = sha256OfBlob, fetchFile = (url) => fetch(url) }) {
  const file = await read(model.url);
  if (!file) throw refuse("not-installed", `The file of ${model.label} was not found on this device, so nothing was saved.`);
  if (file.size !== model.bytes || await hash(file) !== model.sha256) {
    throw refuse("wrong-bytes", `The copy of ${model.label} on this device is damaged: it does not match its checksum. Nothing was saved. Remove the model and install it again.`);
  }
  const text = model.licence ? await licenceBlob(model.licence, { fetchFile, hash }) : null;
  if (text) await handOver(text, model.licence.name);
  await handOver(file, model.name);
  return { names: [...(text ? [model.licence.name] : []), model.name] };
}

/**
 * Which model the person's selected files are for, so that a fresh device needs no download to choose it first: the current one when the selection has all its files, else the only other model
 * whose files are all there by name, else null. `candidates` is [{tier, files}] with each file's path and, where it has one, its place in a model folder (rel).
 */
export function tierForSelection(selected, candidates, current) {
  const complete = candidates.filter(({ files }) => files.length && files.every((f) => selected.has(f.path) || (f.rel && selected.has(f.rel)))).map(({ tier }) => tier);
  if (complete.includes(current)) return current;
  return complete.length === 1 ? complete[0] : null;
}
