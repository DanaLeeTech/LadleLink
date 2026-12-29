import type {
  CanonicalUnit,
  ConvertResult,
  Ingredient,
  IngredientKind,
  MeasurementPrefs,
  MeasurementRegion,
} from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import { canonicalizeUnit, gramsToMassUnit, massUnitToGrams, unitFamily } from "./cups.js";
import { resolveConversionName } from "./conversion-key.js";
import { lookupDensity, resolveDensity } from "./density.js";
import { formatQuantity, roundQuantity } from "./format.js";
import { formatQuantityRange } from "./format-range.js";
import { resolvePieceGrams } from "./piece-weights.js";
import { displayRegionFor, isAsEnteredUnit, mlPerUnitInRegion } from "./regions.js";

export {
  canonicalizeUnit,
  mlPerCup,
  normalizeUnitToken,
  unitFamily,
  volumeUnitToMl,
  mlToVolumeUnit,
  massUnitToGrams,
  gramsToMassUnit,
} from "./cups.js";
export { convertIngredientsForRegion } from "./region-convert.js";
export {
  MEASUREMENT_REGIONS,
  REGION_SIZES,
  REGION_LABELS,
  REGION_COUNTRIES,
  REGION_OPTIONS,
  GLASS_OF_GO_ML,
  isMeasurementRegion,
  normalizeCountryCode,
  countryToRegion,
  mlPerUnitInRegion,
  displayRegionFor,
  defaultRecipeRegionFor,
  legacyPrefsForRegion,
  regionHint,
  normaliseMeasurementPrefs,
  normaliseStoredMeasurementPrefs,
  oldUnitDefaultsForMissingFields,
  isAsEnteredUnit,
  AS_ENTERED_UNIT,
  needsRegionMigration,
} from "./regions.js";
export {
  ALL_UNITS,
  ALL_UNIT_SET,
  COMMON_UNITS,
  CONVERTIBLE_UNITS,
  COUNTABLE_UNITS,
  COUNTABLE_UNIT_SET,
  MASS_UNITS,
  PORTION_UNITS,
  PRODUCE_UNITS,
  PRODUCE_UNIT_SET,
  UNIT_ALIASES,
  UNIT_ALIAS_GROUPS,
  UNIT_DROPDOWN_UNITS,
  VOLUME_UNITS,
  isKnownUnit,
  unitLabel,
  unitPatternAlternation,
} from "./catalog.js";
export { DENSITY_TABLE, lookupDensity, resolveDensity } from "./density.js";
export {
  BOWL_CAPACITY_ML,
  computeMaxFittingServings,
  estimateBowlCapacity,
  ingredientVolumeMl,
  sumIngredientVolumeMl,
} from "./bowl-capacity.js";
export type { BowlCapacityEstimate } from "./bowl-capacity.js";
export { expandNameVariants, wordForms } from "./name-variants.js";
export { formatQuantity, roundQuantity } from "./format.js";
export { formatQuantityRange } from "./format-range.js";
export { pluralUnitLabel, pluralProduceName, singularizeName } from "./pluralize.js";
export { defaultProduceSize, isProduceIngredient } from "./produce.js";
export { resolvePieceGrams, lookupPieceWeight, GENERATED_PIECE_WEIGHTS } from "./piece-weights.js";
export { GENERATED_DENSITY_TABLE } from "./generated/density.generated.js";
export {
  conversionCatalogLabels,
  conversionKeyDiffersFromName,
  conversionMatchIndexBuildCount,
  formatConversionLabel,
  inferConversionKey,
  isSingleIngredientLabel,
  matchingConversionLabels,
  resolveConversionName,
  suggestConversionKey,
} from "./conversion-key.js";

