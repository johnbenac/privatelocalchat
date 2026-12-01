import { writeFile } from 'node:fs/promises';
import path from 'node:path';

export const identityFixture = {
  id: 'fixture',
  label: 'Identity fixture',
  issuer: 'https://issuer.example.test',
  clientId: 'fixture-client',
  rootKeys: [{
    kid: 'fixture-root',
    ed25519: Buffer.alloc(32, 1).toString('base64url'),
    mldsa65: Buffer.alloc(1952, 2).toString('base64url')
  }],
  endpoints: { serviceOrigin: 'https://service.example.test' }
};

export async function identitySiteConfig(dir, provider = identityFixture) {
  const file = path.join(dir, 'site-config.json');
  await writeFile(file, JSON.stringify({ identityProviders: [provider] }));
  return file;
}
