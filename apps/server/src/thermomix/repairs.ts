import type {
  Ingredient,
  ThermomixAccessoriesOwned,
  ThermomixFlag,
  ThermomixModel,
  ThermomixStepSetting,
  ThermomixSubStepSetting,
} from "@ladlelink/types";
import { THERMOMIX_ACCESSORIES, thermomixSourceStepIndexes } from "@ladlelink/types";
import {
  BOWL_CAPACITY_ML,
  estimateBowlCapacity,
  ingredientVolumeMl,
  sumIngredientVolumeMl,
} from "@ladlelink/units";
import type { TechniqueLibrary } from "./library.js";

export type BowlState = "empty" | "dry_only" | "occupied" | "emptied";

interface RecipeLike {
  title: string;
  servings: number;
  steps: string[];
  ingredients: Ingredient[];
}

export interface BowlStepInfo {
  stepIndex: number;
  stateBefore: BowlState;
  stateAfter: BowlState;
  dryPrep: boolean;
  prepForLater: boolean;
  violation: boolean;
  refs: number[];
}

export const DRY_PREP_TECHNIQUES = new Set([
  "chop_coarse",
  "chop_fine",
  "grate",
  "mince",
  "grind",
  "mill",
  "mill_grind",
  "crush",
  "pulverise",
  "pulverize",
  "pulse_chop",
  "chop",
]);

const DRY_PREP_VERB =
  /\b(?:chop|chopped|chopping|grate|grated|grating|mince|minced|mincing|grind|ground|grinding|mill|milled|milling|crush|crushed|crushing|pulveri[sz]e|pulveri[sz]ed|pulse)\b/i;
const COOKING_TECHNIQUES = new Set([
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
  "mash",
  "reduce",
  "slow_cook",
  "sous_vide",
  "bechamel",
]);
const EMPTY_OR_CLEAN_TEXT =
  /\b(?:empty|emptied|transfer(?:red)?|decant(?:ed)?|rinse[ds]?|clean(?:ed)?|wash(?:ed)?|remove\s+(?:the\s+)?(?:mixture|soup|contents?|food)\s+from\s+(?:the\s+)?(?:bowl|pot|pan)|pour\s+(?:the\s+)?(?:mixture|soup|contents?)\s+out|drain\s+(?:the\s+)?bowl)\b/i;
const WET_NAME =
  /\b(?:water|stock|broth|bouillon|wine|beer|cider|juice|milk|cream|buttermilk|yoghurt|yogurt|oil|vinegar|sauce|passata|puree|purée|syrup|honey|molasses|coffee|tea|liquid|egg|eggs|butter|cheese|cream\s+cheese)\b/i;
const LIQUID_UNITS = new Set([
  "ml",
  "l",
  "litre",
  "litres",
  "liter",
  "liters",
  "cup",
  "cups",
  "tbsp",
  "tsp",
  "tablespoon",
  "tablespoons",
  "teaspoon",
  "teaspoons",
  "fl_oz",
  "pint",
  "quart",
]);
const SERVING_OR_GARNISH =
  /\b(?:serve|serving|divide (?:among|between) (?:bowls|plates)|garnish|scatter .* over|top (?:with|each)|to serve|at the table)\b/i;

function isServingStepText(text: string): boolean {
  const trimmed = text.trim();
  if (/^(?:serve|serving|divide|garnish|scatter|top with|plate|to serve)\b/i.test(trimmed))
    return true;
  return (
    SERVING_OR_GARNISH.test(trimmed) &&
    !/\b(?:cook|simmer|saut[eé]|blend|steam|melt|warm|heat|stir|mix|whisk|boil|fry|bake|knead)\b/i.test(
      trimmed
    )
  );
}

export function isServingOrFinishText(text: string): boolean {
  const trimmed = text.trim();
  if (/^(?:serve|serving|divide|garnish|scatter|top with|plate|to serve)\b/i.test(trimmed))
    return true;
  return /\b(?:scatter|sprinkle|drizzle)\b[^.]*\b(?:over|onto)\b/i.test(trimmed);
}

function ingredientTokens(ingredient: Ingredient): string[] {
  const stop = new Set([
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
    "the",
    "and",
    "with",
    "for",
    "from",
    "into",
    "about",
    "finely",
    "thinly",
    "chopped",
    "grated",
    "sliced",
    "minced",
    "peeled",
    "optional",
  ]);
  return ingredient.name
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .map((word) => word.replace(/s$/, ""))
    .filter((word) => word.length >= 3 && !stop.has(word));
}

