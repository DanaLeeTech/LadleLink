import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  createSingleFlightGate,
  isThermomixRegeneratedArrival,
  THERMOMIX_REGENERATED_NAV_STATE,
  thermomixEditorPath,
} from "./thermomix-regenerate";

const here = dirname(fileURLToPath(import.meta.url));
const readerSource = readFileSync(join(here, "../pages/ReaderPage.tsx"), "utf8");
const editorSource = readFileSync(join(here, "../pages/ThermomixReviewPage.tsx"), "utf8");

describe("thermomix regenerate navigation", () => {
  it("builds the editor path and marks only regeneration arrivals", () => {
    assert.equal(thermomixEditorPath("rec-1", "TM7"), "/recipes/rec-1/thermomix?model=TM7");
    assert.equal(thermomixEditorPath("a/b", "TM6"), "/recipes/a%2Fb/thermomix?model=TM6");
    assert.equal(isThermomixRegeneratedArrival(THERMOMIX_REGENERATED_NAV_STATE), true);
    assert.equal(isThermomixRegeneratedArrival({ thermomixRegenerated: true }), true);
    assert.equal(isThermomixRegeneratedArrival(null), false);
    assert.equal(isThermomixRegeneratedArrival(undefined), false);
    assert.equal(isThermomixRegeneratedArrival({}), false);
    assert.equal(isThermomixRegeneratedArrival({ thermomixRegenerated: "yes" }), false);
  });

  it("blocks duplicate taps until the request finishes", () => {
    const gate = createSingleFlightGate();
    assert.equal(gate.acquire(), true);
    assert.equal(gate.acquire(), false);
    assert.equal(gate.acquire(), false);
    gate.release();
    assert.equal(gate.acquire(), true);
    gate.release();
    assert.equal(gate.acquire(), true);
  });

  it("menu and view regenerate navigate to the editor only on success", () => {
    const start = readerSource.indexOf("async function onConfirmRegenerate()");
    const end = readerSource.indexOf("function onThermomixOptionsClick()");
    assert.ok(start >= 0 && end > start, "reader regenerate handler present");
    const handler = readerSource.slice(start, end);
    assert.match(handler, /if \(!recipe \|\| !regenerateGate\.acquire\(\)\) return;/);
    const tryBlock = handler.slice(handler.indexOf("try {"), handler.indexOf("} catch"));
    const catchBlock = handler.slice(handler.indexOf("} catch"), handler.indexOf("} finally"));
    assert.match(tryBlock, /await regenerateThermomixVersion/);
    assert.match(tryBlock, /await fetchThermomixConversion/);
    assert.match(
      tryBlock,
      /navigate\(thermomixEditorPath\(recipeId, model\), \{\s*state: THERMOMIX_REGENERATED_NAV_STATE,\s*\}\)/
    );
    assert.doesNotMatch(catchBlock, /navigate\(/);
    assert.match(catchBlock, /setThermomixRegenerateError/);
    assert.match(catchBlock, /setThermomixPopoverOpen\(false\)/);
    assert.match(handler, /finally \{[\s\S]*regenerateGate\.release\(\)/);
    // Both the options popover and the Thermomix view use the same handler.
    // Popover confirm, popover idle row and the Thermomix view all use the same handler.
    assert.equal(
      (readerSource.match(/onConfirm=\{\(\) => void onConfirmRegenerate\(\)\}/g) ?? []).length,
      3
    );
    assert.match(readerSource, /Regenerating Thermomix version…/);
    assert.match(
      readerSource,
      /!thermomixView && !thermomixPopoverOpen && thermomixRegenerateError[\s\S]*role="alert"/
    );
  });

  it("editor regenerate stays in place and arriving from regeneration focuses the heading", () => {
    const start = editorSource.indexOf("async function onConfirmRegenerate()");
    const end = editorSource.indexOf("async function onSaveAsCopy()");
    assert.ok(start >= 0 && end > start, "editor regenerate handler present");
    const handler = editorSource.slice(start, end);
    assert.match(handler, /if \(!recipe \|\| !model \|\| !regenerateGate\.acquire\(\)\) return;/);
    assert.doesNotMatch(handler, /navigate\(/);
    assert.match(handler, /setSavedMessage\("Thermomix version regenerated\."\)/);
    assert.match(handler, /finally \{[\s\S]*regenerateGate\.release\(\)/);
    assert.match(
      editorSource,
      /if \(!arrivedFromRegeneration \|\| loading \|\| !recipe \|\| headingFocused\.current\) return;/
    );
    assert.match(editorSource, /headingRef\.current\?\.focus\(\);/);
    assert.match(
      editorSource,
      /navigate\(`\$\{location\.pathname\}\$\{location\.search\}`, \{ replace: true, state: null \}\)/
    );
    assert.match(editorSource, /<h1 className="page-title" ref=\{headingRef\} tabIndex=\{-1\}>/);
    assert.match(editorSource, /isThermomixRegeneratedArrival\(location\.state\)/);
  });
});