/** Dry goods whose density row is ambiguous or missing when choosing default units. */
const DRY_NAME_PATTERN =
  /\b(?:spice|spices|seasoning|seasonings|masala|paprika|cumin|turmeric|cinnamon|nutmeg|cayenne|cardamom|allspice|cloves?|star\s*anise|fenugreek|saffron|sumac|za.?atar|harissa|pepper\s*flakes|chilli\s*flakes|chili\s*flakes|red\s*pepper|black\s*pepper|white\s*pepper|peppercorns?|oregano|thyme|rosemary|sage|marjoram|bay\s*leaves?|tarragon|dill\s*weed|italian\s*seasoning|mixed\s*herbs|herbes\s*de\s*provence|five\s*spice|old\s*bay|garam|seeds?|sesame|poppy|flakes?|powder|powdered|ground|dried|dehydrated|instant|granules?|flour|sugar|cocoa|cacao|chocolate|chips|yeast|baking\s*(?:soda|powder)|bicarb(?:onate)?|cornstarch|cornflour|corn\s*starch|starch|semolina|polenta|rice|oats?|oatmeal|quinoa|couscous|barley|bulgur|millet|grains?|pasta|noodles?|breadcrumbs?|panko|crumbs?|cereal|lentils?|beans?|chickpeas?|almonds?|walnuts?|pecans?|cashews?|pistachios?|peanuts?|hazelnuts?|desiccated|shredded\s*coconut|cream\s*of\s*tartar)\b/i;

const WET_NAME_PATTERN =
  /\b(?:milk|cream|oil|water|stock|broth|juice|sauce|vinegar|wine|beer|syrup|extract|essence|yogh?urt|buttermilk|puree|paste|marinade|dressing|glaze|liquid)\b/i;

const DRY_FORM_WORD =
  /\b(?:powder|powdered|dried|dehydrated|ground|instant|granules?|flakes?|spice|spices|seasoning|seasonings|masala|yeast)\b/i;

/** Solid chocolate forms follow the dry default units (not wet because of "milk"). */
const SOLID_CHOCOLATE_PATTERN =
  /\b(?:melting chocolate|chocolate melts?|chocolate wafers?|melting chocolate wafers?|chocolate buttons?|chopped chocolate|grated chocolate|dark chocolate|milk chocolate|white chocolate|semi[\s-]?sweet chocolate|chocolate chunks?|chocolate chips?|choc chips?)\b/i;

const NAME_TRUSTED_DENSITY_KEYS = new Set(["cocoa", "chocolate_chips"]);

