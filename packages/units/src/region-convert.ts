import type { Ingredient, MeasurementPrefs, MeasurementRegion } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import { canonicalizeUnit } from "./cups.js";
import { resolvePieceGrams } from "./piece-weights.js";
import { GLASS_OF_GO_ML, REGION_SIZES, mlPerUnitInRegion } from "./regions.js";
import { roundQuantity } from "./format.js";

/** Volume units whose real size depends on the recipe / display group. */
const REGION_VOLUME_UNITS = new Set(["cup", "tbsp", "tsp", "fl_oz", "pint", "quart", "gallon"]);

/** Tolerance before a converted customary amount switches to millilitres. */
const MAX_CUSTOMARY_DRIFT = 0.08;

interface ConvertedValue {
  quantity: number;
  unit: string;
}

function metricForMl(ml: number): ConvertedValue {
  return ml >= 1000 ? { quantity: ml / 1000, unit: "l" } : { quantity: ml, unit: "ml" };
}

function regionSize(unit: string, region: MeasurementRegion): number {
  return mlPerUnitInRegion(unit, region) ?? 1;
}

/** Express millilitres in `unit` for `region`, falling back to ml when off by >8%. */
function sameUnitForMl(
  ml: number,
  unit: string,
  toRegion: MeasurementRegion,
  prefs: MeasurementPrefs
): ConvertedValue {
  const size = regionSize(unit, toRegion);
  const exact = ml / size;
  if (prefs.volumeSystem === "metric") return metricForMl(ml);
  const rounded = roundQuantity(exact, unit);
  const drifts = exact <= 0 || Math.abs(rounded - exact) / exact > MAX_CUSTOMARY_DRIFT;
  if (drifts || exact < 0.25 || rounded < 0.25) return metricForMl(ml);
  return { quantity: exact, unit };
}

/** Sticks of butter shown outside US: grams on metric display, cups/tbsp customary. */
function stickAmount(
  qty: number,
  source: Ingredient,
  toRegion: MeasurementRegion,
  prefs: MeasurementPrefs
): ConvertedValue {
  const gramsPerStick =
    resolvePieceGrams({ ...source, quantity: 1, unit: "stick" }) ??
    resolvePieceGrams({ ...source, quantity: 1, unit: "piece" }) ??
    113;
  if (prefs.volumeSystem === "metric") {
    return { quantity: qty * gramsPerStick, unit: "g" };
  }
  // 1 US stick = ½ US cup.
  const ml = qty * 0.5 * REGION_SIZES.us.cup;
  for (const unit of ["cup", "tbsp"]) {
    const size = regionSize(unit, toRegion);
    const exact = ml / size;
    const rounded = roundQuantity(exact, unit);
    const drifts = exact <= 0 || Math.abs(rounded - exact) / exact > MAX_CUSTOMARY_DRIFT;
    if (!drifts && exact >= 0.25 && rounded >= 0.25) {
      return { quantity: exact, unit };
    }
  }
  return metricForMl(ml);
}

function convertValue(
  qty: number,
  ingredient: Ingredient,
  fromRegion: MeasurementRegion,
  toRegion: MeasurementRegion,
  prefs: MeasurementPrefs
): ConvertedValue | null {
  const unit = canonicalizeUnit(ingredient.unit);
  if (unit === "go") {
    if (fromRegion !== "jp" || !/rice|米/i.test(ingredient.name)) return null;
    return metricForMl(qty * GLASS_OF_GO_ML);
  }
  if (unit === "stick") {
    if (toRegion === "us") return null;
    return stickAmount(qty, ingredient, toRegion, prefs);
  }
  if (!REGION_VOLUME_UNITS.has(unit)) return null;
  const fromSize = regionSize(unit, fromRegion);
  const ml = qty * fromSize;
  return sameUnitForMl(ml, unit, toRegion, prefs);
}

/**
 * Convert an ingredient list from the recipe's region to the display region.
 * Same group, mass units (oz/lb), metric volumes (ml/l), countable, ambiguous
 * and unknown units are returned unchanged.
 */
export function convertIngredientsForRegion(
  ingredients: Ingredient[],
  fromRegion: MeasurementRegion,
  toRegion: MeasurementRegion,
  prefs: MeasurementPrefs = DEFAULT_MEASUREMENT_PREFS,
  options: { preserve?: boolean[] } = {}
): Ingredient[] {
  if (fromRegion === toRegion) return ingredients;
  return ingredients.map((ing, index) => {
    if (options.preserve?.[index]) return ing;
    const first = convertValue(ing.quantity, ing, fromRegion, toRegion, prefs);
    if (!first) return ing;
    const next: Ingredient = {
      ...ing,
      quantity: first.quantity,
      unit: first.unit,
    };
    if (ing.quantityMax != null && Number.isFinite(ing.quantityMax)) {
      // Express the range upper bound in the same output unit as the quantity.
      const unit = canonicalizeUnit(ing.unit);
      if (first.unit === "ml" || first.unit === "l") {
        let ml: number;
        if (unit === "go") ml = ing.quantityMax * GLASS_OF_GO_ML;
        else if (unit === "stick") ml = ing.quantityMax * 0.5 * REGION_SIZES.us.cup;
        else ml = ing.quantityMax * regionSize(unit, fromRegion);
        next.quantityMax = first.unit === "l" ? ml / 1000 : ml;
      } else {
        const max = convertValue(ing.quantityMax, ing, fromRegion, toRegion, prefs);
        if (max && max.unit === first.unit) next.quantityMax = max.quantity;
        else delete next.quantityMax;
      }
    }
    const unit = canonicalizeUnit(ing.unit);
    if (fromRegion === "uk" && unit === "cup") {
      const note = "UK recipes rarely use cups; treated as 250 ml";
      next.notes = ing.notes ? `${ing.notes}, ${note}` : note;
    }
    return next;
  });
}
