// SPDX-License-Identifier: AGPL-3.0-only
// Accessibility of the rich-character surfaces in a real browser (board T844), the gaps the single-feature suites leave:
// the kept-look strip and its controls, the character review, the saved-characters library and the prepared-interaction box, each
// at a desktop window, a phone window with touch and a 320 px window. Per surface: it is a named modal dialog, focus enters it, Tab
// stays inside it, Escape closes it and focus returns to what opened it, every control has a name, every picture has an alternative
// text or is hidden on purpose, nothing scrolls sideways, controls are 44 px on touch (32 px with a mouse), the reduced-motion
// setting stops all animation and transitions, and a focused control has a visible indicator.
// Fixtures: the real lantern-keeper package (tests/fixtures/presentation) and the real Bex example (vendor/authored-profiles).
//   node scripts/e2e.mjs rich-a11y            (PLC_E2E_ENGINE=webkit runs it in WebKit; E2E_PORT_OFFSET moves the port, base 18601)
import { readFileSync } from 'node:fs';
import { launch, assert } from './harness.mjs';
import { newProfileDir } from './profile-root.mjs';

const ok = (n) => console.log('PASS ' + n);
const lantern = readFileSync(new URL('../fixtures/presentation/lantern-keeper.bundle.json', import.meta.url), 'utf8');
const bex = readFileSync(new URL('../../vendor/authored-profiles/authored-profiles/examples/bex.bundle.json', import.meta.url), 'utf8');
const TABS = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false, min: 32 },
  { name: 'phone', viewport: { width: 390, height: 844 }, touch: true, min: 44 },
  { name: 'narrow-320', viewport: { width: 320, height: 700 }, touch: true, min: 44 }
];
let port = 18601;

