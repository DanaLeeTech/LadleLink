import type {
  CanonicalUnit,
  Ingredient,
  MeasurementPrefs,
  MeasurementRegion,
} from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS, thermomixSourceStepIndexes } from "@ladlelink/types";
import {
  canonicalizeUnit,
  convertIngredient,
  defaultUnitKind,
  displayRegionFor,
  formatQuantityRange,
  isMeasurementRegion,
  normaliseMeasurementPrefs,
  pluralUnitLabel,
  roundQuantity,
  singularizeName,
  unitFamily,
} from "@ladlelink/units";
import { normaliseIngredientLine } from "./validate.js";

/** Format an ingredient line with units normalised through @ladlelink/units. */
export function formatIngredientForThermomix(ingredient: Ingredient): string {
  const quantity =
    ingredient.quantityMax !== undefined && ingredient.quantityMax !== ingredient.quantity
      ? `${ingredient.quantity}-${ingredient.quantityMax}`
      : String(ingredient.quantity);
  const amount = ingredient.quantity > 0 ? quantity : "";
  const unit = ingredient.unit || "";
  const pieces = [amount, unit, ingredient.name]
    .map((part) => String(part ?? "").trim())
    .filter(Boolean);
  const notes = ingredient.notes ? `, ${ingredient.notes}` : "";
  return normaliseIngredientLine(`${pieces.join(" ")}${notes}`);
}

export interface PreferredIngredientAmount {
  quantity: number;
  quantityMax?: number;
  unit: CanonicalUnit;
  text: string;
}

export function normaliseThermomixPrefs(
  prefs?: Partial<MeasurementPrefs> | null
): MeasurementPrefs {
  const normalised = normaliseMeasurementPrefs(prefs ?? DEFAULT_MEASUREMENT_PREFS);
  if (canonicalizeUnit(normalised.dryPreferredUnit) === "none") normalised.dryPreferredUnit = "g";
  if (canonicalizeUnit(normalised.wetPreferredUnit) === "none") normalised.wetPreferredUnit = "ml";
  if (canonicalizeUnit(normalised.wetPreferredUnit) === "g") normalised.wetPreferredUnit = "ml";
  return normalised;
}

export function thermomixSourceRegion(
  recipe: { measurementRegion?: MeasurementRegion | null },
  prefs: MeasurementPrefs
): MeasurementRegion {
  return isMeasurementRegion(recipe.measurementRegion)
    ? recipe.measurementRegion
    : displayRegionFor(prefs);
}

/** Original recipe step texts mapped to a converted step (legacy fallback: its stepIndex). */
export function stepSourceTexts(
  recipe: { steps: string[] },
  step: { stepIndex: number; sourceStepIndexes?: number[] }
): string[] {
  return thermomixSourceStepIndexes(step)
    .map((index) => recipe.steps[index])
    .filter((text): text is string => typeof text === "string" && text.length > 0);
}

/** The converted step text plus its mapped original step text(s), for rule inspection. */
export function stepInspectionText(
  recipe: { steps: string[] },
  step: { stepIndex: number; sourceStepIndexes?: number[]; text?: string; reordered?: boolean }
): string {
  const converted = typeof step.text === "string" ? step.text.trim() : "";
  // A moved prep step describes only its own prep action, never the cooking step it was split from.
  if (step.reordered === true && converted) return converted;
  const originals = stepSourceTexts(recipe, step);
  if (converted && originals.length) {
    const original = originals.join(" ");
    return converted === original ? converted : `${original} ${converted}`;
  }
  return converted || originals.join(" ");
}

/** Metric/AU-style settings: replace imperial amounts with metric ones inside step text. */
export function metricAmountsConfigured(prefs: MeasurementPrefs): boolean {
  return prefs.massSystem === "metric" && prefs.volumeSystem === "metric";
}

function targetUnitForIngredient(
  ingredient: Ingredient,
  prefs: MeasurementPrefs
): CanonicalUnit | null {
  const family = unitFamily(ingredient.unit);
  if (family === "mass") {
    const preferred = canonicalizeUnit(prefs.dryPreferredUnit);
    return unitFamily(preferred) === "mass" ? preferred : "g";
  }
  if (family === "volume") {
    const kind = defaultUnitKind(ingredient);
    if (kind === "dry") {
      const preferred = canonicalizeUnit(prefs.dryPreferredUnit);
      if (unitFamily(preferred) === "mass") return preferred;
    }
    if (kind === "wet") {
      const preferred = canonicalizeUnit(prefs.wetPreferredUnit);
      if (unitFamily(preferred) === "volume") return preferred;
    }
    if (prefs.volumeSystem === "metric") return "ml";
    return canonicalizeUnit(ingredient.unit);
  }
  return null;
}

