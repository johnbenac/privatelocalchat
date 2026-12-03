import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const carrier = 'contracts/carrier/0.1.0-draft.1/';
const invitation = 'contracts/invitation/0.1.0-draft.1/invitation.mjs';
const session = 'contracts/session/0.1.0-draft.1/session.mjs';
const pins = new Map([
  ['contracts/addressing/0.1.0-draft.1/addressing.mjs', '2cc5fc4f500d3228f3a699926f0e75b7bfe256e42c908fcbb777acce2721db1a'],
  ['contracts/operations/0.1.0-draft.1/operation.mjs', '7e4d9a443c19e67150381baeff43aa218cbbc93e36334ab9306da123aff100a8'],
  [carrier + 'client.mjs', '3c2e86cbf1ee93a2e9bd8e221842465c4816e29d52221e921ea80d3dfe58246c'],
  [carrier + 'carrier.mjs', '5da99bc3b02092c9d8bb5ea74f42713b1faa9e08d05070e8400bc88e4a1b4409'],
  [carrier + 'server.mjs', '357a1f510509a205a19b27b1b77e492c17b2bcc89896d21967287dadb3b95ede'],
  [session, '1edad55383b0d3df318046118caea360cef94f2b15a3ca41582f399cc26791f7'],
  [invitation, 'eb50c783fe167aaa6115029fbde3894b72747aeb8404cc89da25091d853620ff'],
  ['contracts/connections/0.1.0-draft.4/registry.mjs', 'f783c7e46e2ff295a8a97ab1b3a3d3ece47f3a9ada940b93e438851968f96589'],
  ['contracts/resource-profiles/0.1.0-draft.6/validate.mjs', '39ec1f73cb7be2e6a0d2d1749c85ece371327ad203a312d9b2c9f82dae11e55b'],
]);

const mediaModule = 'foundation/room-media/local.mjs';
const mediaPin = '6c8de3f3b265b2e19c2ff3d9a9702832e8b9b611063ba644627aeba74fe7fbc6';

export async function loadPlatform(root, { media = false } = {}) {
  if (!root) throw new Error('Choose the pinned Platform checkout with PLC_ROOM_PLATFORM.');
  const bytes = new Map();
  for (const [path, expected] of pins) {
    const body = readFileSync(resolve(root, path));
    if (createHash('sha256').update(body).digest('hex') !== expected) {
      throw new Error('Platform contract pin mismatch: ' + path);
    }
    if (path !== session && path !== carrier + 'server.mjs') bytes.set('/' + path, body);
  }
  const load = path => import(pathToFileURL(resolve(root, path)).href);
  if (media && createHash('sha256').update(readFileSync(resolve(root, mediaModule))).digest('hex') !== mediaPin) {
    throw new Error('Platform room media pin mismatch.');
  }
  return {
    bytes,
    createRoomMedia: media ? (await load(mediaModule)).createRoomMedia : null,
    invitation: await load(invitation),
    ...await load(session),
    ...await load(carrier + 'server.mjs'),
  };
}