function textMentionsIngredient(text: string, ingredient: Ingredient): boolean {
  const tokens = ingredientTokens(ingredient);
  if (!tokens.length) return false;
  const lower = text.toLowerCase();
  return tokens.some((token) =>
    new RegExp(`\\b${token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i").test(lower)
  );
}

function refsForStep(
  step: ThermomixStepSetting,
  recipeSteps: string[],
  ingredients: Ingredient[]
): number[] {
  const text =
    step.text ??
    thermomixSourceStepIndexes(step)
      .map((i) => recipeSteps[i] ?? "")
      .join(" ");
  const matched = new Set<number>();
  for (const ref of step.ingredientRefs ?? []) {
    if (Number.isInteger(ref) && ref >= 0 && ref < ingredients.length) matched.add(ref);
  }
  ingredients.forEach((ingredient, index) => {
    if (textMentionsIngredient(text, ingredient)) matched.add(index);
  });
  return [...matched].sort((a, b) => a - b);
}

function isDryPrepStep(step: ThermomixStepSetting, text: string): boolean {
  const tech = String(step.techniqueId ?? "");
  if (DRY_PREP_TECHNIQUES.has(tech)) return true;
  if (
    [
      "blend_smooth",
      "puree",
      "emulsify",
      "knead_dough",
      "mix_batter",
      "whip_cream",
      "whip_egg_whites",
    ].includes(tech)
  ) {
    if (tech !== "mix_combine") return false;
  }
  const lower = text.toLowerCase();
  if (
    /\b(?:blend|blitz|pur[eé]e|emulsif|knead|whisk|whip)\b/i.test(lower) &&
    !DRY_PREP_VERB.test(lower)
  ) {
    return false;
  }
  const isManual = step.techniqueId === null || tech === "manual_offmachine";
  if (isManual) {
    if (
      /\b(?:garnish|serve|serving|divide|top with|scatter|sprinkle|reserved|thinly\s+sliced)\b/i.test(
        lower
      )
    ) {
      return false;
    }
    return /(?:^|[.;]\s*)(?:then\s+)?(?:chop|grate|mince|grind|mill|crush|pulveri[sz]e|pulse)\s+(?:the|a|an|all|half|\d)/i.test(
      text
    );
  }
  if (DRY_PREP_VERB.test(lower) && !COOKING_TECHNIQUES.has(tech)) {
    // "grated cheese" as an ingredient description is not a prep action.
    if (isChoppingIntoMixture(text)) return false;
    if (
      /\b(?:chop|chopped|chopping)\b/i.test(lower) ||
      /(?:^|[.;]\s*)(?:then\s+)?(?:grate|mince|grind|mill|crush|pulveri[sz]e|pulse)\b/i.test(text)
    ) {
      return true;
    }
  }
  const speed = Number(String(step.speed ?? "").replace(",", "."));
  if (
    typeof step.timeSec === "number" &&
    step.timeSec <= 15 &&
    Number.isFinite(speed) &&
    speed >= 4 &&
    !step.temperature &&
    !step.mode
  ) {
    return true;
  }
  return false;
}

function stepEmptiesBowl(step: ThermomixStepSetting, text: string): boolean {
  if (!EMPTY_OR_CLEAN_TEXT.test(text)) return false;
  const tech = String(step.techniqueId ?? "");
  if (COOKING_TECHNIQUES.has(tech) && tech !== "saute") return false;
  if (step.temperature !== undefined && step.temperature !== null) return false;
  return true;
}

function hasWetRefs(refs: number[], ingredients: Ingredient[]): boolean {
  return refs.some((ref) => {
    const ingredient = ingredients[ref];
    if (!ingredient) return false;
    const unit = String(ingredient.unit ?? "").toLowerCase();
    if (LIQUID_UNITS.has(unit) && ingredientVolumeMl(ingredient) > 0) return true;
    return WET_NAME.test(`${ingredient.name} ${ingredient.notes ?? ""}`);
  });
}

function isBlendingOrEmulsifying(step: ThermomixStepSetting, text: string): boolean {
  const tech = String(step.techniqueId ?? "");
  if (
    [
      "blend_smooth",
      "puree",
      "emulsify",
      "knead_dough",
      "mix_combine",
      "mix_batter",
      "whip_egg_whites",
      "whip_cream",
      "fold_reverse",
    ].includes(tech)
  ) {
    return true;
  }
  return /\b(?:blend|blitz|pur[eé]e|emulsif|knead|whisk|mix\s+(?:together|until)|stir\s+(?:together|until)|chop\s+(?:together|all)|pulse\s+(?:to|until|all))\b/i.test(
    text
  );
}

function isChoppingIntoMixture(text: string): boolean {
  return /\b(?:chop\s+(?:together|all|until\s+combined|into\s+the)|pulse\s+(?:to|until)|blitz\s+(?:to|until)\s+(?:finely\s+)?(?:chopped|combined)|salsa|pesto|dip|tapenade|relish|until\s+finely\s+chopped|until\s+combined|into\s+the\s+mixture|through\s+the\s+mixture)\b/i.test(
    text
  );
}

/** Track bowl state and detect dry prep in an occupied bowl. */
export function modelBowlStates(
  recipe: Pick<RecipeLike, "steps" | "ingredients">,
  steps: ThermomixStepSetting[]
): BowlStepInfo[] {
  const texts = steps.map((step) => step.text ?? "");
  const refsList = steps.map((step) => refsForStep(step, recipe.steps, recipe.ingredients));
  const addedBefore = new Set<number>();
  let state: BowlState = "empty";
  const result: BowlStepInfo[] = [];
  for (let i = 0; i < steps.length; i += 1) {
    const step = steps[i]!;
    const text = texts[i]!;
    const refs = refsList[i]!;
    const stateBefore: BowlState = state;
    const dryPrep =
      isDryPrepStep(step, text) &&
      !isBlendingOrEmulsifying(step, text) &&
      !isServingOrFinishText(text);
    let prepForLater = false;
    if (dryPrep) {
      const sourceText = thermomixSourceStepIndexes(step)
        .map((sourceIndex) => recipe.steps[sourceIndex] ?? "")
        .join(" ");
      const setAsideText =
        /\b(?:set\s+aside|reserve[ds]?|to\s+use\s+later|to\s+(?:finish|serve|garnish|top)|into\s+(?:breadcrumbs|crumbs)|for\s+(?:the\s+)?(?:garnish|topping|finishing|later))\b/i.test(
          `${text} ${sourceText}`
        );
      const laterUse = refs.some((ref) => {
        const ingredient = recipe.ingredients[ref];
        if (!ingredient) return false;
        return steps.slice(i + 1).some((later) => {
          if (thermomixSourceStepIndexes(later).includes(step.stepIndex) && later === step) {
            return false;
          }
          const laterText = later.text ?? "";
          const laterRefs = later.ingredientRefs ?? [];
          return laterRefs.includes(ref) || textMentionsIngredient(laterText, ingredient);
        });
      });
      const choppingIntoMixture = isChoppingIntoMixture(text);
      prepForLater = !choppingIntoMixture && (setAsideText || laterUse);
    }
    const cleansFirst = stepEmptiesBowl(step, text);
    const violation = dryPrep && prepForLater && stateBefore === "occupied" && !cleansFirst;

    // State transition.
    const tech = String(step.techniqueId ?? "");
    const isManual = step.techniqueId === null || tech === "manual_offmachine";
    if (stepEmptiesBowl(step, text)) {
      state = "emptied";
    } else if (dryPrep && !violation) {
      state = stateBefore === "occupied" ? "occupied" : "dry_only";
    } else if (dryPrep && violation) {
      state = stateBefore;
    } else if (isManual) {
      if (!SERVING_OR_GARNISH.test(text)) {
        // Manual step that does not empty leaves bowl state unchanged.
        state = stateBefore;
      }
    } else if (
      COOKING_TECHNIQUES.has(tech) ||
      (step.temperature !== undefined && step.temperature !== null) ||
      step.mode !== undefined ||
      hasWetRefs(refs, recipe.ingredients) ||
      isBlendingOrEmulsifying(step, text)
    ) {
      state = "occupied";
    } else if (refs.length > 0) {
      state = stateBefore === "occupied" ? "occupied" : "dry_only";
    }
    for (const ref of refs) addedBefore.add(ref);
    result.push({
      stepIndex: i,
      stateBefore,
      stateAfter: state,
      dryPrep,
      prepForLater,
      violation,
      refs,
    });
  }
  return result;
}

function addInfoFlag(step: ThermomixStepSetting, message: string): ThermomixStepSetting {
  const flags = step.flags ?? [];
  if (flags.some((flag) => flag.message === message)) return step;
  return {
    ...step,
    flags: [...flags, { code: "post_process_fix", severity: "info", message }],
  };
}

function addWarningFlag(
  step: ThermomixStepSetting,
  code: string,
  message: string
): ThermomixStepSetting {
  const flags = step.flags ?? [];
  if (flags.some((flag) => flag.code === code && flag.message === message)) return step;
  return { ...step, flags: [...flags, { code, severity: "warning", message }] };
}

function ingredientDependsOnEarlierCook(
  recipe: Pick<RecipeLike, "steps" | "ingredients">,
  steps: ThermomixStepSetting[],
  prepIndex: number,
  refs: number[]
): boolean {
  const ingredients = refs
    .map((ref) => recipe.ingredients[ref])
    .filter((item): item is Ingredient => Boolean(item));
  for (let i = 0; i < prepIndex; i += 1) {
    const step = steps[i]!;
    const text = step.text ?? "";
    const cooks =
      COOKING_TECHNIQUES.has(String(step.techniqueId ?? "")) ||
      /\b(?:cook|roast|toast|bake|boil|steam|fry|brown|grill|simmer|caramelis|carameliz)\b/i.test(
        text
      );
    if (!cooks) continue;
    if (ingredients.some((ingredient) => textMentionsIngredient(text, ingredient))) return true;
  }
  return false;
}

function ensureSetAsideText(text: string): string {
  if (/\bset\s+aside\b/i.test(text)) return text;
  const trimmed = text.trim().replace(/[.!]?$/, "");
  return `${trimmed} and set aside.`;
}

function renumberSteps(steps: ThermomixStepSetting[]): ThermomixStepSetting[] {
  return steps.map((step, index) => ({ ...step, stepIndex: index }));
}

function isDanglingStepText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || /^\W*$/u.test(trimmed)) return true;
  const body = trimmed.replace(/[.!?]+$/u, "").trim();
  if (!body) return true;
  if (/\b(?:and|or|but|the|a|an|add)\s*$/i.test(body)) {
    return true;
  }
  if (/\b(and|or|then)\s+\1\b/i.test(trimmed)) return true;
  if (
    /\b(?:the|a|an|your|its|their|some|any)\s+(?:cooked|chopped|sliced|diced|grated|minced|peeled|browned|melted|mashed|softened|boiled|steamed|mixed|combined|whisked|saut[eé]ed|roasted|baked|fried|heated|warmed|drained|rinsed|crushed|ground|beaten|torn|shredded|quartered|halved|cubed|pounded|toasted|caramelis[e]d|caramelized|reduced|thickened|dissolved|divided)\s*$/iu.test(
      body
    )
  ) {
    return true;
  }
  return false;
}

function restoreTruncatedStepText(
  recipe: Pick<RecipeLike, "steps" | "ingredients">,
  inputSteps: ThermomixStepSetting[]
): ThermomixStepSetting[] {
  return inputSteps.map((step) => {
    const text = step.text ?? "";
    if (!isDanglingStepText(text)) return step;
    const sourceIndexes = thermomixSourceStepIndexes(step);
    if (!sourceIndexes.length) return step;
    const refIngredients = (step.ingredientRefs ?? [])
      .filter((ref) => Number.isInteger(ref) && ref >= 0 && ref < recipe.ingredients.length)
      .map((ref) => recipe.ingredients[ref]!)
      .filter(Boolean);
    for (const sourceIndex of sourceIndexes) {
      const sourceText = (recipe.steps[sourceIndex] ?? "").trim();
      if (!sourceText || isDanglingStepText(sourceText)) continue;
      if (sourceText.length <= text.trim().length) continue;
      if (
        refIngredients.length &&
        !refIngredients.some((ingredient) => textMentionsIngredient(sourceText, ingredient))
      ) {
        continue;
      }
      return addInfoFlag(
        { ...step, text: sourceText },
        "Restored the complete original step text after a truncated repair."
      );
    }
    return step;
  });
}

/**
 * Move occupied-bowl dry prep to the start (or clean the bowl first if the
 * ingredient depends on an earlier cooked output), keeping every step and
 * source index. Unsafe cases get a clear warning and stay unchanged.
 */
export function repairOccupiedBowlDryPrep(
  recipe: Pick<RecipeLike, "steps" | "ingredients">,
  inputSteps: ThermomixStepSetting[]
): { steps: ThermomixStepSetting[]; flags: ThermomixFlag[] } {
  let steps: ThermomixStepSetting[] = inputSteps.map((step) => ({
    ...step,
    sourceStepIndexes: step.sourceStepIndexes ?? [step.stepIndex],
    flags: [...(step.flags ?? [])],
    ...(step.subSteps
      ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: [...(sub.flags ?? [])] })) }
      : {}),
  }));
  const flags: ThermomixFlag[] = [];
  for (let pass = 0; pass < 8; pass += 1) {
    const info = modelBowlStates(recipe, steps);
    const violationIndex = info.findIndex((item) => item.violation);
    if (violationIndex < 0) break;
    const prep = steps[violationIndex]!;
    const refs = info[violationIndex]!.refs;
    if (ingredientDependsOnEarlierCook(recipe, steps, violationIndex, refs)) {
      const cleanText = "Empty the bowl into a clean bowl and rinse the mixing bowl.";
      const already = /empty the bowl into a clean bowl/i.test(prep.text ?? "");
      const nextPrep: ThermomixStepSetting = addInfoFlag(
        {
          ...prep,
          text: already ? prep.text : `${cleanText} ${prep.text ?? ""}`.trim(),
          cleaningNote: prep.cleaningNote ?? cleanText,
        },
        "Inserted an empty-and-rinse step before this prep because the ingredient depends on an earlier cooked stage."
      );
      steps[violationIndex] = nextPrep;
      const after = modelBowlStates(recipe, steps)[violationIndex];
      if (after?.violation) {
        steps[violationIndex] = addWarningFlag(
          nextPrep,
          "bowl_state",
          "Check this dry prep step: the bowl may still contain food from an earlier stage."
        );
        flags.push({
          code: "bowl_state",
          severity: "warning",
          message:
            "Dry prep step runs while the bowl holds earlier contents and could not be repaired safely.",
        });
        break;
      }
      flags.push({
        code: "post_process_fix",
        severity: "info",
        message:
          "Inserted a clean-bowl step before dry prep that depends on an earlier cooked stage.",
      });
      continue;
    }
    const moved: ThermomixStepSetting = addInfoFlag(
      {
        ...prep,
        text: ensureSetAsideText(prep.text ?? ""),
        reordered: true,
        ...(prep.flags ? { flags: [...prep.flags] } : {}),
      },
      `Moved dry prep (${prep.text ?? "step"}) to the start while the bowl is empty, marked set aside.`
    );
    const remaining = steps.filter((_, index) => index !== violationIndex);
    const firstNonPrep = remaining.findIndex((step) => step.reordered !== true);
    const insertAt = firstNonPrep < 0 ? 0 : firstNonPrep;
    remaining.splice(insertAt, 0, moved);
    steps = renumberSteps(remaining);
    flags.push({
      code: "post_process_fix",
      severity: "info",
      message: "Moved occupied-bowl dry prep to the start and marked it set aside.",
    });
  }
  return { steps: renumberSteps(steps), flags };
}

// ---------------------------------------------------------------------------
// Keep chopped food in the bowl when the next bowl step uses it straight away
// ---------------------------------------------------------------------------

const SET_ASIDE_STEP_RE =
  /\b(?:set\s+(?:(?:them|it|this|these)\s+)?aside|reserve\b|reserved\s+for\b|transfer(?:red)?\s+(?:[^.;]{0,60}?\s+)?(?:to|into)\s+(?:a\s+)?(?:bowl|plate|dish|container|jug))\b/i;
const GENUINE_SET_ASIDE_REASON_RE =
  /\b(?:for\s+(?:the\s+)?(?:garnish|topping|serving|finishing|another\s+(?:meal|day))|to\s+(?:serve|garnish|finish|top|cool)|reserved?\s+for|keep\s+(?:some\s+)?aside\s+for|leave\s+(?:it\s+|them\s+)?to\s+cool|allow\s+to\s+cool|cool\s+(?:completely|before)|marinat\w*|refrigerat\w*|chill\w*|freez\w*|fridge)\b/i;
const SET_ASIDE_NOTE_REASON_RE =
  /\b(?:for\s+later(?:\s+use)?|later\s+use|set\s+(?:(?:them|it|this|these)\s+)?aside|reserve[ds]?\b|transfer(?:red)?\s+(?:[^.;]{0,60}?\s+)?(?:to|into)\s+(?:a\s+)?(?:bowl|plate|dish|container|jug)|empty\s+bowl|emptied\s+bowl|bowl\s+(?:is|was)\s+(?:empty|free|clean)|chopped\s+first|prepared?\s+first)\b/i;
const PREP_ACTION_RE =
  /\b(?:chop(?:ped|ping)?|dic(?:e|ed|ing)|minc(?:e|ed|ing)|slic(?:e|ed|ing)|grat(?:e|ed|ing)|crush(?:ed|ing)?|peel(?:ed|ing)?|pound(?:ed|ing)?|grind(?:ing)?|ground|blitz(?:ed|ing)?|puls(?:e|ed|ing)|shred(?:ded|ding)?|zest(?:ed|ing)?|cut(?:ting)?|tear(?:ing)?|smash(?:ed|ing)?|halv(?:e|ed|ing)|quart(?:er|ered|ering)|mash(?:ed|ing)?|press(?:ed|ing)?|prep(?:are|ared|aring)?)\b/i;
const AROMATIC_INGREDIENT_RE =
  /\b(?:garlic|onions?|shallots?|leeks?|spring\s+onions?|scallions?|ginger|chillies?|chillis?|chiles?|fennel|lemongrass)\b/i;
const MIXING_TARGET_TECHNIQUES = new Set([
  "mix_combine",
  "mix_batter",
  "emulsify",
  "blend_smooth",
  "puree",
  "whip_cream",
  "whip_egg_whites",
  "knead_dough",
  "stir_gentle",
]);
const MIXING_TARGET_VERB_RE =
  /\b(?:mix|mixes|mixing|mixed|stir|stirs|stirring|stirred|combine|combines|combining|combined|fold|folds|folding|folded|blend|blends|blending|blended|whisk|whisks|whisking|whisked|beat|beats|beating|creamed?|creaming)\b/i;
const COOKING_TARGET_VERB_RE =
  /\b(?:saut[eé]|saut[eé]ing|fry|frying|heat|heating|cook|cooking|simmer|simmering|melt|melting|brown|browning|caramelis[e]|carameliz[e]|boil|boiling|roast|bake|steam)\b/i;
const NO_CLEAN_NEEDED_NOTE_RE =
  /\bno\s+need\s+to\s+(?:clean|rinse|wash)\b|\bbowl\s+(?:is|stays|remains)\s+(?:already\s+)?clean\b|\b(?:doesn'?t|does\s+not)\s+need\s+(?:cleaning|rinsing|washing|to\s+be\s+cleaned|to\s+be\s+rinsed)\b/i;
const SAME_BOWL_EXCLUDED_TARGETS = new Set([
  "steam_varoma",
  "steam_basket",
  "cook_rice_basket",
  "kettle",
]);

function isManualStep(step: ThermomixStepSetting): boolean {
  return step.techniqueId === null || step.techniqueId === "manual_offmachine";
}

function isBowlPrepStep(step: ThermomixStepSetting, text: string): boolean {
  if (isManualStep(step)) return false;
  const tech = String(step.techniqueId ?? "");
  if (DRY_PREP_TECHNIQUES.has(tech) || /^(?:chop|dice|mince|slice|grate)/i.test(tech)) {
    return true;
  }
  return /(?:^|[.;,]\s*)(?:(?:peel|trim|wash)\s+(?:and\s+)?)?(?:(?:finely|coarsely|roughly|thinly)\s+)?(?:chop|dice|mince|slice|grate)\b/i.test(
    text
  );
}

function isSameBowlUseTarget(step: ThermomixStepSetting, text: string): boolean {
  if (isManualStep(step)) return false;
  const tech = String(step.techniqueId ?? "");
  if (!tech || SAME_BOWL_EXCLUDED_TARGETS.has(tech)) return false;
  if (DRY_PREP_TECHNIQUES.has(tech) || /^(?:chop|dice|mince|slice|grate)/i.test(tech)) return false;
  if (step.accessory === "varoma" || step.accessory === "simmering_basket") return false;
  if (/\b(?:varoma|simmering\s+basket|steamer)\b/i.test(text)) return false;
  return true;
}

function sourceStartIndex(step: ThermomixStepSetting): number {
  const indexes = thermomixSourceStepIndexes(step);
  return indexes.length ? Math.min(...indexes) : step.stepIndex;
}

function wasActuallyMoved(steps: ThermomixStepSetting[], index: number): boolean {
  const source = sourceStartIndex(steps[index]!);
  return steps.some((other, otherIndex) => otherIndex > index && sourceStartIndex(other) < source);
}

function setAsideClauseStripped(clause: string): string | null {
  const match = SET_ASIDE_STEP_RE.exec(clause);
  if (!match) return clause;
  const prefix = clause
    .slice(0, match.index)
    .replace(/[\s,]+(?:and|then)?\s*$/i, "")
    .replace(/[\s,]+$/g, "")
    .trim();
  if (!prefix || /^(?:and|then)$/i.test(prefix)) return null;
  return prefix;
}

export function stripSetAsideWording(text: string): string {
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const keptSentences: string[] = [];
  for (const raw of sentences) {
    const ending = /[.!?]$/.test(raw) ? raw.slice(-1) : "";
    const body = ending ? raw.slice(0, -1) : raw;
    const clauses = body.split(/,\s*/);
    const keptClauses: string[] = [];
    for (const clause of clauses) {
      const stripped = setAsideClauseStripped(clause);
      if (!stripped) continue;
      const cleaned = stripped.trim();
      if (cleaned) keptClauses.push(cleaned);
    }
    if (!keptClauses.length) continue;
    let sentence = keptClauses.join(", ").trim();
    sentence = sentence.replace(/,\s*,/g, ", ").replace(/\s+,/g, ",");
    sentence = sentence
      .replace(/[\s,]+(?:and|then)$/i, "")
      .replace(/[\s,]+$/g, "")
      .trim();
    if (!sentence) continue;
    if (ending && !/[.!?]$/.test(sentence)) sentence += ending;
    keptSentences.push(sentence);
  }
  return keptSentences.join(" ").replace(/\s+/g, " ").trim();
}

function isCleanSetAsideStrippedPrep(original: string, stripped: string): boolean {
  if (!stripped || stripped !== stripped.trim()) return false;
  if (/\s{2,}/u.test(stripped)) return false;
  if (/[ \t]+[,.;:!?]/u.test(stripped)) return false;
  if (/(?:,,|[,;:]{2,}|,\s*[.!?])/u.test(stripped)) return false;
  if (/^(?:and|or|then|but|also|so|with|to|of|for|in|on|at|by)\b/i.test(stripped)) return false;
  if (/\b(?:and|or|then|but|with|to|of|for|in|on|at|by)\s*[.!?]?$/i.test(stripped)) return false;
  if (/[,;:]\s*$/u.test(stripped)) return false;
  if (/\b(?:and|or|then)\s+(?:and|or|then)\b/iu.test(stripped)) return false;
  if (PREP_ACTION_RE.test(original) && !PREP_ACTION_RE.test(stripped)) return false;
  return true;
}

function isMixingUseTarget(step: ThermomixStepSetting, text: string): boolean {
  if (MIXING_TARGET_TECHNIQUES.has(String(step.techniqueId ?? ""))) return true;
  return MIXING_TARGET_VERB_RE.test(text) && !COOKING_TARGET_VERB_RE.test(text);
}

function stripNoCleanNeededNote(note: string | undefined): string | undefined {
  if (!note) return note;
  if (!NO_CLEAN_NEEDED_NOTE_RE.test(note)) return note;
  const kept = note
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !NO_CLEAN_NEEDED_NOTE_RE.test(sentence))
    .join(" ")
    .trim();
  return kept || undefined;
}

const REWRITE_DESCRIPTOR_WORDS = new Set([
  "quartered",
  "halved",
  "sliced",
  "diced",
  "chopped",
  "minced",
  "grated",
  "crushed",
  "smashed",
  "shredded",
  "cubed",
  "julienned",
  "peeled",
  "trimmed",
  "washed",
  "thinly",
  "finely",
  "coarsely",
  "roughly",
  "lightly",
  "fresh",
  "freshly",
  "loosely",
  "packed",
  "large",
  "small",
  "medium",
  "big",
  "baby",
  "yellow",
  "red",
  "green",
  "white",
  "brown",
  "black",
  "pale",
  "golden",
  "dry",
  "dried",
  "plain",
  "unsalted",
  "salted",
  "extra",
  "virgin",
  "light",
  "dark",
  "whole",
  "raw",
  "cooked",
  "reserved",
  "frozen",
  "thawed",
  "cold",
  "warm",
  "hot",
  "soft",
  "firm",
  "about",
  "approx",
  "approximately",
  "pieces",
  "piece",
  "florets",
  "floret",
  "cloves",
  "clove",
  "slices",
  "slice",
  "stalks",
  "stalk",
  "sticks",
  "stick",
  "chunks",
  "chunk",
  "cubes",
  "cube",
  "wedges",
  "wedge",
  "leaves",
  "leaf",
  "sprigs",
  "sprig",
  "bulbs",
  "bulb",
  "heads",
  "head",
]);

const REWRITE_UNIT_WORDS = new Set([
  "g",
  "kg",
  "mg",
  "ml",
  "l",
  "litre",
  "liter",
  "tbsp",
  "tbs",
  "tsp",
  "cup",
  "clove",
  "can",
  "tin",
  "oz",
  "lb",
  "stick",
  "pinch",
  "handful",
  "piece",
  "slice",
  "stalk",
  "floret",
  "sprig",
  "bunch",
  "shape",
]);

const REWRITE_STOP_WORDS = new Set([
  ...REWRITE_DESCRIPTOR_WORDS,
  ...REWRITE_UNIT_WORDS,
  "the",
  "a",
  "an",
  "of",
  "and",
  "or",
  "with",
  "in",
  "for",
  "to",
  "from",
  "into",
  "on",
  "at",
  "by",
  "your",
  "its",
  "optional",
  "more",
  "plus",
  "taste",
  "garnish",
  "serve",
  "serving",
  "cut",
  "pieces",
  "pieces",
  "leaves",
  "leaf",
  "heads",
  "head",
  "bulbs",
  "bulb",
  "florets",
  "floret",
  "stalks",
  "stalk",
  "sticks",
  "stick",
  "cloves",
  "clove",
  "slices",
  "slice",
]);

const REWRITE_CONNECTOR_WORDS = new Set([
  "the",
  "a",
  "an",
  "and",
  "or",
  "then",
  "of",
  "to",
  "with",
  "into",
  "in",
  "on",
  "at",
  "by",
  "for",
  "from",
  "your",
  "its",
  "it",
  "them",
  "they",
  "their",
  "this",
  "these",
  "those",
  "as",
  "heat",
  "add",
  "adds",
  "adding",
  "put",
  "place",
  "tip",
  "stir",
  "combine",
  "mix",
  "half",
  "about",
  "approx",
  "approximately",
  "¼",
  "½",
  "¾",
  "⅓",
  "⅔",
  "⅛",
]);

function normaliseRewriteWord(word: string): string {
  return word.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
}

function stemRewriteToken(token: string): string {
  if (token.length > 3 && token.endsWith("s") && !token.endsWith("ss")) {
    return token.slice(0, -1);
  }
  return token;
}

function rewriteWordTokens(text: string): string[] {
  return (text.match(/[\p{L}\p{N}]+(?:['’][\p{L}]+)?/gu) ?? []).map((word) =>
    stemRewriteToken(normaliseRewriteWord(word))
  );
}

function rewriteSignificantTokens(name: string): string[] {
  return name
    .replace(/\([^)]*\)/g, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .map((word) => normaliseRewriteWord(word))
    .map((word) => stemRewriteToken(word))
    .filter((word) => word.length >= 2 && !REWRITE_STOP_WORDS.has(word));
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function baseTokenPattern(token: string): string {
  return [...token].map((char) => `${escapeRegex(char)}\\p{M}*`).join("");
}

function choppedIngredientPatterns(ingredients: Ingredient[]): RegExp[] {
  const patterns: RegExp[] = [];
  for (const ingredient of ingredients) {
    const significant = rewriteSignificantTokens(ingredient.name);
    if (!significant.length) continue;
    const head = significant[significant.length - 1]!;
    const modifiers = significant.slice(0, -1);
    const preWords = [...REWRITE_DESCRIPTOR_WORDS, ...modifiers].sort(
      (a, b) => b.length - a.length
    );
    const prePattern = preWords.map(baseTokenPattern).join("|");
    const headPattern = baseTokenPattern(head);
    const quantity =
      "(?:(?:about|approx\\.?|approximately|half(?:\\s+of)?)\\s+)?" +
      "(?:\\p{N}+(?:[.,/]\\p{N}+)?(?:\\s*(?:-|–|to)\\s*\\p{N}+(?:[.,/]\\p{N}+)?)?\\s*" +
      "(?:g|kg|mg|ml|l|litres?|liters?|tbsp|tbs|tsp|cups?|cloves?|cans?|tins?|oz|lb|lbs|sticks?|pinch(?:es)?|handfuls?|pieces?|slices?|stalks?|sprigs?|bunches?)?\\s+)?";
    const article = "(?:(?:the|your|a|an)\\s+)?";
    const descriptorRun = `(?:(?:(?:${prePattern})|and|or)\\s+){0,12}`;
    const suffix =
      "(?:s|es)?(?:\\s+(?:stalk\\s+pieces?|pieces?|florets?|cloves?|slices?|stalks?|sticks?|chunks?|cubes?|wedges?|leaves?|sprigs?|bulbs?|heads?))*";
    patterns.push(
      new RegExp(
        `(?<![\\p{L}\\p{N}])${quantity}${article}${descriptorRun}${headPattern}${suffix}(?![\\p{L}\\p{N}])`,
        "giu"
      )
    );
  }
  return patterns;
}

const TARGET_ACTION_VERB =
  /^(?:saut|simmer|cook|heat|melt|fry|brown|stir|mix|blend|pour|cover|bring|reduce|season|serve|garnish|remove|continue|let|leave|add|whisk|beat|knead)\w*\b/i;

const REWRITE_TIME_TEMP_RE =
  /\b\d+(?:[.,]\d+)?(?:\s*(?:-|–|to)\s*\d+(?:[.,]\d+)?)?\s*(?:°\s*[CF]|secs?|seconds?|mins?|minutes?|hours?|hrs?|h)\b/giu;

function ingredientNumberTokens(ingredient: Ingredient): string[] {
  const numbers = [ingredient.quantity, ingredient.quantityMax].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value)
  );
  const tokens: string[] = [];
  for (const value of numbers) {
    for (const part of String(value).split(/[^\p{N}]+/u)) {
      if (part) tokens.push(part);
    }
  }
  return tokens;
}

const COOKING_ACTION_FOR_ORDER_RE =
  /\b(?:saut\p{L}*|fry\p{L}*|cook\p{L}*|simmer\p{L}*|brown\p{L}*|caramelis\p{L}*|carameliz\p{L}*|boil\p{L}*|roast\p{L}*|bake\p{L}*|steam\p{L}*|heat\p{L}*|melt\p{L}*|stir\p{L}*|mix\p{L}*)\b/iu;
const COOKED_FOOD_ACTION_RE =
  /\b(?:saut\p{L}*|fry\p{L}*|cook\p{L}*|simmer\p{L}*|brown\p{L}*|caramelis\p{L}*|carameliz\p{L}*|boil\p{L}*|roast\p{L}*|bake\p{L}*|steam\p{L}*|reduce\p{L}*)\b/iu;
const DEFERRED_DURATION_RE =
  /\b\d+(?:[.,]\d+)?(?:\s*(?:-|–|to)\s*\d+(?:[.,]\d+)?)?\s*(?:°\s*[CF]|secs?|seconds?|mins?|minutes?|hours?|hrs?|h)\b/iu;
const DEFERRED_STATE_RE = /\b(?:until|when|once)\b/iu;
const DEFERRED_ORDER_MARKER_RE = /\b(?:then|after|next|finally|later)\b/iu;

function ingredientMentionPositions(text: string, ingredient: Ingredient): number[] {
  const headStems = missingIngredientHeadStems(ingredient);
  const positions: number[] = [];
  if (headStems.length) {
    for (const match of text.matchAll(/\p{L}[\p{L}\p{N}]*/gu)) {
      const stems = ingredientWordStems(match[0]);
      if (headStems.some((stem) => stems.includes(stem))) positions.push(match.index ?? 0);
    }
  }
  if (!positions.length) {
    for (const token of ingredientTokens(ingredient)) {
      const match = new RegExp(`\\b${escapeRegex(token)}`, "iu").exec(text);
      if (match) positions.push(match.index);
    }
  }
  return positions.sort((a, b) => a - b);
}

function mentionIsDonenessReference(text: string, mentionIndex: number): boolean {
  if (
    /(?:until|when|once|as\s+soon\s+as|while)\s+(?:(?:the|your|a|an)\s+)?$/iu.test(
      text.slice(0, mentionIndex)
    )
  ) {
    return true;
  }
  const after = text.slice(mentionIndex).replace(/^[\p{L}\p{N}'’-]+/u, "");
  return /^\s+(?:are|is|be|becomes?|became|turns?|starts?|have|has|soften\w*|brown\w*|caramelis\w*|carameliz\w*|release\w*)\b/iu.test(
    after
  );
}

function mentionIsDeferred(text: string, mentionIndex: number): boolean {
  if (mentionIsDonenessReference(text, mentionIndex)) return false;
  let sentenceStart = 0;
  for (const match of text.slice(0, mentionIndex).matchAll(/(?:^|[.!?]\s+)/gu)) {
    sentenceStart = (match.index ?? 0) + match[0].length;
  }
  const prefix = text.slice(sentenceStart, mentionIndex);
  if (DEFERRED_DURATION_RE.test(prefix) && COOKING_ACTION_FOR_ORDER_RE.test(prefix)) return true;
  if (DEFERRED_STATE_RE.test(prefix) && COOKING_ACTION_FOR_ORDER_RE.test(prefix)) return true;
  if (
    DEFERRED_ORDER_MARKER_RE.test(prefix) &&
    (DEFERRED_DURATION_RE.test(prefix) ||
      DEFERRED_STATE_RE.test(prefix) ||
      COOKED_FOOD_ACTION_RE.test(prefix))
  ) {
    return true;
  }
  const before = text.slice(0, sentenceStart).trim();
  if (!before) return false;
  const previousSentence = before.split(/(?<=[.!?])\s+/u).pop() ?? "";
  if (
    COOKED_FOOD_ACTION_RE.test(previousSentence) &&
    (DEFERRED_DURATION_RE.test(previousSentence) ||
      DEFERRED_STATE_RE.test(previousSentence) ||
      /\b(?:soft|softened|translucent|golden|tender|browned|done|cooked|reduced|thickened)\b/iu.test(
        previousSentence
      ))
  ) {
    return true;
  }
  return (
    /\b(?:soft|softened|translucent|golden|tender|browned|reduced|thickened)\b[^.!?]*\.$/iu.test(
      previousSentence
    ) && COOKED_FOOD_ACTION_RE.test(previousSentence)
  );
}

function ingredientHasDeferredMention(text: string, ingredient: Ingredient): boolean {
  return ingredientMentionPositions(text, ingredient).some((index) =>
    mentionIsDeferred(text, index)
  );
}

/**
 * Pure safety check for a rewritten target step: reject broken grammar,
 * mid-word cuts, stray capitalised verbs, doubled words, garbled joins,
 * leftover descriptors or quantities, dropped times/temperatures, dropped
 * deferred ingredients and dropped non-chopped words.
 */
export function isCleanRewrittenTargetText(
  original: string,
  rewritten: string,
  choppedIngredients: Ingredient[]
): boolean {
  if (!rewritten || !rewritten.trim()) return false;
  if (rewritten !== rewritten.trim()) return false;
  if (/\s{2,}/u.test(rewritten)) return false;
  if (/[ \t]+[,.;:!?]/u.test(rewritten)) return false;
  if (/(?:,,|[,;:]{2,}|,\s*[.!?])/u.test(rewritten)) return false;
  if (
    /\b(and|or|then|the|of|to|with|add|put|place|stir|mix|cook|saut[eé])\s+\1\b/iu.test(rewritten)
  ) {
    return false;
  }
  if (/\b(?:and|or|then)\s+(?:and|or|then)\b/iu.test(rewritten)) return false;
  if (
    /\b(?:and|then)\s+(?:add|put|place|tip|transfer|stir\s+in|mix\s+in|combine)\s+(?:and|then)\b/iu.test(
      rewritten
    )
  ) {
    return false;
  }
  if (
    /\b(?:add|put|place|tip|transfer|stir\s+in|mix\s+in|combine)\s+(?:and|then)\b/iu.test(rewritten)
  ) {
    return false;
  }
  if (/\b(?:add|put|place|tip|transfer)\s*(?:[.!?,;:]\s*$|\s+[.!?,;:]|$)/iu.test(rewritten)) {
    return false;
  }
  if (
    /\b(?:the|a|an|of|with|to|into|from|your|its)\s+(?:and|then|for|until|when|while|with|to|at|in|on)\b/iu.test(
      rewritten
    )
  ) {
    return false;
  }
  if (/\b(?:until|when|while|then|that|the|a|an)\s+are\b/iu.test(rewritten)) return false;
  if (/\b(?:is\s+are|are\s+is)\b/iu.test(rewritten)) return false;
  if (
    /\b(?:the|a|an|your|its)\s+(?:reserved|remaining|leftover|prepared)\s+(?=(?:and|then|for|to|until|[.,;!?]|$))/iu.test(
      rewritten
    )
  ) {
    return false;
  }
  if (/[§]/u.test(rewritten)) return false;
  if (/[,;:]\s*$/u.test(rewritten)) return false;
  if (/(?:^|[\s,;:])(?:and|or|then|with|to|of|the|a|an|for)\s*[.!?]?$/iu.test(rewritten)) {
    return false;
  }
  for (const ingredient of choppedIngredients) {
    if (
      ingredientHasDeferredMention(original, ingredient) &&
      !textMentionsIngredientHead(rewritten, ingredient)
    ) {
      return false;
    }
  }

  const sentences = rewritten
    .split(/(?<=[.!?])\s+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  if (!sentences.length) return false;
  const actionWords =
    /^(?:Add|Then|Cook|Stir|Mix|Sauté|Saute|Heat|Melt|Pour|Serve|Cover|Simmer|Blend|Season|Brown|Fry|Reduce|Bring|Place|Put|Transfer|Tip)$/u;
  for (const sentence of sentences) {
    if (!/^[\p{Lu}\p{N}]/u.test(sentence)) return false;
    const body = sentence.replace(/[.!?]+$/u, "");
    const words = body.match(/[\p{L}\p{N}]+/gu) ?? [];
    if (!words.length) return false;
    if (
      /^(?:and|or|then|but|with|to|of|the|a|an|for|in|on|at|by|until|when)$/i.test(
        normaliseRewriteWord(words[0]!)
      )
    ) {
      return false;
    }
    const last = normaliseRewriteWord(words[words.length - 1]!);
    if (/^(?:and|or|then|but|with|to|of|the|a|an|for|in|on|at|by|into|from|very)$/.test(last)) {
      return false;
    }
    const rawWords = body.split(/\s+/u);
    for (let index = 1; index < rawWords.length; index += 1) {
      const clean = rawWords[index]!.replace(/^[^\p{L}]+|[^\p{L}]+$/gu, "");
      if (actionWords.test(clean)) return false;
    }
  }

  const resultTokens = rewriteWordTokens(rewritten);
  const resultSet = new Set(resultTokens);
  for (const ingredient of choppedIngredients) {
    for (const token of rewriteSignificantTokens(ingredient.name)) {
      if (resultSet.has(token)) return false;
    }
  }

  const descriptorList = [...REWRITE_DESCRIPTOR_WORDS]
    .sort((a, b) => b.length - a.length)
    .map(baseTokenPattern)
    .join("|");
  const actionList =
    "saut|simmer|cook|heat|melt|fry|brown|stir|mix|blend|pour|cover|bring|reduce|season|serve|garnish|remove|continue|let|leave|add|whisk|beat|knead";
  const descriptorRun = new RegExp(
    `(?<![\\p{L}\\p{N}])(?:${descriptorList})(?:\\s+(?:(?:and|or)\\s+)?(?:${descriptorList})){0,8}\\s*(?=,|;|[.!?](?:\\s|$)|(?:and|then)\\s+(?:${actionList})\\w*\\b)`,
    "iu"
  );
  if (descriptorRun.test(rewritten)) return false;

  const quantityRun = new RegExp(
    `(?<![\\p{L}\\p{N}])\\p{N}+(?:[.,/]\\p{N}+)?(?:\\s*(?:-|–|to)\\s*\\p{N}+(?:[.,/]\\p{N}+)?)?\\s*(?:g|kg|mg|ml|l|litres?|liters?|tbsp|tbs|tsp|cups?|cloves?|cans?|tins?|oz|lb|lbs)?\\s*(?=,|;|[.!?](?:\\s|$)|(?:and|then)\\s+(?:${actionList})\\w*\\b)`,
    "iu"
  );
  if (quantityRun.test(rewritten)) return false;

  const originalLower = original.toLowerCase();
  for (const match of original.matchAll(REWRITE_TIME_TEMP_RE)) {
    const phrase = match[0].replace(/\s+/g, " ").trim().toLowerCase();
    if (!rewritten.toLowerCase().includes(phrase)) {
      const compact = phrase.replace(/\s+/g, "");
      if (!rewritten.toLowerCase().replace(/\s+/g, "").includes(compact)) return false;
    }
  }

  const originalTokens = rewriteWordTokens(original);
  const originalCounts = new Map<string, number>();
  for (const token of originalTokens) {
    originalCounts.set(token, (originalCounts.get(token) ?? 0) + 1);
  }
  const resultCounts = new Map<string, number>();
  for (const token of resultTokens) {
    resultCounts.set(token, (resultCounts.get(token) ?? 0) + 1);
  }
  const originalSet = new Set(originalTokens);
  const normalizedOriginal = normaliseRewriteWord(original);
  for (const token of resultSet) {
    if (originalSet.has(token)) continue;
    if (token === "add" && /\bheat\b/.test(normalizedOriginal)) continue;
    return false;
  }
  const allowedRemoved = new Set<string>(REWRITE_CONNECTOR_WORDS);
  for (const word of REWRITE_DESCRIPTOR_WORDS) {
    allowedRemoved.add(stemRewriteToken(normaliseRewriteWord(word)));
  }
  for (const word of REWRITE_UNIT_WORDS) {
    allowedRemoved.add(stemRewriteToken(normaliseRewriteWord(word)));
  }
  for (const ingredient of choppedIngredients) {
    for (const token of rewriteSignificantTokens(ingredient.name)) allowedRemoved.add(token);
    for (const token of ingredientNumberTokens(ingredient)) allowedRemoved.add(token);
  }
  for (const [token, count] of originalCounts) {
    const kept = resultCounts.get(token) ?? 0;
    if (kept >= count) continue;
    if (allowedRemoved.has(token)) continue;
    if (originalLower.includes("&") && token === "and") continue;
    return false;
  }
  return true;
}

export function rewriteTargetWithoutChoppedIngredients(
  text: string,
  ingredients: Ingredient[]
): string {
  if (!text.trim() || !ingredients.length) return text;
  const patterns = choppedIngredientPatterns(ingredients);
  if (!patterns.length) return text;
  if (ingredients.some((ingredient) => ingredientHasDeferredMention(text, ingredient))) {
    return text;
  }
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  const keptSentences: string[] = [];
  let changed = false;
  for (const raw of sentences) {
    const ending = /[.!?]+$/.exec(raw)?.[0] ?? "";
    const body = ending ? raw.slice(0, -ending.length) : raw;
    const clauses = body.split(/,\s*/);
    const kept: string[] = [];
    let pendingVerb = "";
    for (let clause of clauses) {
      const originalClause = clause;
      for (const pattern of patterns) clause = clause.replace(pattern, "§");
      if (!clause.includes("§")) {
        let clean = clause.trim().replace(/^(?:and|then)\s+/i, "");
        if (pendingVerb && clean) {
          if (TARGET_ACTION_VERB.test(clean)) {
            pendingVerb = "";
          } else {
            clean = `${pendingVerb} ${clean}`;
            pendingVerb = "";
          }
        }
        if (clean) kept.push(clean);
        continue;
      }
      changed = true;
      const leadingAdd =
        /^\s*(?:(?:and|then)\s+)?(add|put|place|stir\s+in|mix\s+in|combine|tip\s+in|transfer)\b/i.exec(
          originalClause
        );
      // Remove only the chopped-ingredient list items (with one joining
      // separator), never the rest of the clause, so other ingredients such as
      // oil or tomato paste and their quantities stay.
      const choppedItem = String.raw`(?:(?:to|with|into)\s+)?(?:(?:the|your|a|an)\s+)?§`;
      const listSep = String.raw`(?:,|and|&|\+)`;
      clause = clause.replace(
        new RegExp(String.raw`${choppedItem}\s*${listSep}\s*(?=${choppedItem})`, "giu"),
        ""
      );
      clause = clause.replace(new RegExp(String.raw`\s*${listSep}\s*${choppedItem}`, "giu"), "");
      // Keep a joining "and"/"then" when a cooking verb follows it.
      clause = clause.replace(
        new RegExp(
          String.raw`${choppedItem}\s*(?:${listSep}|then)\s*(?!\s*(?:(?:and|then)\s+)?(?:saut|simmer|cook|heat|melt|fry|brown|stir|mix|blend|pour|cover|bring|reduce|season|serve|garnish|remove|continue|let|leave|whisk|beat|knead)\w*\b)`,
          "giu"
        ),
        ""
      );
      clause = clause.replace(new RegExp(String.raw`\s*${choppedItem}`, "giu"), "");
      clause = clause.replace(/§/gu, "");
      const actionVerb = String.raw`(?:saut|simmer|cook|heat|melt|fry|brown|stir|mix|blend|pour|cover|bring|reduce|season|serve|garnish|remove|continue|let|leave|whisk|beat|knead)\w*`;
      clause = clause
        .replace(
          new RegExp(
            String.raw`^(\s*(?:add|put|place|tip\s+in|transfer))\s+(?:and|then)\s+(?=${actionVerb}\b)`,
            "iu"
          ),
          ""
        )
        .replace(new RegExp(String.raw`^(\s*add)\s+(?:and|then)\s+(?=${actionVerb}\b)`, "iu"), "")
        .replace(/^(\s*add)\s+with\s+/iu, "$1 ")
        .replace(new RegExp(String.raw`^(\s*${actionVerb}[ée]?)\s*,\s+(?=\S)`, "iu"), "$1 ");
      clause = clause
        .replace(/^\s*(?:and|then|,)\s*/iu, "")
        .replace(/\s+(?:and|then|,)\s*$/iu, "")
        .replace(/\s{2,}/gu, " ")
        .trim();
      if (
        !clause.replace(/[^\p{L}]/giu, "") ||
        /^(?:add|adds|adding|put|place|stir\s+in|mix\s+in|combine|tip\s+in)(?:\s+(?:the|a|an|them|it))?$/iu.test(
          clause
        )
      ) {
        if (leadingAdd) pendingVerb = leadingAdd[1]!.replace(/^\w/, (c) => c.toUpperCase());
        continue;
      }
      if (pendingVerb && !TARGET_ACTION_VERB.test(clause)) {
        clause = `${pendingVerb} ${clause}`;
        pendingVerb = "";
      }
      kept.push(clause);
    }
    if (!kept.length) continue;
    let sentence = kept[0]!.replace(/^(?:and|then)\s+/iu, "");
    for (let index = 1; index < kept.length; index += 1) {
      const nextClause = kept[index]!.replace(/^(?:and|then)\s+/iu, "");
      if (TARGET_ACTION_VERB.test(nextClause)) sentence = `${sentence} and ${nextClause}`;
      else sentence = `${sentence}, ${nextClause}`;
    }
    sentence = sentence
      .replace(/\s+,/gu, ",")
      .replace(/,\s*and\s+/giu, " and ")
      .replace(/\s+/gu, " ")
      .trim();
    if (ending) sentence += ending;
    sentence = sentence.charAt(0).toUpperCase() + sentence.slice(1);
    keptSentences.push(sentence);
  }
  if (!changed) return text;
  let result = keptSentences.join(" ").replace(/\s+/gu, " ").trim();
  result = result.replace(/^Heat\b([^,.;]*\b(?:oil|butter|fat|ghee)\b)/iu, "Add$1");
  if (!isCleanRewrittenTargetText(text, result, ingredients)) return text;
  return result || text;
}

function stripSetAsideFromNote(note: string | undefined): string | undefined {
  if (!note) return note;
  const stripped = stripSetAsideWording(note).trim();
  if (!stripped) return undefined;
  const kept = stripped
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence && !SET_ASIDE_NOTE_REASON_RE.test(sentence))
    .join(" ")
    .trim();
  return kept || undefined;
}

function stripSetAsideFromSubSteps(
  subSteps: ThermomixSubStepSetting[] | undefined
): ThermomixSubStepSetting[] | undefined {
  if (!subSteps) return subSteps;
  return subSteps.map((sub) => {
    if (!sub.text) return sub;
    const stripped = stripSetAsideWording(sub.text);
    if (!stripped) {
      const next = { ...sub };
      delete next.text;
      return next;
    }
    if (!isCleanSetAsideStrippedPrep(sub.text, stripped)) return sub;
    return stripped === sub.text ? sub : { ...sub, text: stripped };
  });
}

export interface SameBowlSetAsideRepair {
  prepIndex: number;
  nextIndex: number;
  sharedRefs: number[];
}

/** Find the first chop/set-aside step whose chopped food the next bowl step uses. */
export function findSameBowlSetAsideRepair(
  recipe: Pick<RecipeLike, "steps" | "ingredients">,
  steps: ThermomixStepSetting[]
): SameBowlSetAsideRepair | null {
  const info = modelBowlStates(recipe, steps);
  for (let prepIndex = 0; prepIndex < steps.length - 1; prepIndex += 1) {
    const prep = steps[prepIndex]!;
    const prepText = prep.text ?? "";
    if (!isBowlPrepStep(prep, prepText)) continue;
    const prepAllText = [
      prepText,
      prep.note ?? "",
      ...(prep.subSteps ?? []).map((sub) => sub.text ?? ""),
    ].join(" ");
    if (!SET_ASIDE_STEP_RE.test(prepAllText)) continue;
    if (GENUINE_SET_ASIDE_REASON_RE.test(prepAllText)) continue;
    const prepInfo = info[prepIndex]!;
    const prepIngredients = prepInfo.refs
      .map((ref) => recipe.ingredients[ref])
      .filter((item): item is Ingredient => Boolean(item));
    if (!prepIngredients.length) continue;
    let nextIndex = -1;
    for (let index = prepIndex + 1; index < steps.length; index += 1) {
      const candidate = steps[index]!;
      const candidateText = candidate.text ?? "";
      if (isManualStep(candidate)) {
        if (stepEmptiesBowl(candidate, candidateText)) break;
        if (
          /\b(?:bowl|transfer(?:red)?|reserve[ds]?|set\s+(?:(?:them|it)\s+)?aside|garnish|serv(?:e|ing)|plating|plate|marinat\w*|chill\w*|cool\w*|refrigerat\w*|freez\w*)\b/i.test(
            candidateText
          )
        ) {
          break;
        }
        if (
          prepIngredients.some((ingredient) => textMentionsIngredient(candidateText, ingredient))
        ) {
          break;
        }
        continue;
      }
      nextIndex = index;
      break;
    }
    if (nextIndex < 0) continue;
    const target = steps[nextIndex]!;
    const usableSubStepTexts = (target.subSteps ?? [])
      .map((sub) => sub.text ?? "")
      .filter((subText) => !/\b(?:chop|dice|mince|slice|grate)\b/i.test(subText));
    const targetText = [target.text ?? "", ...usableSubStepTexts].join(" ").trim();
    if (GENUINE_SET_ASIDE_REASON_RE.test(targetText)) continue;
    if (!isSameBowlUseTarget(target, targetText)) continue;
    const activePrepRefs = new Set<number>();
    const activePrepIngredients = prepIngredients.filter((ingredient) => {
      const ref = recipe.ingredients.indexOf(ingredient);
      if (
        ingredientMentionPositions(prepAllText, ingredient).length > 0 ||
        ingredientMentionPositions(targetText, ingredient).length > 0
      ) {
        if (ref >= 0) activePrepRefs.add(ref);
        return true;
      }
      return false;
    });
    // A deferred mention in the next bowl step (e.g. garlic added after the
    // onions soften) makes the set-aside genuine. A straight-away mention in
    // the step text itself wins over a duplicate sub-step mention.
    const mainTargetText = target.text ?? "";
    const deferredInTarget = activePrepIngredients.some((ingredient) => {
      const positions = ingredientMentionPositions(targetText, ingredient);
      if (!positions.some((index) => mentionIsDeferred(targetText, index))) return false;
      const mainPositions = ingredientMentionPositions(mainTargetText, ingredient);
      return !mainPositions.some((index) => !mentionIsDeferred(mainTargetText, index));
    });
    if (deferredInTarget) continue;
    // An aromatic set aside for a separate later cooking step is genuine too.
    const laterText = steps
      .slice(nextIndex + 1)
      .map((later) =>
        [later.text ?? "", ...(later.subSteps ?? []).map((sub) => sub.text ?? "")].join(" ")
      )
      .join(" ");
    const deferredAromaticLater = activePrepIngredients.some(
      (ingredient) =>
        ingredientMentionPositions(targetText, ingredient).length === 0 &&
        AROMATIC_INGREDIENT_RE.test(ingredient.name) &&
        ingredientMentionPositions(laterText, ingredient).length > 0
    );
    if (deferredAromaticLater) continue;
    // Only strip a set-aside when the next bowl step uses at least one of the
    // prepped items straight away (or already names it through ingredientRefs
    // after an earlier same-bowl rewrite removed the names from the text).
    const usedStraightAway = activePrepIngredients.some((ingredient) => {
      if (
        ingredientMentionPositions(targetText, ingredient).some(
          (index) => !mentionIsDeferred(targetText, index)
        )
      ) {
        return true;
      }
      if (ingredientMentionPositions(targetText, ingredient).length > 0) return false;
      const ref = recipe.ingredients.indexOf(ingredient);
      return ref >= 0 && info[nextIndex]!.refs.includes(ref);
    });
    if (!usedStraightAway) continue;
    const targetInfo = info[nextIndex]!;
    const targetRefs = new Set(targetInfo.refs);
    recipe.ingredients.forEach((ingredient, ref) => {
      if (textMentionsIngredient(targetText, ingredient)) targetRefs.add(ref);
    });
    const sharedRefs = prepInfo.refs.filter(
      (ref) => activePrepRefs.has(ref) && targetRefs.has(ref)
    );
    if (!sharedRefs.length) continue;
    return { prepIndex, nextIndex, sharedRefs };
  }
  return null;
}

/** Clear reordered on prep steps that stayed in place and keep immediate same-bowl chopped food in the bowl. */
export function repairSameBowlSetAside(
  recipe: Pick<RecipeLike, "steps" | "ingredients">,
  inputSteps: ThermomixStepSetting[]
): { steps: ThermomixStepSetting[]; flags: ThermomixFlag[] } {
  const steps: ThermomixStepSetting[] = inputSteps.map((step) => ({
    ...step,
    flags: [...(step.flags ?? [])],
    ...(step.subSteps
      ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: [...(sub.flags ?? [])] })) }
      : {}),
  }));
  const flags: ThermomixFlag[] = [];
  for (let pass = 0; pass < 8; pass += 1) {
    const plan = findSameBowlSetAsideRepair(recipe, steps);
    if (!plan) break;
    const prep = steps[plan.prepIndex]!;
    const target = steps[plan.nextIndex]!;
    const prepText = prep.text ?? "";
    const strippedPrep = stripSetAsideWording(prepText);
    if (!isCleanSetAsideStrippedPrep(prepText, strippedPrep)) break;
    const choppedIngredients = plan.sharedRefs
      .map((ref) => recipe.ingredients[ref])
      .filter((item): item is Ingredient => Boolean(item));
    const mixingTarget = isMixingUseTarget(target, target.text ?? "");
    const rewrittenText = mixingTarget
      ? (target.text ?? "")
      : rewriteTargetWithoutChoppedIngredients(target.text ?? "", choppedIngredients);
    // If the rewrite cannot safely drop the chopped names, still strip the needless
    // set-aside from the prep step and leave the target text unchanged.
    const nextPrep: ThermomixStepSetting = {
      ...prep,
      text: strippedPrep,
      subSteps: stripSetAsideFromSubSteps(prep.subSteps),
    };
    if (prep.reordered === true && !wasActuallyMoved(steps, plan.prepIndex)) {
      delete nextPrep.reordered;
    }
    const note = stripSetAsideFromNote(prep.note);
    if (note) nextPrep.note = note;
    else delete nextPrep.note;
    if (mixingTarget) {
      steps[plan.prepIndex] = nextPrep;
      const cleanedTarget = stripNoCleanNeededNote(target.cleaningNote);
      if (cleanedTarget !== target.cleaningNote) {
        const nextTarget: ThermomixStepSetting = { ...target };
        if (cleanedTarget) nextTarget.cleaningNote = cleanedTarget;
        else delete nextTarget.cleaningNote;
        steps[plan.nextIndex] = nextTarget;
      }
      continue;
    }
    const nextTarget: ThermomixStepSetting = {
      ...target,
      ...(rewrittenText !== (target.text ?? "") ? { text: rewrittenText } : {}),
      subSteps: target.subSteps?.map((sub) => {
        if (!sub.text) return sub;
        const rewritten = rewriteTargetWithoutChoppedIngredients(sub.text, choppedIngredients);
        const noSetAside = stripSetAsideWording(rewritten);
        if (!noSetAside) {
          const next = { ...sub };
          delete next.text;
          return next;
        }
        return noSetAside === sub.text ? sub : { ...sub, text: noSetAside };
      }),
    };
    const targetNote = stripSetAsideFromNote(target.note);
    if (targetNote) nextTarget.note = targetNote;
    else delete nextTarget.note;
    const cleanedTarget = stripNoCleanNeededNote(target.cleaningNote);
    if (cleanedTarget) nextTarget.cleaningNote = cleanedTarget;
    else delete nextTarget.cleaningNote;
    if (nextTarget.subSteps === undefined) delete nextTarget.subSteps;
    steps[plan.prepIndex] = nextPrep;
    steps[plan.nextIndex] = nextTarget;
  }
  return { steps, flags };
}

// ---------------------------------------------------------------------------
// Split a combined chop when one aromatic is added later after the other cooks
// ---------------------------------------------------------------------------

const SPLIT_PREP_VERB_SOURCE =
  "chop|dice|mince|slice|grate|crush|peel|pulse|blitz|pulveri[sz]e|grind|mill";
const SPLIT_PREP_MODIFIER_SOURCE =
  "finely|coarsely|roughly|thinly|freshly|lightly|peeled|trimmed|washed";
const SPLIT_PREP_VERB_RE = new RegExp(`\\b(?:${SPLIT_PREP_VERB_SOURCE})\\b`, "iu");
const SPLIT_PREP_VERB_START_RE = new RegExp(
  `^(?:(?:${SPLIT_PREP_MODIFIER_SOURCE})\\s+)*(?:${SPLIT_PREP_VERB_SOURCE})\\b`,
  "iu"
);
const SPLIT_SHARED_VERB_PREFIX_RE = new RegExp(
  `^((?:(?:${SPLIT_PREP_MODIFIER_SOURCE})\\s+)*(?:${SPLIT_PREP_VERB_SOURCE})\\b(?:\\s*,?\\s*(?:and|then)\\s+(?:(?:${SPLIT_PREP_MODIFIER_SOURCE})\\s+)*(?:${SPLIT_PREP_VERB_SOURCE})\\b)*)`,
  "iu"
);
const SPLIT_PREP_BOUNDARY_RE = new RegExp(
  `(?:[.!?]\\s+)|(?:[,;]\\s*(?:(?:and\\s+)?then\\s+|and\\s+)?(?=(?:(?:finely|coarsely|roughly|thinly|freshly|lightly|peeled|trimmed|washed)\\s+)*(?:${SPLIT_PREP_VERB_SOURCE})\\b))|(?:\\s+(?:(?:and\\s+)?then|and)\\s+(?=(?:(?:finely|coarsely|roughly|thinly|freshly|lightly|peeled|trimmed|washed)\\s+)*(?:${SPLIT_PREP_VERB_SOURCE})\\b))`,
  "giu"
);
const SPLIT_TOKEN_IGNORE = new Set([
  "and",
  "then",
  "set",
  "aside",
  "reserve",
  "reserved",
  "transfer",
  "to",
  "a",
  "an",
  "the",
  "bowl",
  "plate",
  "dish",
  "container",
  "jug",
]);

function cleanSplitPrepPart(raw: string): string | null {
  let text = raw.trim().replace(/^[,;:.\s]+/u, "");
  text = text.replace(/^(?:and|then)\s+/iu, "").trim();
  const withoutSetAside = stripSetAsideWording(text);
  if (!withoutSetAside) return null;
  text = withoutSetAside
    .replace(/\s+(?:and|then|,|;)\s*$/iu, "")
    .replace(/[\s,;:]+$/u, "")
    .trim();
  if (!text) return null;
  if (/^(?:and|then|or|but|also|so|with|to|of|for|in|on|at|by)\b/iu.test(text)) return null;
  if (/\b(?:and|then|or|but|with|to|of|for|in|on|at|by)\s*[.!?]?$/iu.test(text)) return null;
  if (/\s{2,}/u.test(text)) return null;
  if (/[ \t]+[,.;:!?]/u.test(text)) return null;
  if (/(?:,,|[,;:]{2,}|,\s*[.!?])/u.test(text)) return null;
  if (/\b(?:and|then|or)\s+(?:and|then|or)\b/iu.test(text)) return null;
  if (!SPLIT_PREP_VERB_RE.test(text)) return null;
  if (!SPLIT_PREP_VERB_START_RE.test(text)) return null;
  text = text.charAt(0).toUpperCase() + text.slice(1);
  if (!/[.!?]$/u.test(text)) text += ".";
  return text;
}

function splitSharedVerbPrepText(
  prepText: string,
  firstPos: number,
  secondPos: number
): { left: string; right: string } | null {
  if (/\btogether\b/i.test(prepText)) return null;
  const prefixMatch = SPLIT_SHARED_VERB_PREFIX_RE.exec(prepText);
  if (!prefixMatch) return null;
  const prefix = prefixMatch[1]!.trim();
  if (!prefix || prefixMatch[0].length > firstPos) return null;
  let split: { left: string; right: string } | null = null;
  for (const match of prepText.matchAll(/\s+(?:and|then)\s+|,\s*(?:and\s+)?/giu)) {
    const boundaryIndex = match.index ?? 0;
    const splitIndex = boundaryIndex + match[0].length;
    if (boundaryIndex <= firstPos || splitIndex > secondPos) continue;
    const rightRaw = prepText.slice(splitIndex);
    if (!rightRaw.trim()) continue;
    if (SPLIT_PREP_VERB_START_RE.test(rightRaw.trim())) return null;
    const cleanLeft = cleanSplitPrepPart(prepText.slice(0, boundaryIndex));
    const cleanRight = cleanSplitPrepPart(`${prefix} ${rightRaw}`);
    if (!cleanLeft || !cleanRight) continue;
    split = { left: cleanLeft, right: cleanRight };
    break;
  }
  return split;
}

function splitPrepTextForAromatic(
  prepText: string,
  deferredIngredient: Ingredient,
  otherIngredient: Ingredient
): { deferredText: string; otherText: string } | null {
  const deferredPositions = ingredientMentionPositions(prepText, deferredIngredient);
  const otherPositions = ingredientMentionPositions(prepText, otherIngredient);
  if (deferredPositions.length !== 1 || otherPositions.length !== 1) return null;
  const deferredPos = deferredPositions[0]!;
  const otherPos = otherPositions[0]!;
  if (deferredPos === otherPos) return null;
  const firstPos = Math.min(deferredPos, otherPos);
  const secondPos = Math.max(deferredPos, otherPos);
  const firstIsDeferred = deferredPos < otherPos;
  let split: { left: string; right: string } | null = null;
  SPLIT_PREP_BOUNDARY_RE.lastIndex = 0;
  for (const match of prepText.matchAll(SPLIT_PREP_BOUNDARY_RE)) {
    const boundaryIndex = match.index ?? 0;
    const splitIndex = boundaryIndex + match[0].length;
    if (boundaryIndex <= firstPos || splitIndex > secondPos) continue;
    const left = prepText.slice(0, boundaryIndex);
    const right = prepText.slice(splitIndex);
    if (!left.trim() || !right.trim()) continue;
    const leftHasFirst =
      ingredientMentionPositions(left, firstIsDeferred ? deferredIngredient : otherIngredient)
        .length > 0;
    const rightHasSecond =
      ingredientMentionPositions(right, firstIsDeferred ? otherIngredient : deferredIngredient)
        .length > 0;
    if (!leftHasFirst || !rightHasSecond) continue;
    const cleanLeft = cleanSplitPrepPart(left);
    const cleanRight = cleanSplitPrepPart(right);
    if (!cleanLeft || !cleanRight) continue;
    split = { left: cleanLeft, right: cleanRight };
    break;
  }
  if (!split) split = splitSharedVerbPrepText(prepText, firstPos, secondPos);
  if (!split) return null;
  let deferredText = firstIsDeferred ? split.left : split.right;
  const otherText = firstIsDeferred ? split.right : split.left;
  // Each part must mention only its own ingredient, never the other one.
  if (
    ingredientMentionPositions(deferredText, deferredIngredient).length === 0 ||
    ingredientMentionPositions(deferredText, otherIngredient).length > 0
  ) {
    return null;
  }
  if (
    ingredientMentionPositions(otherText, otherIngredient).length === 0 ||
    ingredientMentionPositions(otherText, deferredIngredient).length > 0
  ) {
    return null;
  }
  if (SET_ASIDE_STEP_RE.test(otherText)) return null;
  deferredText = ensureSetAsideText(deferredText);
  if (!isCleanSetAsideStrippedPrep(deferredText, deferredText)) return null;
  // Every word and quantity from the original prep must survive the split,
  // apart from the set-aside wording and joining words.
  const combined = `${deferredText} ${otherText}`;
  const combinedCounts = new Map<string, number>();
  for (const token of rewriteWordTokens(combined)) {
    combinedCounts.set(token, (combinedCounts.get(token) ?? 0) + 1);
  }
  const originalCounts = new Map<string, number>();
  for (const token of rewriteWordTokens(prepText)) {
    originalCounts.set(token, (originalCounts.get(token) ?? 0) + 1);
  }
  for (const [token, count] of originalCounts) {
    if (SPLIT_TOKEN_IGNORE.has(token)) continue;
    if ((combinedCounts.get(token) ?? 0) < count) return null;
  }
  return { deferredText, otherText };
}

function noteForSplitPart(
  note: string | undefined,
  ingredient: Ingredient,
  otherIngredient: Ingredient,
  includeGeneric: boolean
): string | undefined {
  if (!note) return undefined;
  const own = ingredientMentionPositions(note, ingredient).length > 0;
  const other = ingredientMentionPositions(note, otherIngredient).length > 0;
  if (own && !other) return note;
  if (!own && !other) return includeGeneric ? note : undefined;
  return undefined;
}

/** Split a combined chop when the aromatic is added later, after the other ingredient cooks. */
export function splitDeferredAromaticPrepSteps(
  recipe: Pick<RecipeLike, "steps" | "ingredients">,
  inputSteps: ThermomixStepSetting[]
): ThermomixStepSetting[] {
  const out: ThermomixStepSetting[] = [];
  for (let index = 0; index < inputSteps.length; index += 1) {
    const prep = inputSteps[index]!;
    const prepText = prep.text ?? "";
    const target = inputSteps[index + 1];
    if (
      !target ||
      isManualStep(prep) ||
      !isBowlPrepStep(prep, prepText) ||
      prep.subSteps?.length ||
      prep.temperature !== undefined ||
      prep.mode !== undefined ||
      prep.accessory !== undefined ||
      isManualStep(target) ||
      !isSameBowlUseTarget(target, target.text ?? "")
    ) {
      out.push(prep);
      continue;
    }
    const prepRefs = new Set<number>();
    for (const ref of prep.ingredientRefs ?? []) {
      if (Number.isInteger(ref) && ref >= 0 && ref < recipe.ingredients.length) prepRefs.add(ref);
    }
    recipe.ingredients.forEach((ingredient, ref) => {
      if (ingredientMentionPositions(prepText, ingredient).length > 0) prepRefs.add(ref);
    });
    if (prepRefs.size !== 2) {
      out.push(prep);
      continue;
    }
    const prepIngredients = [...prepRefs]
      .sort((a, b) => a - b)
      .map((ref) => recipe.ingredients[ref]!);
    if (
      prepIngredients.some(
        (ingredient) => ingredientMentionPositions(prepText, ingredient).length === 0
      )
    ) {
      out.push(prep);
      continue;
    }
    const usableSubStepTexts = (target.subSteps ?? [])
      .map((sub) => sub.text ?? "")
      .filter((subText) => !/\b(?:chop|dice|mince|slice|grate)\b/i.test(subText));
    const targetText = [target.text ?? "", ...usableSubStepTexts].join(" ").trim();
    const mentions = prepIngredients.map((ingredient) => {
      const positions = ingredientMentionPositions(targetText, ingredient);
      const deferred = positions.filter((pos) => mentionIsDeferred(targetText, pos));
      return { ingredient, positions, deferred };
    });
    if (mentions.some((item) => item.positions.length === 0)) {
      out.push(prep);
      continue;
    }
    const deferredItems = mentions.filter(
      (item) =>
        AROMATIC_INGREDIENT_RE.test(item.ingredient.name) &&
        item.deferred.length > 0 &&
        item.deferred.length === item.positions.length
    );
    if (deferredItems.length !== 1) {
      out.push(prep);
      continue;
    }
    const deferredItem = deferredItems[0]!;
    const otherItem = mentions.find((item) => item !== deferredItem)!;
    if (
      !otherItem ||
      otherItem.deferred.length > 0 ||
      Math.min(...deferredItem.positions) <= Math.max(...otherItem.positions)
    ) {
      out.push(prep);
      continue;
    }
    const splitText = splitPrepTextForAromatic(
      prepText,
      deferredItem.ingredient,
      otherItem.ingredient
    );
    if (!splitText) {
      out.push(prep);
      continue;
    }
    const deferredRef = recipe.ingredients.indexOf(deferredItem.ingredient);
    const otherRef = recipe.ingredients.indexOf(otherItem.ingredient);
    if (deferredRef < 0 || otherRef < 0) {
      out.push(prep);
      continue;
    }
    const sourceStepIndexes = prep.sourceStepIndexes ?? [prep.stepIndex];
    const originalTechnique = String(prep.techniqueId ?? "");
    const flagMessage = `Split the combined chop so ${deferredItem.ingredient.name} is chopped first and set aside.`;
    const deferredStep: ThermomixStepSetting = {
      stepIndex: prep.stepIndex,
      text: splitText.deferredText,
      sourceStepIndexes: [...sourceStepIndexes],
      ...(prep.reordered ? { reordered: true } : {}),
      techniqueId: "chop_fine",
      timeSec: 3,
      speed: "7",
      reverse: false,
      ingredientRefs: [deferredRef],
      ...(prep.cleaningNote ? { cleaningNote: prep.cleaningNote } : {}),
      ...(noteForSplitPart(prep.note, deferredItem.ingredient, otherItem.ingredient, true)
        ? {
            note: noteForSplitPart(prep.note, deferredItem.ingredient, otherItem.ingredient, true)!,
          }
        : {}),
      flags: [...(prep.flags ?? [])],
    };
    const otherStep: ThermomixStepSetting = {
      stepIndex: prep.stepIndex,
      text: splitText.otherText,
      sourceStepIndexes: [...sourceStepIndexes],
      techniqueId: DRY_PREP_TECHNIQUES.has(originalTechnique) ? originalTechnique : "chop_fine",
      timeSec: 3,
      speed: "5",
      reverse: false,
      ingredientRefs: [otherRef],
      ...(prep.cleaningNote ? { cleaningNote: prep.cleaningNote } : {}),
      ...(noteForSplitPart(prep.note, otherItem.ingredient, deferredItem.ingredient, false)
        ? {
            note: noteForSplitPart(
              prep.note,
              otherItem.ingredient,
              deferredItem.ingredient,
              false
            )!,
          }
        : {}),
      flags: [...(prep.flags ?? [])],
    };
    out.push(addInfoFlag(deferredStep, flagMessage), addInfoFlag(otherStep, flagMessage));
  }
  return renumberSteps(out);
}

// ---------------------------------------------------------------------------
// Item 7: Thermomix-native step text, consistent with settings
// ---------------------------------------------------------------------------

export interface NativeTextIssue {
  stepIndex: number;
  scope: "step" | "subStep";
  subStepIndex?: number;
  code:
    | "equipment_wording"
    | "batch_blending"
    | "time_mismatch"
    | "temperature_mismatch"
    | "speed_mismatch"
    | "hot_blend_wording";
  message: string;
}

const STOVETOP_WORDING =
  /\b(?:pot|pots|pan|pans|saucepan|saucepans|skillet|wok|dutch\s+oven|stovetop|stove|hob|turn\s+(?:the\s+)?heat|reduce\s+(?:the\s+)?heat|medium(?:[-\s]low|[-\s]high)?\s+heat|low\s+heat|high\s+heat|cover\s+(?:the\s+)?(?:pot|pan|bowl|saucepan)|remove(?:d|s)?\s+(?:the\s+\w+\s+)?from\s+(?:the\s+)?heat|return\s+(?:the\s+)?(?:pot|pan)\b|stand\s+blender|countertop\s+blender|high[\s-]speed\s+blender|blender\s+stick|stick\s+blender|immersion\s+blender|hand\s+blender|food\s+processor|heat[\s-]proof\s+vessel|in\s+batches|transfer(?:ring)?\s+each\s+batch)\b/i;
const GENUINE_EQUIPMENT_EXCEPTION =
  /(?<!dutch\s)\b(?:oven|bake|baked|baking|roast|roasted|roasting|grill|grilled|grilling|fry\s+pan\s+for\s+(?:a\s+)?separate|separate\s+(?:small\s+)?(?:pan|frying\s+pan|fry\s+pan)|another\s+(?:frying\s+)?pan|frying\s+pan\s+for|Meanwhile[^.]{0,80}(?:frying\s+pan|fry\s+pan|skillet)|tadka|tarka|serving\s+bowl)\b/i;
const BAKING_PAN_WORDING =
  /\b(?:(?:lined|greased|baking|slice|loaf|cake|pie|tart|springform|lamington|rectangular|square|round|sheet)\s+pans?|(?:press|spread|pour|transfer|scrape|tip|divide|spoon|pile|arrange)(?:ed|ing|s)?\b[^.;]{0,60}?\b(?:into|onto|in|to)\s+(?:the\s+|a\s+|an\s+)?(?:[a-z-]+\s+){0,3}pans?)\b/gi;

function maskBakingPanWording(text: string): {
  masked: string;
  restore: (value: string) => string;
} {
  const saved: string[] = [];
  const masked = text.replace(BAKING_PAN_WORDING, (match) => {
    const token = `QZBAKINGPANPROTECT${saved.length}QZ`;
    saved.push(match);
    return token;
  });
  return {
    masked,
    restore: (value: string) =>
      value.replace(
        /QZBAKINGPANPROTECT(\d+)QZ/gi,
        (_match, index: string) => saved[Number(index)] ?? ""
      ),
  };
}

function formatNativeTime(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  if (total >= 3600) {
    const hours = Math.floor(total / 3600);
    const minutes = Math.round((total % 3600) / 60);
    return minutes ? `${hours} h ${minutes} min` : `${hours} h`;
  }
  if (total >= 60) {
    const minutes = Math.floor(total / 60);
    const secondsPart = total % 60;
    return secondsPart ? `${minutes} min ${secondsPart} sec` : `${minutes} min`;
  }
  return `${total} sec`;
}

const NATIVE_TIME_MENTION =
  /(\d+(?:[.,]\d+)?|[½¼¾⅓⅔])(?:\s*(?:-|–|—|\bto\b)\s*(\d+(?:[.,]\d+)?|[½¼¾⅓⅔]))?\s*(sec(?:ond)?s?|min(?:ute)?s?|h(?:ou)?rs?|hrs?|h)(?![\p{L}])/giu;
const FRACTION_VALUES: Record<string, number> = {
  "½": 0.5,
  "¼": 0.25,
  "¾": 0.75,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
};

function parseTimeToken(token: string): number | null {
  const trimmed = token.trim();
  const fraction = trimmed.slice(-1);
  if (FRACTION_VALUES[fraction]) {
    const whole = trimmed.slice(0, -1).trim();
    return (whole ? Number(whole.replace(",", ".")) : 0) + FRACTION_VALUES[fraction]!;
  }
  const value = Number(trimmed.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

function timeMentionsIn(text: string): Array<{
  start: number;
  end: number;
  values: number[];
  ignored?: boolean;
  perBatch?: boolean;
}> {
  const mentions: Array<{
    start: number;
    end: number;
    values: number[];
    ignored?: boolean;
    perBatch?: boolean;
  }> = [];
  const covered: Array<[number, number]> = [];
  // Burst counts such as "4 x 30 sec" refer to the full settings time.
  for (const match of text.matchAll(
    /(\d{1,2})\s*(?:x|×|\*)\s*(\d+(?:[.,]\d+)?)\s*(sec(?:ond)?s?|min(?:ute)?s?)\b/giu
  )) {
    const count = Number(match[1]);
    const per = Number(match[2]!.replace(",", "."));
    const multiplier = match[3]!.toLowerCase().startsWith("m") ? 60 : 1;
    if (!Number.isFinite(count) || !Number.isFinite(per) || count <= 0 || per <= 0) continue;
    const start = match.index ?? 0;
    const end = start + match[0].length;
    covered.push([start, end]);
    mentions.push({ start, end, values: [Math.round(count * per * multiplier)] });
  }
  for (const match of text.matchAll(NATIVE_TIME_MENTION)) {
    const start = match.index ?? 0;
    const end = start + match[0].length;
    if (covered.some(([a, b]) => start < b && end > a)) continue;
    const unit = (match[3] ?? "").toLowerCase();
    const multiplier = unit.startsWith("h") ? 3600 : unit.startsWith("min") ? 60 : 1;
    const values: number[] = [];
    for (const token of [match[1], match[2]]) {
      if (!token) continue;
      const value = parseTimeToken(token);
      if (value !== null) values.push(Math.round(value * multiplier));
    }
    if (!values.length) continue;
    const before = text.slice(Math.max(0, start - 35), start).toLowerCase();
    const after = text.slice(end, end + 25).toLowerCase();
    const perBatch =
      /^\s*(?:per|a|each|for\s+each)\s+batch\b/i.test(after) ||
      /\b(?:each|per|every)\s+batch(?:\s+for)?\s*$/i.test(before);
    const sentenceStart = Math.max(
      text.lastIndexOf(".", start - 1),
      text.lastIndexOf("!", start - 1),
      text.lastIndexOf("?", start - 1)
    );
    const sentenceTail = text.slice(end);
    const sentenceEnd = /[.!?]/.exec(sentenceTail);
    const sentence = text
      .slice(sentenceStart + 1, end + (sentenceEnd?.index ?? sentenceTail.length))
      .toLowerCase();
    const offMachineTime =
      /\b(?:bake|bakes|baking|baked|oven|roast|roasts|roasting|roasted|grill|grills|grilling|grilled)\b/.test(
        sentence
      );
    const ignored = perBatch
      ? false
      : offMachineTime ||
        /\b(?:watch(?:ing)?|knead(?:ing)?|rest(?:ing)?|stand(?:ing)?|rise|rising|prove|proving|proof|chill\w*|cool\w*|freez\w*|marinat\w*|wait(?:ing)?|every|each|set aside|leave)\b/.test(
          before
        ) ||
        /^\s*(?:of\s+)?(?:bursts?|each|every|intervals?)\b/.test(after) ||
        /\b(?:bursts?)\s*$/i.test(before);
    mentions.push({
      start,
      end,
      values,
      ...(ignored ? { ignored: true } : {}),
      ...(perBatch ? { perBatch: true } : {}),
    });
  }
  mentions.sort((a, b) => a.start - b.start);
  const combined: typeof mentions = [];
  for (let i = 0; i < mentions.length; i += 1) {
    const current = mentions[i]!;
    const next = mentions[i + 1];
    const between = next ? text.slice(current.end, next.start) : "";
    const currentRaw = text.slice(current.start, current.end);
    const nextRaw = next ? text.slice(next.start, next.end) : "";
    if (
      next &&
      /^\s*$/.test(between) &&
      current.values.length === 1 &&
      next.values.length === 1 &&
      ((/\b(?:h|hrs?|hours?)\b/i.test(currentRaw) && /\b(?:min|mins|minutes?)\b/i.test(nextRaw)) ||
        (/min/i.test(currentRaw) && /sec/i.test(nextRaw)))
    ) {
      combined.push({
        start: current.start,
        end: next.end,
        values: [current.values[0]! + next.values[0]!],
        ...(current.ignored && next.ignored ? { ignored: true } : {}),
        ...(current.perBatch || next.perBatch ? { perBatch: true } : {}),
      });
      i += 1;
      continue;
    }
    combined.push(current);
  }
  return combined;
}

function replaceTimeToSettings(text: string, settingsTimes: number[]): string {
  const mainSeconds = settingsTimes.find((value) => value > 0);
  if (!mainSeconds) return text;
  const mentions = timeMentionsIn(text).filter((mention) => !mention.ignored);
  if (!mentions.length) return text;
  const near = (value: number, setting: number) =>
    Math.abs(value - setting) <= Math.max(5, setting * 0.03);
  const ranges = mentions.filter((mention) => mention.values.length > 1);
  const singles = mentions.filter((mention) => mention.values.length === 1);
  if (!ranges.length && singles.some((mention) => near(mention.values[0]!, mainSeconds))) {
    let normalised = text;
    for (let i = singles.length - 1; i >= 0; i -= 1) {
      const mention = singles[i]!;
      const value = mention.values[0]!;
      if (!near(value, mainSeconds)) {
        if (value > mainSeconds) {
          normalised = `${normalised.slice(0, mention.start)}${formatNativeTime(mainSeconds)}${normalised.slice(mention.end)}`;
        }
        continue;
      }
      if (value < 60) continue;
      const raw = text.slice(mention.start, mention.end);
      if (/\bx\b|×/i.test(raw) || !/sec/i.test(raw)) continue;
      normalised = `${normalised.slice(0, mention.start)}${formatNativeTime(mainSeconds)}${normalised.slice(mention.end)}`;
    }
    return normalised;
  }
  let candidate: { start: number; end: number; values: number[]; ignored?: boolean } | null = null;
  if (ranges.length) {
    candidate = ranges.reduce((best, mention) => {
      const distance = Math.min(...mention.values.map((value) => Math.abs(value - mainSeconds)));
      const bestDistance = best
        ? Math.min(...best.values.map((value) => Math.abs(value - mainSeconds)))
        : Infinity;
      return distance < bestDistance ? mention : best;
    });
  } else {
    const sentenceHasAction = (mention: { start: number; end: number }) => {
      const before = text.slice(0, mention.start);
      const startBoundary = Math.max(
        before.lastIndexOf("."),
        before.lastIndexOf("!"),
        before.lastIndexOf("?")
      );
      const sentenceStart = Math.max(0, startBoundary + 1);
      const after = text.slice(mention.end);
      const endMatch = /[.!?]/.exec(after);
      const sentenceEnd = mention.end + (endMatch ? endMatch.index! : after.length);
      const sentence = text.slice(sentenceStart, sentenceEnd).toLowerCase();
      return /\b(?:cook|simmer|bake|roast|fry|saut[eé]|sear|brown|steam|heat|boil|grill|knead|whip|whisk|beat|cream|mix|blend|chop|pulse|stir|thicken|reduce|caramel|melt)/i.test(
        sentence
      );
    };
    const actionable = singles.filter((mention) => mention.perBatch || sentenceHasAction(mention));
    if (!actionable.length) return text;
    candidate = actionable.reduce((best, mention) => {
      const distance = Math.abs(mention.values[0]! - mainSeconds);
      const bestDistance = best ? Math.abs(best.values[0]! - mainSeconds) : Infinity;
      return distance < bestDistance ? mention : best;
    });
  }
  if (!candidate) return text;
  return `${text.slice(0, candidate.start)}${formatNativeTime(mainSeconds)}${text.slice(candidate.end)}`;
}

function replaceTemperature(text: string, temperature: number | "varoma" | undefined): string {
  if (temperature === undefined) return text;
  const target = temperature === "varoma" ? "Varoma" : `${temperature}°C`;
  let result = text.replace(
    /\b(\d+(?:[.,]\d+)?)\s*(?:°\s*C|degrees?\s*(?:C|celsius|centigrade))\b/gi,
    (match, raw: string) => {
      const value = Number(raw.replace(",", "."));
      return typeof temperature === "number" && Math.abs(value - temperature) > 0.5
        ? target
        : match;
    }
  );
  if (typeof temperature === "number") {
    result = result.replace(
      /\bover\s+(?:low|medium(?:[\s-]low)?|medium[\s-]high|high)\s+heat\b/gi,
      `at ${target}`
    );
    result = result.replace(
      /\b(?:low|medium(?:[\s-]low)?|medium[\s-]high|high)\s+heat\b/gi,
      `at ${target}`
    );
    result = result.replace(/\bturn\s+(?:the\s+)?heat\s+(?:up|down)\s+to\s+[^.,;]*[,;]?\s*/gi, "");
  }
  return result;
}

function replaceSpeed(text: string, speed: string | undefined): string {
  if (!speed) return text;
  return text.replace(/\bspeed\s*(\d+(?:[.,]\d+)?)\b/gi, (match, raw: string) => {
    return String(Number(raw.replace(",", "."))) === String(Number(speed.replace(",", ".")))
      ? match
      : `speed ${speed}`;
  });
}

function cleanNativeWording(
  text: string,
  options: {
    capacitySplit: boolean;
    settings?: Pick<
      ThermomixStepSetting,
      "timeSec" | "temperature" | "speed" | "reverse" | "mode"
    > & { techniqueId?: string | null };
    subSteps?: ThermomixSubStepSetting[];
    hotBlendSpeed?: string;
  }
): string {
  const cap = (value: string) => (value ? value.charAt(0).toUpperCase() + value.slice(1) : value);
  const panMask = maskBakingPanWording(text);
  let result = panMask.masked.replace(/\s+on\s+(?:medium(?:\s+(?:low|high))?|low|high):/gi, ":");
  result = result.replace(
    /\bWith (?:a |the )?(?:(?:stick|immersion|hand)\s+blender|blender\s+stick)(?: stick)?\s+(?:running|going)(?: on high)?/gi,
    "With the Thermomix running on high"
  );
  result = result.replace(/\bIf you use a stove,\s*/gi, "If you melt it separately, ");
  result = result.replace(
    /\bAlternatively,\s*use an? (?:immersion|stick|hand) blender\s*\([^)]*\)\.?/gi,
    "Alternatively, blend a little less for a less creamy texture."
  );
  result = result.replace(
    /\bthat the (?:blender stick|stick blender|immersion blender) fits in all the way to the base\b/gi,
    "that is deep enough"
  );
  if (!options.capacitySplit) {
    result = result.replace(
      /\(\s*work in (?:a couple of |two |several )?batches if needed and ([^)]+)\)/gi,
      (_match, rest: string) => `(${cap(rest)})`
    );
    result = result.replace(
      /\bwork in (?:a couple of |two |several )?batches if needed and\s*/gi,
      ""
    );
    result = result.replace(
      /\bWorking in (?:a couple of |two |several )?batches\s*\(([^)]+)\),\s*carefully transfer\s+(?:several cups of\s+)?(.+?)\s*to your (?:stand |high-speed )?blender\./gi,
      (_match, warning: string, mixture: string) =>
        `${cap(warning.replace(/\bblender\b/gi, "Thermomix"))} Carefully transfer ${mixture}${/[—–-]$/.test(mixture) ? "" : " "}to the Thermomix.`
    );
    result = result.replace(
      /\b(?:carefully\s+)?transfer\s+(?:several cups of\s+)?(.+?)\s+to\s+(?:your\s+|the\s+|a\s+)?(?:stand\s+|high-speed\s+)?(?:blender|Thermomix(?: bowl)?)\s+and\s+(blend|pur[eé]e)\b/gi,
      (_match, mixture: string, verb: string) => `${cap(verb)} ${mixture} in the Thermomix`
    );
    result = result.replace(
      /,?\s*then transfer (?:the )?mixture to a (?:heat-proof|heatproof) vessel temporarily/gi,
      ""
    );
    result = result.replace(
      /,?\s*transferring each batch to a (?:heat-proof|heatproof) vessel temporarily/gi,
      ""
    );
    result = result.replace(/,?\s*as you blend the rest/gi, "");
    result = result.replace(/,?\s*Repeat in batches and\s*/gi, " ");
    result = result.replace(/\s*\bin (?:a couple of |two |several )?batches\b/gi, "");
    result = result.replace(/\b(?:heat-proof|heatproof)\s+vessel\b/gi, "bowl");
  } else {
    result = result.replace(
      /\b(?:transfer(?:ring)?\s+(?:each\s+batch\s+)?to\s+(?:a\s+)?(?:heat-proof\s+)?(?:vessel|bowl)\s+temporarily|heat-proof\s+vessel)/gi,
      "the Thermomix bowl"
    );
  }
  result = result.replace(
    /\breturn\s+(?:the\s+)?(?:pot|pan)\s+to\s+(?:medium(?:[- ]low)?|low|medium-high|high)?\s*heat\s*(?:and\s+)?/gi,
    ""
  );
  result = result.replace(/^\s*(?:and\s+)?add\b/i, "Add");
  result = result.replace(
    /\bremove\s+(?:the\s+)?(?:pot|pan|bowl)?\s*from\s+(?:the\s+)?heat\.?/gi,
    ""
  );
  // "Remove the soup from the heat" means stop cooking, not lifting the food out.
  result = result.replace(
    /\bremove\s+(the\s+[a-z]+(?:\s+[a-z]+)?)\s+from\s+(?:the\s+)?heat\b/gi,
    "stop heating $1"
  );
  // A stripped "remove from the stove" can leave a dangling "then immediately".
  result = result.replace(
    /\bthen\s+immediately\s*([.!?])/gi,
    "then remove it from the bowl immediately$1"
  );
  result = result.replace(
    /\breduce\s+(?:the\s+)?heat\s+so\s+it(?:'s|\s+is)\s+simmering(?:\s+rapidly)?/gi,
    "simmer gently"
  );
  result = result.replace(/\bturn\s+(?:the\s+)?heat\s+(?:up|down)\s+to\s+[^.!?]*[.!?]?\s*/gi, "");
  result = result.replace(
    /\b(?:turn|reduce)\s+(?:the\s+)?heat(?:\s+(?:up|down))?(?:\s+to\s+(?:low|medium(?:\s+(?:low|high))?|high|a\s+gentle\s+[a-z]+|gentle\s+[a-z]+))?[,;]?\s*(?:and\s+)?/gi,
    ""
  );
  result = result.replace(/\bcover(?:ed)?\s+with\s+(?:the\s+)?lid\b/gi, "with the lid on");
  result = result.replace(/\bcovered\b/gi, "with the lid on");
  result = result.replace(
    /\bcover\b\s*,?\s*(?:the\s+)?(?:pot|pan|bowl)?\s*,?\s*(?:and\s+|to\s+)?/gi,
    ""
  );
  result = result.replace(/\bremove\s+from\s+Thermomix\b/gi, "remove from the bowl");
  result = result.replace(
    /\b(?:a\s+)?(?:large\s+|small\s+|heavy\s+(?:based\s+)?|deep\s+)?(?:dutch\s+oven\s+or\s+(?:soup\s+|cooking\s+)?pot|dutch\s+oven|soup\s+pot|cooking\s+pot|stock\s+pot|saucepan|sauce\s+pan|frying\s+pan|fry\s+pan|skillet|wok|pans?|pot)\b/gi,
    "bowl"
  );
  result = result.replace(/\bstovetop\b|\bstove\b|\bhob\b/gi, "Thermomix");
  result = result.replace(
    /\b(?:stand\s+blender|countertop\s+blender|high[\s-]speed\s+blender|blender\s+stick|stick\s+blender|immersion\s+blender|hand\s+blender|food\s+processor|blender)\b/gi,
    "Thermomix"
  );
  result = result.replace(/\bmicrowave[\s-]?(?:proof|safe)\b/gi, "heatproof");
  result = result.replace(/\bin the microwave\b/gi, "in the Thermomix");
  result = result.replace(/\bmicrowave\b/gi, /chocolate/i.test(result) ? "Melt" : "Heat");
  result = result.replace(/\bin a bowl\b/gi, "in the bowl");
  result = result.replace(/\bin bowl\b/gi, "in the bowl");
  result = result.replace(/\binto bowl\b/gi, "into the bowl");
  result = result.replace(/\bonto bowl\b/gi, "onto the bowl");
  result = result.replace(/\bto a Thermomix\b/gi, "to the Thermomix");
  result = result.replace(/\bwith a Thermomix\b/gi, "with the Thermomix");
  result = result.replace(/\ba Thermomix\b/gi, "the Thermomix");
  result = result.replace(/\ban? Thermomix\b/g, "the Thermomix");
  result = result.replace(/\bThermomix stick\b/gi, "Thermomix");
  result = result.replace(/\bin the Thermomix bowl\b/gi, "in the bowl");
  result = result.replace(/\bThermomix bowl bowl\b/gi, "bowl");
  result = result.replace(
    /\b(?:over|on|at)\s+(?:low|medium(?:[- ][a-z]+)?|high|gentle)\s+heat\b/gi,
    ""
  );
  if (options.settings) {
    result = replaceTemperature(result, options.settings.temperature);
    result = replaceSpeed(result, options.settings.speed);
    const times = [
      ...(typeof options.settings.timeSec === "number" ? [options.settings.timeSec] : []),
      ...(options.subSteps ?? [])
        .map((sub) => sub.timeSec)
        .filter((value): value is number => typeof value === "number"),
    ];
    result = replaceTimeToSettings(result, times);
  }
  result = result
    .replace(/^[\s.,;:]+/, "")
    .replace(/\s+([.,;:])/g, "$1")
    .replace(/:\s*\./g, ":")
    .replace(/\.\s*\./g, ".")
    .replace(/\bthen\s+and\s+/gi, "then ")
    .replace(/\.\s+and\s+/g, ". ")
    .replace(
      /([.!?]\s+)([a-z])/g,
      (_match, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`
    )
    .replace(/\s{2,}/g, " ")
    .trim();
  if (result) result = cap(result);
  if (result && !/[.!?)]$/.test(result)) result += ".";
  if (options.hotBlendSpeed && !/gradual|increas/i.test(result)) {
    result += ` Increase the speed gradually to speed ${options.hotBlendSpeed}.`;
  }
  if (options.hotBlendSpeed && !/measuring cup/i.test(result)) {
    result += " Keep the measuring cup on.";
  }
  return panMask.restore(result.replace(/\s{2,}/g, " ").trim());
}

