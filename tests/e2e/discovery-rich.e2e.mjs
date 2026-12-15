// A rich character package opened from a discovery listing (board T707, on T461's receiver and T222's admission). The address DESCRIBES the file (family interaction-package, discovery format 5);
// opening it changes, fetches and saves nothing; the person chooses the downloaded file; PLC checks size then SHA-256; only the exact listed file reaches the ordinary "Review character" box
// (the one intake port, source "catalogue"); only "Save as new character" writes. The listed file is Cosmogenitor's real producer bundle (tests/fixtures/discovery-opening/, pinned by the format-5 contract).
// REAL BROWSER: Chromium, the built app, visible controls, a real file chooser, a reload. NOT COVERED: a live discovery page (none emits this link yet), Safari/iPhone, the vault or a temporary chat with this route, offline.
//   node scripts/e2e.mjs discovery-rich
// The browser profile is a new folder under PLC_E2E_PROFILE_ROOT; E2E_PORT_OFFSET moves the port (base 18583).
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { launch, assert } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';
import { encodeResourceFragment } from '../../chat/assistant/resource-link.mjs';
const ok = (n) => console.log('PASS ' + n);
const bytes = readFileSync(new URL('../fixtures/discovery-opening/neri-archive-desk.bundle.json', import.meta.url));
const listed = { v: 1, family: 'interaction-package', title: 'Neri at the archive desk', version: 'r1', bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), license: 'AGPL-3.0-only', page: 'https://cosmogenitor.com/interactions/neri-archive-desk/' };
const link = encodeResourceFragment(listed);
assert(link, 'the link fits');
const KEY = 'plc.characters.v1';
const h = await launch({ port: 18583, profileDir: newProfileDir('discovery-rich') });
const { context, page, origin } = h;
const outside = []; context.on('request', (r) => { const u = new URL(r.url()); if (u.origin !== origin && !/^(data|blob|about):/.test(r.url())) outside.push(r.method() + ' ' + r.url()); });
const ready = async () => { await page.waitForSelector('#messageInput'); await page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell), null, { timeout: 20000 }); await page.waitForFunction(() => !document.querySelector('#messageInput').disabled); };
const stored = () => page.evaluate((k) => localStorage.getItem(k), KEY);
const count = async () => { const raw = await stored(); return raw ? JSON.parse(raw).records.length : 0; };
const dialog = (t) => page.locator('.app-dialog:has-text("' + t + '")');
const open = async (fragment) => { await page.goto(origin + '/' + fragment); await page.reload(); await ready(); };
const chooseFile = async (name, content) => { const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('.app-dialog button:has-text("Choose the downloaded file")')]); await fc.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) }); };
try {
  await open(link);
  await dialog('Open a resource from a discovery page').waitFor({ timeout: 15000 });
  const text = await page.locator('.app-dialog').innerText();
  for (const piece of ['Neri at the archive desk', 'A rich character package', 'r1', bytes.length + ' bytes', listed.sha256, 'AGPL-3.0-only', listed.page, 'Nothing has been added yet']) assert(text.includes(piece), 'the box shows ' + piece + ': ' + text.slice(0, 500));
  assert(await stored() === null, 'opening the link saved nothing');
  assert(page.url().endsWith(link), 'the address is not changed');
  await page.waitForTimeout(500); assert(outside.length === 0, 'opening the link fetched nothing: ' + outside.join('|'));
  ok('the link describes a rich package and changes, fetches and saves nothing');

  const changed = Buffer.from(bytes); changed[100] ^= 1;
  await chooseFile('changed.bundle.json', changed);
  await page.locator('.resource-status').filter({ hasText: 'different checksum' }).waitFor({ timeout: 10000 });
  await chooseFile('short.bundle.json', bytes.subarray(0, bytes.length - 3));
  await page.locator('.resource-status').filter({ hasText: 'but the listing says' }).waitFor({ timeout: 10000 });
  assert(await dialog('Review character').count() === 0 && await stored() === null, 'a file that is not the listed one never reaches the review and nothing is saved');
  ok('a file of another size or checksum is refused with what differed');

  await chooseFile('neri.bundle.json', bytes);
  await dialog('Review character').waitFor({ timeout: 20000 });
  const review = await dialog('Review character').innerText();
  assert(/Nothing has been saved yet/.test(review) && /a file from a discovery listing/.test(review) && /exactly the listed file: version r1/.test(review), 'the review says where it came from and that it matched: ' + review.slice(0, 400));
  assert(/What it comes with/.test(review) && /How to keep it/.test(review) && /Save as a new character/.test(review), 'requirements and the explicit purpose are shown');
  assert(await stored() === null, 'nothing is saved before the person presses Save');
  await page.click('.app-dialog .dialog-actions button:has-text("Cancel")'); await page.waitForFunction(() => !document.querySelector('.app-dialog'));
  assert(await stored() === null, 'Cancel saves nothing');
  ok('the exact listed file reaches the ordinary rich review; Cancel changes nothing');

  await page.reload(); await ready();
  await dialog('Open a resource from a discovery page').waitFor({ timeout: 15000 });
  await chooseFile('neri.bundle.json', bytes); await dialog('Review character').waitFor({ timeout: 20000 });
  await page.click('.app-dialog .dialog-actions .primary');
  await page.waitForFunction((k) => { const r = localStorage.getItem(k); return r && JSON.parse(r).records.length === 1; }, KEY, { timeout: 15000 });
  const raw = await stored(); assert(!/catalogue|discovery/i.test(raw), 'the saved record carries no label of where it came from');
  await page.reload(); await ready();
  assert(await count() === 1, 'the character is still there after a reload');
  ok('only Save as new character saves, once, and it survives a reload');

  assert(outside.length === 0, 'nothing left the origin: ' + outside.join(' | '));
  assert(h.errors.length === 0, 'no page errors: ' + h.errors.join(' | '));
  console.log('discovery-rich e2e: ok');
} catch (e) { console.error(e); console.error(await page.locator('.app-dialog').innerText().catch(() => '')); process.exitCode = 1; }
finally { await h.close(); }
