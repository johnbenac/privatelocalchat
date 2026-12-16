// For browser suites that drive the app without harness.mjs. The not-locked reminder waits for a choice and has no timer (Brand's
// decision of 16 Dec 2026), so a suite that never answers it would stop at it. Importing this module turns the reminder off in every
// browser context the suite opens, as harness.mjs does, unless the suite has set it itself. It changes the shared Playwright browser
// types in place, so it works whether the suite imports Playwright or loads it with createRequire. The reminder itself is tested by
// lock-splash.e2e.mjs.
import { createRequire } from 'node:module';

const playwright = createRequire(import.meta.url)('playwright');
const OFF = () => { try { if (!localStorage.getItem('plc.lockSplash.v1')) localStorage.setItem('plc.lockSplash.v1', 'off'); } catch {} };
const prepared = new WeakSet();
const prepare = async (context) => { if (!prepared.has(context)) { prepared.add(context); await context.addInitScript(OFF); } return context; };

for (const type of [playwright.chromium, playwright.firefox, playwright.webkit]) {
  if (!type || type.__plcNoReminder) continue;
  type.__plcNoReminder = true;
  const persistent = type.launchPersistentContext.bind(type);
  type.launchPersistentContext = async (...args) => prepare(await persistent(...args));
  const launch = type.launch.bind(type);
  type.launch = async (...args) => {
    const browser = await launch(...args);
    const newContext = browser.newContext.bind(browser);
    browser.newContext = async (...a) => prepare(await newContext(...a));
    const newPage = browser.newPage.bind(browser);
    browser.newPage = async (...a) => { const page = await newPage(...a); await prepare(page.context()); return page; };
    return browser;
  };
}
