// "Hosted copy" in Settings > Data controls (T3426, docs/HOSTED-COPY.md): the only screens of chat/recovery/hosted-copy.mjs. It uses Platform's module, vendored in vendor/hosted-copy
// (scripts/hosted-module.mjs). It is loaded when the person opens Data controls, never at the start of the app, and nothing is asked of a service before a button is pressed.
//
// createHostedCopyView({ h, row, card, btn, api, dialogs, toast }) -> { element, refresh() }
//   h, row, card, btn: the Settings page's own helpers (chat/shell/shell.mjs)
//   api (made in index.html): { signIn: library-sign-in.mjs or null, arrived() -> { ok } | { error } | null (a sign-in that just came back, said once), load() -> Promise<{ copy, newRecoveryKey }>, describe(found) -> Promise<Node>, vaultOn(), download(name, text) }
//   dialogs (window.plcDialogs): open({ title, content, actions }), confirm(title, message, label, { danger })
import { HostedCopyError, MESSAGES, NEWEST_BROKEN } from './hosted-copy.mjs';
import { readHostedFile, writeHostedFile } from './hosted-files.mjs';
import { problemLine } from '../transfer/backup-contents.mjs';

const RECOVERY_FILE = 'private-local-chat-recovery.json';
/** A device has no name in Platform's data, so its code is shown, in groups that two people can compare. */
export const readableCode = (code) => String(code).replace(/^[a-z]+:/, '').replace(/(.{4})(?=.)/g, '$1 ');
const FILE = { true: 'Opens the copy when every device is lost.', false: 'The devices or the key changed since a recovery file was last saved here. Renew the file.', null: 'Opens the copy when every device is lost. None was saved on this device.' };
const many = (n, one, more) => n + ' ' + (n === 1 ? one : more);
export const cameIn = ({ added = 0, updated = 0 }) => [added && many(added, 'chat came in', 'chats came in'), updated && many(updated, 'chat went on', 'chats went on')].filter(Boolean).join(', ');