function isHotBlendStep(
  step: ThermomixStepSetting,
  steps: ThermomixStepSetting[],
  index: number
): boolean {
  const tech = String(step.techniqueId ?? "");
  const blending =
    tech === "blend_smooth" ||
    tech === "puree" ||
    step.mode === "blend" ||
    (step.subSteps ?? []).some(
      (sub) =>
        sub.techniqueId === "blend_smooth" || sub.techniqueId === "puree" || sub.mode === "blend"
    );
  if (!blending) return false;
  const hot =
    (typeof step.temperature === "number" && step.temperature > 60) ||
    step.temperature === "varoma" ||
    steps
      .slice(0, index)
      .some((prev) => typeof prev.temperature === "number" && prev.temperature > 60);
  return hot;
}

export function detectNonThermomixText(
  recipe: RecipeLike,
  model: ThermomixModel,
  steps: ThermomixStepSetting[]
): NativeTextIssue[] {
  const issues: NativeTextIssue[] = [];
  const checkText = (
    step: ThermomixStepSetting,
    text: string,
    scope: "step" | "subStep",
    subStepIndex?: number,
    settings: Pick<
      ThermomixStepSetting,
      "timeSec" | "temperature" | "speed" | "reverse" | "mode"
    > & { techniqueId?: string | null } = step
  ) => {
    if (!text.trim()) return;
    const offMachineStep = step.techniqueId === "manual_offmachine";
    if (!offMachineStep && STOVETOP_WORDING.test(maskBakingPanWording(text).masked)) {
      if (
        !/\b(?:stand blender|stick blender|blender|in batches)\b/i.test(text) &&
        GENUINE_EQUIPMENT_EXCEPTION.test(text)
      ) {
        // Genuine oven / separate-component / serving equipment is legitimate.
      } else {
        issues.push({
          stepIndex: step.stepIndex,
          scope,
          ...(subStepIndex !== undefined ? { subStepIndex } : {}),
          code: /\b(?:in\s+batches|heat-proof\s+vessel|transfer(?:ring)?\s+each\s+batch)\b/i.test(
            text
          )
            ? "batch_blending"
            : "equipment_wording",
          message:
            "Step text uses stovetop or countertop equipment wording instead of Thermomix wording.",
        });
      }
    }
    if (typeof settings.timeSec === "number" && settings.timeSec > 0) {
      const subTimes =
        scope === "step"
          ? (step.subSteps ?? [])
              .map((sub) => sub.timeSec)
              .filter((value): value is number => typeof value === "number" && value > 0)
          : [];
      const mentions = timeMentionsIn(text)
        .filter((mention) => !mention.ignored)
        .filter(
          (mention) =>
            !(
              mention.values.length === 1 &&
              subTimes.some(
                (value) => Math.abs(mention.values[0]! - value) <= Math.max(5, value * 0.03)
              )
            )
        );
      if (mentions.length) {
        const matchesSetting = (mention: { values: number[] }) =>
          mention.values.length === 1 &&
          Math.abs(mention.values[0]! - settings.timeSec!) <= Math.max(5, settings.timeSec! * 0.03);
        const settingStated = mentions.some(matchesSetting);
        const anyMatch = mentions.every(
          (mention) =>
            matchesSetting(mention) ||
            (settingStated && mention.values.length === 1 && mention.values[0]! < settings.timeSec!)
        );
        if (!anyMatch) {
          issues.push({
            stepIndex: step.stepIndex,
            scope,
            ...(subStepIndex !== undefined ? { subStepIndex } : {}),
            code: "time_mismatch",
            message: `Step text time does not match the ${formatNativeTime(settings.timeSec)} setting.`,
          });
        }
      }
    }
    if (typeof settings.temperature === "number") {
      const tempMatch = /(\d+(?:[.,]\d+)?)\s*(?:°\s*C|degrees?\s*(?:C|celsius|centigrade))\b/i.exec(
        text
      );
      if (
        tempMatch &&
        Math.abs(Number(tempMatch[1]!.replace(",", ".")) - settings.temperature) > 0.5
      ) {
        issues.push({
          stepIndex: step.stepIndex,
          scope,
          ...(subStepIndex !== undefined ? { subStepIndex } : {}),
          code: "temperature_mismatch",
          message: `Step text temperature does not match the ${settings.temperature}°C setting.`,
        });
      }
    }
    if (settings.speed) {
      const speedMatch = /\bspeed\s*(\d+(?:[.,]\d+)?)\b/i.exec(text);
      const allowedSpeeds = [
        settings.speed,
        ...(scope === "step"
          ? (step.subSteps ?? [])
              .map((sub) => sub.speed)
              .filter((value): value is string => typeof value === "string" && value.length > 0)
          : []),
      ].map((value) => String(Number(String(value).replace(",", "."))));
      if (speedMatch && !allowedSpeeds.includes(String(Number(speedMatch[1]!.replace(",", "."))))) {
        issues.push({
          stepIndex: step.stepIndex,
          scope,
          ...(subStepIndex !== undefined ? { subStepIndex } : {}),
          code: "speed_mismatch",
          message: `Step text speed does not match the speed ${settings.speed} setting.`,
        });
      }
    }
    const scopeIsBlend =
      scope === "subStep"
        ? (settings as unknown as ThermomixSubStepSetting).techniqueId === "blend_smooth" ||
          (settings as unknown as ThermomixSubStepSetting).techniqueId === "puree" ||
          (settings as unknown as ThermomixSubStepSetting).mode === "blend"
        : settings.techniqueId === "blend_smooth" ||
          settings.techniqueId === "puree" ||
          settings.mode === "blend";
    if (
      scopeIsBlend &&
      isHotBlendStep(step, steps, steps.indexOf(step)) &&
      settings.speed &&
      Number(settings.speed) >= 5 &&
      (!/gradual|increas/i.test(text) || !/measuring cup/i.test(text))
    ) {
      issues.push({
        stepIndex: step.stepIndex,
        scope,
        ...(subStepIndex !== undefined ? { subStepIndex } : {}),
        code: "hot_blend_wording",
        message: "Hot blending needs gradual speed-increase wording and the measuring cup on.",
      });
    }
  };
  for (const step of steps) {
    checkText(step, step.text ?? "", "step");
    for (let index = 0; index < (step.subSteps ?? []).length; index += 1) {
      const sub = step.subSteps![index]!;
      checkText(step, sub.text ?? "", "subStep", index, {
        ...sub,
        timeSec: sub.timeSec,
        temperature: sub.temperature,
        speed: sub.speed,
        reverse: sub.reverse,
        mode: sub.mode,
      } as Pick<ThermomixStepSetting, "timeSec" | "temperature" | "speed" | "reverse" | "mode"> & {
        techniqueId?: string | null;
      });
    }
  }
  return issues;
}