function kindFromIngredientName(ingredient: Ingredient): IngredientKind | null {
  const raw = [ingredient.name, ingredient.conversionKey]
    .filter(Boolean)
    .join(" ")
    .toLowerCase()
    .replace(/\(.*?\)/g, " ")
    .replace(/[^\p{L}\s-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!raw) return null;
  if (SOLID_CHOCOLATE_PATTERN.test(raw)) return "dry";
  if (/\bcream of tartar\b/.test(raw)) return "dry";
  if (WET_NAME_PATTERN.test(raw) && !DRY_FORM_WORD.test(raw)) return "wet";
  if (DRY_NAME_PATTERN.test(raw)) return "dry";
  return null;
}

/** Density lookup that trusts the ingredient name over an unrelated conversionKey. */
function resolveIngredientDensity(ingredient: Ingredient) {
  const key = ingredient.conversionKey?.trim();
  if (!key) return resolveDensity(ingredient.name || "", ingredient.densityGPerMl);
  if (ingredient.densityGPerMl != null) return resolveDensity(key, ingredient.densityGPerMl);
  const byKey = resolveDensity(key);
  const byName = ingredient.name ? resolveDensity(ingredient.name) : null;
  if (byName && byKey) {
    const keyEntry = lookupDensity(key);
    const nameEntry = lookupDensity(ingredient.name || "");
    if (keyEntry && nameEntry) {
      if (keyEntry.key !== nameEntry.key) {
        // Name wins for solid chocolate/cocoa over an unrelated key (e.g. "milk", "chips", "spice").
        if (NAME_TRUSTED_DENSITY_KEYS.has(nameEntry.key)) return byName;
        if (nameEntry.kind === "dry" && keyEntry.kind !== "dry") return byName;
        // Puffed-rice cereal / cornflakes must not fall back to raw rice's density.
        if (
          nameEntry.key === "puffed rice cereal" ||
          nameEntry.key === "cornflakes" ||
          ((keyEntry.key === "rice" || keyEntry.key === "corn" || keyEntry.key === "cereal") &&
            nameEntry.kind === "dry")
        ) {
          return byName;
        }
      } else if (nameEntry !== keyEntry) {
        // Ground-spice row and herb row share the generic "spice" key.
        return byName;
      }
    }
  }
  return byKey ?? byName;
}

export function inferKind(ingredient: Ingredient): IngredientKind {
  if (ingredient.kind) return ingredient.kind;
  const density = resolveDensity(resolveConversionName(ingredient), ingredient.densityGPerMl);
  if (density) return density.kind;
  const family = unitFamily(ingredient.unit);
  if (family === "volume") return "wet";
  if (family === "mass") return "dry";
  return "other";
}

/** Dry/wet for Settings default units: looks past ambiguous `other` densities by name. */
export function defaultUnitKind(ingredient: Ingredient): IngredientKind {
  if (ingredient.kind === "dry" || ingredient.kind === "wet") return ingredient.kind;
  const nameKind = kindFromIngredientName(ingredient);
  if (ingredient.kind === "other") return nameKind ?? "other";
  const density = resolveIngredientDensity(ingredient);
  if (density) {
    if (density.kind === "dry" || density.kind === "wet") return density.kind;
    return nameKind ?? "other";
  }
  if (nameKind) return nameKind;
  const family = unitFamily(ingredient.unit);
  if (family === "volume") return "wet";
  if (family === "mass") return "dry";
  return "other";
}

export function preferredUnitFor(
  ingredient: Ingredient,
  prefs: MeasurementPrefs = DEFAULT_MEASUREMENT_PREFS
): CanonicalUnit {
  const current = canonicalizeUnit(ingredient.unit);
  if (ingredient.displayUnit) return canonicalizeUnit(ingredient.displayUnit);
  // Counts, portions and unknown units stay as written; only mass and volume change.
  const family = unitFamily(ingredient.unit);
  if (family !== "volume" && family !== "mass") return current;
  const kind = defaultUnitKind(ingredient);
  if (kind === "dry") {
    return isAsEnteredUnit(prefs.dryPreferredUnit)
      ? current
      : canonicalizeUnit(prefs.dryPreferredUnit);
  }
  if (kind === "wet") {
    return isAsEnteredUnit(prefs.wetPreferredUnit)
      ? current
      : canonicalizeUnit(prefs.wetPreferredUnit);
  }
  // Mass amounts are weighed whatever the ingredient kind (for example produce such as
  // broccoli is catalogued as "other"), so follow the preferred dry/mass unit.
  if (family === "mass") {
    return isAsEnteredUnit(prefs.dryPreferredUnit)
      ? current
      : canonicalizeUnit(prefs.dryPreferredUnit);
  }
  return current;
}

/** True when the selected default shows this ingredient in its entered unit and size. */
export function isAsEnteredIngredient(
  ingredient: Ingredient,
  prefs: MeasurementPrefs = DEFAULT_MEASUREMENT_PREFS
): boolean {
  if (ingredient.displayUnit) return false;
  const family = unitFamily(ingredient.unit);
  if (family !== "volume" && family !== "mass") return false;
  const kind = defaultUnitKind(ingredient);
  if (kind === "dry") return isAsEnteredUnit(prefs.dryPreferredUnit);
  if (kind === "wet") return isAsEnteredUnit(prefs.wetPreferredUnit);
  if (family === "mass") return isAsEnteredUnit(prefs.dryPreferredUnit);
  return isAsEnteredUnit(prefs.dryPreferredUnit) && isAsEnteredUnit(prefs.wetPreferredUnit);
}

function withRange(
  result: ConvertResult,
  quantityMax: number | undefined,
  convertMax: (q: number) => number | null
): ConvertResult {
  if (quantityMax == null || !Number.isFinite(quantityMax)) return result;
  const maxConverted = convertMax(quantityMax);
  if (maxConverted == null) return result;
  const roundedMax = roundQuantity(maxConverted, result.unit);
  return {
    ...result,
    quantityMax: roundedMax,
    displayQuantity: formatQuantityRange(result.quantity, result.unit, roundedMax),
  };
}

/** Australian spoon/pint sizes. On unless the user picked US measures. */
export function usesAustralianMeasures(
  prefs: MeasurementPrefs = DEFAULT_MEASUREMENT_PREFS
): boolean {
  return displayRegionFor(prefs) === "au";
}

/** Millilitres in one volume unit using a region's sizes (null if not volume). */
function toMlInRegion(quantity: number, unit: string, region: MeasurementRegion): number | null {
  const factor = mlPerUnitInRegion(unit, region);
  return factor == null ? null : quantity * factor;
}

function fromMlInRegion(ml: number, unit: string, region: MeasurementRegion): number | null {
  const factor = mlPerUnitInRegion(unit, region);
  return factor == null ? null : ml / factor;
}

/**
 * Convert an ingredient quantity to a target unit.
 * Volume↔mass requires known density; countable↔mass uses piece weights.
 */
export function convertIngredient(
  ingredient: Ingredient,
  targetUnit: CanonicalUnit,
  prefs: MeasurementPrefs = DEFAULT_MEASUREMENT_PREFS,
  options: { sourceRegion?: MeasurementRegion } = {}
): ConvertResult {
  const targetRegion = displayRegionFor(prefs);
  // Authored units are read in the recipe's region when given, otherwise the display group.
  const sourceRegion = options.sourceRegion ?? targetRegion;
  const fromUnit = canonicalizeUnit(ingredient.unit);
  const toUnit = canonicalizeUnit(targetUnit);
  const kind = inferKind(ingredient);
  const qty = ingredient.quantity;
  const qtyMax = ingredient.quantityMax;

  if (fromUnit === "to_taste" || fromUnit === "garnish") {
    return {
      quantity: qty,
      unit: fromUnit,
      displayQuantity: formatQuantity(qty, fromUnit),
      kind,
    };
  }

  if (fromUnit === toUnit) {
    const rounded = roundQuantity(qty, toUnit || "piece");
    const base: ConvertResult = {
      quantity: rounded,
      unit: toUnit,
      displayQuantity: formatQuantityRange(rounded, toUnit || "piece", qtyMax),
      kind,
    };
    if (qtyMax != null) {
      base.quantityMax = roundQuantity(qtyMax, toUnit || "piece");
      base.displayQuantity = formatQuantityRange(rounded, toUnit || "piece", base.quantityMax);
    }
    return base;
  }

  const fromFamily = unitFamily(fromUnit);
  const toFamily = unitFamily(toUnit);

  // Countable (incl. empty unit) ↔ mass via piece weights
  if (fromFamily === "countable" || toFamily === "countable") {
    if (fromFamily === "countable" && toFamily === "mass") {
      const perPiece = resolvePieceGrams(ingredient);
      if (perPiece != null) {
        const grams = qty * perPiece;
        const converted = gramsToMassUnit(grams, toUnit);
        if (converted != null) {
          const rounded = roundQuantity(converted, toUnit);
          return withRange(
            {
              quantity: rounded,
              unit: toUnit,
              displayQuantity: formatQuantityRange(rounded, toUnit),
              kind,
            },
            qtyMax,
            (max) => {
              const g = max * perPiece;
              return gramsToMassUnit(g, toUnit);
            }
          );
        }
      }
      return {
        quantity: qty,
        quantityMax: qtyMax,
        unit: fromUnit,
        displayQuantity: formatQuantityRange(qty, fromUnit || "piece", qtyMax),
        kind,
        needsWeight: true,
      };
    }

    if (fromFamily === "mass" && toFamily === "countable") {
      const perPiece = resolvePieceGrams({ ...ingredient, unit: toUnit || "" });
      // For reverse, look up by name with empty/piece target
      const per =
        resolvePieceGrams({ ...ingredient, unit: "" }) ??
        resolvePieceGrams({ ...ingredient, unit: "piece" }) ??
        perPiece;
      if (per != null && per > 0) {
        const grams = massUnitToGrams(qty, fromUnit);
        if (grams != null) {
          const pieces = grams / per;
          const rounded = roundQuantity(pieces, toUnit || "piece");
          return withRange(
            {
              quantity: rounded,
              unit: toUnit || "",
              displayQuantity: formatQuantityRange(rounded, toUnit || "piece"),
              kind,
            },
            qtyMax,
            (max) => {
              const g = massUnitToGrams(max, fromUnit);
              return g == null ? null : g / per;
            }
          );
        }
      }
      return {
        quantity: qty,
        quantityMax: qtyMax,
        unit: fromUnit,
        displayQuantity: formatQuantityRange(qty, fromUnit, qtyMax),
        kind,
        needsWeight: true,
      };
    }

    // Countable ↔ volume via piece weight → density
    if (fromFamily === "countable" && toFamily === "volume") {
      const perPiece = resolvePieceGrams(ingredient);
      if (perPiece == null) {
        return {
          quantity: qty,
          quantityMax: qtyMax,
          unit: fromUnit,
          displayQuantity: formatQuantityRange(qty, fromUnit || "piece", qtyMax),
          kind,
          needsWeight: true,
        };
      }
      const densityInfo = resolveIngredientDensity(ingredient);
      if (!densityInfo) {
        return {
          quantity: qty,
          quantityMax: qtyMax,
          unit: fromUnit,
          displayQuantity: formatQuantityRange(qty, fromUnit || "piece", qtyMax),
          kind,
          needsDensity: true,
        };
      }
      const grams = qty * perPiece;
      const ml = grams / densityInfo.densityGPerMl;
      const converted = fromMlInRegion(ml, toUnit, targetRegion);
      if (converted == null) return failKeep(ingredient, kind);
      const rounded = roundQuantity(converted, toUnit);
      return withRange(
        {
          quantity: rounded,
          unit: toUnit,
          displayQuantity: formatQuantityRange(rounded, toUnit),
          kind: densityInfo.kind ?? kind,
        },
        qtyMax,
        (max) => {
          const g = max * perPiece;
          const m = g / densityInfo.densityGPerMl;
          return fromMlInRegion(m, toUnit, targetRegion);
        }
      );
    }

    if (fromFamily === "volume" && toFamily === "countable") {
      const per =
        resolvePieceGrams({ ...ingredient, unit: "" }) ??
        resolvePieceGrams({ ...ingredient, unit: "piece" }) ??
        resolvePieceGrams({ ...ingredient, unit: toUnit || "" });
      if (per == null || per <= 0) {
        return {
          quantity: qty,
          quantityMax: qtyMax,
          unit: fromUnit,
          displayQuantity: formatQuantityRange(qty, fromUnit, qtyMax),
          kind,
          needsWeight: true,
        };
      }
      const densityInfo = resolveIngredientDensity(ingredient);
      if (!densityInfo) {
        return {
          quantity: qty,
          quantityMax: qtyMax,
          unit: fromUnit,
          displayQuantity: formatQuantityRange(qty, fromUnit, qtyMax),
          kind,
          needsDensity: true,
        };
      }
      const ml = toMlInRegion(qty, fromUnit, sourceRegion);
      if (ml == null) return failKeep(ingredient, kind);
      const grams = ml * densityInfo.densityGPerMl;
      const pieces = grams / per;
      const rounded = roundQuantity(pieces, toUnit || "piece");
      return withRange(
        {
          quantity: rounded,
          unit: toUnit || "",
          displayQuantity: formatQuantityRange(rounded, toUnit || "piece"),
          kind: densityInfo.kind ?? kind,
        },
        qtyMax,
        (max) => {
          const m = toMlInRegion(max, fromUnit, sourceRegion);
          if (m == null) return null;
          return (m * densityInfo.densityGPerMl) / per;
        }
      );
    }

    return {
      quantity: qty,
      quantityMax: qtyMax,
      unit: fromUnit,
      displayQuantity: formatQuantityRange(qty, fromUnit || "piece", qtyMax),
      kind,
    };
  }

  if (fromFamily === "volume" && toFamily === "volume") {
    const ml = toMlInRegion(qty, fromUnit, sourceRegion);
    if (ml == null) return failKeep(ingredient, kind);
    const converted = fromMlInRegion(ml, toUnit, targetRegion);
    if (converted == null) return failKeep(ingredient, kind);
    const rounded = roundQuantity(converted, toUnit);
    return withRange(
      {
        quantity: rounded,
        unit: toUnit,
        displayQuantity: formatQuantityRange(rounded, toUnit),
        kind,
      },
      qtyMax,
      (max) => {
        const m = toMlInRegion(max, fromUnit, sourceRegion);
        if (m == null) return null;
        return fromMlInRegion(m, toUnit, targetRegion);
      }
    );
  }

  if (fromFamily === "mass" && toFamily === "mass") {
    const grams = massUnitToGrams(qty, fromUnit);
    if (grams == null) return failKeep(ingredient, kind);
    const converted = gramsToMassUnit(grams, toUnit);
    if (converted == null) return failKeep(ingredient, kind);
    const rounded = roundQuantity(converted, toUnit);
    return withRange(
      {
        quantity: rounded,
        unit: toUnit,
        displayQuantity: formatQuantityRange(rounded, toUnit),
        kind,
      },
      qtyMax,
      (max) => {
        const g = massUnitToGrams(max, fromUnit);
        if (g == null) return null;
        return gramsToMassUnit(g, toUnit);
      }
    );
  }

  const wetGramsFallback =
    toUnit === "g" &&
    fromFamily === "volume" &&
    toFamily === "mass" &&
    canonicalizeUnit(prefs.wetPreferredUnit) === "g" &&
    defaultUnitKind(ingredient) === "wet";
  const densityInfo =
    resolveIngredientDensity(ingredient) ??
    (wetGramsFallback ? { densityGPerMl: 1, kind: "wet" as const, fromTable: false } : null);
  if (!densityInfo) {
    return {
      quantity: qty,
      quantityMax: qtyMax,
      unit: fromUnit,
      displayQuantity: formatQuantityRange(qty, fromUnit, qtyMax),
      kind,
      needsDensity: true,
    };
  }
  const d = densityInfo.densityGPerMl;

  if (fromFamily === "volume" && toFamily === "mass") {
    const ml = toMlInRegion(qty, fromUnit, sourceRegion);
    if (ml == null) return failKeep(ingredient, kind);
    const grams = ml * d;
    const converted = gramsToMassUnit(grams, toUnit);
    if (converted == null) return failKeep(ingredient, kind);
    const rounded = roundQuantity(converted, toUnit);
    return withRange(
      {
        quantity: rounded,
        unit: toUnit,
        displayQuantity: formatQuantityRange(rounded, toUnit),
        kind: densityInfo.kind,
      },
      qtyMax,
      (max) => {
        const m = toMlInRegion(max, fromUnit, sourceRegion);
        if (m == null) return null;
        return gramsToMassUnit(m * d, toUnit);
      }
    );
  }

  if (fromFamily === "mass" && toFamily === "volume") {
    const grams = massUnitToGrams(qty, fromUnit);
    if (grams == null) return failKeep(ingredient, kind);
    const ml = grams / d;
    const converted = fromMlInRegion(ml, toUnit, targetRegion);
    if (converted == null) return failKeep(ingredient, kind);
    const rounded = roundQuantity(converted, toUnit);
    return withRange(
      {
        quantity: rounded,
        unit: toUnit,
        displayQuantity: formatQuantityRange(rounded, toUnit),
        kind: densityInfo.kind,
      },
      qtyMax,
      (max) => {
        const g = massUnitToGrams(max, fromUnit);
        if (g == null) return null;
        return fromMlInRegion(g / d, toUnit, targetRegion);
      }
    );
  }

  return failKeep(ingredient, kind);
}

function failKeep(ingredient: Ingredient, kind: IngredientKind): ConvertResult {
  const unit = canonicalizeUnit(ingredient.unit);
  return {
    quantity: ingredient.quantity,
    quantityMax: ingredient.quantityMax,
    unit,
    displayQuantity: formatQuantityRange(ingredient.quantity, unit, ingredient.quantityMax),
    kind,
  };
}

/** Apply preferred display units to a list of ingredients (after scaling). */
export function applyDisplayPrefs(
  ingredients: Ingredient[],
  prefs: MeasurementPrefs = DEFAULT_MEASUREMENT_PREFS,
  options: { applyDefaults?: boolean } = {}
): Array<
  Ingredient & {
    displayQuantity: string;
    needsDensity?: boolean;
    needsWeight?: boolean;
  }
> {
  const applyDefaults = options.applyDefaults ?? false;
  return ingredients.map((ing) => {
    const target =
      ing.displayUnit ||
      (applyDefaults ? preferredUnitFor(ing, prefs) : canonicalizeUnit(ing.unit));
    const result = convertIngredient(ing, target, prefs);
    return {
      ...ing,
      quantity: result.quantity,
      quantityMax: result.quantityMax,
      unit: result.unit,
      kind: result.kind ?? ing.kind,
      displayQuantity: result.displayQuantity,
      needsDensity: result.needsDensity,
      needsWeight: result.needsWeight,
    };
  });
}
