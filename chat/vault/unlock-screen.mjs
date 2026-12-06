// The unlock screen: shown before anything else when a vault exists. It is self-contained (the app has not started, so nothing else exists yet) and uses the page's
// existing lock-screen styles. unlockScreen.unlock({ vault, header, marker }) resolves with the unlocked vault session.
//   - a passphrase field; wrong guesses wait longer after the fifth (chat/crypto.mjs lockDelaySeconds)
//   - a "Unlock with Face ID / Touch ID" button when the vault has a passkey (chat/vault/passkey.mjs)
//   - "Use my recovery code" when the vault has one: the code opens it and a NEW passphrase is chosen on the spot (chat/vault/recovery.mjs)
//   - "Forgot it?" erases everything after two explicit steps (there is no recovery, and the screen says so)
import { lockDelaySeconds } from "../crypto.mjs";
import { createPadlock, playPadlock } from "../lock/padlock.mjs";
import { recoverySecret, normalizeRecoveryCode } from "./recovery.mjs";

const h = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
export const unlockScreen = {
  unlock({ vault, header, marker = {}, erase = null }) {
    return new Promise((resolve) => {
      try { const theme = localStorage.getItem("plc.theme.v1"); if (theme === "dark" || theme === "light") document.documentElement.setAttribute("data-theme", theme); } catch { /* private mode: the default theme */ }
      document.documentElement.classList.add("locked"); window.__plcVaultLocked = true; // the page's start-up check must not call a waiting unlock screen a failed start
      const app = document.getElementById("app"); if (app) { app.inert = true; app.setAttribute("aria-hidden", "true"); }
      const screen = h("div", "lock-screen"); screen.id = "lockScreen"; screen.setAttribute("role", "dialog"); screen.setAttribute("aria-modal", "true"); screen.setAttribute("aria-label", "Unlock Private Local Chat");
      const form = h("form"); const icon = h("div", "lock-icon"); icon.appendChild(createPadlock());
      const title = h("h2", null, "Private Local Chat is locked");
      const note = h("p", "muted lock-note", "Your chats, documents, memory and settings are encrypted. Type your passphrase to open them."); 
      const user = h("input", "sr-only"); user.type = "text"; user.name = "username"; user.autocomplete = "username"; user.value = "Private Local Chat"; user.tabIndex = -1; user.setAttribute("aria-hidden", "true"); user.readOnly = true; // gives the OS password manager a fixed name, so it does not ask the person for one
      const label = h("label", "sr-only", "Passphrase"); label.htmlFor = "unlockPass";
      const pass = h("input"); pass.type = "password"; pass.id = "unlockPass"; pass.autocomplete = "current-password"; pass.placeholder = "Passphrase"; pass.autofocus = true;
      const go = h("button", "primary", "Unlock"); go.type = "submit";
      const msg = h("p", "danger"); msg.setAttribute("role", "alert");
      const face = h("button", "secondary", "Unlock with Face ID or Touch ID"); face.type = "button"; face.id = "unlockPasskey"; face.hidden = true;
      const forgot = h("button", "link-btn", "Forgot the passphrase?"); forgot.type = "button";
      const hasRecovery = (header.wraps || []).some((w) => w.type === "recovery");
      const erasePanel = h("div", "lock-erase"); erasePanel.hidden = true;
      erasePanel.append(h("p", "danger", (hasRecovery ? "If you have your recovery code, use it above instead of erasing anything. Without the passphrase or the recovery code there is no way to open your data. " : "There is no way to recover a forgotten passphrase. ") + " You can erase everything this app saved in this browser (chats, documents, memory, settings) and start over. Downloaded models are kept."));
      const eraseGo = h("button", "danger", "Erase everything and start over"); eraseGo.type = "button";
      const eraseNo = h("button", "link-btn", "Keep trying"); eraseNo.type = "button";
      erasePanel.append(eraseGo, eraseNo);
      // The recovery panel: shown only when the vault has a recovery code. The code opens the vault and the person chooses a new passphrase at once; the code stays valid until they make a new one in Settings.
      const recoveryLink = h("button", "link-btn", "Use my recovery code"); recoveryLink.type = "button"; recoveryLink.id = "unlockRecoveryLink"; recoveryLink.hidden = !hasRecovery;
      const recoveryPanel = h("div", "lock-erase"); recoveryPanel.id = "unlockRecoveryPanel"; recoveryPanel.hidden = true;
      const codeLabel = h("label", "sr-only", "Recovery code"); codeLabel.htmlFor = "unlockRecoveryCode";
      const code = h("input"); code.type = "text"; code.id = "unlockRecoveryCode"; code.autocomplete = "off"; code.autocapitalize = "characters"; code.spellcheck = false; code.placeholder = "Recovery code (XXXX-XXXX-...)";
      const newLabel = h("label", "sr-only", "New passphrase"); newLabel.htmlFor = "unlockRecoveryNew1";
      const new1 = h("input"); new1.type = "password"; new1.id = "unlockRecoveryNew1"; new1.autocomplete = "new-password"; new1.placeholder = "Choose a new passphrase";
      const new2Label = h("label", "sr-only", "Repeat the new passphrase"); new2Label.htmlFor = "unlockRecoveryNew2";
      const new2 = h("input"); new2.type = "password"; new2.id = "unlockRecoveryNew2"; new2.autocomplete = "new-password"; new2.placeholder = "Repeat the new passphrase";
      const recoveryGo = h("button", "primary", "Open with the recovery code"); recoveryGo.type = "button"; recoveryGo.id = "unlockRecoveryGo";
      const recoveryNo = h("button", "link-btn", "Back to the passphrase"); recoveryNo.type = "button";
      recoveryPanel.append(h("p", "muted", "The recovery code opens your chats without the old passphrase. You will choose a new passphrase now; the old one stops working."), codeLabel, code, newLabel, new1, new2Label, new2, recoveryGo, recoveryNo);
      form.append(icon, title, note, user, label, pass, go, face, msg, recoveryLink, recoveryPanel, forgot, erasePanel); screen.appendChild(form); document.body.appendChild(screen); playPadlock(screen, "locking"); // the bar snaps shut as the screen appears

      let failures = 0, lockedUntil = 0, busy = false;
      const finish = (session) => {
        // The lock opens first, with nothing else going on (the app would stutter it if it started now): the bar slides up, swings round, then the screen fades and the app starts.
        playPadlock(screen, "unlocking"); screen.style.pointerEvents = "none";
        window.setTimeout(() => {
          screen.classList.add("leaving");
          window.__plcVaultLocked = false; window.dispatchEvent(new Event("plc-vault-unlocked"));
          document.documentElement.classList.remove("locked"); document.documentElement.classList.remove("splashing"); if (app) { app.inert = false; app.removeAttribute("aria-hidden"); }
          resolve(session);
          window.setTimeout(() => screen.remove(), 600);
        }, 1150);
      };
      const hasPasskey = (header.wraps || []).some((w) => w.type === "passkey");
      if (hasPasskey) {
        import("./passkey.mjs").then((pk) => { if (pk.passkeySupported()) { face.hidden = false; } }).catch(() => {});
        face.addEventListener("click", async () => {
          if (busy) return; busy = true; face.setAttribute("aria-busy", "true"); msg.textContent = "";
          try { const pk = await import("./passkey.mjs"); finish(await pk.unlockWithPasskey({ vault, header })); return; } catch (error) { msg.textContent = error?.message || "Face ID or Touch ID did not unlock it. Type your passphrase instead."; }
          busy = false; face.removeAttribute("aria-busy");
        });
      }
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const wait = Math.ceil((lockedUntil - Date.now()) / 1000);
        if (wait > 0) { msg.textContent = "Too many tries. Wait " + wait + " seconds."; return; }
        if (busy || !pass.value) return;
        busy = true; go.setAttribute("aria-busy", "true"); msg.textContent = "Unlocking…";
        const started = performance.now();
        try { const session = await vault.unlock(pass.value); window.__plcVaultUnlockMs = Math.round(performance.now() - started); finish(session); return; } // how long the passphrase took on this device (shown in Settings)
        catch (error) {
          if (error?.code === "bad-passphrase") { failures++; const delay = lockDelaySeconds(failures); lockedUntil = Date.now() + delay * 1000; msg.textContent = "That passphrase is not right." + (delay ? " Wait " + delay + " seconds before trying again." : ""); playPadlock(screen, "denied"); pass.select(); }
          else msg.textContent = error?.message || "The vault could not be opened.";
        }
        busy = false; go.removeAttribute("aria-busy");
      });
      recoveryLink.addEventListener("click", () => { recoveryPanel.hidden = false; recoveryLink.hidden = true; go.hidden = true; pass.hidden = true; code.focus(); });
      recoveryNo.addEventListener("click", () => { recoveryPanel.hidden = true; recoveryLink.hidden = !hasRecovery; go.hidden = false; pass.hidden = false; msg.textContent = ""; pass.focus(); });
      recoveryGo.addEventListener("click", async () => {
        const wait = Math.ceil((lockedUntil - Date.now()) / 1000);
        if (wait > 0) { msg.textContent = "Too many tries. Wait " + wait + " seconds."; return; }
        if (busy) return;
        const secret = recoverySecret(code.value);
        if (!secret) { msg.textContent = "That does not look like a recovery code. It has 32 letters and digits, in groups of four."; return; }
        if (!new1.value) { msg.textContent = "Choose a new passphrase first."; return; }
        if (new1.value !== new2.value) { msg.textContent = "The two new passphrases do not match."; return; }
        busy = true; recoveryGo.setAttribute("aria-busy", "true"); msg.textContent = "Opening…";
        let session = null;
        try {
          session = await vault.unlockWithRecovery(secret);
          await session.resetPassphrase(new1.value); // the new passphrase is stored before the app opens; if this fails the vault is shut again and nothing was changed
          window.__plcRecoveryUnlock = true;
          finish(session); return;
        } catch (error) {
          try { session?.lock(); } catch { /* already shut */ }
          if (error?.code === "bad-recovery") { failures++; const delay = lockDelaySeconds(failures); lockedUntil = Date.now() + delay * 1000; msg.textContent = "That recovery code is not right." + (delay ? " Wait " + delay + " seconds before trying again." : ""); playPadlock(screen, "denied"); }
          else msg.textContent = (error?.message || "The vault could not be opened.") + " Nothing was changed.";
        }
        busy = false; recoveryGo.removeAttribute("aria-busy");
      });
      forgot.addEventListener("click", () => { erasePanel.hidden = false; forgot.hidden = true; });
      eraseNo.addEventListener("click", () => { erasePanel.hidden = true; forgot.hidden = false; pass.focus(); });
      eraseGo.addEventListener("click", async () => { eraseGo.disabled = true; try { await (erase || (await import("./vault-store.mjs")).eraseEverything)(); } finally { location.reload(); } });
      window.setTimeout(() => pass.focus(), 0);
    });
  }
};
