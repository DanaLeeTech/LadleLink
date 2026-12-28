import type { Ingredient, ThermomixModel } from "@ladlelink/types";
import { canonicalizeUnit, convertIngredient, inferKind, resolvePieceGrams } from "./index.js";

/** Real usable bowl capacity in millilitres per model. */
export const BOWL_CAPACITY_ML: Record<ThermomixModel, number> = {
  TM31: 2000,
  TM5: 2200,
  TM6: 2200,
  TM7: 2200,
};

const MASS_UNITS = new Set(["g", "kg", "mg", "lb", "oz"]);
const VOLUME_UNITS = new Set([
  "ml",
  "l",
  "tsp",
  "tbsp",
  "dessertspoon",
  "cup",
  "fl_oz",
  "pint",
  "quart",
  "gallon",
]);

/** Solid ingredients occupy less bowl volume once cut/mixed; liquids count at measured volume. */
const SOLID_VOLUME_FACTOR = 0.55;
/** A non-convertible weight is treated as a dense solid so large batches still warn. */
const UNKNOWN_WEIGHT_ML_PER_G = 1.0;
/** Whole birds and large joints keep most of their volume until carved. */
const WHOLE_ITEM_ML_PER_G = 0.85;

function weightInText(text: string): number | null {
  const match = /\b(\d+(?:[.,]\d+)?)\s*(kg|kilograms?|g|grams?|lb|pounds?|oz|ounces?)\b/i.exec(
    text
  );
  if (!match) return null;
  const value = Number(match[1]!.replace(",", "."));
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2]!.toLowerCase();
  if (unit.startsWith("kg") || unit.startsWith("kilogram")) return value * 1000;
  if (unit.startsWith("lb") || unit.startsWith("pound")) return value * 453.59237;
  if (unit.startsWith("oz") || unit.startsWith("ounce")) return value * 28.3495;
  return value;
}

function wholeItemGrams(ingredient: Ingredient): number | null {
  const unit = String(ingredient.unit ?? "")
    .trim()
    .toLowerCase();
  const name = `${ingredient.name} ${ingredient.notes ?? ""}`.toLowerCase();
  const looksWhole =
    unit === "whole" ||
    /\bwhole\s+(?:chicken|duck|turkey|goose|bird|fish|ham)\b/.test(name) ||
    /\b(?:joint|leg\s+of\s+lamb|shoulder\s+of\s+\w+|brisket)\b/.test(name);
  if (!looksWhole) return null;
  if (/\bturkey\b/.test(name)) return 4500;
  if (/\bgoose\b/.test(name)) return 4000;
  if (/\bduck\b/.test(name)) return 2000;
  if (/\bham\b/.test(name)) return 2000;
  if (/\bfish\b/.test(name)) return 800;
  if (/\b(?:lamb|beef|pork|veal|brisket|joint)\b/.test(name)) return 1500;
  return 1400;
}

function isWetIngredient(ingredient: Ingredient): boolean {
  if (inferKind(ingredient) === "wet") return true;
  const name = ingredient.name.toLowerCase();
  if (/\b(?:cheese|ice\s+cream|nut\s+butter)\b/.test(name)) return false;
  return /\b(?:water|stock|broth|bouillon|wine|beer|cider|juice|milk|cream|buttermilk|yoghurt|yogurt|oil|vinegar|sauce|passata|puree|purée|syrup|honey|molasses|coffee|tea|liquid)\b/.test(
    name
  );
}

function massToMl(ingredient: Ingredient, grams: number): number {
  const converted = convertIngredient({ ...ingredient, quantity: grams, unit: "g" }, "ml");
  if (converted.unit === "ml" && Number.isFinite(converted.quantity)) {
    const wet = isWetIngredient(ingredient) || converted.kind === "wet";
    return wet ? converted.quantity : converted.quantity * SOLID_VOLUME_FACTOR;
  }
  return grams * UNKNOWN_WEIGHT_ML_PER_G;
}

/** Estimated bowl volume of one ingredient in millilitres. */
export function ingredientVolumeMl(ingredient: Ingredient): number {
  const unit = canonicalizeUnit(ingredient.unit);
  if (unit === "to_taste" || unit === "garnish" || unit === "pinch") return 0;

  const noteWeight = weightInText(ingredient.notes ?? "");
  if (noteWeight !== null && !VOLUME_UNITS.has(unit) && !MASS_UNITS.has(unit)) {
    const whole = wholeItemGrams(ingredient);
    return (
      ingredient.quantity *
      noteWeight *
      (whole !== null ? WHOLE_ITEM_ML_PER_G : SOLID_VOLUME_FACTOR)
    );
  }

  if (VOLUME_UNITS.has(unit)) {
    const converted = convertIngredient({ ...ingredient }, "ml");
    if (converted.unit === "ml" && Number.isFinite(converted.quantity)) {
      const factor = isWetIngredient(ingredient) ? 1 : SOLID_VOLUME_FACTOR;
      return converted.quantity * factor;
    }
    return 0;
  }

  if (MASS_UNITS.has(unit)) {
    const gramsConverted = convertIngredient({ ...ingredient }, "g");
    const grams =
      gramsConverted.unit === "g" && Number.isFinite(gramsConverted.quantity)
        ? gramsConverted.quantity
        : null;
    if (grams === null) return 0;
    return massToMl(ingredient, grams);
  }

  const wholeGrams = wholeItemGrams(ingredient);
  if (wholeGrams !== null) return ingredient.quantity * wholeGrams * WHOLE_ITEM_ML_PER_G;
  if (noteWeight !== null) return ingredient.quantity * noteWeight * SOLID_VOLUME_FACTOR;
  const pieceGrams = resolvePieceGrams(ingredient);
  if (pieceGrams !== null)
    return massToMl({ ...ingredient, unit: "g" }, ingredient.quantity * pieceGrams);
  return 0;
}

