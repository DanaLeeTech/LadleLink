import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Ingredient, MeasurementPrefs } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import { formatStepMeasurement, parseStepMeasurements } from "./thermomix-step-units";
import { StepTextWithUnits } from "../components/StepTextWithUnits";
import { ThermomixStepChips } from "../components/ThermomixStepChips";

const ing = (name: string, quantity: number, unit: string): Ingredient => ({
  name,
  quantity,
  unit: unit as Ingredient["unit"],
});

describe("parseStepMeasurements", () => {
  it("parses whole, decimal and fraction amounts with their units", () => {
    const parsed = parseStepMeasurements(
      "Add 40 g butter, 1.5 L water, ½ cup milk, 1/2 tsp salt and 1 1/2 cups flour."
    );
    assert.deepEqual(
      parsed.map((item) => [item.quantity, item.quantityMax ?? null, item.unit, item.target]),
      [
        [40, null, "g", "butter"],
        [1.5, null, "l", "water"],
        [0.5, null, "cup", "milk"],
        [0.5, null, "tsp", "salt"],
        [1.5, null, "cup", "flour"],
      ]
    );
  });

  it("parses compact fractions and glued units", () => {
    const parsed = parseStepMeasurements(
      "Stir in 1½ tbsp sugar, 1 ½ cups milk, 250ml stock and 100grams flour."
    );
    assert.deepEqual(
      parsed.map((item) => [item.rawAmount, item.quantity, item.unit, item.target]),
      [
        ["1½", 1.5, "tbsp", "sugar"],
        ["1 ½", 1.5, "cup", "milk"],
        ["250", 250, "ml", "stock"],
        ["100", 100, "g", "flour"],
      ]
    );
  });

  it("parses ranges with dashes, en dashes and 'to'", () => {
    const parsed = parseStepMeasurements(
      "Add 1–2 tbsp olive oil, ½–1 tsp salt, 1 1/2–2 cups stock and 1 to 2 cups water."
    );
    assert.deepEqual(
      parsed.map((item) => [
        item.rawAmount,
        item.quantity,
        item.quantityMax,
        item.unit,
        item.target,
      ]),
      [
        ["1–2", 1, 2, "tbsp", "olive oil"],
        ["½–1", 0.5, 1, "tsp", "salt"],
        ["1 1/2–2", 1.5, 2, "cup", "stock"],
        ["1 to 2", 1, 2, "cup", "water"],
      ]
    );
  });

  it("parses mixed units in one sentence and keeps ingredient targets", () => {
    const parsed = parseStepMeasurements(
      "Mix 500 g plain flour, 300 ml water, 7 g yeast and 10 g salt, then add 2 tbsp oil."
    );
    assert.deepEqual(
      parsed.map((item) => [item.quantity, item.unit, item.target]),
      [
        [500, "g", "plain flour"],
        [300, "ml", "water"],
        [7, "g", "yeast"],
        [10, "g", "salt"],
        [2, "tbsp", "oil"],
      ]
    );
  });

  it("handles decimals and thousands separators", () => {
    const parsed = parseStepMeasurements("Use 0.5 tsp spice, 1,5 kg potatoes and 1,000 ml stock.");
    assert.deepEqual(
      parsed.map((item) => [item.rawAmount, item.quantity, item.unit]),
      [
        ["0.5", 0.5, "tsp"],
        ["1,5", 1.5, "kg"],
        ["1,000", 1000, "ml"],
      ]
    );
  });

  it("does not turn temperatures, times, speeds or g inside words into dropdowns", () => {
    for (const text of [
      "Bake at 120 °C for 20 minutes.",
      "Bake at 120°C for 20 minutes.",
      "Cook for 5 min at 100 °C and speed 8.",
      "Rest for 10 sec, then chill for 2 hours.",
      "Pulse 5 times for 30 seconds at speed 6.",
      "Stir 2 gherkins, 5 garlic cloves and 3 ginger slices together.",
    ]) {
      assert.deepEqual(parseStepMeasurements(text), [], text);
    }
    const mixed = parseStepMeasurements("Simmer 1.5 L stock at 100 °C for 5 minutes.");
    assert.equal(mixed.length, 1);
    assert.equal(mixed[0]!.quantity, 1.5);
    assert.equal(mixed[0]!.unit, "l");
    assert.equal(mixed[0]!.target, "stock");
  });

  it("leaves non-convertible counts and sizes as text", () => {
    for (const text of [
      "Add 2 medium onions and stir.",
      "Add 2 cloves garlic and 1 pinch salt.",
      "Slice 3 large tomatoes.",
    ]) {
      assert.deepEqual(parseStepMeasurements(text), [], text);
    }
  });

  it("stops the target phrase at punctuation, brackets and connectors", () => {
    const parsed = parseStepMeasurements(
      "Add 40 g unsalted butter, then 100 ml milk to the bowl and 1 tbsp sugar (optional)."
    );
    assert.deepEqual(
      parsed.map((item) => item.target),
      ["unsalted butter", "milk", "sugar"]
    );
    assert.equal(
      parseStepMeasurements("Add 40 g of the remaining butter.")[0]!.target,
      "remaining butter"
    );
  });
});