async function run(tab) {
  const h = await launch({ port: port++, profileDir: newProfileDir('rich-a11y-' + tab.name), viewport: tab.viewport, touch: tab.touch });
  const { page } = h; const label = (s) => `[${tab.name}] ${s}`;
  const ready = async () => { await page.waitForSelector('#messageInput'); await page.waitForFunction(() => window.__plcBooted === true && Boolean(window.plcShell), null, { timeout: 20000 }); await page.waitForFunction(() => !document.querySelector('#messageInput').disabled); };
  const openInstructions = async () => { if (!await page.locator('#systemPromptInput').isVisible()) { await page.click('#shellPlus'); await page.click('.shell-pop .shell-pop-row:has-text("Instructions for this chat")'); } await page.waitForSelector('#previewCharacterBtn', { state: 'visible' }); };
  const choose = async (btn, name, content) => { const [c] = await Promise.all([page.waitForEvent('filechooser'), page.click(btn)]); await c.setFiles({ name, mimeType: 'application/json', buffer: Buffer.from(content) }); };
  const noDialog = () => page.waitForFunction(() => !document.querySelector('.app-dialog'));

  // what one open dialog must satisfy
  async function auditDialog(what, closeByEscapeTo) {
    await page.waitForFunction(() => Boolean(document.activeElement?.closest('.app-dialog')), null, { timeout: 4000 }).catch(() => {}); // the dialog moves focus on the next tick
    const d = await page.evaluate(() => {
      const sheet = document.querySelector('.app-dialog .sheet'); const root = sheet.closest('.app-dialog');
      const lab = sheet.getAttribute('aria-labelledby'); const title = lab && document.getElementById(lab);
      const named = (n) => (n.getAttribute('aria-label') || n.textContent || '').trim() || n.labels?.length || n.getAttribute('aria-labelledby') || n.getAttribute('title');
      const unnamed = [...sheet.querySelectorAll('button,input,select,textarea,summary,a[href]')].filter((n) => !n.hidden && !named(n)).map((n) => n.outerHTML.slice(0, 80));
      const pics = [...sheet.querySelectorAll('img')].map((i) => ({ alt: i.getAttribute('alt'), hidden: i.getAttribute('aria-hidden') === 'true' }));
      const fo = document.activeElement;
      return { role: sheet.getAttribute('role'), modal: sheet.getAttribute('aria-modal'), title: title ? title.textContent.trim() : null, unnamed, pics, inside: Boolean(fo && fo.closest('.app-dialog')),
        scroll: sheet.scrollWidth, client: sheet.clientWidth, page: document.documentElement.scrollWidth, view: innerWidth, rootInert: root.inert };
    });
    assert(d.role === 'dialog' && d.modal === 'true' && d.title, label(what + ': a named modal dialog ' + JSON.stringify(d)));
    assert(d.unnamed.length === 0, label(what + ': every control has a name: ' + d.unnamed.join(' ')));
    assert(d.pics.every((p) => (p.alt !== null && (p.alt !== '' || p.hidden)) || p.hidden), label(what + ': every picture has an alternative or is hidden on purpose: ' + JSON.stringify(d.pics)));
    assert(d.inside, label(what + ': focus is inside the dialog (active: ' + await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 120)) + ')'));
    assert(d.scroll <= d.client + 1 && d.page <= d.view + 1, label(what + ': nothing scrolls sideways ' + JSON.stringify(d)));
    for (let i = 0; i < 14; i++) { await page.keyboard.press('Tab'); assert(await page.evaluate(() => Boolean(document.activeElement.closest('.app-dialog'))), label(what + ': Tab stays inside (press ' + (i + 1) + ')')); }
    const small = await page.evaluate((min) => [...document.querySelectorAll('.app-dialog .sheet button, .app-dialog .sheet input[type=checkbox], .app-dialog .sheet input[type=radio], .app-dialog .sheet summary')]
      .filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(n).visibility !== 'hidden'; })
      .map((n) => { const r = n.closest('label')?.getBoundingClientRect() ?? n.getBoundingClientRect(); return { n: (n.getAttribute('aria-label') || n.textContent || n.id || n.type).trim().slice(0, 24), w: Math.round(r.width), h: Math.round(r.height) }; })
      .filter((x) => x.h < min - 0.5), tab.min);
    assert(small.length === 0, label(what + ': every control is at least ' + tab.min + ' px high: ' + JSON.stringify(small.slice(0, 6))));
    const focusSeen = await page.evaluate(() => { const b = document.querySelector('.app-dialog .sheet button'); b.focus(); const s = getComputedStyle(b); return (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) || s.boxShadow !== 'none'; });
    assert(focusSeen, label(what + ': a focused control has a visible indicator'));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const moving = await page.evaluate(() => [...document.querySelectorAll('.app-dialog, .app-dialog *')].filter((n) => { const s = getComputedStyle(n); return (s.animationName !== 'none' && parseFloat(s.animationDuration) > 0.001) || parseFloat(s.transitionDuration) > 0.001; }).map((n) => n.className).slice(0, 5));
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert(moving.length === 0, label(what + ': reduced motion removes every animation and transition: ' + moving.join(',')));
    await page.keyboard.press('Escape'); await noDialog();
    assert(await page.evaluate(() => document.activeElement?.id) === closeByEscapeTo, label(what + ': Escape closes and focus returns to #' + closeByEscapeTo));
    ok(label(what + ': dialog semantics, keyboard, size, reflow, motion'));
  }

  try {
    await ready(); await page.click('#newChatBtn').catch(() => {}); await openInstructions();
    // 1. the preview
    await choose('#previewCharacterBtn', 'lantern-keeper.json', lantern); await page.waitForSelector('.app-dialog:has-text("Preview character package")');
    await auditDialog('character package preview', 'previewCharacterBtn');
    // 2. the kept look: strip, controls
    await openInstructions(); await choose('#previewCharacterBtn', 'lantern-keeper.json', lantern); await page.waitForSelector('.app-dialog:has-text("Preview character package")');
    await page.click('.pkg-character button:has-text("Add as a preset with this look")'); await page.waitForSelector('.app-dialog:has-text("Review preset")');
    await page.click('.app-dialog .dialog-actions .primary'); await page.waitForFunction(() => /Look kept for/.test(document.body.innerText), null, { timeout: 10000 });
    await page.selectOption('#presetSelect', { label: 'Lantern Keeper' }); await page.waitForSelector('#lookStrip:not([hidden])');
    const strip = await page.evaluate(() => { const s = document.querySelector('#lookStrip'); const r = s.getBoundingClientRect();
      const imgs = [...s.querySelectorAll('img')].map((i) => ({ alt: i.getAttribute('alt'), hidden: i.getAttribute('aria-hidden') === 'true', w: Math.round(i.getBoundingClientRect().width) }));
      return { right: Math.round(r.right), view: innerWidth, page: document.documentElement.scrollWidth, imgs, text: s.innerText.trim().slice(0, 60) }; });
    assert(strip.right <= strip.view + 1 && strip.page <= strip.view + 1, label('the look strip fits the window ' + JSON.stringify(strip)));
    assert(strip.imgs.length >= 1 && strip.imgs.every((i) => (i.alt && i.alt.length > 3) || (i.alt === '' && i.hidden)), label('strip pictures: text alternative, or hidden on purpose: ' + JSON.stringify(strip.imgs)));
    await page.emulateMedia({ reducedMotion: 'reduce' });
    const mv = await page.evaluate(() => [...document.querySelectorAll('#lookStrip, #lookStrip *, .msg.assistant, .msg.assistant *')].filter((n) => { const s = getComputedStyle(n); return (s.animationName !== 'none' && parseFloat(s.animationDuration) > 0.001) || parseFloat(s.transitionDuration) > 0.001; }).length);
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    assert(mv === 0, label('the look strip and agent panels do not animate under reduced motion: ' + mv));
    ok(label('look strip: fits, text alternatives, reduced motion'));
    // look controls: names, keyboard, size
    await openInstructions();
    const ctl = await page.evaluate((min) => { const box = [...document.querySelectorAll('#lookEnabled, [id^=look] input[type=checkbox], #removeLookBtn, [id^=look] button')];
      const items = box.filter((n) => { const r = n.getBoundingClientRect(); return r.width > 0 && r.height > 0; }).map((n) => { const r = (n.closest('label') || n).getBoundingClientRect(); return { id: n.id, name: (n.getAttribute('aria-label') || n.labels?.[0]?.textContent || n.textContent || '').trim(), h: Math.round(r.height) }; });
      return { items, small: items.filter((i) => i.h < min - 0.5), unnamed: items.filter((i) => !i.name) }; }, tab.min);
    assert(ctl.items.length >= 2 && ctl.unnamed.length === 0, label('look controls exist and are named: ' + JSON.stringify(ctl)));
    assert(ctl.small.length === 0, label('look controls are at least ' + tab.min + ' px high: ' + JSON.stringify(ctl.small)));
    await page.focus('#lookEnabled'); await page.keyboard.press('Space'); await page.waitForSelector('#lookStrip', { state: 'hidden' });
    await page.keyboard.press('Space'); await page.waitForSelector('#lookStrip:not([hidden])');
    ok(label('look controls: named, sized, keyboard operable'));
    // 3. review, library, prepared interaction
    await choose('#importCharacterBtn', 'bex.bundle.json', bex); await page.waitForSelector('.app-dialog:has-text("Review character")');
    await auditDialog('character review', 'importCharacterBtn');
    await choose('#importCharacterBtn', 'bex.bundle.json', bex); await page.waitForSelector('.app-dialog:has-text("Review character")');
    await page.click('.app-dialog .dialog-actions .primary'); await noDialog();
    await openInstructions(); await page.click('#savedCharactersBtn'); await page.waitForSelector('.app-dialog:has-text("Saved characters")');
    await auditDialog('saved characters library', 'savedCharactersBtn');
    await page.click('#shellPlus'); await page.click('.shell-pop .shell-pop-row:has-text("Prepared interaction")');
    await page.waitForSelector('.app-dialog:has-text("Prepared interaction")');
    await auditDialog('prepared interaction', 'shellPlus');
    assert(h.errors.length === 0, label('no page errors: ' + h.errors.join(' | ')));
  } finally { await h.close(); }
}
try { for (const tab of TABS) await run(tab); console.log('rich-a11y e2e: ok'); } catch (e) { console.error(e); process.exitCode = 1; }
