import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { MeasurementRegion } from "@ladlelink/types";
import { formatQuantity } from "@ladlelink/units";
import {
  combineIngredientsForRegion,
  parseIngredientLine,
  parseRecipeHtml,
  parseRecipeText,
} from "./index.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "..", "fixtures");

function combined(line: string, region: MeasurementRegion) {
  return combineIngredientsForRegion([parseIngredientLine(line)], region)[0]!;
}

describe("combined import amounts", () => {
  it("adds 1/3 cup + 2 tbsp with each region's definitions", () => {
    const expected: Array<[MeasurementRegion, number]> = [
      ["us", 109.6],
      ["au", 123.3],
      ["metric", 113.3],
      ["uk", 113.3],
      ["jp", 96.7],
    ];
    for (const [region, quantity] of expected) {
      const ing = combined("1/3 cup + 2 tbsp Olive oil", region);
      expect(ing, region).toMatchObject({
        quantity,
        unit: "ml",
        name: "Olive oil",
        combinedFrom: "⅓ cup + 2 tbsp",
      });
      expect(ing.notes, region).toBeUndefined();
    }
  });

  it("adds plus, and, chains, adjacent pairs and parenthetical amounts", () => {
    expect(combined("½ cup + ¼ cup sugar", "us")).toMatchObject({
      quantity: 0.75,
      unit: "cup",
      name: "sugar",
      combinedFrom: "½ cup + ¼ cup",
    });
    expect(combined("¼ cup + ¼ cup sugar", "au")).toMatchObject({
      quantity: 0.5,
      unit: "cup",
      name: "sugar",
      combinedFrom: "¼ cup + ¼ cup",
    });
    const twoThirds = combined("⅓ cup + ⅓ cup sugar", "us");
    expect(twoThirds).toMatchObject({
      unit: "cup",
      name: "sugar",
      combinedFrom: "⅓ cup + ⅓ cup",
    });
    expect(twoThirds.quantity).toBeCloseTo(2 / 3, 10);
    expect(formatQuantity(twoThirds.quantity, twoThirds.unit)).toBe("⅔");
    expect(combined("⅓ cup + 2 tbsp olive oil", "us")).toMatchObject({
      quantity: 109.6,
      unit: "ml",
      combinedFrom: "⅓ cup + 2 tbsp",
    });
    expect(combined("⅓ cup + 2 tbsp olive oil", "au")).toMatchObject({
      quantity: 123.3,
      unit: "ml",
      combinedFrom: "⅓ cup + 2 tbsp",
    });
    expect(formatQuantity(187.5, "ml")).not.toContain("½");
    expect(formatQuantity(0.75, "cup")).toBe("¾");
    expect(formatQuantity(0.5, "cup")).toBe("½");
    expect(combined("⅓ cup plus 2 tbsp olive oil", "us")).toMatchObject({
      quantity: 109.6,
      unit: "ml",
      combinedFrom: "⅓ cup plus 2 tbsp",
    });
    expect(combined("2 tbsp and 1 tsp sugar", "us")).toMatchObject({
      quantity: 2.3333333333333335,
      unit: "tbsp",
      name: "sugar",
      combinedFrom: "2 tbsp and 1 tsp",
    });
    expect(combined("1 cup + 2 tbsp + 1 tsp milk", "us")).toMatchObject({
      quantity: 274.5,
      unit: "ml",
      name: "milk",
      combinedFrom: "1 cup + 2 tbsp + 1 tsp",
    });
    expect(combined("1 cup 2 tbsp milk", "us")).toMatchObject({
      quantity: 1.125,
      unit: "cup",
      name: "milk",
      combinedFrom: "1 cup 2 tbsp",
    });
    expect(combined("1/3 cup olive oil (plus 2 tbsp)", "us")).toMatchObject({
      quantity: 109.6,
      unit: "ml",
      combinedFrom: "⅓ cup plus 2 tbsp",
    });
    expect(combined("1/3 cup olive oil (+ 2 tbsp)", "us")).toMatchObject({
      quantity: 109.6,
      unit: "ml",
      combinedFrom: "⅓ cup + 2 tbsp",
    });
    expect(combined("2 cups flour, sifted (plus 2 tbsp)", "us")).toMatchObject({
      quantity: 2.125,
      unit: "cup",
      name: "flour",
      notes: "sifted",
      combinedFrom: "2 cups plus 2 tbsp",
    });
  });

  it("subtracts minus amounts only when the result stays positive", () => {
    expect(combined("2 cups minus 2 tbsp cake flour", "metric")).toMatchObject({
      quantity: 1.875,
      unit: "cup",
      name: "cake flour",
      combinedFrom: "2 cups minus 2 tbsp",
    });
    const zero = combined("1 cup minus 2 cups flour", "us");
    expect(zero).toMatchObject({ quantity: 1, unit: "cup", name: "flour", notes: "minus 2 cups" });
    expect(zero.combinedFrom).toBeUndefined();
  });

  it("keeps combined mass pairs and adds adjacent volume pairs", () => {
    expect(combined("1 lb 4 oz pork shoulder", "us")).toMatchObject({
      quantity: 1.25,
      unit: "lb",
      name: "pork shoulder",
      combinedFrom: "1 lb 4 oz",
    });
    expect(combined("1 kg 200 g potatoes", "metric")).toMatchObject({
      quantity: 1.2,
      unit: "kg",
      name: "potatoes",
      combinedFrom: "1 kg 200 g",
    });
    expect(combined("1 cup 2 tbsp milk", "us").name).toBe("milk");
  });

  it("leaves mixed dimensions, countables and plus-extra notes alone", () => {
    expect(combined("1 cup plus 50 g butter", "us")).toMatchObject({
      quantity: 1,
      unit: "cup",
      name: "butter",
      notes: "plus 50 g",
    });
    expect(combined("2 eggs plus 1 yolk", "us").combinedFrom).toBeUndefined();
    expect(combined("1 tbsp oil, plus extra for frying", "us")).toMatchObject({
      quantity: 1,
      unit: "tbsp",
      name: "oil",
      notes: "plus extra for frying",
    });
    expect(combined("1 tbsp oil, plus extra for frying", "us").combinedFrom).toBeUndefined();
  });

  it("recombines from original parts when the review region changes", () => {
    const us = combined("1/3 cup + 2 tbsp olive oil", "us");
    expect(us.quantity).toBe(109.6);
    const [au] = combineIngredientsForRegion([us], "au");
    expect(au).toMatchObject({ quantity: 123.3, unit: "ml", combinedFrom: "⅓ cup + 2 tbsp" });
    const [metric] = combineIngredientsForRegion([au], "metric");
    expect(metric?.quantity).toBe(113.3);
  });

  it("combines the culinaryshades fixture during HTML import", () => {
    const html = readFileSync(
      join(fixtures, "culinaryshades-vegan-bread-machine-chocolate-cake.html"),
      "utf8"
    );
    const recipe = parseRecipeHtml(
      html,
      "https://culinaryshades.com/vegan-bread-machine-chocolate-cake/"
    );
    const oil = recipe.ingredients.find((ing) => /olive oil/i.test(ing.name));
    expect(recipe.regionDetection?.region).toBe("us");
    expect(oil).toMatchObject({
      quantity: 109.6,
      unit: "ml",
      combinedFrom: "⅓ cup + 2 tbsp",
    });
    expect(oil?.notes).toBeUndefined();
    const recombined = combineIngredientsForRegion(recipe.ingredients, "au");
    expect(recombined.find((ing) => /olive oil/i.test(ing.name))?.quantity).toBe(123.3);
  });

  it("combines pasted text using the detected/default region", () => {
    const recipe = parseRecipeText(`Cake

Ingredients
1/3 cup + 2 tbsp olive oil
2 eggs

Method
Mix.`);
    expect(recipe.ingredients[0]).toMatchObject({
      quantity: 113.3,
      unit: "ml",
      combinedFrom: "⅓ cup + 2 tbsp",
    });
  });
});
