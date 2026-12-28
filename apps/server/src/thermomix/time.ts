/** Whether a recipe step text states an explicit cooking time. */
export const TIME_IN_STEP =
  /(?<![\p{L}\p{N}])(?:\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔])(?:\s*(?:-|–|to)\s*(?:\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔]))?\s*(?:sec(?:ond)?s?|min(?:ute)?s?|h(?:ou)?rs?|hrs?|s)(?![\p{L}])|\b\d+:\d{2}\b/iu;

export function stepMentionsTime(text: string): boolean {
  return TIME_IN_STEP.test(text);
}

const FRACTIONS: Record<string, number> = {
  "½": 0.5,
  "¼": 0.25,
  "¾": 0.75,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
};

function parseTimeNumber(token: string): number | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const fraction = trimmed.match(/[½¼¾⅓⅔]$/);
  if (fraction) {
    const wholeText = trimmed.slice(0, -1).trim();
    const whole = wholeText ? Number(wholeText.replace(",", ".")) : 0;
    if (!Number.isFinite(whole)) return null;
    return whole + FRACTIONS[fraction[0]!]!;
  }
  const value = Number(trimmed.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

const TIME_MENTION =
  /(\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔])(?:\s*(?:-|–|—|\bto\b)\s*(\d+(?:[.,]\d+)?(?:\s*[½¼¾⅓⅔])?|[½¼¾⅓⅔]))?\s*(sec(?:ond)?s?|min(?:ute)?s?|h(?:ou)?rs?|hrs?|h)(?![\p{L}])/giu;

/** Every explicit duration in a recipe step, in seconds (range endpoints included). */
export function timesInStepSeconds(text: string): number[] {
  const results: number[] = [];
  for (const match of text.matchAll(TIME_MENTION)) {
    const unit = match[3]!.toLowerCase();
    const multiplier = unit.startsWith("h") ? 3600 : unit.startsWith("min") ? 60 : 1;
    for (const token of [match[1], match[2]]) {
      if (!token) continue;
      const value = parseTimeNumber(token);
      if (value !== null && value > 0) results.push(Math.round(value * multiplier));
    }
  }
  return Array.from(new Set(results)).sort((a, b) => a - b);
}

/** Stated duration ranges such as "20 - 30 minutes", plus any separate single durations. */
export function statedTimeRangeSeconds(text: string): {
  lowerSec: number;
  upperSec: number;
  outsideTimes: number[];
} | null {
  let result: { lowerSec: number; upperSec: number; outsideTimes: number[] } | null = null;
  const outsideTimes: number[] = [];
  for (const match of text.matchAll(TIME_MENTION)) {
    const unit = match[3]!.toLowerCase();
    const multiplier = unit.startsWith("h") ? 3600 : unit.startsWith("min") ? 60 : 1;
    const lower = parseTimeNumber(match[1]!);
    const upper = match[2] ? parseTimeNumber(match[2]) : null;
    if (lower === null) continue;
    if (upper !== null && upper > lower) {
      result = {
        lowerSec: Math.round(lower * multiplier),
        upperSec: Math.round(upper * multiplier),
        outsideTimes: [],
      };
    } else {
      outsideTimes.push(Math.round(lower * multiplier));
    }
  }
  if (!result) return null;
  result.outsideTimes = outsideTimes;
  return result;
}

/** Whether any duration mentioned in the text matches the given seconds value. */
export function textMentionsTimeNear(text: string, seconds: number): boolean {
  return timesInStepSeconds(text).some((value) => {
    const tolerance = Math.max(5, seconds * 0.03);
    return Math.abs(value - seconds) <= tolerance;
  });
}

const MIXING_VERB =
  /\b(?:mix|mixing|stir|stirring|combine|combining|beat|beating|whisk|whisking|whip|whipping|fold|folding|pulse|toss|incorporate|blend|blending|process|blitz|emulsif(?:y|ying))\b/i;
const RESTING_CONTEXT =
  /\b(?:wait|waiting|rest(?:ing)?\s+(?:for|until|the\s+dough|\d)|rest\s+the\s+\w+\s+(?:for|until|\d)|stand(?:ing)?\s+(?:for|until|\d)|stand\s+the\s+\w+\s+(?:for|until|\d)|soak|soaking|rise|rising|prove|proving|proof|chill|chilling|refrigerat\w*|cool|cooling|freeze|freezing|marinat\w*|set\s+aside|leave|to\s+(?:rest|stand|cool|chill|freeze|wait))\b/i;
const EGG_OR_CREAM_EMULSION =
  /\b(?:eggs?|egg\s*yolks?|yolks?|egg\s*whites?|eggwhites?|meringue|cream|cr[eè]me\s+anglaise|custard|hollandaise|mayonnaise|mayo|emulsion|emulsif(?:y|ying|ied))\b/i;
