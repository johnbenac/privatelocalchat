// Platform's browser module for the hosted copy (docs/HOSTED-COPY.md) in a build: the one place that says where it comes from.
//
// PINNED: the folder of the vendored copy, with its checksums in vendor.lock.json (component hosted-copy-browser). Take a new version as /cosmoshot/tools/docs/VENDORING.md says.
// PLC_HOSTED_MODULE=<Platform's foundation folder>: another version for our own tests, on a developer's machine only. A build in CI refuses it, because the deploys run there.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PINNED = 'vendor/hosted-copy';
const ENTRY = 'private-archive/hosted-browser.mjs', PUBLISHED = 'vendor/hosted-copy';
const NOBLE = 'library/profile/vendor/node_modules/@noble', PUBLIC_NOBLE = 'library/profile/vendor/noble';   // Cloudflare Pages leaves out folders named node_modules (scripts/identity-assets.mjs)
const published = (file) => (file.startsWith(NOBLE + '/') ? PUBLIC_NOBLE + file.slice(NOBLE.length) : file);

export function hostedModuleSource(env = process.env) {
  if (!env.PLC_HOSTED_MODULE) return PINNED;
  if (env.CI || env.GITHUB_ACTIONS) throw new Error('PLC_HOSTED_MODULE is for tests on a developer machine: a build in CI does not take an unpinned module');
  return path.resolve(env.PLC_HOSTED_MODULE);
}

/** The entry and every file it imports, by their paths in Platform's folder. */
async function closure(source) {
  const files = new Map(), todo = [ENTRY];
  while (todo.length) {
    const file = todo.pop(); if (files.has(file)) continue;
    const text = await readFile(path.join(source, file), 'utf8'); files.set(file, text);
    for (const [, from] of text.matchAll(/(?:^|;)\s*(?:import\s*|(?:import|export)\b[^'";]*?\bfrom\s*)['"]([^'"]+)['"]/gm)) {
      const next = from.startsWith('.') ? path.posix.join(path.posix.dirname(file), from) : from.startsWith('@noble/') ? NOBLE + from.slice('@noble'.length) : null;
      if (!next || next.startsWith('..')) throw new Error('The hosted copy module imports something outside its folder: ' + from + ' in ' + file);
      todo.push(next);
    }
  }
  return files;
}

/** Put the module into the release folder. -> null without a module, else { entry (its path in the release), scopes (for the page's one import map) } */
export async function buildHostedModule(releaseDir, releaseUrl, source = hostedModuleSource()) {
  if (!source) return null;
  const files = await closure(source);
  for (const name of new Set([...files.keys()].filter((f) => f.startsWith(NOBLE + '/')).map((f) => f.slice(NOBLE.length + 1).split('/')[0]))) files.set(`${NOBLE}/${name}/LICENSE`, await readFile(path.join(source, NOBLE, name, 'LICENSE'), 'utf8'));
  const licence = await readFile(path.join(source, 'LICENSE'), 'utf8').catch(() => null); if (licence) files.set('LICENSE', licence);
  for (const [file, text] of files) {
    const to = path.join(releaseDir, PUBLISHED, published(file)); await mkdir(path.dirname(to), { recursive: true }); await writeFile(to, text);
  }
  const base = `${releaseUrl}/${PUBLISHED}/`;
  return { entry: `${PUBLISHED}/${ENTRY}`, scopes: { [base]: { '@noble/': base + PUBLIC_NOBLE + '/', [base + NOBLE + '/']: base + PUBLIC_NOBLE + '/' } } };
}

/** A page has one import map: the identity packages' own (its script tag, or '') with these scopes added. */
export function withScopes(tag, scopes) {
  const open = '<script type="importmap">', map = tag ? JSON.parse(tag.slice(open.length, -'</script>'.length)) : {};
  return open + JSON.stringify({ ...map, scopes: { ...map.scopes, ...scopes } }).replace(/</g, '\\u003c') + '</script>';
}