export function repairThermomixNativeText(
  recipe: RecipeLike,
  model: ThermomixModel,
  inputSteps: ThermomixStepSetting[]
): { steps: ThermomixStepSetting[]; issues: NativeTextIssue[] } {
  const beforeIssues = detectNonThermomixText(recipe, model, inputSteps);
  const needsCapacityCheck = inputSteps.some((item) =>
    /\b(?:batch|blender|vessel)\b/i.test(
      `${item.text ?? ""} ${(item.subSteps ?? []).map((sub) => sub.text ?? "").join(" ")}`
    )
  );
  const capacity = needsCapacityCheck
    ? estimateBowlCapacity(recipe.ingredients, recipe.steps, model, 1, recipe.servings)
    : null;
  const capacitySplit = Boolean(capacity && capacity.peakVolumeMl > capacity.maxCapacityMl);
  const steps = inputSteps.map((step, index) => {
    let changed = false;
    let text = step.text ?? "";
    if (text) {
      const genuineException =
        step.techniqueId === "manual_offmachine" ||
        (GENUINE_EQUIPMENT_EXCEPTION.test(text) &&
          !/\b(?:pot|saucepan|skillet|stovetop|hob|remove\s+from\s+heat|stand\s+blender|stick\s+blender|in\s+batches)\b/i.test(
            text
          ));
      if (!genuineException) {
        const issue = beforeIssues.some(
          (item) => item.stepIndex === step.stepIndex && item.scope === "step"
        );
        const hotBlend = isHotBlendStep(step, inputSteps, index);
        const mainIsBlend =
          step.techniqueId === "blend_smooth" ||
          step.techniqueId === "puree" ||
          step.mode === "blend";
        const blendSub = (step.subSteps ?? []).find(
          (sub) =>
            sub.techniqueId === "blend_smooth" ||
            sub.techniqueId === "puree" ||
            sub.mode === "blend"
        );
        const hotBlendSpeed = mainIsBlend
          ? (step.speed ?? "8")
          : hotBlend && blendSub?.speed
            ? String(blendSub.speed)
            : undefined;
        const hotNeeds =
          hotBlend &&
          mainIsBlend &&
          (!/gradual|increas/i.test(text) || !/measuring cup/i.test(text));
        const needsRewrite =
          issue ||
          hotNeeds ||
          (typeof step.timeSec === "number" &&
            timeMentionsIn(text).some(
              (m) =>
                !m.ignored &&
                m.values.some(
                  (v) => Math.abs(v - (step.timeSec ?? 0)) > Math.max(5, (step.timeSec ?? 0) * 0.03)
                )
            ));
        if (needsRewrite) {
          const rewritten = cleanNativeWording(text, {
            capacitySplit: capacitySplit && /blend|pur[eé]e|batch/i.test(text),
            settings: step,
            subSteps: step.subSteps,
            hotBlendSpeed: mainIsBlend && hotBlend ? hotBlendSpeed : undefined,
          });
          if (rewritten && rewritten !== text) {
            text = rewritten;
            changed = true;
          }
        }
      }
    }
    const subSteps = (step.subSteps ?? []).map((sub, subIndex) => {
      if (!sub.text) return sub;
      const subIsBlend =
        sub.techniqueId === "blend_smooth" || sub.techniqueId === "puree" || sub.mode === "blend";
      const hotBlend = subIsBlend && isHotBlendStep(step, inputSteps, index);
      const hasIssue =
        beforeIssues.some(
          (item) =>
            item.stepIndex === step.stepIndex &&
            item.scope === "subStep" &&
            item.subStepIndex === subIndex
        ) ||
        (hotBlend && !/gradual|increas/i.test(sub.text ?? "")) ||
        (hotBlend &&
          !/measuring cup/i.test(sub.text ?? "") &&
          !/measuring cup/i.test(step.text ?? ""));
      if (!hasIssue) return sub;
      const rewritten = cleanNativeWording(sub.text, {
        capacitySplit: capacitySplit && /blend|pur[eé]e|batch/i.test(sub.text),
        settings: { ...step, ...sub } as Pick<
          ThermomixStepSetting,
          "timeSec" | "temperature" | "speed" | "reverse" | "mode"
        > & { techniqueId?: string | null },
        hotBlendSpeed: hotBlend ? (sub.speed ? String(sub.speed) : "8") : undefined,
      });
      if (rewritten === sub.text) return sub;
      changed = true;
      return { ...sub, text: rewritten };
    });
    if (!changed) return step;
    const note = step.note && !/rewritten/i.test(step.note) ? step.note : step.note;
    return addInfoFlag(
      { ...step, text, ...(subSteps.length ? { subSteps } : {}), ...(note ? { note } : {}) },
      "Rewrote stovetop wording and aligned step text times/settings with the Thermomix."
    );
  });
  return { steps, issues: beforeIssues };
}

// ---------------------------------------------------------------------------
// Item 8 addition: proofing / rising / fermentation
// ---------------------------------------------------------------------------

const PROVING_TEXT =
  /\b(?:prove|proving|proof|let\s+(?:the\s+)?(?:dough|it|rolls?|balls?)\s+(?:rise|stand)|rise\s+(?:until|for|in\s+a\s+warm)|until\s+(?:almost\s+)?doubles?\s+in\s+size|warm\s+place|ferment(?:ing|ation)?|stretch\s+and\s+fold|stretch\s*&\s*fold|fold\s+the\s+dough)\b/i;

export function isProofingStep(text: string, techniqueId: string | null): boolean {
  if (techniqueId === "ferment") return true;
  if (/\b(?:rapid|instant)\s+rise\b|\brise\s+yeast\b/i.test(text)) return false;
  if (!PROVING_TEXT.test(text)) return false;
  if (
    /\b(?:bake|baking|baked|oven|preheat|grill|boil|simmer|fry|refrigerat\w*|freeze|chill|cook\s+the\s+(?:bread|loaf|pizza)|rub\s+(?:the\s+)?(?:top|surface)|knead|shape\s+into|cut\s+into|slice|spread|sprinkle|deflate|divide|scrape|roll\s+out|defrost)\b/i.test(
      text
    )
  ) {
    return false;
  }
  return true;
}

function proofingTimeSec(text: string, model: ThermomixModel): number {
  const times = timesInProofText(text);
  let chosen: number | null = null;
  if (times.lower && times.upper) chosen = times.upper;
  else if (times.values.length) chosen = Math.max(...times.values);
  if (chosen === null) {
    if (/\bovernight\b/i.test(text)) chosen = 8 * 3600;
    else chosen = 3600;
  }
  const max = model === "TM31" ? 3600 : model === "TM5" ? 5940 : 43200;
  return Math.max(60, Math.min(max, Math.round(chosen)));
}

function timesInProofText(text: string): { values: number[]; lower?: number; upper?: number } {
  const mentions = timeMentionsIn(text);
  let lower: number | undefined;
  let upper: number | undefined;
  const values: number[] = [];
  for (const mention of mentions) {
    if (mention.values.length > 1) {
      lower = Math.min(...mention.values);
      upper = Math.max(...mention.values);
    }
    values.push(...mention.values);
  }
  return { values, lower, upper };
}

function doughVolumeMl(recipe: Pick<{ ingredients: Ingredient[] }, "ingredients">): number {
  return sumIngredientVolumeMl(recipe.ingredients, 1);
}