describe("formatStepMeasurement", () => {
  const butter = parseStepMeasurements("Add 40 g butter.")[0]!;
  const ingredients = [ing("unsalted butter", 80, "g")];

  it("uses the written amount and unit by default", () => {
    const display = formatStepMeasurement(butter, { ingredients });
    assert.equal(display.displayQuantity, "40");
    assert.equal(display.unit, "g");
    assert.equal(display.label, "unsalted butter");
  });

  it("defaults mass/volume amounts to the Settings default units", () => {
    const oil = parseStepMeasurements("Add 1 tbsp olive oil.")[0]!;
    const prefs: MeasurementPrefs = { ...DEFAULT_MEASUREMENT_PREFS };
    const defaultPrefs = formatStepMeasurement(oil, {
      prefs,
      ingredients: [ing("olive oil", 20, "ml")],
    });
    assert.equal(defaultPrefs.displayQuantity, "20");
    assert.equal(defaultPrefs.unit, "ml");

    const imperial: MeasurementPrefs = {
      ...DEFAULT_MEASUREMENT_PREFS,
      dryPreferredUnit: "oz",
      wetPreferredUnit: "fl_oz",
    };
    const flour = parseStepMeasurements("Add 100 g flour.")[0]!;
    assert.equal(
      formatStepMeasurement(flour, {
        prefs: imperial,
        ingredients: [ing("plain flour", 100, "g")],
      }).unit,
      "oz"
    );
    assert.equal(
      formatStepMeasurement(oil, {
        prefs: imperial,
        ingredients: [ing("olive oil", 20, "ml")],
      }).unit,
      "fl_oz"
    );

    const grams: MeasurementPrefs = { ...DEFAULT_MEASUREMENT_PREFS, wetPreferredUnit: "g" };
    assert.deepEqual(
      formatStepMeasurement(oil, {
        prefs: grams,
        ingredients: [ing("olive oil", 20, "ml")],
      }),
      defaultPrefs
    );
    assert.equal(
      formatStepMeasurement(parseStepMeasurements("Add 250 ml water.")[0]!, {
        prefs: grams,
        ingredients: [ing("water", 250, "ml")],
      }).unit,
      "ml"
    );

    const none: MeasurementPrefs = {
      ...DEFAULT_MEASUREMENT_PREFS,
      dryPreferredUnit: "none",
      wetPreferredUnit: "none",
    };
    const nonePrefs: MeasurementPrefs = {
      ...DEFAULT_MEASUREMENT_PREFS,
      dryPreferredUnit: "g",
      wetPreferredUnit: "ml",
    };
    const flourStep = parseStepMeasurements("Add 1 cup flour.")[0]!;
    const oilStep = parseStepMeasurements("Add 1 tbsp olive oil.")[0]!;
    assert.deepEqual(
      formatStepMeasurement(flourStep, {
        prefs: none,
        ingredients: [ing("plain flour", 1, "cup")],
      }),
      formatStepMeasurement(flourStep, {
        prefs: nonePrefs,
        ingredients: [ing("plain flour", 1, "cup")],
      })
    );
    assert.deepEqual(
      formatStepMeasurement(oilStep, {
        prefs: none,
        ingredients: [ing("olive oil", 1, "tbsp")],
      }),
      formatStepMeasurement(oilStep, {
        prefs: nonePrefs,
        ingredients: [ing("olive oil", 1, "tbsp")],
      })
    );
  });

  it("converts to a chosen unit and updates the number", () => {
    const display = formatStepMeasurement(butter, {
      overrideUnit: "oz",
      ingredients,
    });
    assert.equal(display.unit, "oz");
    assert.equal(display.displayQuantity, "1.41");
    const back = formatStepMeasurement(butter, {
      overrideUnit: "g",
      ingredients,
    });
    assert.equal(back.unit, "g");
    assert.equal(back.displayQuantity, "40");
  });

  it("rescales amounts for the selected servings", () => {
    const doubled = formatStepMeasurement(butter, { scaleFactor: 2, ingredients });
    assert.equal(doubled.displayQuantity, "80");
    const range = parseStepMeasurements("Add 1–2 tbsp sugar.")[0]!;
    const scaledRange = formatStepMeasurement(range, {
      scaleFactor: 2,
      overrideUnit: "tbsp",
      ingredients: [ing("sugar", 10, "g")],
    });
    assert.equal(scaledRange.unit, "tbsp");
    assert.equal(scaledRange.quantity, 4);
    assert.equal(scaledRange.displayQuantity, "2-4");
  });

  it("keeps a range's original formatting and dash unscaled", () => {
    const range = parseStepMeasurements("Add 1–2 tbsp sugar.")[0]!;
    const display = formatStepMeasurement(range, {
      overrideUnit: "tbsp",
      ingredients: [ing("sugar", 10, "g")],
    });
    assert.equal(display.displayQuantity, "1–2");
    assert.equal(display.unit, "tbsp");
  });
});