function roundMetricAmount(value: number, unit: CanonicalUnit): number {
  if (unit === "g" || unit === "ml") {
    return value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  }
  if (unit === "kg" || unit === "l") return Math.round(value * 100) / 100;
  return roundQuantity(value, unit);
}

function formatAmountForUnit(
  quantity: number,
  quantityMax: number | undefined,
  unit: CanonicalUnit
): PreferredIngredientAmount {
  let qty = quantity;
  let max = quantityMax;
  let scaledUnit = unit;
  if ((scaledUnit === "g" || scaledUnit === "ml") && (qty >= 1000 || (max ?? 0) >= 1000)) {
    qty /= 1000;
    if (max !== undefined) max /= 1000;
    scaledUnit = scaledUnit === "g" ? "kg" : "l";
  }
  const rounded = roundMetricAmount(qty, scaledUnit);
  const roundedMax =
    max !== undefined && Number.isFinite(max) && Math.abs(max - qty) > 1e-9
      ? roundMetricAmount(max, scaledUnit)
      : undefined;
  const numberText = formatQuantityRange(rounded, scaledUnit, roundedMax);
  const unitText = pluralUnitLabel(scaledUnit, roundedMax ?? rounded);
  return {
    quantity: rounded,
    ...(roundedMax !== undefined ? { quantityMax: roundedMax } : {}),
    unit: scaledUnit,
    text: `${numberText} ${unitText}`.trim(),
  };
}

/** Amount of one ingredient in the user's preferred units, or null when not convertible. */
export function preferredIngredientAmount(
  ingredient: Ingredient,
  prefsInput?: Partial<MeasurementPrefs> | null,
  sourceRegion?: MeasurementRegion
): PreferredIngredientAmount | null {
  const prefs = normaliseThermomixPrefs(prefsInput);
  if (!(ingredient.quantity > 0) || !Number.isFinite(ingredient.quantity)) return null;
  const target = targetUnitForIngredient(ingredient, prefs);
  if (!target) return null;
  const converted = convertIngredient(ingredient, target, prefs, {
    sourceRegion: sourceRegion ?? displayRegionFor(prefs),
  });
  if (
    converted.unit !== target ||
    !Number.isFinite(converted.quantity) ||
    converted.quantity <= 0
  ) {
    return null;
  }
  return formatAmountForUnit(converted.quantity, converted.quantityMax, target);
}

/** Recipe ingredient line in preferred units, for the AI prompt. */
export function preferredIngredientLineForPrompt(
  ingredient: Ingredient,
  prefsInput?: Partial<MeasurementPrefs> | null,
  sourceRegion?: MeasurementRegion
): string {
  const prefs = normaliseThermomixPrefs(prefsInput);
  const cleaned = { ...ingredient, notes: stripMachineCuttingNotes(ingredient.notes) };
  const amount = preferredIngredientAmount(cleaned, prefs, sourceRegion);
  if (!amount) return formatIngredientForThermomix(cleaned);
  return formatIngredientForThermomix({
    ...cleaned,
    quantity: amount.quantity,
    ...(amount.quantityMax !== undefined ? { quantityMax: amount.quantityMax } : {}),
    unit: amount.unit,
  });
}

/**
 * Ingredient notes such as "peeled and finely chopped" describe prep the Thermomix does.
 * Drop the cutting words so the prompt does not treat the ingredient as already chopped.
 */
