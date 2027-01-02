import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const settingsPage = readFileSync(join(here, "../pages/SettingsPage.tsx"), "utf8");
const thermomixSection = readFileSync(
  join(here, "../components/ThermomixSettingsSection.tsx"),
  "utf8"
);
const css = readFileSync(join(here, "../styles.css"), "utf8");

function classBlocks(source: string, className: string): string[] {
  const escaped = className.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`<div className="${escaped}">[\\s\\S]*?<\\/div>`, "g");
  return [...source.matchAll(re)].map((match) => match[0]);
}

function cssRule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`${escaped}\\s*\\{[^}]*\\}`));
  assert.ok(match, `missing CSS rule for ${selector}`);
  return match[0];
}

describe("Settings save message layout", () => {
  it("keeps every Settings status message outside the button toolbar", () => {
    const blocks = classBlocks(settingsPage, "toolbar settings-actions");
    assert.ok(blocks.length >= 4, `expected settings-actions toolbars, found ${blocks.length}`);
    for (const block of blocks) {
      assert.doesNotMatch(block, /\{status\(/);
    }
    assert.match(settingsPage, /\{status\("datasource"\)\}/);
    assert.match(settingsPage, /\{status\("measurement"\)\}/);
    assert.match(settingsPage, /\{status\("token"\)\}/);
    assert.match(settingsPage, /\{status\("portability"\)\}/);
  });

  it("keeps the Thermomix save confirmation below the save row", () => {
    const saveRow = classBlocks(thermomixSection, "toolbar settings-actions tm-save-row");
    assert.equal(saveRow.length, 1);
    assert.doesNotMatch(saveRow[0]!, /\{status\("save"\)\}/);
    const afterSaveRow = thermomixSection.slice(
      thermomixSection.indexOf(saveRow[0]!) + saveRow[0]!.length
    );
    assert.match(afterSaveRow, /^\s*\{status\("save"\)\}/);
    assert.equal((thermomixSection.match(/\{status\("save"\)\}/g) ?? []).length, 2);
  });

  it("wraps status messages inside the card and never lets long strings overflow", () => {
    const statusRule = cssRule(".settings-status");
    assert.match(statusRule, /max-width:\s*100%/);
    assert.match(statusRule, /min-width:\s*0/);
    assert.match(statusRule, /overflow-wrap:\s*anywhere/);
    assert.match(statusRule, /word-break:\s*break-word/);

    const testResultRule = cssRule(".tm-test-result");
    assert.match(testResultRule, /max-width:\s*100%/);
    assert.match(testResultRule, /overflow-wrap:\s*anywhere/);

    const saveRowMobile = css.slice(css.indexOf(".settings-page .tm-save-row"));
    assert.doesNotMatch(
      saveRowMobile.slice(0, saveRowMobile.indexOf("}") + 1),
      /flex-wrap:\s*nowrap/
    );
    assert.match(
      css,
      /\.settings-page \.settings-grid,[\s\S]*?min-width:\s*0|\.settings-page p\s*\{[^}]*overflow-wrap:\s*anywhere/
    );
    assert.match(
      css,
      /\.tm-action-bar \.error,\s*\.tm-action-bar \.success[^{]*\{[^}]*overflow-wrap:\s*anywhere/
    );
    assert.match(cssRule(".error"), /overflow-wrap:\s*anywhere/);
    assert.match(cssRule(".success"), /overflow-wrap:\s*anywhere/);
  });
});