/** Sum of the estimated volume of every ingredient in the list, in millilitres. */
export function sumIngredientVolumeMl(ingredients: Ingredient[], scaleFactor = 1): number {
  let total = 0;
  for (const ingredient of ingredients) {
    total += ingredientVolumeMl({
      ...ingredient,
      quantity: ingredient.quantity * scaleFactor,
    });
  }
  return total;
}

const STEP_RESET =
  /\b(?:transfer|tip|turn|remove|scrape|empty|drain|strain)\b[^.]{0,60}\b(?:from|out\s+of)\s+(?:the\s+)?(?:thermomix|mixing\s+)?bowl\b|\b(?:transfer|tip|turn|remove|scrape|empty|drain|strain|pour)\b[^.]{0,60}\b(?:to|into)\s+(?:a\s+|the\s+)?(?!thermomix\b|mixing\b)(?:serving\s+)?(?:bowl|dish|plate|pan|tin|tray|jug|container|mould|jars?|glasses?)\b|\b(?:set\s+aside|empty\s+the\s+bowl|drain\s+well)\b/i;

const OFF_BOWL_STEP =
  /\b(?:preheat|oven|bake|baking|baked|roast|roasting|roasted|grill|grilling|grilled|broil|microwave|air[\s-]?fry|deep[\s-]?fr(?:y|ies|ying|ied)|serve|serving|refrigerat\w*|chill(?:ing|ed)?|freez\w*|marinat\w*|garnish\w*|rest\s+for|stand\s+for|cool\s+completely|let\s+(?:it|the\s+\w+)\s+(?:rest|stand)|shape\s+the|roll\s+out|dust(?:ed|ing)?\s+(?:in|with)|sprinkle|scatter|store|line\s+(?:a|the)\s+(?:pan|tin|tray)|grease|brush\s+the|spread\b|drizzle|ladle|plate\s+up)\b/i;

const BOWL_ACTION =
  /\b(?:mix|stir|combine|chop|blend|blitz|pulse|whisk|beat|whip|knead|grate|mill|grind|simmer|saut[eé]|boil|steam|heat|melt|cook|add|place\s+(?:in|into)\s+(?:the\s+)?(?:thermomix|mixing\s+)?bowl|put\s+(?:in|into)\s+(?:the\s+)?(?:thermomix|mixing\s+)?bowl|weigh|fold|emulsif\w*|cream|process|rice|soup)\b/i;

const STOP_WORDS = new Set([
  "of",
  "the",
  "a",
  "an",
  "and",
  "or",
  "with",
  "for",
  "into",
  "to",
  "in",
  "on",
  "fresh",
  "chopped",
  "diced",
  "sliced",
  "grated",
  "minced",
  "peeled",
  "large",
  "medium",
  "small",
  "whole",
  "plain",
  "all-purpose",
  "ground",
  "dried",
  "frozen",
  "canned",
  "tinned",
  "ripe",
  "raw",
  "cooked",
  "leftover",
  "unsalted",
  "salted",
  "boneless",
  "skinless",
]);

function stemToken(token: string): string {
  if (token.length <= 3) return token;
  if (/ies$/.test(token)) return token.slice(0, -3) + "y";
  if (/(?:tomato|potato)es$/.test(token)) return token.slice(0, -2);
  if (/(?:ches|shes|xes|zes)$/.test(token)) return token.slice(0, -2);
  if (/s$/.test(token) && !/ss$/.test(token)) return token.slice(0, -1);
  return token;
}

function stepTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    const word = raw.trim();
    if (word.length >= 3 && !STOP_WORDS.has(word)) tokens.add(stemToken(word));
  }
  return tokens;
}

function ingredientTokens(ingredient: Ingredient): string[] {
  const tokens: string[] = [];
  for (const raw of ingredient.name.toLowerCase().split(/[^a-z0-9]+/)) {
    const word = raw.trim();
    if (word.length < 3 || STOP_WORDS.has(word)) continue;
    const stemmed = stemToken(word);
    if (!tokens.includes(stemmed)) tokens.push(stemmed);
  }
  return tokens;
}

