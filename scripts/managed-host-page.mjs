// Render the selected operator document for / and /connect/return.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { identityImportMap } from './identity-assets.mjs';
import { identityHandoffConfig } from '../chat/connections/identity-flow.mjs';
import { managedHostClient, managedHostOrigin } from '../chat/connections/managed-host-recognition.mjs';

export function renderManagedHostPage({ provider, bridgeOrigin, adapterPath }) {
  const selected = identityHandoffConfig(provider, managedHostOrigin);
  const bridge = new URL(bridgeOrigin);
  if (!selected.ok || provider.clientId !== managedHostClient ||
      bridge.protocol !== 'https:' || bridge.origin !== bridgeOrigin ||
      !/^\/(?:[\w-]+\/)*[\w-]+\.mjs$/.test(adapterPath)) {
    throw new TypeError('Invalid managed host launch configuration');
  }
  const { id, issuer, clientId, endpoints, rootKeys } = provider;
  const publicProvider = JSON.stringify({ id, issuer, clientId,
    endpoints: endpoints && { serviceOrigin: endpoints.serviceOrigin },
    rootKeys: rootKeys?.map(({ kid, ed25519, mldsa65 }) => ({ kid, ed25519, mldsa65 })),
  }).replaceAll('<', '\\u003c');
  const code = `import {mountManagedHostLaunch} from '/chat/connections/managed-host-launch.mjs';
import {mountHost} from ${JSON.stringify(adapterPath)};
mountManagedHostLaunch(document.querySelector('main'), {provider: ${publicProvider}, mountHost})
  .catch(() => { document.querySelector('main').textContent = 'The room host page could not start.'; });`;
  const importMap = identityImportMap();
  const digest = value => createHash('sha256').update(value).digest('base64');
  const scripts = `'self' 'sha256-${digest(importMap)}' 'sha256-${digest(code)}'`;
  const policy = `default-src 'none'; script-src ${scripts}; base-uri 'none'; ` +
    `form-action 'none'; connect-src ${issuer} ${bridgeOrigin}`;
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="${policy}">
<script type="importmap">${importMap}</script>
<title>Manage room access</title><main>Opening the room host page…</main><script type="module">${code}</script></html>
`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  process.stdout.write(renderManagedHostPage(JSON.parse(await readFile(process.argv[2], 'utf8'))));
}
