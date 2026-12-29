import type { CanonicalUnit, Ingredient, MeasurementPrefs } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import {
  CONVERTIBLE_UNITS,
  UNIT_ALIAS_GROUPS,
  canonicalizeUnit,
  convertIngredient,
  preferredUnitFor,
} from "@ladlelink/units";
import { UNICODE_FRACTION_VALUES } from "./unicode-fractions";

const CONVERTIBLE_SET = new Set<string>(CONVERTIBLE_UNITS);
const UNICODE_FRACTIONS = "½¼¾⅓⅔⅛⅜⅝⅞";
const FRACTION_CHARS = `[${UNICODE_FRACTIONS}]`;

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function aliasPattern(alias: string): string {
  return alias.split(/[_-]+/).map(escapeRegex).join("[\\s-]+");
}

const UNIT_PATTERN = (() => {
  const patterns = new Map<string, number>();
  for (const unit of CONVERTIBLE_UNITS) {
    const aliases = new Set<string>([unit, ...(UNIT_ALIAS_GROUPS[unit] ?? [])]);
    for (const alias of aliases) {
      // Single-letter "c" / "t" are too easy to mistake for temperatures or words.
      if (alias.length === 1 && alias !== "g" && alias !== "l") continue;
      patterns.set(aliasPattern(alias), alias.length);
    }
  }
  return [...patterns.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([pattern]) => pattern)
    .join("|");
})();

const NUMBER_PATTERNS = [
  `[0-9]+\\s*${FRACTION_CHARS}`,
  FRACTION_CHARS,
  "[0-9]+\\s+[0-9]+\\s*/\\s*[0-9]+",
  "[0-9]+\\s*/\\s*[0-9]+",
  "[0-9]{1,3}(?:,[0-9]{3})+(?:\\.[0-9]+)?",
  "[0-9]+\\.[0-9]+",
  "[0-9]+,[0-9]{1,2}(?![0-9])",
  "[0-9]+",
];
const NUMBER_PATTERN = `(?:${NUMBER_PATTERNS.join("|")})`;
const RANGE_SEPARATOR = "(?:\\s*(?:–|—|-)\\s*|\\s+(?:to|or)\\s+)";

const MEASUREMENT_RE = new RegExp(
  `(?<![\\p{L}\\d.,])(?<amount1>${NUMBER_PATTERN})(?:(?<rangeSep>${RANGE_SEPARATOR})(?<amount2>${NUMBER_PATTERN}))?\\s*(?<unit>${UNIT_PATTERN})(?![\\p{L}])`,
  "giu"
);

export interface StepMeasurement {
  /** Character offsets in the original step text (start of amount to end of unit). */
  start: number;
  end: number;
  /** Amount as written, preserving fractions and range dashes ("½", "1 1/2", "1–2"). */
  rawAmount: string;
  quantity: number;
  quantityMax?: number;
  /** Canonical mass/volume unit written in the step. */
  unit: CanonicalUnit;
  /** Ingredient phrase after the amount ("butter", "plain flour"); empty when absent. */
  target: string;
}

function parseStepNumber(raw: string): number | null {
  const text = raw.trim();
  if (!text) return null;

  const unicode = text.match(/^(?:(\d+)\s*)?([½¼¾⅓⅔⅛⅜⅝⅞])$/);
  if (unicode) {
    const fraction = UNICODE_FRACTION_VALUES[unicode[2]!];
    if (fraction == null) return null;
    return (unicode[1] ? Number(unicode[1]) : 0) + fraction;
  }

  const fraction = text.match(/^(\d+)?\s*(\d+)\s*\/\s*(\d+)$/);
  if (fraction) {
    const denominator = Number(fraction[3]);
    if (!denominator) return null;
    return (fraction[1] ? Number(fraction[1]) : 0) + Number(fraction[2]) / denominator;
  }

  if (/^\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(text)) {
    return Number(text.replace(/,/g, ""));
  }
  if (/^\d+,\d{1,2}$/.test(text)) {
    return Number(text.replace(",", "."));
  }
  if (/^\d+(?:\.\d+)?$/.test(text)) {
    return Number(text);
  }
  return null;
}

const TARGET_STOP_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "by",
  "for",
  "from",
  "in",
  "into",
  "of",
  "on",
  "onto",
  "or",
  "over",
  "plus",
  "the",
  "then",
  "to",
  "under",
  "until",
  "with",
  "without",
  "about",
  "approx",
  "approximately",
  "some",
  "reserving",
  "reserve",
  "set",
  "stir",
  "mix",
  "cook",
  "simmer",
  "boil",
  "bake",
  "fry",
  "sauté",
  "saute",
  "pour",
  "add",
  "transfer",
  "remove",
  "season",
  "taste",
  "serve",
  "while",
]);

