// SPDX-License-Identifier: AGPL-3.0-only
import { openThread, operator } from './open.mjs';
const { page, browser } = await openThread(operator(process.env));
page.once('close', () => browser.close());
