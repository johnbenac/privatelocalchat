// One installer for the file sets of every kind that has no model host of its own (speech, image, embedding; text keeps the model host). It answers the same questions the download
// recovery and the preparer ask of a text host (getState, selectTier, inspect, install, verify, load, cancelTransfer, restartHost, subscribe), so the same recovery, the same lock
// and the same progress record serve every kind. Nothing here touches a browser: the consumer passes
//   files    where verified files are kept (OPFS in a page, a Map in a test):
//              list(setId)                         -> [{name, bytes}] the COMPLETE files of that set
//              read(setId, name, {signal})         -> Uint8Array, or null when absent
//              write(setId, name, bytes, {bytes, sha256, signal})  atomic: a reader sees the whole file or none; the installer has already checked the digest and
//                                                  a store may check it again
//              remove(setId, name?)                one file, or the whole set when no name is given
//              readStream(setId, name, {signal})  optional reader-based stream of a complete file, or null
//              openWrite(setId, name, {bytes, sha256})  optional staged writer with append(chunk, {signal}), commit(), abort()
//                                                  only commit publishes; append must finish consuming its chunk before resolving
//   source   where the bytes come from (a CDN base, an operator's list, a fixture): open({setId, name, offset, bytes, sha256, signal}) -> {body, offset?}, `body` an
//            reader-based stream of Uint8Array (a legacy store can also use an async iterable). A source that cannot start at `offset` answers `offset: 0`.
//   sha256   (bytes) -> hex, one shot. Both streaming store methods require `hasher()` -> {update(bytes), digest()} with synchronous update.
// Only files the manifest places in scope "opfs" are installed: the "runtime" files are application code the host serves itself. A file is kept only after its length and SHA-256 match
// the pin; a file that does not match is dropped and the install fails (a retry fetches it afresh). Completed files survive any interruption, and a file cut off mid-transfer
// resumes from the invisible staged write or the legacy buffer while this installer lives (a reload starts that one file again). Only verified bytes are committed
// atomically, so two pages installing the same set at once cost a second download, never a wrong file (the recovery's lock keeps them apart in practice).
import { isFileSetKind } from "./device-policy.mjs";
import { checkJoins } from "./manifest-view.mjs";

// The source and store each provide a chunk holding at most this many bytes, including its backing buffer.
// Appending must apply backpressure, so the installer has at most one body chunk outstanding.
export const MAX_FILE_SET_CHUNK_BYTES = 8 * 1024 * 1024;

const HEX64 = /^[0-9a-f]{64}$/;
const sourceError = (message, code) => Object.assign(new Error(message), { name: "SourceError", code });
const aborted = () => Object.assign(new Error("Stopped."), { name: "AbortError", class: "aborted" });
const bad = (message) => new TypeError("createFileSetHost: " + message);

function fileChunk(chunk, name) {
  if (!(chunk instanceof Uint8Array)) throw sourceError(`${name}: expected bytes`, "bad-chunk");
  if (chunk.buffer.byteLength > MAX_FILE_SET_CHUNK_BYTES) {
    throw sourceError(`${name}: a chunk exceeds the ${MAX_FILE_SET_CHUNK_BYTES} byte limit`, "chunk-too-large");
  }
  return chunk;
}

async function consumeBody(body, signal, consume, { readerOnly = false, beforeRead } = {}) {
  const reader = body?.getReader?.();
  const iterator = readerOnly || reader ? null : body?.[Symbol.asyncIterator]?.();
  if (!reader && !iterator) throw sourceError("A readable byte stream is required.", "bad-stream");
  let rejectRead;
  const onAbort = () => rejectRead?.(aborted());
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (signal?.aborted) throw aborted();
    await beforeRead?.();
    for (;;) {
      if (signal?.aborted) throw aborted();
      const next = reader ? reader.read() : iterator.next();
      // A shared pending abort promise would accumulate promise reactions for all chunks.
      const step = await (signal ? new Promise((resolve, reject) => {
        rejectRead = reject;
        Promise.resolve(next).then(resolve, reject);
        if (signal.aborted) onAbort();
      }) : next);
      rejectRead = null;
      if (step.done) return;
      await consume(step.value);
    }
  } catch (e) {
    try { Promise.resolve(reader ? reader.cancel() : iterator.return?.()).catch(() => {}); } catch { /* keep the transfer error */ }
    throw e;
  } finally {
    signal?.removeEventListener("abort", onAbort);
    reader?.releaseLock();
  }
}

