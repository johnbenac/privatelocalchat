// On a configured site, ship the browser import closure of the two exact identity
// packages. Vendor source, tests and provenance outside this list stay in the repo.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';

const clientDir = 'vendor/identity/issuer-client';
const verifierDir = 'vendor/identity/issuer-verifier';
const nobleDir = verifierDir + '/profile/vendor/node_modules/@noble';
const publicNobleDir = verifierDir + '/profile/vendor/noble';
const publishedPath = file => file.startsWith(nobleDir + '/')
  ? publicNobleDir + file.slice(nobleDir.length)
  : file;
const nobleModules = {
  ciphers: ['_polyval', 'aes', 'utils'],
  curves: [
    'abstract/curve', 'abstract/der', 'abstract/edwards', 'abstract/fft',
    'abstract/frost', 'abstract/hash-to-curve', 'abstract/modular',
    'abstract/montgomery', 'abstract/oprf', 'abstract/weierstrass',
    'ed25519', 'nist', 'utils'
  ],
  hashes: ['_md', '_u64', 'hkdf', 'hmac', 'sha2', 'sha3', 'utils'],
  'post-quantum': ['_crystals', 'hybrid', 'ml-dsa', 'ml-kem', 'utils']
};

export const IDENTITY_MODULES = Object.freeze([
  clientDir + '/client.mjs',
  verifierDir + '/issuer.mjs',
  verifierDir + '/profile/profile.mjs',
  ...Object.entries(nobleModules).flatMap(([name, modules]) =>
    modules.map(module => nobleDir + '/' + name + '/' + module + '.js'))
]);

const identityFiles = [
  ...IDENTITY_MODULES,
  ...[clientDir, verifierDir].flatMap(dir => [dir + '/LICENSE', dir + '/NOTICE.md']),
  ...Object.keys(nobleModules).map(name => nobleDir + '/' + name + '/LICENSE')
];

export const IDENTITY_PUBLISHED_FILES = Object.freeze(identityFiles.map(publishedPath));

export async function buildIdentityAssets(releaseDir, releaseUrl) {
  const { components } = JSON.parse(await readFile('vendor.lock.json', 'utf8'));
  const pins = new Map();
  for (const { path: base, files } of components.filter(entry =>
    entry.path === clientDir || entry.path === verifierDir)) {
    for (const [file, digest] of Object.entries(files)) pins.set(base + '/' + file, digest);
  }
  for (const file of identityFiles) {
    const content = await readFile(file);
    if (createHash('sha256').update(content).digest('hex') !== pins.get(file)) {
      throw new Error('Identity asset checksum mismatch: ' + file);
    }
    const dest = path.join(releaseDir, publishedPath(file));
    await mkdir(path.dirname(dest), { recursive: true });
    await writeFile(dest, content);
  }

  // T1634 uses the issuer verifier's own SHA-256 module. Pages omits node_modules.
  const draft = path.join(releaseDir, 'chat/connections/correspondence-draft.mjs');
  const source = await readFile(draft, 'utf8');
  const upstream = source.replaceAll('../../' + verifierDir + '/', '../../issuer/0.1.0-draft.1/');
  if (createHash('sha256').update(upstream).digest('hex') !==
      'cb27395f8c1fc4d8021d6f8e6734f40941ebc39ec2ed786e13a548be5e25fcf9') {
    throw new Error('Platform correspondence draft checksum mismatch');
  }
  await writeFile(draft, source.replace(nobleDir, publicNobleDir));

  return '<script type="importmap">' + identityImportMap(releaseUrl) + '</script>';
}

export function identityImportMap(releaseUrl = '') {
  const scope = releaseUrl + '/' + verifierDir + '/';
  const nobleUrl = releaseUrl + '/' + publicNobleDir + '/';
  // Pages excludes node_modules paths from uploads. Map the original relative
  // imports and Noble's package imports to the same byte-for-byte public copy.
  const mappings = { scopes: { [scope]: {
    '@noble/': nobleUrl,
    [releaseUrl + '/' + nobleDir + '/']: nobleUrl
  } } };
  return JSON.stringify(mappings).replace(/</g, '\\u003c');
}
