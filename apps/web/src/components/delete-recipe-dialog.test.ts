import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DeleteRecipeDialog } from "./DeleteRecipeDialog.tsx";

const here = dirname(fileURLToPath(import.meta.url));
const readerPage = readFileSync(join(here, "../pages/ReaderPage.tsx"), "utf8");
const boundary = readFileSync(join(here, "RecipeErrorBoundary.tsx"), "utf8");
const dialogSource = readFileSync(join(here, "DeleteRecipeDialog.tsx"), "utf8");
const styles = readFileSync(join(here, "../styles.css"), "utf8");

describe("DeleteRecipeDialog", () => {
  const html = renderToStaticMarkup(
    createElement(DeleteRecipeDialog, { onConfirm: () => {}, onCancel: () => {} })
  );

  it("renders an accessible modal asking before deleting", () => {
    assert.match(html, /role="dialog"/);
    assert.match(html, /aria-modal="true"/);
    assert.match(html, /aria-labelledby="[^"]+"/);
    assert.match(html, /aria-describedby="[^"]+"/);
    assert.match(html, />Delete this recipe\?</);
    assert.match(html, />You[’']ll have a few seconds to undo it\.</);
    assert.doesNotMatch(html, /can[’']t be undone/i);
  });

  it("matches the short Undo window offered after deleting", () => {
    assert.match(readerPage, /const UNDO_MS = 5000;/);
    assert.match(readerPage, /You can undo this for a few seconds\./);
    assert.match(readerPage, /onClick=\{onUndo\}/);
    assert.match(readerPage, />\s*Undo\s*</);
  });

  it("offers a Cancel button and a red danger Delete button", () => {
    assert.match(html, /<button[^>]*class="btn secondary"[^>]*>Cancel<\/button>/);
    assert.match(html, /<button[^>]*class="btn danger"[^>]*>Delete<\/button>/);
  });

  it("handles Escape, Tab wrapping, initial focus and focus return in code", () => {
    assert.match(dialogSource, /cancelRef\.current\?\.focus\(\)/);
    assert.match(dialogSource, /event\.key === "Escape"/);
    assert.match(dialogSource, /event\.key !== "Tab"/);
    assert.match(dialogSource, /event\.shiftKey \? last : first/);
    assert.match(dialogSource, /requestedReturnFocus \?\? previous/);
  });

  it("never deletes through window.confirm", () => {
    assert.doesNotMatch(readerPage, /window\.confirm/);
    assert.doesNotMatch(boundary, /window\.confirm/);
    assert.doesNotMatch(dialogSource, /window\.confirm/);
  });

  it("deletes from the recipe-view ⋯ menu on desktop and mobile and keeps the standalone button hidden", () => {
    assert.match(readerPage, /DeleteRecipeDialog/);
    assert.match(readerPage, /requestDelete\(moreButtonRef\.current\)/);
    assert.match(boundary, /DeleteRecipeDialog/);
    assert.match(styles, /\.reader-delete\s*\{\s*display:\s*none;\s*\}/);
    assert.doesNotMatch(styles, /\.reader-delete\s*\{\s*display:\s*inline-flex/);
  });
});
