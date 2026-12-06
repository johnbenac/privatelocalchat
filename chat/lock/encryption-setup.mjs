// The recovery step of turning encryption on, and of making a new recovery code later (T1075, docs/ENCRYPTION-AT-REST-PLAN.md step 6.2).
// One card, used by every dialog that can turn encryption on: it makes a recovery code, shows it ONCE, asks the person to type it back to prove they have it, and says
// plainly what no code means. result() is what the dialog acts on: { code } (confirmed), { none: true } (the person said, in words, that they do not want one) or { error }.
// Nothing is stored here. The code is handed to vault.enable / vault.setRecoveryCode and exists nowhere else (chat/vault/recovery.mjs).
import { generateRecoveryCode, sameRecoveryCode } from '../vault/recovery.mjs';

export const NO_RECOVERY_WARNING = 'Without a recovery code, if you forget your passphrase your chats, documents, memory and settings cannot be opened by anyone, ever. There is no reset and nobody can recover them for you.';

export function createRecoveryCard({ el, optional = true, copyText = null, notify = () => {}, makeCode = generateRecoveryCode } = {}) {
  const code = makeCode();
  const root = el('div', 'set-card recovery-card');
  const lead = el('p', 'set-note sec-note', 'Your recovery code. It opens your data if you forget your passphrase. It is shown only now and is not kept anywhere on this device, so write it down or save it somewhere safe, away from this device.');
  const box = el('div', 'recovery-code', code); box.id = 'recoveryCodeBox'; box.setAttribute('aria-label', 'Your recovery code'); box.style.cssText = 'font-family:ui-monospace,monospace;font-size:1.15rem;letter-spacing:.06em;padding:.6rem .8rem;border:1px dashed currentColor;border-radius:.5rem;margin:.5rem 0;user-select:all;word-break:break-all';
  const copy = el('button', 'set-btn', 'Copy'); copy.type = 'button'; copy.id = 'recoveryCopy';
  copy.addEventListener('click', async () => {
    try { await navigator.clipboard.writeText(code); notify('Recovery code copied. Paste it somewhere safe, not into a chat.'); }
    catch { const range = document.createRange(); range.selectNodeContents(box); const sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(range); notify('Select and copy the code.'); }
  });
  const save = el('button', 'set-btn', 'Save as a file'); save.type = 'button'; save.id = 'recoverySave';
  save.addEventListener('click', () => {
    const text = 'Private Local Chat recovery code\n\n' + code + '\n\nThis code opens the encrypted data of Private Local Chat on ' + location.host + ' if you forget your passphrase.\nKeep this file away from the device that holds the data. Anyone who has this code and the encrypted data on this device can read it.\n';
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a'); a.href = url; a.download = 'private-local-chat-recovery-code.txt'; document.body.appendChild(a); a.click(); a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 2000);
  });
  const tools = el('div', 'set-actions'); tools.style.cssText = 'display:flex;gap:.5rem;flex-wrap:wrap'; tools.append(copy, save);
  const confirmLabel = el('label', 'set-label', 'Type the code again to confirm you have it'); const confirmInput = el('input'); confirmInput.type = 'text'; confirmInput.id = 'recoveryConfirm'; confirmInput.autocomplete = 'off'; confirmInput.autocapitalize = 'characters'; confirmInput.spellcheck = false; confirmInput.placeholder = 'XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX-XXXX'; confirmLabel.htmlFor = 'recoveryConfirm';
  root.append(lead, box, tools, confirmLabel, confirmInput);
  let none = null;
  if (optional) {
    const warn = el('p', 'danger sec-note', NO_RECOVERY_WARNING); warn.id = 'recoveryWarning';
    none = el('input'); none.type = 'checkbox'; none.id = 'recoveryNone';
    const noneLabel = el('label', 'set-row'); noneLabel.append(none, document.createTextNode(' I do not want a recovery code. I understand that a forgotten passphrase cannot be recovered.'));
    root.append(warn, noneLabel);
  }
  return {
    node: root, code,
    result() {
      if (none?.checked) return { none: true };
      if (!confirmInput.value.trim()) return { error: optional ? 'Type the recovery code again to confirm you have it, or tick that you do not want one.' : 'Type the recovery code again to confirm you have it.' };
      if (!sameRecoveryCode(confirmInput.value, code)) return { error: 'That is not the same as the recovery code above. Check it and type it again.' };
      return { code };
    }
  };
}
