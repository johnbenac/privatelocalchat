// Where an on-device image model's files are kept and where they come from: the two things the shared file-set installer (runtime/providers/file-set-installer.mjs) asks of
// its consumer. Nothing here knows about Tiny SD or the page.
//   createOpfsFileSetStore   the browser's private storage (OPFS): one folder per set, the file's own relative path inside it, a streaming writer with an atomic commit
//   createHttpSource         a base address (the configured model source) and ranged requests
//   hasher, sha256Hex        SHA-256 through the vendored noble-hashes (synchronous update, as the installer requires)
// Writing uses FileSystemFileHandle.createWritable(): the bytes land in a swap file and only close() publishes them, so a reader sees the whole file or the old one. A browser
// without createWritable cannot keep these files (`storeAvailable()` says so, and the row says "Not available in this browser").
import { sha256 } from "../../runtime/providers/vendor/noble-hashes/2.4.0/sha2.js";

const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
export const hasher = () => { const h = sha256.create(); return { update: (b) => { h.update(b); }, digest: async () => hex(h.digest()) }; };
export const sha256Hex = async (bytes) => hex(sha256(bytes));

const isMissing = (e) => e?.name === "NotFoundError";
const sourceError = (message, code, extra = {}) => Object.assign(new Error(message), { name: "SourceError", code, ...extra });
const folderOf = (setId) => String(setId).replace(/[^A-Za-z0-9._-]/g, "_");
/** The folder a set is kept in under the store's own folder (what an engine that reads the files itself needs to find them). */
export const setFolderOf = folderOf;

/** Whether this browser can keep the files: private storage with a writer that publishes on close. */
export function storeAvailable(env = globalThis) {
  return typeof env.navigator?.storage?.getDirectory === "function" && typeof env.FileSystemFileHandle?.prototype?.createWritable === "function";
}

/** The streaming store of the file-set installer over OPFS. `getRoot()` returns the origin's directory handle (tests pass a fake). */
export function createOpfsFileSetStore({ getRoot = () => globalThis.navigator.storage.getDirectory(), dirName = "plc-image-models" } = {}) {
  const base = async (create) => { try { return await (await getRoot()).getDirectoryHandle(dirName, { create }); } catch (e) { if (!create && isMissing(e)) return null; throw e; } };
  const setDir = async (setId, create) => { const b = await base(create); if (!b) return null; try { return await b.getDirectoryHandle(folderOf(setId), { create }); } catch (e) { if (!create && isMissing(e)) return null; throw e; } };
  // the directory that holds `name` and the file's last path segment
  async function locate(setId, name, create) {
    let dir = await setDir(setId, create);
    if (!dir) return null;
    const parts = name.split("/");
    for (const seg of parts.slice(0, -1)) {
      try { dir = await dir.getDirectoryHandle(seg, { create }); } catch (e) { if (!create && isMissing(e)) return null; throw e; }
    }
    return { dir, leaf: parts.at(-1) };
  }
  async function fileOf(setId, name) {
    const at = await locate(setId, name, false);
    if (!at) return null;
    try { return await (await at.dir.getFileHandle(at.leaf)).getFile(); } catch (e) { if (isMissing(e)) return null; throw e; }
  }
  async function walk(dir, prefix, out) {
    for await (const [entry, handle] of dir.entries()) {
      if (handle.kind === "directory") await walk(handle, prefix + entry + "/", out);
      else { const size = (await handle.getFile()).size; if (size > 0) out.push({ name: prefix + entry, bytes: size }); } // a zero-length file is a write that has not finished
    }
  }
  return {
    async list(setId) { const dir = await setDir(setId, false), out = []; if (dir) await walk(dir, "", out); return out; },
    async read(setId, name) { const f = await fileOf(setId, name); return f ? new Uint8Array(await f.arrayBuffer()) : null; },
    async readStream(setId, name) { const f = await fileOf(setId, name); return f ? f.stream() : null; },
    async write(setId, name, bytes) {
      const at = await locate(setId, name, true), w = await (await at.dir.getFileHandle(at.leaf, { create: true })).createWritable();
      try { await w.write(bytes); await w.close(); } catch (e) { try { await w.abort(); } catch { /* already closed */ } throw e; }
    },
    // a staged writer: append() consumes the chunk before it resolves, only commit() publishes, abort() drops the stage
    async openWrite(setId, name) {
      const at = await locate(setId, name, true);
      let existed = true;
      try { await at.dir.getFileHandle(at.leaf); } catch (e) { if (!isMissing(e)) throw e; existed = false; }
      const w = await (await at.dir.getFileHandle(at.leaf, { create: true })).createWritable();
      let finished = false;
      return {
        async append(chunk) { await w.write(chunk); },
        async commit() { await w.close(); finished = true; },
        // a write that never finished leaves nothing behind, not even the empty placeholder the browser makes when a new file is opened for writing
        async abort() {
          if (finished) return; finished = true;
          try { await w.abort(); } catch { /* already closed */ }
          if (!existed) { try { await at.dir.removeEntry(at.leaf); } catch { /* gone, or a newer write took the name */ } }
        },
      };
    },
    async remove(setId, name) {
      if (name === undefined) { const b = await base(false); if (!b) return; try { await b.removeEntry(folderOf(setId), { recursive: true }); } catch (e) { if (!isMissing(e)) throw e; } return; }
      const at = await locate(setId, name, false);
      if (!at) return;
      try { await at.dir.removeEntry(at.leaf); } catch (e) { if (!isMissing(e)) throw e; }
    },
    /** Bytes of the complete files of a set (what Remove frees). */
    async size(setId) { return (await this.list(setId)).reduce((n, f) => n + f.bytes, 0); },
  };
}

