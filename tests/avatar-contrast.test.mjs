import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const css = readFileSync(new URL("../chat/shell.css", import.meta.url), "utf8");
const lum = (hex) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
};

test("the letter avatar keeps 4.5:1 contrast (T1599, found 4.33 by the Safari check)", () => {
  const rule = css.match(/^\.shell-dot-avatar \{([^}]*)\}/m);
  assert.ok(rule, "rule present");
  const bg = rule[1].match(/background:\s*(#[0-9a-f]{6})/i)[1];
  const fg = rule[1].match(/color:\s*(#[0-9a-f]{3,6})/i)[1];
  assert.equal(fg.toLowerCase(), "#fff", "letter stays white in both themes");
  const ratio = 1.05 / (lum(bg) + 0.05);
  assert.ok(ratio >= 4.5, `contrast ${ratio.toFixed(2)}`);
  // the background is fixed, not themed: no dark-theme override may lighten it
  assert.ok(!/\.shell-dot-avatar[^{]*\{[^}]*background/i.test(css.replace(rule[0], "")), "no override");
});
