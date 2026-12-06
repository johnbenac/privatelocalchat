// Build and drive the protected rich backup through the app UI, with one
// explicit synthetic encounter participant through the receiving facade.
// The normal send uses the harness's fake model and tests the record path.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { launch } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';
import { decryptString, encryptString } from '../../chat/crypto.mjs';
import { readRichBackup } from '../../chat/transfer/portable-backup.mjs';
import { encounterId } from '../../chat/encounters/records.mjs';

const password = 'synthetic-rich-backup-passphrase';
const vaultPassword = 'synthetic-rich-vault-passphrase';
const prompt = 'T428 synthetic portable conversation';
const fixture = new URL('../fixtures/characters/', import.meta.url);
const neri = readFileSync(new URL('examples/neri.bundle.json', fixture));
const pip = readFileSync(new URL('examples/minimal.bundle.json', fixture));
const chart = readFileSync(new URL('resources/chart.png', fixture));
const card = readFileSync(new URL('resources/tide-card.txt', fixture), 'utf8');
const charactersKey = 'plc.characters.v1';
const holder = 'synthetic-revocable-source-holder';
const builds = [];

async function ready(page) {
  await page.waitForFunction(() => window.__plcBooted && window.plcShell && !document.querySelector('#messageInput').disabled);
}

async function fresh(name, port, { build = false } = {}) {
  const result = await launch({ port, build, profileDir: newProfileDir(name) });
  builds.push(result);
  await ready(result.page);
  result.page.setDefaultTimeout(15000);
  return result.page;
}

async function openSettings(page, item) {
  if (!await page.locator('#settingsPage').isVisible()) {
    await page.getByRole('button', { name: 'This device menu' }).click();
    await page.locator('.shell-pop-row:has-text("Settings")').click();
  }
  await page.locator('.settings-nav-item[data-section="' + item + '"]').click();
}

async function closeSettings(page) {
  if (await page.locator('#settingsPage').isVisible()) {
    await page.getByRole('button', { name: 'Close settings' }).press('Enter');
  }
}

async function vaultOn(page) {
  await openSettings(page, 'security');
  await page.locator('.set-row:has-text("App lock") button').click();
  await page.locator('#lockEncrypt').check(); await page.locator('#recoveryNone').check();
  await page.locator('#lockNew1').fill(vaultPassword);
  await page.locator('#lockNew2').fill(vaultPassword);
  await page.getByRole('button', { name: 'Lock the app', exact: true }).click();
  const remove = page.getByRole('button', { name: 'Remove it', exact: true });
  const clean = () => page.waitForFunction(key => !localStorage.getItem('chatThreads') && !localStorage.getItem(key), charactersKey);
  await Promise.race([remove.waitFor(), clean()]);
  if (await remove.isVisible()) await remove.click();
  await clean();
  await closeSettings(page);
}

async function openInstructions(page) {
  if (!await page.locator('#systemPromptInput').isVisible()) {
    await page.locator('#shellPlus').click();
    await page.locator('.shell-pop-row:has-text("Instructions for this chat")').click();
  }
  await page.locator('#savedCharactersBtn').waitFor();
}

async function savedCharacters(page) {
  return page.evaluate(async (key) => {
    const { appLocal } = await import(window.plcApp.moduleBase() + 'chat/vault/vault-store.mjs');
    return JSON.parse(appLocal.getItem(key) || '{"records":[]}').records;
  }, charactersKey);
}

async function admitCharacter(page, name, bytes) {
  await openInstructions(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#importCharacterBtn').click()]);
  await chooser.setFiles({ name: name + '.bundle.json', mimeType: 'application/json', buffer: bytes });
  const dialog = page.locator('.app-dialog:has-text("Review character")');
  await dialog.locator('.dialog-actions .primary').click();
  await dialog.waitFor({ state: 'detached' });
  const character = (await savedCharacters(page)).find(record => record.preview.name === name);
  assert.ok(character);
  return character;
}

async function openTransfer(page) {
  await openSettings(page, 'data');
  await page.locator('#settingsPage #transferChatsBtn').click();
  await page.locator('#exportChatsBtn').waitFor();
}

async function backup(page, rich, { selected = false } = {}) {
  await openTransfer(page);
  if (rich) await page.locator('#bkRich').check();
  else assert.equal(await page.locator('#bkRich').isChecked(), false);
  if (selected) await page.getByRole('checkbox', { name: 'Only the current conversation and its referenced characters' }).check();
  await page.locator('#bkPass1').fill(password);
  await page.locator('#bkPass2').fill(password);
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 60000 }),
    page.locator('#createBackupBtn').click()
  ]);
  const bytes = readFileSync(await download.path());
  await closeTransfer(page);
  return bytes;
}

