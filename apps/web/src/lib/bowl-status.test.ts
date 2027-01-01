import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Ingredient } from "@ladlelink/types";
import { BowlCapacityWarning } from "../components/BowlCapacityWarning";
import { bowlStatus } from "./bowl-status";
import type { BowlVolumeEstimate } from "./bowl-volume-estimate";

function water(quantity: number): Ingredient {
  return { quantity, unit: "ml", name: "water" } as Ingredient;
}

const estate = {
  volumeMl: 2100,
  maxCapacityMl: 2000,
  overCapacity: true,
  text: "About 2.1 L in the bowl",
  warning: "Warning: old wording",
} satisfies BowlVolumeEstimate;

describe("merged Thermomix bowl card", () => {
  it("merges volume and servings overflow into one warning card with Set button", () => {
    const recipe = { servings: 2, ingredients: [water(600)], steps: ["Heat water in the bowl."] };
    const markup = renderToStaticMarkup(
      createElement(BowlCapacityWarning, {
        recipe,
        servings: 8,
        model: "TM7",
        onSetServings: () => undefined,
      })
    );
    assert.match(
      markup,
      /Warning:<\/strong> About 2\.4 L — more than the TM7 bowl holds \(2\.2 L\)\. 7 or fewer servings fits, or cook it in batches\./
    );
    assert.match(markup, />Set to 7 servings<\/button>/);
    assert.equal(markup.match(/class="tm-bowl-warning"/g)?.length, 1);
    assert.doesNotMatch(markup, /tm-volume-estimate/);
  });

  it("shows only the plain estimate when it fits in the bowl", () => {
    const recipe = { servings: 2, ingredients: [water(600)], steps: ["Heat water in the bowl."] };
    const markup = renderToStaticMarkup(
      createElement(BowlCapacityWarning, {
        recipe,
        servings: 2,
        model: "TM7",
        onSetServings: () => undefined,
      })
    );
    assert.match(markup, /About 600 ml in the bowl/);
    assert.doesNotMatch(markup, /Warning|Set to/);
  });

  it("shows cook in batches without a Set button when even 1 serving is too big", () => {
    const recipe = { servings: 1, ingredients: [water(3000)], steps: ["Heat water in the bowl."] };
    const markup = renderToStaticMarkup(
      createElement(BowlCapacityWarning, {
        recipe,
        servings: 1,
        model: "TM7",
        onSetServings: () => undefined,
      })
    );
    assert.match(markup, /About 3\.0 L — more than the TM7 bowl holds \(2\.2 L\)/);
    assert.match(markup, /cook in batches/);
    assert.doesNotMatch(markup, /Set to/);
  });

  it("keeps a servings-only warning without a volume estimate and uses the model name", () => {
    const status = bowlStatus({ model: "TM31", servings: 5, maxFit: 3, estimate: null });
    assert.equal(status.kind, "warning");
    assert.equal(
      status.kind === "warning" ? status.text : "",
      "Too much for the TM31 bowl at 5 servings; 3 or fewer servings fits."
    );
    assert.equal(status.kind === "warning" ? status.maxFit : -1, 3);
  });

  it("uses singular wording for one fitting serving", () => {
    const status = bowlStatus({ model: "TM31", servings: 2, maxFit: 1, estimate: estate });
    assert.equal(status.kind, "warning");
    assert.match(
      status.kind === "warning" ? status.text : "",
      /About 2\.1 L — more than the TM31 bowl holds \(2\.0 L\)\. 1 serving fits, or cook it in batches\./
    );
  });

  it("keeps the warning only in the Thermomix view in the reader and cooking mode", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../pages/ReaderPage.tsx"), "utf8");
    assert.doesNotMatch(source, /BowlVolumeEstimate/);
    const matches = [
      ...source.matchAll(
        /\{__THERMOMIX_UI__ && thermomixView && thermomixEnabled && isValidServings\(servings\) && \(\s*<BowlCapacityWarning/g
      ),
    ];
    assert.equal(matches.length, 2);
    assert.equal(source.match(/<BowlCapacityWarning/g)?.length, 2);
  });
});
