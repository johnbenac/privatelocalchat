// node.append(x ? node : null) puts the text "null" on the page (DOM append turns null into a text node). Brand found one on the Models page.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const files = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith(".mjs") ? [join(dir, e.name)] : []);
const PATTERN = /\.(append|prepend|after|before|replaceChildren)\([^;]*\?[^;]*:\s*null\s*\)/;

test("no DOM insert is handed a possible null (it would show the word null)", () => {
  const found = [];
  for (const f of [...files("chat"), "index.html", "local-models.js"]) {
    readFileSync(f, "utf8").split("\n").forEach((line, i) => { if (PATTERN.test(line)) found.push(f + ":" + (i + 1)); });
  }
  assert.deepEqual(found, []);
});