async function closeTransfer(page) {
  if (await page.locator('#exportChatsBtn').isVisible()) await page.keyboard.press('Escape');
  await closeSettings(page);
}

async function openBackup(page, bytes) {
  await openTransfer(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.locator('#importChatsBtn').click()]);
  await chooser.setFiles({ name: 'protected-backup.json', mimeType: 'application/json', buffer: bytes });
  const unlock = page.locator('.app-dialog:has-text("Encrypted backup")');
  await unlock.getByLabel('Passphrase', { exact: true }).fill(password);
  await unlock.getByRole('button', { name: 'Unlock backup' }).click();
}

const chat = (page, id) => page.locator(`#threadList li[data-id="${id}"] .thread-name`);
const message = (page, id) => page.locator(`#messages .message[data-id="${id}"]`);

async function refuseImportedTranscriptOnce(page, thread, individualId) {
  await page.evaluate(({ threadId, individualId, charactersKey }) => {
    const setItem = Storage.prototype.setItem;
    window.richBackupRefusal = { writes: 0, alreadyKeptCharacter: false };
    Storage.prototype.setItem = function (key, value) {
      if (this === localStorage && key === 'chatThreads' && JSON.parse(value).some(record => record.id === threadId)) {
        Storage.prototype.setItem = setItem;
        window.richBackupRefusal.writes++;
        window.richBackupRefusal.alreadyKeptCharacter = Boolean(
          JSON.parse(localStorage.getItem(charactersKey))?.records.some(record => record.individualId === individualId)
        );
        throw new DOMException('Synthetic write refusal', 'QuotaExceededError');
      }
      return setItem.call(this, key, value);
    };
  }, { threadId: thread, individualId, charactersKey });
}

async function plainRecords(page) {
  return page.evaluate(() => ({
    threads: JSON.parse(localStorage.getItem('chatThreads') || '[]'),
    ledger: JSON.parse(localStorage.getItem('plc.encounters.v1') || 'null')
  }));
}

async function assertVisibleNeri(page, individualId) {
  await openInstructions(page);
  await page.locator('#savedCharactersBtn').click();
  const item = page.locator(`.char-item[data-individual="${individualId}"]`);
  await item.getByRole('button', { name: 'Details' }).click();
  const details = page.locator('.char-details');
  assert.equal((await details.locator('.char-resource[data-resource="asset:card"] pre').textContent()).trimEnd(), card.trimEnd());
  const image = details.locator('.char-resource[data-resource="asset:chart"] img');
  await image.waitFor();
  assert.ok(await image.evaluate(node => node.complete && node.naturalWidth > 0));
  await page.locator('.app-dialog:has(.char-details) .dialog-actions .primary').click();
  await page.locator('.app-dialog:has(.char-library) .dialog-actions .primary').click();
}

