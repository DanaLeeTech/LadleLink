import { describe, expect, it } from "vitest";
import type { Ingredient, MeasurementPrefs, MeasurementRegion } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import {
  REGION_OPTIONS,
  REGION_SIZES,
  convertIngredient,
  convertIngredientsForRegion,
  countryToRegion,
  defaultRecipeRegionFor,
  displayRegionFor,
  formatQuantity,
  isMeasurementRegion,
  legacyPrefsForRegion,
  mlPerUnitInRegion,
  normaliseMeasurementPrefs,
  normaliseStoredMeasurementPrefs,
  oldUnitDefaultsForMissingFields,
  regionHint,
  roundQuantity,
} from "./index.js";

const metricDisplay: MeasurementPrefs = {
  ...DEFAULT_MEASUREMENT_PREFS,
  volumeSystem: "metric",
};
const prefsForDisplay = (region: MeasurementRegion, volumeSystem: "metric" | "customary") => ({
  ...DEFAULT_MEASUREMENT_PREFS,
  displayRegion: region,
  defaultRecipeRegion: region,
  ...legacyPrefsForRegion(region),
  volumeSystem,
});

const REGIONS: MeasurementRegion[] = ["au", "metric", "uk", "us", "jp"];

describe("display and default regions", () => {
  it("maps old prefs to a display group", () => {
    expect(displayRegionFor({ cupStandard: "metric" })).toBe("au");
    expect(displayRegionFor({ cupStandard: "metric", australianMeasures: true })).toBe("au");
    expect(displayRegionFor({ cupStandard: "us" })).toBe("us");
    expect(displayRegionFor({ cupStandard: "us", australianMeasures: false })).toBe("us");
    expect(displayRegionFor({ cupStandard: "metric", australianMeasures: false })).toBe("metric");
    expect(displayRegionFor({ cupStandard: "us", australianMeasures: true })).toBe("au");
    expect(
      displayRegionFor({
        cupStandard: "metric",
        australianMeasures: true,
        displayRegion: "uk",
      })
    ).toBe("uk");
    expect(displayRegionFor(DEFAULT_MEASUREMENT_PREFS)).toBe("au");
  });

  it("defaults the recipe region to the display group unless set", () => {
    expect(defaultRecipeRegionFor({ displayRegion: "jp" })).toBe("jp");
    expect(defaultRecipeRegionFor({ displayRegion: "jp", defaultRecipeRegion: "uk" })).toBe("uk");
    expect(defaultRecipeRegionFor({ cupStandard: "us" })).toBe("us");
  });

  it("maps countries to groups and falls back to metric", () => {
    expect(countryToRegion("AU")).toBe("au");
    expect(countryToRegion("gb")).toBe("uk");
    expect(countryToRegion("IE")).toBe("uk");
    expect(countryToRegion("US")).toBe("us");
    expect(countryToRegion("JP")).toBe("jp");
    expect(countryToRegion("NZ")).toBe("metric");
    expect(countryToRegion("CA")).toBe("metric");
    expect(countryToRegion("ZA")).toBe("metric");
    expect(countryToRegion("FR")).toBe("metric");
    expect(countryToRegion("XX")).toBe("metric");
    expect(countryToRegion(null)).toBe("metric");
    expect(isMeasurementRegion("mars")).toBe(false);
  });

  it("normalises old-format and invalid prefs without wiping defaultRecipeRegion", () => {
    const oldMetric = normaliseMeasurementPrefs({ cupStandard: "metric" });
    expect(oldMetric.displayRegion).toBe("au");
    expect(oldMetric.defaultRecipeRegion).toBe("au");

    const oldUs = normaliseMeasurementPrefs({
      cupStandard: "us",
      australianMeasures: false,
    });
    expect(oldUs.displayRegion).toBe("us");
    expect(oldUs.defaultRecipeRegion).toBe("us");

    const invalid = normaliseMeasurementPrefs({
      cupStandard: "metric",
      australianMeasures: false,
      displayRegion: "nowhere",
      defaultRecipeRegion: "mars",
    });
    expect(invalid.displayRegion).toBe("metric");
    expect(invalid.defaultRecipeRegion).toBe("metric");

    const kept = normaliseMeasurementPrefs({
      displayRegion: "jp",
      defaultRecipeRegion: "uk",
    });
    expect(kept.displayRegion).toBe("jp");
    expect(kept.defaultRecipeRegion).toBe("uk");
  });

  it("keeps every wet default, accepts grams and none, and falls back to ml for missing or invalid values", () => {
    for (const wet of ["none", "ml", "l", "cup", "fl_oz", "tbsp", "tsp", "g"] as const) {
      expect(normaliseMeasurementPrefs({ wetPreferredUnit: wet }).wetPreferredUnit).toBe(wet);
    }
    expect(normaliseMeasurementPrefs({}).wetPreferredUnit).toBe("ml");
    expect(normaliseMeasurementPrefs({ wetPreferredUnit: "" }).wetPreferredUnit).toBe("ml");
    expect(normaliseMeasurementPrefs({ wetPreferredUnit: "banana" }).wetPreferredUnit).toBe("ml");
    expect(normaliseMeasurementPrefs({ dryPreferredUnit: "none" }).dryPreferredUnit).toBe("none");
    expect(normaliseMeasurementPrefs({}).dryPreferredUnit).toBe("g");
    expect(normaliseMeasurementPrefs({ dryPreferredUnit: "" }).dryPreferredUnit).toBe("g");
    expect(normaliseMeasurementPrefs({ dryPreferredUnit: "banana" }).dryPreferredUnit).toBe("g");
  });

  it("gives fresh setups none for dry and wet, while old saved prefs keep g/ml", () => {
    const fresh = normaliseStoredMeasurementPrefs(null);
    expect(fresh.dryPreferredUnit).toBe("none");
    expect(fresh.wetPreferredUnit).toBe("none");
    expect(normaliseStoredMeasurementPrefs(fresh)).toMatchObject({
      dryPreferredUnit: "none",
      wetPreferredUnit: "none",
    });
    expect(normaliseStoredMeasurementPrefs({})).toMatchObject({
      dryPreferredUnit: "g",
      wetPreferredUnit: "ml",
    });
    expect(normaliseStoredMeasurementPrefs({ dryPreferredUnit: "oz" })).toMatchObject({
      dryPreferredUnit: "oz",
      wetPreferredUnit: "ml",
    });
    expect(normaliseStoredMeasurementPrefs({ wetPreferredUnit: "g" })).toMatchObject({
      dryPreferredUnit: "g",
      wetPreferredUnit: "g",
    });
    expect(oldUnitDefaultsForMissingFields(fresh, { cupStandard: "metric" })).toEqual({
      dryPreferredUnit: "g",
      wetPreferredUnit: "ml",
    });
    expect(oldUnitDefaultsForMissingFields(fresh, { dryPreferredUnit: "none" })).toEqual({
      wetPreferredUnit: "ml",
    });
    expect(
      oldUnitDefaultsForMissingFields({ ...DEFAULT_MEASUREMENT_PREFS, dryPreferredUnit: "oz" }, {})
    ).toEqual({});
  });

  it("builds option labels and hints from the region table", () => {
    const labels = new Map(REGION_OPTIONS.map((option) => [option.value, option.label]));
    const ml = (value: number) => String(Math.round(value * 10) / 10);
    for (const region of REGIONS) {
      const sizes = REGION_SIZES[region];
      const cup = `${ml(sizes.cup)} ml cup`;
      const tbsp = `${ml(sizes.tbsp)} ml tbsp`;
      const tsp = `${ml(sizes.tsp)} ml tsp`;
      expect(labels.get(region), region).toContain(cup);
      expect(labels.get(region), region).toContain(tbsp);
      expect(regionHint(region), region).toContain(cup);
      expect(regionHint(region), region).toContain(tbsp);
      expect(regionHint(region), region).toContain(tsp);
    }
    expect(labels.get("us")).toBe("US (240 ml cup, 14.8 ml tbsp)");
  });
});

