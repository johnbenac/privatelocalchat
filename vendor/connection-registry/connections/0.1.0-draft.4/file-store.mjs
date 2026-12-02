// A reference store on a directory, Node only (the registry core in registry.mjs stays free of node: imports apart from none; this file is
// the only one that touches the file system). PROVISIONAL.
//
// Each committed version is one complete file `v<9 digits>.json`. A commit writes a temporary file completely, syncs it, then publishes
// it with link(): link() fails if the target exists, so exactly one writer can publish version N+1 and every other writer gets a
// store-conflict. There is no lock to go stale. A writer killed at any point leaves either nothing, or a temporary file that readers
// never look at; it can never leave a half-published version. A reader takes the highest complete version.
import {open, readdir, readFile, link, unlink, mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {emptyState} from './registry.mjs';

const VERSION_FILE = /^v(\d{9})\.json$/;
const name = n => 'v' + String(n).padStart(9, '0') + '.json';

export function createDirStore(dir, {keep = 64} = {}) {
  return {
    async read() {
      await mkdir(dir, {recursive: true});
      const versions = (await readdir(dir)).map(f => VERSION_FILE.exec(f)).filter(Boolean).map(m => Number(m[1])).sort((a, b) => a - b);
      if (!versions.length) return {version: 0, state: emptyState()};
      const v = versions[versions.length - 1];
      return {version: v, state: JSON.parse(await readFile(join(dir, name(v)), 'utf8'))};
    },
    async commit({expectedVersion, state}) {
      await mkdir(dir, {recursive: true});
      const tmp = join(dir, `tmp-${process.pid}-${Math.random().toString(36).slice(2)}`);
      const fh = await open(tmp, 'wx');
      try { await fh.writeFile(JSON.stringify(state)); await fh.sync(); } finally { await fh.close(); }
      try { await link(tmp, join(dir, name(expectedVersion + 1))); }
      catch (e) {
        await unlink(tmp).catch(() => {});
        if (e && e.code === 'EEXIST') { const c = new Error('store-conflict'); c.code = 'store-conflict'; throw c; }
        throw e;
      }
      await unlink(tmp).catch(() => {});
      // Make the new name durable: sync the directory entry too (the file was synced before the link). The tests kill writers with SIGKILL; they do not
      // simulate power loss, and this line is not evidence of surviving it.
      const dh = await open(dir, 'r'); try { await dh.sync(); } finally { await dh.close(); }
      // Best-effort pruning of old versions. A reader always takes the highest, which is never pruned.
      const old = expectedVersion + 1 - keep;
      if (old > 0) await unlink(join(dir, name(old))).catch(() => {});
    },
  };
}
