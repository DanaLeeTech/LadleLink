import { describe, expect, it } from "vitest";
import type { Ingredient } from "@ladlelink/types";
import {
  BOWL_CAPACITY_ML,
  computeMaxFittingServings,
  estimateBowlCapacity,
} from "./bowl-capacity.js";

const ing = (quantity: number, unit: string, name: string): Ingredient => ({
  quantity,
  unit,
  name,
});

const addStep = (name: string) => `Add the ${name} to the bowl.`;

describe("bowl capacity", () => {
  it("uses the real usable capacities", () => {
    expect(BOWL_CAPACITY_ML).toEqual({ TM31: 2000, TM5: 2200, TM6: 2200, TM7: 2200 });
  });

  it("handles exact boundaries for TM31 (2000 ml) and TM5/TM6/TM7 (2200 ml)", () => {
    const at2000 = estimateBowlCapacity([ing(2000, "ml", "water")], [addStep("water")], "TM31");
    expect(at2000.peakVolumeMl).toBe(2000);
    expect(at2000.exceedsCapacity).toBe(false);
    expect(at2000.overflowSteps).toEqual([]);

    const over2000 = estimateBowlCapacity([ing(2001, "ml", "water")], [addStep("water")], "TM31");
    expect(over2000.exceedsCapacity).toBe(true);
    expect(over2000.overflowSteps).toEqual([0]);

    for (const model of ["TM5", "TM6", "TM7"] as const) {
      const fits = estimateBowlCapacity([ing(2001, "ml", "water")], [addStep("water")], model);
      expect(fits.exceedsCapacity).toBe(false);
    }

    const at2200 = estimateBowlCapacity([ing(2200, "ml", "water")], [addStep("water")], "TM7");
    expect(at2200.peakVolumeMl).toBe(2200);
    expect(at2200.exceedsCapacity).toBe(false);

    const over2200 = estimateBowlCapacity([ing(2201, "ml", "water")], [addStep("water")], "TM7");
    expect(over2200.exceedsCapacity).toBe(true);
    expect(over2200.overflowSteps).toEqual([0]);
  });

  it("scales up and down and reports the highest fitting integer servings", () => {
    const ingredients = [ing(600, "ml", "water")];
    const steps = [addStep("water")];
    const base = estimateBowlCapacity(ingredients, steps, "TM7", 1, 2);
    expect(base.maxFittingServings).toBe(7);
    const scaledUp = estimateBowlCapacity(ingredients, steps, "TM7", 4, 2);
    expect(scaledUp.exceedsCapacity).toBe(true);
    expect(scaledUp.peakVolumeMl).toBe(2400);
    const scaledDown = estimateBowlCapacity(ingredients, steps, "TM7", 0.5, 2);
    expect(scaledDown.exceedsCapacity).toBe(false);
    expect(scaledDown.peakVolumeMl).toBe(300);
    expect(computeMaxFittingServings(ingredients, steps, "TM7", 2, 8)).toBe(7);
    expect(computeMaxFittingServings(ingredients, steps, "TM7", 2, 4)).toBe(7);
  });

  it("returns null when even 1 serving overflows", () => {
    const ingredients = [ing(2500, "ml", "stock")];
    const steps = [addStep("stock")];
    for (const model of ["TM31", "TM5", "TM6", "TM7"] as const) {
      expect(computeMaxFittingServings(ingredients, steps, model, 1, 1)).toBeNull();
      expect(computeMaxFittingServings(ingredients, steps, model, 4, 4)).toBe(3);
      const estimate = estimateBowlCapacity(ingredients, steps, model, 1, 1);
      expect(estimate.exceedsCapacity).toBe(true);
    }
  });

  it("ignores oven/manual-only steps and unquantified garnishes", () => {
    const ingredients = [
      ing(1, "kg", "chicken"),
      ing(1, "pinch", "salt"),
      ing(1, "garnish", "parsley"),
    ];
    const steps = ["Bake the chicken in the oven at 180 °C for 40 minutes.", "Serve the chicken."];
    for (const model of ["TM31", "TM5", "TM6", "TM7"] as const) {
      const estimate = estimateBowlCapacity(ingredients, steps, model, 1, 4);
      expect(estimate.peakVolumeMl).toBe(0);
      expect(estimate.exceedsCapacity).toBe(false);
    }
  });

  it("tracks cumulative bowl volume per step and resets on transfer", () => {
    const ingredients = [ing(1500, "ml", "stock"), ing(1000, "ml", "milk")];
    const steps = [
      "Add the stock to the bowl and simmer.",
      "Transfer the soup to a bowl and set aside.",
      "Add the milk to the bowl and warm.",
    ];
    const estimate = estimateBowlCapacity(ingredients, steps, "TM31", 1, 4);
    expect(estimate.peakVolumeMl).toBe(1500);
    expect(estimate.exceedsCapacity).toBe(false);
    expect(estimate.overflowSteps).toEqual([]);
  });

  it("estimates solid, vegetable, meat and flour volumes sensibly", () => {
    const ingredients = [
      ing(1, "kg", "beef chunks"),
      ing(1.6, "kg", "chopped tomatoes"),
      ing(750, "ml", "beef stock"),
    ];
    const steps = [
      "Brown the beef chunks in the bowl.",
      "Add the tomatoes and beef stock and simmer.",
    ];
    const tm7 = estimateBowlCapacity(ingredients, steps, "TM7", 1, 4);
    expect(tm7.peakVolumeMl).toBeGreaterThan(2200);
    expect(tm7.exceedsCapacity).toBe(true);
    expect(tm7.overflowSteps).toEqual([1]);
    const tm31 = estimateBowlCapacity(ingredients, steps, "TM31", 1, 4);
    expect(tm31.exceedsCapacity).toBe(true);
  });

  it("distinguishes TM31 overflow from TM7 fitting", () => {
    const ingredients = [ing(1500, "ml", "water"), ing(550, "ml", "stock")];
    const steps = [addStep("water"), "Add the stock and simmer."];
    const tm31 = estimateBowlCapacity(ingredients, steps, "TM31", 1, 4);
    const tm7 = estimateBowlCapacity(ingredients, steps, "TM7", 1, 4);
    expect(tm31.peakVolumeMl).toBe(2050);
    expect(tm31.exceedsCapacity).toBe(true);
    expect(tm7.exceedsCapacity).toBe(false);
    expect(tm7.maxFittingServings).toBe(4);
  });
});