try {
  const source = await fresh('rich-backup-source', 18672, { build: true });
  const original = await admitCharacter(source, 'Neri', neri);
  const unselected = await admitCharacter(source, 'Pip', pip);
  await source.locator('#messageInput').fill(prompt);
  await source.locator('#sendBtn').click();
  await source.waitForFunction(() => /Response complete/.test(document.querySelector('#generationStatus').textContent));
  const thread = await source.evaluate(() => window.plcApp.currentThreadId());
  const pair = await source.evaluate(async ({ thread, individualId, holder }) => {
    const encounters = window.plcApp.encounters;
    const registered = await encounters.registerParticipant({ thread, storedCharacterId: individualId });
    if (!registered.ok) throw new Error(registered.message || registered.code);
    const mapped = await encounters.mapHolder({ participant: registered.participant.id, holder });
    if (!mapped.ok) throw new Error(mapped.message || mapped.code);
    const reported = await encounters.receive({
      thread, speaker: registered.participant.id, expression: 'external', modality: 'text',
      text: 'Synthetic attributed encounter line', transcript: true,
      occurrence: { source: 'test:portable-import', id: 'synthetic-line' }
    });
    if (!reported.ok) throw new Error(reported.message || reported.code);
    return { actor: registered.participant.id, message: reported.messageId, event: reported.event.id };
  }, { thread, individualId: original.individualId, holder });
  await message(source, pair.message).waitFor();
  assert.equal(await message(source, pair.message).getAttribute('data-attr-event'), pair.event);
  await vaultOn(source);

  const legacyBytes = await backup(source, false);
  const legacy = JSON.parse(await decryptString(JSON.parse(legacyBytes), password));
  assert.equal(legacy.format, 'plc-backup/1');
  assert.equal(Object.hasOwn(legacy, 'closure'), false);

  const fullBytes = await backup(source, true);
  const full = readRichBackup(JSON.parse(await decryptString(JSON.parse(fullBytes), password)));
  assert.deepEqual(full.characters, [original, unselected]);
  const richBytes = await backup(source, true, { selected: true });
  const envelope = JSON.parse(richBytes);
  assert.equal(envelope.format, 'plc-encrypted-backup/1');
  assert.doesNotMatch(richBytes.toString(), /Synthetic attributed encounter line|Neri|asset:chart/);
  const rich = JSON.parse(await decryptString(envelope, password));
  const portable = readRichBackup(rich);
  assert.equal(rich.format, 'plc-backup/2');
  assert.deepEqual(portable.threads.map(record => record.id), [thread]);
  assert.equal(Object.hasOwn(rich, 'prefs'), false);
  assert.ok(portable.threads.some(record => record.id === thread && record.messages.some(part => part.id === pair.message)));
  assert.deepEqual(portable.characters, [original]);
  assert.ok(portable.characters[0].source.bytes.some(asset => Buffer.from(asset.data, 'base64').equals(chart)));
  const carried = portable.encounters;
  assert.equal(carried.encounters[encounterId(thread)].msgs[pair.message], pair.event);
  assert.equal(carried.participants[pair.actor].individualId, original.individualId);
  assert.equal(carried.events[pair.event].authority, 'none');
  assert.ok(!JSON.stringify(rich).includes(holder));
  console.log('PASS encrypted rich backup contains stable conversation, encounter and character references and exact asset bytes');

  const target = await fresh('rich-backup-target', 18673);
  await vaultOn(target);
  await openBackup(target, richBytes);
  const preview = target.locator('.app-dialog:has-text("Restore protected backup")');
  await preview.getByRole('button', { name: 'Restore saved identities' }).click();
  await preview.waitFor({ state: 'detached' });
  await closeTransfer(target);
  await chat(target, thread).click();
  await message(target, pair.message).waitFor();
  assert.equal(await message(target, pair.message).getAttribute('data-attr-event'), pair.event);
  assert.deepEqual(await savedCharacters(target), portable.characters);
  const authority = await target.evaluate(({ thread, actor, holder }) => {
    const encounters = window.plcApp.encounters;
    return {
      character: encounters.participants({ thread }).find(part => part.id === actor)?.individualId,
      holder: encounters.resolveHolder({ thread, holder })
    };
  }, { thread, actor: pair.actor, holder });
  assert.equal(authority.character, original.individualId);
  assert.equal(authority.holder, null);
  assert.equal(await target.evaluate(key => localStorage.getItem(key), charactersKey), null);

  await target.reload();
  await target.locator('#unlockPass').fill(vaultPassword);
  await target.locator('#unlockPass').press('Enter');
  await ready(target);
  await chat(target, thread).click();
  await message(target, pair.message).waitFor();
  assert.equal(await message(target, pair.message).getAttribute('data-attr-event'), pair.event);
  await assertVisibleNeri(target, original.individualId);
  console.log('PASS fresh encrypted profile restores original references, displays verified assets after cold unlock, and restores no holder authorization');

  await openBackup(target, richBytes);
  await preview.getByRole('button', { name: 'Copy conversations' }).click();
  await preview.waitFor({ state: 'detached' });
  await closeTransfer(target);
  await target.waitForFunction(id => window.plcApp.currentThreadId() !== id, thread);
  const copied = await target.evaluate(() => window.plcApp.currentThread());
  const copiedMessage = copied.messages.find(part => part.content === 'Synthetic attributed encounter line');
  assert.ok(copiedMessage);
  assert.notEqual(copied.id, thread);
  await message(target, copiedMessage.id).waitFor();
  const copyEvent = await message(target, copiedMessage.id).getAttribute('data-attr-event');
  assert.ok(copyEvent);
  assert.notEqual(copyEvent, pair.event);
  assert.equal(await chat(target, thread).count(), 1);
  assert.deepEqual(await savedCharacters(target), portable.characters);
  assert.equal(builds[1].api.requests.filter(request => request.url === '/v1/chat/completions').length, 0);
  console.log('PASS copying a conversation gives it a new conversation and event identity and leaves the original available');

  const plain = await fresh('rich-backup-plain-recovery', 18675);
  await openBackup(plain, richBytes);
  const plainPreview = plain.locator('.app-dialog:has-text("Restore protected backup")');
  const restore = plainPreview.getByRole('button', { name: 'Restore saved identities' });
  await refuseImportedTranscriptOnce(plain, thread, original.individualId);
  await restore.click();
  await plain.locator('#toast').filter({ hasText: 'Saved the character records.' }).waitFor();
  assert.match(await plain.locator('#toast').textContent(), /could not save your chats/);
  assert.deepEqual(await plain.evaluate(() => window.richBackupRefusal), { writes: 1, alreadyKeptCharacter: true });
  assert.equal(await chat(plain, thread).count(), 0);
  const failedPlain = await plainRecords(plain);
  assert.ok(!failedPlain.threads.some(record => record.id === thread));
  assert.equal(failedPlain.ledger?.events?.[pair.event], undefined);
  assert.deepEqual(await savedCharacters(plain), portable.characters);
  await plainPreview.getByRole('button', { name: 'Cancel', exact: true }).click();
  await closeTransfer(plain);
  await assertVisibleNeri(plain, original.individualId);

  await plain.reload();
  await ready(plain);
  assert.equal(await chat(plain, thread).count(), 0);
  assert.deepEqual(await savedCharacters(plain), portable.characters);
  await openBackup(plain, richBytes);
  await restore.click();
  await plainPreview.waitFor({ state: 'detached' });
  await closeTransfer(plain);
  await chat(plain, thread).click();
  await message(plain, pair.message).waitFor();
  assert.equal(await message(plain, pair.message).getAttribute('data-attr-event'), pair.event);
  const recovered = await plainRecords(plain);
  const recoveredThreads = recovered.threads.filter(record => record.id === thread);
  assert.equal(recoveredThreads.length, 1);
  assert.equal(recoveredThreads[0].messages.filter(part => part.id === pair.message).length, 1);
  assert.equal(recovered.ledger.encounters[encounterId(thread)].msgs[pair.message], pair.event);
  const matchingEvents = Object.values(recovered.ledger.events).filter(event =>
    event.occ.source === 'test:portable-import' && event.occ.id === 'synthetic-line');
  assert.deepEqual(matchingEvents.map(event => event.id), [pair.event]);
  assert.equal(recovered.ledger.participants[pair.actor].individualId, original.individualId);
  assert.equal(Object.hasOwn(recovered.ledger, 'intent'), false);
  assert.deepEqual(await savedCharacters(plain), portable.characters);
  console.log('PASS plain restore recovers after one transcript write refusal, retaining characters and writing exact conversation identities once');

  // Optional direct refusal by a previously built application. It is served by
  // the same harness in a separate profile and is never changed by this test.
  if (process.env.PLC_E2E_OLDER_BUILD) {
    const activeBuild = process.env.SERVE_DIR;
    process.env.SERVE_DIR = process.env.PLC_E2E_OLDER_BUILD;
    try {
      const older = await fresh('rich-backup-older-reader', 18674);
      await openBackup(older, richBytes);
      const refusal = older.locator('.app-dialog:has-text("Import failed")');
      assert.match(await refusal.innerText(), /newer version.*Nothing was changed/s);
      assert.equal(await chat(older, thread).count(), 0);
    } finally {
      if (activeBuild === undefined) delete process.env.SERVE_DIR;
      else process.env.SERVE_DIR = activeBuild;
    }
    console.log('PASS preceding build refuses the whole version 2 file');
  } else {
    const future = Buffer.from(JSON.stringify(await encryptString(JSON.stringify({ ...rich, format: 'plc-backup/3' }), password)));
    await openBackup(target, future);
    const refusal = target.locator('.app-dialog:has-text("Import failed")');
    assert.match(await refusal.innerText(), /newer version.*Nothing was changed/s);
    assert.equal(await chat(target, thread).count(), 1);
    console.log('PASS unknown future backup version is refused whole');
  }
  for (const run of builds) assert.deepEqual(run.errors, []);
} catch (error) {
  for (const run of builds) {
    const status = await run.page.evaluate(() => ({
      startup: document.querySelector('#startupBanner')?.textContent,
      toast: document.querySelector('#toast')?.textContent,
      dialog: [...document.querySelectorAll('.app-dialog')].map(dialog => dialog.querySelector('h2')?.textContent)
    })).catch(() => ({}));
    console.error(run.origin, run.errors, status);
  }
  throw error;
} finally {
  for (const run of builds.reverse()) await run.close();
}
