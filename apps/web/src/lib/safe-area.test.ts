import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { hasViewportFitCover } from "./safe-area";

describe("save bar safe-area", () => {
  it("detects viewport-fit=cover in the viewport meta", () => {
    assert.equal(hasViewportFitCover("width=device-width, initial-scale=1.0"), false);
    assert.equal(
      hasViewportFitCover("width=device-width, initial-scale=1.0, viewport-fit=cover"),
      true
    );
    assert.equal(hasViewportFitCover("viewport-fit = COVER, width=device-width"), true);
    assert.equal(hasViewportFitCover("width=device-width, viewport-fit=contain"), false);
    assert.equal(hasViewportFitCover("width=device-width, notviewport-fit=cover"), false);
    assert.equal(hasViewportFitCover("width=device-width, viewport-fit=coverall"), false);
    assert.equal(hasViewportFitCover(null), false);
  });

  it("keeps sticky bars on fixed padding unless viewport-fit=cover is present", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(join(here, "../styles.css"), "utf8");
    assert.match(css, /\.editor-save-bar\s*\{[^}]*padding: 0\.6rem 0\.25rem;/);
    assert.match(css, /\.tm-action-bar\s*\{[^}]*padding-bottom: 0\.45rem;/);
    assert.match(
      css,
      /html\.viewport-fit-cover \.editor-save-bar\s*\{[^}]*padding-bottom: calc\(0\.6rem \+ env\(safe-area-inset-bottom, 0px\)\);/
    );
    assert.match(
      css,
      /html\.viewport-fit-cover \.tm-action-bar\s*\{[^}]*padding-bottom: calc\(0\.45rem \+ env\(safe-area-inset-bottom, 0px\)\);/
    );
  });
});
