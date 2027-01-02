import type {
  MeasurementPrefs,
  Recipe,
  ThermomixAccessoriesOwned,
  ThermomixFlag,
  ThermomixModel,
  ThermomixProvider,
  ThermomixReviewerOutcome,
  ThermomixSettings,
  ThermomixStepSetting,
} from "@ladlelink/types";
import { thermomixSourceStepIndexes } from "@ladlelink/types";
import { BOWL_CAPACITY_ML, estimateBowlCapacity, sumIngredientVolumeMl } from "@ladlelink/units";
import { callAi, jsonFallbackKey } from "./ai/index.js";
import type { AiFetch } from "./ai/index.js";
import {
  applyIngredientAmountsToStepText,
  normaliseThermomixPrefs,
  stepInspectionText,
  stepSourceTexts,
  thermomixSourceRegion,
} from "./ingredients.js";
import { parseAiJson } from "./json.js";
import {
  buildTechniqueLibrary,
  resolveTechnique,
  techniqueSettingsFor,
  type TechniqueLibrary,
} from "./library.js";
import { getProfile, profileVersion } from "./profiles.js";
import { CONVERSION_SCHEMA, PROMPT_VERSION, buildConversionPrompt } from "./prompt.js";
import {
  creamReheatTimeSec,
  isCreamReheatStep,
  isOnionSofteningStep,
  isTadkaTemperingStep,
  reconcileReviewerChanges,
  runReviewer,
} from "./reviewer.js";
import {
  chocolateMeltTimeSeconds,
  emulsionWhiskTimeSeconds,
  statedTimeRangeSeconds,
  stepMentionsTime,
  timesInStepSeconds,
} from "./time.js";
import { validateThermomixSteps } from "./validate.js";
import type { ThermomixStepInput, ThermomixSubStepInput } from "./validate.js";
import { applyDeterministicRepairs, isServingOrFinishText } from "./repairs.js";

export { parseAiJson } from "./json.js";

export interface AiSubStepOutput {
  techniqueId: string;
  text: string;
  timeSec: number | null;
  note: string;
}

export interface AiStepOutput {
  stepIndex: number;
  text: string;
  techniqueId: string | null;
  timeSec: number | null;
  ingredientRefs: number[];
  note: string;
  varomaSuggestion?: string;
  cleaningNote?: string;
  subSteps?: AiSubStepOutput[];
  sourceStepIndexes?: number[];
  reordered?: boolean;
}

export interface AiConversionRepair {
  stepIndex: number;
  message: string;
  /** Final converted stepIndex to attach the repair flag to, when known. */
  targetStepIndex?: number;
}

export interface AiConversionOutput {
  steps: AiStepOutput[];
  repairs?: AiConversionRepair[];
}

export interface ThermomixConversionDraft {
  model: ThermomixModel;
  steps: ThermomixStepSetting[];
  flags: ThermomixFlag[];
  promptVersion: string;
  profileVersion: string;
  libraryVersion: string;
  reviewer: ThermomixReviewerOutcome;
  aiProvider: ThermomixProvider;
  aiModel: string;
}

export type ConvertibleRecipe = Pick<Recipe, "title" | "servings" | "ingredients" | "steps"> & {
  sections?: Recipe["sections"];
  measurementRegion?: Recipe["measurementRegion"];
};

function readSubStepsOutput(value: unknown, index: number): AiSubStepOutput[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) {
    throw new Error(`The AI reply step ${index} subSteps must be a list.`);
  }
  if (value.length > 10) {
    throw new Error(`The AI reply step ${index} has too many subSteps.`);
  }
  const subSteps: AiSubStepOutput[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error(`The AI reply step ${index} has a subStep that is not an object.`);
    }
    const sub = item as Record<string, unknown>;
    if (typeof sub.techniqueId !== "string" || !sub.techniqueId.trim()) {
      throw new Error(`The AI reply step ${index} subStep needs a techniqueId.`);
    }
    if (typeof sub.text !== "string") {
      throw new Error(`The AI reply step ${index} subStep needs text.`);
    }
    if (
      sub.timeSec !== undefined &&
      sub.timeSec !== null &&
      (!Number.isInteger(sub.timeSec) || (sub.timeSec as number) < 0)
    ) {
      throw new Error(`The AI reply step ${index} subStep timeSec must be whole seconds or null.`);
    }
    if (sub.note !== undefined && typeof sub.note !== "string") {
      throw new Error(`The AI reply step ${index} subStep note must be text.`);
    }
    subSteps.push({
      techniqueId: sub.techniqueId.trim(),
      text: sub.text,
      timeSec: sub.timeSec === undefined || sub.timeSec === null ? null : (sub.timeSec as number),
      note: typeof sub.note === "string" ? sub.note : "",
    });
  }
  return subSteps.length ? subSteps : undefined;
}

function readStepOutput(value: unknown, index: number): AiStepOutput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`The AI reply step ${index} is not an object.`);
  }
  const step = value as Record<string, unknown>;
  if (!Number.isInteger(step.stepIndex) || (step.stepIndex as number) < 0) {
    throw new Error(`The AI reply step ${index} needs a valid stepIndex.`);
  }
  if (typeof step.text !== "string") {
    throw new Error(`The AI reply step ${index} needs text.`);
  }
  if (
    step.techniqueId !== null &&
    (typeof step.techniqueId !== "string" || !step.techniqueId.trim())
  ) {
    throw new Error(`The AI reply step ${index} needs a techniqueId or null.`);
  }
  if (step.timeSec !== null && (!Number.isInteger(step.timeSec) || (step.timeSec as number) < 0)) {
    throw new Error(
      `The AI reply step ${index} needs timeSec as a whole number of seconds or null.`
    );
  }
  if (
    !Array.isArray(step.ingredientRefs) ||
    !step.ingredientRefs.every((ref) => Number.isInteger(ref) && (ref as number) >= 0)
  ) {
    throw new Error(`The AI reply step ${index} needs ingredientRefs as ingredient indexes.`);
  }
  let sourceStepIndexes: number[] | undefined;
  if (step.sourceStepIndexes !== undefined) {
    if (
      !Array.isArray(step.sourceStepIndexes) ||
      !step.sourceStepIndexes.every((ref) => Number.isInteger(ref) && (ref as number) >= 0)
    ) {
      throw new Error(`The AI reply step ${index} needs sourceStepIndexes as recipe step indexes.`);
    }
    sourceStepIndexes = (step.sourceStepIndexes as number[]).slice();
  }
  let reordered: boolean | undefined;
  if (step.reordered !== undefined) {
    if (typeof step.reordered !== "boolean") {
      throw new Error(`The AI reply step ${index} needs reordered as true or false.`);
    }
    reordered = step.reordered;
  }
  if (typeof step.note !== "string") {
    throw new Error(`The AI reply step ${index} needs a note string.`);
  }
  let varomaSuggestion: string | undefined;
  let cleaningNote: string | undefined;
  for (const key of ["varomaSuggestion", "cleaningNote"] as const) {
    const value = step[key];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string") {
      throw new Error(`The AI reply step ${index} needs ${key} as text or null.`);
    }
    const trimmed = value.trim();
    if (key === "varomaSuggestion" && trimmed) varomaSuggestion = trimmed.slice(0, 300);
    if (key === "cleaningNote" && trimmed) cleaningNote = trimmed.slice(0, 300);
  }
  const subSteps = readSubStepsOutput(step.subSteps, index);
  return {
    stepIndex: step.stepIndex as number,
    text: step.text,
    techniqueId: step.techniqueId === null ? null : (step.techniqueId as string).trim(),
    timeSec: step.timeSec === null ? null : (step.timeSec as number),
    ingredientRefs: (step.ingredientRefs as number[]).slice(),
    note: step.note,
    ...(varomaSuggestion ? { varomaSuggestion } : {}),
    ...(cleaningNote ? { cleaningNote } : {}),
    ...(subSteps ? { subSteps } : {}),
    ...(sourceStepIndexes !== undefined ? { sourceStepIndexes } : {}),
    ...(reordered !== undefined ? { reordered } : {}),
  };
}

const PREP_REORDER_TECHNIQUES = new Set([
  "chop_coarse",
  "chop_fine",
  "grate",
  "mill_grind",
  "pulse_chop",
]);
const PREP_REORDER_WORDS =
  /\b(?:chop|chopped|chopping|dice|diced|dicing|mince|minced|mincing|grate|grated|grating|shred|shredded|shredding|grind|grinding|ground|mill|milled|milling|slice|sliced|slicing|zest|zested|peel|peeled|prep|prepared|prepare|cut)(?:\s+into)?\b/i;
const COOKING_ACTION_WORDS =
  /\b(?:cook|cooked|cooking|simmer|simmered|simmering|boil|boiled|boiling|saut[eé]|saut[eé]ed|saut[eé]ing|fry|fried|frying|bake|baked|baking|roast|roasted|roasting|grill|grilled|grilling|steam|steamed|steaming|heat|heated|heating|reheat|reheated|reheating|melt|melted|melting|stir|stirred|stirring|braise|braised|braising|stew|stewed|stewing|caramelise|caramelised|caramelize|caramelized|toast|toasted|toasting|reduce|reduced|reducing|whisk|whisked|whisking|beat|beaten|beating|whip|whipped|whipping|blend|blended|blending|pur[eé]e|pur[eé]ed|sear|seared|searing|brown|browned|browning|serve|served|serving|garnish|garnished|garnishing)\b/i;

const PROVING_OR_RISE_STEP =
  /\b(?:prove|proving|proof(?:ing)?|let\s+(?:the\s+machine|it)\s+complete\s+the\s+cycle|rise\s+(?:the\s+)?dough|allow\s+(?:the\s+)?dough\s+to\s+(?:rise|prove)|until\s+(?:the\s+dough\s+)?(?:it\s+is\s+)?doubl(?:e|ed|es)|doubled\s+in\s+size|leave\s+(?:the\s+)?dough\b[^.]{0,60}\b(?:rise|double|risen))\b/i;

const ACTIVE_COOKING_ACTION =
  /\b(?:heat(?:ed|ing|s)?|fry|fried|frying|pan[\s-]?fr(?:y|ied|ying)|stir[\s-]?fr(?:y|ied|ying)|sear(?:ed|ing|s)?|brown(?:ed|ing|s)?(?!\s+(?:sugar|onions?|rice|bread|papers?|stock|butter|lentils?|mushrooms?))|saut[eé](?:ed|ing|s)?|simmer(?:ed|ing|s)?|boil(?:ed|ing|s)?|stew(?:ed|ing|s)?|brais(?:e|ed|es|ing)|cook(?:ed|ing|s)?|bake(?:d|ing|s)?)\b/i;

function isPrepReorderStep(step: AiStepOutput): boolean {
  const converted = (step.text ?? "").toLowerCase();
  const prepTechnique =
    step.techniqueId !== null && PREP_REORDER_TECHNIQUES.has(step.techniqueId.toLowerCase());
  const prepWords = PREP_REORDER_WORDS.test(converted);
  const cookingWords = COOKING_ACTION_WORDS.test(converted);
  return (prepTechnique || prepWords) && !cookingWords && !isServingOrFinishText(converted);
}

const REORDER_EARLIER_COOKING =
  /\b(?:cook(?:ed|ing|s)?|roast(?:ed|ing|s)?|toast(?:ed|ing|s)?|bake(?:d|ing|s)?|boil(?:ed|ing|s)?|steam(?:ed|ing|s)?|fry|fried|frying|brown(?:ed|ing|s)?|saut[eé](?:ed|ing|s)?|simmer(?:ed|ing|s)?|grill(?:ed|ing|s)?|caramelis(?:e|ed|ing)|carameliz(?:e|ed|ing)|heat(?:ed|ing|s)?)\b/i;
const POST_COOKING_PROCESSING_TEXT =
  /\b(?:roasted|cooked|toasted|browned|baked|boiled|steamed|fried|caramelis(?:ed)?|carameliz(?:ed)?)\b/i;
const REORDER_STOP_WORDS = new Set([
  "the",
  "and",
  "with",
  "into",
  "until",
  "then",
  "add",
  "place",
  "over",
  "from",
  "this",
  "that",
  "then",
  "minutes",
  "minute",
  "mins",
  "seconds",
  "degree",
  "degrees",
  "oven",
  "bowl",
  "pan",
  "tray",
  "step",
]);

function reorderIngredientTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const raw of text.toLowerCase().split(/[^a-z0-9]+/)) {
    const word = raw.trim();
    if (word.length < 4 || REORDER_STOP_WORDS.has(word)) continue;
    tokens.add(/s$/.test(word) && !/ss$/.test(word) ? word.slice(0, -1) : word);
  }
  return tokens;
}

/** True when moving this prep step earlier would put post-cooking work before its cooking step. */
function violatesPostCookingReorder(
  step: AiStepOutput,
  recipeStepText: (index: number) => string
): boolean {
  const source = step.sourceStepIndexes ?? [step.stepIndex];
  const minSource = Math.min(...source);
  const stepText = step.text ?? "";
  const stepTokens = reorderIngredientTokens(stepText);
  const postCookingText = POST_COOKING_PROCESSING_TEXT.test(stepText);
  for (let index = 0; index < minSource; index += 1) {
    const earlier = recipeStepText(index);
    if (!earlier || !REORDER_EARLIER_COOKING.test(earlier)) continue;
    const earlierTokens = reorderIngredientTokens(earlier);
    const overlap = [...stepTokens].some((token) => earlierTokens.has(token));
    if (overlap || postCookingText) return true;
  }
  return false;
}

const MERGE_PHASE_COOKING_TECHNIQUES = new Set([
  "saute",
  "brown_meat",
  "caramelise_onions",
  "melt_butter",
  "melt_chocolate",
  "warm_milk",
  "simmer",
  "risotto",
  "cook_delicate",
  "custard_egg_sauce",
  "bechamel_white_sauce",
  "cook_roux",
  "cook_caramel",
  "steam_varoma",
  "steam_basket",
  "cook_rice_basket",
  "hollandaise",
  "reduce",
  "slow_cook",
  "mash",
]);
const MERGE_PHASE_PREP_TECHNIQUES = new Set([
  "chop_coarse",
  "chop_fine",
  "pulse_chop",
  "grate",
  "mill_grind",
  "blend_smooth",
  "puree",
  "mix_combine",
  "mix_batter",
  "stir_gentle",
  "fold_reverse",
  "knead_dough",
  "emulsify",
  "whip_cream",
  "whip_egg_whites",
  "ferment",
]);
const MERGE_TECHNIQUE_RANK: Record<string, number> = {
  risotto: 70,
  bechamel_white_sauce: 68,
  custard_egg_sauce: 68,
  hollandaise: 68,
  cook_roux: 65,
  cook_caramel: 65,
  steam_varoma: 62,
  steam_basket: 62,
  cook_rice_basket: 60,
  melt_chocolate: 58,
  warm_milk: 58,
  slow_cook: 56,
  reduce: 54,
  simmer: 52,
  brown_meat: 48,
  caramelise_onions: 48,
  mash: 44,
  saute: 40,
  cook_delicate: 40,
  melt_butter: 40,
  ferment: 38,
  mix_batter: 25,
  mix_combine: 20,
  stir_gentle: 20,
  fold_reverse: 20,
  emulsify: 20,
  whip_cream: 20,
  whip_egg_whites: 20,
  blend_smooth: 18,
  puree: 18,
  knead_dough: 16,
  chop_coarse: 15,
  chop_fine: 15,
  pulse_chop: 15,
  grate: 15,
  mill_grind: 15,
  manual_offmachine: 0,
};
const MERGE_STRONG_COOKING_ACTION =
  /\b(?:heat(?:ed|ing|s)?|fry|fried|frying|pan[\s-]?fr(?:y|ied|ying)|stir[\s-]?fr(?:y|ied|ying)|sear(?:ed|ing|s)?|brown(?:ed|ing|s)?|saut[eé](?:ed|ing|s)?|simmer(?:ed|ing|s)?|boil(?:ed|ing|s)?|stew(?:ed|ing|s)?|brais(?:e|ed|es|ing)|cook(?:ed|ing|s)?|bake(?:d|ing|s)?|roast(?:ed|ing|s)?|grill(?:ed|ing|s)?|caramelis(?:e|ed|ing)|reduce(?:d|ing|s)?|absorb(?:ed|ing|s)?)\b/i;
const MERGE_OFF_MACHINE_CUES =
  /\b(?:preheat|oven|bake|baked|baking|roast|roasted|grill|grilled|broil|microwave|deep[\s-]?fr(?:y|ies|ied|ying)|airtight|refrigerat\w*|chill\w*|freez\w*|serve|served|serving|garnish\w*|decorate|frying\s+pan|fry\s+pan|skillet)\b/i;
const STEP_COMPARE_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "until",
  "then",
  "into",
  "over",
  "about",
  "from",
  "when",
  "this",
  "that",
  "your",
  "its",
  "are",
  "was",
  "were",
  "will",
  "can",
  "just",
  "also",
  "very",
]);
const MERGE_PAN_WORDS = /\b(?:frying\s+pan|fry\s+pan|skillet|large\s+pan)\b/i;

function normaliseStepComparisonText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function stepContentTokens(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const token of normaliseStepComparisonText(text).split(" ")) {
    if (token && !STEP_COMPARE_STOPWORDS.has(token)) tokens.add(token);
  }
  return tokens;
}

/** A genuine duplicate adds no instruction word beyond what the earlier step already says. */
function isGenuineDuplicateStep(claimingText: string, duplicateText: string): boolean {
  const duplicateTokens = stepContentTokens(duplicateText);
  if (!duplicateTokens.size) return true;
  const claimingTokens = stepContentTokens(claimingText);
  for (const token of duplicateTokens) {
    if (!claimingTokens.has(token)) return false;
  }
  return true;
}

type MergeStepPhase = "manual" | "cooking" | "prep";

function stepPhase(step: AiStepOutput): MergeStepPhase {
  const id = step.techniqueId?.toLowerCase() ?? "";
  const text = step.text ?? "";
  const lower = text.toLowerCase();
  const parallelPan = /^\s*meanwhile\b/i.test(text) && MERGE_PAN_WORDS.test(lower);
  if (id === "manual_offmachine") return "manual";
  if (parallelPan && (id === "" || id === "null" || MERGE_PHASE_COOKING_TECHNIQUES.has(id))) {
    return "manual";
  }
  if (MERGE_PHASE_COOKING_TECHNIQUES.has(id)) return "cooking";
  if (MERGE_PHASE_PREP_TECHNIQUES.has(id)) {
    return MERGE_STRONG_COOKING_ACTION.test(text) ? "cooking" : "prep";
  }
  if (MERGE_OFF_MACHINE_CUES.test(text) && !MERGE_STRONG_COOKING_ACTION.test(text)) {
    return "manual";
  }
  if (MERGE_STRONG_COOKING_ACTION.test(text) || ACTIVE_COOKING_ACTION.test(text)) {
    return "cooking";
  }
  return "prep";
}

function mergedTextLooksLikeRisotto(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    /\b(?:arborio\s+rice|rice)\b/.test(lower) &&
    /\b(?:stock|broth)\b/.test(lower) &&
    /\b(?:absorbed|tender|creamy|ladleful|stir(?:ring)?|simmer)\b/.test(lower) &&
    !/^\s*meanwhile\b/i.test(text) &&
    !/\b(?:frying\s+pan|fry\s+pan|skillet)\b/.test(lower)
  );
}

function chooseMergedTechnique(
  claiming: AiStepOutput,
  duplicate: AiStepOutput,
  phase: MergeStepPhase
): string | null {
  const a = claiming.techniqueId;
  const b = duplicate.techniqueId;
  if (a === null) return b;
  if (b === null) return a;
  const rankA = MERGE_TECHNIQUE_RANK[a.toLowerCase()] ?? 10;
  const rankB = MERGE_TECHNIQUE_RANK[b.toLowerCase()] ?? 10;
  let chosen = rankB > rankA ? b : a;
  if (phase === "cooking") {
    const mergedText = `${claiming.text ?? ""} ${duplicate.text ?? ""}`;
    if (mergedTextLooksLikeRisotto(mergedText)) return "risotto";
    const mergedLower = mergedText.toLowerCase();
    const chosenLower = chosen.toLowerCase();
    const chosenRank = MERGE_TECHNIQUE_RANK[chosenLower] ?? 10;
    if (
      chosenRank <= 40 &&
      /\b(?:simmer(?:ing|ed|s)?|boil(?:ing|ed|s)?)\b/i.test(mergedLower) &&
      !/\bslow[\s-]?cook(?:er|s|ing|ed)?\b/i.test(mergedLower)
    ) {
      chosen = "simmer";
    }
  }
  return chosen;
}

function mergedStepText(claimingText: string, duplicateText: string): string {
  const claim = claimingText.trim();
  const duplicate = duplicateText.trim();
  if (!claim) return duplicate;
  if (!duplicate) return claim;
  const normClaim = normaliseStepComparisonText(claim);
  const normDuplicate = normaliseStepComparisonText(duplicate);
  if (normClaim.length >= 12 && normDuplicate.includes(normClaim)) return duplicate;
  const separator = /[.!?]$/.test(claim) ? " " : ". ";
  return `${claim}${separator}${duplicate}`;
}

function mergeDuplicateAiStep(
  claiming: AiStepOutput,
  duplicate: AiStepOutput,
  phase: MergeStepPhase
): AiStepOutput {
  const refs = [
    ...new Set([...(claiming.ingredientRefs ?? []), ...(duplicate.ingredientRefs ?? [])]),
  ].sort((a, b) => a - b);
  const times = [claiming.timeSec, duplicate.timeSec].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value)
  );
  const notes = [claiming.note, duplicate.note]
    .map((note) => (note ?? "").trim())
    .filter((note, index, list) => note.length > 0 && list.indexOf(note) === index);
  const subSteps = [...(claiming.subSteps ?? [])];
  for (const sub of duplicate.subSteps ?? []) {
    if (
      !subSteps.some(
        (existing) =>
          existing.techniqueId === sub.techniqueId &&
          existing.text === sub.text &&
          existing.timeSec === sub.timeSec
      )
    ) {
      subSteps.push(sub);
    }
  }
  const varomaSuggestion = claiming.varomaSuggestion ?? duplicate.varomaSuggestion;
  const cleaningNote = claiming.cleaningNote ?? duplicate.cleaningNote;
  return {
    ...claiming,
    text: mergedStepText(claiming.text ?? "", duplicate.text ?? ""),
    techniqueId: chooseMergedTechnique(claiming, duplicate, phase),
    timeSec: times.length ? Math.max(...times) : null,
    ingredientRefs: refs,
    note: notes.join(" "),
    ...(subSteps.length ? { subSteps } : {}),
    ...(varomaSuggestion ? { varomaSuggestion } : {}),
    ...(cleaningNote ? { cleaningNote } : {}),
  };
}