export function stripMachineCuttingNotes(notes: string | undefined): string | undefined {
  if (!notes) return notes;
  const cleaned = notes
    .replace(
      /\s*(?:,|and)?\s*(?:finely|coarsely|roughly|thinly)?\s*(?:chopped|diced|sliced|minced)\b/gi,
      ""
    )
    .replace(/\s*,\s*,/g, ",")
    .replace(/^\s*,\s*|\s*,\s*$/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned || undefined;
}

const FRACTIONS: Record<string, number> = {
  "½": 0.5,
  "¼": 0.25,
  "¾": 0.75,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "⅛": 0.125,
  "⅜": 0.375,
  "⅝": 0.625,
  "⅞": 0.875,
};

function parseAmountToken(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const fracMatch = trimmed.match(/[½¼¾⅓⅔⅛⅜⅝⅞]$/);
  if (fracMatch) {
    const wholeText = trimmed.slice(0, -1).trim();
    const whole = wholeText ? Number(wholeText.replace(",", ".")) : 0;
    const fraction = FRACTIONS[fracMatch[0]!]!;
    if (!Number.isFinite(whole)) return null;
    return whole + fraction;
  }
  const value = Number(trimmed.replace(",", "."));
  return Number.isFinite(value) && value > 0 ? value : null;
}

const AMOUNT_MENTION =
  /(?<![\p{L}\p{N}°])(\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔⅛⅜⅝⅞])?|[½¼¾⅓⅔⅛⅜⅝⅞])(?:\s*(?:-|–|—|\bto\b)\s*(\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔⅛⅜⅝⅞])?|[½¼¾⅓⅔⅛⅜⅝⅞]))?\s*(kg|kilograms?|g|grams?|mg|ml|millilitres?|milliliters?|l|litres?|liters?|cups?|c|tbsp|tablespoons?|tsp|teaspoons?|fl\.?\s*oz|fluid\s+ounces?|oz|ounces?|lbs?|pounds?|sticks?|pints?|quarts?|gallons?)\b/giu;

const IMPERIAL_UNITS = new Set([
  "cup",
  "tbsp",
  "tsp",
  "fl_oz",
  "oz",
  "lb",
  "stick",
  "pint",
  "quart",
  "gallon",
]);

const BRIDGE_BEFORE =
  /^\s*(?:of\s+|the\s+|fresh\s+|frozen\s+|finely\s+|roughly\s+|chopped\s+|diced\s+|grated\s+|shredded\s+|sliced\s+|melted\s+|unsalted\s+|softened\s+|cubed\s+|large\s+|small\s+|medium\s+|whole\s+)*$/i;