describe("mlPerUnitInRegion", () => {
  it("uses the region table sizes", () => {
    expect(mlPerUnitInRegion("cup", "au")).toBe(250);
    expect(mlPerUnitInRegion("tbsp", "au")).toBe(20);
    expect(mlPerUnitInRegion("tsp", "au")).toBe(5);
    expect(mlPerUnitInRegion("cup", "metric")).toBe(250);
    expect(mlPerUnitInRegion("tbsp", "metric")).toBe(15);
    expect(mlPerUnitInRegion("tsp", "metric")).toBe(5);
    expect(mlPerUnitInRegion("cup", "uk")).toBe(250);
    expect(mlPerUnitInRegion("tbsp", "uk")).toBe(15);
    expect(mlPerUnitInRegion("cup", "us")).toBe(240);
    expect(mlPerUnitInRegion("tbsp", "us")).toBeCloseTo(14.78676478125, 8);
    expect(mlPerUnitInRegion("tsp", "us")).toBeCloseTo(4.92892159375, 8);
    expect(mlPerUnitInRegion("cup", "jp")).toBe(200);
    expect(mlPerUnitInRegion("tbsp", "jp")).toBe(15);
    expect(mlPerUnitInRegion("pint", "au")).toBeCloseTo(568.26125, 5);
    expect(mlPerUnitInRegion("pint", "us")).toBeCloseTo(473.176473, 5);
    expect(mlPerUnitInRegion("g", "us")).toBeNull();
  });
});