function extractTarget(text: string, from: number): string {
  let rest = text.slice(from).replace(/^[\s]+/, "");
  // Skip a parenthetical alternate measure: "200 g (1 cup) flour".
  while (rest.startsWith("(")) {
    const close = rest.indexOf(")");
    if (close < 0) break;
    rest = rest.slice(close + 1).replace(/^\s+/, "");
  }
  const boundary = rest.search(/[,.;:!?()[\]\n]/);
  if (boundary >= 0) rest = rest.slice(0, boundary);
  const words = rest.split(/\s+/).filter(Boolean);
  while (words.length && TARGET_STOP_WORDS.has(words[0]!.toLowerCase().replace(/[^a-z]/g, ""))) {
    words.shift();
  }
  const kept: string[] = [];
  for (const word of words) {
    const cleaned = word.toLowerCase().replace(/^["'“”‘’]+|["'“”‘’]+$/g, "");
    if (TARGET_STOP_WORDS.has(cleaned)) break;
    if (/^\d/.test(cleaned)) break;
    kept.push(word.replace(/^["'“”‘’]+|["'“”‘’]+$/g, ""));
    if (kept.length >= 5) break;
  }
  return kept.join(" ").trim();
}

/** Find mass/volume measures in step text; times, temperatures and bare counts are ignored. */
export function parseStepMeasurements(text: string): StepMeasurement[] {
  const measurements: StepMeasurement[] = [];
  if (!text) return measurements;
  const pattern = new RegExp(MEASUREMENT_RE.source, MEASUREMENT_RE.flags);
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text)) !== null) {
    const groups = match.groups ?? {};
    const amount1 = groups.amount1 ?? "";
    const quantity = parseStepNumber(amount1);
    if (quantity == null) continue;
    const rawUnit = groups.unit ?? "";
    const unit = canonicalizeUnit(rawUnit);
    if (!CONVERTIBLE_SET.has(unit)) continue;

    const start = match.index;
    const end = start + match[0].length;
    const unitStart = end - rawUnit.length;
    const amount2 = groups.amount2;
    let quantityMax: number | undefined;
    if (amount2) {
      const max = parseStepNumber(amount2);
      if (max != null) {
        quantityMax = Math.max(quantity, max);
        measurements.push({
          start,
          end,
          rawAmount: text.slice(start, unitStart).trimEnd(),
          quantity: Math.min(quantity, max),
          quantityMax,
          unit: unit as CanonicalUnit,
          target: extractTarget(text, end),
        });
        continue;
      }
    }
    measurements.push({
      start,
      end,
      rawAmount: text.slice(start, unitStart).trimEnd(),
      quantity,
      unit: unit as CanonicalUnit,
      target: extractTarget(text, end),
    });
  }
  return measurements;
}

const GENERIC_NAME_TOKENS = new Set([
  "fresh",
  "ground",
  "dried",
  "large",
  "small",
  "medium",
  "whole",
  "raw",
  "cooked",
  "chopped",
  "sliced",
  "diced",
  "grated",
  "minced",
  "shredded",
  "peeled",
  "optional",
  "finely",
  "roughly",
  "softened",
  "melted",
  "unsalted",
  "salted",
  "extra",
  "virgin",
  "plain",
  "light",
  "dark",
  "brown",
  "white",
  "the",
  "of",
  "and",
  "or",
]);

function normaliseName(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();
}

function nameTokens(text: string): string[] {
  return (normaliseName(text).match(/[a-z]+/g) ?? []).map((token) => {
    if (token.length > 4 && token.endsWith("ies")) return `${token.slice(0, -3)}y`;
    if (
      token.length > 4 &&
      (token.endsWith("oes") ||
        token.endsWith("shes") ||
        token.endsWith("ches") ||
        token.endsWith("xes") ||
        token.endsWith("sses"))
    ) {
      return token.slice(0, -2);
    }
    if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
      return token.slice(0, -1);
    }
    return token;
  });
}

function significantTokens(text: string): string[] {
  const all = nameTokens(text);
  const distinctive = all.filter((token) => token.length >= 3 && !GENERIC_NAME_TOKENS.has(token));
  return [...new Set(distinctive.length ? distinctive : all)];
}

export interface MatchedStepIngredient {
  index: number;
  ingredient: Ingredient;
}

/** Ingredients in the recipe most likely named by a measurement's trailing phrase. */
export function matchStepMeasurementIngredient(
  target: string,
  ingredients: Ingredient[]
): MatchedStepIngredient | null {
  const targetTokens = significantTokens(target);
  if (!targetTokens.length) return null;
  const targetName = normaliseName(target);
  let best: { index: number; ingredient: Ingredient; score: number } | null = null;
  for (let index = 0; index < ingredients.length; index += 1) {
    const ingredient = ingredients[index]!;
    const ingredientName = normaliseName(ingredient.name);
    if (!ingredientName) continue;
    const ingredientTokens = new Set(significantTokens(ingredient.name));
    let shared = 0;
    for (const token of targetTokens) if (ingredientTokens.has(token)) shared += 1;
    if (shared === 0) continue;
    const extra = significantTokens(ingredient.name).length;
    const score =
      shared * 10 +
      (ingredientName === targetName ? 5 : 0) +
      (targetName.includes(ingredientName) ? 2 : 0) -
      Math.abs(extra - targetTokens.length) * 0.1;
    if (!best || score > best.score) best = { index, ingredient, score };
  }
  return best ? { index: best.index, ingredient: best.ingredient } : null;
}

export interface StepMeasurementDisplayOptions {
  prefs?: MeasurementPrefs;
  scaleFactor?: number;
  overrideUnit?: string;
  ingredients?: Ingredient[];
}

export interface StepMeasurementDisplay {
  measurement: StepMeasurement;
  /** Display amount after scaling and conversion. */
  displayQuantity: string;
  /** Canonical unit shown in the dropdown (falls back to the written unit if conversion fails). */
  unit: CanonicalUnit;
  /** Displayed quantity (range max when present) for plural unit labels. */
  quantity: number;
  /** Ingredient phrase/name for the accessible label ("Unit for butter"). */
  label: string;
  ingredientIndex?: number;
  needsConversionInfo: boolean;
}

/**
 * Scale a parsed step amount to the selected servings and express it in the Settings default
 * unit (or the user's chosen unit), using the ingredient's density/conversion data.
 */
export function formatStepMeasurement(
  measurement: StepMeasurement,
  options: StepMeasurementDisplayOptions = {}
): StepMeasurementDisplay {
  const rawPrefs = options.prefs ?? DEFAULT_MEASUREMENT_PREFS;
  const wetUnit = canonicalizeUnit(rawPrefs.wetPreferredUnit);
  const prefs = {
    ...rawPrefs,
    dryPreferredUnit:
      canonicalizeUnit(rawPrefs.dryPreferredUnit) === "none"
        ? ("g" as const)
        : rawPrefs.dryPreferredUnit,
    wetPreferredUnit:
      wetUnit === "g" || wetUnit === "none" ? ("ml" as const) : rawPrefs.wetPreferredUnit,
  };
  const factor =
    Number.isFinite(options.scaleFactor) && (options.scaleFactor ?? 0) > 0
      ? (options.scaleFactor as number)
      : 1;
  const matched = options.ingredients?.length
    ? matchStepMeasurementIngredient(measurement.target, options.ingredients)
    : null;
  const base: Ingredient = {
    ...(matched?.ingredient ?? {}),
    name: matched?.ingredient.name || measurement.target || "ingredient",
    quantity: measurement.quantity * factor,
    unit: measurement.unit,
  };
  delete base.quantityMax;
  delete base.size;
  delete base.combinedFrom;
  delete base.combinedParts;
  if (measurement.quantityMax != null) base.quantityMax = measurement.quantityMax * factor;

  const targetUnit = options.overrideUnit
    ? canonicalizeUnit(options.overrideUnit)
    : preferredUnitFor(base, prefs);
  const converted = convertIngredient(base, targetUnit, prefs);
  const unchangedUnit = converted.unit === measurement.unit;
  const displayQuantity =
    unchangedUnit &&
    factor === 1 &&
    converted.quantity === measurement.quantity &&
    converted.quantityMax === measurement.quantityMax
      ? measurement.rawAmount
      : converted.displayQuantity;
  return {
    measurement,
    displayQuantity,
    unit: converted.unit,
    quantity: converted.quantityMax ?? converted.quantity,
    label: matched?.ingredient.name || measurement.target || "amount",
    ingredientIndex: matched?.index,
    needsConversionInfo: Boolean(converted.needsDensity || converted.needsWeight),
  };
}