export function createHostedCopyView({ h, row, card, btn, api, dialogs, toast }) {
  const element = h('section', { class: 'hosted-copy', id: 'hostedCopy', 'aria-labelledby': 'hostedCopyTitle' });
  const title = h('h3', { id: 'hostedCopyTitle', text: 'Hosted copy' }), body = h('div'), status = h('p', { class: 'set-note', id: 'hostedCopyStatus', role: 'status', 'aria-live': 'polite' });
  element.append(title, body, status);
  let loaded = null, drawing = 0, answered = '';   // answered: what was typed for "Join now", so that a failure does not lose it
  const signIn = api.signIn ?? null, host = signIn && new URL(signIn.address).host;
  const load = () => (loaded ||= api.load().catch((error) => { loaded = null; throw error; }));
  const say = (text = '', bad = false) => { status.textContent = text; status.classList.toggle('error', bad); };
  /** `undone`: what did not happen, said when the newest copy itself is the trouble. */
  const words = (error, undone = 'No copy at the service was changed or deleted.') => (error instanceof HostedCopyError ? error.message + (NEWEST_BROKEN.has(error.code) ? ' ' + undone : '') : MESSAGES.unexpected);
  const note = (text) => h('p', { class: 'set-note', text });
  const code = (value) => h('code', { class: 'hosted-code', text: readableCode(value) });

  // ---- parts of a dialog ----
  let ids = 0;
  function field(label, { type = 'text', value = '', placeholder = '' } = {}) {
    const id = 'hosted-' + ++ids, input = h('input', { type, id, placeholder, autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'data-1p-ignore': '', 'data-lpignore': 'true' }); input.value = value;
    return { input, wrap: h('div', { class: 'form-group' }, h('label', { for: id, text: label }), input) };
  }
  const check = (label, on = false) => { const input = h('input', { type: 'checkbox' }); input.checked = on; return { input, wrap: h('label', { class: 'set-check' }, input, ' ' + label) }; };
  /** A text to take to another device: read, copied or saved. */
  function give(label, text, name) {
    const area = h('textarea', { rows: '3', readonly: '', 'aria-label': label, class: 'hosted-text' }); area.value = text;
    const copy = btn('Copy', async () => { try { await navigator.clipboard.writeText(text); toast('Copied.'); } catch { area.focus(); area.select(); toast('Select the text and copy it.'); } });
    return h('div', { class: 'form-group' }, h('div', { class: 'set-label', text: label }), area, h('div', { class: 'hosted-actions' }, copy, btn('Save as a file', () => api.download(name, text))));
  }
  /** A text from another device or a saved file: pasted or chosen. */
  function take(label) {
    const id = 'hosted-' + ++ids, area = h('textarea', { rows: '3', id, class: 'hosted-text', spellcheck: 'false', autocomplete: 'off' }), file = h('input', { type: 'file', accept: '.json,application/json', hidden: '', 'aria-label': label + ' (file)' });
    file.addEventListener('change', async () => { const [chosen] = file.files; if (chosen) area.value = await chosen.text(); file.value = ''; });
    return { area, wrap: h('div', { class: 'form-group' }, h('label', { for: id, text: label }), area, file, h('div', { class: 'hosted-actions' }, btn('Choose a file', () => file.click()))) };
  }
  /** A dialog with one step. It stays open, with everything typed in it, until the step has worked. `run` returns false to stay. */
  function ask(name, content, label, run, { danger = false, undone } = {}) {
    const said = h('p', { class: 'set-note', role: 'alert' });
    return dialogs.open({ title: name, content: [...content, said], actions: [{ label: 'Cancel' }, { label, primary: true, danger, close: false, run: async (dialog, button) => {
      said.textContent = ''; said.classList.remove('error'); button.setAttribute('aria-busy', 'true'); button.disabled = true;
      try { if (await withApproval(run) !== false) dialog.close(); } catch (error) { said.textContent = words(error, undone); said.classList.add('error'); } finally { button.removeAttribute('aria-busy'); button.disabled = false; void refresh(); }
    } }] });
  }
  const tell = (name, content, actions = [{ label: 'OK', primary: true }]) => dialogs.open({ title: name, content, actions });

  /** Goes on after the person has vouched for a device this one does not know. */
  async function withApproval(run, approve = async (kid, administrator) => (await load()).copy.approveDevice(kid, { administrator })) {
    for (;;) try { return await run(); } catch (error) {
      if (error?.code !== 'signer_unknown' || !error.kid) throw error;
      const yes = await dialogs.confirm('A device this one does not know', `A copy was saved by the device with the code\n${readableCode(error.kid)}\n` + (error.administrator ? 'It also says that it manages the copy now.\n' : '') + 'Look at the code on that device itself. Go on only if it is the same.', 'The codes are the same', { danger: true });
      if (!yes) throw error; await approve(error.kid, error.administrator);
    }
  }
  /** A button of the section: one at a time, with the result or the reason in one line below. */
  async function act(run, busy) {
    if (element.getAttribute('aria-busy') === 'true') return;
    element.setAttribute('aria-busy', 'true'); for (const b of body.querySelectorAll('button')) b.disabled = true; say(busy);
    try { say(await withApproval(run) || ''); } catch (error) { if (error?.problems?.length) incomplete(error.problems); say(words(error), true); } finally { element.removeAttribute('aria-busy'); await refresh(); }
  }
  const listed = (problems) => h('ul', { class: 'flow-changes' }, problems.map((p) => h('li', { text: problemLine(p) })));
  function incomplete(problems) {
    tell('Part of the newest copy is not here', [note('These items are in the newest copy and could not be put back on this device. If you save now, the new copy will not have them.'), listed(problems)],
      [{ label: 'Do not save', primary: true }, { label: 'Save without them', danger: true, run: () => { void save({ leaveOut: true }); } }]);
  }
  const at = (time) => (time ? new Date(time).toLocaleString() : 'not yet');

  // ---- steps ----
  const save = (options = {}) => act(async () => { const { copy } = await load(), done = await copy.publishNow(options), more = cameIn(done); return 'Saved. ' + (more ? more + ' from another device first.' : '') + (done.replaced ? 'No earlier copy at the service could be used any more.' : ''); }, 'Saving the copy…');
  const restore = () => act(async () => { const { copy } = await load(), got = await copy.restore(); if (got.problems.length) tell('Not everything was restored', [listed(got.problems)]); return cameIn(got) ? cameIn(got) + '.' : 'Nothing new: everything in the copy is here already.'; }, 'Fetching the copy…');
  const keysNote = () => (api.vaultOn() ? note('This device’s keys for the copy are encrypted with your passcode, like your chats.') : note('The app has no passcode here. This device’s keys for the copy can then be read in this browser’s storage, like your chats. A passcode encrypts both (Security).'));

  /** `own`: a service the person names, with a token. Otherwise the one the person has signed in to. */
  function setUp(own) {
    const address = field('Address of the service', { placeholder: 'https://' }), token = field('Token', { type: 'password' }), documents = check('Also copy documents'); let key = null;
    ask('Set up a hosted copy', [note('Your chats, projects, memory, presets and preferences are sealed on this device and saved at ' + (own ? 'the service you name' : host) + '. The service cannot read them. This device will manage the copy.'), ...(own ? [address.wrap, token.wrap] : []), documents.wrap, keysNote()], 'Save the first copy', async () => {
      const { copy, newRecoveryKey } = await load(); key ??= await newRecoveryKey();   // the same key when the step is done again after a failure
      await copy.start({ ...(own ? { address: address.input.value.trim(), token: token.input.value.trim() } : { signedIn: true }), recoveryKey: key, documents: documents.input.checked }); void showFile(key);
    });
  }
  /** The recovery key and its file. The key is not stored here, so this is the only time the app can show it. */
  async function showFile(recoveryKey) {
    const { copy } = await load(), file = await copy.recoveryFile(recoveryKey), signedIn = (await copy.status()).signIn;
    const key = h('code', { class: 'hosted-code', id: 'hostedRecoveryKey', text: recoveryKey });
    tell('Keep the recovery file', [note('If you lose every device, this file and ' + (signedIn ? 'your sign-in' : 'the token') + ' bring your chats back. The app does not keep the key. Keep the file somewhere else than on this device, and private: whoever has it and ' + (signedIn ? 'can sign in as you' : 'the token') + ' can read the copy.'),
      h('div', { class: 'set-label', text: 'Recovery key' }), key, h('div', { class: 'hosted-actions' }, btn('Save the recovery file', async () => { api.download(RECOVERY_FILE, writeHostedFile('recovery', file)); try { await copy.recoveryFileSaved(file); } catch (error) { say(words(error), true); } await refresh(); }, 'primary')),
      note('Then you can test the recovery: the app opens the hosted copy with the saved file and says what is in it. Nothing is changed.')],
    [{ label: 'Close' }, { label: 'Test the recovery', primary: true, run: () => testRecovery() }]);
  }
  function testRecovery() {
    const file = take('Recovery file');
    ask('Test the recovery', [note('Choose the recovery file you saved. The app opens the hosted copy with it and says what is in it. Nothing is changed, here or at the service.'), file.wrap], 'Test', async () => {
      const { copy } = await load(), { found } = await copy.testRecovery(readHostedFile('recovery', file.area.value));
      tell('What is in the hosted copy', [h('p', { text: 'The recovery file works.' }), await api.describe(found)], [{ label: 'Done', primary: true }]);
    });
  }
  function renewFile() {
    const file = take('Recovery file you have');
    ask('Renew the recovery file', [note('The file also says which devices the copy has, so it should be saved again after a device was added or removed. The key in it stays the same.'), file.wrap], 'Go on', async () => { await showFile(readHostedFile('recovery', file.area.value).recoveryKey); });
  }
  function newKey() {
    ask('Make a new recovery key', [note('For a lost recovery file, or one that somebody else has seen. The old key does not open any copy saved from now on. It still opens older copies until you delete them.')], 'Make a new key', async () => {
      const { copy, newRecoveryKey } = await load(), key = await newRecoveryKey(); await copy.changeRecovery(key); void showFile(key);
    }, { undone: 'The recovery key was not changed: the old one is still the right one.' });
  }
  function addDevice({ address, library, signIn: signedIn }) {
    const request = take('Request from the new device');
    ask('Add a device', [note('1. On the new device open Settings, Data controls, Hosted copy, and choose Join. It needs this invitation and ' + (signedIn ? 'the same sign-in' : 'the token') + '.'), give('Invitation', writeHostedFile('invitation', { address, library }), 'hosted-copy-invitation.json'), note('2. The new device shows a request and a code. Bring the request here.'), request.wrap], 'Go on', async () => {
      const asked = readHostedFile('request', request.area.value); if (asked.library !== library) throw new HostedCopyError('file_other');
      if (!await dialogs.confirm('Compare the code', `Does the new device show this code?\n${readableCode(asked.code)}\nCompare it with the screen of that device, not with a message. The device can then read all your copied chats.`, 'The codes are the same')) return false;
      const kit = await withApproval(async () => (await load()).copy.acceptDevice(asked.request, { code: asked.code }));
      tell('The device is let in', [note('3. Bring this answer to the new device.'), give('Answer', writeHostedFile('answer', { library, kit }), 'hosted-copy-answer.json'), note('The recovery file should be renewed now, so that it names the new device.')]);
    });
  }
  function joinHere(own) {
    const invitation = take('Invitation'), token = field('Token', { type: 'password' });
    ask('Join a hosted copy', [note('On the device that manages the copy choose Add a device. Bring the invitation from there.' + (own ? ' The token is not in it.' : '')), invitation.wrap, ...(own ? [token.wrap] : []), keysNote()], 'Make a request', async () => {
      const { address, library } = readHostedFile('invitation', invitation.area.value); await (await load()).copy.proposeThisDevice({ address, library, ...(own ? { token: token.input.value.trim() } : { signedIn: true }) });
    });
  }
  function removeDevice(kid) {
    ask('Remove this device?', [code(kid), note('It cannot open any copy saved from now on. It can still open older copies that it can fetch or already has, and the chats on it stay there.')], 'Remove', async () => {
      const { copy } = await load(); await copy.revokeDevice(kid);
      if ((await copy.status()).signIn) return void tell('The device was removed', [note('It can still open older copies while it can sign in as you. Delete the older copies, once the newest one is checked. If somebody else has that device, remove its passkey from your account too. The recovery file should be renewed.')],
        [{ label: 'Later' }, { label: 'Check the newest copy', primary: true, run: () => checkNewest() }]);
      tell('The device was removed', [note('It can still open older copies. Two steps close that: change the token at the service and enter the new one here, and delete the older copies, once the newest one is checked. The recovery file should be renewed too.')],
        [{ label: 'Later' }, { label: 'Check the newest copy', run: () => checkNewest() }, { label: 'Enter the new token', primary: true, run: () => newToken() }]);
    }, { danger: true, undone: 'The device was not removed: it can still open the copies.' });
  }
  function newToken() { const token = field('Token', { type: 'password' }); ask('Enter the token', [token.wrap], 'Save', async () => { if (!token.input.value.trim()) throw new HostedCopyError('token_needed'); await (await load()).copy.setToken(token.input.value.trim()); }); }
  /** Deleting is offered only after the newest copy was found good; deleteOlder() then looks at it once more. */
  async function checkNewest() {
    let good = false; await act(async () => { await (await load()).copy.checkNewest(); good = true; return 'The newest copy is good.'; }, 'Checking the newest copy…');
    if (good && await dialogs.confirm('Delete older copies?', 'The newest copy was opened and is good. Only it stays at the service. A copy that somebody already fetched is not reached by this.', 'Delete older copies', { danger: true })) await act(async () => { const { deleted } = await (await load()).copy.deleteOlder(); return deleted ? 'Deleted: ' + many(deleted, 'older copy', 'older copies') + '.' : 'There were no older copies.'; }, 'Deleting older copies…');
  }
  function recover(own) {
    const file = take('Recovery file'), token = field('Token', { type: 'password' }), vouched = { approved: [], administrator: [] };
    ask('Recover with the recovery file', [note('For when every other device is lost. This device takes their place: the others can no longer save or open new copies. Chats that are here stay.'), file.wrap, ...(own ? [token.wrap] : []), keysNote()], 'Recover', async () => {
      const { address, recoveryKey, kit } = readHostedFile('recovery', file.area.value), { copy } = await load();
      const got = await withApproval(() => copy.recover({ address, recoveryKey, kit, ...(own ? { token: token.input.value.trim() } : { signedIn: true }), ...(vouched.approved.length && { approved: vouched.approved }), ...(vouched.administrator.length && { administrator: vouched.administrator }) }), async (kid, administrator) => { (administrator ? vouched.administrator : vouched.approved).push(kid); });
      say('Recovered. ' + (cameIn(got) || 'Everything in the copy was here already') + '.'); if (got.problems.length) tell('Not everything was restored', [listed(got.problems)]); await showFile(recoveryKey);
    }, { danger: true });
  }
  async function turnOff() {
    if (await dialogs.confirm('Turn off the hosted copy here?', 'This device forgets its keys for the copy and the token. Your chats here and the copy at the service both stay. If no other device and no recovery file is left, nobody can open the copy again.', 'Turn off here', { danger: true })) await act(async () => { await (await load()).copy.forget(); return 'The hosted copy is off on this device.'; }, '');
  }

  async function deleteCopy() {
    if (await dialogs.confirm('Delete the hosted copy?', 'Every copy at the service is deleted, for all your devices, and the recovery file is of no use any more. The chats on your devices stay. Do this before you delete your account at the service.', 'Delete the hosted copy', { danger: true })) await act(async () => { await (await load()).copy.deleteCopy(); return 'The hosted copy is deleted.'; }, 'Deleting the hosted copy…');
  }

  // ---- what the section shows ----
  /** The page goes to the provider; it comes back to this section. */
  const signInNow = () => act(async () => { try { await signIn.begin(); } catch { throw new HostedCopyError('sign_in_failed'); } return 'Going to the sign-in…'; }, 'Going to the sign-in…');
  const begin = (own) => card(row('Set up', 'This device saves the first copy and manages it.', btn('Set up', () => setUp(own))), row('Join', 'Another device of yours already has a hosted copy.', btn('Join', () => joinHere(own))), row('Recover', 'Every other device is lost and you have the recovery file.', btn('Recover', () => recover(own))));
  const WHAT = 'A sealed copy of your chats at a service, for another device or for the day this one is lost. The service cannot read it. It is saved only when you press Save now.';
  const offered = () => [note(WHAT),
    signIn.ready() ? begin(false) : card(row(signIn.label, `Your copy is kept at ${host}, for the account you sign in with. The app leaves this page for the sign-in and comes back here.`, btn('Sign in', signInNow, 'primary'))),
    note('The service sees that you use this app, a number for your account, your network address, your devices’ codes, and when and how much you save. It does not see what is in the copy.'),
    h('details', { class: 'hosted-own', id: 'hostedOwn' }, h('summary', { text: 'A service of your own' }), note('You need its address and a token for it.'), begin(true))];
  const off = () => (signIn ? offered() : [note('A sealed copy of your chats at a service you choose, for another device or for the day this one is lost. The service cannot read it. It is saved only when you press Save now.'), note('You need the address of a library service and a token for it. The app does not come with one.'), begin(true)]);
  function asking(state) {
    const answer = take('Answer from the managing device'); answer.area.value = answered;
    const join = state.signIn && state.tokenNeeded ? btn('Sign in to join', signInNow, 'primary') : btn('Join now', () => act(async () => { answered = answer.area.value; const { library, kit } = readHostedFile('answer', answered); if (library !== state.library) throw new HostedCopyError('file_other'); const got = await (await load()).copy.join({ kit }); answered = ''; return 'This device has joined. ' + (cameIn(got) || 'Nothing new came in') + '.'; }, 'Joining…'));
    return [note('Bring the request to the device that manages the copy, and compare the code there with this one.'), h('div', { class: 'set-label', text: 'Code of this device' }), code(state.code),
      ...(state.request ? [give('Request', writeHostedFile('request', state), 'hosted-copy-request.json')] : []), answer.wrap, h('div', { class: 'hosted-actions' }, join, btn('Turn off here', turnOff, 'danger'))];
  }
  const WHY = { copy_missing: 'the service no longer has it', copy_altered: 'it was damaged at the service', list_refused: 'it has a wrong device list', key_refused: 'it cannot be opened' };
  /** Only the managing device goes back to an older copy, so only it can tell. It stays until the person has read it. */
  const skipped = (state) => h('div', { class: 'hosted-skipped', id: 'hostedSkipped' }, h('h4', { text: state.skipped.length === 1 ? 'A newer copy could not be used' : 'Newer copies could not be used' }),
    h('ul', { class: 'flow-changes' }, state.skipped.map((p) => h('li', { text: `Saved ${at(p.savedAt)} by ${p.device === state.code ? 'this device' : 'the device ' + readableCode(p.device)}: ${WHY[p.code] ?? WHY.key_refused}.` }))),
    note('The app went back to the newest copy that works. Chats that were only in the others are missing from it. Press Save now on every device that still has them.'),
    h('div', { class: 'hosted-actions' }, btn('I have read this', () => act(async () => { await (await load()).copy.skippedSeen(state.skipped[0].copy); }, ''))));
  const stopped = (state) => [note(state.state === 'recover' ? 'The recovery was not finished. Do it again with the same recovery file' + (state.signIn ? '' : ' and token') + '; it goes on where it stopped.' : 'Setting up was not finished. Turn it off here and set it up again.'),
    h('div', { class: 'hosted-actions' }, ...(state.state === 'recover' ? [state.signIn && state.tokenNeeded ? btn('Sign in', signInNow, 'primary') : btn('Recover', () => recover(!state.signIn))] : []), btn('Turn off here', turnOff, 'danger'))];
  function on(state) {
    const documents = h('input', { type: 'checkbox', 'aria-label': 'Also copy documents' }); documents.checked = state.documents;
    const device = (kid) => h('li', { class: 'hosted-device' }, code(kid), h('span', { class: 'set-note', text: [kid === state.code && 'this device', kid === state.manager && 'manages the copy'].filter(Boolean).join(', ') }), state.manages && kid !== state.code ? btn('Remove', () => removeDevice(kid), 'danger') : null);
    return [...(state.skipped.length ? [skipped(state)] : []), card(
      row('Copy', `Last saved or fetched here: ${at(state.savedAt)}. At ${state.address}.`, h('div', { class: 'hosted-actions' }, btn('Save now', () => save({ documents: documents.checked }), 'primary'), btn('Restore', restore))),
      row('Documents', 'Files in your library make the copy larger.', documents),
      ...(state.signIn ? [] : state.tokenNeeded ? [row('Token', 'Needed again: it is not kept on this device.', btn('Enter the token', newToken))] : [row('Token', 'If it was changed at the service.', btn('Enter a new token', newToken))]),
      ...(state.recovery ? [row('Recovery file', FILE[state.fileCurrent], h('div', { class: 'hosted-actions' }, btn('Test the recovery', testRecovery), btn('Renew the file', renewFile)))] : []),
      ...(state.manages ? [row('Recovery key', 'For a lost or a seen recovery file.', btn('Make a new key', newKey)), row('Older copies', 'Kept at the service until you delete them. That is offered when the newest copy was checked and is good.', btn('Check the newest copy', checkNewest)), row('Delete the hosted copy', 'Everything at the service, for all your devices.', btn('Delete it', deleteCopy, 'danger'))] : [])),
    h('h4', { text: 'Devices' }), h('ul', { class: 'hosted-devices', id: 'hostedDevices' }, state.devices.map(device)),
    h('div', { class: 'hosted-actions' }, state.manages ? btn('Add a device', () => addDevice(state)) : null, btn('Turn off here', turnOff, 'danger')),
    ...(state.manages ? [] : [note('Devices are added and removed on the device that manages the copy.')]),
    note('A chat that you delete on one device comes back from another device that still has it. A removed device can still open older copies.'), keysNote()];
  }

  async function refresh() {
    const turn = ++drawing; let parts;
    const back = api.arrived?.(); if (back) say(back.ok ? 'Signed in.' : words(new HostedCopyError(Object.hasOwn(MESSAGES, back.error) ? back.error : 'sign_in_failed')), !back.ok);
    try {
      const { copy } = await load(), state = await copy.status();
      parts = state.state === 'off' ? off() : state.state === 'ask' ? asking(state) : state.state === 'on' && state.devices ? on(state) : state.state === 'on' ? [note(state.signIn ? 'Sign in to save, restore or change the copy. The app asks for it again after it was reloaded.' : 'Enter the token to go on.'), h('div', { class: 'hosted-actions' }, state.signIn ? signIn && btn('Sign in', signInNow, 'primary') : btn('Enter the token', newToken), btn('Turn off here', turnOff, 'danger'))] : stopped(state);
    } catch (error) { parts = [note(words(error)), h('div', { class: 'hosted-actions' }, btn('Turn off here', turnOff, 'danger'))]; }
    if (turn === drawing && element.getAttribute('aria-busy') !== 'true') body.replaceChildren(...parts);
  }
  return { element, refresh };
}