function findIngredientStep(
  ingredient: Ingredient,
  stepTokenSets: Array<Set<string>>,
  activeIndexes: number[]
): number | null {
  const tokens = ingredientTokens(ingredient);
  if (tokens.length > 0) {
    for (let index = 0; index < stepTokenSets.length; index += 1) {
      const set = stepTokenSets[index]!;
      if (tokens.some((token) => set.has(token))) return index;
    }
  }
  // Unmentioned ingredients are assumed to go into the bowl at the first bowl action.
  return activeIndexes[0] ?? null;
}

function isResetStep(text: string): boolean {
  return STEP_RESET.test(text);
}

function isBowlStep(text: string): boolean {
  return !OFF_BOWL_STEP.test(text) || BOWL_ACTION.test(text);
}

function scaleIngredient(ingredient: Ingredient, scaleFactor: number): Ingredient {
  return { ...ingredient, quantity: ingredient.quantity * scaleFactor };
}

function stepVolumes(
  ingredients: Ingredient[],
  steps: string[],
  scaleFactor: number
): { volumes: number[]; activeIndexes: number[] } {
  const cleanSteps = steps.map((step) => String(step ?? ""));
  const active = cleanSteps.map((text) => {
    if (isResetStep(text)) return false;
    return isBowlStep(text);
  });
  const activeIndexes = cleanSteps.map((_, index) => index).filter((index) => active[index]);
  const tokenSets = cleanSteps.map((text) => stepTokens(text));
  const additions = cleanSteps.map(() => 0);
  if (cleanSteps.length === 0) return { volumes: [], activeIndexes };
  for (const ingredient of ingredients) {
    const ml = ingredientVolumeMl(scaleIngredient(ingredient, scaleFactor));
    if (ml <= 0) continue;
    const target = findIngredientStep(ingredient, tokenSets, activeIndexes);
    if (target === null) continue;
    if (!active[target]) continue;
    additions[target] = (additions[target] ?? 0) + ml;
  }
  let current = 0;
  const volumes = cleanSteps.map((text, index) => {
    if (isResetStep(text)) {
      current = 0;
      return current;
    }
    if (active[index]) current += additions[index] ?? 0;
    return current;
  });
  return { volumes, activeIndexes };
}

export interface BowlCapacityEstimate {
  maxCapacityMl: number;
  peakVolumeMl: number;
  overflowSteps: number[];
  exceedsCapacity: boolean;
  maxFittingServings: number | null;
}

/**
 * Estimate cumulative bowl volume per step and whether it overflows the model's
 * real usable capacity. `scaleFactor` multiplies the ingredient quantities;
 * `baseServings` maps that scaling back to servings for `maxFittingServings`.
 */
export function estimateBowlCapacity(
  ingredients: Ingredient[],
  steps: string[],
  model: ThermomixModel,
  scaleFactor = 1,
  baseServings = 1
): BowlCapacityEstimate {
  const maxCapacityMl = BOWL_CAPACITY_ML[model];
  const { volumes, activeIndexes } = stepVolumes(ingredients, steps, scaleFactor);
  const peakVolumeMl = activeIndexes.length
    ? Math.max(...activeIndexes.map((index) => volumes[index] ?? 0))
    : 0;
  const overflowSteps = activeIndexes.filter(
    (index) => (volumes[index] ?? 0) > maxCapacityMl + 1e-6
  );
  const { volumes: baseVolumes, activeIndexes: baseActive } = stepVolumes(ingredients, steps, 1);
  const basePeak = baseActive.length
    ? Math.max(...baseActive.map((index) => baseVolumes[index] ?? 0))
    : 0;
  const safeBase = Number.isFinite(baseServings) && baseServings > 0 ? baseServings : 1;
  let maxFittingServings: number | null;
  if (basePeak <= 0) {
    maxFittingServings = Math.max(1, Math.ceil(scaleFactor * safeBase));
  } else {
    const fit = Math.floor(((maxCapacityMl + 1e-6) * safeBase) / basePeak);
    maxFittingServings = fit >= 1 ? fit : null;
  }
  return {
    maxCapacityMl,
    peakVolumeMl,
    overflowSteps,
    exceedsCapacity: overflowSteps.length > 0,
    maxFittingServings,
  };
}

/**
 * Highest integer servings (>= 1) keeping the peak bowl volume at or below the
 * selected model's bowl capacity, or null when even 1 serving overflows.
 */
export function computeMaxFittingServings(
  ingredients: Ingredient[],
  steps: string[],
  model: ThermomixModel,
  baseServings: number,
  selectedServings = baseServings
): number | null {
  const { volumes: baseVolumes, activeIndexes: baseActive } = stepVolumes(ingredients, steps, 1);
  const basePeak = baseActive.length
    ? Math.max(...baseActive.map((index) => baseVolumes[index] ?? 0))
    : 0;
  if (basePeak <= 0) return Math.max(1, Math.ceil(selectedServings || 1));
  const maxCapacityMl = BOWL_CAPACITY_ML[model];
  const safeBase = Number.isFinite(baseServings) && baseServings > 0 ? baseServings : 1;
  const fit = Math.floor(((maxCapacityMl + 1e-6) * safeBase) / basePeak);
  return fit >= 1 ? fit : null;
}
