import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { MeasurementPrefs, Recipe } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import { formatIngredientLine } from "./recipe-card-export";
import { viewIngredients } from "./recipe-view";

const danaPrefs: MeasurementPrefs = {
  ...DEFAULT_MEASUREMENT_PREFS,
  displayRegion: "au",
  defaultRecipeRegion: "au",
  dryPreferredUnit: "g",
  wetPreferredUnit: "ml",
  massSystem: "metric",
  volumeSystem: "metric",
};

function recipeWith(
  measurementRegion: Recipe["measurementRegion"],
  ingredients: Recipe["ingredients"]
): Recipe {
  return {
    id: "r1",
    title: "Test recipe",
    servings: 4,
    ingredients,
    steps: ["Mix."],
    tags: [],
    measurementRegion,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("viewIngredients preferred default units", () => {
  it("shows a same-region Australian cup of flour in grams", () => {
    const recipe = recipeWith("au", [{ quantity: 1, unit: "cup", name: "flour" }]);
    const [flour] = viewIngredients(recipe, danaPrefs, 4);
    assert.equal(flour?.unit, "g");
    assert.equal(flour?.quantity, 130);
    assert.equal(flour?.densityFallback, undefined);
  });

  it("shows a US cup of flour viewed in Australia as about 125 g, not 240 ml", () => {
    const recipe = recipeWith("us", [{ quantity: 1, unit: "cup", name: "flour" }]);
    const [flour] = viewIngredients(recipe, danaPrefs, 4);
    assert.equal(flour?.unit, "g");
    assert.equal(flour?.quantity, 125);
    assert.notEqual(formatIngredientLine(flour!), "240 ml flour");
  });

  it("shows US teaspoons of salt and spices in grams when density is known", () => {
    const recipe = recipeWith("us", [
      { quantity: 1, unit: "tsp", name: "fine sea salt" },
      { quantity: 1, unit: "tsp", name: "red pepper flakes" },
      { quantity: 1, unit: "tbsp", name: "sugar" },
    ]);
    const [salt, flakes, sugar] = viewIngredients(recipe, danaPrefs, 4);
    assert.equal(salt?.unit, "g");
    assert.equal(flakes?.unit, "g");
    assert.equal(sugar?.unit, "g");
    assert.ok((salt?.quantity ?? 0) > 5 && (salt?.quantity ?? 0) < 6);
    assert.ok((flakes?.quantity ?? 0) > 1 && (flakes?.quantity ?? 0) < 2);
    assert.ok((sugar?.quantity ?? 0) > 10);
  });

  it("shows wet ingredients in the preferred wet unit", () => {
    const recipe = recipeWith("us", [{ quantity: 1, unit: "cup", name: "milk" }]);
    const [milk] = viewIngredients(recipe, danaPrefs, 4);
    assert.equal(milk?.unit, "ml");
    assert.equal(milk?.quantity, 240);
  });

  it("keeps cups in the display region size when dry unit is cup", () => {
    const recipe = recipeWith("us", [{ quantity: 1, unit: "cup", name: "flour" }]);
    const prefs: MeasurementPrefs = {
      ...danaPrefs,
      dryPreferredUnit: "cup",
      volumeSystem: "customary",
    };
    const [flour] = viewIngredients(recipe, prefs, 4);
    assert.equal(flour?.unit, "cup");
    assert.equal(flour?.quantity, 1);
    assert.equal(flour?.displayQuantity, "1");
  });

  it("falls back to volume and flags the hint when density is unknown", () => {
    const recipe = recipeWith("au", [
      { quantity: 1, unit: "cup", name: "xyzzy mystery powder", kind: "dry" },
    ]);
    const [mystery] = viewIngredients(recipe, danaPrefs, 4);
    assert.equal(mystery?.unit, "cup");
    assert.equal(mystery?.quantity, 1);
    assert.equal(mystery?.densityFallback, true);
  });

  it("leaves counts, eggs, pinches and to-taste alone", () => {
    const recipe = recipeWith("us", [
      { quantity: 2, unit: "", name: "eggs" },
      { quantity: 1, unit: "pinch", name: "salt" },
      { quantity: 1, unit: "clove", name: "garlic" },
      { quantity: 1, unit: "to_taste", name: "pepper" },
    ]);
    const result = viewIngredients(recipe, danaPrefs, 4);
    assert.deepEqual(
      result.map((ing) => [ing.quantity, ing.unit]),
      [
        [2, ""],
        [1, "pinch"],
        [1, "clove"],
        [1, "to_taste"],
      ]
    );
  });

  it("shows authored quantities and units when Show original is on", () => {
    const recipe = recipeWith("us", [
      { quantity: 1, unit: "cup", name: "flour" },
      { quantity: 1, unit: "tsp", name: "salt" },
      { quantity: 2, unit: "", name: "eggs" },
    ]);
    const result = viewIngredients(recipe, danaPrefs, 4, { showOriginal: true });
    assert.deepEqual(
      result.map((ing) => [ing.unit, ing.displayQuantity]),
      [
        ["cup", "1"],
        ["tsp", "1"],
        ["", "2"],
      ]
    );
  });

  it("lets a reader unit override or saved displayUnit win over the defaults", () => {
    const recipe = recipeWith("us", [
      { quantity: 1, unit: "cup", name: "flour" },
      { quantity: 1, unit: "cup", name: "flour", displayUnit: "ml" },
    ]);
    const [overridden, saved] = viewIngredients(recipe, danaPrefs, 4, {
      unitOverrides: { 0: "ml" },
    });
    assert.equal(overridden?.unit, "ml");
    assert.equal(overridden?.quantity, 240);
    assert.equal(saved?.unit, "ml");
    assert.equal(saved?.quantity, 240);
  });

  it("gives cooking mode and card export the same preferred-unit lines as the reader", () => {
    const recipe = recipeWith("us", [{ quantity: 1, unit: "cup", name: "flour" }]);
    const scaled = viewIngredients(recipe, danaPrefs, 4);
    // Reader list, cooking mode checkout line and card export all use formatIngredientLine.
    assert.equal(formatIngredientLine(scaled[0]!), "125 g flour");
  });

  it("scales preferred-unit amounts with servings", () => {
    const recipe = recipeWith("us", [{ quantity: 1, unit: "cup", name: "flour" }]);
    const doubled = viewIngredients(recipe, danaPrefs, 8);
    assert.equal(doubled[0]?.unit, "g");
    assert.equal(doubled[0]?.quantity, 250);
  });

  it("shows dry goods in grams for a US recipe viewed in Australia", () => {
    const recipe = recipeWith("us", [
      { quantity: 0.5, quantityMax: 0.75, unit: "cup", name: "chocolate chips" },
      { quantity: 0.5, unit: "tsp", name: "red pepper flakes", conversionKey: "pepper" },
      { quantity: 1, unit: "tbsp", name: "garam masala" },
      { quantity: 1, unit: "tsp", name: "coriander powder" },
      { quantity: 2, unit: "tbsp", name: "dried fenugreek leaves" },
      { quantity: 0.5, unit: "tsp", name: "active dry yeast" },
    ]);
    const [chips, flakes, garam, coriander, fenugreek, yeast] = viewIngredients(
      recipe,
      danaPrefs,
      4
    );
    assert.equal(chips?.unit, "g");
    assert.ok((chips?.quantityMax ?? 0) > (chips?.quantity ?? 0));
    // Name resolves to the spice row, not the bell-pepper row for key "pepper".
    assert.equal(flakes?.unit, "g");
    assert.ok((flakes?.quantity ?? 0) > 0.5 && (flakes?.quantity ?? 0) < 0.8);
    // 1 US tbsp ≈ 14.8 ml × 0.4 g/ml ≈ 6 g.
    assert.equal(garam?.unit, "g");
    assert.ok((garam?.quantity ?? 0) > 5.5 && (garam?.quantity ?? 0) < 6.5);
    assert.equal(garam?.densityFallback, undefined);
    assert.equal(coriander?.unit, "g");
    assert.equal(fenugreek?.unit, "g");
    assert.equal(yeast?.unit, "g");
  });

  it("shows dry goods in grams for an Australian recipe (same region)", () => {
    const recipe = recipeWith("au", [
      { quantity: 0.5, quantityMax: 0.75, unit: "cup", name: "chocolate chips" },
      { quantity: 0.5, unit: "tsp", name: "red pepper flakes", conversionKey: "pepper" },
      { quantity: 1, unit: "tsp", name: "garam masala" },
      { quantity: 1, unit: "tsp", name: "coriander powder" },
      { quantity: 1, unit: "tsp", name: "dried fenugreek leaves" },
      { quantity: 0.5, unit: "tsp", name: "active dry yeast" },
    ]);
    const [chips, flakes, garam, coriander, fenugreek, yeast] = viewIngredients(
      recipe,
      danaPrefs,
      4
    );
    assert.equal(chips?.unit, "g");
    assert.ok((chips?.quantityMax ?? 0) > (chips?.quantity ?? 0));
    assert.equal(flakes?.unit, "g");
    assert.ok((flakes?.quantity ?? 0) > 0.5 && (flakes?.quantity ?? 0) < 0.8);
    // 1 metric tsp = 5 ml × 0.4 g/ml = 2 g.
    assert.equal(garam?.unit, "g");
    assert.ok((garam?.quantity ?? 0) > 1.8 && (garam?.quantity ?? 0) < 2.2);
    assert.equal(garam?.densityFallback, undefined);
    assert.equal(coriander?.unit, "g");
    assert.equal(fenugreek?.unit, "g");
    assert.equal(yeast?.unit, "g");
  });

  it("keeps wet ingredients in ml and shows butter in grams (dry/mass defaults)", () => {
    for (const region of ["us", "au"] as const) {
      const recipe = recipeWith(region, [
        { quantity: 1, unit: "cup", name: "milk" },
        { quantity: 2, unit: "tbsp", name: "olive oil" },
        { quantity: 1, unit: "cup", name: "water" },
        { quantity: 1, unit: "cup", name: "cream" },
        { quantity: 2, unit: "tbsp", name: "unsalted butter" },
      ]);
      const [milk, oil, water, cream, butter] = viewIngredients(recipe, danaPrefs, 4);
      assert.equal(milk?.unit, "ml", region);
      assert.equal(oil?.unit, "ml", region);
      assert.equal(water?.unit, "ml", region);
      assert.equal(cream?.unit, "ml", region);
      assert.equal(butter?.unit, "g", region);
      assert.ok((milk?.quantity ?? 0) > 200, region);
      assert.ok((oil?.quantity ?? 0) > 20, region);
      assert.ok((water?.quantity ?? 0) > 200, region);
      assert.ok((cream?.quantity ?? 0) > 200, region);
      assert.ok((butter?.quantity ?? 0) > 20, region);
    }
  });

  it("keeps Show original, a reader override and saved displayUnit over the defaults for spices", () => {
    const recipe = recipeWith("us", [
      { quantity: 0.5, unit: "tsp", name: "red pepper flakes", conversionKey: "pepper" },
      { quantity: 1, unit: "tsp", name: "red pepper flakes", conversionKey: "pepper" },
      {
        quantity: 1,
        unit: "tsp",
        name: "red pepper flakes",
        conversionKey: "pepper",
        displayUnit: "ml",
      },
    ]);
    const original = viewIngredients(recipe, danaPrefs, 4, { showOriginal: true });
    assert.deepEqual(
      original.map((ing) => ing.unit),
      ["tsp", "tsp", "tsp"]
    );

    const overridden = viewIngredients(recipe, danaPrefs, 4, { unitOverrides: { 1: "ml" } });
    assert.equal(overridden[1]?.unit, "ml");
    assert.equal(overridden[2]?.unit, "ml");
  });

  it("shows butter authored in g, tbsp or sticks in grams (never turned into ml)", () => {
    const bread = recipeWith("us", [
      { quantity: 43, unit: "g", name: "unsalted butter", conversionKey: "butter" },
    ]);
    const [breadButter] = viewIngredients(bread, danaPrefs, 4);
    assert.equal(breadButter?.unit, "g");
    assert.equal(breadButter?.quantity, 43);
    assert.equal(formatIngredientLine(breadButter!), "43 g unsalted butter");

    const soup = recipeWith("us", [
      { quantity: 3, unit: "tbsp", name: "unsalted butter", conversionKey: "butter" },
    ]);
    const [soupButter] = viewIngredients(soup, danaPrefs, 4);
    assert.equal(soupButter?.unit, "g");
    assert.ok((soupButter?.quantity ?? 0) > 38 && (soupButter?.quantity ?? 0) < 44);
    assert.doesNotMatch(formatIngredientLine(soupButter!), /ml/);

    const cookies = recipeWith("us", [
      { quantity: 2, unit: "tbsp", name: "butter", conversionKey: "butter" },
      { quantity: 50, unit: "g", name: "butter", conversionKey: "butter" },
    ]);
    const [tbspButter, gramButter] = viewIngredients(cookies, danaPrefs, 4);
    assert.equal(tbspButter?.unit, "g");
    assert.ok((tbspButter?.quantity ?? 0) > 25 && (tbspButter?.quantity ?? 0) < 30);
    assert.equal(gramButter?.unit, "g");
    assert.equal(gramButter?.quantity, 50);

    const slice = recipeWith("au", [
      { quantity: 1, unit: "tbsp", name: "butter", conversionKey: "butter" },
      { quantity: 100, unit: "g", name: "butter", conversionKey: "butter" },
    ]);
    const [auTbsp, auGrams] = viewIngredients(slice, danaPrefs, 4);
    assert.equal(auTbsp?.unit, "g");
    assert.ok((auTbsp?.quantity ?? 0) > 16 && (auTbsp?.quantity ?? 0) < 21);
    assert.equal(auGrams?.unit, "g");
    assert.equal(auGrams?.quantity, 100);

    const stick = recipeWith("us", [
      { quantity: 1, unit: "stick", name: "butter", conversionKey: "butter" },
    ]);
    const [stickButter] = viewIngredients(stick, danaPrefs, 4);
    assert.equal(stickButter?.unit, "g");
    assert.ok((stickButter?.quantity ?? 0) > 105 && (stickButter?.quantity ?? 0) < 120);
  });

  it("keeps Show original and reader overrides for butter, and handles a volume dry default", () => {
    const recipe = recipeWith("us", [
      { quantity: 2, unit: "tbsp", name: "unsalted butter", conversionKey: "butter" },
      { quantity: 50, unit: "g", name: "unsalted butter", conversionKey: "butter" },
    ]);
    const original = viewIngredients(recipe, danaPrefs, 4, { showOriginal: true });
    assert.deepEqual(
      original.map((ing) => [ing.unit, ing.displayQuantity]),
      [
        ["tbsp", "2"],
        ["g", "50"],
      ]
    );
    const overridden = viewIngredients(recipe, danaPrefs, 4, { unitOverrides: { 1: "ml" } });
    assert.equal(overridden[1]?.unit, "ml");
    assert.ok((overridden[1]?.quantity ?? 0) > 50);

    const cupPrefs: MeasurementPrefs = {
      ...danaPrefs,
      dryPreferredUnit: "cup",
      volumeSystem: "customary",
    };
    const [butterInCups] = viewIngredients(
      recipeWith("au", [{ quantity: 250, unit: "g", name: "butter", conversionKey: "butter" }]),
      cupPrefs,
      4
    );
    assert.equal(butterInCups?.unit, "cup");
    assert.ok((butterInCups?.quantity ?? 0) > 0.9 && (butterInCups?.quantity ?? 0) < 1.2);
  });

  it("shows Rice Bubbles and cornflakes in realistic grams, winning over key rice", () => {
    const au = recipeWith("au", [
      { quantity: 4, unit: "cup", name: "Rice Bubbles", conversionKey: "rice" },
      { quantity: 1, unit: "cup", name: "cornflakes" },
    ]);
    const [riceBubbles, cornflakes] = viewIngredients(au, danaPrefs, 4);
    assert.equal(riceBubbles?.unit, "g");
    assert.ok((riceBubbles?.quantity ?? 0) > 110 && (riceBubbles?.quantity ?? 0) < 130);
    assert.equal(cornflakes?.unit, "g");
    assert.ok((cornflakes?.quantity ?? 0) > 27 && (cornflakes?.quantity ?? 0) < 33);
    assert.doesNotMatch(formatIngredientLine(riceBubbles!), /771/);
    assert.match(formatIngredientLine(cornflakes!), /^30 g cornflakes$/);

    const us = recipeWith("us", [
      { quantity: 4, unit: "cup", name: "rice bubbles", conversionKey: "rice" },
    ]);
    const [usBubbles] = viewIngredients(us, danaPrefs, 4);
    assert.equal(usBubbles?.unit, "g");
    assert.ok((usBubbles?.quantity ?? 0) > 105 && (usBubbles?.quantity ?? 0) < 125);
    assert.ok((usBubbles?.quantity ?? 0) < 740);
  });

  it("shows coriander powder at about 2 g per teaspoon", () => {
    const au = recipeWith("au", [
      { quantity: 1, unit: "tsp", name: "coriander powder" },
      { quantity: 0.5, unit: "tsp", name: "coriander powder" },
    ]);
    const [oneTsp, halfTsp] = viewIngredients(au, danaPrefs, 4);
    assert.equal(oneTsp?.unit, "g");
    assert.ok((oneTsp?.quantity ?? 0) > 1.8 && (oneTsp?.quantity ?? 0) < 2.2);
    assert.equal(halfTsp?.unit, "g");
    assert.ok((halfTsp?.quantity ?? 0) > 0.9 && (halfTsp?.quantity ?? 0) < 1.2);

    const us = recipeWith("us", [{ quantity: 1, unit: "tsp", name: "coriander powder" }]);
    const [usTsp] = viewIngredients(us, danaPrefs, 4);
    assert.equal(usTsp?.unit, "g");
    assert.ok((usTsp?.quantity ?? 0) > 1.8 && (usTsp?.quantity ?? 0) < 2.2);
  });

  it("shows garam masala and unlisted ground spice blends in grams", () => {
    const us = recipeWith("us", [
      { quantity: 1, unit: "tbsp", name: "garam masala" },
      { quantity: 1, unit: "tsp", name: "garam masala" },
      { quantity: 1, unit: "tsp", name: "chaat masala" },
      { quantity: 1, unit: "tsp", name: "curry powder" },
    ]);
    const [usTbsp, usTsp, chaat, curry] = viewIngredients(us, danaPrefs, 4);
    for (const [ing, min, max] of [
      [usTbsp, 5.5, 6.5],
      [usTsp, 1.8, 2.2],
      [chaat, 1.8, 2.2],
      [curry, 1.8, 2.2],
    ] as const) {
      assert.equal(ing?.unit, "g");
      assert.ok((ing?.quantity ?? 0) > min && (ing?.quantity ?? 0) < max);
      assert.equal(ing?.densityFallback, undefined);
    }

    // Parsed ingredients carry conversionKey "spice"; the name's ground-spice row still wins.
    const au = recipeWith("au", [
      { quantity: 1, unit: "tbsp", name: "garam masala", conversionKey: "spice" },
      { quantity: 1, unit: "tsp", name: "garam masala", conversionKey: "spice" },
    ]);
    const [auTbsp, auTsp] = viewIngredients(au, danaPrefs, 4);
    assert.equal(auTbsp?.unit, "g");
    assert.ok((auTbsp?.quantity ?? 0) > 7.5 && (auTbsp?.quantity ?? 0) < 8.5);
    assert.equal(auTsp?.unit, "g");
    assert.ok((auTsp?.quantity ?? 0) > 1.8 && (auTsp?.quantity ?? 0) < 2.2);
  });

  it("keeps cocoa powder and baking powder on their own densities", () => {
    const us = recipeWith("us", [
      { quantity: 1, unit: "tsp", name: "cocoa powder" },
      { quantity: 1, unit: "tsp", name: "baking powder" },
      { quantity: 1, unit: "cup", name: "icing sugar" },
    ]);
    const [cocoa, baking, icing] = viewIngredients(us, danaPrefs, 4);
    assert.equal(cocoa?.unit, "g");
    assert.ok((cocoa?.quantity ?? 0) > 1.8 && (cocoa?.quantity ?? 0) < 2.2);
    assert.equal(baking?.unit, "g");
    assert.ok((baking?.quantity ?? 0) > 3.5 && (baking?.quantity ?? 0) < 4.5);
    assert.equal(icing?.unit, "g");
    assert.ok((icing?.quantity ?? 0) > 115 && (icing?.quantity ?? 0) < 125);
  });

  it("keeps Weet-Bix capitalisation in the ingredient line", () => {
    const recipe = recipeWith("au", [
      { quantity: 12, unit: "", name: "Weet-Bix", notes: "crushed" },
    ]);
    const [weetBix] = viewIngredients(recipe, danaPrefs, 4);
    assert.equal(formatIngredientLine(weetBix!), "12 Weet-Bix (crushed)");
  });

  it("keeps dry goods in grams at 2x and in the exported recipe-card line", () => {
    const recipe = recipeWith("us", [
      { quantity: 0.5, unit: "tsp", name: "red pepper flakes", conversionKey: "pepper" },
      { quantity: 0.5, quantityMax: 0.75, unit: "cup", name: "chocolate chips" },
    ]);
    const doubled = viewIngredients(recipe, danaPrefs, 8);
    assert.equal(doubled[0]?.unit, "g");
    assert.match(formatIngredientLine(doubled[0]!), /g red pepper flakes$/);
    assert.equal(doubled[1]?.unit, "g");
    assert.match(formatIngredientLine(doubled[1]!), /g chocolate chips$/);
  });

  it("shows solid chocolate forms in grams using the chocolate chips density", () => {
    const recipe = recipeWith("us", [
      { quantity: 0.5, unit: "cup", name: "Melting Chocolate" },
      { quantity: 0.5, unit: "cup", name: "Milk Chocolate", conversionKey: "milk" },
      { quantity: 0.5, unit: "cup", name: "dark chocolate chunks" },
      { quantity: 0.5, unit: "cup", name: "melting chocolate wafers" },
    ]);
    const viewed = viewIngredients(recipe, danaPrefs, 4);
    for (const ing of viewed) {
      assert.equal(ing.unit, "g", ing.name);
      assert.equal(ing.quantity, 113, ing.name);
      assert.equal(ing.densityFallback, undefined, ing.name);
    }
  });

  it("keeps cocoa powders on cocoa and leaves chocolate drinks and syrups off solid chocolate", () => {
    const recipe = recipeWith("us", [
      {
        quantity: 1,
        unit: "tbsp",
        name: "Cacao Powder ( or cocoa powder)",
        conversionKey: "spice",
      },
      { quantity: 1, unit: "tbsp", name: "drinking chocolate" },
      { quantity: 1, unit: "tbsp", name: "hot chocolate powder" },
      { quantity: 1, unit: "tbsp", name: "chocolate powder" },
      { quantity: 1, unit: "tsp", name: "Milo", conversionKey: "cocoa" },
      { quantity: 1, unit: "cup", name: "chocolate milk" },
      { quantity: 1, unit: "cup", name: "chocolate syrup" },
    ]);
    const viewed = viewIngredients(recipe, danaPrefs, 4);
    const [cacao, drinking, hot, powder, milo, milk, syrup] = viewed;
    for (const ing of [cacao, drinking, hot, powder, milo]) {
      assert.equal(ing?.unit, "g");
      assert.ok((ing?.quantity ?? 0) > 0);
      assert.equal(ing?.densityFallback, undefined);
    }
    assert.match(formatIngredientLine(cacao!), /g cacao powder/i);
    assert.equal(milo?.unit, "g");
    assert.ok((milo?.quantity ?? 0) > 1.8 && (milo?.quantity ?? 0) < 2.2);
    // Milk and syrup stay wet (ml), never solid chocolate grams.
    assert.equal(milk?.unit, "ml");
    assert.equal(syrup?.unit, "ml");
    assert.doesNotMatch(formatIngredientLine(milk!), /g chocolate milk$/);
  });

  it("shows Show original with combinedFrom parts and converts with the single stored amount", () => {
    const combinedLine = {
      quantity: 109.6,
      unit: "ml" as const,
      name: "olive oil",
      combinedFrom: "⅓ cup + 2 tbsp",
    };
    const recipe = recipeWith("us", [combinedLine]);
    const converted = viewIngredients(recipe, danaPrefs, 4);
    assert.equal(converted[0]?.unit, "ml");
    assert.equal(converted[0]?.displayQuantity, "110");
    assert.equal(formatIngredientLine(converted[0]!), "110 ml olive oil");

    const original = viewIngredients(recipe, danaPrefs, 4, { showOriginal: true });
    assert.equal(original[0]?.displayQuantity, "⅓ cup + 2 tbsp");
    assert.equal(formatIngredientLine(original[0]!), "⅓ cup + 2 tbsp olive oil");

    const plain = recipeWith("us", [{ quantity: 109.6, unit: "ml", name: "olive oil" }]);
    const plainOriginal = viewIngredients(plain, danaPrefs, 4, { showOriginal: true });
    assert.equal(formatIngredientLine(plainOriginal[0]!), "110 ml olive oil");
  });
});

describe("grams as the default wet unit", () => {
  const gramsPrefs: MeasurementPrefs = { ...danaPrefs, wetPreferredUnit: "g" };

  it("shows liquids in grams using known density, then 1 ml = 1 g", () => {
    const recipe = recipeWith("au", [
      { quantity: 250, unit: "ml", name: "water" },
      { quantity: 100, unit: "ml", name: "oil" },
      { quantity: 100, unit: "ml", name: "honey" },
      { quantity: 250, unit: "ml", name: "zzz mystery", kind: "wet" },
    ]);
    const [water, oil, honey, mystery] = viewIngredients(recipe, gramsPrefs, 4);
    assert.equal(water?.unit, "g");
    assert.equal(water?.quantity, 250);
    assert.equal(oil?.unit, "g");
    assert.equal(oil?.quantity, 92);
    assert.equal(honey?.unit, "g");
    assert.equal(honey?.quantity, 142);
    assert.equal(mystery?.unit, "g");
    assert.equal(mystery?.quantity, 250);
    assert.equal(mystery?.densityFallback, undefined);
    assert.equal(mystery?.needsDensity, undefined);
  });

  it("converts cups, tablespoons, teaspoons and ranges of liquids in grams", () => {
    const recipe = recipeWith("au", [
      { quantity: 1, unit: "cup", name: "water" },
      { quantity: 2, unit: "tbsp", name: "oil" },
      { quantity: 1, unit: "tsp", name: "honey" },
      { quantity: 2, quantityMax: 3, unit: "tbsp", name: "water" },
    ]);
    const [cup, tbsp, tsp, range] = viewIngredients(recipe, gramsPrefs, 4);
    assert.deepEqual([cup?.unit, cup?.quantity], ["g", 250]);
    assert.deepEqual([tbsp?.unit, tbsp?.quantity], ["g", 37]);
    assert.deepEqual([tsp?.unit, tsp?.quantity], ["g", 7]);
    assert.deepEqual([range?.unit, range?.quantity, range?.quantityMax], ["g", 40, 60]);
    assert.equal(range?.displayQuantity, "40-60");
  });

  it("keeps dry defaults and the density unknown hint unchanged", () => {
    const recipe = recipeWith("au", [
      { quantity: 1, unit: "cup", name: "plain flour" },
      { quantity: 1, unit: "cup", name: "xyzzy mystery powder", kind: "dry" },
    ]);
    const [flour, mystery] = viewIngredients(recipe, gramsPrefs, 4);
    assert.deepEqual([flour?.unit, flour?.quantity], ["g", 130]);
    assert.equal(mystery?.unit, "cup");
    assert.equal(mystery?.quantity, 1);
    assert.equal(mystery?.densityFallback, true);
  });

  it("keeps countable and ambiguous units as written", () => {
    const recipe = recipeWith("au", [
      { quantity: 2, unit: "", name: "eggs" },
      { quantity: 1, unit: "pinch", name: "salt" },
      { quantity: 1, unit: "cup", name: "broccoli", kind: "other" },
    ]);
    const result = viewIngredients(recipe, gramsPrefs, 4);
    assert.deepEqual(
      result.map((ing) => [ing.unit, ing.quantity]),
      [
        ["", 2],
        ["pinch", 1],
        ["cup", 1],
      ]
    );
  });

  it("scales grams with servings and keeps overrides, saved display units and Show original", () => {
    const water = recipeWith("us", [
      { quantity: 1, unit: "cup", name: "water" },
      { quantity: 1, unit: "cup", name: "water", displayUnit: "ml" },
    ]);
    const doubled = viewIngredients(water, gramsPrefs, 8);
    assert.deepEqual([doubled[0]?.unit, doubled[0]?.quantity], ["g", 480]);
    assert.deepEqual([doubled[1]?.unit, doubled[1]?.quantity], ["ml", 480]);

    const overridden = viewIngredients(water, gramsPrefs, 4, { unitOverrides: { 0: "ml" } });
    assert.deepEqual([overridden[0]?.unit, overridden[0]?.quantity], ["ml", 240]);

    const original = viewIngredients(water, gramsPrefs, 4, { showOriginal: true });
    assert.deepEqual(
      original.map((ing) => [ing.unit, ing.displayQuantity]),
      [
        ["cup", "1"],
        ["cup", "1"],
      ]
    );
  });

  it("switching back to ml restores exactly the previous display", () => {
    const recipe = recipeWith("au", [
      { quantity: 1, unit: "cup", name: "milk" },
      { quantity: 100, unit: "ml", name: "olive oil" },
      { quantity: 1, unit: "cup", name: "plain flour" },
    ]);
    const before = viewIngredients(recipe, danaPrefs, 4);
    const grams = viewIngredients(recipe, gramsPrefs, 4);
    assert.deepEqual(
      grams.map((ing) => [ing.unit, ing.quantity]),
      [
        ["g", 258],
        ["g", 91],
        ["g", 130],
      ]
    );
    const after = viewIngredients(recipe, danaPrefs, 4);
    assert.deepEqual(after, before);
  });
});

describe("None (as entered) default dry and wet units", () => {
  const mixed = recipeWith("us", [
    { quantity: 2, unit: "cup", name: "plain flour" },
    { quantity: 1, unit: "cup", name: "milk" },
    { quantity: 1, quantityMax: 2, unit: "tbsp", name: "olive oil" },
    { quantity: 100, unit: "g", name: "sugar" },
    { quantity: 1, unit: "oz", name: "dark chocolate" },
  ]);
  const bothNone: MeasurementPrefs = {
    ...danaPrefs,
    dryPreferredUnit: "none",
    wetPreferredUnit: "none",
  };
  const wetNoneDryG: MeasurementPrefs = { ...danaPrefs, wetPreferredUnit: "none" };
  const wetMlDryNone: MeasurementPrefs = { ...danaPrefs, dryPreferredUnit: "none" };

  it("keeps entered units and amounts with both none, without region conversion", () => {
    const result = viewIngredients(mixed, bothNone, 4);
    assert.deepEqual(
      result.map((ing) => [ing.unit, ing.quantity, ing.quantityMax, ing.displayQuantity]),
      [
        ["cup", 2, undefined, "2"],
        ["cup", 1, undefined, "1"],
        ["tbsp", 1, 2, "1-2"],
        ["g", 100, undefined, "100"],
        ["oz", 1, undefined, "1"],
      ]
    );
  });

  it("handles wet none with dry g independently", () => {
    const [flour, milk, oil, sugar, chocolate] = viewIngredients(mixed, wetNoneDryG, 4);
    assert.equal(flour?.unit, "g");
    assert.equal(flour?.quantity, 250);
    assert.deepEqual([milk?.unit, milk?.quantity], ["cup", 1]);
    assert.deepEqual([oil?.unit, oil?.quantity, oil?.quantityMax], ["tbsp", 1, 2]);
    assert.deepEqual([sugar?.unit, sugar?.quantity], ["g", 100]);
    assert.equal(chocolate?.unit, "g");
  });

  it("handles wet ml with dry none independently", () => {
    const [flour, milk, oil, sugar, chocolate] = viewIngredients(mixed, wetMlDryNone, 4);
    assert.deepEqual([flour?.unit, flour?.quantity], ["cup", 2]);
    assert.deepEqual([milk?.unit, milk?.quantity], ["ml", 240]);
    assert.equal(oil?.unit, "ml");
    assert.deepEqual([sugar?.unit, sugar?.quantity], ["g", 100]);
    assert.deepEqual([chocolate?.unit, chocolate?.quantity], ["oz", 1]);
  });

  it("scales amounts in entered units with none", () => {
    const doubled = viewIngredients(mixed, bothNone, 8);
    assert.deepEqual(
      doubled
        .slice(0, 3)
        .map((ing) => [ing.unit, ing.quantity, ing.quantityMax, ing.displayQuantity]),
      [
        ["cup", 4, undefined, "4"],
        ["cup", 2, undefined, "2"],
        ["tbsp", 2, 4, "2-4"],
      ]
    );
  });

  it("keeps fractions and ranges as entered", () => {
    const recipe = recipeWith("us", [
      { quantity: 0.5, unit: "cup", name: "milk" },
      { quantity: 2, quantityMax: 3, unit: "tbsp", name: "olive oil" },
      { quantity: 2, unit: "", name: "eggs" },
      { quantity: 1, unit: "pinch", name: "salt" },
      { quantity: 1, unit: "cup", name: "broccoli", kind: "other" },
    ]);
    const result = viewIngredients(recipe, bothNone, 4);
    assert.deepEqual(
      result.map((ing) => [ing.unit, ing.quantity, ing.quantityMax ?? null, ing.displayQuantity]),
      [
        ["cup", 0.5, null, "½"],
        ["tbsp", 2, 3, "2-3"],
        ["", 2, null, "2"],
        ["pinch", 1, null, "1"],
        ["cup", 1, null, "1"],
      ]
    );
  });

  it("keeps per-row picks, saved display units and Show original working", () => {
    const recipe = recipeWith("us", [
      { quantity: 1, unit: "cup", name: "plain flour" },
      { quantity: 1, unit: "cup", name: "plain flour", displayUnit: "ml" },
    ]);
    const chosen = viewIngredients(recipe, bothNone, 4, { unitOverrides: { 0: "ml" } });
    assert.deepEqual(
      chosen.map((ing) => [ing.unit, ing.quantity]),
      [
        ["ml", 240],
        ["ml", 240],
      ]
    );
    const original = viewIngredients(recipe, bothNone, 4, { showOriginal: true });
    assert.deepEqual(
      original.map((ing) => [ing.unit, ing.displayQuantity]),
      [
        ["cup", "1"],
        ["cup", "1"],
      ]
    );
  });

  it("switching back to g/ml restores exactly the previous display", () => {
    const before = viewIngredients(mixed, danaPrefs, 4);
    const none = viewIngredients(mixed, bothNone, 4);
    assert.notDeepEqual(none, before);
    const after = viewIngredients(mixed, danaPrefs, 4);
    assert.deepEqual(after, before);
  });

  it("keeps grams for wet working while dry is none", () => {
    const recipe = recipeWith("us", [
      { quantity: 2, unit: "cup", name: "plain flour" },
      { quantity: 1, unit: "cup", name: "water" },
    ]);
    const prefs: MeasurementPrefs = {
      ...danaPrefs,
      dryPreferredUnit: "none",
      wetPreferredUnit: "g",
    };
    const [flour, water] = viewIngredients(recipe, prefs, 4);
    assert.deepEqual([flour?.unit, flour?.quantity], ["cup", 2]);
    assert.deepEqual([water?.unit, water?.quantity], ["g", 240]);
  });
});
