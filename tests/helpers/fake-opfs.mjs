// A small in-memory stand-in for the browser's private file system (OPFS): directory and file handles, createWritable with a swap file that only close() publishes,
// getFile().stream() and arrayBuffer(), entries(), removeEntry({recursive}), and a NotFoundError like the real one. Enough for chat/models/image-files.mjs.
const notFound = (name) => Object.assign(new DOMException(`${name} was not found`, "NotFoundError"));
export function fakeOpfsRoot() {
  const file = (bytes = new Uint8Array(0)) => ({ kind: "file", bytes });
  const dir = () => ({ kind: "directory", children: new Map() });
  function dirHandle(node) {
    return {
      kind: "directory",
      async getDirectoryHandle(name, { create = false } = {}) {
        let child = node.children.get(name);
        if (!child) { if (!create) throw notFound(name); child = dir(); node.children.set(name, child); }
        if (child.kind !== "directory") throw Object.assign(new DOMException("type mismatch", "TypeMismatchError"));
        return dirHandle(child);
      },
      async getFileHandle(name, { create = false } = {}) {
        let child = node.children.get(name);
        if (!child) { if (!create) throw notFound(name); child = file(); node.children.set(name, child); }
        if (child.kind !== "file") throw Object.assign(new DOMException("type mismatch", "TypeMismatchError"));
        return fileHandle(child);
      },
      async removeEntry(name, { recursive = false } = {}) {
        const child = node.children.get(name);
        if (!child) throw notFound(name);
        if (child.kind === "directory" && child.children.size && !recursive) throw Object.assign(new DOMException("not empty", "InvalidModificationError"));
        node.children.delete(name);
      },
      async *entries() { for (const [name, child] of node.children) yield [name, child.kind === "directory" ? dirHandle(child) : fileHandle(child)]; },
    };
  }
  function fileHandle(node) {
    return {
      kind: "file",
      async getFile() {
        const bytes = node.bytes;
        return { size: bytes.length, async arrayBuffer() { return bytes.slice().buffer; }, stream() { let sent = false; return new ReadableStream({ pull(c) { if (!sent && bytes.length) c.enqueue(bytes.slice()); sent = true; c.close(); } }); } };
      },
      async createWritable() {
        const chunks = []; let closed = false;
        return {
          async write(chunk) { if (closed) throw new TypeError("closed"); chunks.push(Uint8Array.from(chunk)); },
          async close() { closed = true; const out = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0)); let at = 0; for (const c of chunks) { out.set(c, at); at += c.length; } node.bytes = out; },
          async abort() { closed = true; chunks.length = 0; },
        };
      },
    };
  }
  const root = dir();
  return { handle: dirHandle(root), node: root };
}