/** The key under which a store keeps a set: the resource and its logical revision, never a location. */
export const setIdOf = (manifest) => `${manifest.descriptor.resource.id}@${manifest.descriptor.resource.revision}`;

// A file name is a plain relative path: the store builds a place from it, so nothing that climbs out (`..`), starts at a root, uses a backslash or a drive, holds a control character
// (NUL included) or an empty segment gets past here. Names that differ only in case or Unicode form are one file on some file systems, so they are refused as duplicates.
function checkName(ref, name) {
  const plain = typeof name === "string" && name.length > 0 && name.length <= 255 && !/[\u0000-\u001f\u007f\\]/.test(name) && !/^[A-Za-z]:/.test(name)
    && !name.split("/").some((seg) => seg === "" || seg === "." || seg === "..");
  if (!plain) throw bad(`${ref}: file name ${JSON.stringify(name)} is not a plain relative path`);
}

function describe(ref, manifest) {
  const descriptor = manifest?.descriptor, view = manifest?.view;
  if (!descriptor || !Array.isArray(descriptor.artifacts) || !Array.isArray(view?.files) || !descriptor.resource?.id || !descriptor.resource.revision) throw bad(`${ref} is not a manifest (needs descriptor.resource and artifacts, and view.files)`);
  const byName = new Map(descriptor.artifacts.map((a) => [a.name, a]));
  const items = [], seen = new Set();
  for (const f of view.files) {
    if (f.scope !== "opfs") continue;
    checkName(ref, f.name);
    const folded = f.name.normalize("NFC").toLowerCase();
    if (seen.has(folded)) throw bad(`${ref}: file ${f.name} appears twice (names are compared without case)`);
    seen.add(folded);
    const a = byName.get(f.name);
    if (!a || !Number.isSafeInteger(a.bytes) || a.bytes <= 0 || !HEX64.test(a.sha256 ?? "")) throw bad(`${ref}: file ${f.name} has no pinned size and SHA-256`);
    items.push({ name: a.name, bytes: a.bytes, sha256: a.sha256, role: a.role });
  }
  if (!items.length) throw bad(`${ref} has no file to install`);
  const joins = view.joins ? checkJoins(descriptor.artifacts, view.joins) : [];
  for (const j of joins) for (const p of j.parts) if (!items.some((i) => i.name === p)) throw bad(`${ref}: part ${p} of ${j.name} is not an installed file`);
  const setId = setIdOf(manifest), downloadBytes = items.reduce((n, i) => n + i.bytes, 0);
  return { ref, manifest, setId, items, joins, downloadBytes, ok: null, missing: items.map((i) => i.name), label: descriptor.resource.label ?? ref, needs: view.needs ?? {} };
}