const CAKE_OR_BATTER_CONTEXT =
  /\b(?:cake|batter|muffin|cupcake|pancake|brownie|bread|dough|pastry|biscuit|cookie|flour|cocoa(?:\s+powder)?|stand\s+mixer|electric\s+mixer|hand\s+mixer|handheld\s+mixer|wooden\s+spoon)\b/i;

/**
 * The stated mixing duration in seconds, ignoring waiting/resting times such as
 * "dissolve the yeast and wait 10 minutes". Returns null when no mixing time is stated.
 */
const MELT_CONTEXT =
  /\b(?:melt(?:s|ed|ing)?|microwave|chocolate|heat(?:ing)?|cook(?:ing)?|bursts?)\b/i;
const NOT_A_MELT_DURATION =
  /\b(?:refrigerat\w*|chill\w*|cool\w*|freez\w*|rest\w*|stand\w*|wait\w*|soak\w*)\b/i;

/**
 * The stated time for melting chocolate, in seconds. Multiplies burst counts
 * such as "4 x 30 sec" or "3 bursts of 20 seconds", and ignores cooling,
 * chilling and "stirring every 30 seconds" intervals. Null when no melting
 * duration is stated.
 */
export function chocolateMeltTimeSeconds(text: string): number | null {
  for (const pattern of [
    /(\d{1,2})\s*(?:x|×|\*)\s*(\d+(?:\.\d+)?)\s*(sec(?:ond)?s?|mins?|minutes?)\b/iu,
    /(\d{1,2})\s+bursts?\s+(?:of\s+)?(\d+(?:\.\d+)?)\s*(sec(?:ond)?s?|mins?|minutes?)\b/iu,
  ]) {
    const match = pattern.exec(text);
    if (!match) continue;
    const count = Number(match[1]);
    const per = parseTimeNumber(match[2]!);
    if (per === null) continue;
    const multiplier = match[3]!.toLowerCase().startsWith("m") ? 60 : 1;
    const total = Math.round(count * per * multiplier);
    if (total > 0) return total;
  }
  let result: number | null = null;
  for (const match of text.matchAll(TIME_MENTION)) {
    const start = match.index ?? 0;
    const before = text.slice(Math.max(0, start - 60), start);
    const after = text.slice(start + match[0].length, start + match[0].length + 25);
    if (/\b(?:every|each)\s*$/i.test(before.trimEnd())) continue;
    if (/\b(?:bursts?\s+of|each|every)\s*$/i.test(before.trimEnd())) continue;
    if (/^\s*bursts?\b/i.test(after)) continue;
    if (NOT_A_MELT_DURATION.test(before)) continue;
    if (!MELT_CONTEXT.test(before) && !/\bmelted\b/i.test(after)) continue;
    const unit = match[3]!.toLowerCase();
    const multiplier = unit.startsWith("h") ? 3600 : unit.startsWith("m") ? 60 : 1;
    for (const token of [match[1], match[2]]) {
      if (!token) continue;
      const value = parseTimeNumber(token);
      if (value !== null && value > 0) {
        result = Math.max(result ?? 0, Math.round(value * multiplier));
      }
    }
  }
  return result;
}

/**
 * The stated whisking time in seconds for eggs, yolks, cream or an emulsion.
 * Cake/batter mixes (including stand or electric mixer batter times) and
 * resting, waiting, standing or "set aside" times never count as mixing times.
 */
export function emulsionWhiskTimeSeconds(text: string): number | null {
  if (CAKE_OR_BATTER_CONTEXT.test(text)) return null;
  if (!EGG_OR_CREAM_EMULSION.test(text)) return null;
  let result: number | null = null;
  for (const match of text.matchAll(TIME_MENTION)) {
    const start = match.index ?? 0;
    const before = text.slice(Math.max(0, start - 45), start);
    const after = text.slice(start + match[0].length, start + match[0].length + 25);
    if (RESTING_CONTEXT.test(before) || RESTING_CONTEXT.test(after)) continue;
    if (!MIXING_VERB.test(before) && !MIXING_VERB.test(after)) continue;
    const unit = match[3]!.toLowerCase();
    const multiplier = unit.startsWith("h") ? 3600 : unit.startsWith("min") ? 60 : 1;
    const values = [match[1], match[2]]
      .filter((token): token is string => Boolean(token))
      .map(parseTimeNumber)
      .filter((value): value is number => value !== null && value > 0)
      .map((value) => Math.round(value * multiplier));
    if (values.length) result = Math.max(...values);
  }
  return result;
}