const BRIDGE_AFTER = /^\s*[(\-–,]?\s*(?:about\s+|approx\.?\s+|around\s+)?$/i;

const DESCRIPTOR_BEFORE =
  /\b(?:chopped|diced|sliced|grated|shredded|melted|softened|cubed|finely|roughly|fresh|frozen|cooked|remaining|reserved|extra|warm|cold|hot|whole|large|small|medium|unsalted)$/i;
const ARTICLE_BEFORE = /\b(?:the|some|a|an)$/i;

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const DESCRIPTOR_WORDS = new Set([
  "unsalted",
  "salted",
  "fresh",
  "frozen",
  "dried",
  "ground",
  "chopped",
  "diced",
  "sliced",
  "grated",
  "shredded",
  "whole",
  "large",
  "small",
  "medium",
  "organic",
  "plain",
  "raw",
  "cooked",
  "softened",
  "melted",
  "cold",
  "warm",
  "hot",
  "extra",
  "virgin",
]);

function mentionPattern(ingredient: Ingredient): RegExp | null {
  const name = ingredient.name.replace(/\s+/g, " ").trim();
  if (!name) return null;
  const singular = singularizeName(name);
  const candidates = new Set<string>([name]);
  if (singular && singular !== name) candidates.add(singular);
  const words = name.split(" ");
  if (words.length > 1 && singular) {
    const singularWords = singular.split(" ");
    if (singularWords.length > 1) candidates.add(singularWords.slice(-2).join(" "));
    candidates.add(words[words.length - 1]!);
    candidates.add(singularWords[singularWords.length - 1]!);
    const first = words[0]!;
    if (first.length >= 4 && !DESCRIPTOR_WORDS.has(first.toLowerCase())) candidates.add(first);
  }
  const alternatives = [...candidates]
    .filter((value) => value.length >= 3)
    .sort((a, b) => b.length - a.length)
    .map((value) => escapeRegExp(value).replace(/\s+/g, "\\s+"));
  if (!alternatives.length) return null;
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${alternatives.join("|")})(?![\\p{L}\\p{N}])`, "iu");
}

function isSentenceStop(text: string, index: number): boolean {
  const char = text[index];
  if (char === "\n" || char === "!" || char === "?") return true;
  if (char !== ".") return false;
  return !(/\d/.test(text[index - 1] ?? "") && /\d/.test(text[index + 1] ?? ""));
}

function sentenceBounds(text: string, start: number, end: number): { start: number; end: number } {
  let left = start;
  while (left > 0 && !isSentenceStop(text, left - 1)) left -= 1;
  let right = end;
  while (right < text.length && !isSentenceStop(text, right)) right += 1;
  return { start: left, end: Math.min(text.length, right + 1) };
}

function canonicalAmountUnit(raw: string): string {
  const normalized = raw.toLowerCase().replace(/\./g, "").replace(/\s+/g, " ").trim();
  if (/^(?:fl\s*oz|fluid ounces?)$/.test(normalized)) return "fl_oz";
  if (/^(?:tablespoons?|tbsp)$/.test(normalized)) return "tbsp";
  if (/^(?:teaspoons?|tsp)$/.test(normalized)) return "tsp";
  if (/^(?:cups?|c)$/.test(normalized)) return "cup";
  if (/^(?:ounces?|oz)$/.test(normalized)) return "oz";
  if (/^(?:pounds?|lbs?)$/.test(normalized)) return "lb";
  if (/^(?:sticks?)$/.test(normalized)) return "stick";
  if (/^(?:pints?)$/.test(normalized)) return "pint";
  if (/^(?:quarts?)$/.test(normalized)) return "quart";
  if (/^(?:gallons?)$/.test(normalized)) return "gallon";
  return canonicalizeUnit(normalized) || normalized;
}

function convertStatedAmount(
  ingredient: Ingredient,
  quantity: number,
  quantityMax: number | undefined,
  unit: string,
  prefs: MeasurementPrefs,
  sourceRegion: MeasurementRegion
): PreferredIngredientAmount | null {
  const target = targetUnitForIngredient(ingredient, prefs);
  if (!target) return null;
  const synthetic: Ingredient = {
    ...ingredient,
    quantity,
    unit,
  };
  if (quantityMax !== undefined) synthetic.quantityMax = quantityMax;
  else delete synthetic.quantityMax;
  const converted = convertIngredient(synthetic, target, prefs, { sourceRegion });
  if (
    converted.unit !== target ||
    !Number.isFinite(converted.quantity) ||
    converted.quantity <= 0
  ) {
    return null;
  }
  return formatAmountForUnit(converted.quantity, converted.quantityMax, target);
}

interface AssociatedAmount {
  start: number;
  end: number;
  quantity: number;
  quantityMax?: number;
  unit: string;
}

function amountForMention(
  text: string,
  mentionStart: number,
  mentionEnd: number
): AssociatedAmount | null {
  const bounds = sentenceBounds(text, mentionStart, mentionEnd);
  const sentence = text.slice(bounds.start, bounds.end);
  let best: AssociatedAmount | null = null;
  let bestDistance = Infinity;
  for (const match of sentence.matchAll(AMOUNT_MENTION)) {
    const start = bounds.start + (match.index ?? 0);
    const end = start + match[0].length;
    const quantity = parseAmountToken(match[1]!);
    if (quantity === null) continue;
    const parsedMax = match[2] ? parseAmountToken(match[2]) : null;
    const quantityMax = parsedMax ?? undefined;
    const beforeOrAfter = end <= mentionStart ? "before" : start >= mentionEnd ? "after" : null;
    if (!beforeOrAfter) continue;
    const gap =
      beforeOrAfter === "before" ? text.slice(end, mentionStart) : text.slice(mentionEnd, start);
    let replaceEnd = end;
    if (beforeOrAfter === "before") {
      const parentheticalAmount = /^\s*\([^()]{1,40}\)/u.exec(gap);
      const effectiveGap =
        parentheticalAmount && /(?:\d|[½¼¾⅓⅔⅛⅜⅝⅞])[^)]*[a-z]/iu.test(parentheticalAmount[0])
          ? gap.slice(parentheticalAmount[0].length)
          : gap;
      if (!BRIDGE_BEFORE.test(effectiveGap) || effectiveGap.length > 60) continue;
      if (effectiveGap !== gap) replaceEnd = end + parentheticalAmount![0].length;
    } else if (!BRIDGE_AFTER.test(gap) || gap.length > 20) {
      continue;
    }
    const distance = beforeOrAfter === "before" ? mentionStart - end : start - mentionEnd;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = {
        start,
        end: replaceEnd,
        quantity,
        ...(quantityMax !== undefined ? { quantityMax } : {}),
        unit: match[3]!,
      };
    }
  }
  return best;
}

function wordBefore(text: string, index: number): string {
  const prefix = text.slice(0, index).replace(/\s+$/, "");
  const match = /([\p{L}]+)$/u.exec(prefix);
  return match?.[1] ?? "";
}

const METRIC_MASS_VOLUME = new Set<CanonicalUnit>(["g", "kg", "mg", "ml", "l"]);
const METRIC_QUANTITY_BEFORE =
  /\b\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔])?\s*(?:kg|kilograms?|g|grams?|mg|ml|millilitres?|milliliters?|l|litres?|liters?)\b(?:\s+(?!and\b|then\b|with\b|plus\b|or\b|in\b|into\b|on\b|onto\b|over\b|under\b|for\b|to\b|from\b|of\b|the\b|a\b|an\b|some\b|add\b|mix\b|stir\b|pour\b|cook\b|simmer\b|boil\b|fry\b|saut[eé]\b|serve\b|until\b|at\b|by\b|is\b|are\b)[\p{L}-]+){0,3}\s*$/iu;
const PARTIAL_REFERENCE_BEFORE =
  /\b(?:half(?:\s+of)?|remaining|reserved|rest\s+of|some\s+of|part\s+of|chopped|grated|prepped|prepared|cooked)(?:\s+(?:the|of))*\s*$/i;

/**
 * Make converted step text carry concrete amounts in the user's preferred units:
 * replace imperial amounts when metric is configured and add a missing amount for a
 * referenced ingredient without duplicating one that is already present.
 * `quantifiedRefs` records ingredients already given an amount in an earlier step so
 * partial or prepped references there do not repeat the whole-recipe weight.
 */
export function applyIngredientAmountsToStepText(
  inputText: string,
  ingredientRefs: number[] | undefined,
  ingredients: Ingredient[],
  prefsInput?: Partial<MeasurementPrefs> | null,
  sourceRegion?: MeasurementRegion,
  quantifiedRefs?: Set<number>
): string {
  const prefs = normaliseThermomixPrefs(prefsInput);
  const region = sourceRegion ?? displayRegionFor(prefs);
  const metric = metricAmountsConfigured(prefs);
  let text = inputText;
  if (!text.trim() || !ingredientRefs?.length) return text;
  for (const ref of [...new Set(ingredientRefs)]) {
    const ingredient = ingredients[ref];
    if (!ingredient) continue;
    const pattern = mentionPattern(ingredient);
    if (!pattern) continue;
    const mention = pattern.exec(text);
    if (!mention) continue;
    const mentionStart = mention.index;
    const mentionEnd = mentionStart + mention[0].length;
    const recorded = amountForMention(text, mentionStart, mentionEnd);
    if (recorded) {
      quantifiedRefs?.add(ref);
      const canonical = canonicalizeUnit(canonicalAmountUnit(recorded.unit));
      if (!metric || !canonical || !IMPERIAL_UNITS.has(canonical)) continue;
      const converted = convertStatedAmount(
        ingredient,
        recorded.quantity,
        recorded.quantityMax,
        canonical,
        prefs,
        region
      );
      if (!converted) continue;
      text = text.slice(0, recorded.start) + converted.text + text.slice(recorded.end);
      continue;
    }
    if (!ingredient.quantity || ingredient.quantity <= 0) continue;
    const amount = preferredIngredientAmount(ingredient, prefs, region);
    if (!amount || !METRIC_MASS_VOLUME.has(amount.unit)) continue;
    const prefix = text.slice(0, mentionStart);
    if (METRIC_QUANTITY_BEFORE.test(prefix.slice(-35))) {
      quantifiedRefs?.add(ref);
      continue;
    }
    if (quantifiedRefs?.has(ref) && PARTIAL_REFERENCE_BEFORE.test(prefix.slice(-60))) continue;
    const mentionText = text.slice(mentionStart, mentionEnd);
    const preceding = wordBefore(text, mentionStart);
    if (preceding && ARTICLE_BEFORE.test(preceding)) {
      const before = text
        .slice(0, mentionStart)
        .replace(/(?:^|\s)(?:the|some|a|an)\s*$/i, "")
        .replace(/\s+$/, "");
      text = `${before ? `${before} ` : ""}${amount.text} ${mentionText}${text.slice(mentionEnd)}`;
    } else if (preceding && DESCRIPTOR_BEFORE.test(preceding)) {
      text = `${text.slice(0, mentionEnd)} (${amount.text})${text.slice(mentionEnd)}`;
    } else {
      text = `${text.slice(0, mentionStart)}${amount.text} ${text.slice(mentionStart)}`;
    }
    quantifiedRefs?.add(ref);
  }
  return text;
}