// The installer takes a chunk only when its backing buffer is within MAX_FILE_SET_CHUNK_BYTES. Some browsers (Safari) hand a fetch body over in views of a larger
// buffer, so the body is passed on in pieces that own their bytes: a chunk that already fits goes through untouched, any other is copied out in slices of at most
// PIECE bytes. Pull-based, so the installer's backpressure still reaches the network, and a cancel reaches the response.
const PIECE = 1024 * 1024;
// the installer's chunk limit, copied and not imported (this module stays free of the installer; tests/image-files.test.mjs keeps the two equal)
export const CHUNK_LIMIT = 8 * 1024 * 1024;
export function boundedChunks(body, limit = CHUNK_LIMIT, piece = Math.min(PIECE, limit)) {
  if (!body?.getReader) return body;
  const reader = body.getReader();
  let pending = null, at = 0;
  return new ReadableStream({
    async pull(controller) {
      for (;;) {
        if (pending) {
          if (at >= pending.byteLength) { pending = null; continue; }
          const end = Math.min(at + piece, pending.byteLength);
          controller.enqueue(pending.slice(at, end)); at = end; return;
        }
        const { done, value } = await reader.read();
        if (done) { controller.close(); return; }
        if (!(value instanceof Uint8Array)) { controller.enqueue(value); return; } // the installer names the bad chunk itself
        if (value.byteLength === 0) continue;
        if (value.buffer.byteLength <= limit) { controller.enqueue(value); return; }
        pending = value; at = 0;
      }
    },
    cancel(reason) { pending = null; return reader.cancel(reason); },
  });
}

/** The source: `base()` is the folder address (read per request, so a changed model source is honoured), ranged requests resume a cut-off file. */
export function createHttpSource({ base, fetchImpl = (...a) => globalThis.fetch(...a), connectTimeoutMs = 30000 } = {}) {
  return {
    async open({ name, offset = 0, signal }) {
      const root = base(), url = (root.endsWith("/") ? root : root + "/") + name.split("/").map(encodeURIComponent).join("/");
      const ac = new AbortController();
      let timedOut = false;
      const onAbort = () => ac.abort(signal.reason);
      signal?.addEventListener("abort", onAbort, { once: true });
      if (signal?.aborted) ac.abort(signal.reason);
      const timer = setTimeout(() => { timedOut = true; ac.abort(); }, connectTimeoutMs);
      let response;
      try { response = await fetchImpl(url, { signal: ac.signal, ...(offset > 0 ? { headers: { Range: `bytes=${offset}-` } } : {}) }); }
      catch (e) {
        if (timedOut) throw Object.assign(new Error(`No answer from the download server after ${Math.round(connectTimeoutMs / 1000)} s (connection timed out)`), { name: "TimeoutError", code: "connect-timeout" });
        throw e;
      } finally { clearTimeout(timer); signal?.removeEventListener("abort", onAbort); }
      if (!response.ok) throw Object.assign(new Error(`HTTP ${response.status} for ${name}`), { status: response.status });
      if (offset > 0 && response.status === 206) {
        const from = Number(/^bytes (\d+)-/.exec(response.headers.get("content-range") || "")?.[1]);
        if (from !== offset) { try { await response.body?.cancel(); } catch { /* ignore */ } throw sourceError(`${name}: the server started at ${from}, not ${offset}`, "bad-range"); }
        return { body: boundedChunks(response.body), offset };
      }
      return { body: boundedChunks(response.body), offset: 0 }; // a whole file: the installer starts the file again
    },
  };
}
