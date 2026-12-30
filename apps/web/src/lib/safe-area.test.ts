import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../styles.css"), "utf8");

describe("save bar safe-area", () => {
  it("lifts sticky bars by the bottom inset without padding the bar box", () => {
    assert.match(
      css,
      /\.editor-save-bar,\s*\.tm-action-bar\s*\{[^}]*bottom: env\(safe-area-inset-bottom, 0px\);/
    );
    assert.match(css, /\.editor-save-bar\s*\{[^}]*padding: 0\.6rem 0\.25rem;/);
    assert.match(css, /\.tm-action-bar\s*\{[^}]*padding-bottom: 0\.45rem;/);
    assert.doesNotMatch(css, /html\.viewport-fit-cover/);
    const barBlocks = [...css.matchAll(/\.(?:editor-save-bar|tm-action-bar)\s*\{[^}]*\}/g)];
    for (const match of barBlocks) {
      assert.doesNotMatch(match[0], /padding[^;]*env\(safe-area-inset-bottom/);
    }
  });

  it("covers the strip below a lifted bar with the page background", () => {
    assert.match(
      css,
      /\.editor-save-bar::after,\s*\.tm-action-bar::after\s*\{[^}]*position: fixed;[^}]*height: env\(safe-area-inset-bottom, 0px\);[^}]*background: var\(--bg-bottom\);[^}]*pointer-events: none;/
    );
  });
});
