import type { ThermomixStepSetting } from "@ladlelink/types";
import { thermomixSourceStepIndexes } from "@ladlelink/types";

/** Converted step text, falling back to mapped recipe steps on legacy 1:1 conversions. */
export function readabilityStepText(
  step: Pick<ThermomixStepSetting, "stepIndex" | "sourceStepIndexes" | "text">,
  recipeSteps: string[] = []
): string {
  const converted = typeof step.text === "string" ? step.text.trim() : "";
  if (converted) return converted;
  return thermomixSourceStepIndexes(step)
    .map((index) => recipeSteps[index] ?? "")
    .filter(Boolean)
    .join(" ");
}

function normaliseText(text: string): string {
  return text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

function normaliseToken(raw: string): string {
  let token = raw;
  if (token.length > 4 && token.endsWith("ies")) token = `${token.slice(0, -3)}y`;
  else if (
    token.length > 4 &&
    (token.endsWith("oes") ||
      token.endsWith("shes") ||
      token.endsWith("ches") ||
      token.endsWith("xes") ||
      token.endsWith("sses"))
  ) {
    token = token.slice(0, -2);
  } else if (
    token.length > 3 &&
    token.endsWith("s") &&
    !token.endsWith("ss") &&
    !token.endsWith("us")
  ) {
    token = token.slice(0, -1);
  }
  return token;
}

function tokens(text: string): string[] {
  return (normaliseText(text).match(/[a-z]+/g) ?? []).map(normaliseToken);
}

const STOP_WORDS = new Set([
  "a",
  "an",
  "the",
  "and",
  "or",
  "of",
  "to",
  "in",
  "into",
  "onto",
  "on",
  "over",
  "under",
  "with",
  "without",
  "for",
  "then",
  "until",
  "from",
  "at",
  "as",
  "by",
  "is",
  "are",
  "be",
  "been",
  "being",
  "it",
  "its",
  "this",
  "that",
  "these",
  "those",
  "some",
  "any",
  "all",
  "each",
  "other",
  "remaining",
  "rest",
  "half",
  "quarter",
  "more",
  "about",
  "approx",
  "approximately",
  "than",
  "if",
  "when",
  "while",
  "after",
  "before",
  "again",
  "just",
  "also",
  "very",
  "well",
  "once",
  "twice",
  "cup",
  "cups",
  "tbsp",
  "tablespoon",
  "tablespoons",
  "tsp",
  "teaspoon",
  "teaspoons",
  "g",
  "kg",
  "ml",
  "l",
  "litre",
  "litres",
  "liter",
  "liters",
  "oz",
  "lb",
  "lbs",
  "pinch",
  "pinches",
  "clove",
  "cloves",
  "can",
  "cans",
  "tin",
  "tins",
  "pack",
  "packet",
  "packets",
  "bunch",
  "sprig",
  "sprigs",
  "slice",
  "slices",
  "piece",
  "pieces",
  "add",
  "adds",
  "added",
  "adding",
  "put",
  "place",
  "mix",
  "stir",
  "stirring",
  "combine",
  "fold",
  "pour",
  "transfer",
  "transferred",
  "transfers",
  "reserve",
  "reserves",
  "reserved",
  "set",
  "aside",
  "bowl",
  "plate",
  "dish",
  "container",
  "jug",
  "chop",
  "chops",
  "chopped",
  "chopping",
  "finely",
  "thinly",
  "roughly",
  "dice",
  "diced",
  "sliced",
  "mince",
  "minced",
  "grate",
  "grated",
  "shred",
  "shredded",
  "peel",
  "peeled",
  "cut",
  "cuts",
  "crush",
  "crushed",
  "melt",
  "melted",
  "toss",
  "whisk",
  "beat",
  "blend",
  "simmer",
  "boil",
  "cook",
  "bake",
  "roast",
  "grill",
  "fry",
  "saute",
  "heat",
  "warm",
  "cool",
  "chill",
  "refrigerate",
  "freeze",
  "rest",
  "stand",
  "wait",
  "soak",
  "marinate",
  "prove",
  "rise",
  "serve",
  "garnish",
  "season",
  "taste",
  "optional",
]);

function significantTokens(text: string): Set<string> {
  return new Set(tokens(text).filter((token) => token.length >= 3 && !STOP_WORDS.has(token)));
}

export interface ThermomixSetAsideLink {
  fromIndex: number;
  toIndex: number;
  fromStep: number;
  toStep: number;
  item?: string;
}

export interface ThermomixStepLinkCues {
  /** 1-based display step numbers that need this step's set-aside item. */
  neededIn: number[];
  /** 1-based display step numbers whose set-aside item this step uses. */
  fromSteps: number[];
}

const SET_ASIDE_RE =
  /\b(?:set\s+aside|reserve[ds]?|transfer(?:red)?\s+to\s+a\s+(?:bowl|plate|dish|container|jug))\b/i;
const BACK_REFERENCE_RE = /\b(?:reserved|prepped)\b/i;

export function isSetAsideStep(
  step: Pick<ThermomixStepSetting, "stepIndex" | "sourceStepIndexes" | "text" | "reordered">,
  recipeSteps: string[] = []
): boolean {
  if (step.reordered === true) return true;
  return SET_ASIDE_RE.test(readabilityStepText(step, recipeSteps));
}

type ReadabilityStep = Pick<
  ThermomixStepSetting,
  "stepIndex" | "sourceStepIndexes" | "text" | "reordered" | "techniqueId"
>;

const MANUAL_READABILITY_TECHNIQUES = new Set<string | null>([null, "manual_offmachine"]);
const EXCLUDED_SAME_BOWL_TECHNIQUES = new Set([
  "steam_varoma",
  "steam_basket",
  "cook_rice_basket",
  "kettle",
]);
const READABILITY_PREP_TECHNIQUE = /^(?:chop|dice|mince|slice|grate)/i;
const READABILITY_PREP_TEXT =
  /\b(?:chop|chopped|dice|diced|mince|minced|slice|sliced|grate|grated)\b/i;
const INTERMEDIATE_BOWL_USE =
  /\b(?:bowl|transfer(?:red)?|empty|emptied|rinse[ds]?|wash(?:ed)?|set\s+(?:(?:them|it)\s+)?aside|reserve[ds]?|garnish|serv(?:e|ing)|plating|marinat\w*|chill\w*|cool\w*|refrigerat\w*|freez\w*)\b/i;

function isManualReadabilityStep(step: ReadabilityStep): boolean {
  return (
    "techniqueId" in step &&
    (MANUAL_READABILITY_TECHNIQUES.has(step.techniqueId) ||
      MANUAL_READABILITY_TECHNIQUES.has(String(step.techniqueId)))
  );
}

/** True for a chopped/prepared set-aside step that the next bowl step uses straight away. */
function isSameBowlImmediateUse(
  steps: ReadabilityStep[],
  texts: string[],
  fromIndex: number,
  toIndex: number
): boolean {
  const source = steps[fromIndex]!;
  const sourceTech = String(source.techniqueId ?? "");
  const isPrep =
    source.reordered === true ||
    READABILITY_PREP_TECHNIQUE.test(sourceTech) ||
    READABILITY_PREP_TEXT.test(texts[fromIndex]!);
  if (!isPrep) return false;
  let nextBowlIndex = -1;
  for (let index = fromIndex + 1; index < steps.length; index += 1) {
    const candidate = steps[index]!;
    if (isManualReadabilityStep(candidate)) {
      if (INTERMEDIATE_BOWL_USE.test(texts[index]!)) return false;
      continue;
    }
    nextBowlIndex = index;
    break;
  }
  if (nextBowlIndex !== toIndex) return false;
  const target = steps[toIndex]!;
  const targetTech = String(target.techniqueId ?? "");
  if (EXCLUDED_SAME_BOWL_TECHNIQUES.has(targetTech)) return false;
  if (/\b(?:varoma|simmering\s+basket|steamer)\b/i.test(texts[toIndex]!)) return false;
  return true;
}

export function computeSetAsideLinks(
  steps: ReadabilityStep[],
  recipeSteps: string[] = []
): ThermomixSetAsideLink[] {
  const texts = steps.map((step) => readabilityStepText(step, recipeSteps));
  const setAside = steps.map((step) => isSetAsideStep(step, recipeSteps));
  const stepTokens = texts.map((text) => significantTokens(text));
  const links: ThermomixSetAsideLink[] = [];
  for (let toIndex = 1; toIndex < steps.length; toIndex += 1) {
    const laterTokens = stepTokens[toIndex]!;
    let matched = false;
    for (let fromIndex = 0; fromIndex < toIndex; fromIndex += 1) {
      if (!setAside[fromIndex]) continue;
      if (isSameBowlImmediateUse(steps, texts, fromIndex, toIndex)) continue;
      const earlierTokens = stepTokens[fromIndex]!;
      const shared = [...earlierTokens].find(
        (token) => token.length >= 3 && laterTokens.has(token) && !STOP_WORDS.has(token)
      );
      if (!shared) continue;
      links.push({
        fromIndex,
        toIndex,
        fromStep: fromIndex + 1,
        toStep: toIndex + 1,
        item: shared,
      });
      matched = true;
    }
    if (!matched && BACK_REFERENCE_RE.test(texts[toIndex]!)) {
      for (let fromIndex = toIndex - 1; fromIndex >= 0; fromIndex -= 1) {
        if (!setAside[fromIndex]) continue;
        if (isSameBowlImmediateUse(steps, texts, fromIndex, toIndex)) continue;
        links.push({
          fromIndex,
          toIndex,
          fromStep: fromIndex + 1,
          toStep: toIndex + 1,
        });
        break;
      }
    }
  }
  return links;
}

export function setAsideCuesByStep(
  links: ThermomixSetAsideLink[],
  stepCount: number
): ThermomixStepLinkCues[] {
  const cues: ThermomixStepLinkCues[] = Array.from({ length: Math.max(0, stepCount) }, () => ({
    neededIn: [],
    fromSteps: [],
  }));
  for (const link of links) {
    cues[link.fromIndex]?.neededIn.push(link.toStep);
    cues[link.toIndex]?.fromSteps.push(link.fromStep);
  }
  return cues;
}

const PASSIVE_STEP_RE =
  /\b(?:bake|baked|baking|roast|roasted|roasting|grill|grilled|grilling|oven|chill|chilled|chilling|refrigerate|refrigerated|refrigerating|freeze|frozen|freezing|rest|rested|resting|stand|standing|cool|cooled|cooling|overnight|marinate|marinated|marinating|prove|proving|rise|rising|soak|soaked|soaking|wait|waiting|set aside|serve|serving|garnish|garnished|garnishing|to taste|season)\b/i;

function averageRange(match: RegExpMatchArray): number {
  const first = Number(match[1]);
  const second = match[2] !== undefined ? Number(match[2]) : first;
  return (first + second) / 2;
}

function parseStatedSeconds(text: string): number | null {
  const normal = normaliseText(text);
  let total = 0;
  let found = false;
  const hourMatch = normal.match(
    /(\d+(?:\.\d+)?)\s*(?:(?:to|-|–)\s*(\d+(?:\.\d+)?)\s*)?(?:hours?|hrs?)\b/
  );
  if (hourMatch) {
    total += averageRange(hourMatch) * 3600;
    found = true;
  }
  const minuteMatch = normal.match(
    /(\d+(?:\.\d+)?)\s*(?:(?:to|-|–)\s*(\d+(?:\.\d+)?)\s*)?(?:minutes?|mins?)\b/
  );
  if (minuteMatch) {
    total += averageRange(minuteMatch) * 60;
    found = true;
  }
  const secondMatch = normal.match(
    /(\d+(?:\.\d+)?)\s*(?:(?:to|-|–)\s*(\d+(?:\.\d+)?)\s*)?(?:seconds?|secs?)\b/
  );
  if (secondMatch) {
    total += averageRange(secondMatch);
    found = true;
  }
  return found ? Math.round(total) : null;
}

export function formatThermomixSummaryTime(timeSec: number): string {
  const total = Math.max(0, Math.round(timeSec));
  if (total === 0) return "0 min";
  if (total < 60) return `${total} sec`;
  return `${Math.max(1, Math.round(total / 60))} min`;
}

export interface ThermomixTimeSummary {
  machineSec: number;
  handsOnSec: number;
  machineLabel: string;
  handsOnLabel: string;
  text: string;
}

/** Machine time = active machine step timers; hands-on = estimated active prep/manual time. */
export function computeThermomixTimeSummary(
  steps: Array<
    Pick<
      ThermomixStepSetting,
      "stepIndex" | "sourceStepIndexes" | "text" | "techniqueId" | "timeSec"
    >
  >,
  recipeSteps: string[] = []
): ThermomixTimeSummary {
  let machineSec = 0;
  let handsOnSec = 0;
  for (const step of steps) {
    const isMachine =
      step.techniqueId !== "manual_offmachine" && typeof step.techniqueId === "string";
    if (
      step.techniqueId !== "manual_offmachine" &&
      typeof step.timeSec === "number" &&
      Number.isFinite(step.timeSec) &&
      step.timeSec > 0
    ) {
      machineSec += step.timeSec;
    }
    if (isMachine) {
      handsOnSec += 30;
      continue;
    }
    const text = readabilityStepText(step, recipeSteps);
    if (!text.trim()) {
      handsOnSec += 60;
      continue;
    }
    if (PASSIVE_STEP_RE.test(text)) {
      handsOnSec += 60;
      continue;
    }
    const stated = parseStatedSeconds(text);
    if (stated !== null && stated > 0) {
      handsOnSec += Math.min(stated, 1800);
      continue;
    }
    handsOnSec += 120;
  }
  const machineLabel = formatThermomixSummaryTime(machineSec);
  const handsOnLabel = `~${formatThermomixSummaryTime(handsOnSec)}`;
  return {
    machineSec,
    handsOnSec,
    machineLabel,
    handsOnLabel,
    text: `Machine: ${machineLabel} · Hands-on: ${handsOnLabel}`,
  };
}

export function remainingMachineTimeSeconds(
  steps: Array<Pick<ThermomixStepSetting, "techniqueId" | "timeSec">>,
  currentIndex: number
): number {
  const start = Math.max(0, currentIndex);
  let total = 0;
  for (let index = start; index < steps.length; index += 1) {
    const step = steps[index]!;
    if (
      step.techniqueId !== "manual_offmachine" &&
      typeof step.timeSec === "number" &&
      Number.isFinite(step.timeSec) &&
      step.timeSec > 0
    ) {
      total += step.timeSec;
    }
  }
  return total;
}

export function formatRemainingMachineTime(timeSec: number): string {
  const total = Math.max(0, Math.round(timeSec));
  if (total === 0) return "0 min";
  if (total < 60) return `${total} sec`;
  const minutes = Math.floor(total / 60);
  const seconds = total % 60;
  return seconds ? `${minutes} min ${seconds} sec` : `${minutes} min`;
}

const INGREDIENT_GENERIC_TOKENS = new Set([
  "fresh",
  "ground",
  "dried",
  "large",
  "small",
  "medium",
  "whole",
  "raw",
  "cooked",
  "soft",
  "cold",
  "warm",
  "hot",
  "extra",
  "virgin",
  "plain",
  "unsalted",
  "salted",
  "light",
  "dark",
  "brown",
  "white",
  "red",
  "green",
  "black",
  "chopped",
  "sliced",
  "diced",
  "grated",
  "minced",
  "shredded",
  "peeled",
  "optional",
]);

function ingredientTokens(name: string): string[] {
  const all = tokens(name).filter((token) => token.length >= 3 && !STOP_WORDS.has(token));
  const distinctive = all.filter((token) => !INGREDIENT_GENERIC_TOKENS.has(token));
  return distinctive.length ? distinctive : all;
}

/** Recipe ingredient indexes referenced by a converted step (text match + AI ingredientRefs). */
export function extractStepIngredientIndexes(
  stepText: string,
  ingredients: Array<{ name: string }>,
  ingredientRefs: number[] = []
): number[] {
  const stepTokens = new Set(tokens(stepText));
  const matched = new Set<number>();
  for (const ref of ingredientRefs) {
    if (Number.isInteger(ref) && ref >= 0 && ref < ingredients.length) matched.add(ref);
  }
  ingredients.forEach((ingredient, index) => {
    const words = ingredientTokens(ingredient.name);
    if (words.some((word) => stepTokens.has(word))) matched.add(index);
  });
  return [...matched].sort((a, b) => a - b);
}

export type ThermomixAccessoryKind =
  "butterfly" | "simmering_basket" | "varoma" | "spatula" | "dough_blade";
export type ThermomixAccessoryBadgeKind =
  "butterfly" | "simmering_basket" | "varoma" | "spatula" | "remove_butterfly";
export type ThermomixApprovedAccessoryKind =
  "butterfly" | "simmering_basket" | "varoma" | "spatula" | "remove_butterfly" | "dough_blade";

export const THERMOMIX_ACCESSORY_LABELS: Record<ThermomixAccessoryBadgeKind, string> = {
  butterfly: "Butterfly whisk",
  simmering_basket: "Simmering basket",
  varoma: "Varoma",
  spatula: "Spatula",
  remove_butterfly: "Remove butterfly whisk",
};

export const THERMOMIX_TEXT_ACCESSORY_LABELS: Record<"dough_blade", string> = {
  dough_blade: "Dough blade",
};

export function thermomixAccessoryLabel(accessory: ThermomixAccessoryKind): string {
  return accessory === "dough_blade"
    ? THERMOMIX_TEXT_ACCESSORY_LABELS[accessory]
    : THERMOMIX_ACCESSORY_LABELS[accessory];
}

export function usesButterflyWhisk(
  step: Pick<
    ThermomixStepSetting,
    "stepIndex" | "sourceStepIndexes" | "text" | "accessory" | "subSteps"
  >,
  recipeSteps: string[] = []
): boolean {
  const text = [
    readabilityStepText(step, recipeSteps),
    ...(step.subSteps ?? []).map((subStep) => subStep.text ?? ""),
  ].join(" ");
  const accessories = [
    step.accessory,
    ...(step.subSteps ?? []).map((subStep) => subStep.accessory),
  ].filter((value): value is string => typeof value === "string");
  return (
    accessories.some((value) => value === "butterfly" || value === "butterfly_whisk") ||
    /\bbutterfly(?:\s+whisk)?\b/i.test(text)
  );
}

function stepUsesVaroma(
  step: Pick<
    ThermomixStepSetting,
    | "stepIndex"
    | "sourceStepIndexes"
    | "text"
    | "accessory"
    | "mode"
    | "temperature"
    | "techniqueId"
    | "varomaSuggestion"
    | "subSteps"
  >,
  recipeSteps: string[] = []
): boolean {
  const text = [
    readabilityStepText(step, recipeSteps),
    ...(step.subSteps ?? []).map((subStep) => subStep.text ?? ""),
  ].join(" ");
  const accessories = [
    step.accessory,
    ...(step.subSteps ?? []).map((subStep) => subStep.accessory),
  ].filter((value): value is string => typeof value === "string");
  const modes = [step.mode, ...(step.subSteps ?? []).map((subStep) => subStep.mode)].filter(
    (value): value is string => typeof value === "string"
  );
  return (
    accessories.some((value) => value === "varoma") ||
    modes.includes("steaming") ||
    step.temperature === "varoma" ||
    step.techniqueId === "steam_varoma" ||
    Boolean(step.varomaSuggestion) ||
    /\bvaroma\b/i.test(text)
  );
}

export function detectStepAccessories(
  step: Pick<
    ThermomixStepSetting,
    | "stepIndex"
    | "sourceStepIndexes"
    | "text"
    | "accessory"
    | "mode"
    | "temperature"
    | "techniqueId"
    | "varomaSuggestion"
    | "subSteps"
  >,
  recipeSteps: string[] = []
): ThermomixAccessoryKind[] {
  const text = [
    readabilityStepText(step, recipeSteps),
    ...(step.subSteps ?? []).map((subStep) => subStep.text ?? ""),
  ].join(" ");
  const accessories = [
    step.accessory,
    ...(step.subSteps ?? []).map((subStep) => subStep.accessory),
  ].filter((value): value is string => typeof value === "string");
  const result: ThermomixAccessoryKind[] = [];
  if (usesButterflyWhisk(step, recipeSteps)) result.push("butterfly");
  if (
    accessories.some((value) => value === "simmering_basket") ||
    /\bsimmering basket\b/i.test(text)
  ) {
    result.push("simmering_basket");
  }
  if (stepUsesVaroma(step, recipeSteps)) result.push("varoma");
  if (/\bspatula\b|\bscrap(?:e|es|ed|ing)\s+(?:down\s+)?(?:the\s+)?(?:bowl|sides)\b/i.test(text)) {
    result.push("spatula");
  }
  if (accessories.some((value) => value === "dough_blade") || /\bdough blade\b/i.test(text)) {
    result.push("dough_blade");
  }
  return result;
}

export interface ThermomixStepAccessories {
  accessories: ThermomixAccessoryKind[];
  removeButterfly: boolean;
}

export function isThermomixBowlStep(step: Pick<ThermomixStepSetting, "techniqueId">): boolean {
  return Boolean(step.techniqueId) && step.techniqueId !== "manual_offmachine";
}

export function computeStepAccessoryReminders(
  steps: Array<
    Pick<
      ThermomixStepSetting,
      | "stepIndex"
      | "sourceStepIndexes"
      | "text"
      | "techniqueId"
      | "accessory"
      | "mode"
      | "temperature"
      | "varomaSuggestion"
      | "subSteps"
    >
  >,
  recipeSteps: string[] = []
): ThermomixStepAccessories[] {
  const usesButterfly = steps.map((step) => usesButterflyWhisk(step, recipeSteps));
  return steps.map((step, index) => ({
    accessories: detectStepAccessories(step, recipeSteps),
    removeButterfly:
      index > 0 &&
      usesButterfly[index - 1] === true &&
      !usesButterfly[index] &&
      isThermomixBowlStep(step),
  }));
}

export type ThermomixLidCue = "Measuring cup on" | "Basket on lid instead of measuring cup";

const REDUCE_TEXT_RE =
  /\b(?:reduce|reduces|reducing|reduction|reduced\s+(?:to|until|down|by)|evaporat(?:e|es|ed|ing|ion)|uncovered|without\s+(?:the\s+)?lid|thicken(?:s|ed|ing)?|thickening|to\s+thicken|until\s+thick)\b/i;

export function lidCueForStep(
  step: Pick<
    ThermomixStepSetting,
    | "stepIndex"
    | "sourceStepIndexes"
    | "text"
    | "techniqueId"
    | "accessory"
    | "mode"
    | "temperature"
    | "varomaSuggestion"
    | "subSteps"
  >,
  recipeSteps: string[] = []
): ThermomixLidCue | null {
  if (!step.techniqueId || step.techniqueId === "manual_offmachine") return null;
  if (stepUsesVaroma(step, recipeSteps)) return null;
  if (
    step.techniqueId === "reduce" ||
    REDUCE_TEXT_RE.test(readabilityStepText(step, recipeSteps))
  ) {
    return "Basket on lid instead of measuring cup";
  }
  return "Measuring cup on";
}