export function repairProofingSteps(
  recipe: Pick<RecipeLike, "ingredients" | "steps">,
  model: ThermomixModel,
  inputSteps: ThermomixStepSetting[]
): ThermomixStepSetting[] {
  const max = model === "TM31" ? 3600 : model === "TM5" ? 5940 : 43200;
  const hasDough = recipe.ingredients.some((ingredient) =>
    /\b(?:flour|yeast|sourdough|dough|starter)\b/i.test(ingredient.name)
  );
  const hasYoghurt =
    recipe.ingredients.some((ingredient) => /\b(?:yoghurt|yogurt|milk)\b/i.test(ingredient.name)) &&
    /\b(?:yoghurt|yogurt|ferment)\b/i.test(`${recipe.steps.join(" ")}`);
  const hasProofingCandidate = inputSteps.some(
    (step) => isProofingStep(step.text ?? "", step.techniqueId) && (hasDough || hasYoghurt)
  );
  const tooBig = hasProofingCandidate && doughVolumeMl(recipe) * 2 > BOWL_CAPACITY_ML[model];
  let capacityNotified = false;
  return inputSteps.map((step) => {
    const text = step.text ?? "";
    if (!isProofingStep(text, step.techniqueId) || (!hasDough && !hasYoghurt)) return step;
    if (/\b(?:stretch|fold)\b/i.test(text)) return step;
    if (/Warm the closed bowl briefly at 37/i.test(text)) return step;
    const existingTemp = typeof step.temperature === "number" ? step.temperature : null;
    const existingTime = typeof step.timeSec === "number" ? step.timeSec : null;
    const liquidFerment = isLiquidFermentStep(step, recipe);
    if (!liquidFerment && hasDough && !tooBig) {
      if (
        /warm spot/i.test(text) &&
        step.techniqueId === "manual_offmachine" &&
        !isMachineProofStep(step)
      ) {
        return step;
      }
      return toManualDoughProof(step);
    }
    if (
      (model === "TM6" || model === "TM7") &&
      step.techniqueId === "ferment" &&
      step.mode === "fermentation" &&
      existingTemp !== null &&
      existingTemp >= 37 &&
      existingTemp <= 70 &&
      existingTime !== null &&
      existingTime > 0 &&
      existingTime <= 43200
    ) {
      return step;
    }
    if (tooBig) {
      if (capacityNotified) return step;
      capacityNotified = true;
      const cleared: ThermomixStepSetting = {
        ...step,
        techniqueId: "manual_offmachine",
        note: "Dough volume × 2 exceeds the bowl capacity: transfer to a large greased bowl to rise.",
        text: text.replace(/[.!]?$/, "") + " Transfer the dough to a large greased bowl to rise.",
        flags: [
          ...(step.flags ?? []),
          {
            code: "capacity_rise_by_hand",
            severity: "info",
            message: "Dough volume × 2 exceeds the bowl; rise in a large greased bowl instead.",
          },
        ],
      };
      for (const key of [
        "mode",
        "temperature",
        "speed",
        "reverse",
        "accessory",
        "timeSec",
        "subSteps",
      ] as const) {
        delete cleared[key];
      }
      return addInfoFlag(
        cleared,
        "Dough does not fit the bowl for proving; use a large greased bowl by hand."
      );
    }
    const timeSec = proofingTimeSec(text, model);
    if (model === "TM6" || model === "TM7") {
      const statedTemp = /\b(\d+)\s*(?:°\s*C|degrees?)\b/i.exec(text);
      const temp = statedTemp
        ? Math.max(37, Math.min(70, Number(statedTemp[1])))
        : hasYoghurt
          ? 42
          : 37;
      return addInfoFlag(
        {
          ...step,
          techniqueId: "ferment",
          mode: "fermentation",
          temperature: temp,
          timeSec: Math.min(43200, timeSec),
          reverse: false,
          speed: undefined,
          accessory: undefined,
          note: [
            step.note,
            "Fermentation mode proves dough at a stable warm temperature (37–70 °C, up to 12 h).",
          ]
            .filter(Boolean)
            .join(" "),
        },
        "Converted proving/rising to Fermentation mode."
      );
    }
    // TM5 / TM31: brief warm at 37 °C then rest in the closed bowl; respect per-step caps.
    const warmSec = 60;
    const restSec = Math.max(60, Math.min(max - warmSec, timeSec));
    const warmSub = {
      techniqueId: "warm_milk",
      timeSec: warmSec,
      temperature: 37,
      speed: "1",
      reverse: false,
      text: "Warm briefly at 37 °C, speed 1.",
      flags: [],
    } satisfies ThermomixSubStepSetting;
    return addInfoFlag(
      {
        ...step,
        techniqueId: "manual_offmachine",
        temperature: undefined,
        speed: undefined,
        mode: undefined,
        reverse: undefined,
        accessory: undefined,
        timeSec: undefined,
        note: [
          step.note,
          `${model} has no Fermentation mode: warm briefly at 37 °C then rest in the closed bowl.`,
        ]
          .filter(Boolean)
          .join(" "),
        text: `${text.replace(/[.!]?$/, "")}. Warm the closed bowl briefly at 37 °C/speed 1 for 1 min, then rest in the closed bowl.`,
        subSteps: [warmSub, ...(step.subSteps ?? [])],
        flags: [
          ...(step.flags ?? []),
          {
            code: "fermentation_fallback",
            severity: "info",
            message: `${model} has no Fermentation mode; warm at 37 °C then rest in the closed bowl (${formatNativeTime(restSec)}).`,
          },
        ],
      },
      "Converted proving/rising to a warm 37 °C rest in the closed bowl (no Fermentation mode)."
    );
  });
}

// WAN-51 (Dana, 29 Dec): TM Fermentation mode turns the blade, which fails in thick
// mixtures such as bread dough. Dough proving, rising and resting therefore happen
// outside the Thermomix. Fermentation mode stays for liquid ferments (yoghurt etc.).
const LIQUID_FERMENT_TEXT =
  /\b(?:yogh?urt|kefir|kombucha|buttermilk|creme\s+fraiche|cr[eè]me\s+fra[iî]che|kvass|tepache|ginger\s+beer)\b/i;
const YEAST_BLOOM_TEXT =
  /\b(?:foamy|frothy|bloom(?:ed|ing)?|activat(?:e|ed|ing)\s+(?:the\s+)?yeast)\b/i;
const DOUGH_WORDS =
  /\b(?:dough|bread|rolls?|buns?|loaf|loaves|focaccia|pizza|brioche|bagels?|pastry|sourdough|knead\w*|prove|proving|proof\w*)\b/i;

function recipeHasDough(recipe: Pick<RecipeLike, "ingredients" | "steps">): boolean {
  const flour = recipe.ingredients.some((ingredient) =>
    /\b(?:flour|dough|sourdough)\b/i.test(ingredient.name)
  );
  const doughText = /\b(?:dough|knead\w*|bread|focaccia|pizza\s+base|rolls?|buns?)\b/i.test(
    recipe.steps.join(" ")
  );
  return flour && doughText;
}

function isLiquidFermentStep(
  step: ThermomixStepSetting,
  recipe: Pick<RecipeLike, "ingredients" | "steps">
): boolean {
  const source = (step.sourceStepIndexes ?? []).map((index) => recipe.steps[index] ?? "").join(" ");
  const text = `${step.text ?? ""} ${source}`;
  if (LIQUID_FERMENT_TEXT.test(text)) return true;
  if (YEAST_BLOOM_TEXT.test(text) && !/\bdough\b/i.test(text)) return true;
  const yoghurtRecipe =
    recipe.ingredients.some((ingredient) => /\b(?:yogh?urt|milk)\b/i.test(ingredient.name)) &&
    /\b(?:yogh?urt|ferment)\b/i.test(recipe.steps.join(" "));
  if (yoghurtRecipe && !recipeHasDough(recipe) && !DOUGH_WORDS.test(text)) return true;
  return false;
}

function doughProofDuration(text: string): string | null {
  const times = timesInProofText(text);
  if (times.lower && times.upper) {
    if (
      times.lower >= 60 &&
      times.upper < 3600 &&
      times.lower % 60 === 0 &&
      times.upper % 60 === 0
    ) {
      return `${Math.round(times.lower / 60)}–${Math.round(times.upper / 60)} min`;
    }
    return `${formatRestDuration(Math.round(times.lower))} to ${formatRestDuration(Math.round(times.upper))}`;
  }
  if (times.values.length)
    return formatRestDuration(Math.max(60, Math.round(Math.max(...times.values))));
  if (/\bovernight\b/i.test(text)) return "overnight";
  return "1 hour";
}

/** Rewrite a dough proving/resting step as a manual warm-spot proof outside the Thermomix. */
export function toManualDoughProof(step: ThermomixStepSetting): ThermomixStepSetting {
  const text = (step.text ?? "").trim();
  const alreadyOutside =
    /\b(?:transfer|turn\s+out|tip|remove)\b/i.test(text) &&
    /\b(?:bowl|dish|tin|tray|container|warm)\b/i.test(text) &&
    !/\b(?:closed\s+bowl|lid\s+on|fermentation\s+mode)\b/i.test(text);
  let nextText: string;
  if (alreadyOutside) {
    nextText = text;
    if (!/\bcover/i.test(nextText)) nextText = nextText.replace(/[.!]?$/, ", cover");
    if (!/\bwarm\b/i.test(nextText))
      nextText = nextText.replace(/[.!]?$/, " and leave in a warm spot");
    if (!/[.!?]$/.test(nextText)) nextText += ".";
  } else {
    const duration = doughProofDuration(text);
    const until =
      /\buntil\s+(?:(?:roughly|almost|about)\s+)?(?:doubled|doubles|risen|tripled)(?:\s+in\s+size)?\b/i.exec(
        text
      )?.[0];
    const restTag = /\(rest\s+\d+\s+of\s+\d+\)/i.exec(text)?.[0];
    const isRest = /\brest\b/i.test(text) && !/\b(?:rise|risen|prove|proof)\b/i.test(text);
    const goal = isRest ? "to rest" : until ? until : "until doubled";
    nextText = `Transfer the dough to a lightly oiled bowl, cover and leave in a warm spot ${goal}`;
    if (duration === "overnight") nextText += " overnight";
    else if (duration) nextText += `, about ${duration}`;
    if (restTag) nextText += ` ${restTag}`;
    nextText += ".";
  }
  const cleanNote = (note: string | undefined) => {
    if (!note) return undefined;
    const kept = note
      .split(/(?<=\.)\s+/)
      .filter(
        (sentence) =>
          !/fermentation mode|closed bowl|37 °C|swap (?:the dough blade )?back|dough blade/i.test(
            sentence
          )
      )
      .join(" ")
      .trim();
    return kept || undefined;
  };
  const next: ThermomixStepSetting = {
    ...step,
    text: nextText,
    techniqueId: "manual_offmachine",
    flags: [
      ...(step.flags ?? []).filter(
        (flag) =>
          flag.code !== "fermentation_fallback" &&
          !/fermentation mode|closed[- ]bowl|37 °C/i.test(flag.message ?? "")
      ),
      {
        code: "dough_proof_outside",
        severity: "info",
        message:
          "Fermentation mode turns the blade, which does not work for thick dough: prove the dough outside the Thermomix in a warm spot.",
      },
    ],
  };
  delete next.mode;
  delete next.temperature;
  delete next.speed;
  delete next.reverse;
  delete next.accessory;
  delete next.timeSec;
  delete next.turboPulseSec;
  delete next.subSteps;
  const note = cleanNote(step.note);
  if (note) next.note = note;
  else delete next.note;
  const cleaningNote = cleanNote(step.cleaningNote);
  if (cleaningNote) next.cleaningNote = cleaningNote;
  else delete next.cleaningNote;
  return addInfoFlag(
    next,
    "Moved dough proving outside the Thermomix (Fermentation mode turns the blade)."
  );
}

function isDoughStep(step: ThermomixStepSetting | undefined): boolean {
  if (!step) return false;
  return (
    step.techniqueId === "knead_dough" ||
    step.mode === "dough" ||
    /\bknead\w*\b/i.test(step.text ?? "") ||
    /\bdough\b/i.test(step.text ?? "")
  );
}

function isMachineProofStep(step: ThermomixStepSetting): boolean {
  if (step.techniqueId === "ferment" || step.mode === "fermentation") return true;
  if ((step.flags ?? []).some((flag) => flag.code === "fermentation_fallback")) return true;
  if (/Warm the closed bowl briefly at 37/i.test(step.text ?? "")) return true;
  if (/^Rest the dough in the bowl with the lid on/i.test(step.text ?? "")) return true;
  return false;
}

/**
 * Deterministic repair: a Fermentation (or closed-bowl warm rest) step that follows a
 * dough/knead step, or whose bowl content is dough, becomes a manual warm-proof step
 * outside the Thermomix. Liquid ferments such as yoghurt keep Fermentation mode.
 */
export function repairDoughFermentationOutside(
  recipe: Pick<RecipeLike, "ingredients" | "steps">,
  inputSteps: ThermomixStepSetting[]
): ThermomixStepSetting[] {
  const doughRecipe = recipeHasDough(recipe);
  let bowlDough = false;
  return inputSteps.map((step, index) => {
    const text = step.text ?? "";
    let result = step;
    if (isMachineProofStep(step) && !isLiquidFermentStep(step, recipe)) {
      const followsDough = isDoughStep(inputSteps[index - 1]);
      const mentionsDough = DOUGH_WORDS.test(text) || isProofingStep(text, step.techniqueId);
      if (
        followsDough ||
        bowlDough ||
        (doughRecipe && mentionsDough) ||
        (doughRecipe && step.techniqueId === "ferment")
      ) {
        result = toManualDoughProof(step);
      }
    }
    const leavesBowl =
      stepEmptiesBowl(step, text) ||
      /\b(?:transfer|turn\s+out|tip\s+(?:the\s+)?dough|remove\s+the\s+dough)\b/i.test(text);
    if (leavesBowl) bowlDough = false;
    else if (isDoughStep(step) || (doughRecipe && /\bdough\b/i.test(text))) bowlDough = true;
    return result;
  });
}

// ---------------------------------------------------------------------------
// Item 10: owned accessories, dogh blade and missing-accessory fallbacks
// ---------------------------------------------------------------------------

export function accessoriesForModel(
  accessories: ThermomixAccessoriesOwned | undefined,
  model: ThermomixModel
): ThermomixAccessoriesOwned {
  const result = {} as ThermomixAccessoriesOwned;
  for (const accessory of THERMOMIX_ACCESSORIES) {
    const compatible = accessory.models.includes(model);
    const supplied = accessories?.[accessory.id];
    result[accessory.id] =
      compatible && (typeof supplied === "boolean" ? supplied : accessory.kind === "standard");
  }
  return result;
}

export interface AccessoryRepairResult {
  steps: ThermomixStepSetting[];
  flags: ThermomixFlag[];
}

export function repairAccessories(
  recipe: RecipeLike,
  model: ThermomixModel,
  inputSteps: ThermomixStepSetting[],
  ownedInput?: ThermomixAccessoriesOwned
): AccessoryRepairResult {
  const owned = accessoriesForModel(ownedInput, model);
  const flags: ThermomixFlag[] = [];
  const addOwnedFlag = (severity: ThermomixFlag["severity"], message: string) => {
    if (!flags.some((flag) => flag.message === message))
      flags.push({ code: "accessory", severity, message });
  };
  const doughBlade = owned.dough_blade === true;
  const hydration = doughHydration(recipe.ingredients);
  const steps = inputSteps.map((step, index) => {
    let next: ThermomixStepSetting = {
      ...step,
      flags: [...(step.flags ?? [])],
      ...(step.subSteps
        ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: [...(sub.flags ?? [])] })) }
        : {}),
    };
    const text = next.text ?? "";
    // Missing standard accessories: sensible fallback.
    const accessory = String(next.accessory ?? "");
    if (accessory === "butterfly" && !owned.butterfly) {
      next = {
        ...next,
        techniqueId: "manual_offmachine",
        accessory: undefined,
        timeSec: undefined,
        temperature: undefined,
        speed: undefined,
        reverse: undefined,
        mode: undefined,
        text: (next.text ?? "").replace(/\b(?:with (?:the )?)?butterfly(?: whisk)?\b/gi, "by hand"),
        note: "Butterfly whisk not owned: whisk by hand with a balloon whisk or hand mixer instead.",
      };
      addOwnedFlag(
        "warning",
        "Butterfly whisk is turned off: steps needing it fall back to whisking by hand."
      );
    }
    if (
      (next.techniqueId === "steam_varoma" ||
        next.temperature === "varoma" ||
        next.mode === "steaming") &&
      !owned.varoma
    ) {
      next = {
        ...next,
        techniqueId: "manual_offmachine",
        temperature: undefined,
        mode: undefined,
        speed: undefined,
        timeSec: undefined,
        text: (next.text ?? "").replace(
          /\b(?:in (?:the )?)?Varoma\b/gi,
          "in a separate steamer basket over simmering water"
        ),
        note: "Varoma not owned: steam on the stovetop in a steamer basket or saucepan instead.",
      };
      addOwnedFlag("warning", "Varoma is turned off: steaming steps fall back to the stovetop.");
    }
    if (
      (next.techniqueId === "steam_basket" ||
        next.techniqueId === "cook_rice_basket" ||
        next.accessory === "simmering_basket") &&
      !owned.simmering_basket
    ) {
      next = {
        ...next,
        techniqueId: "manual_offmachine",
        accessory: undefined,
        temperature: undefined,
        speed: undefined,
        timeSec: undefined,
        text: (next.text ?? "").replace(/\bsimmering basket\b/gi, "stovetop steamer basket"),
        note: "Simmering basket not owned: use a stovetop sieve/steamer basket instead, or cook by hand.",
      };
      addOwnedFlag(
        "warning",
        "Simmering basket is turned off: basket steps fall back to the stovetop."
      );
    }
    if (next.techniqueId !== null && next.techniqueId !== "manual_offmachine") {
      if (!owned.mixing_bowl || !owned.mixing_knife || !owned.lid) {
        const missing = !owned.mixing_bowl
          ? "mixing bowl"
          : !owned.mixing_knife
            ? "mixing knife"
            : "lid";
        next = {
          ...next,
          techniqueId: "manual_offmachine",
          timeSec: undefined,
          temperature: undefined,
          speed: undefined,
          reverse: undefined,
          mode: undefined,
          accessory: undefined,
          note: `The ${missing} is turned off, so this step cannot run in the Thermomix; do it by hand or turn the part back on in Settings.`,
        };
        addOwnedFlag(
          "warning",
          `The ${missing} is turned off: machine steps fall back to by-hand instructions.`
        );
      }
    }
    if (
      !owned.measuring_cup &&
      next.techniqueId !== null &&
      next.techniqueId !== "manual_offmachine"
    ) {
      const fallback =
        "Place the simmering basket on the lid instead of the measuring cup as a splash guard.";
      const rewriteCup = (value: string | undefined) =>
        (value ?? "")
          .replace(
            /\bkeep the measuring cup on\.?/gi,
            "Place the simmering basket on the lid instead of the measuring cup."
          )
          .replace(/\bwith the measuring cup on\b/gi, "with the simmering basket on the lid");
      next = {
        ...next,
        ...(next.text ? { text: rewriteCup(next.text) } : {}),
        ...(next.note ? { note: rewriteCup(next.note) } : {}),
        cleaningNote: next.cleaningNote ?? fallback,
      };
      addOwnedFlag(
        "info",
        "Measuring cup is turned off: use the simmering basket on the lid as a splash guard."
      );
    }
    if (!owned.spatula) {
      addOwnedFlag("info", "Spatula is turned off: use a regular heat-safe spatula instead.");
    }
    const generatedFoldStep =
      /(?:stretch[\s-]*(?:and|&)[\s-]*fold|coil[\s-]*fold)\s+set/i.test(text) ||
      /^Rest the dough in the bowl with the lid on/i.test(text);
    if (doughBlade && !generatedFoldStep) {
      const isFold = /\b(?:stretch\s+and\s+fold|stretch\s*&\s*fold|fold\s+the\s+dough)\b/i.test(
        text
      );
      if (isFold) {
        if (hydration !== null && hydration >= 0.85) {
          next = addInfoFlag(
            {
              ...next,
              techniqueId: "manual_offmachine",
              note: "Very high-hydration sourdough: keep stretch-and-fold by hand in the bowl or on the bench.",
            },
            "Very high-hydration dough keeps stretch-and-fold by hand."
          );
        } else {
          next = addInfoFlag(
            {
              ...next,
              techniqueId: "fold_reverse",
              accessory: "dough_blade",
              timeSec: 20,
              speed: "2",
              reverse: true,
              temperature: undefined,
              mode: undefined,
              note: "Dough blade fitted: use short gentle reverse bursts instead of hand folds; swap back to the mixing knife afterwards.",
            },
            "Converted stretch-and-fold to gentle reverse bursts with the dough blade."
          );
        }
      }
      if (
        (next.techniqueId === "knead_dough" || /\bknead(?:ing|ed)?\b/i.test(text)) &&
        next.techniqueId !== "manual_offmachine"
      ) {
        next = addInfoFlag(
          {
            ...next,
            techniqueId: "knead_dough",
            accessory: "dough_blade",
            note: /dough blade/i.test(next.note ?? "")
              ? next.note
              : [
                  next.note,
                  "Fit the dough blade before kneading and swap back to the mixing knife afterwards.",
                ]
                  .filter(Boolean)
                  .join(" "),
          },
          "Using the dough blade for kneading; swap the mixing knife back afterwards."
        );
        const following = inputSteps[index + 1];
        if (
          following &&
          following.techniqueId !== null &&
          following.techniqueId !== "manual_offmachine"
        ) {
          // Reminder lives on this step; the next step badge shows the dough blade unless we note the swap.
        }
      }
    }
    return next;
  });
  return { steps, flags };
}

function doughHydration(ingredients: Ingredient[]): number | null {
  let flourG = 0;
  let waterG = 0;
  for (const ingredient of ingredients) {
    const name = ingredient.name.toLowerCase();
    const grams = ingredient.quantity;
    const unit = String(ingredient.unit ?? "").toLowerCase();
    const toG = unit === "kg" ? 1000 : unit === "g" ? 1 : unit === "ml" ? 1 : 0;
    if (!toG) continue;
    if (/\b(?:flour|rye|wholemeal|whole\s+wheat|spelt)\b/.test(name)) flourG += grams * toG;
    if (/\b(?:water|sourdough\s+starter)\b/.test(name)) waterG += grams * toG;
  }
  return flourG > 0 ? waterG / flourG : null;
}

// ---------------------------------------------------------------------------
// Item 8: physical-plausibility audit
// ---------------------------------------------------------------------------

const MISSING_INGREDIENT_DESCRIPTORS = new Set([
  ...REWRITE_STOP_WORDS,
  "fillet",
  "fillets",
  "thigh",
  "thighs",
  "breast",
  "breasts",
  "wing",
  "wings",
  "drumstick",
  "drumsticks",
  "tenderloin",
  "tenderloins",
  "only",
  "part",
  "diagonally",
]);

const INGREDIENT_STEM_IRREGULAR: Record<string, string> = {
  leaves: "leaf",
  loaves: "loaf",
  halves: "half",
  knives: "knife",
  wives: "wife",
  lives: "life",
  calves: "calf",
  shelves: "shelf",
  wolves: "wolf",
  potatoes: "potato",
  tomatoes: "tomato",
  mangoes: "mango",
  chillies: "chilli",
  chilies: "chili",
  berries: "berry",
  anchovies: "anchovy",
};

function ingredientWordStems(word: string): string[] {
  const folded = normaliseRewriteWord(word);
  const stems = new Set<string>([folded]);
  const irregular = INGREDIENT_STEM_IRREGULAR[folded];
  if (irregular) stems.add(irregular);
  if (folded.endsWith("ies") && folded.length > 4) {
    stems.add(`${folded.slice(0, -3)}y`);
    stems.add(folded.slice(0, -2));
    stems.add(folded.slice(0, -1));
  }
  if (folded.endsWith("ves") && folded.length > 4) {
    stems.add(`${folded.slice(0, -3)}f`);
    stems.add(`${folded.slice(0, -3)}fe`);
  }
  if (folded.endsWith("es") && folded.length > 3) {
    stems.add(folded.slice(0, -2));
    stems.add(folded.slice(0, -1));
  }
  if (folded.endsWith("s") && !folded.endsWith("ss")) {
    stems.add(folded.slice(0, -1));
  }
  return [...stems];
}