/** Strict server-side validation; unknown extra fields (such as invented settings) are ignored. */
export function validateAiOutput(
  raw: unknown,
  expectedStepCount: number,
  options: { fallbackText?: (stepIndex: number) => string } = {}
): AiConversionOutput {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("The AI reply must be a JSON object.");
  }
  const steps = (raw as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) {
    throw new Error("The AI reply must include a steps list.");
  }
  const originalText = (stepIndex: number) => options.fallbackText?.(stepIndex) ?? "";
  const parsed = steps.map((step, index) => readStepOutput(step, index));
  const recipeStepText = (stepIndex: number): string => {
    const fallback = originalText(stepIndex);
    if (fallback) return fallback;
    const match = parsed.find((step) =>
      (step.sourceStepIndexes ?? [step.stepIndex]).includes(stepIndex)
    );
    return match?.text ?? "";
  };
  const byIndex = new Map<number, AiStepOutput>();
  const repairs: AiConversionRepair[] = [];
  let outOfRange = 0;
  const duplicateIndexes: number[] = [];
  for (const step of parsed) {
    const explicitValidSource =
      step.sourceStepIndexes !== undefined &&
      step.sourceStepIndexes.some((index) => index < expectedStepCount);
    if (step.stepIndex >= expectedStepCount && !explicitValidSource) {
      outOfRange += 1;
      console.warn(
        `[thermomix-convert] dropped out-of-range AI stepIndex ${step.stepIndex} (recipe has ${expectedStepCount} steps).`
      );
      continue;
    }
    if (byIndex.has(step.stepIndex)) {
      duplicateIndexes.push(step.stepIndex);
      console.warn(
        `[thermomix-convert] dropped duplicate AI stepIndex ${step.stepIndex}; kept the first.`
      );
      continue;
    }
    byIndex.set(step.stepIndex, step);
  }
  for (const stepIndex of new Set(duplicateIndexes)) {
    repairs.push({
      stepIndex,
      message: `AI reply repeated step ${stepIndex + 1}; kept the first copy.`,
    });
  }
  if (outOfRange > 0) {
    const stepIndex = Math.max(0, expectedStepCount - 1);
    repairs.push({
      stepIndex,
      message: `Dropped ${outOfRange} out-of-range AI step${outOfRange === 1 ? "" : "s"}.`,
    });
  }

  // Flexible alignment: keep 0..M-1 converted steps and map each to recipe step indexes.
  const ordered = [...byIndex.values()]
    .sort((a, b) => a.stepIndex - b.stepIndex)
    .map((step) => {
      const declared =
        step.sourceStepIndexes !== undefined ? step.sourceStepIndexes : [step.stepIndex];
      const valid = [...new Set(declared.filter((index) => index < expectedStepCount))].sort(
        (a, b) => a - b
      );
      if (valid.length !== new Set(declared).size) {
        repairs.push({
          stepIndex: step.stepIndex,
          message: "Dropped out-of-range source step index from a converted step.",
        });
      }
      return {
        ...step,
        sourceStepIndexes: valid.length ? valid : [step.stepIndex],
      };
    });

  const claimed = new Set<number>();
  const reorderedSeen = new Set<string>();
  const aligned: AiStepOutput[] = [];
  const pendingTargetedRepairs: Array<{ repair: AiConversionRepair; step: AiStepOutput }> = [];
  const recordTargetedRepair = (step: AiStepOutput, sourceIndex: number, message: string) => {
    const repair: AiConversionRepair = { stepIndex: sourceIndex, message };
    repairs.push(repair);
    pendingTargetedRepairs.push({ repair, step });
  };
  for (const step of ordered) {
    if (step.reordered === true && violatesPostCookingReorder(step, recipeStepText)) {
      const repairIndex = Math.min(...(step.sourceStepIndexes ?? [step.stepIndex]));
      repairs.push({
        stepIndex: repairIndex,
        message:
          "Kept this post-cooking prep step in its original order: it cannot move before the step that cooks or roasts the same ingredient.",
      });
      delete step.reordered;
    }
    if (step.reordered === true && isPrepReorderStep(step)) {
      const key = `${(step.sourceStepIndexes ?? []).join(",")}|${(step.text ?? "").trim()}`;
      if (reorderedSeen.has(key)) {
        repairs.push({
          stepIndex: step.stepIndex,
          message: "Dropped a duplicate reordered prep step.",
        });
        continue;
      }
      reorderedSeen.add(key);
      aligned.push(step);
      continue;
    }
    const sources = step.sourceStepIndexes ?? [step.stepIndex];
    const uniqueSource = sources.filter((index) => !claimed.has(index));
    if (uniqueSource.length) {
      for (const index of uniqueSource) claimed.add(index);
      aligned.push({ ...step, sourceStepIndexes: uniqueSource });
      continue;
    }
    // Every source index is already claimed. A genuine duplicate is dropped, but a step
    // split from the same original step keeps its extra instructions by merging into the
    // claiming step (consecutive, same phase) or staying as its own step after it.
    const claimants = aligned.filter(
      (candidate) =>
        candidate.reordered !== true &&
        (candidate.sourceStepIndexes ?? []).some((index) => sources.includes(index))
    );
    const duplicateText = (step.text ?? "").trim();
    if (
      !duplicateText ||
      claimants.some((claimant) => isGenuineDuplicateStep(claimant.text ?? "", duplicateText))
    ) {
      const dropRepair: AiConversionRepair = {
        stepIndex: step.stepIndex,
        message: "Dropped a duplicate converted step covering an already mapped recipe step.",
      };
      repairs.push(dropRepair);
      const targetClaimant = claimants[claimants.length - 1];
      if (targetClaimant) pendingTargetedRepairs.push({ repair: dropRepair, step: targetClaimant });
      continue;
    }
    const primary = claimants[claimants.length - 1];
    const sourceIndex = Math.min(...sources);
    if (!primary) {
      aligned.push({ ...step, sourceStepIndexes: sources });
      continue;
    }
    const primaryIndex = aligned.indexOf(primary);
    const primarySources = primary.sourceStepIndexes ?? [];
    const allSourcesInPrimary = sources.every((index) => primarySources.includes(index));
    const lastNonReordered = aligned
      .slice(primaryIndex + 1)
      .every((candidate) => candidate.reordered === true);
    const phase = stepPhase(primary);
    const samePhase = phase === stepPhase(step);
    if (allSourcesInPrimary && lastNonReordered && samePhase) {
      const merged = mergeDuplicateAiStep(primary, step, phase);
      aligned[primaryIndex] = merged;
      recordTargetedRepair(
        merged,
        sourceIndex,
        `Merged a repeated step for recipe step ${sourceIndex + 1} into the earlier step; its extra instructions were kept.`
      );
      continue;
    }
    const keptSources = sources.filter((index) => primarySources.includes(index));
    const kept: AiStepOutput = {
      ...step,
      sourceStepIndexes: keptSources.length ? keptSources : sources,
    };
    aligned.splice(primaryIndex + 1, 0, kept);
    recordTargetedRepair(
      kept,
      sourceIndex,
      `Kept a repeated step for recipe step ${sourceIndex + 1} as its own step after the earlier step; its extra instructions were kept.`
    );
  }

  // Combining kneading with a distinct prove/rise step must not drop fermentation:
  // keep the proving step separate so it can become a ferment step on TM6/TM7.
  const splitKneadProving: AiStepOutput[] = [];
  for (const step of aligned) {
    const source = step.sourceStepIndexes ?? [];
    const stepText = step.text ?? "";
    const hasKnead =
      step.reordered !== true &&
      source.length > 1 &&
      ((step.techniqueId !== null && step.techniqueId.toLowerCase() === "knead_dough") ||
        /\bknead(?:ing|ed|s)?\b/i.test(stepText) ||
        source.some((index) => /\bknead(?:ing|ed|s)?\b/i.test(originalText(index))));
    if (!hasKnead) {
      splitKneadProving.push(step);
      continue;
    }
    const proveIndexes = source.filter((index) => {
      const original = originalText(index);
      if (!original) return false;
      if (/\bknead(?:ing|ed|s)?\b/i.test(original)) return false;
      if (
        /\b(?:bake|baking|baked|oven|preheat|grill|grilled|grilling|fry|fried|frying)\b/i.test(
          original
        )
      )
        return false;
      return PROVING_OR_RISE_STEP.test(original);
    });
    const kept = source.filter((index) => !proveIndexes.includes(index));
    if (!proveIndexes.length || !kept.length) {
      splitKneadProving.push(step);
      continue;
    }
    splitKneadProving.push({ ...step, sourceStepIndexes: kept });
    for (const index of proveIndexes) {
      splitKneadProving.push({
        stepIndex: index,
        text: originalText(index),
        sourceStepIndexes: [index],
        techniqueId: "ferment",
        timeSec: null,
        ingredientRefs: [],
        note: "Kept the proving or rising step separate from kneading.",
      });
      repairs.push({
        stepIndex: index,
        message: `Kept original step ${index + 1} as a separate proving/rising step instead of combining it with kneading.`,
      });
    }
  }

  // Combined steps must map consecutive original steps; keep non-consecutive extras
  // as separate manual steps so no original step text is lost.
  const expanded: AiStepOutput[] = [];
  for (const step of splitKneadProving) {
    const source = step.sourceStepIndexes ?? [];
    if (step.reordered || source.length <= 1) {
      expanded.push(step);
      continue;
    }
    const runs: number[][] = [];
    for (const index of source) {
      const last = runs[runs.length - 1];
      if (last && index === last[last.length - 1]! + 1) last.push(index);
      else runs.push([index]);
    }
    if (runs.length === 1) {
      expanded.push(step);
      continue;
    }
    const [firstRun, ...extraRuns] = runs;
    expanded.push({ ...step, sourceStepIndexes: firstRun });
    for (const run of extraRuns) {
      for (const index of run) {
        expanded.push({
          stepIndex: index,
          text: originalText(index),
          sourceStepIndexes: [index],
          techniqueId: "manual_offmachine",
          timeSec: null,
          ingredientRefs: [],
          note: "Non-consecutive step kept separate; combined steps must be consecutive.",
        });
        repairs.push({
          stepIndex: index,
          message: `Original step ${index + 1} is not consecutive with the combined step; kept it separate.`,
        });
      }
    }
  }

  // Only prep steps may be reordered; clear the flag on anything else.
  for (const step of expanded) {
    if (step.reordered === true && !isPrepReorderStep(step)) {
      const repairIndex = Math.min(...(step.sourceStepIndexes ?? [step.stepIndex]));
      repairs.push({
        stepIndex: repairIndex,
        message: "Only prep steps can be reordered; kept this cooking step in its original order.",
      });
      delete step.reordered;
    }
  }

  // Every original recipe step must be covered; keep omitted steps as manual steps.
  const covered = new Set<number>();
  for (const step of expanded) for (const index of step.sourceStepIndexes ?? []) covered.add(index);
  for (let index = 0; index < expectedStepCount; index += 1) {
    if (covered.has(index)) continue;
    expanded.push({
      stepIndex: index,
      text: originalText(index),
      sourceStepIndexes: [index],
      techniqueId: "manual_offmachine",
      timeSec: null,
      ingredientRefs: [],
      note: "Step missing from the AI reply; set it manually.",
    });
    repairs.push({
      stepIndex: index,
      message: `AI reply was missing step ${index + 1}; kept it as a manual step.`,
    });
  }

  // Valid moved prep steps lead the sequence; all other steps stay in original cooking order.
  const minSource = (step: AiStepOutput) =>
    Math.min(...(step.sourceStepIndexes ?? [step.stepIndex]));
  const reorderedPrep = expanded
    .filter((step) => step.reordered === true)
    .sort((a, b) => minSource(a) - minSource(b));
  const cookingOrder = expanded
    .filter((step) => step.reordered !== true)
    .sort((a, b) => minSource(a) - minSource(b));
  const orderedSteps = [...reorderedPrep, ...cookingOrder];
  if (orderedSteps.some((step, index) => step !== expanded[index])) {
    repairs.push({
      stepIndex: 0,
      message:
        "Reordered converted steps back into the original recipe order; only prep steps may move to the start.",
    });
  }

  const finalSteps: AiStepOutput[] = orderedSteps.map((step, index) => ({
    ...step,
    stepIndex: index,
    sourceStepIndexes: step.sourceStepIndexes ?? [index],
  }));
  for (const { repair, step } of pendingTargetedRepairs) {
    const target = orderedSteps.indexOf(step);
    if (target >= 0) repair.targetStepIndex = target;
  }
  return repairs.length ? { steps: finalSteps, repairs } : { steps: finalSteps };
}

const CLEAR_MANUAL_STEP =
  /\b(?:preheat(?:\s+the)?\s+oven|oven|bake|baking|baked|roast|roasting|roasted|grill|grilling|grilled|broil|broiling|broiled|microwave|microwaving|microwaved|bread\s+machine|deep[\s-]?fr(?:y|ies|ying|ied)|refrigerat(?:e|ing|ed)|chill(?:ing|ed)?|marinat(?:e|ing|ed)|garnish(?:ing|ed)?|serve|serving|plating|plate\s+up|allow\s+to\s+cool|cool\s+completely|let\s+(?:it|the\s+\w+)\s+(?:rest|stand)|rest\s+for\s+\d|stand\s+for\s+\d|shape\s+the|shaping|roll(?:ing)?\s+out|slic(?:e|ing)|pound(?:ing)?|flatten(?:ing)?|by\s+hand|pictured\s+with|serve\s+with|storage|store\s+in|dry\s+caramel|toffee|dust(?:ed|ing)?\s+(?:in|with)\s+flour|shake\s+off\s+(?:any\s+)?excess|ladle(?:d|s|ing)?|season\s+to\s+taste|top\s+(?:with|the)\b)\b/i;

const OFF_MACHINE_ACTION =
  /\b(?:preheat(?:\s+the)?\s+oven|oven|bake|baking|baked|roast|roasting|roasted|grill|grilling|grilled|broil|broiling|broiled|microwave|microwaving|microwaved|deep[\s-]?fr(?:y|ies|ying|ied)|refrigerat(?:e|ing|ed)|chill(?:ing|ed)?|freez(?:e|ing|er)|marinat(?:e|ing|ed)|garnish(?:ing|ed)?|serve|serving|plating|plate\s+up|allow\s+to\s+cool|cool\s+completely|let\s+(?:it|the\s+\w+)\s+(?:rest|stand)|rest\s+for\s+\d|stand\s+for\s+\d|shape\s+the|shaping|roll(?:ing)?\s+out|pressing|press\s+into|assembl(?:e|ing|ed)|layer(?:ing|ed)?\s+(?:the|with)|storage|store\s+in|pictured\s+with|bread\s+machine\s+(?:cycle|bake)|dry\s+caramel|toffee|greas(?:e|ing|ed)|brush(?:ing)?\s+(?:a|the)\b|line\s+(?:a|the)\b.*\b(?:pan|tin|tray|bowl)|wooden\s+spoon|use\s+your\s+hands|by\s+hand|top\s+(?:with|the)\b|spread(?:ing)?\b|smear(?:ing)?\b|drizzle|sprinkle|scatter|pour(?:ing)?\b[^.]{0,30}\b(?:over|onto|into)\b|tilt\s+pan|keep\s+warm|keep\s+(?:in\s+a|it)\s+warm|warm\s+place|day\s+before|make\s+ahead|pictured\b|dust(?:ed|ing)?\s+(?:in|with)\s+flour|shake\s+off\s+(?:any\s+)?excess|ladle(?:d|s|ing)?|season\s+to\s+taste|divide\b[^.]{0,30}\b(?:bowls?|plates?|dishes?))\b/i;

const HANDS_ON_ONLY_CUE =
  /\b(?:dust(?:ed|ing)?\b[^.]{0,40}\bflour|shake\s+off\s+(?:any\s+)?excess|serv(?:e|ing)\b|serving\s+plates?|ladle(?:d|s|ing)?\b|garnish(?:ed|ing)?\b|season\s+to\s+taste\b|sprinkle\b|scatter\b|shap(?:e|ed|ing)\b|roll(?:ing)?\s+out\b|refrigerat(?:e|ed|ing)\b|\bfridge\b|chill(?:ed|ing)?\b|freez(?:e|ing|er)\b|preheat\b|oven\b|bake\b|baking\b|baked\b|grill\b|grilling\b|grilled\b|broil\b|broiling\b|broiled\b|deep[\s-]?fr(?:y|ies|ying|ied)\b|microwave\b|microwaving\b|store\s+(?:in|the|for)\b|storage\b|keep\s+warm\b|top\s+(?:with|the)\b|plate\s+up\b|assembl(?:e|ing|ed)\b|layer(?:ing|ed)?\s+(?:the|with)\b|spread(?:ing)?\b|smear(?:ing)?\b|drizzle\b|brush(?:ing)?\s+(?:a|the)\b|greas(?:e|ing|ed)\b|line\s+(?:a|the)\b[^.]{0,20}\b(?:pan|tin|tray|bowl)\b|divide\b[^.]{0,30}\b(?:bowls?|plates?|dishes?)\b|pour(?:ing)?\b[^.]{0,30}\b(?:over|onto)\b)\b/i;

const MACHINE_COOKING_ACTION =
  /\b(?:blend(?:s|ing)?|blitz(?:es|ing)?|pur[eé]e(?:s|ing)?|chop(?:s|ping)?|dice(?:s|ing)?|minc(?:e|es|ing)|knead(?:s|ing)?|whisk(?:s|ing)?|beat(?:s|ing)?|whip(?:s|ping)?|mix(?:es|ing)?|stir(?:s|ring)?|combin(?:e|es|ing)|simmer(?:s|ing)?|boil(?:s|ing)?|saut[eé](?:s|ing|e)?|(?<!deep[\s-])fry(?:ing)?|brown(?:s|ing)?|sear(?:s|ing)?|melt(?:s|ing)?|heat(?:s|ing)?|reheat(?:s|ing)?|cook(?:s|ing)?|steam(?:s|ing)?|process(?:es|ing)?|emulsif(?:y|ies|ying)|mash(?:es|ing)?|grat(?:e|es|ing)|grind(?:s|ing)?|mill(?:s|ing)?|reduce(?:s|ing)?|thicken(?:s|ing)?)\b/i;

const READY_AND_SEASONING_TEXT = /\b(?:ready\s+when|ready\s+once|done\s+when|is\s+ready\s+when)\b/i;
const SEASONING_TASTE_TEXT =
  /\b(?:adjust\s+(?:the\s+)?(?:salt(?:\s+and\s+pepper)?|pepper|seasoning)\b[^.]{0,30}\bto\s+taste|season\s+to\s+taste|salt\s+and\s+pepper\s+to\s+taste|add\s+sugar\s+if\s+required)\b/i;

/** A mixing draft whose wording will later be converted to a heated cook (roux or caramel). */
function willConvertToCooking(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  const hasDuration = /\b(?:for\s+\d|until|seconds?|minutes?|mins?)\b/.test(lower);
  if (
    /\b(?:caramel|condensed\s+milk)\b/.test(lower) &&
    /\b(?:cook|simmer|whisk|stir|boil|bubbl\w*|heat|melt|combine)\b/.test(lower)
  ) {
    return true;
  }
  if (
    /\bflour\b/.test(lower) &&
    /\b(?:cook(?:ing|ed)?|toast(?:ing)?|browning)\b/.test(lower) &&
    hasDuration
  ) {
    return true;
  }
  return (
    /\bmelt(?:ed|s|ing)?\b/.test(lower) &&
    /\bbutter\b/.test(lower) &&
    /\bflour\b/.test(lower) &&
    /\b(?:cook|stir|mix\s+constantly)\b/.test(lower) &&
    hasDuration
  );
}

/** A doneness check followed by tasting/seasoning is hands-on, never a mixing step. */
function isReadyAndSeasoningStep(stepText: string): boolean {
  return READY_AND_SEASONING_TEXT.test(stepText) && SEASONING_TASTE_TEXT.test(stepText);
}

/** Hands-on serving, dusting, shaping, chilling or oven work stays manual unless a machine cooking action is present. */
function isHandsOnOnlyStep(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  if (!HANDS_ON_ONLY_CUE.test(lower)) return false;
  if (/\b(?:by\s+hand|with\s+your\s+hands|use\s+your\s+hands)\b/.test(lower)) return true;
  return !MACHINE_COOKING_ACTION.test(lower);
}

const CONVERTIBLE_SUGGESTIONS: Array<{ pattern: RegExp; techniqueId: string }> = [
  {
    pattern: /\b(?:cake|muffin|cupcake)\s+batter\b|\b(?:cake|muffin)\s+mix\b/i,
    techniqueId: "mix_batter",
  },
  {
    pattern:
      /\b(?:fish|pancake|plain|smooth|batter)\b.*\bbatter\b|\bbatter\b.*\b(?:smooth|batter)\b|\b(?:make|mix|whisk)\b.*\bbatter\b/i,
    techniqueId: "mix_combine",
  },
  {
    pattern:
      /\b(?:egg\s*whites?|meringue)\b.*\b(?:beat|whisk|whip)|\b(?:beat|whisk|whip)(?:ing)?\b.*\b(?:egg\s*whites?|meringue)\b/i,
    techniqueId: "whip_egg_whites",
  },
  {
    pattern: /\b(?:whip|beat)(?:ping)?\b.*\bcream\b/i,
    techniqueId: "whip_cream",
  },
  { pattern: /\bknead(?:ing|ed)?\b/i, techniqueId: "knead_dough" },
  {
    pattern:
      /\bblend(?:ing|ed)?\b.*\b(?:smooth|soup|pur[eé]e|sauce)\b|\b(?:blender|stick\s+blender|food\s+processor)\b.*\bblend/i,
    techniqueId: "blend_smooth",
  },
  { pattern: /\bmelt\b.*\bchocolate\b/i, techniqueId: "melt_chocolate" },
  { pattern: /\bmelt\b.*\bbutter\b/i, techniqueId: "melt_butter" },
  {
    pattern:
      /\b(?:buttercream|frosting)\b|\bbeat\b.*\bicing\s+sugar\b|\bicing\s+sugar\b.*\bbutter\b/i,
    techniqueId: "mix_combine",
  },
  {
    pattern: /\broux\b|\bflour\b.*\bcook(?:ing)?\b|\bcook(?:ing)?\b.*\bflour\b/i,
    techniqueId: "cook_roux",
  },
  {
    pattern: /\b(?:caramel|condensed\s+milk)\b/i,
    techniqueId: "cook_caramel",
  },
  {
    pattern: /\bcaramelis[e]?\b.*\bonions?\b|\bcarameliz[e]?\b.*\bonions?\b/i,
    techniqueId: "caramelise_onions",
  },
  { pattern: /\brisotto\b/i, techniqueId: "risotto" },
  { pattern: /\bcustard\b/i, techniqueId: "custard_egg_sauce" },
  { pattern: /\b(?:mayonnaise|mayo)\b|\bemulsif(?:y|ying)\b/i, techniqueId: "emulsify" },
  { pattern: /\bhollandaise\b/i, techniqueId: "hollandaise" },
  {
    pattern: /\bsteam(?:ing|ed)?\b.*\b(?:fish|vegetables?|dumplings?|broccoli|asparagus)\b/i,
    techniqueId: "steam_varoma",
  },
  {
    pattern: /\brice\b.*\bsimmering\s+basket\b|\bcook(?:ing)?\b.*\brice\b|\bwhite\s+rice\b/i,
    techniqueId: "cook_rice_basket",
  },
  {
    pattern: /\bmash(?:ed|ing)?\b.*\bpotato|\bpotato(?:es)?\b.*\bmash/i,
    techniqueId: "mash",
  },
  {
    pattern: /\bsaut[eé]\b|\bfry\b.*\bonions?\b|\bcook\b.*\bonions?\b.*\bsoften/i,
    techniqueId: "saute",
  },
  { pattern: /\b(?:simmer|stew|braise)(?:ing|ed)?\b/i, techniqueId: "simmer" },
  {
    pattern:
      /\b(?:mix|stir|combine|whisk|fold)(?:ing|ed)?\b|\badd\b.*\b(?:ingredients?|cheese|milk|seasoning|salt|pepper)\b|\bpour\b/i,
    techniqueId: "mix_combine",
  },
];