describe("StepTextWithUnits", () => {
  const baseProps = {
    ingredients: [ing("butter", 40, "g"), ing("olive oil", 20, "ml")],
    prefs: DEFAULT_MEASUREMENT_PREFS,
    scaleFactor: 1,
    overrides: {},
    overrideNamespace: "test",
    onOverrideChange: () => {},
  };

  it("renders inline unit dropdowns inside the sentence with ingredient aria-labels", () => {
    const html = renderToStaticMarkup(
      createElement(StepTextWithUnits, {
        ...baseProps,
        text: "Add 40 g butter and 1–2 tbsp olive oil, then simmer 20 minutes at 120 °C.",
      })
    );
    assert.match(html, /aria-label="Unit for butter"/);
    assert.match(html, /aria-label="Unit for olive oil"/);
    assert.equal((html.match(/<select/g) ?? []).length, 2);
    assert.match(html, /Add <span class="tm-inline-measure"/);
    assert.match(html, /<span class="tm-inline-measure-qty">40<\/span>/);
    assert.match(html, /<span class="tm-inline-measure-qty">20-40<\/span>/);
    assert.doesNotMatch(html, /Unit for minutes|Unit for °C/);
    assert.match(html, /then simmer 20 minutes at 120 °C\./);
  });

  it("shows converted numbers from override state and keeps text unchanged in the DOM", () => {
    const parsed = parseStepMeasurements("Add 40 g butter.");
    const key = `test:${parsed[0]!.start}`;
    const html = renderToStaticMarkup(
      createElement(StepTextWithUnits, {
        ...baseProps,
        text: "Add 40 g butter.",
        overrides: { [key]: "oz" },
      })
    );
    assert.match(html, />1\.41<\/span>/);
    assert.match(html, /aria-label="Unit for butter"/);
    assert.match(html, /<option value="oz" selected="">oz<\/option>/);
  });

  it("leaves non-convertible amounts and plain text without dropdowns", () => {
    const html = renderToStaticMarkup(
      createElement(StepTextWithUnits, {
        ...baseProps,
        text: "Add 2 medium onions, 2 cloves garlic and 1 pinch salt.",
      })
    );
    assert.equal(html, "Add 2 medium onions, 2 cloves garlic and 1 pinch salt.");
  });
});

describe("ThermomixStepChips sub-step text renderer", () => {
  const setting = {
    stepIndex: 0,
    techniqueId: "saute",
    speed: "1",
    flags: [],
    subSteps: [
      {
        text: "Add 20 g butter.",
        techniqueId: "mix_combine",
        timeSec: 20,
        speed: "2",
        flags: [],
      },
    ],
  } as never;

  it("leaves sub-step text plain by default (editor)", () => {
    const html = renderToStaticMarkup(createElement(ThermomixStepChips, { setting }));
    assert.match(html, />Add 20 g butter\.<\/span>/);
    assert.doesNotMatch(html, /<select/);
  });

  it("uses the reader renderer only when provided", () => {
    const html = renderToStaticMarkup(
      createElement(ThermomixStepChips, {
        setting,
        renderSubStepText: (text: string) => createElement("em", null, text),
      })
    );
    assert.match(html, /<span class="tm-substep-text"><em>Add 20 g butter\.<\/em><\/span>/);
  });
});
