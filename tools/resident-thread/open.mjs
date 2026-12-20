// SPDX-License-Identifier: AGPL-3.0-only
import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import { threadReader, availability } from './reader.mjs';

export async function openThread({ read, hosts, headless = false }) {
  const browser = await chromium.launch({ headless });
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' });
    const origin = 'https://plc.invalid';
    const allowed = new Set([
      '/chat/shell.css',
      '/chat/mind/mind-screen.mjs',
      '/chat/mind/mind-model.mjs',
      '/tools/resident-thread/view.mjs',
    ]);
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin || route.request().method() !== 'GET') return route.abort();
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: `<!doctype html><html lang="en">
        <meta charset="utf-8"><title>Private Local Chat · Private thread</title>
        <link rel="stylesheet" href="/chat/shell.css"><style>
        body {margin:0; font:16px/1.5 system-ui; --color-text:#192638; --color-muted-text:#48596b}
        .mind-screen {height:100dvh; padding-block:1.5rem} .mind-log {flex:1}
        .mind-msg.participant {align-self:flex-start} .mind-text {white-space:pre-wrap}
        </style><body><script type="module" src="/tools/resident-thread/view.mjs"></script></body></html>`,
        });
      if (!allowed.has(url.pathname)) return route.abort();
      return route.fulfill({
        body: readFileSync(new URL('../..' + url.pathname, import.meta.url)),
        contentType: url.pathname.endsWith('.css') ? 'text/css' : 'text/javascript',
      });
    });
    await page.exposeFunction('readThread', read);
    await page.exposeFunction('hostStates', hosts);
    await page.goto(origin);
    await page.waitForSelector('#mindScreen');
    return { browser, page };
  } catch (error) {
    await browser.close();
    throw error;
  }
}

export function operator(env) {
  return {
    read: threadReader({
      base: env.PLC_THREAD_ORIGIN,
      thread: env.PLC_THREAD_ID,
      session: () => {
        try {
          return readFileSync(env.PLC_THREAD_SESSION, 'utf8').trim();
        } catch {
          return null;
        }
      },
    }),
    hosts: () => {
      try {
        return availability(JSON.parse(readFileSync(env.PLC_THREAD_HOSTS, 'utf8')), (pid) => {
          process.kill(pid, 0);
          return true;
        });
      } catch {
        return [false, false];
      }
    },
  };
}
