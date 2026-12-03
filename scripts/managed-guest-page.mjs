// Render the opt-in receiver document for one operator-selected HTTPS room.
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { managedRoomActions } from '../chat/channel/managed-guest.mjs';

export function renderManagedGuestPage(profile, { modulePath } = {}) {
  const { receiverOrigin, bridgeOrigin, audience, encounter, resource, actions, wireProfileId } = profile;
  const group = Array.isArray(actions) && actions.some(action => managedRoomActions.includes(action));
  const filename = group ? 'managed-group-room-ui.mjs' : 'managed-guest-ui.mjs';
  modulePath ??= '/chat/channel/' + filename;
  for (const origin of [receiverOrigin, bridgeOrigin]) {
    const url = new URL(origin);
    if (url.protocol !== 'https:' || url.origin !== origin) throw new TypeError('Expected exact HTTPS origins');
  }
  if (![audience, encounter, resource].every(value => typeof value === 'string' && value && value.length <= 200) ||
      !Array.isArray(actions) || !actions.length || actions.some(action => !(group ? managedRoomActions : ['read', 'work']).includes(action)) ||
      new Set(actions).size !== actions.length ||
      (wireProfileId !== undefined && (typeof wireProfileId !== 'string' || !wireProfileId || wireProfileId.length > 200)) ||
      !/^\/(?:[a-zA-Z0-9_-]+\/)*[a-z-]+\.mjs$/.test(modulePath) || !modulePath.endsWith('/' + filename)) {
    throw new TypeError('Expected a selected managed guest profile and local module path');
  }
  const selected = JSON.stringify({ receiverOrigin, bridgeOrigin, audience, encounter, resource, actions, wireProfileId })
    .replaceAll('<', '\\u003c');
  const mount = group ? 'mountManagedGroupRoom' : 'mountManagedGuestRoom';
  const code = `import {${mount} as mount} from ${JSON.stringify(modulePath)};
mount(document.querySelector('main'), ${selected}).catch(() => {
  document.querySelector('main').textContent = 'The private room could not start.';
});`;
  const css = `body{color-scheme:light dark;font:1rem/1.55 system-ui,sans-serif;margin:0}
main{max-width:40rem;margin:2rem auto;padding:0 1rem}
form{display:grid;gap:.75rem}form[hidden]{display:none}
label{display:grid;gap:.35rem}textarea{box-sizing:border-box;width:100%;min-height:6rem;font:inherit}
button{font:inherit;justify-self:start;min-height:2.5rem;padding:.25rem .9rem}
[role=status]{min-height:1.6rem}`;
  const hash = value => createHash('sha256').update(value).digest('base64');
  const policy = `default-src 'none'; script-src 'self' 'sha256-${hash(code)}'; style-src 'sha256-${hash(css)}'; ` +
    `connect-src ${group ? "'self' " : ''}${bridgeOrigin}; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<title>Private room</title><style>${css}</style><main>Opening the private room…</main>
<script type="module">${code}</script></html>
`;
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const profile = JSON.parse(await readFile(process.argv[2], 'utf8'));
  process.stdout.write(renderManagedGuestPage(profile, { modulePath: process.argv[3] }));
}