function missingIngredientHeadStems(ingredient: Ingredient): string[] {
  const name = ingredient.name
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .split(",")[0]!
    .split(/\s+(?:with|without|plus|but|for|to|on|in|into|from|at|by|such\s+as)\b/i)[0]!;
  const words = (name.match(/\p{L}[\p{L}\p{N}'’-]*/gu) ?? [])
    .flatMap((word) => word.split(/[-'’]/))
    .map((word) => word.replace(/[^\p{L}\p{N}]+/gu, ""))
    .filter(Boolean);
  const nouns = words.filter(
    (word) => !MISSING_INGREDIENT_DESCRIPTORS.has(normaliseRewriteWord(word))
  );
  const head = nouns.length ? nouns[nouns.length - 1]! : words[words.length - 1];
  return head ? ingredientWordStems(head) : [];
}

function textMentionsIngredientHead(text: string, ingredient: Ingredient): boolean {
  const headStems = missingIngredientHeadStems(ingredient);
  if (!headStems.length) return false;
  const textStems = new Set<string>();
  for (const word of text.match(/\p{L}[\p{L}\p{N}]*/gu) ?? []) {
    for (const stem of ingredientWordStems(word)) textStems.add(stem);
  }
  return headStems.some((stem) => textStems.has(stem));
}

const INTERMEDIATE_REFERENCE_RE = new RegExp(
  "\\bmarinad(?:e|ed|ing)\\b|\\b(?:the|this|that|these|those|your|remaining|reserved|prepared|leftover|warm|hot|cold|cooked|raw)\\s+(?:\\p{L}+\\s+){0,2}(?:sauce|dough|stuffing|filling|batter|mixture|marinade|pastry|crust|topping|frosting|icing|ganache|custard|salsa|pesto|dressing|glaze|rub|egg\\s+wash)\\b",
  "iu"
);

function ingredientCoveredByIntermediate(
  sourceStep: number,
  steps: ThermomixStepSetting[]
): boolean {
  const mappedIndex = steps.findIndex((step) =>
    thermomixSourceStepIndexes(step).includes(sourceStep)
  );
  if (mappedIndex < 0) return false;
  return steps.slice(mappedIndex).some((step, offset) => {
    const laterSource = Math.max(...thermomixSourceStepIndexes(step)) > sourceStep;
    if (!laterSource && offset === 0) return false;
    return [step.text ?? "", ...(step.subSteps ?? []).map((sub) => sub.text ?? "")].some((text) =>
      INTERMEDIATE_REFERENCE_RE.test(text)
    );
  });
}

function convertedStepTextsForIngredientPresence(step: ThermomixStepSetting): string[] {
  return [step.text ?? "", ...(step.subSteps ?? []).map((sub) => sub.text ?? "")];
}

export interface PhysicalIssue {
  stepIndex?: number;
  code: string;
  severity: ThermomixFlag["severity"];
  message: string;
}

const NEGATED_SET_ASIDE_RE =
  /\b(?:do\s+not|don['’]?t|never|not|no\s+need\s+to|without|avoid)\s+(?:be\s+|being\s+)?(?:set(?:ting)?)\s+(?:(?:them|it|this|these|those)\s+)?aside\b/gi;

function hasSetAsideDirective(sentence: string): boolean {
  return SET_ASIDE_STEP_RE.test(sentence.replace(NEGATED_SET_ASIDE_RE, " "));
}

const TRANSFER_TO_CONTAINER_RE =
  /\btransfer(?:red)?\s+(?:(?:the|a|an|some)\s+)?([^.;,]{2,60}?)\s+(?:to|into)\s+(?:a\s+|an\s+|the\s+)?(?:bowl|plate|dish|container|jug|jar)(?=[\s.;,]|$)/gi;
const TRANSFER_STOP_WORDS = new Set([
  "the",
  "and",
  "with",
  "into",
  "from",
  "to",
  "a",
  "an",
  "of",
  "for",
  "all",
  "any",
  "some",
]);

function transferredObjectUsedLater(steps: ThermomixStepSetting[], fromIndex: number): boolean {
  const source = [steps[fromIndex]?.text ?? "", steps[fromIndex]?.note ?? ""].join(" ");
  const objects: string[][] = [];
  for (const match of source.matchAll(TRANSFER_TO_CONTAINER_RE)) {
    const tokens = (match[1] ?? "")
      .toLowerCase()
      .match(/\p{L}[\p{L}\p{N}]*/gu)
      ?.filter((word) => word.length >= 3 && !TRANSFER_STOP_WORDS.has(word));
    if (tokens?.length) objects.push(tokens);
  }
  if (!objects.length) return false;
  return steps.slice(fromIndex + 1).some((step) => {
    const text = [
      step.text ?? "",
      step.note ?? "",
      ...(step.subSteps ?? []).map((sub) => `${sub.text ?? ""} ${sub.note ?? ""}`),
    ]
      .join(" ")
      .toLowerCase();
    const words = new Set(text.match(/\p{L}[\p{L}\p{N}]*/gu) ?? []);
    return objects.some((tokens) => tokens.every((token) => words.has(token)));
  });
}

function setAsideRefsForStep(
  step: ThermomixStepSetting,
  recipe: Pick<RecipeLike, "ingredients">
): number[] {
  const refs = step.ingredientRefs ?? [];
  if (!refs.length) return [];
  const mentioned = (source: string) =>
    refs.filter((ref) => {
      const ingredient = recipe.ingredients[ref];
      return Boolean(ingredient && textMentionsIngredient(source, ingredient));
    });
  const chosen = new Set<number>();
  const text = step.text ?? "";
  const sentences = text
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  for (let index = 0; index < sentences.length; index += 1) {
    const sentence = sentences[index]!;
    if (!hasSetAsideDirective(sentence)) continue;
    let picks = mentioned(sentence);
    if (!picks.length && index > 0) picks = mentioned(sentences[index - 1]!);
    if (!picks.length) picks = mentioned(text);
    if (!picks.length) picks = refs;
    for (const ref of picks) chosen.add(ref);
  }
  for (const extra of [step.note ?? "", ...(step.subSteps ?? []).map((sub) => sub.text ?? "")]) {
    for (const sentence of extra
      .split(/(?<=[.!?])\s+/)
      .map((item) => item.trim())
      .filter(Boolean)) {
      if (!hasSetAsideDirective(sentence)) continue;
      let picks = mentioned(sentence);
      if (!picks.length) picks = mentioned(text);
      if (!picks.length) picks = refs;
      for (const ref of picks) chosen.add(ref);
    }
  }
  return [...chosen];
}

export function auditPhysicalPlausibility(
  recipe: RecipeLike,
  model: ThermomixModel,
  steps: ThermomixStepSetting[],
  ownedInput?: ThermomixAccessoriesOwned
): PhysicalIssue[] {
  const issues: PhysicalIssue[] = [];
  const add = (issue: PhysicalIssue) => {
    if (
      !issues.some(
        (item) =>
          item.code === issue.code &&
          item.message === issue.message &&
          item.stepIndex === issue.stepIndex
      )
    ) {
      issues.push(issue);
    }
  };
  const owned = accessoriesForModel(ownedInput, model);
  const recipeHasLiquid = recipe.ingredients.some(
    (ingredient) =>
      ingredient.quantity > 0 &&
      /\b(?:water|stock|broth|bouillon|liquid|wine|milk|cream|juice|oil|vinegar|sauce)\b/i.test(
        ingredient.name
      )
  );
  let waterInBowl = false;
  const usedRefs = new Set<number>();
  const setAsideRefs = new Map<number, number>();
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]!;
    const text = step.text ?? "";
    const tech = String(step.techniqueId ?? "");
    const refs = step.ingredientRefs ?? [];
    for (const ref of refs) usedRefs.add(ref);
    for (const ref of setAsideRefsForStep(step, recipe)) {
      setAsideRefs.set(ref, index);
    }
    for (const ref of refs) {
      const ingredient = recipe.ingredients[ref];
      if (ingredient && textMentionsIngredient(text, ingredient)) usedRefs.add(ref);
    }
    const speed = Number(String(step.speed ?? "").replace(",", "."));
    const butterfly = step.accessory === "butterfly" || /\bbutterfly\b/i.test(text);
    if (
      butterfly &&
      (DRY_PREP_TECHNIQUES.has(tech) || ["blend_smooth", "puree"].includes(tech) || speed > 4)
    ) {
      add({
        stepIndex: step.stepIndex,
        code: "butterfly_risky",
        severity: "warning",
        message:
          "Butterfly whisk is fitted for chopping/blending or above speed 4; remove it for this step.",
      });
    }
    if (butterfly && !owned.butterfly) {
      add({
        stepIndex: step.stepIndex,
        code: "accessory_missing",
        severity: "warning",
        message: "Butterfly whisk is not owned; this step needs a by-hand fallback.",
      });
    }
    const isSteam =
      tech === "steam_varoma" ||
      step.temperature === "varoma" ||
      step.mode === "steaming" ||
      step.accessory === "varoma";
    if (isSteam) {
      const stepHasWater = /\b(?:water|liquid|stock|broth)\b/i.test(text);
      const ingredientHasWater =
        recipeHasLiquid ||
        waterInBowl ||
        refs.some((ref) => {
          const ingredient = recipe.ingredients[ref];
          return Boolean(
            ingredient &&
            /\b(?:water|stock|broth|bouillon)\b/i.test(ingredient.name) &&
            ingredient.quantity > 0
          );
        });
      if (!stepHasWater && !ingredientHasWater) {
        add({
          stepIndex: step.stepIndex,
          code: "varoma_no_water",
          severity: "warning",
          message: "Steaming/Varoma step needs water or liquid in the bowl.",
        });
      }
      if (tech === "steam_varoma" || step.temperature === "varoma" || step.mode === "steaming") {
        const waterMatch =
          /\b(\d+(?:[.,]\d+)?)\s*(g|ml|kg|l)\b[^.]{0,20}\b(?:water|liquid)\b/i.exec(text) ??
          /\b(?:water|liquid)\b[^.]{0,20}\b(\d+(?:[.,]\d+)?)\s*(g|ml|kg|l)\b/i.exec(text);
        const waterMl = waterMatch
          ? Number(waterMatch[1]!.replace(",", ".")) *
            (waterMatch[2]!.toLowerCase() === "kg" || waterMatch[2]!.toLowerCase() === "l"
              ? 1000
              : 1)
          : null;
        if (model === "TM7" && step.mode === "steaming" && waterMl !== null && waterMl < 500) {
          add({
            stepIndex: step.stepIndex,
            code: "varoma_water_low",
            severity: "warning",
            message: "TM7 Steaming mode needs at least 500 g water in the bowl.",
          });
        }
      }
    }
    if (
      tech === "knead_dough" &&
      (step.temperature !== undefined || (step.mode !== undefined && step.mode !== "dough"))
    ) {
      add({
        stepIndex: step.stepIndex,
        code: "dough_settings",
        severity: "warning",
        message: "Kneading/Dough mode must not use a temperature or a non-dough mode.",
      });
    }
    const blendMode = tech === "blend_smooth" || tech === "puree" || step.mode === "blend";
    const hot =
      (typeof step.temperature === "number" && step.temperature > 60) ||
      step.temperature === "varoma" ||
      steps
        .slice(0, index)
        .some((prev) => typeof prev.temperature === "number" && prev.temperature > 60);
    if (blendMode && hot) {
      if (!/gradual|increas/i.test(text)) {
        add({
          stepIndex: step.stepIndex,
          code: "hot_blend_gradual",
          severity: "warning",
          message: "Hot blending needs gradual speed-increase wording.",
        });
      }
      if (
        !/measuring cup/i.test(text) &&
        !(step.subSteps ?? []).some((sub) => /measuring cup/i.test(sub.text ?? ""))
      ) {
        add({
          stepIndex: step.stepIndex,
          code: "hot_blend_cup",
          severity: "warning",
          message: "Hot blending should say to keep the measuring cup on.",
        });
      }
    }
    if (
      (step.accessory === "simmering_basket" ||
        tech === "cook_rice_basket" ||
        tech === "steam_basket") &&
      DRY_PREP_TECHNIQUES.has(tech)
    ) {
      add({
        stepIndex: step.stepIndex,
        code: "basket_chop",
        severity: "warning",
        message: "Do not chop with the simmering basket fitted.",
      });
    }
    if (tech === "risotto" && step.reverse !== true) {
      add({
        stepIndex: step.stepIndex,
        code: "reverse_missing",
        severity: "warning",
        message: "Risotto needs reverse to keep the rice grains intact.",
      });
    }
    if (
      tech === "simmer" &&
      step.reverse !== true &&
      /\b(?:risotto|stew|curry|chunks?|chunky|tender\s+pieces)\b/i.test(text)
    ) {
      add({
        stepIndex: step.stepIndex,
        code: "reverse_missing",
        severity: "warning",
        message: "Delicate cooked pieces need reverse so they stay whole.",
      });
    }
    if (tech === "saute") {
      const hasLiquidSubStep = (step.subSteps ?? []).some((sub) => {
        const subTech = String(sub.techniqueId ?? "");
        return (
          COOKING_TECHNIQUES.has(subTech) &&
          !["saute", "brown_meat", "caramelise_onions", "melt_butter", "melt_chocolate"].includes(
            subTech
          )
        );
      });
      const liquidMl = refs.reduce((total, ref) => {
        const ingredient = recipe.ingredients[ref];
        if (!ingredient) return total;
        const unit = String(ingredient.unit ?? "").toLowerCase();
        if (!LIQUID_UNITS.has(unit)) return total;
        return total + ingredientVolumeMl(ingredient);
      }, 0);
      if (liquidMl > 500 && !hasLiquidSubStep) {
        add({
          stepIndex: step.stepIndex,
          code: "saute_too_wet",
          severity: "warning",
          message: "Sauté step has too much liquid; use simmer instead.",
        });
      }
    }
    if (
      tech !== "manual_offmachine" &&
      tech !== "" &&
      step.techniqueId !== null &&
      isServingStepText(text)
    ) {
      add({
        stepIndex: step.stepIndex,
        code: "serving_settings",
        severity: "warning",
        message: "Serving or garnish step should not have machine settings.",
      });
    }
    if (/\b(?:water|stock|broth|bouillon)\b/i.test(text) && tech !== "manual_offmachine") {
      waterInBowl = true;
    }
    if (
      /\b(?:empty|transfer|drain|serve)\b/i.test(text) &&
      (!tech || tech === "manual_offmachine")
    ) {
      waterInBowl = false;
    }
  }
  for (const [ref, fromIndex] of setAsideRefs) {
    const ingredient = recipe.ingredients[ref];
    if (!ingredient) continue;
    const sameStepServed =
      /\b(?:divide|serv(?:e|ing)|plates?|bowls?|top\s+with|garnish|scatter|sprinkle|drizzle|to\s+finish)\b/i.test(
        steps[fromIndex]?.text ?? ""
      );
    const returned =
      sameStepServed ||
      transferredObjectUsedLater(steps, fromIndex) ||
      steps.slice(fromIndex + 1).some((step) => {
        if ((step.ingredientRefs ?? []).includes(ref)) return true;
        if (textMentionsIngredient(step.text ?? "", ingredient)) return true;
        if (step.note && textMentionsIngredient(step.note, ingredient)) return true;
        return (step.subSteps ?? []).some(
          (sub) =>
            textMentionsIngredient(sub.text ?? "", ingredient) ||
            Boolean(sub.note && textMentionsIngredient(sub.note, ingredient))
        );
      });
    if (!returned) {
      add({
        stepIndex: steps[fromIndex]?.stepIndex,
        code: "set_aside_unused",
        severity: "warning",
        message: `Set-aside ingredient “${ingredient.name}” is never returned to the recipe.`,
      });
    }
  }
  // Source ingredients that disappeared from every converted step.
  const OPTIONAL_OR_ALTERNATIVE =
    /\b(?:optional|garnish|to\s+serve|to\s+garnish|for\s+serving|if\s+desired)\b|\bor\b|\band\s*\/\s*or\b/i;
  const SERVING_SENTENCE =
    /\b(?:optional|if\s+desired|to\s+serve|for\s+serving|garnish(?:ed|es|ing)?|serve[sd]?|serving)\b/i;
  const missingIngredientRefs = new Set<number>();
  for (let ref = 0; ref < recipe.ingredients.length; ref += 1) {
    const ingredient = recipe.ingredients[ref]!;
    if (!(ingredient.quantity > 0)) continue;
    if (
      OPTIONAL_OR_ALTERNATIVE.test(ingredient.name) ||
      /garnish/i.test(String(ingredient.unit ?? ""))
    ) {
      continue;
    }
    const mentioned = steps.some((step) =>
      convertedStepTextsForIngredientPresence(step).some((text) =>
        textMentionsIngredientHead(text, ingredient)
      )
    );
    if (mentioned) continue;
    const sourceStep = recipe.steps.findIndex((source) =>
      source
        .split(/(?<=[.!?])\s+/)
        .some(
          (sentence) =>
            !SERVING_SENTENCE.test(sentence) && textMentionsIngredientHead(sentence, ingredient)
        )
    );
    if (sourceStep < 0) continue;
    if (ingredientCoveredByIntermediate(sourceStep, steps)) continue;
    const mapped =
      steps.find((step) => thermomixSourceStepIndexes(step).includes(sourceStep)) ?? steps[0];
    if (!mapped) continue;
    // Skip placeholder/empty step text that names no ingredients at all.
    const mappedText = convertedStepTextsForIngredientPresence(mapped).join(" ");
    if (!recipe.ingredients.some((item) => textMentionsIngredientHead(mappedText, item))) continue;
    if (missingIngredientRefs.has(ref)) continue;
    missingIngredientRefs.add(ref);
    add({
      stepIndex: mapped.stepIndex,
      code: "ingredient_missing",
      severity: "warning",
      message: `Ingredient “${ingredient.name}” from original step ${sourceStep + 1} is missing from the converted steps.`,
    });
  }
  // Incompatible savoury → sweet stages without a clean bowl.
  for (let index = 1; index < steps.length; index += 1) {
    const prev = steps[index - 1]!;
    const step = steps[index]!;
    const prevSavoury =
      /\b(?:garlic|onion|cheese|stock|broth|savoury|savory|curry|chilli|chili|herb|olive|oil|meat|chicken|fish|bacon)\b/i.test(
        prev.text ?? ""
      ) && /(?:saute|simmer|cook|blend|mix_combine|bechamel)/.test(String(prev.techniqueId ?? ""));
    const sweetDry = ["mill_grind", "whip_egg_whites", "whip_cream", "mix_batter"].includes(
      String(step.techniqueId ?? "")
    );
    if (prevSavoury && sweetDry && !step.cleaningNote) {
      add({
        stepIndex: step.stepIndex,
        code: "missing_bowl_clean",
        severity: "warning",
        message: "Rinse and dry the bowl before this sweet/dry stage after a savoury step.",
      });
    }
  }
  return issues;
}

/** Tidy a start-of-recipe dry prep step that merged two prep instructions awkwardly. */

const MANUAL_PREP_VERB =
  /\b(?:peel(?:s|ing)?|trim(?:s|ming)?|discard(?:s|ing)?|deseed(?:s|ing)?|core|coring|zest(?:s|ing)?\s+(?:the|a|one)|debon(?:e|ing)|slice[sd]?(?:\s+\w+){0,4}\s+off|cut\s+off|cut\s+(?:as\s+closely\s+)?(?:to\s+the\s+base\s+of\s+)?(?:the\s+)?florets|separate\s+(?:the\s+)?florets|remove\s+(?:the\s+)?(?:rough\s+)?(?:ends?|skin|stalks?))\b/i;

function manualPrepSentences(source: string): string[] {
  return source
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => MANUAL_PREP_VERB.test(sentence))
    .filter(
      (sentence) =>
        !/\b(?:add|pour|simmer|boil|bake|cook)\b.{0,40}\b(?:pot|bowl|oven)\b/i.test(sentence) ||
        /\b(?:peel|trim|discard|slice off)\b/i.test(sentence)
    );
}

const MACHINE_CUTTING =
  /^(?:and\s+)?(?:then\s+)?(?:finely\s+|coarsely\s+|roughly\s+)?(?:(?:chop|dice|grate|mince)\w*\b|slices?\b(?!(?:\s+\w+){0,4}\s+off\b))/i;

/**
 * "Peel and finely chop the garlic, and dice the onions." → "Peel the garlic and onions."
 * Removes cutting clauses that the Thermomix does, and keeps peeling etc.
 */
export function dropMachineCuttingFromManualPrep(sentence: string): string {
  const end = /[.!?]$/.exec(sentence)?.[0] ?? "";
  const body = sentence.replace(/[.!?]$/, "");
  const heading = /^(\*\*[^*]+\*\*|[A-Z][^.]*?\.)\s*/.exec(body);
  let lead = "";
  let rest = body;
  if (heading && /\*\*|prepare|vegetable/i.test(heading[1]!)) {
    lead = heading[1]!;
    rest = body.slice(heading[0].length);
  }
  const clauses = rest
    .split(/,\s*/i)
    .map((c) => c.trim())
    .filter(Boolean);
  const kept: string[] = [];
  let removedCutting = false;
  for (const clause of clauses) {
    if (MACHINE_CUTTING.test(clause)) {
      removedCutting = true;
      continue;
    }
    const m =
      /^(.*?)\s+and\s+((?:finely\s+|coarsely\s+|roughly\s+)?(?:chop|dice|slice|grate|mince)\w*)\b(.*)$/i.exec(
        clause
      );
    if (m && /\b(?:peel|trim|wash|rinse|halve|quarter)\w*/i.test(m[1]!)) {
      const verb = m[1]!.trim().replace(/,\s*$/, "");
      const object = m[3]!.trim().replace(/^(?:and\s+)?/, "");
      // Later clauses may name the other vegetables ("..., and dice the onions").
      const others = clauses
        .slice(clauses.indexOf(clause) + 1)
        .filter((c) => MACHINE_CUTTING.test(c.replace(/^and\s+/i, "")))
        .map((c) =>
          c
            .replace(/^and\s+/i, "")
            .replace(MACHINE_CUTTING, "")
            .trim()
        )
        .filter(Boolean);
      const objs = [object, ...others].filter(Boolean);
      const joined =
        objs.length > 1
          ? `${objs.slice(0, -1).join(", ")} and ${objs[objs.length - 1]}`
          : (objs[0] ?? "");
      kept.push(joined ? `${verb} ${joined}` : verb);
      removedCutting = true;
      continue;
    }
    kept.push(clause);
  }
  // Nothing was machine cutting, so the sentence is hand work and stays as written.
  if (!removedCutting) return sentence;
  if (!kept.length) return "";
  let text = kept.join(" and ");
  // "Peel the garlic, and the onions" reads better as "Peel the garlic and onions".
  text = text.replace(/,\s+and\s+/g, " and ");
  if (!/\b(?:peel|trim|discard|deseed|core|zest|debone|halve|quarter|remove)\w*/i.test(text))
    return "";
  const prefix = lead ? `${lead} ` : "";
  return `${prefix}${text}${end || "."}`.replace(/\s+/g, " ").trim();
}

function cleanManualPrepSentence(sentence: string): string {
  return sentence
    .replace(/^meanwhile,?\s*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** Keep manual-only prep (peel, trim, discard ends, separate florets) as a by-hand step before the machine prep. */
/**
 * A by-hand step the converter wrote itself can still repeat chopping that the
 * Thermomix step for the same source step does. Keep only the hand work.
 */
/** Chopping, dicing, grating, mincing, or slicing that is not "slice off" trimming. */
function hasMachineCuttingWords(text: string): boolean {
  return (
    /\b(?:chop|dice|grate|mince)\w*/i.test(text) ||
    /\bslices?\b(?!(?:\s+\w+){0,4}\s+off\b)/i.test(text)
  );
}

export function trimMachineCuttingFromManualSteps(
  recipe: Pick<RecipeLike, "steps">,
  inputSteps: ThermomixStepSetting[]
): ThermomixStepSetting[] {
  const sourcesOf = (step: ThermomixStepSetting) => step.sourceStepIndexes ?? [step.stepIndex];
  return inputSteps.map((step, index) => {
    if (step.techniqueId !== "manual_offmachine" || typeof step.text !== "string") return step;
    if (!hasMachineCuttingWords(step.text)) return step;
    const sources = sourcesOf(step);
    const machineChops = inputSteps.some(
      (other, otherIndex) =>
        otherIndex !== index &&
        other.techniqueId !== "manual_offmachine" &&
        sourcesOf(other).some((source) => sources.includes(source)) &&
        (/^(?:chop|slice|grate|dice|mince|pulse)/.test(String(other.techniqueId ?? "")) ||
          /\b(?:chop|dice|slice|grate|mince)\w*/i.test(other.text ?? ""))
    );
    if (!machineChops) return step;
    const prefix = /^\s*by hand:\s*/i.exec(step.text)?.[0] ?? "";
    const body = step.text.slice(prefix.length);
    const sentences = body.split(/(?<=[.!?])\s+/).filter(Boolean);
    const kept = sentences
      .map((sentence) =>
        hasMachineCuttingWords(sentence) ? dropMachineCuttingFromManualPrep(sentence) : sentence
      )
      .filter(Boolean);
    if (!kept.length) return step;
    const text = `${prefix}${kept.join(" ")}`.replace(/\s+/g, " ").trim();
    return text === step.text ? step : { ...step, text };
  });
}

export function restoreManualPrepSteps(
  recipe: Pick<RecipeLike, "steps">,
  inputSteps: ThermomixStepSetting[]
): ThermomixStepSetting[] {
  const manualBySource = new Map<number, string[]>();
  recipe.steps.forEach((source, index) => {
    const sentences = manualPrepSentences(source).map(cleanManualPrepSentence).filter(Boolean);
    if (sentences.length) manualBySource.set(index, sentences);
  });
  if (!manualBySource.size) return inputSteps;
  const steps = inputSteps.map((step) => ({ ...step }));
  const insertions: Array<{ at: number; step: ThermomixStepSetting }> = [];
  for (const [sourceIndex, originalSentences] of manualBySource) {
    let sentences = originalSentences;
    const mappedText = steps
      .filter((step) => (step.sourceStepIndexes ?? []).includes(sourceIndex))
      .map(
        (step) =>
          `${step.text ?? ""} ${(step.subSteps ?? []).map((sub) => sub.text ?? "").join(" ")}`
      )
      .join(" ")
      .toLowerCase();
    const covered = sentences.every((sentence) => {
      const verb = MANUAL_PREP_VERB.exec(sentence)?.[0]?.toLowerCase() ?? "";
      const stem = verb.split(/\s+/)[0]!.replace(/(?:ed|ing|s)$/, "");
      return stem.length >= 3 && mappedText.includes(stem);
    });
    if (covered) continue;
    const target = steps.findIndex((step) => (step.sourceStepIndexes ?? []).includes(sourceIndex));
    if (target < 0) continue;
    // The by-hand step only keeps what the Thermomix cannot do. Chopping, dicing,
    // slicing or grating that a Thermomix step of the same source step does is dropped.
    const machineChops = steps.some(
      (step) =>
        (step.sourceStepIndexes ?? []).includes(sourceIndex) &&
        step.techniqueId !== "manual_offmachine" &&
        (/^(?:chop|slice|grate|dice|mince)/.test(String(step.techniqueId ?? "")) ||
          /\b(?:chop|dice|slice|grate|mince)\w*/i.test(step.text ?? ""))
    );
    const keptSentences = machineChops
      ? sentences.map(dropMachineCuttingFromManualPrep).filter(Boolean)
      : sentences;
    if (!keptSentences.length) continue;
    sentences = keptSentences;
    const already = insertions.some(
      (item) => item.at === target && sentences.every((s) => (item.step.text ?? "").includes(s))
    );
    if (already) continue;
    const existing = insertions.find((item) => item.at === target);
    const body = sentences.join(" ");
    if (existing) {
      if (!(existing.step.text ?? "").includes(body)) {
        existing.step = {
          ...existing.step,
          sourceStepIndexes: [
            ...new Set([...(existing.step.sourceStepIndexes ?? []), sourceIndex]),
          ].sort((a, b) => a - b),
          text: `${(existing.step.text ?? "").replace(/\.$/, "")}. ${body}`,
        };
      }
      continue;
    }
    insertions.push({
      at: target,
      step: {
        stepIndex: target,
        techniqueId: "manual_offmachine",
        text: `By hand: ${body}`,
        sourceStepIndexes: [sourceIndex],
        flags: [
          {
            code: "post_process_fix",
            severity: "info",
            message: "Kept manual-only prep as a by-hand step before the Thermomix step.",
          },
        ],
      },
    });
  }
  if (!insertions.length) return steps;
  insertions.sort((a, b) => b.at - a.at);
  for (const item of insertions) steps.splice(item.at, 0, item.step);
  return steps.map((step, index) => ({ ...step, stepIndex: index }));
}

const REST_PHRASE =
  /\b(?:let\s+(?:it|them|the\s+[a-z]+(?:\s+[a-z]+)?)\s+(?:sit|stand|rest)|let\s+(?:sit|stand|rest)|(?:sit|stand|rest|wait|leave)\s+(?:it\s+|them\s+)?(?:for\s+)?(?:about\s+)?\d+|(?:until|till)\s+(?:doubled|it\s+doubles))\b/i;

function restDurationSec(text: string): number | undefined {
  const m =
    /\b(?:sit|stand|rest|wait|leave|proof|bloom|rise)\b[^.]{0,60}?\b(\d+(?:\.\d+)?)\s*(?:-|–|to)?\s*(\d+(?:\.\d+)?)?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b/i.exec(
      text
    ) ??
    /\b(\d+(?:\.\d+)?)\s*(?:-|–|to)?\s*(\d+(?:\.\d+)?)?\s*(hours?|hrs?|minutes?|mins?|seconds?|secs?)\b[^.]{0,40}\b(?:sit|stand|rest|foamy|frothy|doubled)\b/i.exec(
      text
    );
  if (!m) return undefined;
  const value = Number(m[2] ?? m[1]);
  const unit = m[3]!.toLowerCase();
  if (unit.startsWith("h")) return Math.round(value * 3600);
  if (unit.startsWith("s")) return Math.round(value);
  return Math.round(value * 60);
}

function formatRestDuration(sec: number): string {
  if (sec % 3600 === 0) return `${sec / 3600} hour${sec === 3600 ? "" : "s"}`;
  if (sec >= 3600) return `${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`;
  if (sec % 60 === 0) return `${sec / 60} minute${sec === 60 ? "" : "s"}`;
  return `${sec} sec`;
}

function sourceRestForStep(
  recipe: Pick<RecipeLike, "steps">,
  step: ThermomixStepSetting
): { restSec?: number; restText: string; sourceText: string } | null {
  const indexes = step.sourceStepIndexes ?? [];
  if (!indexes.length) return null;
  const sourceText = indexes.map((i) => recipe.steps[i] ?? "").join(" ");
  if (!REST_PHRASE.test(sourceText)) return null;
  const sentences = sourceText
    .split(/(?<=[.!?])\s+/)
    .filter((sentence) => REST_PHRASE.test(sentence));
  const restText = sentences.join(" ").trim();
  const restSec = restDurationSec(restText) ?? restDurationSec(sourceText);
  return { restSec, restText, sourceText };
}

/** Split a machine action that was merged with a rest/bloom/proof, keeping the source rest duration. */
export function splitActionAndRestSteps(
  recipe: Pick<RecipeLike, "steps">,
  model: ThermomixModel,
  inputSteps: ThermomixStepSetting[]
): ThermomixStepSetting[] {
  const out: ThermomixStepSetting[] = [];
  for (let i = 0; i < inputSteps.length; i += 1) {
    const step = inputSteps[i]!;
    const alreadySplit = (step.flags ?? []).some(
      (flag) =>
        flag.message === "Split the mix from the rest so the rest keeps the source duration." ||
        flag.message === "Kept the source rest duration in its own step."
    );
    if (alreadySplit) {
      out.push(step);
      continue;
    }
    const text = step.text ?? "";
    const rest = sourceRestForStep(recipe, step);
    const cooking =
      /^(?:cook|simmer|saute|brown|steam|rice|risotto|soup)/.test(String(step.techniqueId ?? "")) ||
      /\b(?:cook|simmer|boil|bake|saute|sauté)\b/i.test(text);
    const actionLike =
      !cooking &&
      (/\b(?:mix|combine|dissolve|whisk)\b/i.test(text) ||
        ["mix_combine", "stir"].includes(String(step.techniqueId ?? "")));
    const textHasRest = REST_PHRASE.test(text);
    const next = inputSteps[i + 1];
    const manualWithoutMachine =
      step.techniqueId === "manual_offmachine" ||
      /\bbread[- ]?(?:machine|pan)\b/i.test(text) ||
      (step.sourceStepIndexes ?? []).some((i) =>
        /\bbread[- ]?machine\b/i.test(recipe.steps[i] ?? "")
      );
    if (!rest || !actionLike || !textHasRest || manualWithoutMachine) {
      out.push(step);
      continue;
    }
    // Already followed by its own rest step with the source duration: just strip rest wording from the action.
    const followingRest =
      !!next &&
      REST_PHRASE.test(next.text ?? "") &&
      (rest.restSec === undefined ||
        next.timeSec === rest.restSec ||
        restDurationSec(next.text ?? "") === rest.restSec);
    const warm = /\bwarm\b/i.test(rest.sourceText);
    const mixTime =
      typeof step.timeSec === "number" && step.timeSec > 0 && step.timeSec <= 60
        ? step.timeSec
        : 20;
    let speed =
      step.speed !== undefined && step.speed !== null && String(step.speed) !== ""
        ? String(step.speed)
        : "3";
    if (/^\d+$/.test(speed)) speed = String(Math.min(3, Math.max(2, Number(speed))));
    let actionText = text
      .replace(
        /\s*(?:,|and)?\s*\b(?:let\s+(?:it\s+|them\s+)?(?:sit|stand|rest)|let\s+(?:sit|stand|rest))\b[^.]*?(?=[.]|$)/gi,
        ""
      )
      .replace(/\s{2,}/g, " ")
      .replace(/\s+([.,])/g, "$1")
      .trim();
    if (!/[.!?]$/.test(actionText)) actionText += ".";
    const action: ThermomixStepSetting = {
      ...step,
      text: actionText,
      timeSec: mixTime,
      speed,
      ...(warm ? { temperature: 37 } : {}),
      techniqueId:
        step.techniqueId && step.techniqueId !== "ferment" ? step.techniqueId : "mix_combine",
      mode: step.mode === "fermentation" ? undefined : step.mode,
    };
    out.push(
      addInfoFlag(action, "Split the mix from the rest so the rest keeps the source duration.")
    );
    if (followingRest) continue;
    const restSec = rest.restSec;
    const duration = restSec ? formatRestDuration(restSec) : "";
    const until = /\buntil\s+(foamy|frothy|doubled)\b/i.exec(rest.restText)?.[0] ?? "";
    const bloom = /\b(?:yeast|foamy|frothy|bloom)\b/i.test(rest.sourceText);
    let restText = duration
      ? `Let it ${bloom ? "sit" : "rest"} for about ${duration}${until ? `, ${until}` : ""}.`
      : rest.restText || "Let it rest.";
    if (!/[.!?]$/.test(restText)) restText += ".";
    const restStep: ThermomixStepSetting = {
      stepIndex: step.stepIndex,
      techniqueId: model === "TM6" || model === "TM7" ? "ferment" : "manual_offmachine",
      text: restText,
      sourceStepIndexes: step.sourceStepIndexes,
      flags: [],
      ...(restSec ? { timeSec: restSec } : {}),
      ...(model === "TM6" || model === "TM7" ? { mode: "fermentation", temperature: 37 } : {}),
    };
    out.push(addInfoFlag(restStep, "Kept the source rest duration in its own step."));
  }
  return out.map((step, index) => ({ ...step, stepIndex: index }));
}

export function tidyStartPrepText(text: string): string {
  let result = text;
  // Drop a "Meanwhile" connector between two prep clauses of the same step.
  result = result.replace(/\s*\bmeanwhile,?\s+/gi, " ");
  // "<veg> with stalks florets" is a garbled join of "<veg> with stalks" and "florets".
  const garbled =
    /\b(slice|chop|cut|dice)\s+((?:[\d.,/]+\s*(?:g|kg|oz|lb)\s+)?)([a-z][a-z\s-]*?)\s+with\s+stalks\s+florets\s+into\s+[^.;]*?pieces/i;
  const hadGarbled = garbled.test(result);
  result = result.replace(
    garbled,
    (_m, _verb: string, qty: string, veg: string) =>
      `Chop ${qty}${veg.trim()} stalks into chunks and the florets into small pieces`
  );
  if (hadGarbled) {
    const sentences = result.split(/(?<=\.)\s+/);
    const first = sentences[0] ?? "";
    const kept = sentences.filter((sentence, index) => {
      if (index === 0) return true;
      const dupFlorets =
        /\bflorets\b/i.test(sentence) &&
        /\bflorets\b/i.test(first) &&
        /\b(?:chop|slice|cut)\b/i.test(sentence);
      return !dupFlorets;
    });
    result = kept.join(" ");
    if (
      /\bstalks\b/i.test(result) &&
      /\bflorets\b/i.test(result) &&
      /\bset\s+(?:them\s+|it\s+)?aside\b/i.test(result) &&
      !/separately/i.test(result)
    ) {
      result = result.replace(/\bset\s+(?:them\s+|it\s+)?aside\b/i, "set both aside separately");
    }
  }
  result = result
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;])/g, "$1")
    .replace(/\.\s*\./g, ".")
    .trim();
  result = result.replace(
    /(^|[.]\s+)([a-z])/g,
    (_m, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`
  );
  if (result && !/[.!?]$/.test(result)) result += ".";
  return result;
}

/** Put Thermomix blend time and speed into step text that only says "blend ... until smooth". */
export function carryBlendSettingsIntoText(step: ThermomixStepSetting): ThermomixStepSetting {
  const text = step.text ?? "";
  if (!/\bblend\b/i.test(text)) return step;
  const blendSub = (step.subSteps ?? []).find(
    (sub) =>
      sub.techniqueId === "blend_smooth" || sub.techniqueId === "puree" || sub.mode === "blend"
  );
  const mainIsBlend =
    step.techniqueId === "blend_smooth" || step.techniqueId === "puree" || step.mode === "blend";
  const source = blendSub ?? (mainIsBlend ? step : undefined);
  if (!source) return step;
  const timeSec = typeof source.timeSec === "number" ? source.timeSec : undefined;
  const speed = source.speed;
  if (timeSec === undefined && (speed === undefined || speed === null)) return step;
  let next = text;
  // Bare "cover" on a bowl step is stovetop wording.
  next = next.replace(
    /,?\s*\bcover\b(?!\s+with\s+(?:foil|cling|plastic|a\s+tea))\s*(?:and\s+)?/gi,
    (match) => (match.trim().startsWith(",") ? " and " : " ")
  );
  const speedText =
    speed !== undefined && speed !== null && String(speed) !== "" ? String(speed) : "8";
  const hot = Number(speedText) >= 5;
  const time = typeof timeSec === "number" && timeSec > 0 ? formatNativeTime(timeSec) : "";
  const clause = /\bblend\b([^.!?]*?)(?=[.!?]|$)/i.exec(next);
  if (clause) {
    const body = clause[1] ?? "";
    const hasSettings = /\bspeed\s*\d/i.test(body) || /\b\d+\s*(?:sec|min)/i.test(body);
    if (!hasSettings) {
      const until = /\buntil\b/i.exec(body);
      const stop = /(?:,|\s+(?:then|and then)\b)/i.exec(body);
      let cut = body.length;
      let tail = "";
      if (until && (!stop || until.index < stop.index)) {
        cut = until.index;
        tail = body.slice(until.index);
      } else if (stop) {
        cut = stop.index;
        tail = body.slice(stop.index);
      }
      const object = body.slice(0, cut).replace(/\s+$/, "");
      const alreadyGradual = /gradual|increas\w*\s+(?:the\s+)?speed/i.test(next);
      const settings =
        hot && !alreadyGradual
          ? `${time ? ` ${time}` : ""}, gradually increasing to speed ${speedText}`
          : `${time ? ` ${time}` : ""}/speed ${speedText}`;
      const trimmedTail = tail.trim();
      const joiner = !trimmedTail
        ? ""
        : /^until/i.test(trimmedTail)
          ? `, ${trimmedTail}`
          : /^,/.test(trimmedTail)
            ? trimmedTail
            : ` ${trimmedTail}`;
      const rebuilt = `blend${object}${settings}${joiner}`;
      next = next.slice(0, clause.index) + rebuilt + next.slice(clause.index + clause[0].length);
    }
  }
  if (/\bblend\b/i.test(next) && hot && !/measuring cup/i.test(next)) {
    if (!/[.!?]$/.test(next)) next += ".";
    next += " Keep the measuring cup on.";
  }
  next = next
    .replace(/\s{2,}/g, " ")
    .replace(/\s+,/g, ",")
    .replace(/,\s*and\s+/g, " and ")
    .replace(
      /(^|[.!?]\s+)([a-z])/g,
      (_m, prefix: string, letter: string) => `${prefix}${letter.toUpperCase()}`
    )
    .trim();
  if (next === text) return step;
  return { ...step, text: next };
}

export interface DeterministicRepairResult {
  steps: ThermomixStepSetting[];
  issues: PhysicalIssue[];
  nativeIssues: NativeTextIssue[];
}

// ---------------------------------------------------------------------------
// WAN-43: by-hand stretch-and-fold / coil-fold sets become short kneading bursts
// with a closed-bowl rest between sets.
// ---------------------------------------------------------------------------

const FOLD_SET_TEXT = /\b(?:stretch[\s-]*(?:and|&|n)[\s-]*folds?|coil[\s-]*folds?)\b/i;
const FOLD_NOT_DOUGH = /\b(?:fold\s+in|baking\s+paper|parchment|foil|napkin|tea\s+towel|cloth)\b/i;
const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
};

function foldSetCount(text: string): number {
  const m =
    /\b(\d+|one|two|three|four|five|six)\s+(?:sets?|rounds?|times)\b/i.exec(text) ??
    /\b(?:sets?|rounds?)\s+of\s+(\d+|one|two|three|four|five|six)\b/i.exec(text);
  if (!m) return 1;
  const raw = m[1]!.toLowerCase();
  const n = /^\d+$/.test(raw) ? Number(raw) : (NUMBER_WORDS[raw] ?? 1);
  return Math.max(1, Math.min(8, n));
}

function foldRestBetween(text: string): { sec: number; label: string } | null {
  const unit = "(minutes?|mins?|hours?|hrs?|h)";
  const num = "(\\d+)";
  const range = `(?:\\s*(?:-|–|to)\\s*${num})?`;
  const patterns = [
    new RegExp(`${num}${range}\\s*${unit}\\s+apart`, "i"),
    new RegExp(
      `(?:rest(?:ing)?|wait(?:ing)?|leave|leaving)(?:\\s+\\w+){0,4}?\\s+(?:for\\s+)?${num}${range}\\s*${unit}`,
      "i"
    ),
    new RegExp(
      `(?:between|after)\\s+(?:each|every)\\s+(?:\\w+\\s+){0,3}?(?:for\\s+)?${num}${range}\\s*${unit}`,
      "i"
    ),
  ];
  for (const re of patterns) {
    const m = re.exec(text);
    if (!m) continue;
    const low = Number(m[1]);
    const high = m[2] ? Number(m[2]) : low;
    const isHour = /^h/i.test(m[3]!);
    const factor = isHour ? 3600 : 60;
    const unitLabel = isHour ? (high === 1 ? "hour" : "hours") : "min";
    const label = m[2] ? `${low}–${high} ${unitLabel}` : `${low} ${unitLabel}`;
    return { sec: Math.max(low, high) * factor, label };
  }
  return null;
}

export function convertStretchAndFoldSets(
  recipe: Pick<RecipeLike, "steps">,
  model: ThermomixModel,
  inputSteps: ThermomixStepSetting[],
  ownedInput?: ThermomixAccessoriesOwned
): ThermomixStepSetting[] {
  const owned = accessoriesForModel(ownedInput, model);
  const canRunMachine = owned.mixing_bowl && owned.mixing_knife && owned.lid;
  const useBlade = owned.dough_blade === true;
  const out: ThermomixStepSetting[] = [];
  const generatedBurst = /(?:stretch[\s-]*(?:and|&)[\s-]*fold|coil[\s-]*fold)\s+set/i;
  const alreadyConverted = new Set<number>();
  for (const step of inputSteps) {
    if (generatedBurst.test(step.text ?? "")) {
      for (const i of thermomixSourceStepIndexes(step)) alreadyConverted.add(i);
    }
  }
  for (const step of inputSteps) {
    const text = step.text ?? "";
    const indexes = thermomixSourceStepIndexes(step);
    const sourceText = indexes.map((i) => recipe.steps[i] ?? "").join(" ");
    const mentionsFold = FOLD_SET_TEXT.test(text) || FOLD_SET_TEXT.test(sourceText);
    const generatedRest = /^Rest the dough in the bowl with the lid on/i.test(text);
    const sourceDone = indexes.some((i) => alreadyConverted.has(i));
    if (
      !mentionsFold ||
      !canRunMachine ||
      FOLD_NOT_DOUGH.test(text) ||
      /\bstretch[\s-]*(?:and|&)[\s-]*fold\s+sets?\b/i.test(text) ||
      /\bset\s+\d+\s+of\s+\d+\b/i.test(text) ||
      generatedRest ||
      sourceDone
    ) {
      if (
        /^(?:Do (?:stretch-and-fold|coil fold) set)/i.test(text) &&
        step.techniqueId === "knead_dough"
      ) {
        out.push({ ...step, speed: "dough", mode: "dough", timeSec: 30, reverse: false });
      } else {
        out.push(step);
      }
      continue;
    }
    const basis = FOLD_SET_TEXT.test(sourceText) ? sourceText : text;
    const sets = foldSetCount(basis);
    const rest = foldRestBetween(basis) ?? foldRestBetween(text);
    const foldName =
      /coil/i.test(basis) && !/stretch/i.test(basis) ? "coil fold" : "stretch-and-fold";
    const bladeNote = useBlade
      ? "Dough blade fitted; leave it in through the sets and rests."
      : undefined;
    for (let n = 1; n <= sets; n += 1) {
      const label = sets > 1 ? ` ${n} of ${sets}` : "";
      out.push(
        addInfoFlag(
          {
            ...step,
            text: `Do ${foldName} set${label} in the bowl: knead for 30 sec in Dough mode to develop the dough.`,
            techniqueId: "knead_dough",
            timeSec: 30,
            speed: "dough",
            mode: "dough",
            reverse: false,
            temperature: undefined,
            accessory: useBlade ? "dough_blade" : undefined,
            subSteps: undefined,
            note: n === 1 ? bladeNote : undefined,
            flags: [...(step.flags ?? [])],
          },
          "Converted a by-hand stretch-and-fold into a short Dough mode burst."
        )
      );
      if (rest && n < sets) {
        const restTag = sets > 2 ? ` (rest ${n} of ${sets - 1})` : "";
        const restText = `Rest the dough in the bowl with the lid on for ${rest.label}${restTag}.`;
        const base: ThermomixStepSetting = {
          stepIndex: step.stepIndex,
          ...(step.sourceStepIndexes ? { sourceStepIndexes: [...step.sourceStepIndexes] } : {}),
          ...(step.reordered ? { reordered: step.reordered } : {}),
          text: restText,
          techniqueId: "manual_offmachine",
          ingredientRefs: [...(step.ingredientRefs ?? [])],
          flags: [],
        };
        if (model === "TM6" || model === "TM7") {
          out.push(
            addInfoFlag(
              {
                ...base,
                techniqueId: "ferment",
                mode: "fermentation",
                temperature: 37,
                timeSec: Math.min(43200, rest.sec),
                reverse: false,
              },
              "Added a Fermentation mode rest between stretch-and-fold sets."
            )
          );
        } else {
          const max = model === "TM31" ? 3600 : 5940;
          out.push(
            addInfoFlag(
              {
                ...base,
                timeSec: Math.min(max, rest.sec),
                note: `${model} has no Fermentation mode: rest in the closed bowl.`,
                subSteps: [
                  {
                    techniqueId: "warm_milk",
                    timeSec: 60,
                    temperature: 37,
                    speed: "1",
                    reverse: false,
                    text: "Warm briefly at 37 °C, speed 1.",
                    flags: [],
                  },
                ],
              },
              "Added a closed-bowl rest between stretch-and-fold sets."
            )
          );
        }
      }
    }
  }
  if (useBlade) {
    const isBurst = (step: ThermomixStepSetting) =>
      /(?:stretch[\s-]*(?:and|&)[\s-]*fold|coil[\s-]*fold)\s+set/i.test(step.text ?? "");
    const isRest = (step: ThermomixStepSetting) =>
      /^Rest the dough in the bowl with the lid on/i.test(step.text ?? "");
    for (let i = 0; i < out.length; i += 1) {
      if (!isBurst(out[i]!)) continue;
      let j = i + 1;
      while (j < out.length && (isBurst(out[j]!) || isRest(out[j]!))) j += 1;
      if ((j < out.length && j > i + 1) || (j < out.length && !isBurst(out[j]!))) {
        const after = out[j];
        if (
          after &&
          !/swap the dough blade back/i.test(`${after.note ?? ""} ${after.cleaningNote ?? ""}`)
        ) {
          out[j] = {
            ...after,
            cleaningNote: [
              after.cleaningNote,
              "Swap the dough blade back to the mixing knife before this step.",
            ]
              .filter(Boolean)
              .join(" "),
          };
        }
      }
      i = j - 1;
    }
  }
  return renumberSteps(out);
}

type UsageActionKind = "add" | "chop" | "cook";

interface UsageVerbMatch {
  index: number;
  end: number;
  kind: UsageActionKind;
  text: string;
}

interface IngredientUsageEvent {
  stepPos: number;
  sentenceIndex: number;
  subStepIndex?: number;
  sentence: string;
  mentionIndex: number;
  verbStart: number;
  verbText: string;
  kind: UsageActionKind;
  reserved: boolean;
  partial: boolean;
  setsAside: boolean;
}

const USAGE_ADD_VERB_SOURCE =
  "\\b(?:add|adds|adding|place|places|placing|put|puts|putting|pour|pours|pouring|tip|tips|tipping|drop|drops|dropping|transfer|transfers|transferring|return|returns|returning|insert|inserts|inserting|load|loads|loading|stir\\s+in|stir\\s+into|stirs\\s+in|stirring\\s+in|mix\\s+in|mix\\s+into|mixes\\s+in|combine|combines|combining|fold\\s+in|fold\\s+into|folds\\s+in|toss\\s+in|tosses\\s+in|spoon\\s+in|spoons\\s+in|scatter|scatters)\\b";
const USAGE_CHOP_VERB_SOURCE =
  "\\b(?:chop|chops|chopping|dice|dices|dicing|mince|minces|mincing|grate|grates|grating)\\b";
const USAGE_COOK_VERB_SOURCE =
  "\\b(?:saut[eé]s?|saut[eé]ed|sauteed|cook|cooks|cooking|simmer|simmers|simmering|boil|boils|boiling|fry|fries|frying|blend|blends|blending|pur[eé]e[sd]?|pur[eé]ing|whisk|whisks|whisking|beat|beats|beating|knead|kneads|kneading|steam|steams|steaming|mash|mashes|mashing|warm|warms|warming|heat|heats|heating|melt|melts|melting|roast|roasts|roasting|bake|bakes|baking|stir|stirs|stirring|mix|mixes|mixing)\\b";
const USAGE_NEXT_ACTION_SOURCE = `(?:${USAGE_ADD_VERB_SOURCE}|${USAGE_CHOP_VERB_SOURCE}|${USAGE_COOK_VERB_SOURCE}|set\\s+(?:it\\s+|them\\s+)?aside|reserve[ds]?|reserving)`;
const USAGE_GOVERNING_STOP =
  /\b(?:with|until|when|once|for|in|on|to|from|over|at|by|into|onto|using|through|as|before|after|while|if|without|about|around|under|between|across|along|inside|outside|near|off)\b/i;
const USAGE_RESERVED_RE = /\b(?:reserved|set\s+aside|remaining|rest\s+of|leftover)\b/i;
const USAGE_PARTIAL_RE =
  /\b(?:half|some|part|portion|quarter|third|thirds|remaining|rest\s+of|leftover|extra|more|in\s+batches|divided|split|some\s+of|a\s+little|continue|continuing|ladleful|ladlefuls|at\s+a\s+time|gradually)\b/i;
const USAGE_SET_ASIDE_RE = /\b(?:set\s+(?:it\s+|them\s+)?aside|reserve[ds]?|reserving)\b/i;
const USAGE_INTRO_COOK_VERB = /^(?:heat|heats|heating|melt|melts|melting|warm|warms|warming)$/i;

function usageVerbMatches(text: string): UsageVerbMatch[] {
  const matches: UsageVerbMatch[] = [];
  const sources: Array<[UsageActionKind, string]> = [
    ["add", USAGE_ADD_VERB_SOURCE],
    ["chop", USAGE_CHOP_VERB_SOURCE],
    ["cook", USAGE_COOK_VERB_SOURCE],
  ];
  for (const [kind, source] of sources) {
    for (const match of text.matchAll(new RegExp(source, "giu"))) {
      const index = match.index ?? 0;
      matches.push({
        index,
        end: index + match[0].length,
        kind,
        text: match[0],
      });
    }
  }
  return matches.sort((a, b) => a.index - b.index);
}

function splitUsageSentences(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed) return [];
  return trimmed
    .split(/(?<=[.!?])\s+|;\s+/u)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

function usageMentionOffsets(
  sentence: string,
  ingredients: Ingredient[]
): Array<{ ref: number; pos: number }> {
  const out: Array<{ ref: number; pos: number }> = [];
  ingredients.forEach((ingredient, ref) => {
    if (!ingredient.name.trim()) return;
    for (const pos of ingredientMentionPositions(sentence, ingredient)) {
      if (mentionIsDonenessReference(sentence, pos)) continue;
      out.push({ ref, pos });
    }
  });
  return out;
}

function usageEventsInSentence(
  sentence: string,
  ref: number,
  ingredients: Ingredient[],
  stepPos: number,
  sentenceIndex: number,
  subStepIndex?: number
): IngredientUsageEvent[] {
  const ingredient = ingredients[ref];
  if (!ingredient) return [];
  const positions = ingredientMentionPositions(sentence, ingredient).filter(
    (pos) => !mentionIsDonenessReference(sentence, pos)
  );
  if (!positions.length) return [];
  const verbs = usageVerbMatches(sentence);
  const allMentions = usageMentionOffsets(sentence, ingredients);
  const reserved = USAGE_RESERVED_RE.test(sentence);
  const partial = USAGE_PARTIAL_RE.test(sentence);
  const setsAside = USAGE_SET_ASIDE_RE.test(sentence);
  const byKind = new Map<UsageActionKind, IngredientUsageEvent>();
  const add = (verb: UsageVerbMatch, mentionIndex: number) => {
    if (byKind.has(verb.kind)) return;
    byKind.set(verb.kind, {
      stepPos,
      sentenceIndex,
      ...(subStepIndex !== undefined ? { subStepIndex } : {}),
      sentence,
      mentionIndex,
      verbStart: verb.index,
      verbText: verb.text,
      kind: verb.kind,
      reserved,
      partial,
      setsAside,
    });
  };
  for (const pos of positions) {
    const before = verbs.filter((verb) => verb.end <= pos);
    const governed = before[before.length - 1];
    if (governed && !USAGE_GOVERNING_STOP.test(sentence.slice(governed.end, pos))) {
      add(governed, pos);
    }
    for (const verb of verbs) {
      if (verb.index <= pos) continue;
      if (/[.!?;]/.test(sentence.slice(pos, verb.index))) continue;
      const otherMention = allMentions.some(
        (mention) => mention.ref !== ref && mention.pos > pos && mention.pos < verb.index
      );
      if (otherMention) continue;
      if (verb.kind === "chop" || verb.kind === "add") add(verb, pos);
    }
  }
  return [...byKind.values()];
}

function collectIngredientUsageEvents(
  recipe: Pick<RecipeLike, "ingredients">,
  steps: ThermomixStepSetting[],
  ref: number
): IngredientUsageEvent[] {
  const events: IngredientUsageEvent[] = [];
  for (let stepPos = 0; stepPos < steps.length; stepPos += 1) {
    const step = steps[stepPos]!;
    const stepSentenceKinds = new Set<UsageActionKind>();
    const sentences = splitUsageSentences(step.text ?? "");
    for (let sentenceIndex = 0; sentenceIndex < sentences.length; sentenceIndex += 1) {
      const sentenceEvents = usageEventsInSentence(
        sentences[sentenceIndex]!,
        ref,
        recipe.ingredients,
        stepPos,
        sentenceIndex
      );
      for (const event of sentenceEvents) {
        stepSentenceKinds.add(event.kind);
        events.push(event);
      }
    }
    (step.subSteps ?? []).forEach((sub, subStepIndex) => {
      const subText = sub.text ?? "";
      if (!subText.trim()) return;
      for (const event of usageEventsInSentence(
        subText,
        ref,
        recipe.ingredients,
        stepPos,
        0,
        subStepIndex
      )) {
        if (stepSentenceKinds.has(event.kind)) return;
        events.push(event);
      }
    });
  }
  return events;
}

function usageSentenceMentionsOtherIngredient(
  sentence: string,
  ref: number,
  ingredients: Ingredient[]
): boolean {
  return ingredients.some((ingredient, otherRef) => {
    if (otherRef === ref || !ingredient.name.trim()) return false;
    return ingredientMentionPositions(sentence, ingredient).some(
      (pos) => !mentionIsDonenessReference(sentence, pos)
    );
  });
}

function setStepSentenceList(step: ThermomixStepSetting, sentences: string[]): void {
  step.text = sentences
    .map((sentence) => sentence.trim())
    .filter(Boolean)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function removeUsageSentence(step: ThermomixStepSetting, event: IngredientUsageEvent): boolean {
  if (event.subStepIndex !== undefined) {
    if (!step.subSteps?.[event.subStepIndex]) return false;
    const next = [...step.subSteps];
    next.splice(event.subStepIndex, 1);
    if (next.length) step.subSteps = next;
    else delete step.subSteps;
    return true;
  }
  const sentences = splitUsageSentences(step.text ?? "");
  if (sentences[event.sentenceIndex] !== event.sentence) {
    const fallbackIndex = sentences.indexOf(event.sentence);
    if (fallbackIndex < 0) return false;
    sentences.splice(fallbackIndex, 1);
  } else {
    sentences.splice(event.sentenceIndex, 1);
  }
  setStepSentenceList(step, sentences);
  return true;
}

function cleanRemainingUsageSentence(raw: string): string | null {
  const cleaned = raw
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/^[\s,;:]+/u, "")
    .trim();
  if (!cleaned || isDanglingStepText(cleaned)) return null;
  const capitalized = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
  return /[.!?]$/.test(capitalized) ? capitalized : `${capitalized}.`;
}

function removeAddPhraseFromSentence(sentence: string, event: IngredientUsageEvent): string | null {
  const nextVerb = [
    ...sentence.slice(event.mentionIndex).matchAll(new RegExp(USAGE_NEXT_ACTION_SOURCE, "giu")),
  ]
    .map((match) => ({
      index: event.mentionIndex + (match.index ?? 0),
      text: match[0],
    }))
    .find((match) => match.index > event.mentionIndex);
  const prefixRaw = sentence.slice(0, event.verbStart);
  const prefix = prefixRaw
    .replace(/\s+(?:and|then)\s*$/i, "")
    .replace(/[\s,;]+$/u, "")
    .trim();
  if (nextVerb) {
    const suffix = sentence.slice(nextVerb.index).trim();
    if (!suffix) return prefix ? cleanRemainingUsageSentence(prefix) : null;
    const joined = prefix
      ? `${prefix}, ${suffix.charAt(0).toLowerCase()}${suffix.slice(1)}`
      : `${suffix.charAt(0).toUpperCase()}${suffix.slice(1)}`;
    return cleanRemainingUsageSentence(joined);
  }
  if (!prefix) return null;
  return cleanRemainingUsageSentence(prefix);
}

function usageIngredientPhrase(
  sentence: string,
  ref: number,
  ingredients: Ingredient[],
  mentionIndex: number
): string {
  const ingredient = ingredients[ref]!;
  const patterns = choppedIngredientPatterns([ingredient]);
  for (const pattern of patterns) {
    pattern.lastIndex = 0;
    for (const match of sentence.matchAll(pattern)) {
      const start = match.index ?? 0;
      const end = start + match[0].length;
      if (start <= mentionIndex + 1 && end >= mentionIndex) {
        const raw = match[0].trim();
        if (/^(?:the|a|an|your|\d+|half|some)\b/i.test(raw)) return raw;
        return `the ${raw}`;
      }
    }
  }
  const name = ingredient.name.trim();
  return /^(?:the|a|an|your)\b/i.test(name) ? name : `the ${name}`;
}

function usageSentencePlacesIngredient(
  sentence: string,
  ref: number,
  ingredients: Ingredient[]
): boolean {
  const ingredient = ingredients[ref];
  if (!ingredient) return false;
  const positions = ingredientMentionPositions(sentence, ingredient).filter(
    (pos) => !mentionIsDonenessReference(sentence, pos)
  );
  if (!positions.length) return false;
  const addVerbs = usageVerbMatches(sentence).filter((verb) => verb.kind === "add");
  if (!addVerbs.length) return false;
  for (const pos of positions) {
    for (const verb of addVerbs) {
      if (verb.index <= pos && verb.end > pos) continue;
      const between =
        verb.end <= pos ? sentence.slice(verb.end, pos) : sentence.slice(pos, verb.index);
      if (/(?:[!?;]|\.(?:\s|$))/u.test(between) || USAGE_GOVERNING_STOP.test(between)) continue;
      return true;
    }
  }
  return false;
}

function stepPlacesIngredient(
  step: ThermomixStepSetting | undefined,
  ref: number,
  ingredients: Ingredient[]
): boolean {
  if (!step) return false;
  const texts = [step.text ?? "", ...(step.subSteps ?? []).map((sub) => sub.text ?? "")];
  return texts.some((text) =>
    splitUsageSentences(text).some((sentence) =>
      usageSentencePlacesIngredient(sentence, ref, ingredients)
    )
  );
}

/**
 * Deterministic bowl-content check after conversion: drop repeated ingredient
 * additions/chops where safe, add a missing "Place ..." before a first action,
 * and flag ambiguous cases so the reviewer can correct step settings.
 */
export function repairIngredientUsage(
  recipe: Pick<RecipeLike, "ingredients">,
  inputSteps: ThermomixStepSetting[]
): { steps: ThermomixStepSetting[]; issues: PhysicalIssue[] } {
  const steps = inputSteps.map((step) => ({
    ...step,
    flags: [...(step.flags ?? [])],
    ...(step.subSteps
      ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: [...(sub.flags ?? [])] })) }
      : {}),
  }));
  const issues: PhysicalIssue[] = [];
  const addedIssues = new Set<string>();
  const emptiedSteps = new Set<ThermomixStepSetting>();
  const repairedSentences = new Set<string>();
  const addUsageIssue = (stepIndex: number | undefined, message: string) => {
    const key = `${stepIndex ?? "?"}|${message}`;
    if (addedIssues.has(key)) return;
    addedIssues.add(key);
    issues.push({
      ...(stepIndex !== undefined ? { stepIndex } : {}),
      code: "reviewer_check",
      severity: "info",
      message,
    });
  };
  const addStepFlag = (stepIndex: number, message: string) => {
    const step = steps[stepIndex];
    if (!step) return;
    steps[stepIndex] = addInfoFlag(step, message);
  };
  const removeMatchingSubSteps = (
    step: ThermomixStepSetting,
    ref: number,
    kind: UsageActionKind,
    ingredient: Ingredient
  ) => {
    if (!step.subSteps?.length) return;
    const kept = step.subSteps.filter((sub) => {
      const subText = sub.text ?? "";
      if (!ingredientMentionPositions(subText, ingredient).length) return true;
      if (usageSentenceMentionsOtherIngredient(subText, ref, recipe.ingredients)) return true;
      if (kind === "chop") {
        const chopTech = DRY_PREP_TECHNIQUES.has(String(sub.techniqueId ?? ""));
        const chopWords = (usageVerbMatches(subText) ?? []).some((verb) => verb.kind === "chop");
        return !(chopTech || chopWords);
      }
      return true;
    });
    if (kept.length) step.subSteps = kept;
    else delete step.subSteps;
  };

  for (let ref = 0; ref < recipe.ingredients.length; ref += 1) {
    const ingredient = recipe.ingredients[ref]!;
    if (!ingredient.name.trim()) continue;
    if (!(ingredient.quantity > 0)) continue;

    // Duplicate chop repair.
    for (let guard = 0; guard < 20; guard += 1) {
      const events = collectIngredientUsageEvents(recipe, steps, ref);
      const chopEvents = events.filter(
        (event) => event.kind === "chop" && !event.partial && !event.reserved
      );
      const adjacentChop = chopEvents.filter((event) =>
        chopEvents.some((other) => other !== event && Math.abs(other.stepPos - event.stepPos) <= 1)
      );
      if (adjacentChop.length <= 1) break;
      const addEvents = events.filter((event) => event.kind === "add" && !event.partial);
      const eventHasAdd = (event: IngredientUsageEvent) =>
        addEvents.some((add) => add.stepPos === event.stepPos && !add.reserved);
      const keep =
        (!eventHasAdd(adjacentChop[0]!) && adjacentChop.find((event) => eventHasAdd(event))) ||
        adjacentChop[0]!;
      const drop = adjacentChop.find((event) => event !== keep)!;
      const sentence = drop.sentence;
      const otherIngredient = usageSentenceMentionsOtherIngredient(
        sentence,
        ref,
        recipe.ingredients
      );
      const otherActions =
        drop.subStepIndex === undefined &&
        usageVerbMatches(sentence).some(
          (verb) =>
            verb.kind === "cook" ||
            (verb.kind === "chop" && verb.kind !== drop.kind) ||
            (verb.kind === "add" && !addEvents.some((add) => add.stepPos === drop.stepPos))
        );
      if (otherIngredient || otherActions) {
        addUsageIssue(
          steps[drop.stepPos]?.stepIndex,
          `Check duplicate chop for “${ingredient.name}”; it could not be removed safely.`
        );
        break;
      }
      if (!removeUsageSentence(steps[drop.stepPos]!, drop)) {
        addUsageIssue(
          steps[drop.stepPos]?.stepIndex,
          `Check duplicate chop for “${ingredient.name}”; it could not be removed safely.`
        );
        break;
      }
      removeMatchingSubSteps(steps[drop.stepPos]!, ref, "chop", ingredient);
      const dropStep = steps[drop.stepPos]!;
      if (!dropStep.text?.trim() && !dropStep.subSteps?.length && !dropStep.note?.trim()) {
        emptiedSteps.add(dropStep);
      }
      {
        const edited = steps[drop.stepPos]!;
        const flagPos =
          edited.text?.trim() || edited.subSteps?.length || edited.note?.trim()
            ? drop.stepPos
            : keep.stepPos;
        addStepFlag(flagPos, `Removed a duplicate chop of “${ingredient.name}”.`);
      }
    }

    // Duplicate add repair.
    for (let guard = 0; guard < 20; guard += 1) {
      const events = collectIngredientUsageEvents(recipe, steps, ref);
      const addEvents = events.filter(
        (event) => event.kind === "add" && !event.reserved && !event.partial
      );
      const adjacentAdd = addEvents.filter((event) =>
        addEvents.some((other) => other !== event && Math.abs(other.stepPos - event.stepPos) <= 1)
      );
      if (adjacentAdd.length <= 1) break;
      const keep = adjacentAdd[0]!;
      const drop = adjacentAdd.find((event) => event !== keep)!;
      const sentence = drop.sentence;
      if (usageSentenceMentionsOtherIngredient(sentence, ref, recipe.ingredients)) {
        addUsageIssue(
          steps[drop.stepPos]?.stepIndex,
          `Check duplicate addition of “${ingredient.name}”; it could not be removed safely.`
        );
        break;
      }
      if (drop.subStepIndex !== undefined) {
        const sub = steps[drop.stepPos]?.subSteps?.[drop.subStepIndex];
        if (!sub || USAGE_SET_ASIDE_RE.test(sub.text ?? "")) {
          addUsageIssue(
            steps[drop.stepPos]?.stepIndex,
            `Check duplicate addition of “${ingredient.name}”; it could not be removed safely.`
          );
          break;
        }
        const next = [...steps[drop.stepPos]!.subSteps!];
        next.splice(drop.subStepIndex, 1);
        if (next.length) steps[drop.stepPos]!.subSteps = next;
        else delete steps[drop.stepPos]!.subSteps;
        addStepFlag(keep.stepPos, `Removed a duplicate addition of “${ingredient.name}”.`);
        continue;
      }
      if (USAGE_SET_ASIDE_RE.test(sentence)) {
        addUsageIssue(
          steps[drop.stepPos]?.stepIndex,
          `Check duplicate addition of “${ingredient.name}”; it could not be removed safely.`
        );
        break;
      }
      const rewritten = removeAddPhraseFromSentence(sentence, drop);
      if (rewritten === null) {
        const step = steps[drop.stepPos]!;
        const sentences = splitUsageSentences(step.text ?? "");
        const index = sentences.indexOf(sentence);
        if (index < 0) break;
        sentences.splice(index, 1);
        setStepSentenceList(step, sentences);
        removeMatchingSubSteps(step, ref, "add", ingredient);
        if (!step.text?.trim() && !step.subSteps?.length && !step.note?.trim()) {
          emptiedSteps.add(step);
        }
      } else if (rewritten === sentence) {
        addUsageIssue(
          steps[drop.stepPos]?.stepIndex,
          `Check duplicate addition of “${ingredient.name}”; it could not be removed safely.`
        );
        break;
      } else {
        const step = steps[drop.stepPos]!;
        const sentences = splitUsageSentences(step.text ?? "");
        const index = sentences.indexOf(sentence);
        if (index < 0) break;
        sentences[index] = rewritten;
        setStepSentenceList(step, sentences);
      }
      {
        const edited = steps[drop.stepPos]!;
        const flagPos =
          edited.text?.trim() || edited.subSteps?.length || edited.note?.trim()
            ? drop.stepPos
            : keep.stepPos;
        addStepFlag(flagPos, `Removed a duplicate addition of “${ingredient.name}”.`);
      }
    }

    // Action on an ingredient that was never added.
    const allEvents = collectIngredientUsageEvents(recipe, steps, ref);
    const canonical = allEvents.filter(
      (event) =>
        !USAGE_SET_ASIDE_RE.test(event.sentence) ||
        event.kind !== "add" ||
        event.reserved ||
        event.partial
    );
    if (canonical.length) {
      canonical.sort(
        (a, b) =>
          a.stepPos - b.stepPos || a.sentenceIndex - b.sentenceIndex || a.verbStart - b.verbStart
      );
      const first = canonical[0]!;
      const firstStepSentences = splitUsageSentences(steps[first.stepPos]?.text ?? "");
      const priorSentences = firstStepSentences.slice(0, first.sentenceIndex).join(" ");
      const beforeVerb = first.sentence.slice(0, first.verbStart);
      const sameSentenceIntroduces =
        new RegExp(USAGE_ADD_VERB_SOURCE, "giu").test(beforeVerb) ||
        /\b(?:heat|melt)\b/i.test(beforeVerb);
      const priorSetsAside = /\bset\s+(?:it\s+|them\s+)?aside\b|\breserved\b/i.test(priorSentences);
      const addedLater = allEvents.some(
        (event) =>
          event.kind === "add" &&
          (event.stepPos > first.stepPos ||
            (event.stepPos === first.stepPos &&
              (event.sentenceIndex > first.sentenceIndex ||
                (event.sentenceIndex === first.sentenceIndex &&
                  event.verbStart > first.verbStart))))
      );
      const targetStep = steps[first.stepPos];
      const sentenceKey = `${first.stepPos}:${first.sentenceIndex}`;
      if (
        !addedLater &&
        !repairedSentences.has(sentenceKey) &&
        !stepPlacesIngredient(targetStep, ref, recipe.ingredients) &&
        targetStep?.techniqueId !== "manual_offmachine" &&
        (first.kind === "cook" || first.kind === "chop") &&
        !USAGE_INTRO_COOK_VERB.test(first.verbText) &&
        (sameSentenceIntroduces || priorSetsAside)
      ) {
        if (first.subStepIndex !== undefined) {
          addUsageIssue(
            steps[first.stepPos]?.stepIndex,
            `“${ingredient.name}” is used before it is added; reviewer check needed.`
          );
        } else {
          const step = steps[first.stepPos]!;
          const sentences = splitUsageSentences(step.text ?? "");
          if (sentences[first.sentenceIndex] === first.sentence) {
            const phrase = usageIngredientPhrase(
              first.sentence,
              ref,
              recipe.ingredients,
              first.mentionIndex
            );
            const lower = first.sentence.charAt(0).toLowerCase() + first.sentence.slice(1);
            sentences[first.sentenceIndex] = `Place ${phrase} in the mixing bowl, then ${lower}`;
            setStepSentenceList(step, sentences);
            repairedSentences.add(sentenceKey);
            addStepFlag(first.stepPos, `Added a missing placement for “${ingredient.name}”.`);
          }
        }
      }
    }
  }

  let result = steps.filter((step) => !emptiedSteps.has(step));
  if (result.length !== steps.length) result = renumberSteps(result);
  return { steps: result, issues };
}

function stepHasBlendAction(step: ThermomixStepSetting): boolean {
  if (
    step.techniqueId === "blend_smooth" ||
    step.techniqueId === "puree" ||
    step.mode === "blend"
  ) {
    return true;
  }
  return (step.subSteps ?? []).some(
    (sub) =>
      sub.techniqueId === "blend_smooth" || sub.techniqueId === "puree" || sub.mode === "blend"
  );
}

/** Keep a blend step with the continued same-bowl cook that follows it. */
function mergeContinuedBlendSteps(steps: ThermomixStepSetting[]): ThermomixStepSetting[] {
  const out: ThermomixStepSetting[] = [];
  let changed = false;
  for (let i = 0; i < steps.length; i += 1) {
    const current = steps[i]!;
    const next = steps[i + 1];
    if (!next || current.reordered || next.reordered || !stepHasBlendAction(current)) {
      out.push(current);
      continue;
    }
    const technique = String(current.techniqueId ?? "");
    const times = [current.timeSec, next.timeSec].filter(
      (value): value is number => typeof value === "number" && value > 0
    );
    const sameSettings =
      technique !== "" &&
      technique !== "manual_offmachine" &&
      technique === String(next.techniqueId ?? "") &&
      current.temperature === next.temperature &&
      String(current.speed ?? "") === String(next.speed ?? "") &&
      Boolean(current.reverse) === Boolean(next.reverse) &&
      (current.mode ?? null) === (next.mode ?? null) &&
      times.length === 2;
    const currentSources = thermomixSourceStepIndexes(current);
    const nextSources = thermomixSourceStepIndexes(next);
    const consecutive =
      currentSources.length > 0 &&
      nextSources.length > 0 &&
      Math.min(...nextSources) === Math.max(...currentSources) + 1;
    if (!sameSettings || !consecutive) {
      out.push(current);
      continue;
    }
    const flags = [...(current.flags ?? []), ...(next.flags ?? [])].filter(
      (flag, index, list) =>
        list.findIndex((item) => item.code === flag.code && item.message === flag.message) === index
    );
    const subSteps = [...(current.subSteps ?? [])];
    for (const sub of next.subSteps ?? []) {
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
    const notes = [current.note, next.note]
      .map((note) => note?.trim())
      .filter((note, index, list): note is string => Boolean(note) && list.indexOf(note) === index);
    const firstText = (current.text ?? "").trim();
    const secondText = (next.text ?? "").trim();
    const text =
      firstText && secondText
        ? `${firstText}${/[.!?]$/.test(firstText) ? "" : "."} ${secondText}`
        : firstText || secondText;
    const merged: ThermomixStepSetting = {
      ...current,
      text,
      timeSec: Math.max(...times),
      ingredientRefs: [
        ...new Set([...(current.ingredientRefs ?? []), ...(next.ingredientRefs ?? [])]),
      ].sort((a, b) => a - b),
      sourceStepIndexes: [...new Set([...currentSources, ...nextSources])].sort((a, b) => a - b),
      flags,
    };
    if (subSteps.length) merged.subSteps = subSteps;
    else delete merged.subSteps;
    if (notes.length) merged.note = notes.join(" ");
    else delete merged.note;
    const cleaningNote = current.cleaningNote ?? next.cleaningNote;
    if (cleaningNote) merged.cleaningNote = cleaningNote;
    else delete merged.cleaningNote;
    const varomaSuggestion = current.varomaSuggestion ?? next.varomaSuggestion;
    if (varomaSuggestion) merged.varomaSuggestion = varomaSuggestion;
    else delete merged.varomaSuggestion;
    out.push(
      addInfoFlag(
        merged,
        `Combined the continued ${technique.replace(/_/g, " ")} step after blending into one step.`
      )
    );
    i += 1;
    changed = true;
  }
  return changed ? renumberSteps(out) : steps;
}

export function applyDeterministicRepairs(
  model: ThermomixModel,
  recipe: RecipeLike,
  inputSteps: ThermomixStepSetting[],
  options: { accessories?: ThermomixAccessoriesOwned; library?: TechniqueLibrary } = {}
): DeterministicRepairResult {
  let steps = inputSteps.map((step) => ({
    ...step,
    flags: [...(step.flags ?? [])],
    ...(step.subSteps
      ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: [...(sub.flags ?? [])] })) }
      : {}),
  }));
  // Proofing / fermentation + accessory rules first, then bowl-state and native text.
  steps = splitActionAndRestSteps(recipe, model, steps);
  steps = repairProofingSteps(recipe, model, steps);
  const accessoryResult = repairAccessories(recipe, model, steps, options.accessories);
  steps = accessoryResult.steps;
  steps = convertStretchAndFoldSets(recipe, model, steps, options.accessories);
  const usage = repairIngredientUsage(recipe, steps);
  steps = usage.steps;
  const bowl = repairOccupiedBowlDryPrep(recipe, steps);
  steps = bowl.steps;
  // Move embedded dry-prep text (main clause or sub-step) out of an occupied cooking step into the earlier prep step.
  {
    const states = modelBowlStates(recipe, steps);
    for (let index = 0; index < steps.length; index += 1) {
      const info = states[index];
      if (!info || (info.stateBefore !== "occupied" && info.stateAfter !== "occupied")) continue;
      if (steps[index]!.reordered === true) continue;
      const step = steps[index]!;
      const text = step.text ?? "";
      const clause =
        /([.;]\s+)((?:Meanwhile,?\s+)?(?:chop|grate|mince|grind|mill|crush|pulveri[sz]e)\s+(?:the\s+)?(?:reserved\s+|remaining\s+)?[^.;]+?(?:while\s+[^.;]+?simmer[^.;]*)?)(?=[.;]|$)/i;
      const findPrepIndex = (clauseText: string) => {
        const genericPrepWords = new Set([
          "chop",
          "chops",
          "chopping",
          "dice",
          "dices",
          "dicing",
          "mince",
          "minces",
          "mincing",
          "grate",
          "grates",
          "grating",
          "slice",
          "slices",
          "slicing",
          "peel",
          "peeled",
          "finely",
          "thinly",
          "mixing",
          "bowl",
          "speed",
          "secs",
          "seconds",
          "mins",
          "minutes",
          "reserved",
          "remaining",
        ]);
        const clauseWords = clauseText
          .toLowerCase()
          .replace(/^meanwhile,?\s*/i, "")
          .split(/[^a-z]+/)
          .filter((word) => word.length >= 4 && !genericPrepWords.has(word));
        return steps.findIndex(
          (candidate, candidateIndex) =>
            candidateIndex < index &&
            candidate.reordered === true &&
            candidate.text &&
            clauseWords.some((word) => candidate.text!.toLowerCase().includes(word))
        );
      };
      const appendToPrep = (prepIndex: number, clauseText: string) => {
        const cleaned = clauseText
          .trim()
          .replace(/^[.;]\s*/, "")
          .replace(/^meanwhile,?\s*/i, "")
          .replace(/\s+while\s+[^.;]*simmer[^.;]*/i, "")
          .replace(/[.]?$/, ".");
        const prepText = steps[prepIndex]!.text ?? "";
        const clauseWords = (cleaned.toLowerCase().match(/[a-z]+/g) ?? []).filter(
          (word) =>
            word.length >= 3 &&
            !["and", "then", "the", "with", "while", "into", "from", "for"].includes(word)
        );
        const prepLower = prepText.toLowerCase();
        const allPresent = clauseWords.every((word) => prepLower.includes(word));
        if (allPresent) return true;
        steps[prepIndex] = addInfoFlag(
          {
            ...steps[prepIndex]!,
            text: `${prepText.replace(/[.;]?\s*$/, "")}. ${cleaned}`,
          },
          "Moved dry-prep wording from an occupied bowl step into the earlier set-aside prep step."
        );
        return true;
      };
      const match = clause.exec(text);
      if (match) {
        const boundary = match[1] ?? "";
        const clauseText = (match[2] ?? "").trim();
        const prepIndex = findPrepIndex(clauseText);
        if (prepIndex >= 0) {
          const prefix = text.slice(0, match.index).trimEnd();
          const suffixRaw = text.slice(match.index + match[0].length).replace(/^\s+/, "");
          let remaining: string;
          if (prefix) {
            const delimiter = /^[.;]$/.test(boundary.trim()) ? boundary.trim() : ".";
            const period = /[.!?]$/.test(prefix) ? "" : delimiter;
            const tail = suffixRaw.replace(/^[.;]\s*/, "").trim();
            remaining = tail ? `${prefix}${period} ${tail}` : `${prefix}${period}`;
          } else {
            remaining = suffixRaw.replace(/^[.;]\s*/, "").trim();
          }
          if (
            remaining &&
            remaining !== text.trim() &&
            !isDanglingStepText(remaining) &&
            appendToPrep(prepIndex, clauseText)
          ) {
            steps[index] = addInfoFlag(
              { ...step, text: remaining },
              "Removed occupied-bowl dry prep wording; kept the prep instruction on the set-aside prep step."
            );
          }
        }
      }
      const current = steps[index]!;
      if (current.subSteps?.length) {
        const keptSubs: ThermomixSubStepSetting[] = [];
        let movedSub = false;
        for (const sub of current.subSteps) {
          const subText = sub.text ?? "";
          if (
            /\b(?:chop|grate|mince|grind|mill|crush|pulveri[sz]e)\b/i.test(subText) &&
            !/\b(?:blend|blitz|pur[eé]e|emulsif|knead|whisk|mix)\b/i.test(subText)
          ) {
            const prepIndex = findPrepIndex(subText);
            if (prepIndex >= 0) {
              appendToPrep(prepIndex, subText);
              movedSub = true;
              continue;
            }
          }
          keptSubs.push(sub);
        }
        if (movedSub) {
          const updated: ThermomixStepSetting = { ...current };
          if (keptSubs.length) updated.subSteps = keptSubs;
          else delete updated.subSteps;
          steps[index] = addInfoFlag(
            updated,
            "Removed occupied-bowl dry prep sub-step; kept the prep instruction on the set-aside prep step."
          );
        }
      }
    }
  }
  const sameBowl = repairSameBowlSetAside(recipe, steps);
  steps = sameBowl.steps;
  steps = splitDeferredAromaticPrepSteps(recipe, steps);
  steps = steps.map((step) => {
    if (!step.text) return step;
    const prepLike =
      step.reordered === true || /\bset\s+(?:them\s+|it\s+)?aside\b/i.test(step.text);
    if (!prepLike || !(/\bmeanwhile\b/i.test(step.text) || /\bstalks\s+florets\b/i.test(step.text)))
      return step;
    const tidied = tidyStartPrepText(step.text);
    return tidied === step.text ? step : { ...step, text: tidied };
  });
  steps = steps.map((step) => {
    const text = step.text ?? "";
    if (!/\bthen\s+immediately\s*[.!?]?\s*$/i.test(text)) return step;
    const fixed = text.replace(
      /\bthen\s+immediately\s*([.!?])?\s*$/i,
      (_m, end: string | undefined) => `then remove it from the bowl immediately${end ?? "."}`
    );
    return fixed === text ? step : { ...step, text: fixed };
  });
  steps = restoreManualPrepSteps(recipe, steps);
  steps = trimMachineCuttingFromManualSteps(recipe, steps);
  const native = repairThermomixNativeText(recipe, model, steps);
  steps = native.steps.map((step) => {
    const text = step.text ?? "";
    const cleaned = text.replace(/\b(\d+\s*min\s+(\d+)\s*sec)\s+\2\s*sec\b/gi, "$1");
    return cleaned === text ? step : { ...step, text: cleaned };
  });
  steps = steps.map((step) => carryBlendSettingsIntoText(step));
  steps = mergeContinuedBlendSteps(steps);
  // Keep the source rest range (e.g. 40–50 min) on rests between stretch-and-fold sets.
  steps = steps.map((step) => {
    const text = step.text ?? "";
    if (!/^Rest the dough in the bowl with the lid on for /i.test(text)) return step;
    const indexes = thermomixSourceStepIndexes(step);
    const sourceText = indexes.map((i) => recipe.steps[i] ?? "").join(" ");
    const rest = foldRestBetween(sourceText);
    if (!rest || !rest.label.includes("–")) return step;
    const tag = /\s*\(rest \d+ of \d+\)\.?$/i.exec(text)?.[0]?.replace(/\.$/, "") ?? "";
    const fixed = `Rest the dough in the bowl with the lid on for ${rest.label}${tag}.`;
    return fixed === text ? step : { ...step, text: fixed };
  });
  const nativeIssues = native.issues;
  // Apply safe physical repairs (reverse, serving manual, cleaning note, dough blade reminder).
  const issuesBefore = auditPhysicalPlausibility(recipe, model, steps, options.accessories);
  steps = steps.map((step) => {
    const text = step.text ?? "";
    const tech = String(step.techniqueId ?? "");
    let next = step;
    if (tech === "risotto" && next.reverse !== true) {
      next = addInfoFlag(
        { ...next, reverse: true },
        "Set reverse for risotto to keep the rice intact."
      );
    }
    if (
      tech === "simmer" &&
      next.reverse !== true &&
      /\b(?:risotto|stew|curry|chunks?|chunky|tender\s+pieces)\b/i.test(text)
    ) {
      next = addInfoFlag({ ...next, reverse: true }, "Set reverse for delicate cooked pieces.");
    }
    if (tech !== "manual_offmachine" && next.techniqueId !== null && isServingStepText(text)) {
      next = addInfoFlag(
        {
          ...next,
          techniqueId: "manual_offmachine",
          timeSec: undefined,
          temperature: undefined,
          speed: undefined,
          reverse: undefined,
          mode: undefined,
          accessory: undefined,
        },
        "Serving/garnish step kept as a by-hand step without machine settings."
      );
    }
    return next;
  });
  // Cleaning note between savoury and sweet stages.
  steps = steps.map((step, index) => {
    if (index === 0) return step;
    const prev = steps[index - 1]!;
    const prevSavoury =
      /\b(?:garlic|onion|cheese|stock|broth|savoury|savory|curry|chilli|chili|herb|olive|oil|meat|chicken|fish|bacon)\b/i.test(
        prev.text ?? ""
      ) && /(?:saute|simmer|cook|blend|mix_combine|bechamel)/.test(String(prev.techniqueId ?? ""));
    const sweetDry = ["mill_grind", "whip_egg_whites", "whip_cream", "mix_batter"].includes(
      String(step.techniqueId ?? "")
    );
    if (prevSavoury && sweetDry && !step.cleaningNote) {
      return addInfoFlag(
        { ...step, cleaningNote: "Rinse and dry the bowl thoroughly before this step." },
        "Added a rinse-and-dry bowl reminder before a sweet/dry stage."
      );
    }
    return step;
  });
  // Dough blade swap-back reminder on the first machine step after dough-blade steps.
  if (options.accessories?.dough_blade) {
    for (let i = 0; i < steps.length - 1; i += 1) {
      if (steps[i]!.accessory !== "dough_blade") continue;
      const next = steps[i + 1]!;
      const closedBowlRest =
        /^Rest the dough in the bowl with the lid on/i.test(next.text ?? "") ||
        (steps[i]!.accessory === "dough_blade" &&
          /stretch[\s-]*(?:and|&)[\s-]*fold\s+set|coil[\s-]*fold\s+set/i.test(
            steps[i]!.text ?? ""
          ) &&
          next.techniqueId === "ferment");
      if (
        next.techniqueId !== null &&
        next.techniqueId !== "manual_offmachine" &&
        next.accessory !== "dough_blade" &&
        !closedBowlRest &&
        !/swap back|mixing knife/i.test(`${next.note ?? ""} ${next.cleaningNote ?? ""}`)
      ) {
        steps[i + 1] = {
          ...next,
          cleaningNote: [
            next.cleaningNote,
            "Swap the dough blade back to the mixing knife before this step.",
          ]
            .filter(Boolean)
            .join(" "),
        };
      }
    }
  }
  // WAN-43: keep the dough blade fitted across closed-bowl rises and rests until a step needs the mixing knife or the dough leaves the bowl.
  if (accessoriesForModel(options.accessories, model).dough_blade) {
    const swapPhrase = /\s*Swap the dough blade back to the mixing knife before this step\.?/gi;
    const swapAfterwards = /\s*(?:and )?swap back to the mixing knife afterwards\.?/gi;
    const staysInClosedBowl = (step: ThermomixStepSetting) => {
      if (step.accessory === "dough_blade") return true;
      const text = `${step.text ?? ""} ${step.note ?? ""}`;
      if (
        /\b(?:transfer|remove|tip|turn out|shape|dimple|bake|dish|tin|tray|bench|work surface)\b/i.test(
          step.text ?? ""
        )
      )
        return false;
      if (step.techniqueId === "ferment" || step.mode === "fermentation") return true;
      if (/^Rest the dough in the bowl with the lid on/i.test(step.text ?? "")) return true;
      if (
        (step.techniqueId === "manual_offmachine" || step.techniqueId === null) &&
        /\b(?:rise|rising|prove|proving|proof|rest)\b/i.test(text) &&
        /\b(?:bowl|closed)\b/i.test(text)
      ) {
        return true;
      }
      return false;
    };
    const bladeIdx = steps
      .map((step, index) => (step.accessory === "dough_blade" ? index : -1))
      .filter((index) => index >= 0);
    if (bladeIdx.length) {
      const first = bladeIdx[0]!;
      const last = bladeIdx[bladeIdx.length - 1]!;
      let end = last;
      while (end + 1 < steps.length && staysInClosedBowl(steps[end + 1]!)) end += 1;
      const strip = (value: string | undefined, re: RegExp) => {
        if (!value) return value;
        const next = value
          .replace(re, "")
          .replace(/\s{2,}/g, " ")
          .trim();
        return next || undefined;
      };
      for (let i = first; i <= end; i += 1) {
        const step = steps[i]!;
        const cleaningNote = strip(step.cleaningNote, swapPhrase);
        const continuesBlade = bladeIdx.some((index) => index > i);
        const note = continuesBlade ? strip(step.note, swapAfterwards) : step.note;
        if (cleaningNote !== step.cleaningNote || note !== step.note) {
          const updated = { ...step };
          if (cleaningNote) updated.cleaningNote = cleaningNote;
          else delete updated.cleaningNote;
          if (note) updated.note = note;
          else delete updated.note;
          steps[i] = updated;
        }
      }
      const laterBlade = bladeIdx.some((index) => index > first);
      if (laterBlade) {
        for (let i = first; i < last; i += 1) {
          if (steps[i]!.accessory !== "dough_blade") continue;
          const note = steps[i]!.note;
          if (note && /swap back to the mixing knife afterwards/i.test(note)) {
            const cleaned = strip(note, swapAfterwards);
            const updated = { ...steps[i]! };
            if (cleaned) updated.note = cleaned;
            else delete updated.note;
            steps[i] = updated;
          }
        }
      }
      const after = steps[end + 1];
      if (
        after &&
        bladeIdx.some((index) => index <= end) &&
        !/swap the dough blade back/i.test(`${after.note ?? ""} ${after.cleaningNote ?? ""}`)
      ) {
        // Only add the single swap-back when the blade was used in a stretch-and-fold sequence
        // or an earlier blade step was followed by a closed-bowl rise before more blade use.
        const foldSequence = steps.some((step) =>
          /(?:stretch[\s-]*(?:and|&)[\s-]*fold|coil[\s-]*fold)\s+set/i.test(step.text ?? "")
        );
        if (foldSequence) {
          steps[end + 1] = {
            ...after,
            cleaningNote: [
              after.cleaningNote,
              "Swap the dough blade back to the mixing knife before this step.",
            ]
              .filter(Boolean)
              .join(" "),
          };
        }
      }
    }
  }
  steps = steps.map((step) => {
    const dedupe = (value: string | undefined) => {
      if (!value) return value;
      const parts = value.match(/[^.!?]+[.!?]+|[^.!?]+$/g);
      if (!parts) return value;
      const seen = new Set<string>();
      const kept: string[] = [];
      for (const part of parts) {
        const key = part.replace(/\s+/g, " ").trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        kept.push(part.trim());
      }
      return kept.join(" ");
    };
    const note = dedupe(step.note);
    const cleaningNote = dedupe(step.cleaningNote);
    if (note === step.note && cleaningNote === step.cleaningNote) return step;
    const next = { ...step };
    if (note !== undefined) next.note = note;
    if (cleaningNote !== undefined) next.cleaningNote = cleaningNote;
    return next;
  });
  steps = repairDoughFermentationOutside(recipe, steps);
  steps = restoreTruncatedStepText(recipe, steps);
  const issues = auditPhysicalPlausibility(recipe, model, steps, options.accessories);
  for (const issue of usage.issues) {
    if (!issues.some((item) => item.code === issue.code && item.message === issue.message)) {
      issues.push(issue);
    }
  }
  for (const flag of accessoryResult.flags) {
    if (!issues.some((issue) => issue.code === flag.code && issue.message === flag.message)) {
      issues.push({ code: "accessory_note", severity: flag.severity, message: flag.message });
    }
  }
  return { steps, issues: issues.length ? issues : issuesBefore, nativeIssues };
}

export function physicalAuditFlags(issues: PhysicalIssue[]): ThermomixFlag[] {
  return issues.map((issue) => ({
    code: issue.code,
    severity: issue.severity,
    message: issue.message,
  }));
}
