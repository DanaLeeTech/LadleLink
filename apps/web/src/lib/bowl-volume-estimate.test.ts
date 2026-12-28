import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Ingredient } from "@ladlelink/types";
import { estimateBowlVolume, formatApproxVolume } from "./bowl-volume-estimate.js";

function ing(quantity: number, unit: string, name: string): Ingredient {
  return { quantity, unit, name } as Ingredient;
}

describe("bowl volume estimate", () => {
  it("formats with about-friendly ml and L values", () => {
    assert.equal(formatApproxVolume(846), "850 ml");
    assert.equal(formatApproxVolume(1600), "1.6 L");
    assert.equal(formatApproxVolume(2200), "2.2 L");
  });

  it("counts liquids by volume and scales with portions", () => {
    const ingredients = [ing(500, "ml", "water"), ing(300, "ml", "milk")];
    const steps = ["Place water and milk in the bowl and mix."];
    const base = estimateBowlVolume(ingredients, steps, "TM7", 1);
    assert.ok(base);
    assert.equal(Math.round(base.volumeMl), 800);
    assert.equal(base.text, "About 800 ml in the bowl");
    assert.equal(base.warning, null);
    const doubled = estimateBowlVolume(ingredients, steps, "TM7", 2);
    assert.ok(doubled);
    assert.equal(Math.round(doubled.volumeMl), 1600);
    assert.equal(doubled.text, "About 1.6 L in the bowl");
  });

  it("warns when the estimate is over the model bowl maximum", () => {
    const ingredients = [ing(2400, "ml", "water")];
    const steps = ["Place water in the bowl and heat."];
    const tm7 = estimateBowlVolume(ingredients, steps, "TM7", 1);
    assert.ok(tm7);
    assert.equal(tm7.overCapacity, true);
    assert.equal(tm7.maxCapacityMl, 2200);
    assert.match(tm7.warning ?? "", /fewer portions or cook it in batches/);
    assert.match(tm7.warning ?? "", /2\.2 L/);
    const tm31ok = estimateBowlVolume([ing(1900, "ml", "water")], steps, "TM31", 1);
    assert.ok(tm31ok);
    assert.equal(tm31ok.overCapacity, false);
    const tm31over = estimateBowlVolume([ing(2100, "ml", "water")], steps, "TM31", 1);
    assert.ok(tm31over);
    assert.equal(tm31over.maxCapacityMl, 2000);
    assert.equal(tm31over.overCapacity, true);
  });

  it("turns solids given by mass into an approximate volume", () => {
    const estimate = estimateBowlVolume(
      [ing(200, "g", "flour")],
      ["Place flour in the bowl and mix."],
      "TM6",
      1
    );
    assert.ok(estimate);
    assert.ok(estimate.volumeMl > 50 && estimate.volumeMl < 400, String(estimate.volumeMl));
  });
});