describe("convertIngredientsForRegion", () => {
  it("leaves the same group completely unchanged", () => {
    for (const region of REGIONS) {
      const ingredients: Ingredient[] = [
        { quantity: 1, unit: "cup", name: "flour" },
        { quantity: 2, unit: "tbsp", name: "butter", notes: "melted" },
        { quantity: 1, unit: "go", name: "rice" },
      ];
      expect(convertIngredientsForRegion(ingredients, region, region, metricDisplay)).toEqual(
        ingredients
      );
    }
  });

  it("checks cup, tbsp and tsp for all 5 × 5 group pairs on metric display", () => {
    for (const from of REGIONS) {
      for (const to of REGIONS) {
        for (const unit of ["cup", "tbsp", "tsp"]) {
          const size = REGION_SIZES[from][unit as "cup" | "tbsp" | "tsp"];
          const result = convertIngredientsForRegion(
            [{ quantity: 1, unit, name: "water" }],
            from,
            to,
            prefsForDisplay(to, "metric")
          )[0]!;
          if (from === to) {
            expect(result.unit).toBe(unit);
            expect(result.quantity).toBe(1);
          } else {
            const expected: { quantity: number; unit: string } =
              size >= 1000 ? { quantity: size / 1000, unit: "l" } : { quantity: size, unit: "ml" };
            expect(result.unit, `${from}->${to} ${unit}`).toBe(expected.unit);
            expect(result.quantity, `${from}->${to} ${unit}`).toBeCloseTo(expected.quantity, 6);
          }
        }
      }
    }
  });

  it("checks cup, tbsp and tsp for all 5 × 5 group pairs on customary display", () => {
    for (const from of REGIONS) {
      for (const to of REGIONS) {
        for (const unit of ["cup", "tbsp", "tsp"]) {
          const fromSize = REGION_SIZES[from][unit as "cup" | "tbsp" | "tsp"];
          const toSize = REGION_SIZES[to][unit as "cup" | "tbsp" | "tsp"];
          const result = convertIngredientsForRegion(
            [{ quantity: 1, unit, name: "water" }],
            from,
            to,
            prefsForDisplay(to, "customary")
          )[0]!;
          if (from === to) {
            expect(result.unit).toBe(unit);
            expect(result.quantity).toBe(1);
            continue;
          }
          const exact = fromSize / toSize;
          const rounded = roundQuantity(exact, unit);
          const shouldFallback =
            exact < 0.25 || rounded < 0.25 || Math.abs(rounded - exact) / exact > 0.08;
          if (shouldFallback) {
            expect(result.unit, `${from}->${to} ${unit} fallback`).toBe("ml");
            expect(result.quantity, `${from}->${to} ${unit}`).toBeCloseTo(fromSize, 6);
          } else {
            expect(result.unit, `${from}->${to} ${unit}`).toBe(unit);
            expect(result.quantity, `${from}->${to} ${unit}`).toBeCloseTo(exact, 6);
          }
        }
      }
    }
  });

  it("covers the example conversions from the spec", () => {
    const auCustomary = prefsForDisplay("au", "customary");
    const auMetric = prefsForDisplay("au", "metric");

    const cup = convertIngredientsForRegion(
      [{ quantity: 1, unit: "cup", name: "flour" }],
      "us",
      "au",
      auCustomary
    )[0]!;
    expect(cup.unit).toBe("cup");
    expect(formatQuantity(cup.quantity, cup.unit)).toBe("1");

    const tbspCustomary = convertIngredientsForRegion(
      [{ quantity: 1, unit: "tbsp", name: "butter" }],
      "us",
      "au",
      auCustomary
    )[0]!;
    expect(tbspCustomary.unit).toBe("tbsp");
    expect(formatQuantity(tbspCustomary.quantity, tbspCustomary.unit)).toBe("¾");

    const tbspMetric = convertIngredientsForRegion(
      [{ quantity: 1, unit: "tbsp", name: "butter" }],
      "us",
      "au",
      auMetric
    )[0]!;
    expect(tbspMetric.unit).toBe("ml");
    expect(tbspMetric.quantity).toBeCloseTo(14.78676478125, 6);

    const japaneseCup = convertIngredientsForRegion(
      [{ quantity: 1, unit: "cup", name: "rice" }],
      "jp",
      "au",
      auMetric
    )[0]!;
    expect(japaneseCup.unit).toBe("ml");
    expect(japaneseCup.quantity).toBe(200);
  });

  it("converts pints and fluid ounces between US, UK and Australian rows", () => {
    const usToUk = prefsForDisplay("uk", "customary");
    const pint = convertIngredientsForRegion(
      [{ quantity: 1, unit: "pint", name: "milk" }],
      "us",
      "uk",
      usToUk
    )[0]!;
    expect(pint.unit).toBe("pint");
    expect(pint.quantity).toBeCloseTo(473.176473 / 568.26125, 5);

    const ukPintToUs = convertIngredientsForRegion(
      [{ quantity: 1, unit: "pint", name: "milk" }],
      "uk",
      "us",
      prefsForDisplay("us", "customary")
    )[0]!;
    expect(ukPintToUs.unit).toBe("pint");
    expect(ukPintToUs.quantity).toBeCloseTo(568.26125 / 473.176473, 5);

    const auPintToUs = convertIngredientsForRegion(
      [{ quantity: 1, unit: "pint", name: "milk" }],
      "au",
      "us",
      prefsForDisplay("us", "customary")
    )[0]!;
    expect(auPintToUs.unit).toBe("pint");
    expect(auPintToUs.quantity).toBeCloseTo(568.26125 / 473.176473, 5);

    const flOz = convertIngredientsForRegion(
      [{ quantity: 1, unit: "fl_oz", name: "cream" }],
      "us",
      "uk",
      prefsForDisplay("uk", "customary")
    )[0]!;
    expect(flOz.unit).toBe("fl_oz");
    expect(flOz.quantity).toBeCloseTo(29.5735295625 / 28.4130625, 5);

    const flOzMetric = convertIngredientsForRegion(
      [{ quantity: 1, unit: "fl_oz", name: "cream" }],
      "us",
      "au",
      prefsForDisplay("au", "metric")
    )[0]!;
    expect(flOzMetric.unit).toBe("ml");
    expect(flOzMetric.quantity).toBeCloseTo(29.5735295625, 5);
  });

  it("shows sticks as grams on metric display and cups/tbsp on customary display", () => {
    const butter: Ingredient = { quantity: 1, unit: "stick", name: "butter" };
    const metric = convertIngredientsForRegion(
      [butter],
      "us",
      "au",
      prefsForDisplay("au", "metric")
    )[0]!;
    expect(metric.unit).toBe("g");
    expect(metric.quantity).toBe(113);

    const customary = convertIngredientsForRegion(
      [butter],
      "us",
      "au",
      prefsForDisplay("au", "customary")
    )[0]!;
    expect(customary.unit).toBe("cup");
    expect(formatQuantity(customary.quantity, customary.unit)).toBe("½");

    const twoSticks = convertIngredientsForRegion(
      [{ quantity: 2, unit: "stick", name: "butter" }],
      "us",
      "uk",
      prefsForDisplay("uk", "metric")
    )[0]!;
    expect(twoSticks.unit).toBe("g");
    expect(twoSticks.quantity).toBe(226);
  });

  it("converts Japanese gō only next to rice in a Japanese recipe", () => {
    const auMetric = prefsForDisplay("au", "metric");
    const rice = convertIngredientsForRegion(
      [{ quantity: 1, unit: "go", name: "short grain rice" }],
      "jp",
      "au",
      auMetric
    )[0]!;
    expect(rice.unit).toBe("ml");
    expect(rice.quantity).toBe(180);

    const flour = { quantity: 1, unit: "go", name: "flour" };
    expect(convertIngredientsForRegion([flour], "jp", "au", auMetric)[0]).toEqual(flour);
    const nonJp = { quantity: 1, unit: "go", name: "rice" };
    expect(convertIngredientsForRegion([nonJp], "us", "au", auMetric)[0]).toEqual(nonJp);
  });

  it("adds the UK cup note when converting a UK cup elsewhere", () => {
    const result = convertIngredientsForRegion(
      [{ quantity: 1, unit: "cup", name: "flour" }],
      "uk",
      "au",
      prefsForDisplay("au", "customary")
    )[0]!;
    expect(result.notes).toBe("UK recipes rarely use cups; treated as 250 ml");
    const withNotes = convertIngredientsForRegion(
      [{ quantity: 1, unit: "cup", name: "flour", notes: "sifted" }],
      "uk",
      "au",
      prefsForDisplay("au", "customary")
    )[0]!;
    expect(withNotes.notes).toBe("sifted, UK recipes rarely use cups; treated as 250 ml");
    // Same group stays exactly as written (no note added).
    const same = { quantity: 1, unit: "cup", name: "flour" };
    expect(
      convertIngredientsForRegion([same], "uk", "uk", prefsForDisplay("uk", "metric"))[0]
    ).toEqual(same);
  });

  it("falls back to millilitres below a quarter unit or when rounding drifts", () => {
    const result = convertIngredientsForRegion(
      [{ quantity: 0.25, unit: "cup", name: "milk" }],
      "us",
      "au",
      prefsForDisplay("au", "customary")
    )[0]!;
    expect(result.unit).toBe("ml");
    expect(result.quantity).toBe(60);
  });

  it("never converts count or ambiguous units, or mass units", () => {
    const ingredients: Ingredient[] = [
      { quantity: 2, unit: "", name: "eggs" },
      { quantity: 2, unit: "egg", name: "eggs" },
      { quantity: 1, unit: "clove", name: "garlic" },
      { quantity: 1, unit: "pinch", name: "salt" },
      { quantity: 1, unit: "dash", name: "pepper" },
      { quantity: 1, unit: "handful", name: "spinach" },
      { quantity: 1, unit: "can", name: "chickpeas" },
      { quantity: 1, unit: "slice", name: "bread" },
      { quantity: 1, unit: "to_taste", name: "salt" },
      { quantity: 1, unit: "garnish", name: "parsley" },
      { quantity: 1, unit: "mystery", name: "thing" },
      { quantity: 8, unit: "oz", name: "cheese" },
      { quantity: 1, unit: "lb", name: "beef" },
      { quantity: 250, unit: "ml", name: "water" },
      { quantity: 1, unit: "l", name: "stock" },
    ];
    for (const prefs of [prefsForDisplay("au", "metric"), prefsForDisplay("au", "customary")]) {
      expect(convertIngredientsForRegion(ingredients, "us", "au", prefs)).toEqual(ingredients);
    }
  });

  it("converts both ends of a range", () => {
    const metric = convertIngredientsForRegion(
      [{ quantity: 1, quantityMax: 2, unit: "cup", name: "flour" }],
      "us",
      "au",
      prefsForDisplay("au", "metric")
    )[0]!;
    expect(metric.unit).toBe("ml");
    expect(metric.quantity).toBe(240);
    expect(metric.quantityMax).toBe(480);

    const customary = convertIngredientsForRegion(
      [{ quantity: 1, quantityMax: 2, unit: "tbsp", name: "butter" }],
      "us",
      "au",
      prefsForDisplay("au", "customary")
    )[0]!;
    expect(customary.unit).toBe("tbsp");
    expect(customary.quantity).toBeCloseTo(14.78676478125 / 20, 5);
    expect(customary.quantityMax).toBeCloseTo((2 * 14.78676478125) / 20, 5);
  });

  it("converts litres from 1000 ml on metric display", () => {
    const result = convertIngredientsForRegion(
      [{ quantity: 1, unit: "gallon", name: "water" }],
      "us",
      "au",
      prefsForDisplay("au", "metric")
    )[0]!;
    expect(result.unit).toBe("l");
    expect(result.quantity).toBeCloseTo(3785.411784 / 1000, 6);
  });
});

