import type {
  CanonicalUnit,
  CombinedAmountPart,
  Ingredient,
  MeasurementRegion,
  ParsedRecipe,
} from "@ladlelink/types";
import {
  formatQuantity,
  massUnitToGrams,
  mlPerUnitInRegion,
  pluralUnitLabel,
  roundQuantity,
  unitFamily,
} from "@ladlelink/units";
import { detectRecipeRegion } from "./region-detect.js";

function formatPart(part: Pick<CombinedAmountPart, "quantity" | "unit">): string {
  const label = `${formatQuantity(part.quantity, part.unit)} ${pluralUnitLabel(
    part.unit,
    part.quantity
  )}`.trim();
  return label;
}

/** Original parts text for review and Show original ("⅓ cup + 2 tbsp"). */
export function formatCombinedParts(parts: CombinedAmountPart[]): string {
  if (!parts.length) return "";
  let out = formatPart(parts[0]!);
  for (const part of parts.slice(1)) {
    const label = formatPart(part);
    out += part.operator ? ` ${part.operator} ${label}` : ` ${label}`;
  }
  return out;
}

/** Note text kept when a compound amount cannot be combined ("minus 2 cups"). */
export function fallbackNoteForParts(parts: CombinedAmountPart[]): string {
  return parts
    .slice(1)
    .map((part) => {
      const operator = part.operator === "minus" ? "minus" : "plus";
      return `${operator} ${formatPart(part)}`;
    })
    .join(", ");
}

interface CombinedUnit {
  quantity: number;
  unit: CanonicalUnit;
}

/** Tidy cooking fractions accepted below one when picking the largest input unit. */
const TIDY_FRACTIONS = [1 / 8, 1 / 4, 1 / 3, 3 / 8, 1 / 2, 5 / 8, 2 / 3, 3 / 4, 7 / 8];

function isTidyQuantity(quantity: number): boolean {
  if (quantity >= 1 - 1e-9) return true;
  if (quantity < 0.25 - 1e-9) return false;
  return TIDY_FRACTIONS.some((fraction) => Math.abs(quantity - fraction) <= 1e-6);
}

function familyFactor(
  unit: CanonicalUnit,
  region: MeasurementRegion,
  family: "volume" | "mass"
): number | null {
  if (family === "volume") return mlPerUnitInRegion(unit, region);
  return massUnitToGrams(1, unit);
}

/**
 * Add same-dimension parts with the recipe region's unit sizes. The largest input
 * unit with a tidy value (whole/fraction at least ¼, or any workable amount at
 * least 1) within 0.5% of exact wins; otherwise ml (volume) or g (mass), rounded
 * to one decimal.
 */
export function combinePartsForRegion(
  parts: CombinedAmountPart[],
  region: MeasurementRegion
): CombinedUnit | null {
  if (parts.length < 2) return null;
  const family = unitFamily(parts[0]!.unit);
  if (family !== "volume" && family !== "mass") return null;
  if (parts.some((part) => unitFamily(part.unit) !== family)) return null;

  let total = 0;
  for (const part of parts) {
    const factor = familyFactor(part.unit, region, family);
    if (factor == null) return null;
    const signed = part.operator === "minus" ? -part.quantity * factor : part.quantity * factor;
    total += signed;
  }
  if (!(total > 1e-9)) return null;

  const candidates = [...new Set(parts.map((part) => part.unit))]
    .map((unit) => ({ unit, factor: familyFactor(unit, region, family) }))
    .filter((entry): entry is { unit: CanonicalUnit; factor: number } => entry.factor != null)
    .sort((a, b) => b.factor - a.factor);

  // Try the largest input unit; awkward results fall back to ml or g.
  const candidate = candidates[0];
  if (candidate) {
    const exact = total / candidate.factor;
    const rounded = roundQuantity(exact, candidate.unit);
    const tolerance = Math.max(1e-9, Math.abs(exact) * 0.005);
    if (isTidyQuantity(rounded) && Math.abs(rounded - exact) <= tolerance) {
      return { quantity: rounded, unit: candidate.unit };
    }
  }

  const fallbackUnit = family === "volume" ? "ml" : "g";
  return { quantity: Math.round(total * 10) / 10, unit: fallbackUnit };
}

/** Apply original compound parts to an ingredient for one recipe region. */
export function applyCombinedParts(
  ingredient: Ingredient,
  parts: CombinedAmountPart[],
  region: MeasurementRegion
): Ingredient | null {
  if (parts.length < 2) return null;
  const combined = combinePartsForRegion(parts, region);
  if (!combined) return null;
  return {
    ...ingredient,
    quantity: combined.quantity,
    unit: combined.unit,
    combinedFrom: formatCombinedParts(parts),
    combinedParts: parts.map((part) => ({ ...part })),
  };
}

/** Revert a combined ingredient to its base part, keeping the tail as a note. */
export function revertCombinedIngredient(ingredient: Ingredient): Ingredient {
  const parts = ingredient.combinedParts;
  if (!parts?.length) return ingredient;
  const first = parts[0]!;
  const next: Ingredient = { ...ingredient, quantity: first.quantity, unit: first.unit };
  delete next.combinedFrom;
  delete next.combinedParts;
  const tail = fallbackNoteForParts(parts);
  if (tail) {
    const notes = [next.notes, tail].filter((note): note is string => Boolean(note?.trim()));
    next.notes = notes.join(", ");
  }
  return next;
}

/**
 * Recipe-level pass after region detection: every ingredient with original parts
 * is recombined with that region's definitions. Rows without parts are untouched.
 */
export function combineIngredientsForRegion(
  ingredients: Ingredient[],
  region: MeasurementRegion
): Ingredient[] {
  return ingredients.map((ingredient) => {
    if (!ingredient.combinedParts?.length) return ingredient;
    const combined = combinePartsForRegion(ingredient.combinedParts, region);
    if (!combined) return revertCombinedIngredient(ingredient);
    return {
      ...ingredient,
      quantity: combined.quantity,
      unit: combined.unit,
      combinedFrom: formatCombinedParts(ingredient.combinedParts),
    };
  });
}

export function combineRecipeAmounts(
  recipe: ParsedRecipe,
  region: MeasurementRegion
): ParsedRecipe {
  recipe.ingredients = combineIngredientsForRegion(recipe.ingredients, region);
  return recipe;
}

/** Detect a region hint (if any) and combine imported amounts; never throws. */
export function finalizeParsedAmounts<T extends ParsedRecipe>(recipe: T): T {
  let region: MeasurementRegion | null =
    recipe.regionDetection?.confidence !== "none" ? (recipe.regionDetection?.region ?? null) : null;
  if (!region) {
    try {
      region = detectRecipeRegion({
        sourceUrl: recipe.sourceUrl,
        ingredients: recipe.ingredients,
        steps: recipe.steps,
        notes: recipe.notes,
        title: recipe.title,
      }).region;
    } catch {
      region = null;
    }
  }
  try {
    combineRecipeAmounts(recipe, region ?? "metric");
  } catch {
    // Amount combining is best-effort and must never fail an import.
  }
  return recipe;
}