const NO_SUGGESTION =
  /\b(?:do\s+not|don['’]t|never|avoid|check\b|this\s+recipe\s+is\s+for|see\s+separate|pictured\s+with|serve|serving|store|storage|airtight|refrigerate|freeze|marinate|season|seasoning|taste|adjust|transfer|method\s+\d|note\s*\d|information|rinse|drain|greas(?:e|ing|ed)|brushing?|lined?|lining|assemble|assembling|layer(?:ing|ed)?|top\s+(?:with|the)\b|topping|spread(?:ing)?|smear(?:ing)?|drizzle|sprinkle|scatter|pour(?:ing)?\b[^.]{0,30}\b(?:over|onto|into)\b|tilt\s+pan|keep\s+warm|warm\s+place|day\s+before|make\s+ahead|pictured|for\s+greasing|uses\s+a\s+restaurant\s+trick|(?:mustard|cumin|fennel)\s+seeds?)\b/i;

/**
 * Suggest a Thermomix technique when a manual step's wording clearly describes
 * a convertible action and not an oven, deep-fry, chill, serving or negative
 * instruction.
 */
export function suggestThermomixTechnique(stepText: string): string | null {
  if (OFF_MACHINE_ACTION.test(stepText)) return null;
  if (NO_SUGGESTION.test(stepText)) return null;
  for (const suggestion of CONVERTIBLE_SUGGESTIONS) {
    if (suggestion.pattern.test(stepText)) return suggestion.techniqueId;
  }
  return null;
}

/** Only map a null technique to manual_offmachine when the step wording is clearly off-machine. */
export function isClearlyManualStep(stepText: string, note: string): boolean {
  return (
    CLEAR_MANUAL_STEP.test(stepText) || CLEAR_MANUAL_STEP.test(note) || isHandsOnOnlyStep(stepText)
  );
}

/**
 * Estimate how much of the bowl a recipe fills. Volume units count as measured;
 * wet mass counts by density; solid mass and countable pieces count with a
 * mixing/packing factor; non-convertible weights and whole birds/joints are not
 * ignored so genuinely large batches still warn.
 */
export function estimateRecipeVolumeMl(
  ingredients: ConvertibleRecipe["ingredients"],
  steps: string[] = []
): number {
  let totalMl = sumIngredientVolumeMl(ingredients);
  if (
    !ingredients.some(
      (ingredient) =>
        ingredient.unit === "whole" ||
        /\bwhole\s+(?:chicken|duck|turkey|goose|bird|fish|ham)\b|\b(?:joint|leg\s+of\s+lamb|shoulder\s+of\s+\w+|brisket)\b/i.test(
          `${ingredient.name} ${ingredient.notes ?? ""}`
        )
    )
  ) {
    const combined = steps.join(" ");
    if (
      /\bwhole\s+(?:chicken|duck|turkey|goose|bird|ham|fish)\b|\bjoint\s+of\s+\w+|\bleg\s+of\s+lamb\b/i.test(
        combined
      )
    ) {
      const grams = /\bturkey\b/i.test(combined)
        ? 4500
        : /\b(?:chicken|bird)\b/i.test(combined)
          ? 1400
          : /\b(?:ham|duck)\b/i.test(combined)
            ? 2000
            : 1500;
      totalMl += grams * 0.85;
    }
  }
  return totalMl;
}

function settingFromAi(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  library: TechniqueLibrary,
  aiTechniqueId: string | null,
  aiTimeSec: number | null,
  stepIndex: number,
  ingredientRefs: number[],
  stepText: string,
  context: { text: string; ingredients: string[] }
): ThermomixStepInput {
  const matched = aiTechniqueId ? resolveTechnique(aiTechniqueId, library, context) : undefined;
  const setting: ThermomixStepInput = {
    stepIndex,
    techniqueId: matched ? matched.id : aiTechniqueId,
  };
  const technique = matched ? techniqueSettingsFor(matched.id, model, library) : null;
  if (matched && technique) {
    if (technique.timeSec !== undefined) setting.timeSec = technique.timeSec;
    if (technique.temperature !== undefined) setting.temperature = technique.temperature;
    if (technique.speed !== undefined) setting.speed = technique.speed;
    if (technique.reverse !== undefined) setting.reverse = technique.reverse;
    if (technique.mode !== undefined) setting.mode = technique.mode;
    if (technique.accessory !== undefined) setting.accessory = technique.accessory;
    if (technique.turboPulseSec !== undefined) setting.turboPulseSec = technique.turboPulseSec;
    if (Object.keys(technique).length > 0 && aiTimeSec !== null && stepMentionsTime(stepText)) {
      setting.timeSec = aiTimeSec;
    }
    const refs = ingredientRefs.filter((ref) => ref < recipe.ingredients.length);
    if (refs.length) setting.ingredientRefs = refs;
  }
  return setting;
}

const MIXING_TECHNIQUES = new Set(["mix_combine", "mix_batter", "fold_reverse", "stir_gentle"]);
const MIXING_OR_BLENDING = new Set([
  "mix_combine",
  "mix_batter",
  "blend_smooth",
  "puree",
  "pulse_chop",
]);
const POST_PROCESS_FLAG = "post_process_fix";

/** Chocolate melting as the main action, excluding chocolate chips folded into batter. */
function isChocolateMeltText(lower: string): boolean {
  const chocolateMelt =
    /\bchocolate\b/.test(lower) &&
    ((/\bmelt(?:s|ing)?\b/.test(lower) &&
      /\bmelt(?:s|ing)?\b[^.]*\bchocolate\b|\bchocolate\b[^.]*\bmelt(?:s|ing)?\b/.test(lower)) ||
      /\bchocolate\b[^.]*\bmelted\b[^.]*\b(?:until|fully|completely)\b|\b(?:until|fully|completely)\b[^.]*\bmelted\b/.test(
        lower
      ) ||
      (/\b(?:until|fully|completely)\b[^.]*\bmelted\b/.test(lower) &&
        /\b(?:microwave|bursts?|heatproof|bowl)\b/.test(lower)));
  const chocolateChipsInBatter =
    /\bchocolate\s+(?:chips?|bits|drops?)\b/.test(lower) &&
    /\b(?:batter|dough|mixture|muffin|fold|stir|sprinkle|scatter)\b/.test(lower) &&
    !/\b(?:microwave|proof\s+bowl)\b/.test(lower);
  return chocolateMelt && !chocolateChipsInBatter;
}

/** Map an unknown technique id to the closest library technique, never leaving it unknown. */
function closestTechniqueForUnknown(
  unknownId: string,
  stepText: string,
  library: TechniqueLibrary,
  contextIngredients: string[]
): string {
  const lower = stepText.toLowerCase();
  const normalId = unknownId.toLowerCase().replace(/[\s-]+/g, "_");
  const context = { text: stepText, ingredients: contextIngredients };
  const resolved = resolveTechnique(unknownId, library, context);
  if (resolved) return resolved.id;
  const offMachine = isClearlyManualStep(stepText, "") || OFF_MACHINE_ACTION.test(stepText);
  const keepWarm = /\b(?:keep|keeping|hold|holding)\b[^.]{0,30}\bwarm\b/i.test(lower);
  if (normalId.startsWith("thicken")) {
    if (/\b(?:custard|cr[eè]me\s+anglaise|egg[-\s]?thickened|yolks?)\b/i.test(lower)) {
      return "custard_egg_sauce";
    }
    if (
      /\b(?:bechamel|b[eé]chamel|white\s+sauce|flour|roux|milk|cheese|starch|cornflour|cornstarch|sauce)\b/i.test(
        stepText
      )
    ) {
      return "bechamel_white_sauce";
    }
    return offMachine ? "manual_offmachine" : "simmer";
  }
  if (normalId === "warm_up" || normalId === "warmup") {
    if (offMachine || keepWarm) return "manual_offmachine";
    if (/\b(?:milk|cream)\b/i.test(lower)) return "warm_milk";
    return "simmer";
  }
  if (offMachine || keepWarm) return "manual_offmachine";
  const suggested = suggestThermomixTechnique(stepText);
  if (suggested && resolveTechnique(suggested, library, context)) return suggested;
  const idTokens = unknownId
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  const idCues: Array<{ token: RegExp; techniqueName: string }> = [
    { token: /^(?:saut|fry|sear|brown)/, techniqueName: "saute" },
    { token: /^(?:simmer|stew|boil|braise)/, techniqueName: "simmer" },
    { token: /^(?:chop|dice|mince)/, techniqueName: "chop_coarse" },
    { token: /^(?:blend|blitz|puree)/, techniqueName: "blend_smooth" },
    { token: /^melt/, techniqueName: "melt" },
    { token: /^(?:whisk|whip)/, techniqueName: "whip_cream" },
    { token: /^(?:mix|stir|fold|combine)/, techniqueName: "mix_combine" },
    { token: /^steam/, techniqueName: "steam_varoma" },
    { token: /^knead/, techniqueName: "knead_dough" },
  ];
  for (const cue of idCues) {
    if (idTokens.some((token) => cue.token.test(token))) {
      const match = resolveTechnique(cue.techniqueName, library, context);
      if (match) return match.id;
    }
  }
  for (const token of [unknownId, ...idTokens]) {
    const match = resolveTechnique(token, library, context);
    if (match) return match.id;
  }
  if (/\b(?:mix|stir|combine|whisk|fold)\b/i.test(lower)) return "mix_combine";
  if (/\b(?:chop|slice)\b/i.test(lower)) return "chop_coarse";
  return "manual_offmachine";
}

function maxStatedTimeSec(text: string): number | null {
  const times = timesInStepSeconds(text);
  return times.length ? times[times.length - 1]! : null;
}

/** Heated stock or water in a separate saucepan or kettle to keep warm stays off-machine. */
function isKeepWarmStockStep(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  if (/\b(?:milk|cream|butter|custard|cheese)\b/.test(lower)) return false;
  const stockOrWater = /\b(?:stock|broth|bouillon|water)\b/.test(lower);
  const separateVessel =
    /\b(?:saucepan|kettle|separate\s+(?:small\s+)?(?:pot|saucepan)|small\s+pot)\b/.test(lower);
  const keepWarm = /\b(?:keep|keeping|hold|holding)\b[^.]{0,30}\bwarm\b/.test(lower);
  const heating =
    /\b(?:heat(?:ing)?|warm(?:ing)?|bring|boil(?:ing)?|simmer(?:ing)?|almost\s+boiling)\b/.test(
      lower
    );
  return stockOrWater && separateVessel && keepWarm && heating;
}

/** Any heated cooking step that must not be treated as a cold mix. */
function isHeatedCookText(stepText: string): boolean {
  return /\b(?:heat|stove|stovetop|hob|simmer(?:ing)?|boil(?:ing)?|saucepan|skillet|casserole|frying\s+pan|fry\s+pan|microwave(?:d|s|ing)?|oven|bake(?:d|s|ing)?|roast(?:ed|ing)?|cook(?:ing|ed|s)?|stew(?:ing)?|brais(?:e|ing)|fry(?:ing)?|saut[eé](?:ing|ed)?)\b/i.test(
    stepText
  );
}

/** Cooking, heating and doneness words that make a wet-into-dry step a cooked dish, not a plain mix. */
const WET_INTO_DRY_COOKING_TEXT =
  /\b(?:heat(?:ed|ing|s)?|preheat(?:ed|ing)?|reheat(?:ed|ing)?|cook(?:ed|ing|s)?|simmer(?:ed|ing|s)?|boil(?:ed|ing|s)?|saut[eé](?:ed|ing|s)?|stir[\s-]?fr(?:y|ied|ying)|fry|fried|frying|brown(?:ed|ing|s)?|sear(?:ed|ing|s)?|reduce(?:d|s|ing)?|absorb(?:ed|s|ing)?|evaporat(?:e|ed|es|ing)|toast(?:ed|ing|s)?|soften(?:ed|ing|s)?|tender|roast(?:ed|ing|s)?|steam(?:ed|ing|s)?|bake(?:d|s|ing)?|grill(?:ed|ing|s)?|broil(?:ed|ing|s)?|microwave(?:d|s|ing)?|stew(?:ed|ing|s)?|brais(?:e|ed|es|ing)|poach(?:ed|ing|s)?|thicken(?:ed|ing|s)?|caramelis(?:e|ed|es|ing)|carameliz(?:e|ed|es|ing)|melt(?:ed|s|ing)?|warm(?:ed|ing|s)?|stove|stovetop|hob|saucepan|skillet|frying[\s-]pan|fry[\s-]pan|casserole|stockpot|pot)\b/i;

/** Rice, grains and stock absorption steps never use the plain wet-into-dry mix guard. */
const WET_INTO_DRY_GRAIN_TEXT =
  /\b(?:rice|arborio|risotto|grains?|barley|stock|broth|bouillon|ladle(?:s|fuls?)?)\b/i;

/** A pot-cooking step with a stated cooking time that was drafted as mixing is a simmer. */
function isPotCookStepText(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  if (
    /\b(?:oven|bake|baking|baked|roast(?:ed|ing)?|grill(?:ed|ing)?|microwave|refrigerat\w*|chill(?:ed|ing)?|freez\w*|deep[\s-]?fr(?:y|ies|ying|ied)|custard|milk|cream|slow\s+cooker|yoghurt|porridge)\b/.test(
      lower
    )
  ) {
    return false;
  }
  const vessel = /\b(?:pot|saucepan|skillet|casserole|dutch\s+oven|stockpot)\b/.test(lower);
  const heat = /\b(?:heat|stove|stovetop|hob|simmer|boil)\b/.test(lower);
  const cookVerb =
    /\b(?:cook(?:ing|ed|s)?|simmer(?:ing)?|boil(?:ing)?|stew(?:ing)?|brais(?:e|ing))\b/.test(lower);
  const food =
    /\b(?:florets?|broccoli|soup|vegetables?|potato(?:es)?|stew|pot|stock|broth|water|pasta|rice|beans?|lentils?|dal|dahl|chickpeas?|greens?|carrots?|onions?)\b/.test(
      lower
    );
  const cookingTime = timesInStepSeconds(stepText).some((value) => value >= 60 && value <= 7200);
  return vessel && heat && cookVerb && food && cookingTime;
}

const BREAD_MACHINE_LOADING_VERB =
  /\b(?:add(?:ed|ing|s)?|put|place(?:d|s)?|pour(?:ed|ing|s)?|sprinkle(?:d|s)?|scatter(?:ed|s)?|spread(?:ing)?|arrange(?:d|s)?|make\s+a\s+(?:small\s+)?well)\b/i;
const BREAD_MACHINE_REAL_ACTION =
  /\b(?:knead(?:ing|ed)?|mix(?:ing|ed)?|stir(?:ring|red)?|blend(?:ing|ed)?|blitz(?:ing|ed)?|beat(?:ing|en)?|whisk(?:ing|ed)?|fold(?:ing|ed)?|chop(?:ping|ped)?|cook(?:ing|ed)?|heat(?:ing|ed)?|boil(?:ing|ed)?|simmer(?:ing|ed)?|saut[eé](?:ing|ed)?|fry|frying|fried|bake|baking|baked|roast|grill|melt|steam|whip|emulsif(?:y|ied|ying)|process|grind|mill|mash)\b/i;

/** Loading or adding ingredients to a bread-machine pan is manual; the machine mixes later in its cycle. */
function isBreadMachineLoadingStep(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  if (BREAD_MACHINE_REAL_ACTION.test(lower)) return false;
  if (/\b(?:select|choose|press|watch|remove|cool|slice|serve|bake)\b/.test(lower)) return false;
  return (
    BREAD_MACHINE_LOADING_VERB.test(lower) &&
    /\b(?:bread\s*pan|bread\s*(?:machine|maker)|pan|machine|liquid|flour|yeast|sugar|salt|water|milk|butter|ingredients?)\b/.test(
      lower
    )
  );
}

const PREP_PLACEMENT_ACTION =
  /\b(?:heat(?:ing|ed)?|reheat(?:ing|ed)?|warm(?:ing|ed)?|cook(?:ing|ed|s)?|boil(?:ing|ed)?|simmer(?:ing|ed)?|fry|frying|fried|saut[eé](?:ing|ed)?|brown(?:ing|ed)?|sear(?:ing|ed)?|bake|baking|baked|roast(?:ing|ed)?|grill(?:ing|ed)?|broil(?:ing|ed)?|microwave(?:d|s|ing)?|melt(?:ing|ed|s)?|blend(?:ing|ed)?|blitz(?:ing|ed)?|pur[eé]e(?:d|ing)?|process(?:ing|ed)?|mix(?:ing|ed|es)?|stir(?:ring|red)?|whisk(?:ing|ed)?|beat(?:ing|en)?|whip(?:ping|ped)?|fold(?:ing|ed)?|chop(?:ping|ped)?|dice(?:d|s|ing)?|minc(?:e|ed|ing)|slice(?:d|s|ing)?|grat(?:e|ed|ing)|grind(?:ing|ed)?|mill(?:ing|ed)?|mash(?:ing|ed|es)?|knead(?:ing|ed)?|steam(?:ing|ed)?|emulsif(?:y|ied|ying)|thicken(?:ing|ed)?|reduce(?:d|s|ing)?|caramelis(?:e|ed|ing)?|carameliz(?:e|ed|ing)?|toast(?:ing|ed)?|poach(?:ing|ed)?|dissolve(?:d|s|ing)?|serve(?:d|s|ing)?|drain(?:ed|ing)?|rinse(?:d|s|ing)?|strain(?:ed|ing)?|rise|rising|prove|proving|proof|ferment(?:ing|ed)?)\b/i;

/** Prep-only placement (into a pot with water or a tall stick-blender container) is manual; the next step cooks. */
function isPrepOnlyPlacementStep(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  if (timesInStepSeconds(stepText).length > 0) return false;
  if (/\b(?:°c|°f|degrees?|varoma|speed|thermomix)\b/.test(lower)) return false;
  if (PREP_PLACEMENT_ACTION.test(lower)) return false;
  const places = /\b(?:place|put|placing|putting)\b/.test(lower);
  const container = /\b(?:container|jug|jar)\b/.test(lower);
  const potWithWater =
    /\b(?:pot|saucepan|dutch\s+oven|casserole)\b/.test(lower) &&
    /\b(?:water|stock|broth)\b/.test(lower);
  return places && (container || potWithWater);
}

/** Keep-warm, resting, storage and serving steps stay manual; never turn them into mash or a simmer. */
const KEEP_WARM_OR_SERVE_TEXT =
  /\b(?:keep\s+warm|keeping\s+warm|warm\s+place|over\s+a\s+pot|over\s+hot\s+water|boiling\s+hot\s+water|keep\s+(?:the\s+)?water\s+hot|slow\s+cooker[^.]{0,20}warm|on\s+warm\s+setting|up\s+to\s+\d+\s+hours?|rest(?:ing)?\b|leave\s+for\s+\d|stand\s+for\s+\d|storage|store\s+(?:in|the|for)|day\s+before|make\s+ahead|serve|serving|transfer\s+to\s+(?:a\s+)?serving|cling\s+wrap|cover\s+bowl\s+tightly|reheat(?:ing|ed)?|warm\s+(?:through|until|gently))\b/i;

function negatedMash(lower: string): boolean {
  return (
    /\b(?:do\s+not|don['’]t|never|avoid|no\s+need\s+to)\b[^.]{0,30}\bmash(?:ed|es|ing)?\b/.test(
      lower
    ) || /\bmash(?:ed|es|ing)?\b[^.]{0,15}\bnot\s+(?:required|needed|desired|yet)\b/.test(lower)
  );
}

/** "Mash" as an action (mash well / mash the potatoes), not the food noun ("with mash"). */
function mashAsAction(lower: string): boolean {
  if (
    /\b(?:the|a|an|your|this|that|some|leftover|of|with|over|onto|into|for)\s+mash\b/.test(lower)
  ) {
    return false;
  }
  return (
    /\b(?:to|then|and|gently|lightly|well|until|just)\s+mash\b/.test(lower) ||
    /\bmash\s+(?:well|the\s+(?:potatoes?|vegetables?|mixture|ingredients?)|them\b|it\b|until\s+(?:smooth|soft|combined)|together\b|thoroughly\b|smooth\b|roughly\b|lightly\b|gently\b|for\s+\d+|with\s+(?:a\s+)?(?:fork|masher|potato\s+masher))\b/.test(
      lower
    ) ||
    /\bmash\s+(?:potatoes?|vegetables?)\b/.test(lower)
  );
}

function isHollandaisePourText(lower: string): boolean {
  if (
    !/\b(?:pour|drizzle|stream)\b/.test(lower) ||
    !/\bbutter\b/.test(lower) ||
    !/\b(?:eggs?|yolks?)\b/.test(lower)
  ) {
    return false;
  }
  if (
    /\b(?:serve|serving|store|storage|keep\s+warm|adjust|taste|over\s+the|on\s+top|scrambl\w*|omelet\w*|flour|sugar|batter|dough|cake|muffin|cocoa|chocolate|vanilla)\b/.test(
      lower
    )
  ) {
    return false;
  }
  return (
    /\byolks?\b/.test(lower) ||
    /\b(?:blend|blitz|whisk|stick|processor|running|while|motor)\b/.test(lower)
  );
}

interface TargetedConversion {
  techniqueId: string;
  text: string;
  subSteps?: Array<{ techniqueId: string; text: string }>;
  shortTimeFromText?: boolean;
  preferRecipeTime?: boolean;
  accessory?: string;
}

function recipeContextText(recipe: ConvertibleRecipe): string {
  return [
    recipe.title,
    ...(recipe.steps ?? []),
    ...(recipe.ingredients ?? []).map((ingredient) => ingredient.name),
  ].join(" ");
}

function inferHollandaiseConversion(
  recipe: ConvertibleRecipe,
  stepText: string,
  currentTechniqueId: string | null
): TargetedConversion | null {
  const lower = stepText.toLowerCase();
  const titleContext = `${recipe.title} ${stepText}`.toLowerCase();
  const pourStep = isHollandaisePourText(lower);
  const hollandaiseRecipe =
    /\bhollandaise\b/.test(titleContext) ||
    (recipe.steps ?? []).some((text) => isHollandaisePourText(text.toLowerCase()));
  if (!hollandaiseRecipe && !pourStep) return null;
  const servingOrAdjust = /\b(?:serve|serving|store|storage|keep\s+warm|adjust|taste)\b/.test(
    lower
  );
  const pourRule =
    pourStep ||
    (hollandaiseRecipe &&
      !servingOrAdjust &&
      !/\b(?:flour|sugar|batter|dough|cake|muffin)\b/.test(lower) &&
      /\b(?:pour|drizzle|stream)\b/.test(lower) &&
      /\bbutter\b/.test(lower) &&
      (/\b(?:eggs?|yolks?)\b/.test(lower) ||
        /\b(?:blend|blitz|whisk|stick|processor|running|while|motor)\b/.test(lower)));
  if (pourRule) {
    return {
      techniqueId: "hollandaise",
      text: "Emulsify the warm butter into the yolks with the butterfly at about 80 °C.",
    };
  }
  const mixesYolks =
    /\b(?:yolks?|eggs?)\b/.test(lower) &&
    /\b(?:whisk|mix|blend|blitz|combine|process|stir|beat)\b/.test(lower) &&
    !/\bbutter\b/.test(lower) &&
    !/\b(?:thick|thin|adjust|taste|season|serve|use|store)\b/.test(lower);
  const mixesSeasoningsInHollandaise =
    hollandaiseRecipe &&
    /\b(?:lemon|water|salt|mustard|cayenne)\b/.test(lower) &&
    /\b(?:whisk|mix|blend|blitz|combine|process|stir|beat)\b/.test(lower) &&
    !/\bbutter\b/.test(lower) &&
    !/\b(?:thick|thin|adjust|taste|season|serve|use|store)\b/.test(lower);
  if (mixesYolks || mixesSeasoningsInHollandaise) {
    return {
      techniqueId: "mix_combine",
      text: "Combine the yolks and seasonings in the bowl.",
      shortTimeFromText: true,
      accessory: "butterfly",
    };
  }
  if (/\bmelt\b/.test(lower) && /\bbutter\b/.test(lower)) {
    if (currentTechniqueId === "melt_butter") return null;
    return {
      techniqueId: "melt_butter",
      text: "Melt the butter gently in the Thermomix.",
    };
  }
  if (
    /\b(?:blitz|blend|whisk)\b/.test(lower) &&
    /\b(?:further|seconds?|stick|blender|butter|yolks?|eggs?|sauce)\b/.test(lower) &&
    !/\b(?:adjust|thick|thin|season|serve|use)\b/.test(lower)
  ) {
    return {
      techniqueId: "hollandaise",
      text: "Finish the emulsion with the butterfly at about 80 °C.",
      shortTimeFromText: true,
    };
  }
  return null;
}

function inferTargetedConversion(
  recipe: ConvertibleRecipe,
  stepText: string,
  currentTechniqueId: string | null,
  sourceStepIndexes: number[] = []
): TargetedConversion | null {
  const firstIndex = sourceStepIndexes.length ? Math.min(...sourceStepIndexes) : -1;
  const lastIndex = sourceStepIndexes.length ? Math.max(...sourceStepIndexes) : -1;
  if (sourceStepIndexes.some((index) => isTadkaTemperingStep(recipe, index))) return null;
  const hollandaise = inferHollandaiseConversion(recipe, stepText, currentTechniqueId);
  if (hollandaise) return hollandaise;
  if (currentTechniqueId !== null && currentTechniqueId !== "manual_offmachine") return null;
  const lower = stepText.toLowerCase();
  const context = `${recipe.title} ${stepText}`.toLowerCase();
  const fullRecipeText = contextTextLower(recipe);

  // A dal's pan-fried aromatics stay convertible even when the AI marks the step manual.
  const dalCookingStep =
    /\b(?:dal|dahl|lentil|tadka|tarka)\b/.test(fullRecipeText) &&
    /\b(?:fry|fried|frying|saut[eé]|cook(?:ing)?)\b/.test(lower) &&
    !/\b(?:soak|rinse|drain|simmer|boil|lentil|water|tumeric|turmeric|serve|garnish|pour|tadka|tarka|spices?\s+burn|garam|season|adjust\s+salt|salt\s+if)\b/.test(
      lower
    );
  if (dalCookingStep) {
    return {
      techniqueId: "saute",
      text: "Sauté the aromatics in the Thermomix instead of the saucepan.",
      shortTimeFromText: true,
    };
  }

  // Chicken cooked in a fry pan converts to a Thermomix sauté when the AI leaves it manual.
  const chickenPanStep =
    /\bchicken\b/.test(lower) &&
    /\b(?:fry\s*pan|frying\s+pan|skillet|large\s+pan)\b/.test(lower) &&
    /\b(?:place|add|cook|fry|brown|saut[eé]|heat)\b/.test(lower) &&
    !/\b(?:deep[\s-]?fr|oven|bake|grill|microwave|serve|garnish|tadka)\b/.test(lower);
  if (chickenPanStep && /\b(?:cook|fry|brown|saut[eé])\b/.test(lower)) {
    return {
      techniqueId: "saute",
      text: "Cook the chicken in the Thermomix instead of the fry pan.",
      shortTimeFromText: true,
    };
  }

  if (isChocolateMeltText(lower)) {
    const alsoButtercream =
      /\b(?:buttercream|frosting)\b/.test(lower) ||
      (/\b(?:beat|mix)\b/.test(lower) && /\b(?:icing sugar|butter|spread)\b/.test(lower));
    return {
      techniqueId: "melt_chocolate",
      text: "Melt the chocolate in the Thermomix instead of the microwave or bowl.",
      ...(alsoButtercream
        ? { subSteps: [{ techniqueId: "mix_combine", text: "Mix the buttercream in the bowl." }] }
        : {}),
    };
  }

  const ingredientText = recipe.ingredients
    .map((ingredient) => ingredient.name)
    .join(" ")
    .toLowerCase();
  const neighbourText = [
    firstIndex > 0 ? (recipe.steps?.[firstIndex - 1] ?? "") : "",
    lastIndex >= 0 ? (recipe.steps?.[lastIndex + 1] ?? "") : "",
  ]
    .join(" ")
    .toLowerCase();
  const caramelContext = /\b(?:caramel|condensed\s+milk)\b/.test(
    `${recipe.title} ${stepText} ${neighbourText} ${ingredientText}`.toLowerCase()
  );
  const dryCaramelOrToffee =
    /\b(?:dry\s+caramel|toffee|sugar\s+work|caramelis(?:e|ed|ing)\s+sugar)\b/.test(
      contextTextLower(recipe)
    );
  const caramelFinishingStep =
    /\b(?:pour\s+(?:over|onto|into)|spread(?:ing)?|tilt\s+pan|smear|drizzle|scatter|sprinkle|assemble|layer(?:ing)?)\b/.test(
      lower
    ) ||
    /\b(?:bake|baking|baked|oven|preheat|refrigerat(?:e|ing|ed)|chill(?:ing|ed)?|freez(?:e|ing)|cool(?:ing|ed)?|let\s+(?:it|the\s+\w+)\s+cool)\b/.test(
      lower
    );
  const caramelCookingStep =
    caramelContext &&
    !dryCaramelOrToffee &&
    !caramelFinishingStep &&
    /\b(?:saucepan|simmer(?:ing)?|bubbles?|whisk\s+constantly|boil(?:ing)?|cook(?:ing)?|medium(?:\s+low)?\s+heat|low\s+heat|stir(?:ring)?\s+(?:constantly|until)|until\s+thick|thicken)\b/.test(
      lower
    ) &&
    /\b(?:butter|sugar|condensed\s+milk|vanilla)\b/.test(lower);
  if (caramelCookingStep) {
    return {
      techniqueId: "cook_caramel",
      text: "Cook the caramel in the Thermomix while stirring.",
    };
  }

  if (/\b(?:mayonnaise|mayo)\b/.test(context)) {
    if (
      /\boil\b/.test(lower) &&
      /\b(?:slowly|gradually|thin\s+stream|thin\s+steady\s+stream|drizzle|motor\s+running|while\s+(?:whisk|blend|process|running)|gradually\s+add)\b/.test(
        lower
      ) &&
      !/\b(?:store|airtight|transfer|taste|season|adjust)\b/.test(lower)
    ) {
      return {
        techniqueId: "emulsify",
        text: "Emulsify the mayonnaise while adding the oil slowly.",
      };
    }
    if (
      /\b(?:yolks?|eggs?)\b/.test(lower) &&
      /\b(?:lemon|salt|mustard|water)\b/.test(lower) &&
      /\b(?:place|combine|whisk|mix|process|blend|blitz)\b/.test(lower) &&
      !/\boil\b/.test(lower)
    ) {
      return {
        techniqueId: "mix_combine",
        text: "Combine the yolks, lemon and seasoning in the bowl.",
      };
    }
    if (
      /\b(?:process|blend|blitz)\b/.test(lower) &&
      /\b(?:food\s+processor|blender|stick\s+blender)\b/.test(lower) &&
      /\b(?:yolks?|egg|oil)\b/.test(lower)
    ) {
      return {
        techniqueId: "emulsify",
        text: "Use the Thermomix bowl instead of the blender or food processor.",
      };
    }
  }

  if (/\b(?:custard|creme anglaise|crème anglaise)\b/.test(context)) {
    if (
      /\b(?:store|fridge|refrigerate|freeze|serve|strain|split|scrape|discard|remove from heat)\b/.test(
        lower
      ) &&
      !/\b(?:cook|whisk|heat|pour|simmer)\b/.test(lower)
    ) {
      return null;
    }
    if (
      /\b(?:cream|milk)\b/.test(lower) &&
      /\b(?:heat|simmer|warm|saucepan|until)\b/.test(lower) &&
      !/\b(?:pour|eggs?|yolks?)\b/.test(lower) &&
      !/\bcustard\b/.test(lower)
    ) {
      return {
        techniqueId: "warm_milk",
        text: "Heat the milk and cream in the Thermomix instead of the saucepan.",
      };
    }
    if (
      /\b(?:yolks?|eggs?)\b/.test(lower) &&
      /\bsugar\b/.test(lower) &&
      /\b(?:whisk|beat|mix|place|combine)\b/.test(lower) &&
      !/\b(?:milk|cream|pan)\b/.test(lower)
    ) {
      return {
        techniqueId: "mix_combine",
        text: "Whisk the yolks and sugar in the bowl.",
        preferRecipeTime: true,
      };
    }
    if (
      /\b(?:pour|whisk)\b/.test(lower) &&
      /\bmilk\b/.test(lower) &&
      /\b(?:eggs?|yolks?)\b/.test(lower)
    ) {
      return {
        techniqueId: "emulsify",
        text: "Temper the warm milk into the yolks while whisking.",
      };
    }
    if (
      /\b(?:cook|heat|whisk|stir|thicken)\b/.test(lower) &&
      /\b(?:custard|coat(?:s)?\s+the\s+back|coats?\s+(?:a\s+|the\s+)?spoon|thicken)\b/.test(
        lower
      ) &&
      !/\b(?:store|fridge|serve|remove from heat|discard|scrape)\b/.test(lower)
    ) {
      return {
        techniqueId: "custard_egg_sauce",
        text: "Cook the custard gently in the Thermomix.",
      };
    }
  }

  if (
    (/\b(?:buttercream|frosting)\b/.test(context) ||
      (/\bicing\s+sugar\b/.test(lower) && /\bbutter\b/.test(lower))) &&
    /\b(?:beat|mix|cream|whisk)\b/.test(lower) &&
    /\b(?:butter|icing sugar|sugar|spread|chocolate|cocoa)\b/.test(lower) &&
    !/\b(?:sandwich|assemble|decorate|serve|pile)\b/.test(lower)
  ) {
    return {
      techniqueId: "mix_combine",
      text: "Mix the buttercream in the Thermomix bowl.",
    };
  }

  if (
    /\b(?:blend|blitz)\b/.test(lower) &&
    /\b(?:marinade|sauce|food\s+processor|blender)\b/.test(lower) &&
    /\b(?:optional|smooth)\b/.test(lower) &&
    !/\bsoup\b/.test(lower)
  ) {
    return {
      techniqueId: "blend_smooth",
      text: "Blend the marinade or sauce smoothly in the Thermomix.",
    };
  }

  // Stovetop potato boiling is a machine simmer step; drain, keep-warm and serving stay manual.
  const stovetopPotatoes =
    /\bpotato(?:es)?\b/.test(lower) &&
    /\b(?:boil(?:ing)?|simmer(?:ing)?|cook)\b/.test(lower) &&
    /\b(?:until\s+(?:very\s+)?(?:soft|tender)|fork|fall(?:ing)?\s+apart|simmer(?:ing)?\s+rapidly|bring\s+to\s+(?:a\s+|the\s+)?boil)\b/.test(
      lower
    ) &&
    !/\b(?:oven|bake|roast|microwave|mash|salad|fry|frying|crisp|gratin|deep[\s-]?fr)\b/.test(
      lower
    ) &&
    !KEEP_WARM_OR_SERVE_TEXT.test(stepText);
  if (stovetopPotatoes) {
    return {
      techniqueId: "simmer",
      text: "Simmer the potatoes in water at 100 °C, reverse, speed 1.",
      preferRecipeTime: true,
    };
  }

  return null;
}

function preferredRecipeTimeSec(
  stepText: string,
  existingTimeSec: number | undefined,
  fallbackTimeSec: number | undefined
): number | undefined {
  const stated = timesInStepSeconds(stepText);
  if (existingTimeSec !== undefined && existingTimeSec > 0) {
    if (!stated.length || stated.some((value) => Math.abs(value - existingTimeSec) <= 5)) {
      return existingTimeSec;
    }
    return existingTimeSec;
  }
  if (stated.length) return stated[stated.length - 1];
  return fallbackTimeSec;
}

function settingWithTechnique(
  model: ThermomixModel,
  setting: ThermomixStepInput,
  techniqueId: string,
  library: TechniqueLibrary,
  stepText: string,
  options: { preferRecipeTime?: boolean; shortTimeFromText?: boolean } = {}
): ThermomixStepInput {
  const matched = resolveTechnique(techniqueId, library, { text: stepText });
  const canonicalId = matched?.id ?? techniqueId;
  const defaults = matched ? techniqueSettingsFor(matched.id, model, library) : null;
  const next: ThermomixStepInput = { ...setting, techniqueId: canonicalId };
  for (const key of [
    "timeSec",
    "temperature",
    "speed",
    "reverse",
    "mode",
    "accessory",
    "turboPulseSec",
  ] as const) {
    delete (next as unknown as Record<string, unknown>)[key];
  }
  if (defaults) {
    for (const key of [
      "timeSec",
      "temperature",
      "speed",
      "reverse",
      "mode",
      "accessory",
      "turboPulseSec",
    ] as const) {
      const value = defaults[key];
      if (value !== undefined) {
        (next as unknown as Record<string, unknown>)[key] = value;
      }
    }
  }
  if (options.shortTimeFromText) {
    const stated = timesInStepSeconds(stepText);
    if (stated.length && stated[stated.length - 1]! <= 60) {
      next.timeSec = stated[stated.length - 1]!;
    }
  } else if (options.preferRecipeTime) {
    const chosen = preferredRecipeTimeSec(stepText, setting.timeSec, next.timeSec);
    if (chosen !== undefined) next.timeSec = chosen;
    else delete next.timeSec;
  }
  return next;
}

function subStepWithTechnique(
  model: ThermomixModel,
  techniqueId: string,
  text: string,
  library: TechniqueLibrary
): ThermomixSubStepInput {
  const matched = resolveTechnique(techniqueId, library, { text });
  const canonicalId = matched?.id ?? techniqueId;
  const defaults = (matched ? techniqueSettingsFor(matched.id, model, library) : null) ?? {};
  const sub: ThermomixSubStepInput = { techniqueId: canonicalId };
  for (const key of [
    "timeSec",
    "temperature",
    "speed",
    "reverse",
    "mode",
    "accessory",
    "turboPulseSec",
  ] as const) {
    const value = defaults[key];
    if (value !== undefined) {
      (sub as unknown as Record<string, unknown>)[key] = value;
    }
  }
  sub.text = text;
  return sub;
}

const SAVOURY_WET_RESIDUE =
  /\b(?:onions?|garlic|herbs?|parsley|basil|coriander|thyme|chilli|chillies?|curry|soup|stew|sauce|stock|broth|bouillon|oil|butter|milk|cream|eggs?|yoghurt|yogurt|vinegar|wine|meat|beef|chicken|pork|lamb|fish|tomato(?:es)?|vegetables?|carrots?|celery|mushrooms?|cheese|coconut|passata|pur[eé]e|liquid|marinade|dressing|roux|b[eé]chamel)\b/i;
const SAVOURY_BASE_TECHNIQUES = new Set([
  "simmer",
  "saute",
  "risotto",
  "cook_roux",
  "bechamel_white_sauce",
  "stir_gentle",
  "brown_meat",
  "caramelise_onions",
]);
const DRY_SWEET_TECHNIQUES = new Set(["mill_grind", "whip_egg_whites", "whip_cream", "mix_batter"]);
const DRY_OR_COLD_PREP_TECHNIQUES = new Set([
  "chop_coarse",
  "chop_fine",
  "pulse_chop",
  "grate",
  "mill_grind",
  "whip_egg_whites",
  "whip_cream",
  "mix_batter",
  "mix_combine",
]);
const STEAM_COMPONENT =
  /\b(?:rice|broccoli|broccolini|carrots?|potato(?:es)?|beans?|peas|corn|cauliflower|zucchini|courgette|cabbage|spinach|kale|asparagus|pumpkin|squash|fish|salmon|chicken|dumplings?|pierogi|gyoza|wontons?|eggs?|prawns?|shrimp)\b/i;

function isAdviceBowlStep(step: ThermomixStepInput): boolean {
  return step.techniqueId !== null && step.techniqueId !== "manual_offmachine";
}

function techniqueForAdvice(
  step: ThermomixStepInput,
  stepText: string,
  library: TechniqueLibrary
): string | null {
  if (step.techniqueId === null) return null;
  return resolveTechnique(step.techniqueId, library, { text: stepText })?.id ?? step.techniqueId;
}

function isDrySweetTarget(techniqueId: string | null, text: string): boolean {
  if (techniqueId && DRY_SWEET_TECHNIQUES.has(techniqueId)) return true;
  const lower = text.toLowerCase();
  if (
    /\b(?:mill|grind|grinding|powder)\b[^.]{0,50}\b(?:sugar|spices?|cinnamon|peppercorns?|nuts?|seeds?|coffee)\b/.test(
      lower
    )
  )
    return true;
  if (/\b(?:whip|beat|whisk)\b[^.]{0,40}\b(?:egg\s*whites?|cream)\b/.test(lower)) return true;
  if (
    /\b(?:sweet|cake|muffin|cupcake|pancake|batter)\b/.test(lower) &&
    /\b(?:batter|mix|beat|whisk)\b/.test(lower)
  )
    return true;
  return false;
}

function hasWetSavouryResidue(
  techniqueId: string | null,
  text: string,
  ingredients: string
): boolean {
  if (techniqueId && DRY_OR_COLD_PREP_TECHNIQUES.has(techniqueId)) {
    if (techniqueId !== "mix_combine") return false;
    return (
      SAVOURY_WET_RESIDUE.test(`${text} ${ingredients}`) &&
      /\b(?:wet|sauce|stock|oil|butter|milk|cream|egg|onion|garlic|herb)\b/i.test(
        `${text} ${ingredients}`
      )
    );
  }
  if (techniqueId && SAVOURY_BASE_TECHNIQUES.has(techniqueId)) return true;
  return SAVOURY_WET_RESIDUE.test(`${text} ${ingredients}`);
}

function isSavouryBaseStep(techniqueId: string | null, text: string): boolean {
  if (isDrySweetTarget(techniqueId, text)) return false;
  if (techniqueId && SAVOURY_BASE_TECHNIQUES.has(techniqueId)) return true;
  return /\b(?:soup|stew|curry|sauce|casserole|rag[uù]|dal|dahl|chilli|broth|gravy)\b/i.test(text);
}

function applyStepAdvice(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  rawSteps: ThermomixStepInput[],
  library: TechniqueLibrary
): ThermomixStepInput[] {
  const steps = rawSteps.map((step) => ({ ...step }));
  const textFor = (step: ThermomixStepInput) => stepInspectionText(recipe, step);
  const refsText = (step: ThermomixStepInput) =>
    (step.ingredientRefs ?? [])
      .map((ref) => recipe.ingredients[ref]?.name ?? "")
      .filter(Boolean)
      .join(" ");

  // Cleaning notes: compare each bowl step with the previous bowl step.
  let previousBowl: { techniqueId: string | null; text: string; ingredients: string } | null = null;
  for (const step of steps) {
    if (isContinuationStep(step)) continue;
    const stepText = textFor(step);
    const techniqueId = techniqueForAdvice(step, stepText, library);
    if (!isAdviceBowlStep(step) || techniqueId === null) {
      delete step.cleaningNote;
      continue;
    }
    const ingredients = refsText(step);
    if (previousBowl) {
      if (
        isDrySweetTarget(techniqueId, stepText) &&
        hasWetSavouryResidue(previousBowl.techniqueId, previousBowl.text, previousBowl.ingredients)
      ) {
        step.cleaningNote = "Rinse and dry the bowl thoroughly before this step";
      } else if (
        isSavouryBaseStep(techniqueId, stepText) &&
        isSavouryBaseStep(previousBowl.techniqueId, previousBowl.text)
      ) {
        step.cleaningNote = "No need to clean the bowl";
      } else if (!step.cleaningNote) {
        delete step.cleaningNote;
      }
    } else {
      delete step.cleaningNote;
    }
    previousBowl = { techniqueId, text: stepText, ingredients };
  }

  // Varoma / simmering-basket opportunities while the bowl cooks at 100 °C or above.
  const bowl = estimateBowlCapacity(recipe.ingredients, recipe.steps, model, 1, recipe.servings);
  const overCapacity = bowl.exceedsCapacity;
  const candidateFor = (
    step: ThermomixStepInput
  ): { ok: boolean; techniqueId: string | null; text: string; component: string | null } => {
    const stepText = textFor(step);
    const techniqueId = techniqueForAdvice(step, stepText, library);
    const modeKey = String(step.mode ?? "")
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    const speedText = String(step.speed ?? "");
    const speedNumber = speedText ? Number(speedText) : null;
    const highSpeed =
      speedText.toLowerCase() === "turbo" ||
      (speedNumber !== null && Number.isFinite(speedNumber) && speedNumber > 2);
    const forbiddenTechnique =
      techniqueId === "knead_dough" ||
      techniqueId === "blend_smooth" ||
      techniqueId === "puree" ||
      techniqueId === "pulse_chop" ||
      modeKey === "dough" ||
      modeKey === "blend";
    const hot =
      step.temperature === "varoma" ||
      (typeof step.temperature === "number" && step.temperature >= 100) ||
      modeKey === "steaming" ||
      techniqueId === "steam_varoma" ||
      techniqueId === "steam_basket" ||
      (techniqueId !== null &&
        SAVOURY_BASE_TECHNIQUES.has(techniqueId) &&
        (step.timeSec ?? 0) > 0 &&
        step.temperature === undefined);
    if (step.techniqueId === null || step.techniqueId === "manual_offmachine")
      return { ok: false, techniqueId, text: stepText, component: null };
    if (overCapacity || highSpeed || forbiddenTechnique || !hot)
      return { ok: false, techniqueId, text: stepText, component: null };
    if (!(typeof step.timeSec === "number" && step.timeSec > 0))
      return { ok: false, techniqueId, text: stepText, component: null };
    const stepTokens = new Set(
      stepText
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 3)
        .map((word) => word.replace(/s$/, ""))
    );
    const refs = new Set(step.ingredientRefs ?? []);
    let component: string | null = null;
    for (let index = 0; index < recipe.ingredients.length; index += 1) {
      if (refs.has(index)) continue;
      const ingredient = recipe.ingredients[index]!;
      const name = ingredient.name.trim();
      if (!name || !STEAM_COMPONENT.test(name)) continue;
      const tokens = name
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter((word) => word.length >= 3)
        .map((word) => word.replace(/s$/, ""));
      if (tokens.some((token) => stepTokens.has(token))) continue;
      const separate = recipe.steps.some((other, otherIndex) => {
        if (thermomixSourceStepIndexes(step).includes(otherIndex)) return false;
        const lower = other.toLowerCase();
        return (
          tokens.some((token) => lower.includes(token)) &&
          /\b(?:steam|steamer|boil|simmer|cook|warm|rice|dumpling|fish|chicken|vegetable|serve)\b/i.test(
            lower
          )
        );
      });
      if (!separate) continue;
      component = name;
      break;
    }
    if (!component) return { ok: false, techniqueId, text: stepText, component: null };
    return { ok: true, techniqueId, text: stepText, component };
  };

  let suggestionAdded = false;
  const priorRefs = new Set<number>();
  const priorTokens = new Set<string>();
  const tokenize = (text: string) =>
    text
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length >= 3)
      .map((word) => word.replace(/s$/, ""));
  const stepTexts = new Map<ThermomixStepInput, string>();
  for (const step of steps) stepTexts.set(step, textFor(step));
  // Recompute candidates with prior bowl contents excluded from separate components.
  const candidateForWithPrior = (step: ThermomixStepInput) => {
    const candidate = candidateFor(step);
    if (!candidate.ok || !candidate.component) return candidate;
    const componentIndex = recipe.ingredients.findIndex(
      (ingredient) => ingredient.name.trim() === candidate.component
    );
    if (componentIndex >= 0 && priorRefs.has(componentIndex)) {
      return { ...candidate, ok: false, component: null };
    }
    const componentTokens = tokenize(candidate.component);
    if (componentTokens.some((token) => priorTokens.has(token))) {
      return { ...candidate, ok: false, component: null };
    }
    return candidate;
  };
  for (const step of steps) {
    if (isContinuationStep(step)) continue;
    const candidate = candidateForWithPrior(step);
    if (!candidate.ok) {
      delete step.varomaSuggestion;
    } else if (suggestionAdded) {
      // Keep a valid AI suggestion on later safe steps, otherwise leave one suggestion per recipe.
      if (!step.varomaSuggestion) delete step.varomaSuggestion;
    } else if (step.varomaSuggestion) {
      suggestionAdded = true;
    } else {
      const label = candidate.component!.toLowerCase();
      step.varomaSuggestion = /\brice\b/i.test(label)
        ? `Cook the ${label} in the simmering basket while the bowl cooks`
        : `Steam the ${label} in the Varoma on top while the bowl cooks`;
      suggestionAdded = true;
    }
    const techniqueId = techniqueForAdvice(step, stepTexts.get(step) ?? "", library);
    if (isAdviceBowlStep(step) && techniqueId !== null) {
      for (const ref of step.ingredientRefs ?? []) priorRefs.add(ref);
      for (const token of tokenize(stepTexts.get(step) ?? "")) priorTokens.add(token);
    }
  }
  return steps;
}

function isContinuationStep(step: { text?: string; flags?: ThermomixFlag[] }): boolean {
  if (/^Repeat for\b/i.test((step.text ?? "").trim())) return true;
  return (step.flags ?? []).some(
    (flag) =>
      flag.code === POST_PROCESS_FLAG &&
      /^Continuation \d+ of a step longer than/i.test(flag.message)
  );
}

function applyRecipePostProcessingFixes(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  rawSteps: ThermomixStepInput[],
  library: TechniqueLibrary
): { steps: ThermomixStepInput[]; flags: Map<number, ThermomixFlag[]> } {
  const flagsByIndex = new Map<number, ThermomixFlag[]>();
  const addFlag = (stepIndex: number, message: string) => {
    const list = flagsByIndex.get(stepIndex) ?? [];
    if (!list.some((flag) => flag.code === POST_PROCESS_FLAG && flag.message === message)) {
      list.push({ code: POST_PROCESS_FLAG, severity: "info", message });
    }
    flagsByIndex.set(stepIndex, list);
  };
  let steps: ThermomixStepInput[] = rawSteps.map((raw) => ({
    ...raw,
    ...(raw.subSteps ? { subSteps: raw.subSteps.map((sub) => ({ ...sub })) } : {}),
  }));

  steps = steps.map((setting) => {
    if (isContinuationStep(setting)) return setting;
    const stepText = stepInspectionText(recipe, setting);
    const sourceIndexes = thermomixSourceStepIndexes(setting);
    const lower = stepText.toLowerCase();
    let next = setting;
    const recipeIngredients = recipe.ingredients.map((ingredient) => ingredient.name).join(" ");
    const contextIngredients = setting.ingredientRefs?.length
      ? setting.ingredientRefs
          .map((ref) => recipe.ingredients[ref]?.name)
          .filter((name): name is string => Boolean(name))
      : recipe.ingredients.map((ingredient) => ingredient.name);
    if (
      next.techniqueId !== null &&
      next.techniqueId !== "manual_offmachine" &&
      !resolveTechnique(next.techniqueId, library, {
        text: stepText,
        ingredients: contextIngredients,
      })
    ) {
      const rawId = next.techniqueId;
      const closest = closestTechniqueForUnknown(rawId, stepText, library, contextIngredients);
      if (closest === "manual_offmachine") {
        const manualStep: ThermomixStepInput = {
          ...next,
          techniqueId: "manual_offmachine",
          note: `Technique “${rawId}” is not in the library; kept this step manual.`,
        };
        for (const key of [
          "timeSec",
          "temperature",
          "speed",
          "reverse",
          "mode",
          "accessory",
          "turboPulseSec",
          "subSteps",
        ] as const) {
          delete (manualStep as unknown as Record<string, unknown>)[key];
        }
        addFlag(setting.stepIndex, `Normalised unknown technique “${rawId}” to manual_offmachine.`);
        return manualStep;
      }
      next = settingWithTechnique(model, next, closest, library, stepText, {
        preferRecipeTime: true,
      });
      const closestLabel = resolveTechnique(closest, library)?.label ?? closest;
      const message = `Normalised unknown technique “${rawId}” to ${closestLabel} (${closest}).`;
      next.note = message;
      addFlag(setting.stepIndex, message);
    }
    // thicken_mode / warm_up_mode used to be unknown ids that were mapped to the closest
    // technique. Keep that mapping unless the step or its note actually names the mode.
    if (next.techniqueId === "thicken_mode" || next.techniqueId === "warm_up_mode") {
      const named = `${stepText} ${next.text ?? ""} ${next.note ?? ""}`;
      const modeNamed =
        next.techniqueId === "thicken_mode"
          ? /\bthicken(?:ing)?\s+mode\b/i.test(named)
          : /\bwarm[\s-]*up\s+mode\b/i.test(named);
      if (!modeNamed) {
        const rawId = next.techniqueId;
        const closest = closestTechniqueForUnknown(
          rawId === "thicken_mode" ? "thicken" : "warm_up",
          stepText,
          library,
          contextIngredients
        );
        if (closest !== rawId) {
          if (closest === "manual_offmachine") {
            const manualStep: ThermomixStepInput = {
              ...next,
              techniqueId: "manual_offmachine",
              note: `Technique “${rawId}” was not named as a mode; kept this step manual.`,
            };
            for (const key of [
              "timeSec",
              "temperature",
              "speed",
              "reverse",
              "mode",
              "accessory",
              "turboPulseSec",
              "subSteps",
            ] as const) {
              delete (manualStep as unknown as Record<string, unknown>)[key];
            }
            return manualStep;
          }
          next = settingWithTechnique(model, next, closest, library, stepText, {
            preferRecipeTime: true,
          });
        }
      }
    }
    const resolvedId =
      next.techniqueId === null
        ? null
        : (resolveTechnique(next.techniqueId, library, {
            text: stepText,
            ingredients: contextIngredients,
          })?.id ?? next.techniqueId);

    const targeted = inferTargetedConversion(recipe, stepText, resolvedId, sourceIndexes);
    if (targeted) {
      next = settingWithTechnique(model, next, targeted.techniqueId, library, stepText, {
        shortTimeFromText: targeted.shortTimeFromText,
        preferRecipeTime: targeted.preferRecipeTime,
      });
      if (MIXING_TECHNIQUES.has(targeted.techniqueId)) {
        const statedMix = emulsionWhiskTimeSeconds(stepText);
        if (statedMix !== null) next.timeSec = statedMix;
      }
      if (targeted.accessory) next.accessory = targeted.accessory;
      next.note = targeted.text;
      if (targeted.subSteps?.length) {
        const existingSubs = next.subSteps ?? [];
        const existingIds = new Set(existingSubs.map((sub) => String(sub.techniqueId ?? "")));
        for (const sub of targeted.subSteps) {
          if (!existingIds.has(sub.techniqueId)) {
            existingSubs.push(subStepWithTechnique(model, sub.techniqueId, sub.text, library));
          }
        }
        if (existingSubs.length) next.subSteps = existingSubs;
      }
      addFlag(setting.stepIndex, targeted.text);
      return next;
    }

    const currentId =
      next.techniqueId === null
        ? null
        : (resolveTechnique(next.techniqueId, library, {
            text: stepText,
            ingredients: contextIngredients,
          })?.id ?? next.techniqueId);
    const hasTemperature = next.temperature !== undefined && next.temperature !== null;

    // A béchamel or white sauce cooking step uses the béchamel technique at 90 °C, speed 4.
    const recipeLower = `${recipe.title} ${recipeIngredients}`.toLowerCase();
    // A risotto recipe step that cooks the rice in stock stays risotto, never a short sauté.
    // A merged step may map extra original source steps (such as a parallel pan-fry), so
    // check "meanwhile"/frying-pan wording on the converted text first.
    const convertedLower = typeof next.text === "string" ? next.text.trim().toLowerCase() : "";
    const risottoPanText = convertedLower || lower;
    const risottoRiceStep =
      /\brisotto\b/.test(recipeLower) &&
      /\brice\b/.test(lower) &&
      /\b(?:stock|broth)\b/.test(lower) &&
      /\b(?:absorbed|tender|creamy|ladleful|stir(?:ring)?|simmer)\b/.test(lower) &&
      !/^\s*meanwhile\b/i.test(risottoPanText) &&
      !/\b(?:frying\s+pan|fry\s+pan|skillet)\b/.test(risottoPanText);
    if (
      risottoRiceStep &&
      (currentId === "saute" ||
        currentId === "manual_offmachine" ||
        currentId === "cook_rice_basket" ||
        currentId === null)
    ) {
      next = settingWithTechnique(model, next, "risotto", library, stepText);
      const message = "Cook the risotto rice in stock at 100 °C, reverse, spoon speed.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }
    // "Meanwhile" pan-frying is parallel work in a frying pan and stays manual.
    const meanwhilePanFry =
      /^\s*meanwhile\b/i.test(stepText) &&
      /\b(?:frying\s+pan|fry\s+pan|skillet|large\s+pan)\b/.test(lower) &&
      /\b(?:heat|cook|fry|fried|frying|saut[eé])\b/.test(lower);
    if (meanwhilePanFry) {
      if (currentId === "manual_offmachine") return next;
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: "Pan-frying in parallel stays off the Thermomix.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Kept a parallel pan-frying step manual_offmachine.");
      return manualStep;
    }
    const bechamelContext =
      /\b(?:bechamel|b[eé]chamel|white\s+sauce|cheese\s+sauce)\b/.test(recipeLower) ||
      (/\bflour\b/.test(recipeLower) &&
        /\bmilk\b/.test(recipeLower) &&
        /\bbutter\b/.test(recipeLower));
    const bechamelStepText =
      /\bsauce\b/.test(lower) &&
      /\b(?:thicken(?:s|ed|ing)?|until\s+thick|coat(?:s|ing)?\s+the\s+back\s+of\s+(?:a|the)\s+(?:wooden\s+)?spoon|coats?\s+(?:a|the)\s+spoon)\b/.test(
        lower
      ) &&
      /\b(?:stir(?:ring)?|simmer(?:ing)?|cook(?:ing)?|whisk(?:ing)?|heat(?:ing)?|bring(?:ing)?\s+to|boil(?:ing)?)\b/.test(
        lower
      ) &&
      !/\b(?:is\s+ready|ready\s+when|done\s+when|tender|doneness|adjust\s+(?:salt|pepper|seasoning)|to\s+taste|warm\s+milk)\b/.test(
        lower
      );
    const notSoupOrStew = !/\b(?:soup|stew|stock|broth|casserole)\b/.test(
      `${recipe.title} ${stepText}`.toLowerCase()
    );
    if (
      currentId !== "bechamel_white_sauce" &&
      bechamelContext &&
      bechamelStepText &&
      notSoupOrStew &&
      !isClearlyManualStep(stepText, next.note ?? "")
    ) {
      next = settingWithTechnique(model, next, "bechamel_white_sauce", library, stepText, {
        preferRecipeTime: true,
      });
      const message =
        "Cook the béchamel or white sauce at 90 °C, speed 4, keeping the stated time.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Warming milk in a saucepan stays warm_milk at 90 °C, speed 2, keeping the stated time.
    if (
      currentId !== "warm_milk" &&
      /\bwarm\s+milk(?:\s+up)?\b/.test(lower) &&
      /\bsaucepan\b/.test(lower) &&
      !/\b(?:egg|yolks?|custard|temper|whisk|flour|roux)\b/.test(lower)
    ) {
      next = settingWithTechnique(model, next, "warm_milk", library, stepText);
      const statedTime = maxStatedTimeSec(stepText);
      if (statedTime !== null) next.timeSec = statedTime;
      const message = "Warm milk at 90 °C, speed 2, keeping the stated time.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Condensed-milk caramel cooked until bubbling is cook_caramel, never a custard or emulsify.
    const condensedMilkCaramel =
      /\bcondensed\s+milk\b/.test(lower) &&
      /\b(?:caramel|condensed\s+milk)\b/.test(
        `${recipe.title} ${recipeIngredients}`.toLowerCase()
      ) &&
      /\b(?:whisk(?:ing)?|stir(?:ring)?|cook(?:ing)?|simmer(?:ing)?|bubbles?)\b/.test(lower) &&
      !/\b(?:custard|eggs?|yolks?|dry\s+caramel|toffee|sugar\s+work)\b/.test(
        `${recipe.title} ${lower}`
      ) &&
      !/\b(?:dry\s+caramel|toffee|sugar\s+work)\b/.test(contextTextLower(recipe));
    if (condensedMilkCaramel) {
      next = settingWithTechnique(model, next, "cook_caramel", library, stepText, {
        preferRecipeTime: true,
      });
      const statedTime = maxStatedTimeSec(stepText);
      if (statedTime !== null) next.timeSec = statedTime;
      const message = "Condensed-milk caramel is cooked with heat (Cook caramel), not as custard.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Mixing dry ingredients in a bowl with a wooden spoon is a Thermomix mix, not manual.
    if (
      currentId === "manual_offmachine" &&
      /\bmix(?:ing)?\b[^.]{0,40}\bdry\b/.test(lower) &&
      /\bbowl\b/.test(lower) &&
      /\b(?:flour|yeast|sugar|salt|baking\s+powder)\b/.test(lower) &&
      /\b(?:spoon|whisk|fork|combine)\b/.test(lower) &&
      !/\b(?:serve|store|fridge|chill|bake|oven|garnish)\b/.test(lower)
    ) {
      next = settingWithTechnique(model, next, "mix_combine", library, stepText);
      const message = "Mixing dry ingredients in a bowl is done in the Thermomix.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Combining wet ingredients into dry dough or batter in the bowl is a Thermomix mix, never manual.
    const wetIntoDryContext = `${recipe.title} ${recipeIngredients} ${stepText}`.toLowerCase();
    const combinedStep = sourceIndexes.length > 1;
    const plainCombineDraft =
      currentId === null ||
      currentId === "manual_offmachine" ||
      (combinedStep &&
        (currentId === "mix_combine" ||
          currentId === "mix_batter" ||
          (currentId === "knead_dough" && !/\bknead(?:ing|ed)?\b/i.test(lower))));
    const wetIntoDry =
      plainCombineDraft &&
      !WET_INTO_DRY_COOKING_TEXT.test(lower) &&
      !WET_INTO_DRY_GRAIN_TEXT.test(wetIntoDryContext) &&
      /\b(?:wet|well|bring\s+(?:it\s+)?together|come(?:s)?\s+away\s+from\s+the\s+(?:side|sides)\s+of\s+the\s+bowl|form\s+(?:a\s+)?(?:dough|ball)|sticky\s+dough)\b/i.test(
        lower
      ) &&
      /\b(?:mix|mixing|combine|combining|stir|stirring|bring\s+together)\b/i.test(lower) &&
      /\b(?:bowl|oil|water|milk|butter|eggs?|wet)\b/i.test(lower) &&
      /\b(?:dough|batter|flour|wet|dry|well|bowl)\b/i.test(`${recipe.title} ${stepText}`) &&
      !/\b(?:knead(?:ing|ed)?|work\s+surface|floured\s+surface|shap(?:e|ing)|rest(?:ing)?|rise|rising|prove|proving|proof|refrigerat\w*|fridge|chill\w*|freez\w*|oven|bake|baking|baked|preheat|grill|serve|serving|store|garnish|dust(?:ed)?|sprinkle|drizzle|spread|top\s+with|cut|roll|stretch|press)\b/i.test(
        lower
      );
    if (wetIntoDry) {
      next = settingWithTechnique(model, next, "mix_combine", library, stepText);
      next.timeSec = 20;
      next.speed = "3";
      const message =
        "Combining wet ingredients into the dry ingredients in the bowl is done in the Thermomix.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Potatoes boiled in a pot of water are a simmer, never steam in the basket.
    const stovetopPotatoBoil =
      /\bpotato(?:es)?\b/.test(lower) &&
      /\b(?:boil(?:ing)?|simmer(?:ing)?|cook(?:ing)?)\b/.test(lower) &&
      /\b(?:bring\s+to\s+(?:a\s+|the\s+)?boil|simmer(?:ing)?\s+rapidly|until\s+(?:very\s+)?(?:soft|tender)|fall(?:ing)?\s+apart|pierc|fork)\b/.test(
        lower
      ) &&
      !/\b(?:steam(?:ing|ed)?|varoma|basket|steamer|oven|bake|baking|baked|roast(?:ed|ing)?|microwave|mash|salad|fry|frying|crisp|gratin|deep[\s-]?fr)\b/.test(
        lower
      ) &&
      !KEEP_WARM_OR_SERVE_TEXT.test(stepText);
    if (stovetopPotatoBoil && (currentId === "steam_basket" || currentId === "cook_rice_basket")) {
      next = settingWithTechnique(model, next, "simmer", library, stepText, {
        preferRecipeTime: true,
      });
      next.temperature = 100;
      next.speed = "1";
      next.reverse = true;
      if (typeof next.timeSec !== "number") {
        const statedTime = maxStatedTimeSec(stepText);
        if (statedTime !== null) next.timeSec = statedTime;
      }
      const message =
        "Potatoes boiled in a pot of water simmer at 100 °C, reverse, speed 1; they are not steamed in the basket.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Heated stock or water in a separate saucepan or kettle to keep warm stays manual_offmachine.
    if (currentId !== "manual_offmachine" && isKeepWarmStockStep(stepText)) {
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: "Heating stock or water in a saucepan or kettle to keep warm is done outside the Thermomix.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Heating stock or water to keep warm stays manual_offmachine.");
      return manualStep;
    }

    // Doneness, tasting and seasoning checks ("the ragu is ready when ... adjust salt and pepper
    // to taste") are hands-on and stay manual even when the AI labels them mix_combine.
    if (
      currentId !== "manual_offmachine" &&
      isReadyAndSeasoningStep(stepText) &&
      !ACTIVE_COOKING_ACTION.test(lower)
    ) {
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: "Checking doneness and adjusting seasoning to taste is done by hand.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Kept a doneness and seasoning check manual_offmachine.");
      return manualStep;
    }

    // Hands-on dusting, serving, seasoning to taste, ladling, sprinkling, shaping,
    // chilling, oven, grill and deep-frying stay manual even when the AI labels them machine steps.
    if (currentId !== "manual_offmachine" && isHandsOnOnlyStep(stepText)) {
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: next.note || "This step is done by hand outside the Thermomix.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Kept this hands-on step manual_offmachine.");
      return manualStep;
    }

    // Prep-only placement (into a pot with water or a tall container) stays manual; the next step cooks or mixes.
    if (currentId !== "manual_offmachine" && isPrepOnlyPlacementStep(stepText)) {
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: "Placement is preparation only; the cooking or mixing happens in the next step.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Kept a prep-only placement step manual_offmachine.");
      return manualStep;
    }

    // A pot-cooking step with a stated time drafted as mixing is a heated simmer, not a 20 s mix.
    if ((currentId === null || MIXING_TECHNIQUES.has(currentId)) && isPotCookStepText(stepText)) {
      next = settingWithTechnique(model, next, "simmer", library, stepText);
      const statedTime = maxStatedTimeSec(stepText);
      next.timeSec = statedTime !== null ? statedTime : (next.timeSec ?? 600);
      next.temperature = 100;
      next.speed = "1";
      next.reverse = true;
      const message =
        "Cooking in the pot is a simmer step at 100 °C, reverse, speed 1, keeping the stated time.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Tempering warm milk slowly into egg yolks while whisking is an emulsion, not a 20 s mix.
    if (
      currentId !== null &&
      currentId !== "emulsify" &&
      currentId !== "manual_offmachine" &&
      MIXING_TECHNIQUES.has(currentId) &&
      /\b(?:custard|creme anglaise|cr[eè]me anglaise)\b/i.test(`${recipe.title} ${stepText}`) &&
      /\b(?:pour|whisk)\b/i.test(lower) &&
      /\bmilk\b/i.test(lower) &&
      /\b(?:eggs?|yolks?)\b/i.test(lower)
    ) {
      next = settingWithTechnique(model, next, "emulsify", library, stepText);
      const message = "Temper the warm milk into the yolks while whisking.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    // Whisking eggs, yolks or cream uses a stated whisk time; cake/batter mixes stay about 20 s
    // and resting/waiting/"set aside" times are never mixing times.
    if (
      currentId !== null &&
      (currentId === "mix_combine" || currentId === "mix_batter" || currentId === "fold_reverse") &&
      !hasTemperature &&
      !isHeatedCookText(stepText) &&
      !willConvertToCooking(stepText) &&
      typeof next.timeSec === "number"
    ) {
      const supported = emulsionWhiskTimeSeconds(stepText);
      if (supported !== null) {
        const tolerance = Math.max(5, supported * 0.03);
        if (Math.abs(next.timeSec - supported) > tolerance) {
          next = { ...next, timeSec: supported };
          const label =
            supported >= 60 && supported % 60 === 0 ? `${supported / 60} min` : `${supported} s`;
          const message = `Kept the stated whisking time of ${label}.`;
          next.note = message;
          addFlag(setting.stepIndex, message);
        }
      } else if (next.timeSec > 60) {
        const fallback = techniqueSettingsFor(currentId, model, library)?.timeSec;
        const adjusted =
          typeof fallback === "number" && fallback > 0 && fallback <= 30 ? fallback : 20;
        next = { ...next, timeSec: adjusted };
        const message = `Adjusted the mixing time to ${adjusted} s (no egg or cream whisking time stated).`;
        next.note = message;
        addFlag(setting.stepIndex, message);
      }
    }

    // Blend mode uses the blend speed (8–10, default 8), never a low manual soup speed.
    if (currentId === "blend_smooth" && next.speed !== undefined) {
      const blendSpeed = Number(next.speed);
      if (!Number.isFinite(blendSpeed) || blendSpeed < 8 || blendSpeed > 10) {
        next = { ...next, speed: "8" };
        const message = "Blend mode uses the blend speed (8–10, default 8).";
        next.note = message;
        addFlag(setting.stepIndex, message);
      }
    }

    // Stirring cream or dairy into a hot soup, sauce or stew is a 20 s mix at 90 °C,
    // reverse, speed 2, never a long warm_milk step.
    const creamIntoHotSoup =
      (currentId === null || MIXING_TECHNIQUES.has(currentId) || currentId === "warm_milk") &&
      /\b(?:cream|half[\s-]and[\s-]half|milk|sour\s+cream|cr[eè]me\s+fra[iî]che|yoghurt|yogurt)\b/.test(
        lower
      ) &&
      /\b(?:stir(?:ring)?(?:\s+\w+){0,4}\s+(?:in|through|into)|mix(?:ing)?\s+in|whisk(?:ing)?\s+in)\b/.test(
        lower
      ) &&
      /\b(?:soup|sauce|stew)\b/.test(
        `${recipe.title} ${stepText} ${contextTextLower(recipe)}`.toLowerCase()
      ) &&
      (/\b(?:pot|hot|simmer(?:ed|ing)?|boil(?:ed|ing)?|heat(?:ed|ing)?|warm(?:ed|ing)?)\b/.test(
        lower
      ) ||
        /\b(?:simmer(?:ed|ing)?|boil(?:ed|ing)?)\b/.test(contextTextLower(recipe))) &&
      !isCreamReheatStep(stepText) &&
      !isHandsOnOnlyStep(stepText) &&
      !OFF_MACHINE_ACTION.test(stepText);
    if (creamIntoHotSoup) {
      next = settingWithTechnique(model, next, "mix_combine", library, stepText);
      const statedTime = maxStatedTimeSec(stepText);
      next.timeSec = statedTime !== null ? statedTime : 20;
      next.temperature = 90;
      next.speed = "2";
      next.reverse = true;
      const message = "Stir cream into the hot soup gently at 90 °C, reverse, speed 2.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    if (currentId !== null && currentId !== "manual_offmachine" && isCreamReheatStep(stepText)) {
      const reheatStep = settingWithTechnique(model, next, "simmer", library, stepText);
      reheatStep.timeSec = creamReheatTimeSec(stepText);
      reheatStep.temperature = 90;
      reheatStep.speed = "2";
      reheatStep.reverse = true;
      const message =
        timesInStepSeconds(stepText).length > 0
          ? "Reheating cream gently at 90 °C, reverse, speed 2, keeping the stated time."
          : "Reheating cream gently: about 2–3 minutes at 90 °C, reverse, speed 2.";
      reheatStep.note = message;
      addFlag(setting.stepIndex, message);
      return reheatStep;
    }

    if (
      (currentId === "simmer" || currentId === "reduce") &&
      /\btomato(?:es)?\b/i.test(lower) &&
      (/\bbreak(?:s|ing)?\s+down\b/i.test(lower) ||
        /\bthicken(?:s|ing)?\s+(?:in)?to\s+a\s+(?:thick\s+)?paste\b/i.test(lower) ||
        /\bcook(?:ing|ed)?\s+(?:down\s+)?to\s+a\s+paste\b/i.test(lower)) &&
      !/\b(?:simmer(?:ing)?|boil(?:ing)?|liquid|water|stock|broth|wine|juice|cream|milk)\b/i.test(
        lower
      ) &&
      !OFF_MACHINE_ACTION.test(stepText)
    ) {
      next = settingWithTechnique(model, next, "saute", library, stepText, {
        preferRecipeTime: true,
      });
      const message =
        "Cook the tomatoes until they break down to a paste with sauté at 120 °C (or Varoma on TM31), reverse, speed 1.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }

    if (
      isChocolateMeltText(lower) &&
      currentId !== null &&
      currentId !== "melt_chocolate" &&
      MIXING_TECHNIQUES.has(currentId)
    ) {
      const keptSubs = (next.subSteps ?? []).filter((sub) => {
        const subText = `${stepText} ${sub.text ?? ""} ${sub.note ?? ""}`;
        const subId = resolveTechnique(String(sub.techniqueId ?? ""), library, {
          text: subText,
          ingredients: contextIngredients,
        })?.id;
        return subId !== "melt_chocolate";
      });
      const meltStep = settingWithTechnique(model, next, "melt_chocolate", library, stepText);
      if (keptSubs.length) meltStep.subSteps = keptSubs;
      const message = "Melt the chocolate in the Thermomix instead of the microwave or bowl.";
      meltStep.note = message;
      addFlag(setting.stepIndex, message);
      return meltStep;
    }

    // A stated simmer or boil stays a simmer at 100 °C, reverse, speed 1 with the stated time;
    // Slow Cook is only for explicit slow-cook wording or long gentle cooking over the manual cap.
    const slowCookLeftover =
      currentId === "slow_cook" ||
      (currentId === "simmer" &&
        (next.temperature === 98 || String(next.mode ?? "").toLowerCase() === "slow_cook"));
    if (slowCookLeftover) {
      const saysSlowCook = /\bslow[\s-]?cook(?:er|s|ing|ed)?\b/i.test(
        `${recipe.title} ${stepText}`
      );
      const saysSimmerOrBoil = /\b(?:simmer(?:s|ing|ed)?|boil(?:s|ing|ed)?)\b/i.test(lower);
      const statedTime = maxStatedTimeSec(stepText);
      const maxMin = getProfile(model).time.maxMin?.value;
      const maxManualTimeSec =
        model === "TM7" ? 5999 : typeof maxMin === "number" ? maxMin * 60 : undefined;
      if (
        saysSimmerOrBoil &&
        !saysSlowCook &&
        (maxManualTimeSec === undefined || statedTime === null || statedTime <= maxManualTimeSec)
      ) {
        const existingTimeSec = typeof next.timeSec === "number" ? next.timeSec : null;
        next = settingWithTechnique(model, next, "simmer", library, stepText);
        next.timeSec =
          statedTime ??
          (existingTimeSec !== null &&
          (maxManualTimeSec === undefined || existingTimeSec <= maxManualTimeSec)
            ? existingTimeSec
            : 600);
        next.temperature = 100;
        next.speed = "1";
        next.reverse = true;
        const message =
          "A stated simmer or boil stays simmer at 100 °C, reverse, speed 1, keeping the stated time.";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }
    }

    if (currentId === "slow_cook" && typeof next.timeSec !== "number") {
      const statedTime = maxStatedTimeSec(stepText);
      if (statedTime !== null && statedTime >= 3600) {
        next = { ...next, timeSec: statedTime };
        addFlag(setting.stepIndex, "Set Slow Cook time from the recipe's stated time.");
      }
    }

    // A tempering/tadka pan stays off-machine when the bowl holds the main dish.
    const tadkaTemperingStep =
      sourceIndexes.some((index) => isTadkaTemperingStep(recipe, index)) &&
      /\b(?:small\s+pan|separate\s+(?:small\s+)?pan|little\s+pan|mustard\s+seeds|cumin\s+seeds|eschallot|shallot|chilli(?:es)?|tinged\s+with\s+gold|spices?\s+burn|tadka|tarka|temper(?:ing)?|pour\s+(?:into|over)\s+(?:the\s+)?(?:dal|dahl))\b/i.test(
        stepText
      );
    if (currentId !== "manual_offmachine" && tadkaTemperingStep) {
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: "Tempering spices in a separate small pan is done outside the Thermomix.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Tempering in a separate small pan is kept as a manual step.");
      return manualStep;
    }

    // Marinating and chilling (e.g. cover and refrigerate overnight) stay manual,
    // but not a step that is actively cooking the marinated food.
    if (
      currentId !== null &&
      currentId !== "manual_offmachine" &&
      /\b(?:cover(?:ed)?\s+and\s+)?refrigerat(?:e|ed|ing)\b|\bmarinat(?:e|ed|ing)\b|\bchill(?:ed|ing)?\s+(?:overnight|for\s+\d)/i.test(
        lower
      ) &&
      !ACTIVE_COOKING_ACTION.test(lower)
    ) {
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: "Marinating and chilling are done outside the Thermomix.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Marinating and refrigerating stay manual.");
      return manualStep;
    }

    // Pouring or spreading caramel over a base is done by hand, not in the bowl.
    const caramelStepContext = /\b(?:caramel|condensed\s+milk)\b/.test(
      `${recipe.title} ${stepText} ${recipeIngredients}`.toLowerCase()
    );
    const dryCaramelStep =
      /\b(?:dry\s+caramel|toffee|sugar\s+work|caramelis(?:e|ed|ing)\s+sugar)\b/.test(
        `${contextTextLower(recipe)} ${lower}`
      );
    if (
      caramelStepContext &&
      !dryCaramelStep &&
      currentId !== null &&
      currentId !== "manual_offmachine" &&
      /\b(?:pour\s+(?:over|onto)|tilt\s+pan|spread\s+with\s+(?:a\s+)?spatula)\b/i.test(lower)
    ) {
      const manualStep: ThermomixStepInput = {
        ...next,
        techniqueId: "manual_offmachine",
        note: "Pouring or spreading the caramel onto the base is done by hand.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(setting.stepIndex, "Pouring or spreading caramel onto the base stays manual.");
      return manualStep;
    }

    // Heating ghee/oil and frying chillies, aromatics or chicken/meat in a pan is sauté,
    // not melting butter.
    const friesAromatics =
      /\b(?:fry|fried|frying|saut[eé](?:ing|ed)?|blister(?:ing)?)\b/.test(lower) &&
      /\b(?:chilli|chillies|chilies|onion|garlic|ginger|spice|seed|aromatic|cumin|mustard)\b/.test(
        lower
      );
    const cooksMeatInPan =
      /\b(?:chicken|beef|pork|lamb|veal|meat|prawns?|shrimp|fish)\b/.test(lower) &&
      /\b(?:cook|fry|fried|frying|brown|saut[eé]|sear)\b/.test(lower) &&
      /\b(?:fry\s*pan|frying\s+pan|skillet|large\s+pan)\b/.test(lower);
    if (currentId === "melt_butter" && (friesAromatics || cooksMeatInPan)) {
      const sauteStep = settingWithTechnique(model, next, "saute", library, stepText, {
        preferRecipeTime: true,
      });
      const message = "Frying in oil or ghee is sauté (120 °C, or Varoma on TM31).";
      sauteStep.note = message;
      addFlag(setting.stepIndex, message);
      return sauteStep;
    }

    // Caramel made from butter, sugar and vanilla in a saucepan is caramel cooking, not just melting.
    if (currentId === "melt_butter") {
      const caramelContext = /\b(?:caramel|condensed\s+milk)\b/.test(
        `${recipe.title} ${stepText} ${recipeIngredients}`.toLowerCase()
      );
      const dryCaramel = /\b(?:dry\s+caramel|toffee|sugar\s+work)\b/.test(
        `${contextTextLower(recipe)} ${lower}`
      );
      if (
        caramelContext &&
        !dryCaramel &&
        /\b(?:saucepan|simmer(?:ing)?|bubbles?|condensed\s+milk)\b/.test(lower) &&
        /\b(?:butter|sugar|vanilla)\b/.test(lower)
      ) {
        const caramelStep = settingWithTechnique(model, next, "cook_caramel", library, stepText, {
          preferRecipeTime: true,
        });
        const message = "Caramel with butter and sugar needs caramel cooking, not just melting.";
        caramelStep.note = message;
        addFlag(setting.stepIndex, message);
        return caramelStep;
      }
    }

    // A small sauce boiled in a saucepan until boiling/bubbling takes about 4 minutes at 100 °C.
    if (
      /\b(?:until\s+boiling(?:\s+and\s+bubbling)?|boiling\s+and\s+bubbling)\b/i.test(lower) &&
      /\b(?:saucepan|sauce|soy|oil|sugar|water|vinegar|wine)\b/i.test(lower) &&
      !/\b(?:milk|cream|custard|egg|lentil|rice|pasta|potato|noodle|beans?|slow\s+cook|cover|minutes?|hours?)\b/i.test(
        lower
      ) &&
      timesInStepSeconds(stepText).length === 0
    ) {
      const sauceStep = settingWithTechnique(model, next, "simmer", library, stepText);
      sauceStep.timeSec = 240;
      sauceStep.temperature = 100;
      sauceStep.speed = "2";
      sauceStep.reverse = true;
      const message = "Heating a small sauce until boiling: about 4 minutes at 100 °C, speed 2.";
      sauceStep.note = message;
      addFlag(setting.stepIndex, message);
      return sauceStep;
    }

    if (currentId && MIXING_TECHNIQUES.has(currentId) && !hasTemperature) {
      const cooksFlour =
        /\bflour\b/.test(lower) &&
        /\b(?:cook(?:ing|ed)?|stir(?:ring)?|mix(?:ing)?\s+constantly|toast(?:ing)?|browning)\b/.test(
          lower
        ) &&
        /\b(?:for\s+\d|until|seconds?|minutes?|mins?)\b/.test(lower);
      if (cooksFlour) {
        next = settingWithTechnique(model, next, "cook_roux", library, stepText, {
          preferRecipeTime: true,
        });
        const message =
          "Cooking flour in fat needs heat; adjusted to Cook flour for a roux (100 °C).";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }
      const cooksCaramel =
        /\b(?:caramel|condensed\s+milk)\b/.test(
          `${recipe.title} ${stepText} ${recipeIngredients}`
        ) &&
        /\b(?:caramel|condensed\s+milk)\b/.test(`${stepText} ${recipeIngredients}`) &&
        /\b(?:cook|simmer|whisk|stir|boil|bubbles|heat|melt|combine)\b/.test(lower) &&
        !/\b(?:dry\s+caramel|toffee|sugar\s+work)\b/.test(`${contextTextLower(recipe)} ${lower}`);
      if (cooksCaramel) {
        next = settingWithTechnique(model, next, "cook_caramel", library, stepText, {
          preferRecipeTime: true,
        });
        const message = "Caramel needs heat; adjusted to Cook caramel while stirring.";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }
    }

    const offMachineText =
      isClearlyManualStep(stepText, next.note ?? "") || OFF_MACHINE_ACTION.test(stepText);
    if (!offMachineText) {
      // Mash potatoes or vegetables; never leave it as a cold blend.
      const saysMash =
        /\bmash(?:ed|es|ing)?\b/i.test(stepText) &&
        !negatedMash(lower) &&
        mashAsAction(lower) &&
        !KEEP_WARM_OR_SERVE_TEXT.test(stepText) &&
        currentId !== "mash";
      if (saysMash) {
        const existingSubIds = (next.subSteps ?? []).map(
          (sub) =>
            resolveTechnique(String(sub.techniqueId ?? ""), library)?.id ??
            String(sub.techniqueId ?? "")
        );
        const keepsMashSub = existingSubIds.includes("mash");
        if (keepsMashSub && currentId !== "blend_smooth" && currentId !== "puree") {
          // The main action stays (for example adding flavourings) and the mash sub-step is kept.
          return next;
        }
        if (
          currentId === null ||
          currentId === "manual_offmachine" ||
          MIXING_OR_BLENDING.has(currentId)
        ) {
          next = settingWithTechnique(model, next, "mash", library, stepText);
          const message = "Mash the potatoes or vegetables gently; never blend smooth.";
          next.note = message;
          addFlag(setting.stepIndex, message);
          return next;
        }
        if (!keepsMashSub) {
          next.subSteps = [
            ...(next.subSteps ?? []),
            subStepWithTechnique(model, "mash", "Mash the potatoes or vegetables gently.", library),
          ];
          addFlag(
            setting.stepIndex,
            "Kept a mash sub-step for mashing the potatoes or vegetables."
          );
        }
        return next;
      }

      // Pesto or herb blitz until finely chopped is a fine chop, not a cold mix.
      const blitzFinelyChopped =
        /\b(?:blitz|blend|process|pulse)\b/i.test(lower) &&
        /\bfinely\s+(?:chopped|chop|minced?)\b/i.test(lower);
      if (
        blitzFinelyChopped &&
        (currentId === null ||
          currentId === "manual_offmachine" ||
          currentId === "chop_coarse" ||
          MIXING_OR_BLENDING.has(currentId))
      ) {
        next = settingWithTechnique(model, next, "chop_fine", library, stepText);
        const message = "Chop the herbs and nuts finely (about 10 s at speed 7).";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }

      // Slowly pouring oil while blitzing or processing is an emulsion at speed 5–7.
      const emulsionContext = /\b(?:mayonnaise|mayo|hollandaise|custard)\b/i.test(
        `${recipe.title} ${stepText}`
      );
      const poursOilWhileBlitzing =
        !emulsionContext &&
        /\boil\b/i.test(lower) &&
        /\b(?:slowly|gradually|thin\s+stream|thin\s+steady\s+stream|drizzle|motor\s+running|while\s+(?:whilst\s+)?(?:blitzing|blending|processing)|feeder\s+tube|lid\s+hole)\b/i.test(
          lower
        ) &&
        /\b(?:blitz\w*|blend\w*|process\w*|whisk\w*|running)\b/i.test(lower) &&
        !/\b(?:store|airtight|taste|adjust|transfer|serve)\b/i.test(lower);
      if (poursOilWhileBlitzing) {
        if (currentId === "emulsify") {
          const numericSpeed = Number(next.speed);
          const inRange = Number.isFinite(numericSpeed) && numericSpeed >= 5 && numericSpeed <= 7;
          if (!inRange) {
            next = {
              ...next,
              speed: Number.isFinite(numericSpeed) && numericSpeed > 7 ? "7" : "5",
            };
            const message = "Emulsify the oil slowly while blending at speed 5–7.";
            next.note = message;
            addFlag(setting.stepIndex, message);
            return next;
          }
        } else if (
          currentId === null ||
          currentId === "manual_offmachine" ||
          currentId === "mix_combine" ||
          currentId === "blend_smooth" ||
          currentId === "puree" ||
          currentId === "mix_batter"
        ) {
          next = settingWithTechnique(model, next, "emulsify", library, stepText);
          next.speed = "5";
          const message = "Emulsify the oil slowly while blending at speed 5–7.";
          next.note = message;
          addFlag(setting.stepIndex, message);
          return next;
        }
      }

      // Long, slow onion cooking until soft or golden is caramelising, not a 100 °C simmer.
      const onionTimes = timesInStepSeconds(stepText);
      const longOnionCooking =
        /\bonions?\b/i.test(lower) &&
        /\b(?:soft(?:en(?:ed)?)?|semi\s+transparent|transparent|golden|deep\s+gold(?:en)?|caramelis(?:e|ed|ing)?|carameliz(?:e|ed|ing)?)\b/i.test(
          lower
        ) &&
        onionTimes.some((value) => value >= 1200);
      if (
        longOnionCooking &&
        currentId !== "caramelise_onions" &&
        (currentId === null ||
          currentId === "manual_offmachine" ||
          currentId === "simmer" ||
          currentId === "saute" ||
          currentId === "reduce")
      ) {
        next = settingWithTechnique(model, next, "caramelise_onions", library, stepText);
        const statedTime = maxStatedTimeSec(stepText);
        if (statedTime !== null) next.timeSec = statedTime;
        const message =
          "Cook the onions long and slow until soft and golden (120 °C, or Varoma on TM31, reverse, speed 1).";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }

      // Softening onions or aromatics until soft is sauté at 120 °C, not a 100 °C simmer.
      if (
        isOnionSofteningStep(stepText) &&
        currentId !== "saute" &&
        currentId !== "caramelise_onions" &&
        (currentId === null ||
          currentId === "manual_offmachine" ||
          currentId === "simmer" ||
          currentId === "reduce" ||
          currentId === "steam_basket" ||
          currentId === "mix_combine" ||
          currentId === "stir_gentle" ||
          currentId === "slow_cook")
      ) {
        next = settingWithTechnique(model, next, "saute", library, stepText, {
          preferRecipeTime: true,
        });
        const message =
          "Soften onions and aromatics with sauté at 120 °C (or Varoma on TM31), reverse, speed 1.";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }

      // Melting butter then adding flour and cooking it is a roux, not just melting butter.
      const meltButterFlour =
        /\bmelt(?:ed|s|ing)?\b/i.test(lower) &&
        /\bbutter\b/i.test(lower) &&
        /\bflour\b/i.test(lower) &&
        /\b(?:add|mix|stir|cook|combine)\b/i.test(lower) &&
        /\b(?:cook|stir|mix)\b/i.test(lower) &&
        /\b(?:for\s+\d|until|minute|minutes?|mins?|seconds?)\b/i.test(lower) &&
        !/\b(?:bake|baking|oven|bread|cake|biscuit|pastry|cookie|batter|muffin|cupcake|brownie|stand\s+mixer|electric\s+mixer|hand\s+mixer)\b/i.test(
          lower
        );
      if (meltButterFlour && currentId !== "cook_roux") {
        next = settingWithTechnique(model, next, "cook_roux", library, stepText);
        const statedTime = maxStatedTimeSec(stepText);
        next.timeSec = statedTime !== null ? statedTime : (next.timeSec ?? 60);
        const message = "Melt the butter, add the flour and cook the roux at 100 °C, speed 1.";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }

      // Whisking egg yolks and sugar is mixing, never whipping whites or cream.
      const yolksAndSugar =
        /\b(?:egg\s+)?yolks?\b/i.test(lower) &&
        /\bsugar\b/i.test(lower) &&
        /\b(?:whisk|beat|mix|place|combine)\b/i.test(lower) &&
        !/\b(?:egg\s*whites?|meringue|cream)\b/i.test(lower);
      if (
        yolksAndSugar &&
        (currentId === null ||
          currentId === "manual_offmachine" ||
          currentId === "whip_egg_whites" ||
          currentId === "whip_cream" ||
          currentId === "blend_smooth")
      ) {
        next = settingWithTechnique(model, next, "mix_combine", library, stepText, {
          preferRecipeTime: true,
        });
        const statedMix = emulsionWhiskTimeSeconds(stepText);
        if (statedMix !== null) next.timeSec = statedMix;
        const message =
          "Whisk the egg yolks and sugar in the bowl without whipping white or cream.";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }

      // Egg yolks, lemon and salt placed together before any oil are mixed, not emulsified.
      const YOLK_BASE_STEP =
        /\b(?:egg\s+)?yolks?\b/i.test(lower) &&
        /\b(?:lemon|salt|mustard|water)\b/i.test(lower) &&
        /\b(?:place|combine|mix|whisk|blitz|process|stir|beat)\b/i.test(lower) &&
        !/\boil\b/i.test(lower) &&
        !/\b(?:hollandaise|custard|cr[eè]me\s+anglaise)\b/i.test(`${recipe.title} ${stepText}`);
      if (
        YOLK_BASE_STEP &&
        (currentId === null ||
          currentId === "manual_offmachine" ||
          currentId === "emulsify" ||
          currentId === "blend_smooth" ||
          currentId === "hollandaise")
      ) {
        next = settingWithTechnique(model, next, "mix_combine", library, stepText);
        const message =
          "Combine the egg yolks, lemon and salt in the bowl; emulsify only when oil is added.";
        next.note = message;
        addFlag(setting.stepIndex, message);
        return next;
      }
    }
    return next;
  });

  const resolvedStepId = (setting: ThermomixStepInput, text: string): string | null =>
    setting.techniqueId === null
      ? null
      : (resolveTechnique(setting.techniqueId, library, { text })?.id ?? setting.techniqueId);

  // Caramelising onions with a stated range keeps the lower stated time unless the step asks for longer.
  steps = steps.map((setting) => {
    if (isContinuationStep(setting)) return setting;
    const stepText = stepInspectionText(recipe, setting);
    if (resolvedStepId(setting, stepText) !== "caramelise_onions") return setting;
    const range = statedTimeRangeSeconds(stepText);
    if (!range) return setting;
    if (
      typeof setting.timeSec === "number" &&
      range.outsideTimes.some(
        (value) => Math.abs(value - setting.timeSec!) <= Math.max(5, value * 0.03)
      )
    ) {
      return setting;
    }
    const longerEnd =
      /\b(?:at\s+least|minimum(?:\s+of)?|up\s+to|full|or\s+more)\s+(?:\d|[½¼¾⅓⅔])|\b(?:longer\s+(?:end|time)|full\s+(?:time|duration))\b/i.test(
        stepText
      );
    const target = longerEnd ? range.upperSec : range.lowerSec;
    const tolerance = Math.max(5, target * 0.03);
    if (typeof setting.timeSec === "number" && Math.abs(setting.timeSec - target) <= tolerance) {
      return setting;
    }
    const label = target >= 60 && target % 60 === 0 ? `${target / 60} min` : `${target} s`;
    const message = `Caramelising onions keeps the ${longerEnd ? "longer" : "lower"} stated range time (${label}).`;
    addFlag(setting.stepIndex, message);
    return { ...setting, timeSec: target, note: message };
  });

  // A sauté with a stated time range keeps the stated time instead of a default 3 minutes.
  steps = steps.map((setting) => {
    if (isContinuationStep(setting)) return setting;
    const stepText = stepInspectionText(recipe, setting);
    if (resolvedStepId(setting, stepText) !== "saute") return setting;
    const range = statedTimeRangeSeconds(stepText);
    if (!range) return setting;
    const tolerance = Math.max(5, range.upperSec * 0.03);
    if (
      typeof setting.timeSec === "number" &&
      setting.timeSec >= range.lowerSec - tolerance &&
      setting.timeSec <= range.upperSec + tolerance
    ) {
      return setting;
    }
    const target = range.upperSec;
    const label = target >= 60 && target % 60 === 0 ? `${target / 60} min` : `${target} s`;
    const message = `Sauté keeps the stated range time (${label}).`;
    addFlag(setting.stepIndex, message);
    return { ...setting, timeSec: target, note: message };
  });

  // A simmer with a stated range keeps the upper end of the range (except caramelised onions).
  steps = steps.map((setting) => {
    if (isContinuationStep(setting)) return setting;
    const stepText = stepInspectionText(recipe, setting);
    if (resolvedStepId(setting, stepText) !== "simmer") return setting;
    const range = statedTimeRangeSeconds(stepText);
    if (!range) return setting;
    const target = range.upperSec;
    const tolerance = Math.max(5, target * 0.03);
    if (typeof setting.timeSec === "number" && Math.abs(setting.timeSec - target) <= tolerance) {
      return setting;
    }
    const label = target >= 60 && target % 60 === 0 ? `${target / 60} min` : `${target} s`;
    const message = `Simmer keeps the upper stated range time (${label}).`;
    addFlag(setting.stepIndex, message);
    return { ...setting, timeSec: target, note: message };
  });

  // Flour roux stays at 100 °C with speed 1–2 and the stated time.
  steps = steps.map((setting) => {
    if (isContinuationStep(setting)) return setting;
    const stepText = stepInspectionText(recipe, setting);
    if (resolvedStepId(setting, stepText) !== "cook_roux") return setting;
    const speed = Number(setting.speed);
    const statedTime = maxStatedTimeSec(stepText);
    const needsSpeed = !Number.isFinite(speed) || (speed !== 1 && speed !== 2);
    const needsTemp = setting.temperature !== 100;
    const needsTime =
      statedTime !== null &&
      (typeof setting.timeSec !== "number" ||
        Math.abs(setting.timeSec - statedTime) > Math.max(5, statedTime * 0.03));
    if (!needsTemp && !needsSpeed && !needsTime) return setting;
    const message = "Cook the flour roux at 100 °C, speed 1–2, keeping the stated time.";
    addFlag(setting.stepIndex, message);
    return {
      ...setting,
      temperature: 100,
      ...(needsSpeed ? { speed: "1" } : {}),
      ...(needsTime ? { timeSec: statedTime } : {}),
      note: message,
    };
  });

  // Soup or vegetable steps that boil liquid in a pot and keep cooking in the pot are simmer steps.
  for (let index = 0; index < steps.length; index += 1) {
    const setting = steps[index]!;
    if (isContinuationStep(setting)) continue;
    const stepText = stepInspectionText(recipe, setting);
    const lower = stepText.toLowerCase();
    const current = resolvedStepId(setting, stepText);
    if (
      isClearlyManualStep(stepText, setting.note ?? "") ||
      OFF_MACHINE_ACTION.test(stepText) ||
      /\b(?:transfer|transferred|transferring|strain|strained|straining|drain|drained|draining|serving\s+bowl|plated?)\b/i.test(
        lower
      )
    ) {
      continue;
    }
    const liquidAdded =
      /\b(?:water|stock|broth|liquid|wine|juice|milk|cream|mixture)\b/i.test(lower) &&
      /\b(?:pour|add|mixture|water|stock|broth|liquid)\b/i.test(lower);
    const bringsToBoil =
      /\bbring(?:ing|s)?\b[^.]{0,80}\bto\s+(?:a\s+|the\s+)?boil\b/i.test(lower) &&
      /\b(?:pot|saucepan|pan|stove|hob|mixture|water|stock|broth|liquid)\b/i.test(lower);
    const returnsPotToHeat =
      /\b(?:pot|saucepan|skillet|casserole)\b/i.test(lower) &&
      /\b(?:medium|medium-high|medium-low|low|high|gentle)\s+heat\b/i.test(lower) &&
      /\bcook(?:ing|ed|s)?\b[^.]{0,60}\b\d+(?:\s*(?:[-–—]|\bto\b)\s*\d+)?\s*(?:minutes?|mins?)\b/i.test(
        lower
      ) &&
      /\b(?:florets?|broccoli|soup|vegetables?|potato(?:es)?|stew|pot)\b/i.test(lower) &&
      /\b(?:return|bring|set|reduce|add|put)\b/i.test(lower);
    if (!(bringsToBoil && liquidAdded) && !returnsPotToHeat) continue;
    const allowedCurrent =
      current === null ||
      current === "manual_offmachine" ||
      current === "mix_combine" ||
      current === "stir_gentle" ||
      current === "simmer";
    if (!allowedCurrent) continue;
    const next = settingWithTechnique(model, setting, "simmer", library, stepText);
    const statedTime = maxStatedTimeSec(stepText);
    next.timeSec = statedTime !== null ? statedTime : 600;
    next.temperature = 100;
    next.speed = "1";
    next.reverse = true;
    const message = bringsToBoil
      ? "Bringing the pot to a boil is a simmer step at 100 °C, reverse, speed 1."
      : "Cooking in the pot is a simmer step at 100 °C, reverse, speed 1, keeping the stated time.";
    next.note = message;
    addFlag(setting.stepIndex, message);
    steps[index] = next;
  }

  // A pot step that cooks florets or vegetables for a stated time and then blends
  // until smooth is a heating simmer with a blend sub-step, never a cold mix or blend.
  for (let index = 0; index < steps.length; index += 1) {
    const setting = steps[index]!;
    if (isContinuationStep(setting)) continue;
    const stepText = stepInspectionText(recipe, setting);
    const lower = stepText.toLowerCase();
    const statedTimes = timesInStepSeconds(stepText).filter((value) => value >= 60 && value <= 900);
    const cooksInPot = /\b(?:pot|saucepan|pan|heat|cover)\b/i.test(lower);
    const cooksUntilTender =
      /\b(?:bright\s+green|tender|soft)\b/i.test(lower) && /\b(?:cook|simmer|boil)\b/i.test(lower);
    const blendsSmooth =
      /\b(?:blend|blitz|pur[eé]e)\b/i.test(lower) &&
      /\b(?:smooth|pur[eé]e|blender|immersion)\b/i.test(lower);
    const vegetableOrSoup = /\b(?:florets?|broccoli|vegetables?|soup|potato(?:es)?)\b/i.test(lower);
    if (!(
      cooksInPot &&
      cooksUntilTender &&
      blendsSmooth &&
      vegetableOrSoup &&
      statedTimes.length
    )) {
      continue;
    }
    const current = resolvedStepId(setting, stepText);
    if (!(
      current === null ||
      current === "manual_offmachine" ||
      current === "mix_combine" ||
      current === "stir_gentle" ||
      current === "blend_smooth" ||
      current === "puree" ||
      current === "simmer"
    )) {
      continue;
    }
    const next = settingWithTechnique(model, setting, "simmer", library, stepText);
    next.timeSec = Math.max(...statedTimes);
    next.temperature = 100;
    next.speed = "1";
    next.reverse = true;
    const existingSubs = (setting.subSteps ?? []).filter((sub) => {
      const subId =
        resolveTechnique(String(sub.techniqueId ?? ""), library, {
          text: `${sub.text ?? ""} ${sub.note ?? ""}`,
        })?.id ?? String(sub.techniqueId ?? "");
      return subId !== "simmer" && subId !== "blend_smooth" && subId !== "puree";
    });
    const blendSub = subStepWithTechnique(
      model,
      "blend_smooth",
      "Blend until completely smooth.",
      library
    );
    blendSub.timeSec = model === "TM6" || model === "TM7" ? 30 : 60;
    blendSub.speed = "8";
    if (model === "TM6" || model === "TM7") blendSub.mode = "blend";
    next.subSteps = [...existingSubs, blendSub];
    const message =
      "Cook the florets in the pot at 100 °C, reverse, speed 1, then blend smooth in Blend mode.";
    next.note = message;
    addFlag(setting.stepIndex, message);
    steps[index] = next;
  }

  // Stovetop rice cooked in a saucepan or pot is cook_rice_basket; oven, microwave and rest/fluff stay manual.
  const riceRecipe = /\brice\b/i.test(recipeContextText(recipe));
  if (riceRecipe && !/\brisotto\b/i.test(recipe.title)) {
    for (let index = 0; index < steps.length; index += 1) {
      const setting = steps[index]!;
      if (isContinuationStep(setting)) continue;
      const stepText = stepInspectionText(recipe, setting);
      const lower = stepText.toLowerCase();
      const current = resolvedStepId(setting, stepText);
      if (current === "cook_rice_basket") continue;
      if (!(
        current === null ||
        current === "manual_offmachine" ||
        current === "simmer" ||
        current === "steam_basket"
      )) {
        continue;
      }
      if (
        /\b(?:oven|bake|baked|baking|preheat|microwave|microwaving|casserole\s+pot)\b/i.test(
          lower
        ) ||
        /\b(?:rest|resting|fluff|serve|serving|rinse|drain|leave\s+(?:for|to)\s+(?:rest|\d)|remove\s+from\s+(?:the\s+)?(?:stove|oven|heat))\b/i.test(
          lower
        ) ||
        /\b(?:milk|cream|sugar|vanilla|pudding|porridge|dessert|risotto|stock|broth|soup)\b/i.test(
          lower
        )
      ) {
        continue;
      }
      const waterAndRice =
        (/\b(?:water|liquid)\b/i.test(stepText) || /\brice\b/i.test(stepText)) &&
        (/\brice\b/i.test(stepText) || /\brice\b/i.test(recipe.title));
      const stovetopCue =
        /\b(?:bring\s+to\s+(?:a\s+|the\s+)?(?:simmer|boil)|simmer(?:ing)?|boil(?:ing)?|bubble|bubbling|cook(?:ing)?)\b/i.test(
          lower
        ) &&
        /\b(?:saucepan|pot|stove|stovetop|hob|medium\s+(?:high\s+)?heat|high\s+heat|heat)\b/i.test(
          lower
        );
      const cookAndAbsorb =
        /\b(?:cook|simmer|boil)\b/i.test(lower) &&
        /\b(?:absorbed|do\s+not\s+stir|don['’]t\s+stir|do\s+not\s+(?:remove|take)\s+(?:the\s+)?lid|all\s+(?:the\s+)?water)\b/i.test(
          lower
        ) &&
        /\b(?:minute|minutes|mins?)\b/i.test(lower);
      if (!(waterAndRice && (stovetopCue || cookAndAbsorb))) continue;
      const next = settingWithTechnique(model, setting, "cook_rice_basket", library, stepText, {
        preferRecipeTime: true,
      });
      next.note =
        "Cook the rice in the simmering basket at 100 °C, speed 4, keeping the stated time.";
      addFlag(
        setting.stepIndex,
        "Cooked stovetop rice in the simmering basket (cook_rice_basket)."
      );
      steps[index] = next;
    }
  }

  // A rice cooking continuation step after a simmering-basket step is also cook_rice_basket.
  for (let index = 1; index < steps.length; index += 1) {
    const setting = steps[index]!;
    if (isContinuationStep(setting)) continue;
    const stepText = stepInspectionText(recipe, setting);
    const lower = stepText.toLowerCase();
    const previous = steps[index - 1]!;
    const previousText = stepInspectionText(recipe, previous);
    if (resolvedStepId(previous, previousText) !== "cook_rice_basket") continue;
    const current = resolvedStepId(setting, stepText);
    if (current === "cook_rice_basket") continue;
    if (current !== null && current !== "manual_offmachine" && current !== "simmer") {
      continue;
    }
    if (isClearlyManualStep(stepText, setting.note ?? "") || OFF_MACHINE_ACTION.test(stepText)) {
      continue;
    }
    const riceContinuation =
      /\b(?:do\s+not\s+stir|don['’]t\s+stir|do\s+not\s+remove\s+(?:the\s+)?lid|all\s+(?:the\s+)?water.*absorbed|water\s+should.*absorbed|absorbed\s+by\s+the\s+rice)\b/i.test(
        lower
      ) ||
      (/\brice\b/i.test(`${recipe.title} ${stepText}`) &&
        /\bcook\b/i.test(lower) &&
        /\b(?:minute|minutes|mins?)\b/i.test(lower) &&
        !/\b(?:rest|fluff|serve|microwave|oven|bake)\b/i.test(lower));
    if (!riceContinuation) continue;
    const next = settingWithTechnique(model, setting, "cook_rice_basket", library, stepText);
    const statedTime = maxStatedTimeSec(stepText);
    if (statedTime !== null) next.timeSec = statedTime;
    next.note = "Cook the rice in the simmering basket for the stated time without stirring.";
    addFlag(
      setting.stepIndex,
      "Continued the rice cooking in the simmering basket (cook_rice_basket)."
    );
    steps[index] = next;
  }

  // Fold through vanilla, vinegar or similar in a meringue/egg-white step.
  for (let index = 0; index < steps.length; index += 1) {
    let setting = steps[index]!;
    if (isContinuationStep(setting)) continue;
    const stepText = stepInspectionText(recipe, setting);
    if (!/\bfold\b/i.test(stepText)) continue;
    const meringueStep =
      /\b(?:eggwhites?|egg\s+whites?|meringue|pavlova)\b/i.test(stepText) &&
      /\b(?:beat|whisk|whip)(?:ing)?\b/i.test(stepText) &&
      !/\b(?:bake|oven|preheat)\b/i.test(stepText);
    let techniqueId = resolvedStepId(setting, stepText);
    if ((techniqueId === null || techniqueId === "manual_offmachine") && meringueStep) {
      setting = settingWithTechnique(model, setting, "whip_egg_whites", library, stepText);
      setting.note = "Whip the egg whites in the Thermomix, then fold through.";
      addFlag(setting.stepIndex, "Whip the egg whites in the Thermomix before folding.");
      steps[index] = setting;
      techniqueId = "whip_egg_whites";
    }
    if (techniqueId !== "whip_egg_whites") continue;
    const existingSubs = setting.subSteps ?? [];
    const existingIds = existingSubs.map(
      (sub) =>
        resolveTechnique(String(sub.techniqueId ?? ""), library)?.id ??
        String(sub.techniqueId ?? "")
    );
    if (existingIds.includes("fold_reverse")) continue;
    const foldSub = subStepWithTechnique(
      model,
      "fold_reverse",
      "Fold the remaining ingredients through gently.",
      library
    );
    foldSub.timeSec = 15;
    foldSub.speed = "2";
    foldSub.reverse = true;
    setting.subSteps = [...existingSubs, foldSub];
    addFlag(setting.stepIndex, "Added a fold sub-step for folding into the egg whites.");
  }

  // Buttercream made in the same step as melting chocolate keeps a mix sub-step.
  for (const setting of steps) {
    if (isContinuationStep(setting)) continue;
    const stepText = stepInspectionText(recipe, setting);
    const lower = stepText.toLowerCase();
    const techniqueId = resolvedStepId(setting, stepText);
    if (techniqueId !== "melt_chocolate") continue;
    const makesButtercream =
      /\b(?:buttercream|frosting)\b/.test(lower) ||
      (/\bicing\s+sugar\b/.test(lower) && /\b(?:beat|mix|cream|spread|butter)\b/.test(lower)) ||
      (/\bbeat\b/.test(lower) &&
        /\b(?:spread|butter)\b/.test(lower) &&
        /\bicing\s+sugar\b/.test(lower));
    if (!makesButtercream) continue;
    const existingSubs = setting.subSteps ?? [];
    const existingIds = existingSubs.map(
      (sub) =>
        resolveTechnique(String(sub.techniqueId ?? ""), library)?.id ??
        String(sub.techniqueId ?? "")
    );
    if (existingIds.includes("mix_combine")) continue;
    const mixSub = subStepWithTechnique(
      model,
      "mix_combine",
      "Mix the buttercream in the bowl.",
      library
    );
    setting.subSteps = [...existingSubs, mixSub];
    addFlag(setting.stepIndex, "Added a mix sub-step for the buttercream.");
  }

  // Modes a model does not have are rewritten as their manual equivalent.
  steps = steps.map((setting) => {
    if (isContinuationStep(setting)) return setting;
    const stepText = stepInspectionText(recipe, setting);
    const techniqueId = resolvedStepId(setting, stepText);
    if (techniqueId === "slow_cook" && (model === "TM31" || model === "TM5")) {
      const next = settingWithTechnique(model, setting, "simmer", library, stepText, {
        preferRecipeTime: true,
      });
      next.temperature = model === "TM31" ? 100 : 95;
      next.reverse = true;
      next.speed = "1";
      const message =
        "Slow Cook mode is not available on this model; simmer at 90–100 °C, reverse, speed 1.";
      next.note = message;
      addFlag(setting.stepIndex, message);
      return next;
    }
    if (techniqueId === "ferment" && (model === "TM31" || model === "TM5")) {
      const manualStep: ThermomixStepInput = {
        ...setting,
        techniqueId: "manual_offmachine",
        note: "Leave in a warm place; Fermentation mode is not available on this model.",
      };
      for (const key of [
        "timeSec",
        "temperature",
        "speed",
        "reverse",
        "mode",
        "accessory",
        "turboPulseSec",
        "subSteps",
      ] as const) {
        delete (manualStep as unknown as Record<string, unknown>)[key];
      }
      addFlag(
        setting.stepIndex,
        "Fermentation is not available on this model; leave in a warm place instead."
      );
      return manualStep;
    }
    return setting;
  });

  // A small sauce heated in a saucepan until boiling should boil at 100 °C, not hold at 90 °C.
  for (const setting of steps) {
    if (isContinuationStep(setting)) continue;
    if (!setting.subSteps?.length) continue;
    const parentText = stepInspectionText(recipe, setting).toLowerCase();
    for (const sub of setting.subSteps) {
      const subText = `${sub.text ?? ""} ${sub.note ?? ""}`.toLowerCase();
      const subId =
        resolveTechnique(String(sub.techniqueId ?? ""), library, { text: subText })?.id ??
        String(sub.techniqueId ?? "");
      if (subId !== "warm_milk") continue;
      const boiling =
        /\b(?:until\s+boiling|boiling\s+and\s+bubbling|bring\s+to\s+(?:a\s+)?boil|boil(?:ing)?)\b/.test(
          subText
        ) || /\b(?:boiling\s+and\s+bubbling|until\s+boiling)\b/.test(parentText);
      if (!boiling || /\b(?:milk|cream)\b/.test(subText)) continue;
      sub.temperature = 100;
      sub.timeSec = 240;
      sub.speed = "2";
      addFlag(setting.stepIndex, "Adjusted the small sauce to boil at 100 °C for about 4 minutes.");
    }
  }

  // A cornstarch slurry stirred into a stew gets a gentle stir before the simmer continues.
  for (const setting of steps) {
    if (isContinuationStep(setting)) continue;
    const stepText = stepInspectionText(recipe, setting);
    const lower = stepText.toLowerCase();
    const techniqueId = resolvedStepId(setting, stepText);
    if (!["simmer", "slow_cook"].includes(techniqueId ?? "")) continue;
    if (!/\b(?:cornstarch|corn\s*flour|cornflour|arrowroot|potato\s+starch)\b/.test(lower))
      continue;
    if (!/\bstir\b/.test(lower)) continue;
    const existingSubs = setting.subSteps ?? [];
    const existingIds = existingSubs.map(
      (sub) =>
        resolveTechnique(String(sub.techniqueId ?? ""), library)?.id ??
        String(sub.techniqueId ?? "")
    );
    if (existingIds.includes("stir_gentle")) continue;
    const stirSub = subStepWithTechnique(
      model,
      "stir_gentle",
      "Dissolve the cornstarch in cold water and stir it gently into the stew.",
      library
    );
    stirSub.speed = "1";
    stirSub.reverse = true;
    setting.subSteps = [stirSub, ...existingSubs];
    addFlag(setting.stepIndex, "Added a gentle stir sub-step for the cornstarch slurry.");
  }

  // Bread-machine recipes: loading/adding ingredients is manual_offmachine,
  // kneading is knead_dough, proving may be ferment, and baking stays manual.
  const isBreadMachine = /\b(?:bread\s*machine|bread\s*maker|bread\s+pan)\b/i.test(
    contextTextLower(recipe)
  );
  if (isBreadMachine) {
    steps = steps.map((setting) => {
      if (isContinuationStep(setting)) return setting;
      const stepText = stepInspectionText(recipe, setting);
      const lower = stepText.toLowerCase();
      const techniqueId = resolvedStepId(setting, stepText);
      if (techniqueId !== "manual_offmachine" && isBreadMachineLoadingStep(stepText)) {
        const manualStep: ThermomixStepInput = {
          ...setting,
          techniqueId: "manual_offmachine",
          note: "Adding ingredients to the bread machine pan is done by hand; the machine mixes later in its cycle.",
        };
        for (const key of [
          "timeSec",
          "temperature",
          "speed",
          "reverse",
          "mode",
          "accessory",
          "turboPulseSec",
          "subSteps",
        ] as const) {
          delete (manualStep as unknown as Record<string, unknown>)[key];
        }
        addFlag(setting.stepIndex, "Kept bread-machine loading/adding steps manual_offmachine.");
        return manualStep;
      }
      if (techniqueId !== null && techniqueId !== "manual_offmachine") return setting;
      const kneadingStep =
        /\b(?:knead(?:ing)?|minutes?\s+of\s+kneading)\b/.test(lower) &&
        !/\b(?:bake|baking|oven|cycle)\b/.test(lower);
      const selectsMachineCycle =
        /\b(?:select|choose|set|press)\b[^.]{0,60}\b(?:cycle|program|menu|start)\b/i.test(lower) &&
        !/\b(?:bake|baking|oven|loaf|cool|remove|complete\s+the\s+cycle)\b/i.test(lower);
      if (kneadingStep || selectsMachineCycle) {
        const next = settingWithTechnique(model, setting, "knead_dough", library, stepText);
        next.note =
          "Knead the dough with Dough mode for about 2 minutes instead of the bread machine.";
        addFlag(setting.stepIndex, "Use Dough mode for the bread machine kneading.");
        return next;
      }
      if (
        /\b(?:let\s+the\s+machine\s+complete\s+the\s+cycle|prove|proof|proofing|rise\s+(?:the\s+)?dough)\b/.test(
          lower
        ) &&
        !/\b(?:bake|baking|oven|crust|loaf)\b/.test(lower)
      ) {
        // WAN-51: Fermentation mode turns the blade, so dough proving stays outside the Thermomix.
        const next = {
          ...setting,
          techniqueId: "manual_offmachine",
        };
        for (const key of ["mode", "temperature", "speed", "reverse", "timeSec"] as const)
          delete next[key];
        next.note =
          "Prove the dough outside the Thermomix: cover and leave in a warm spot, then bake the loaf in the oven.";
        addFlag(
          setting.stepIndex,
          "Bread machine proving becomes a manual warm-spot proof outside the Thermomix."
        );
        return next;
      }
      return setting;
    });
  }

  // Keep a blend sub-step for soups that are blended or described as creamy/smooth.
  const recipeText = recipeContextText(recipe).toLowerCase();
  const blendWords =
    /\b(?:blend|blended|blending|blitz|blitzed|puree|pureed|purée|puréed|smooth|creamy)\b/;
  const isSoup = /\bsoup\b/.test(recipeText);
  const hasOtherBlendStep = steps.some((setting) => {
    if (isContinuationStep(setting)) return false;
    const stepText = stepInspectionText(recipe, setting);
    if (
      setting.techniqueId !== null &&
      ["blend_smooth", "puree"].includes(
        resolveTechnique(setting.techniqueId, library, { text: stepText })?.id ?? ""
      )
    ) {
      return true;
    }
    return (setting.subSteps ?? []).some((sub) => {
      const id =
        resolveTechnique(String(sub.techniqueId ?? ""), library, {
          text: `${sub.text ?? ""} ${sub.note ?? ""}`,
        })?.id ?? "";
      return id === "blend_smooth" || id === "puree";
    });
  });
  if (isSoup && !hasOtherBlendStep && blendWords.test(recipeText)) {
    const candidates = steps.filter((setting) => {
      if (isContinuationStep(setting)) return false;
      const stepText = stepInspectionText(recipe, setting);
      const techniqueId =
        setting.techniqueId === null
          ? null
          : (resolveTechnique(setting.techniqueId, library, { text: stepText })?.id ?? null);
      if (techniqueId !== "simmer" && techniqueId !== "slow_cook") return false;
      const existingSubIds = (setting.subSteps ?? []).map(
        (sub) =>
          resolveTechnique(String(sub.techniqueId ?? ""), library)?.id ??
          String(sub.techniqueId ?? "")
      );
      return !existingSubIds.some((id) => id === "blend_smooth" || id === "puree");
    });
    const setting =
      candidates.find((candidate) =>
        blendWords.test(stepInspectionText(recipe, candidate).toLowerCase())
      ) ?? candidates[0];
    if (setting) {
      const nextSub = subStepWithTechnique(
        model,
        "blend_smooth",
        "Blend the soup until smooth.",
        library
      );
      setting.subSteps = [...(setting.subSteps ?? []), nextSub];
      addFlag(setting.stepIndex, "Added a blend sub-step for a blended or creamy soup.");
    }
  }

  // Never leave an unknown technique id inside a sub-step either.
  for (const setting of steps) {
    if (isContinuationStep(setting)) continue;
    if (!setting.subSteps?.length) continue;
    const parentText = stepInspectionText(recipe, setting);
    setting.subSteps = setting.subSteps.map((sub) => {
      const id = String(sub.techniqueId ?? "");
      if (!id || id === "manual_offmachine") return sub;
      const subContextText = `${sub.text ?? ""} ${sub.note ?? ""}`.trim() || parentText;
      const resolvedSub = resolveTechnique(id, library, { text: subContextText });
      if (resolvedSub) {
        if (resolvedSub.id === "blend_smooth" && sub.speed !== undefined) {
          const blendSpeed = Number(sub.speed);
          if (!Number.isFinite(blendSpeed) || blendSpeed < 8 || blendSpeed > 10) {
            addFlag(
              setting.stepIndex,
              "Normalised the blend sub-step speed to the blend speed (8–10, default 8)."
            );
            return { ...sub, speed: "8" };
          }
        }
        return sub;
      }
      const closest = closestTechniqueForUnknown(id, subContextText, library, []);
      addFlag(setting.stepIndex, `Normalised unknown sub-step technique “${id}” to ${closest}.`);
      if (closest === "manual_offmachine") {
        const manualSub = { ...sub, techniqueId: "manual_offmachine" };
        for (const key of [
          "timeSec",
          "temperature",
          "speed",
          "reverse",
          "mode",
          "accessory",
          "turboPulseSec",
        ] as const) {
          delete (manualSub as unknown as Record<string, unknown>)[key];
        }
        return manualSub;
      }
      const nextSub = subStepWithTechnique(model, closest, sub.text ?? "", library);
      if (sub.timeSec !== undefined) nextSub.timeSec = sub.timeSec;
      if (sub.note) nextSub.note = sub.note;
      if (sub.flags) nextSub.flags = sub.flags;
      return nextSub;
    });
  }

  steps = applyStepAdvice(model, recipe, steps, library);

  return { steps, flags: flagsByIndex };
}

function contextTextLower(recipe: ConvertibleRecipe): string {
  return recipeContextText(recipe).toLowerCase();
}

function mergeStepFlags(
  base: ThermomixFlag[],
  postProcessFlags: ThermomixFlag[],
  validated: ThermomixFlag[]
): ThermomixFlag[] {
  const merged: ThermomixFlag[] = [];
  for (const flag of [...postProcessFlags, ...base, ...validated]) {
    if (!merged.some((item) => item.code === flag.code && item.message === flag.message)) {
      merged.push(flag);
    }
  }
  return merged;
}

/** Remove a spurious mix sub-step (only adding/cooking words) from a simmer or slow-cook step. */
function cleanSimmerSubSteps(
  steps: ThermomixStepInput[],
  library: TechniqueLibrary,
  addFlag: (stepIndex: number, message: string) => void
): ThermomixStepInput[] {
  return steps.map((setting) => {
    const techniqueId =
      setting.techniqueId === null
        ? null
        : (resolveTechnique(setting.techniqueId, library)?.id ?? setting.techniqueId);
    if (techniqueId !== "simmer" && techniqueId !== "slow_cook") return setting;
    const subs = setting.subSteps ?? [];
    if (subs.length < 2) return setting;
    const filtered = subs.filter((sub) => {
      const subId =
        resolveTechnique(String(sub.techniqueId ?? ""), library)?.id ??
        String(sub.techniqueId ?? "");
      if (subId !== "mix_combine") return true;
      const text = String(sub.text ?? "").toLowerCase();
      if (
        !/\b(?:mix|stir|combine|whisk|fold|beat|incorporate|blend|paste|crush)\b/.test(text) &&
        /\b(?:add\b|then\s+cook|and\s+cook)\b/.test(text)
      ) {
        return false;
      }
      return true;
    });
    if (filtered.length === subs.length) return setting;
    addFlag(setting.stepIndex, "Removed a spurious mix sub-step from a simmer step.");
    return { ...setting, subSteps: filtered };
  });
}

const LONG_TIME_MODE_KEYS = new Set([
  "slow_cook",
  "sous_vide",
  "fermentation",
  "ferment",
  "open_cooking",
]);
const LONG_TIME_TECHNIQUES = new Set(["slow_cook", "ferment", "sous_vide", "open_cooking"]);
const GENTLE_SAUTE_TEXT =
  /\b(?:gentle|gently|low\s+heat|medium[\s-]*low|low[\s-]*to[\s-]*medium|very\s+low|sweat(?:ing)?)\b/i;

function nearestSupportedTemperature(value: number, supported: number[]): number {
  let best = supported[0]!;
  let bestDiff = Math.abs(value - best);
  for (const step of supported) {
    const diff = Math.abs(value - step);
    if (diff < bestDiff || (diff === bestDiff && step < best)) {
      best = step;
      bestDiff = diff;
    }
  }
  return best;
}

/**
 * Post-validation auto-fixes: snap temperatures to the model's verified steps,
 * clamp manual step times to the model cap, and correct technique settings that
 * conflict with section 9.6 defaults. Steps with manual_offmachine or null are
 * left untouched so a manual step never becomes a machine step here.
 */
export function applyPostValidationAutoFixes(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  steps: ThermomixStepSetting[],
  library: TechniqueLibrary,
  options: { recordFlags?: boolean } = {}
): ThermomixStepSetting[] {
  const recordFlags = options.recordFlags !== false;
  const profile = getProfile(model);
  const maxMin = profile.time.maxMin?.value;
  const maxManualTimeSec =
    model === "TM7" ? 5999 : typeof maxMin === "number" ? maxMin * 60 : undefined;
  const stepsField = profile.temperature.steps;
  const supportedTemperatures =
    stepsField && stepsField.status !== "UNVERIFIED" && Array.isArray(stepsField.value)
      ? stepsField.value
      : null;

  const pendingSplits = new Map<ThermomixStepSetting, { capSec: number; statedTimeSec: number }>();
  const fixed = steps.map((original) => {
    if (original.techniqueId === null || original.techniqueId === "manual_offmachine") {
      return original;
    }
    const stepText = stepInspectionText(recipe, original);
    const techniqueId =
      resolveTechnique(original.techniqueId, library, { text: stepText })?.id ??
      original.techniqueId;
    const seedTechnique = resolveTechnique(techniqueId);
    const libraryTechnique = resolveTechnique(techniqueId, library);
    const canCorrectDefaults = Boolean(
      seedTechnique &&
      libraryTechnique &&
      JSON.stringify(seedTechnique.settings[model] ?? null) ===
        JSON.stringify(libraryTechnique.settings[model] ?? null)
    );
    let step: ThermomixStepSetting = { ...original };
    const messages: string[] = [];
    const alwaysFlagMessages: string[] = [];
    const removeFlagCodes = new Set<string>();
    const applyPatch = (patch: Partial<ThermomixStepSetting>, message: string) => {
      const changed = Object.entries(patch).some(
        ([key, value]) =>
          JSON.stringify((step as unknown as Record<string, unknown>)[key]) !==
          JSON.stringify(value)
      );
      if (!changed) return;
      step = { ...step, ...patch };
      if (!messages.includes(message)) messages.push(message);
    };

    if (
      supportedTemperatures &&
      supportedTemperatures.length > 0 &&
      typeof step.temperature === "number" &&
      !supportedTemperatures.includes(step.temperature)
    ) {
      const snapped = nearestSupportedTemperature(step.temperature, supportedTemperatures);
      applyPatch(
        { temperature: snapped },
        `Snapped temperature ${step.temperature} °C to ${snapped} °C (${model} steps).`
      );
    }

    const modeKey = String(step.mode ?? "")
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (
      maxManualTimeSec !== undefined &&
      typeof step.timeSec === "number" &&
      step.timeSec > maxManualTimeSec &&
      !LONG_TIME_MODE_KEYS.has(modeKey) &&
      !LONG_TIME_TECHNIQUES.has(techniqueId)
    ) {
      const statedTimeSec = step.timeSec;
      const canSlowCook =
        (model === "TM6" || model === "TM7") &&
        (techniqueId === "simmer" || techniqueId === "reduce") &&
        statedTimeSec <= 8 * 3600;
      if (canSlowCook) {
        const slowCookTemp =
          typeof step.temperature === "number" && step.temperature >= 37 && step.temperature <= 98
            ? step.temperature
            : 98;
        delete step.speed;
        delete step.reverse;
        delete step.accessory;
        delete step.turboPulseSec;
        applyPatch(
          { techniqueId: "slow_cook", mode: "slow_cook", temperature: slowCookTemp },
          `Used Slow Cook for the ${Math.round(statedTimeSec / 60)} min step above the ${maxMin} min manual cap; kept the stated time.`
        );
        removeFlagCodes.add("time_over_max");
      } else {
        const manualCapSec = model === "TM31" ? 3600 : model === "TM7" ? 5999 : 5940;
        const capLabel = model === "TM7" ? "99:59" : `${Math.round(manualCapSec / 60)} min`;
        pendingSplits.set(original, { capSec: manualCapSec, statedTimeSec });
        const splitNote = `${model} manual timer maxes out at ${capLabel}; this step is split into consecutive steps.`;
        removeFlagCodes.add("time_over_max");
        alwaysFlagMessages.push(splitNote);
        applyPatch({ timeSec: manualCapSec }, splitNote);
      }
    }

    if (canCorrectDefaults) {
      if (techniqueId === "chop_coarse" || techniqueId === "chop_fine") {
        const chopAction =
          /\b(?:chop|chopped|chopping|dice|diced|mince|minced)\b/i.test(stepText) &&
          !/\b(?:blitz|blend|process|pur[eé]e)\b/i.test(stepText);
        if (chopAction) {
          const hasOnion = /\bonions?\b/i.test(stepText);
          const hasGarlic = /\bgarlic\b/i.test(stepText);
          const hasHerbs = /\b(?:herbs?|parsley|basil|coriander|thyme|chives|dill|mint)\b/i.test(
            stepText
          );
          if (hasOnion && (hasGarlic || hasHerbs)) {
            if (!stepMentionsTime(stepText)) {
              applyPatch(
                { timeSec: 3 },
                "Adjusted onion and garlic/herb chop to 3 s (section 9.6)."
              );
            }
            applyPatch(
              { speed: "7" },
              "Adjusted onion and garlic/herb chop speed to 7 (section 9.6)."
            );
          } else if (hasOnion) {
            if (!stepMentionsTime(stepText)) {
              const current = step.timeSec;
              const timeSec =
                typeof current === "number" && current >= 3 && current <= 5 ? current : 5;
              applyPatch({ timeSec }, "Adjusted onion chop to 3–5 s (section 9.6).");
            }
            applyPatch({ speed: "5" }, "Adjusted onion chop speed to 5 (section 9.6).");
          } else if (hasGarlic) {
            if (!stepMentionsTime(stepText)) {
              applyPatch({ timeSec: 3 }, "Adjusted garlic chop to 3 s (section 9.6).");
            }
            applyPatch({ speed: "7" }, "Adjusted garlic chop speed to 7 (section 9.6).");
          }
        }
      }

      if (techniqueId === "saute") {
        const gentle = GENTLE_SAUTE_TEXT.test(stepText);
        const defaultTemperature = model === "TM31" ? "varoma" : 120;
        if (!gentle && step.temperature !== defaultTemperature) {
          applyPatch(
            { temperature: defaultTemperature },
            `Set sauté temperature to ${defaultTemperature === "varoma" ? "Varoma" : `${defaultTemperature} °C`} (section 9.6).`
          );
        }
        if (step.speed !== "1") {
          applyPatch({ speed: "1" }, "Set sauté speed to 1 (section 9.6).");
        }
        if (step.timeSec === undefined || step.timeSec === null) {
          applyPatch({ timeSec: 180 }, "Set sauté default time to 3 minutes (section 9.6).");
        }
      }

      if (techniqueId === "whip_egg_whites") {
        if (step.accessory !== "butterfly") {
          applyPatch(
            { accessory: "butterfly" },
            "Added the butterfly whisk for egg whites (section 9.6)."
          );
        }
        const speed = Number(step.speed);
        if (!(Number.isFinite(speed) && speed >= 3.5 && speed <= 4)) {
          applyPatch({ speed: "3.5" }, "Set egg white speed to 3.5–4 (section 9.6).");
        }
      }

      if (techniqueId === "whip_cream") {
        if (step.accessory !== "butterfly") {
          applyPatch(
            { accessory: "butterfly" },
            "Added the butterfly whisk for cream (section 9.6)."
          );
        }
        const speed = Number(step.speed);
        if (!Number.isFinite(speed) || speed <= 0 || speed > 4 || speed === 3.5) {
          applyPatch(
            { speed: "4" },
            "Set whipped cream to speed 4 (official example 10–20 s/speed 4; do not hard-code 3.5)."
          );
        }
        if (step.timeSec === undefined && !stepMentionsTime(stepText)) {
          applyPatch(
            { timeSec: 15 },
            "Set whipped cream time to about 15 s (official example 10–20 s)."
          );
        }
      }

      if (techniqueId === "melt_chocolate") {
        if (step.temperature !== 50) {
          applyPatch({ temperature: 50 }, "Set chocolate melting to 50 °C (section 9.6).");
        }
        if (step.speed !== "2") {
          applyPatch({ speed: "2" }, "Set chocolate melting speed to 2 (section 9.6).");
        }
        const statedMeltTime = chocolateMeltTimeSeconds(stepText);
        if (statedMeltTime !== null) {
          const tolerance = Math.max(5, statedMeltTime * 0.03);
          if (
            typeof step.timeSec !== "number" ||
            Math.abs(step.timeSec - statedMeltTime) > tolerance
          ) {
            applyPatch(
              { timeSec: statedMeltTime },
              `Kept the stated chocolate melting time (${statedMeltTime % 60 === 0 ? `${statedMeltTime / 60} min` : `${statedMeltTime} s`}).`
            );
          }
        } else if (typeof step.timeSec !== "number") {
          applyPatch({ timeSec: 180 }, "Set chocolate melting time to 3 minutes (section 9.6).");
        } else if (step.timeSec < 120 || step.timeSec > 180) {
          applyPatch(
            { timeSec: 180 },
            "Clamped chocolate melting time to 2–3 minutes (section 9.6)."
          );
        }
      }

      if (techniqueId === "melt_butter") {
        if (
          typeof step.temperature !== "number" ||
          step.temperature < 50 ||
          step.temperature > 70
        ) {
          applyPatch({ temperature: 60 }, "Set butter melting to 50–70 °C (section 9.6).");
        }
        const speed = Number(step.speed);
        if (speed !== 1 && speed !== 2) {
          applyPatch({ speed: "2" }, "Set butter melting speed to 1–2 (section 9.6).");
        }
      }

      if (techniqueId === "cook_caramel" && model !== "TM31") {
        if (
          step.temperature === undefined ||
          (typeof step.temperature === "number" && step.temperature < 110)
        ) {
          applyPatch({ temperature: 110 }, "Cook caramel stays at 110 °C or above.");
        }
      }
    }

    if (
      supportedTemperatures &&
      supportedTemperatures.length > 0 &&
      typeof step.temperature === "number" &&
      !supportedTemperatures.includes(step.temperature)
    ) {
      const snapped = nearestSupportedTemperature(step.temperature, supportedTemperatures);
      applyPatch(
        { temperature: snapped },
        `Snapped temperature ${step.temperature} °C to ${snapped} °C (${model} steps).`
      );
    }

    const modeForSnap = String(step.mode ?? "")
      .toLowerCase()
      .replace(/[\s-]+/g, "_");
    if (
      (model === "TM6" || model === "TM7") &&
      typeof step.temperature === "number" &&
      (modeForSnap === "slow_cook" ||
        modeForSnap === "fermentation" ||
        techniqueId === "slow_cook" ||
        techniqueId === "ferment")
    ) {
      const ferment = modeForSnap === "fermentation" || techniqueId === "ferment";
      const allowed = ferment
        ? [37, 40, 45, 50, 55, 60, 65, 70]
        : [37, 40, 45, 50, 55, 60, 65, 70, 75, 80, 85, 90, 95, 98];
      const min = allowed[0]!;
      const max = allowed[allowed.length - 1]!;
      const clamped = Math.min(max, Math.max(min, step.temperature));
      const snapped = nearestSupportedTemperature(clamped, allowed);
      if (snapped !== step.temperature) {
        const outside = step.temperature < min || step.temperature > max;
        applyPatch(
          { temperature: snapped },
          outside
            ? `${ferment ? "Fermentation" : "Slow Cook"} temperature ${step.temperature} °C is outside ${min}–${max} °C; set to ${snapped} °C.`
            : `Snapped ${ferment ? "Fermentation" : "Slow Cook"} temperature ${step.temperature} °C to ${snapped} °C.`
        );
      }
    }

    if (!messages.length) return original;
    if (!recordFlags) {
      if (!removeFlagCodes.size && !alwaysFlagMessages.length) return step;
      const keptFlags = (step.flags ?? []).filter((flag) => !removeFlagCodes.has(flag.code));
      for (const message of alwaysFlagMessages) {
        if (
          !keptFlags.some((flag) => flag.code === POST_PROCESS_FLAG && flag.message === message)
        ) {
          keptFlags.push({ code: POST_PROCESS_FLAG, severity: "info", message });
        }
      }
      return { ...step, flags: keptFlags };
    }
    const flags = (step.flags ?? []).filter((flag) => !removeFlagCodes.has(flag.code));
    for (const message of messages) {
      if (!flags.some((flag) => flag.code === POST_PROCESS_FLAG && flag.message === message)) {
        flags.push({ code: POST_PROCESS_FLAG, severity: "info", message });
      }
    }
    return { ...step, flags };
  });
  if (!pendingSplits.size) return fixed;
  const expanded: ThermomixStepSetting[] = [];
  for (let index = 0; index < fixed.length; index += 1) {
    const step = fixed[index]!;
    const plan = pendingSplits.get(steps[index]!);
    expanded.push(step);
    if (!plan) continue;
    let remaining = plan.statedTimeSec - plan.capSec;
    let part = 2;
    while (remaining > 0) {
      const chunk = Math.min(plan.capSec, remaining);
      const minutes = Math.floor(chunk / 60);
      const rawSeconds = chunk % 60;
      const seconds = minutes >= 1 && rawSeconds === 1 ? 0 : rawSeconds;
      const label = seconds ? `${minutes} min ${seconds} sec` : `${minutes} min`;
      expanded.push({
        ...step,
        timeSec: chunk,
        text: `Repeat for ${label}.`,
        note: undefined,
        flags: [
          {
            code: POST_PROCESS_FLAG,
            severity: "info",
            message: `Continuation ${part} of a step longer than the ${model} manual timer.`,
          },
        ],
      });
      remaining -= chunk;
      part += 1;
    }
  }
  return expanded.map((step, index) => ({ ...step, stepIndex: index }));
}

/**
 * After review, restore any draft cooking technique that the reviewer turned
 * into manual_offmachine/null when the recipe step is not clearly off-machine,
 * then re-run the deterministic post-processing fixes on the reviewed steps.
 */
function finaliseReviewedSteps(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  draftSteps: ThermomixStepSetting[],
  reviewedSteps: ThermomixStepSetting[],
  library: TechniqueLibrary,
  measurementPrefs?: Partial<MeasurementPrefs> | null,
  accessories?: ThermomixAccessoriesOwned
): ThermomixStepSetting[] {
  const prefs = normaliseThermomixPrefs(measurementPrefs);
  const sourceRegion = thermomixSourceRegion(recipe, prefs);
  const draftById = new Map(draftSteps.map((step) => [step.stepIndex, step]));
  const restored: ThermomixStepInput[] = reviewedSteps.map((reviewed) => {
    const draft = draftById.get(reviewed.stepIndex);
    const draftTechnique =
      draft && draft.techniqueId !== null && draft.techniqueId !== "manual_offmachine"
        ? draft.techniqueId
        : null;
    const reviewedIsManual =
      reviewed.techniqueId === null || reviewed.techniqueId === "manual_offmachine";
    const recipeText = stepInspectionText(recipe, reviewed);
    const clearlyOffMachine =
      isClearlyManualStep(recipeText, reviewed.note ?? "") ||
      (thermomixSourceStepIndexes(reviewed).some((index) => isTadkaTemperingStep(recipe, index)) &&
        /\b(?:small\s+pan|mustard\s+seeds|cumin\s+seeds|eschallot|shallot|tinged\s+with\s+gold|spices?\s+burn|tadka|tarka)\b/i.test(
          recipeText
        )) ||
      OFF_MACHINE_ACTION.test(recipeText);
    if (draft && draftTechnique && reviewedIsManual && !clearlyOffMachine) {
      return {
        ...draft,
        flags: [...(draft.flags ?? []), ...(reviewed.flags ?? [])].filter(
          (flag, index, list) =>
            list.findIndex((item) => item.code === flag.code && item.message === flag.message) ===
            index
        ),
      };
    }
    return { ...reviewed };
  });

  const postFlags = new Map<number, ThermomixFlag[]>();
  const addFlag = (stepIndex: number, message: string) => {
    const list = postFlags.get(stepIndex) ?? [];
    if (!list.some((flag) => flag.code === POST_PROCESS_FLAG && flag.message === message)) {
      list.push({ code: POST_PROCESS_FLAG, severity: "info", message });
    }
    postFlags.set(stepIndex, list);
  };
  const cleaned = cleanSimmerSubSteps(restored, library, addFlag);
  const postProcessed = applyRecipePostProcessingFixes(model, recipe, cleaned, library);
  const allPostFlags = new Map<number, ThermomixFlag[]>();
  for (const [stepIndex, flags] of postProcessed.flags) {
    allPostFlags.set(stepIndex, [...(allPostFlags.get(stepIndex) ?? []), ...flags]);
  }
  for (const [stepIndex, flags] of postFlags) {
    const existing = allPostFlags.get(stepIndex) ?? [];
    for (const flag of flags) {
      if (!existing.some((item) => item.code === flag.code && item.message === flag.message)) {
        existing.push(flag);
      }
    }
    allPostFlags.set(stepIndex, existing);
  }
  const validated = validateThermomixSteps(model, postProcessed.steps, library).steps;
  const finalStepsBase = validated.map((step) => {
    const input = restored.find((item) => item.stepIndex === step.stepIndex);
    const preserved = (input?.flags ?? []).filter((flag) => flag.code === POST_PROCESS_FLAG);
    const flags = mergeStepFlags(
      preserved,
      allPostFlags.get(step.stepIndex) ?? [],
      step.flags ?? []
    );
    return { ...step, flags };
  });
  const finalSteps = applyPostValidationAutoFixes(model, recipe, finalStepsBase, library, {
    recordFlags: false,
  });
  const quantifiedRefs = new Set<number>();
  const withAmounts = finalSteps.map((step) => {
    if (typeof step.text !== "string") return step;
    const text = applyIngredientAmountsToStepText(
      step.text,
      step.ingredientRefs,
      recipe.ingredients,
      prefs,
      sourceRegion,
      quantifiedRefs
    );
    return text === step.text ? step : { ...step, text };
  });
  return finishWithDeterministicRepairs(model, recipe, withAmounts, library, accessories);
}

function finishWithDeterministicRepairs(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  steps: ThermomixStepSetting[],
  library: TechniqueLibrary,
  accessories?: ThermomixAccessoriesOwned
): ThermomixStepSetting[] {
  const repaired = applyDeterministicRepairs(model, recipe, steps, { accessories, library });
  const preserved = new Map<number, ThermomixFlag[]>();
  for (const step of repaired.steps) preserved.set(step.stepIndex, step.flags ?? []);
  const validated = validateThermomixSteps(model, repaired.steps, library).steps;
  const withFlags = validated.map((step, index) => {
    const kept = (preserved.get(step.stepIndex) ?? []).filter(
      (flag) =>
        flag.code === POST_PROCESS_FLAG ||
        flag.code === "bowl_state" ||
        flag.code === "accessory" ||
        flag.code === "capacity_rise_by_hand" ||
        flag.code === "fermentation_fallback"
    );
    const audit = repaired.issues
      .filter((issue) =>
        issue.stepIndex === step.stepIndex
          ? true
          : (issue.stepIndex === undefined || issue.code === "ingredient_unused") && index === 0
      )
      .map((issue): ThermomixFlag => ({
        code: issue.code,
        severity: issue.severity,
        message: issue.message,
      }));
    const merged = mergeStepFlags(kept, audit, step.flags);
    return { ...step, flags: merged };
  });
  return applyPostValidationAutoFixes(model, recipe, withFlags, library, { recordFlags: false });
}

function postProcessConversion(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  output: AiConversionOutput,
  library: TechniqueLibrary,
  measurementPrefs?: Partial<MeasurementPrefs> | null,
  accessories?: ThermomixAccessoriesOwned,
  deferDeterministicRepairs = false
): { steps: ThermomixStepSetting[]; flags: ThermomixFlag[] } {
  const prefs = normaliseThermomixPrefs(measurementPrefs);
  const sourceRegion = thermomixSourceRegion(recipe, prefs);
  const recipeIngredients = recipe.ingredients.map((ingredient) => ingredient.name);
  const rawSteps: ThermomixStepInput[] = output.steps.map((aiStep) => {
    const sourceIndexes = thermomixSourceStepIndexes({
      stepIndex: aiStep.stepIndex,
      sourceStepIndexes: aiStep.sourceStepIndexes,
    });
    const stepText = stepInspectionText(recipe, {
      stepIndex: aiStep.stepIndex,
      sourceStepIndexes: sourceIndexes,
      text: aiStep.text,
      reordered: aiStep.reordered,
    });
    const refs = aiStep.ingredientRefs.filter((ref) => ref < recipe.ingredients.length);
    const contextIngredients = refs.length
      ? refs
          .map((ref) => recipe.ingredients[ref]?.name)
          .filter((name): name is string => Boolean(name))
      : recipeIngredients;
    let techniqueId = aiStep.techniqueId;
    if (techniqueId === null) {
      if (isClearlyManualStep(stepText, aiStep.note)) {
        techniqueId = "manual_offmachine";
      } else {
        const suggestion = suggestThermomixTechnique(stepText);
        if (suggestion) techniqueId = suggestion;
      }
    }
    const setting = settingFromAi(
      model,
      recipe,
      library,
      techniqueId,
      aiStep.timeSec,
      aiStep.stepIndex,
      refs,
      stepText,
      { text: stepText, ingredients: contextIngredients }
    );
    setting.sourceStepIndexes = sourceIndexes;
    const convertedText = aiStep.text.trim();
    const fallbackText = stepSourceTexts(recipe, {
      stepIndex: aiStep.stepIndex,
      sourceStepIndexes: sourceIndexes,
    }).join(" ");
    if (convertedText || fallbackText) setting.text = convertedText || fallbackText;
    if (aiStep.reordered) setting.reordered = true;
    const note = aiStep.note.trim();
    if (note) setting.note = note;
    if (aiStep.varomaSuggestion) setting.varomaSuggestion = aiStep.varomaSuggestion;
    if (aiStep.cleaningNote) setting.cleaningNote = aiStep.cleaningNote;
    if (aiStep.subSteps?.length) {
      const subSteps: ThermomixSubStepInput[] = [];
      for (const aiSub of aiStep.subSteps) {
        const context = { text: `${stepText} ${aiSub.text}`, ingredients: contextIngredients };
        const sub = settingFromAi(
          model,
          recipe,
          library,
          aiSub.techniqueId,
          aiSub.timeSec,
          aiStep.stepIndex,
          [],
          stepText,
          context
        );
        const subStep: ThermomixSubStepInput = {
          techniqueId: sub.techniqueId ?? aiSub.techniqueId,
        };
        if (sub.timeSec !== undefined) subStep.timeSec = sub.timeSec;
        if (sub.temperature !== undefined) subStep.temperature = sub.temperature;
        if (sub.speed !== undefined) subStep.speed = sub.speed;
        if (sub.reverse !== undefined) subStep.reverse = sub.reverse;
        if (sub.mode !== undefined) subStep.mode = sub.mode;
        if (sub.accessory !== undefined) subStep.accessory = sub.accessory;
        if (sub.turboPulseSec !== undefined) subStep.turboPulseSec = sub.turboPulseSec;
        if (aiSub.text.trim()) subStep.text = aiSub.text.trim();
        if (aiSub.note.trim()) subStep.note = aiSub.note.trim();
        subSteps.push(subStep);
      }
      if (subSteps.length) setting.subSteps = subSteps;
    }
    return setting;
  });

  const extraFlags = new Map<number, ThermomixFlag[]>();
  const addExtraFlag = (stepIndex: number, message: string) => {
    const list = extraFlags.get(stepIndex) ?? [];
    if (!list.some((flag) => flag.code === POST_PROCESS_FLAG && flag.message === message)) {
      list.push({ code: POST_PROCESS_FLAG, severity: "info", message });
    }
    extraFlags.set(stepIndex, list);
  };
  for (const repair of output.repairs ?? []) {
    const targetMapped =
      repair.targetStepIndex !== undefined
        ? rawSteps.findIndex((step) => step.stepIndex === repair.targetStepIndex)
        : -1;
    const mapped =
      targetMapped >= 0
        ? targetMapped
        : rawSteps.findIndex((step) => thermomixSourceStepIndexes(step).includes(repair.stepIndex));
    const stepIndex =
      mapped >= 0
        ? mapped
        : Math.max(0, Math.min(Math.max(rawSteps.length - 1, 0), repair.stepIndex));
    addExtraFlag(stepIndex, repair.message);
  }
  const cleaned = cleanSimmerSubSteps(rawSteps, library, addExtraFlag);
  const postProcessed = applyRecipePostProcessingFixes(model, recipe, cleaned, library);
  for (const [stepIndex, flags] of extraFlags) {
    const existing = postProcessed.flags.get(stepIndex) ?? [];
    for (const flag of flags) {
      if (!existing.some((item) => item.code === flag.code && item.message === flag.message)) {
        existing.push(flag);
      }
    }
    postProcessed.flags.set(stepIndex, existing);
  }
  const quantifiedRefs = new Set<number>();
  const withAmounts = postProcessed.steps.map((step) => {
    if (typeof step.text !== "string") return step;
    const text = applyIngredientAmountsToStepText(
      step.text,
      step.ingredientRefs,
      recipe.ingredients,
      prefs,
      sourceRegion,
      quantifiedRefs
    );
    return text === step.text ? step : { ...step, text };
  });
  const validated = validateThermomixSteps(model, withAmounts, library).steps;
  const steps = validated.map((step) => {
    const fixFlags = postProcessed.flags.get(step.stepIndex);
    if (!fixFlags?.length) return step;
    return { ...step, flags: [...fixFlags, ...step.flags] };
  });
  const finalSteps = applyPostValidationAutoFixes(model, recipe, steps, library);
  const repairedSteps = deferDeterministicRepairs
    ? finalSteps
    : finishWithDeterministicRepairs(model, recipe, finalSteps, library, accessories);
  return {
    steps: repairedSteps,
    flags: repairedSteps.flatMap((step) => step.flags),
  };
}

/**
 * Add conversion-level flags after the draft (and optional reviewer) is final:
 * Needs settings for null techniques, the bowl-capacity warning on the first
 * step, and an info suggestion when a manual step clearly names a convertible
 * action. Existing validation and sub-step flags are kept.
 */
export function addConversionFlags(
  model: ThermomixModel,
  recipe: ConvertibleRecipe,
  steps: ThermomixStepSetting[],
  library?: TechniqueLibrary
): ThermomixStepSetting[] {
  const capacityMl = BOWL_CAPACITY_ML[model];
  const bowl = estimateBowlCapacity(recipe.ingredients, recipe.steps, model, 1, recipe.servings);
  const peakMl = bowl.peakVolumeMl;
  const capacityWarning: ThermomixFlag | null =
    steps.length > 0 && bowl.exceedsCapacity
      ? {
          code: "bowl_capacity",
          severity: "warning",
          message: `Estimated ~${(Math.round(peakMl / 100) / 10).toFixed(1)} L exceeds the ${model} ${(capacityMl / 1000).toFixed(1)} L bowl max — ${
            Math.ceil(peakMl / capacityMl) <= 2
              ? "cook in two batches or halve the servings"
              : `cook in ${Math.ceil(peakMl / capacityMl)} batches or reduce the servings`
          }`,
        }
      : null;
  return steps.map((step, index) => {
    let flags = (step.flags ?? []).filter(
      (flag) =>
        flag.code !== "needs_settings" &&
        flag.code !== "bowl_capacity" &&
        flag.code !== "technique_suggestion"
    );
    if (step.techniqueId === null) {
      flags = [
        { code: "needs_settings", severity: "warning", message: "Needs settings" },
        ...flags,
      ];
    }
    if (index === 0 && capacityWarning) flags = [capacityWarning, ...flags];
    if (step.techniqueId === "manual_offmachine") {
      const suggested = suggestThermomixTechnique(stepInspectionText(recipe, step));
      if (suggested) {
        const label = resolveTechnique(suggested, library)?.label ?? suggested;
        flags = [
          ...flags,
          {
            code: "technique_suggestion",
            severity: "info",
            message: `This step looks like ${label} (${suggested}) could be done in the Thermomix; review the technique.`,
          },
        ];
      }
    }
    return { ...step, flags };
  });
}

function validationErrorDetails(
  steps: ThermomixStepSetting[]
): Array<{ stepIndex: number; techniqueId: string | null; message: string }> {
  const errors: Array<{ stepIndex: number; techniqueId: string | null; message: string }> = [];
  for (const step of steps) {
    for (const flag of step.flags ?? []) {
      if (flag.severity === "error") {
        errors.push({
          stepIndex: step.stepIndex,
          techniqueId: step.techniqueId,
          message: flag.message,
        });
      }
    }
  }
  return errors;
}

async function requestValidationRepair(options: {
  prompt: { system: string; user: string };
  recipe: ConvertibleRecipe;
  model: ThermomixModel;
  settings: ThermomixSettings;
  apiKey: string;
  library: TechniqueLibrary;
  errors: Array<{ stepIndex: number; techniqueId: string | null; message: string }>;
  fetchImpl?: AiFetch;
  fallbackState: Set<string>;
}): Promise<AiConversionOutput | null> {
  const { prompt, recipe, settings, apiKey, errors, fetchImpl, fallbackState } = options;
  const errorLines = errors
    .map((error) => `- step ${error.stepIndex} (${error.techniqueId ?? "null"}): ${error.message}`)
    .join("\n");
  const user = [
    prompt.user,
    "",
    "## Validator errors to correct",
    errorLines,
    "",
    "Return one output step for every recipe step as before, following the required JSON schema. Correct only the steps listed above and keep every other step unchanged.",
  ].join("\n");
  try {
    const text = await callAi(
      {
        provider: settings.aiProvider,
        apiKey,
        model: settings.aiModel,
        baseUrl: settings.aiBaseUrl,
        system: prompt.system,
        user,
        schema: CONVERSION_SCHEMA,
        schemaName: "thermomix_conversion",
        maxTokens: 4096,
        temperature: 0,
      },
      { fetchImpl, fallbackState }
    );
    const raw = parseAiJson(text);
    return validateAiOutput(raw, recipe.steps.length, {
      fallbackText: (stepIndex) => recipe.steps[stepIndex] ?? "",
    });
  } catch {
    console.warn(
      "[thermomix-convert] validator repair call failed or was invalid; kept the original conversion."
    );
    return null;
  }
}

export interface ConvertRecipeOptions {
  recipe: ConvertibleRecipe;
  model: ThermomixModel;
  settings: ThermomixSettings;
  apiKey: string;
  fetchImpl?: AiFetch;
  fallbackState?: Set<string>;
  library?: TechniqueLibrary;
  /** User measurement preferences used for ingredient amounts in prompt and step text. */
  measurementPrefs?: Partial<MeasurementPrefs> | null;
}

export async function convertRecipe(
  options: ConvertRecipeOptions
): Promise<ThermomixConversionDraft> {
  const { recipe, model, settings, apiKey, fetchImpl, fallbackState } = options;
  const library = options.library ?? buildTechniqueLibrary();
  const prefs = normaliseThermomixPrefs(options.measurementPrefs);
  const prompt = buildConversionPrompt(recipe, model, library, prefs, settings.accessories);
  const fallback = fallbackState ?? new Set<string>();
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const text = await callAi(
      {
        provider: settings.aiProvider,
        apiKey,
        model: settings.aiModel,
        baseUrl: settings.aiBaseUrl,
        system: prompt.system,
        user: prompt.user,
        schema: CONVERSION_SCHEMA,
        schemaName: "thermomix_conversion",
        maxTokens: 4096,
        temperature: 0,
      },
      { fetchImpl, fallbackState: fallback }
    );
    try {
      const raw = parseAiJson(text);
      const output = validateAiOutput(raw, recipe.steps.length, {
        fallbackText: (stepIndex) => recipe.steps[stepIndex] ?? "",
      });
      let processed = postProcessConversion(
        model,
        recipe,
        output,
        library,
        prefs,
        settings.accessories
      );
      const initialErrors = validationErrorDetails(processed.steps);
      if (initialErrors.length > 0) {
        const repairedOutput = await requestValidationRepair({
          prompt,
          recipe,
          model,
          settings,
          apiKey,
          library,
          errors: initialErrors,
          fetchImpl,
          fallbackState: fallback,
        });
        if (repairedOutput) {
          const repaired = postProcessConversion(
            model,
            recipe,
            repairedOutput,
            library,
            prefs,
            settings.accessories
          );
          if (validationErrorDetails(repaired.steps).length < initialErrors.length) {
            processed = repaired;
          }
        }
      }
      const draftSteps = addConversionFlags(model, recipe, processed.steps, library);
      let finalSteps = draftSteps;
      let reviewer: ThermomixReviewerOutcome = { status: "off", changes: [] };
      if (settings.reviewer.enabled) {
        const reviewed = await runReviewer({
          recipe,
          model,
          steps: draftSteps,
          reviewer: settings.reviewer,
          apiKey,
          library,
          fetchImpl,
          fallbackState: fallback,
          measurementPrefs: prefs,
          accessories: settings.accessories,
        });
        reviewer = reviewed.reviewer;
        const finalised = finaliseReviewedSteps(
          model,
          recipe,
          draftSteps,
          reviewed.steps,
          library,
          prefs,
          settings.accessories
        );
        finalSteps = addConversionFlags(model, recipe, finalised, library);
        const reconciled = reconcileReviewerChanges(draftSteps, finalSteps, reviewer.changes);
        finalSteps = reconciled.steps;
        reviewer = { ...reviewer, changes: reconciled.changes };
        // Reconciliation restores draft text, which can undo the text/setting
        // alignment done while finalising the review. Run the deterministic
        // repairs again so blend-speed, time and stovetop wording stay aligned.
        finalSteps = addConversionFlags(
          model,
          recipe,
          finishWithDeterministicRepairs(model, recipe, finalSteps, library, settings.accessories),
          library
        );
      }
      return {
        model,
        steps: finalSteps,
        flags: finalSteps.flatMap((step) => step.flags),
        promptVersion: PROMPT_VERSION,
        profileVersion,
        libraryVersion: library.libraryVersion,
        reviewer,
        aiProvider: settings.aiProvider,
        aiModel: settings.aiModel,
      };
    } catch (err) {
      lastError = err instanceof Error ? err : new Error("The AI reply could not be used.");
      if (attempt === 1) break;
      // A provider that ignored the schema falls back to JSON in the prompt for the retry
      // and for later calls with this provider/model.
      if (settings.aiProvider !== "anthropic") {
        fallback.add(jsonFallbackKey(settings.aiProvider, settings.aiModel, settings.aiBaseUrl));
      }
    }
  }
  throw new Error(
    `The AI reply could not be used after two attempts: ${lastError?.message ?? "invalid reply"}`
  );
}