describe("convertIngredient with a recipe region", () => {
  it("reads the authored unit in the recipe region, not the display prefs", () => {
    const flour: Ingredient = { quantity: 1, unit: "cup", name: "flour" };
    const auPrefs: MeasurementPrefs = { ...DEFAULT_MEASUREMENT_PREFS, displayRegion: "au" };
    // US cup is 240 ml → 125 g; without the region it would use 250 ml → 130 g.
    expect(convertIngredient(flour, "g", auPrefs).quantity).toBe(130);
    expect(convertIngredient(flour, "g", auPrefs, { sourceRegion: "us" }).quantity).toBe(125);
    expect(convertIngredient(flour, "ml", auPrefs, { sourceRegion: "us" }).quantity).toBe(240);
  });

  it("uses UK and Japan region sizes for display conversion", () => {
    const jpPrefs: MeasurementPrefs = { ...DEFAULT_MEASUREMENT_PREFS, displayRegion: "jp" };
    expect(
      convertIngredient({ quantity: 1, unit: "cup", name: "water" }, "ml", jpPrefs).quantity
    ).toBe(200);
    expect(
      convertIngredient({ quantity: 300, unit: "ml", name: "water" }, "cup", jpPrefs).quantity
    ).toBeCloseTo(1.5, 5);
    const ukPrefs: MeasurementPrefs = { ...DEFAULT_MEASUREMENT_PREFS, displayRegion: "uk" };
    expect(
      convertIngredient({ quantity: 1, unit: "tbsp", name: "oil" }, "ml", ukPrefs).quantity
    ).toBe(15);
  });
});