export function createFileSetHost({ kind, manifests, files, source, sha256, hasher = null, load = null, now = () => Date.now() } = {}) {
  if (!isFileSetKind(kind)) throw bad("kind must be speech, image or embedding, or language (text uses the model host)");
  if (!manifests || typeof manifests !== "object" || !Object.keys(manifests).length) throw bad("manifests: an object of reference -> manifest is required");
  for (const op of ["list", "read", "write", "remove"]) if (typeof files?.[op] !== "function") throw bad(`files.${op} is required (there is no default store)`);
  const streaming = files.openWrite !== undefined || files.readStream !== undefined;
  if (streaming && (typeof files.openWrite !== "function" || typeof files.readStream !== "function" || typeof hasher !== "function")) {
    throw bad("streaming requires files.openWrite, files.readStream and an incremental hasher");
  }
  if (typeof source?.open !== "function") throw bad("source.open is required (there is no default source)");
  if (typeof sha256 !== "function") throw bad("sha256 is required");
  const sets = new Map(Object.entries(manifests).map(([ref, m]) => [ref, describe(ref, m)]));
  const subscribers = new Set();
  const partials = new Map(); // A cut-off file holds its byte offset, hash state and staged writer (or the legacy buffer).
  let selection = sets.keys().next().value, busy = null, loadState = "unloaded", lastError = null, transfer = null, controller = null, current = null;

  const set = (ref) => { const s = sets.get(ref); if (!s) throw Object.assign(new RangeError(`unknown ${kind} reference ${String(ref)}`), { code: "unknown-ref" }); return s; };
  function snapshot() {
    const tiers = {};
    for (const [ref, s] of sets) {
      const remaining = s.items.filter((i) => s.missing.includes(i.name)).reduce((n, i) => n + i.bytes, 0);
      tiers[ref] = { install: { ok: s.ok, missing: [...s.missing] }, info: { modelId: ref, label: s.label, downloadBytes: s.downloadBytes, remainingBytes: remaining, memory: { steadyBytes: s.needs.steadyBytes ?? null, peakBytes: s.needs.peakBytes ?? null } } };
    }
    return { kind, host: { state: "running" }, selection: { tier: selection }, busy, load: { state: loadState, lastError }, transfer: transfer ? { ...transfer } : null, tiers };
  }
  const emit = () => { const s = snapshot(); for (const fn of [...subscribers]) { try { fn(s); } catch { /* a subscriber's failure is its own */ } } };

  async function listPresent(s) {
    const listed = await files.list(s.setId);
    if (!Array.isArray(listed)) throw Object.assign(new TypeError("files.list must return an array of {name, bytes}"), { code: "bad-store" });
    const have = new Map(listed.map((f) => [f.name, f.bytes]));
    s.missing = s.items.filter((i) => have.get(i.name) !== i.bytes).map((i) => i.name);
    s.ok = s.missing.length === 0;
    return s;
  }

  async function hashStored(s, name, limit, hash, signal) {
    const body = await files.readStream(s.setId, name, { signal });
    if (!body) return null;
    let n = 0;
    await consumeBody(body, signal, (value) => {
      const bytes = fileChunk(value, name);
      n += bytes.length;
      if (n > limit) throw sourceError(`size mismatch for ${name}`, "cache-corrupt");
      hash.update(bytes);
    }, { readerOnly: true });
    return n;
  }

  async function itemHolds(s, item, signal) {
    if (!streaming) {
      const b = await files.read(s.setId, item.name, { signal });
      return b instanceof Uint8Array && b.length === item.bytes && await sha256(b) === item.sha256;
    }
    const hash = hasher();
    let n;
    try { n = await hashStored(s, item.name, item.bytes, hash, signal); }
    catch (e) { if (e?.code === "cache-corrupt") return false; throw e; }
    return n === item.bytes && await hash.digest() === item.sha256;
  }

  async function joinHolds(s, j, signal) {
    const read = async (name) => { const b = await files.read(s.setId, name, { signal }); if (!(b instanceof Uint8Array)) throw sourceError(`${name} is missing`, "cache-corrupt"); return b; };
    let got;
    if (streaming) {
      const hash = hasher();
      let n = 0;
      for (const name of j.parts) {
        const item = s.items.find((i) => i.name === name);
        const size = await hashStored(s, name, item.bytes, hash, signal);
        if (size !== item.bytes) throw sourceError(`size mismatch for ${name}`, "cache-corrupt");
        n += size;
      }
      if (n !== j.bytes) throw sourceError(`size mismatch for ${j.name}: got ${n} bytes, the manifest says ${j.bytes}`, "cache-corrupt");
      got = await hash.digest();
    }
    else if (hasher) { const h = hasher(); let n = 0; for (const p of j.parts) { const b = await read(p); n += b.length; h.update(b); } if (n !== j.bytes) throw sourceError(`size mismatch for ${j.name}: got ${n} bytes, the manifest says ${j.bytes}`, "cache-corrupt"); got = await h.digest(); }
    else { const out = new Uint8Array(j.bytes); let at = 0; for (const p of j.parts) { const b = await read(p); if (at + b.length > out.length) throw sourceError(`size mismatch for ${j.name}`, "cache-corrupt"); out.set(b, at); at += b.length; } if (at !== j.bytes) throw sourceError(`size mismatch for ${j.name}: got ${at} bytes, the manifest says ${j.bytes}`, "cache-corrupt"); got = await sha256(out); }
    if (got !== j.sha256) throw sourceError(`checksum mismatch for ${j.name}: sha256 ${got}, the manifest says ${j.sha256}`, "cache-corrupt");
  }
  // The joins of a set. A part that was damaged at its own length is complete by length, so nothing would fetch it again: when a join fails, every part is read back against its own pin and the
  // ones that fail are removed (the set is then incomplete and the next install fetches just those). If every part matches its pin and the join still fails, the manifest is wrong: nothing is removed.
  async function holdJoins(s, signal) {
    for (const j of s.joins) {
      try { await joinHolds(s, j, signal); } catch (e) {
        if (e?.code !== "cache-corrupt") throw e;
        const bad = [];
        for (const name of j.parts) {
          const item = s.items.find((i) => i.name === name);
          if (!await itemHolds(s, item, signal)) { await files.remove(s.setId, name); bad.push(name); }
        }
        if (!bad.length) throw e;
        for (const name of bad) if (!s.missing.includes(name)) s.missing.push(name);
        s.ok = false;
        throw Object.assign(e, { message: `${e.message}; ${bad.join(", ")} did not match its own pin and was removed, so the next install fetches it again`, healed: bad });
      }
    }
  }

  // One file from the source, written into ONE buffer of the file's size as it arrives (and into the incremental hasher when there is one), checked against its pin, returned. A cut-off
  // keeps what arrived for the next try; a file that does not match is thrown away whole.
  async function fetchOne(s, item, signal, progress) {
    const key = `${s.setId}\n${item.name}`;
    let part = partials.get(key);
    if (!part) { part = { buffer: new Uint8Array(item.bytes), bytes: 0, hash: hasher ? hasher() : null }; partials.set(key, part); }
    const opened = await source.open({ setId: s.setId, name: item.name, offset: part.bytes, bytes: item.bytes, sha256: item.sha256, signal });
    const start = opened?.offset ?? part.bytes;
    if (start !== part.bytes) {
      if (start !== 0) { partials.delete(key); throw sourceError(`${item.name}: the source started at ${start}, not ${part.bytes}`, "bad-range"); }
      part.bytes = 0; part.hash = hasher ? hasher() : null;
    }
    await consumeBody(opened.body, signal, (chunk) => {
      if (!(chunk instanceof Uint8Array)) throw sourceError(`${item.name}: the source gave something other than bytes`, "bad-chunk");
      if (part.bytes + chunk.length > item.bytes) { partials.delete(key); throw sourceError(`${item.name} is longer than the ${item.bytes} bytes the manifest says`, "size-mismatch"); }
      part.buffer.set(chunk, part.bytes); part.hash?.update(chunk); part.bytes += chunk.length; progress(part.bytes);
    });
    if (part.bytes !== item.bytes) throw sourceError(`${item.name} ended after ${part.bytes} of ${item.bytes} bytes`, "truncated");
    const got = part.hash ? await part.hash.digest() : await sha256(part.buffer);
    partials.delete(key);
    if (got !== item.sha256) throw sourceError(`checksum mismatch for ${item.name}: sha256 ${got}, the manifest says ${item.sha256}`, "checksum-mismatch");
    return part.buffer;
  }

  async function discardPartial(key) {
    const part = partials.get(key);
    if (part?.writer) {
      part.discarded = true;
      await part.writer.abort();
    }
    partials.delete(key);
  }

  async function installStream(s, item, signal, progress) {
    const key = `${s.setId}\n${item.name}`;
    const meta = { bytes: item.bytes, sha256: item.sha256 };
    const startPart = async () => {
      const hash = hasher();
      const writer = await files.openWrite(s.setId, item.name, meta);
      const part = { bytes: 0, hash, writer };
      partials.set(key, part);
      return part;
    };
    let part = partials.get(key);
    if (part?.discarded) {
      await discardPartial(key);
      part = null;
    }
    const offset = part?.bytes ?? 0;
    const opened = await source.open({ setId: s.setId, name: item.name, offset, ...meta, signal });
    let discard = false;
    try {
      await consumeBody(opened?.body, signal, async (value) => {
        const chunk = fileChunk(value, item.name);
        const nextBytes = part.bytes + chunk.length;
        if (nextBytes > item.bytes) {
          discard = true;
          throw sourceError(`${item.name} is longer than the ${item.bytes} bytes the manifest says`, "size-mismatch");
        }
        discard = true;
        part.hash.update(chunk);
        await part.writer.append(chunk, { signal });
        part.bytes = nextBytes;
        discard = false;
        progress(part.bytes);
      }, { readerOnly: true, beforeRead: async () => {
        const start = opened.offset ?? offset;
        if (start !== offset && start !== 0) {
          discard = true;
          throw sourceError(`${item.name}: the source started at ${start}, not ${offset}`, "bad-range");
        }
        if (part && start !== offset) {
          await discardPartial(key);
          part = null;
        }
        part ??= await startPart();
        if (!offset || start === 0) progress(0);
      } });
      if (part.bytes !== item.bytes) throw sourceError(`${item.name} ended after ${part.bytes} of ${item.bytes} bytes`, "truncated");
      signal.throwIfAborted();
      discard = true;
      const got = await part.hash.digest();
      if (got !== item.sha256) throw sourceError(`checksum mismatch for ${item.name}: sha256 ${got}, the manifest says ${item.sha256}`, "checksum-mismatch");
      signal.throwIfAborted();
      await part.writer.commit();
      partials.delete(key);
    } catch (error) {
      // A range at EOF cannot continue an interrupted read. Retry it from the beginning.
      if (discard || part?.bytes === item.bytes) {
        try { await discardPartial(key); } catch { /* keep the original transfer error */ }
      }
      throw error;
    }
  }

  const api = {
    kind,
    getState: snapshot,
    subscribe(fn) { subscribers.add(fn); return () => subscribers.delete(fn); },
    async restartHost() { /* nothing to restart: there is no worker behind a file set */ },
    async selectTier(ref) {
      set(ref);
      if (ref !== selection && loadState !== "unloaded") { loadState = "unloaded"; lastError = null; }
      selection = ref; emit(); return snapshot();
    },
    /** Which files of the set are complete (by length). Cheap: no file is read. */
    async inspect(ref = selection) { await listPresent(set(ref)); emit(); return snapshot(); },
    /** Read every present file back and check its digest and the joins; a file that fails is removed (Repair). */
    async verify(ref = selection) {
      const s = set(ref);
      if (busy) throw Object.assign(new Error("The file set is busy."), { code: "busy" });
      busy = "verify"; let done; current = new Promise((r) => { done = r; }); emit();
      try {
        await listPresent(s);
        for (const item of s.items) {
          if (s.missing.includes(item.name)) continue;
          if (!await itemHolds(s, item)) { await files.remove(s.setId, item.name); s.missing.push(item.name); s.ok = false; }
        }
        if (s.ok !== false) { s.ok = s.missing.length === 0; if (s.ok) await holdJoins(s, undefined); }
      } finally { busy = null; current = null; done(); emit(); }
      return snapshot();
    },
    async install(ref = selection) {
      const s = set(ref);
      if (busy) throw Object.assign(new Error("The file set is busy."), { code: "busy" });
      busy = "install"; controller = new AbortController(); let done; current = new Promise((r) => { done = r; });
      const { signal } = controller, startedAt = now();
      try {
        await listPresent(s);
        const missing = s.items.filter((i) => s.missing.includes(i.name));
        if (streaming) {
          for (const item of s.items) {
            const key = `${s.setId}\n${item.name}`;
            if (partials.has(key) && !s.missing.includes(item.name)) await discardPartial(key);
          }
        }
        let doneBytes = s.downloadBytes - missing.reduce((n, i) => n + i.bytes, 0), received = 0;
        const kept = doneBytes;
        transfer = { kind: "install", tier: ref, phase: "download", bytesDone: doneBytes, bytesTotal: s.downloadBytes, bytesKept: kept, bytesPerSecond: null, etaSeconds: null, filesDone: s.items.length - missing.length, filesTotal: s.items.length, active: [] };
        emit();
        for (const item of missing) {
          signal.throwIfAborted();
          let before = partials.get(`${s.setId}\n${item.name}`)?.bytes ?? 0;
          const progress = (n) => {
            received += Math.max(0, n - before);
            before = n;
            const secs = (now() - startedAt) / 1000, bps = secs > 0 ? received / secs : null, done = doneBytes + n;
            transfer = { ...transfer, bytesDone: done, bytesPerSecond: bps, etaSeconds: bps ? Math.max(0, (s.downloadBytes - done) / bps) : null, active: [item.name] };
            emit();
          };
          if (streaming) await installStream(s, item, signal, progress);
          else {
            const bytes = await fetchOne(s, item, signal, progress);
            signal.throwIfAborted();
            await files.write(s.setId, item.name, bytes, { bytes: item.bytes, sha256: item.sha256, signal });
          }
          doneBytes += item.bytes;
          transfer = { ...transfer, bytesDone: doneBytes, filesDone: transfer.filesDone + 1, active: [] };
          emit();
        }
        await listPresent(s);
        if (s.ok) await holdJoins(s, signal);
      } finally { busy = null; transfer = null; controller = null; current = null; done(); emit(); }
      return snapshot();
    },
    cancelTransfer() { controller?.abort(); },
    /** Make the selected set ready: check it, then the consumer's own preparation (registering the engine, warming a session). */
    async load() {
      const s = set(selection);
      if (loadState === "ready") return snapshot();
      if (busy) throw Object.assign(new Error("The file set is busy."), { code: "busy" });
      busy = "load"; let done; current = new Promise((r) => { done = r; }); emit();
      try {
        await listPresent(s);
        if (!s.ok) throw Object.assign(new Error(`${s.label} is not fully downloaded.`), { code: "not-installed" });
        if (load) await load({ ref: s.ref, kind, manifest: s.manifest, setId: s.setId, files });
        loadState = "ready"; lastError = null;
      } catch (e) {
        loadState = "faulted"; lastError = { message: String(e?.message || e), ...(e?.advice ? { advice: e.advice } : {}) };
        throw e;
      } finally { busy = null; current = null; done(); emit(); }
      return snapshot();
    },
    unload() { loadState = "unloaded"; lastError = null; emit(); },
    /** Free the storage of a set. A running install is stopped and awaited first, so it cannot write a file back into the set afterwards; a running verify or load finishes first. */
    async remove(ref = selection) {
      const s = set(ref);
      controller?.abort();
      const running = current;
      if (running) await running;
      for (const key of [...partials.keys()]) if (key.startsWith(s.setId + "\n")) await discardPartial(key);
      await files.remove(s.setId);
      s.ok = false; s.missing = s.items.map((i) => i.name);
      if (ref === selection) { loadState = "unloaded"; lastError = null; }
      emit(); return snapshot();
    }
  };
  return api;
}
