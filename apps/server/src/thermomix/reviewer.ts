import { isDeepStrictEqual } from "node:util";
import type {
  MeasurementPrefs,
  ThermomixAccessoriesOwned,
  ThermomixFlag,
  ThermomixModel,
  ThermomixReviewerChange,
  ThermomixReviewerField,
  ThermomixReviewerOutcome,
  ThermomixReviewerSettings,
  ThermomixReviewerSnapshot,
  ThermomixStepSetting,
  ThermomixSubStepSetting,
} from "@ladlelink/types";
import { thermomixSourceStepIndexes } from "@ladlelink/types";
import { callAi, jsonFallbackKey, type AiFetch } from "./ai/index.js";
import { stepInspectionText, stepSourceTexts } from "./ingredients.js";
import {
  parseTechniqueSetting,
  parseThermomixSubStepsInput,
  validateThermomixSteps,
} from "./validate.js";
import { parseAiJson } from "./json.js";
import { resolveTechnique, techniqueSettingsFor, type TechniqueLibrary } from "./library.js";
import { getProfile, profileVersion } from "./profiles.js";
import {
  accessoryContextForPrompt,
  formatRecipeForPrompt,
  modelLimitsRulesForPrompt,
  techniqueListForPrompt,
  type ConversionPromptRecipe,
} from "./prompt.js";
import { stepMentionsTime, textMentionsTimeNear, timesInStepSeconds } from "./time.js";

export const REVIEWER_PROMPT_VERSION = "2027-01-02.1";

export const REVIEW_CORRECTIONS_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["corrections"],
  properties: {
    corrections: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "stepIndex",
          "techniqueId",
          "timeSec",
          "temperature",
          "speed",
          "reverse",
          "mode",
          "accessory",
          "subSteps",
          "note",
          "varomaSuggestion",
          "cleaningNote",
          "reason",
        ],
        properties: {
          stepIndex: { type: "integer", minimum: 0 },
          techniqueId: { type: ["string", "null"] },
          timeSec: { type: ["integer", "null"], minimum: 0 },
          temperature: { type: ["number", "string", "null"], minimum: 0 },
          speed: { type: ["string", "null"] },
          reverse: { type: ["boolean", "null"] },
          mode: { type: ["string", "null"] },
          accessory: { type: ["string", "null"] },
          note: { type: ["string", "null"] },
          varomaSuggestion: { type: ["string", "null"] },
          cleaningNote: { type: ["string", "null"] },
          subSteps: {
            type: ["array", "null"],
            items: {
              type: "object",
              additionalProperties: false,
              required: ["techniqueId", "text", "timeSec", "note"],
              properties: {
                techniqueId: { type: "string" },
                text: { type: "string" },
                timeSec: { type: ["integer", "null"], minimum: 0 },
                note: { type: "string" },
              },
            },
          },
          reason: { type: "string" },
        },
      },
    },
  },
};

export interface ReviewerProposal {
  stepIndex: number;
  fields: ThermomixReviewerSnapshot;
  reason: string;
}

interface ReviewerPrompt {
  system: string;
  user: string;
}

function techniqueDefaultsSummary(
  model: ThermomixModel,
  library: TechniqueLibrary | undefined
): string {
  return techniqueListForPrompt(model, library)
    .map((technique) => {
      const settings = (technique.settings ?? {}) as Record<string, unknown>;
      const parts = [
        settings.timeSec !== undefined ? `time ${settings.timeSec} s` : null,
        settings.temperature !== undefined ? `temperature ${settings.temperature}` : null,
        settings.speed !== undefined ? `speed ${settings.speed}` : null,
        settings.reverse !== undefined ? `reverse ${settings.reverse ? "on" : "off"}` : null,
        settings.mode !== undefined ? `mode ${settings.mode}` : null,
        settings.accessory !== undefined ? `accessory ${settings.accessory}` : null,
      ].filter(Boolean);
      return `- ${technique.label} (${technique.id}): ${parts.length ? parts.join(", ") : "no default settings"}`;
    })
    .join("\n");
}

export function buildReviewerPrompt(
  recipe: ConversionPromptRecipe,
  model: ThermomixModel,
  steps: ThermomixStepSetting[],
  library?: TechniqueLibrary,
  measurementPrefs?: Partial<MeasurementPrefs> | null,
  accessories?: ThermomixAccessoriesOwned
): ReviewerPrompt {
  const profile = getProfile(model);
  const modelLimits = [
    `Manual temperature ${profile.temperature.minC.value}–${profile.temperature.maxManualC.value} °C`,
    `Varoma ${profile.temperature.varomaSetting?.value ? "available" : "not available"}`,
    `speed 0.5–${profile.speeds.max.value}`,
    `bowl capacity ${profile.bowlCapacityL.value} L`,
    `modes: ${Array.isArray(profile.modes?.value) ? profile.modes.value.join(", ") : "none"}`,
  ].join("; ");

  const system = [
    "You review a Thermomix conversion draft made by another model for the selected Thermomix model only.",
    "The draft steps are a converted Cookidoo-style sequence numbered stepIndex 0..M-1 in cook order. They may differ from the recipe's step count: a prep-only step may have been moved to the start (reordered: true) or two or more consecutive recipe steps may have been combined into one converted step (sourceStepIndexes with 2+ indexes). Use each step's converted text and its mapped original steps (originalSteps) to understand it, and correct the same stepIndex in the converted sequence. Never drop, reorder, split or merge converted steps, and never change text, sourceStepIndexes or reordered: they are fixed structure; only correct techniqueId, timeSec, temperature, speed, reverse, mode, accessory, note or subSteps.",
    "Check technique choice, food safety, temperatures, speeds, times, modes and accessories against the model profile and technique library defaults.",
    "Also check the advice fields on each draft step. varomaSuggestion: when a separate steaming/boiling/warming component (vegetables, fish, dumplings, rice, chicken) can safely steam in the Varoma on top or in the simmering basket while the bowl cooks at 100 °C or above (or Varoma/steaming) with bowl capacity to spare, give one concise suggestion; clear it for high-speed blending, kneading or when the bowl is over capacity. cleaningNote: emit 'Rinse and dry the bowl thoroughly before this step' when wet, savoury, oily, herb, onion or garlic residue precedes dry grinding, milling sugar or spices, whipping egg whites or cream, or a sweet batter; emit 'No need to clean the bowl' for a continuing savoury base (soup, stew, curry or sauce); keep it concise and never on manual or oven steps. Return null for fields you do not want to change.",
    "Never output text that moves a post-cooking processing step (such as grinding roasted nuts) before the step that roasts, bakes, boils, steams, fries or browns the same ingredient.",
    "The selected model's real limits and the technique library defaults are authoritative. Sauté, browning and caramelising run at 120 °C on TM7 (the manual maximum), not 100 °C. Reverse is the normal default for sauté, simmer and brown_meat; keep reverse on. Do not lower a default temperature without the recipe explicitly asking for gentle heat, and do not change time by more than about half unless the recipe text states a different time.",
    "Only suggest corrections you are confident about. Never invent ingredients or amounts. Equipment named in the recipe (saucepan, pot, pan, electric mixer, blender, food processor, stick blender, bread machine, oven for steaming) does not make a step manual; convert the action to the Thermomix equivalent instead.",
    "Focus on steps the draft left manual_offmachine or null that the Thermomix can actually do: mayonnaise, hollandaise, custard, melting chocolate, blending soup, risotto and whipping egg whites. Also add missing heat for flour/roux and caramel or condensed-milk steps, and add missing sub-steps such as blending a soup after simmering. Do not undo correct draft conversions; if a step is already converted correctly, leave it alone.",
    "Never move a step with a cooking technique to manual_offmachine or null unless the recipe step is clearly off-machine (oven baking or roasting, grill, deep-fry, microwave, chilling, serving). Frying, sautéing, simmering, cooking, heating or reheating in a pan or saucepan are cooking steps and must not become manual_offmachine on that basis. Do not shorten or lengthen a time the recipe text states away from that stated time, beyond small rounding. Never raise a step containing cream, milk, cheese, custard, egg or sauce above 100 °C, and never switch a cream or sauce simmer to reduce, Varoma or 120 °C; keep cream and dairy sauces at or below 100 °C (about 90–95 °C where possible).",
    "Do not erase a correct draft conversion, and do not add spurious mix_combine sub-steps to simmering or heating steps that only add ingredients or keep cooking.",
    "You may also correct note or accessory when needed. Return corrections only for steps that need a change. For each correction give stepIndex, a short reason, and any of techniqueId, timeSec, temperature, speed, reverse, mode, accessory, note or subSteps to change; set fields you do not want to change to null.",
    "techniqueId must be a technique id or common name from the library. Respect model limits such as the manual temperature maximum, butterfly limits, hot-food speed caps, time caps and mode availability.",
    "Program techniques: when the recipe or the model rules call for a built-in program, use its technique: browning_mode (TM7 Browning mode above 120 °C; say Intense or Gentle in the note), thicken_mode (Thicken mode for egg or starch sauces), rice_cooker (Rice Cooker mode), open_cooking (TM7 Open Cooking, lid off), sous_vide (Sous-vide mode), warm_up_mode (Warm Up mode to reheat cooked food), kettle (Kettle mode, water only) and egg_boiler (Egg Boiler mode). Use them only when that program is available on the selected model and the step really uses it; ordinary simmering, sauce cooking, reheating milk or boiling eggs in the basket stay with their usual techniques. Turbo is a speed (pulse_chop), never a mode.",
    "Model limits and modes (manual-backed; authoritative):",
    ...modelLimitsRulesForPrompt(model).map((rule) => `- ${rule}`),
    "Never remove sub-steps; only replace them by returning a complete, explicit subSteps list, and keep every draft sub-step unless you explicitly replace the whole list. Never assign a cooking technique to oven-baking, grilling, deep-frying, microwave, chilling or serving steps; leave those as manual_offmachine. Do not replace a heating or cooking step with a cold blending technique unless the step says to blend or purée.",
    "A technique_suggestion flag on a draft step is only a hint, not evidence that the step should be converted; ignore it when the step is hands-on, informational or off-machine.",
    "Never change a manual_offmachine step to a machine technique when the step is hands-on or off-machine: greasing, lining or brushing pans or bowls, assembling, layering, topping, spreading or smearing in a dish, shaping, pouring over or onto for serving, transferring, plating, serving, storing, informational or reference steps (see, day before, make ahead, pictured), keeping warm, oven/bake/roast/grill/microwave/chill, or tempering spices (tadka) in a separate small pan. Only convert a manual step when its text describes an action the Thermomix does (mixing, chopping, blending, whisking, kneading, heating, simmering, melting, steaming or emulsifying) and it is not hands-on.",
    "Do not replace a correct specific draft technique (for example chop_fine or blend_smooth) with a vaguer one such as mix_combine unless the step text clearly calls for plain mixing or combining.",
    "Never change a time the recipe states, and never copy a time from another step; when the recipe gives no time, do not change timeSec at all beyond rounding the same value.",
    "Never turn whisking egg yolks and sugar into whipping egg whites or cream; egg yolks, lemon and salt placed together before any oil is added are mix_combine, not emulsify. Use emulsify when oil is added while whisking or blending, or when warm milk is poured slowly into eggs while whisking (keep it as emulsify, not mix_combine). Keep the butter-into-yolks hollandaise pour as hollandaise at 80 °C with the butterfly, and the yolk-and-seasoning blitz as mix_combine.",
    "Never change a hands-on dusting, serving, seasoning to taste, adjusting salt and pepper to taste, doneness/tasting check, ladling, sprinkling, garnishing, shaping, chilling, oven, grill or deep-frying step into a machine technique; these stay manual_offmachine even if the draft labelled them mix_combine.",
    "Blend mode (blend_smooth on TM6/TM7) uses speed 8–10 or the Blend mode default (speed 8), never speed 2. The TM7 soup speed ≤ 2 rule applies to manual simmer cooking, not Blend mode. Never turn a mix_combine/mix_batter time into a waiting or resting time such as 10 minutes.",
    "Never turn onion or aromatic softening steps into simmer; keep sauté/softening at 120 °C with reverse and speed 1. Never turn stovetop rice cooked in a saucepan or pot into manual_offmachine; keep cook_rice_basket with the stated time. Never change keep-warm, rest, storage or serving steps into mash or another cooking technique.",
    "Never assign a technique id that is not in the technique library. Thickening a flour, milk or cheese sauce is bechamel_white_sauce (about 6–8 min, 90 °C, speed 4), custard or egg-thickened sauce is custard_egg_sauce, and other thickening is simmer.",
    "Cream stirred in and gently reheated stays about 2–3 minutes at 90 °C, speed 2, reverse unless the recipe states a time; never lengthen it to 5 minutes. A step whose main action is melting chocolate is melt_chocolate (2–3 min, 50 °C, speed 2) even if mixing follows; keep the mixing as sub-steps. Cooking tomatoes until they break down to a paste is sauté at 120 °C with the stated time unless the step says simmer or adds liquid.",
    "Never shorten a time the recipe states to fit the manual cap. A long covered stew or ragu above the cap uses Slow Cook on TM6/TM7 (no speed or reverse); otherwise leave the stated time and flag it.",
    "Do not change a cooking technique to a different cooking technique unless the step text itself supports the proposed technique (for example do not change cook_caramel to custard_egg_sauce or mix to custard). Never lower cook_caramel below 110 °C (TM31 100 °C).",
    "Do not add sub-steps that duplicate the main action of the step, and do not add sub-steps the step text does not call for.",
    "Bread-machine loading and adding steps (liquids, flour, sugar, salt, yeast, making a well in the pan) stay manual_offmachine; never change them to mix_combine. Keep kneading and cycle selection as knead_dough. Proving, rising or resting dough is manual_offmachine outside the Thermomix in a warm spot; Fermentation mode turns the blade and does not work for thick dough, so never change a dough proof to ferment. Fermentation mode is only for liquid ferments such as yoghurt.",
    "Never allow dry prep (chop, grate, mince, grind, mill, crush, short dry pulses) for a later/set-aside ingredient while the bowl is occupied by wet or cooked food. Legitimate in-bowl blending/puréeing, emulsifying, kneading and chopping a salsa/pesto mixture together stay. If proving/rising dough, keep Fermentation mode on TM6/TM7 (37–70 °C, up to 12 h) and the warm-then-rest fallback on TM31/TM5; transfer to a large bowl only when dough volume × 2 exceeds capacity.",
    "Never add note or sub-step wording that sets aside chopped food when the very next bowl step uses it, including when that next bowl step mixes, stirs or combines the prepped food with other ingredients (for example chopped garlic mixed into butter): the chopped food stays in the bowl, do not add 'set aside', 'reserve' or 'transfer to a bowl' wording or a note saying the prep is 'for later use', and keep the ingredient named in the mixing step. For a sauté-style next step, it adds the oil or fat and sautés without re-adding or re-quantifying the food. Set aside only when the bowl is needed for something else first, the food is used later, or it is genuinely reserved for garnish, serving, marinating or cooling.",
    "Keep a genuine garlic set-aside when the recipe adds garlic (or another aromatic) only after the onions have softened: the garlic is chopped first in its own step and set aside, the onions are chopped in a separate step, the onions are sautéed in oil, then the reserved garlic is added and cooked briefly without browning. Do not chop or cook the garlic and onions together in that case, do not remove the set-aside, and keep the garlic named in the later addition step.",
    "Track bowl contents across the converted steps: an ingredient is added or placed exactly once and chopped once; never place or chop the same ingredient again in a later step. A genuinely set-aside or reserved item may be re-added once only as the reserved item (for example 'add the reserved chopped garlic'), never placed again as new. Never allow a step to cook, chop or act on an ingredient that has not been added yet. Adding in batches is legitimate when the fixed text says half, some, remaining or rest of it. If a reviewer_check flag reports a duplicate addition, duplicate chop or an ingredient used before it was added, check whether it is a legitimate reserved re-add or batch; otherwise correct any step settings or subSteps that do not match the action.",
    "Each step's settings must match the action in its fixed text: a chop action needs chop_coarse/chop_fine settings at chop time and speed (speed 5, or speed 7 for garlic or herbs — never speed 1), a sauté keeps sauté settings, and when one fixed step text contains several distinct actions use subSteps with matching technique and settings for each. Never change the fixed text, but correct the technique, subSteps, time, temperature, speed or mode that does not fit the action it describes.",
    "Step text must be Thermomix-native: no pot, pan, saucepan, stovetop, 'remove from heat', blender, stick blender, 'in batches' or vessel transfer (except genuine oven, separate-component pan or serving bowl, or a capacity-required batch split). Text times/temperatures/speeds must match the step settings; hot blending needs gradual speed-increase wording and the measuring cup on. Never use the butterfly for chopping/blending or above speed 4, never use a simmering basket for chopping, keep reverse on for risotto/delicate pieces, and never give serving/garnish steps machine settings.",
    "Use only accessories marked owned in the prompt; where a standard accessory is missing, keep the safe fallback wording instead of reintroducing the missing accessory. When the dough blade is enabled, kneading uses it with a reminder to swap back to the mixing knife; when disabled, never mention the dough blade.",
    "A stated whisking time such as whisking egg yolks and sugar for 2 minutes stays at that stated time (120 s), not a 20 s default; cake or batter mixing, including stand-mixer or electric-mixer batter times, uses about 20 s and never keeps the mixer time, and waiting, resting, standing, set-aside or yeast times are not mixing times.",
    "Flour roux (cook_roux) stays at 100 °C with speed 1–2; never raise it to 120 °C.",
    "For caramelising onions with a stated time range, keep the lower stated time (for example 20 minutes of 20–30 minutes) unless the step explicitly asks for the longer end.",
    "Prep-only placement steps (placing ingredients into a pot with water, or into a tall container for a stick blender) stay manual_offmachine; the next step does the cooking or mixing.",
    "Use notes only if already present; do not restructure the recipe.",
    "Output only JSON matching the required schema. Do not include prose or Markdown.",
  ].join("\n");

  const user = [
    "## Selected model profile (use only this profile)",
    JSON.stringify(
      {
        model,
        profileVersion,
        libraryVersion: library?.libraryVersion ?? "",
        profile,
      },
      null,
      2
    ),
    "",
    `## Model limits (authoritative)\n${modelLimits}`,
    "",
    "## Technique library for this model",
    JSON.stringify(techniqueListForPrompt(model, library), null, 2),
    "",
    "## Technique defaults for this model (authoritative)",
    techniqueDefaultsSummary(model, library),
    "",
    "## Accessories owned (use only owned: true)",
    JSON.stringify(accessoryContextForPrompt(model, accessories), null, 2),
    "",
    "## Original recipe",
    JSON.stringify(formatRecipeForPrompt(recipe, measurementPrefs), null, 2),
    "",
    "## Draft Thermomix conversion (converted step sequence 0..M-1)",
    JSON.stringify(
      steps.map((step) => ({
        stepIndex: step.stepIndex,
        text: step.text ?? "",
        sourceStepIndexes: [...thermomixSourceStepIndexes(step)],
        ...(step.reordered ? { reordered: true } : {}),
        originalSteps: thermomixSourceStepIndexes(step).map((index) => ({
          stepIndex: index,
          text: stepSourceTexts(recipe, { stepIndex: index, sourceStepIndexes: [index] })[0] ?? "",
        })),
        techniqueId: step.techniqueId,
        timeSec: step.timeSec ?? null,
        temperature: step.temperature ?? null,
        speed: step.speed ?? null,
        reverse: step.reverse ?? null,
        mode: step.mode ?? null,
        accessory: step.accessory ?? null,
        note: step.note ?? "",
        varomaSuggestion: step.varomaSuggestion ?? "",
        cleaningNote: step.cleaningNote ?? "",
        subSteps: step.subSteps ?? [],
        flags: step.flags,
      })),
      null,
      2
    ),
    "",
    "## Required JSON schema",
    JSON.stringify(REVIEW_CORRECTIONS_SCHEMA, null, 2),
    "",
    "Return only corrections that improve the draft, or an empty corrections list.",
  ].join("\n");
  return { system, user };
}

const SNAPSHOT_KEYS: ThermomixReviewerField[] = [
  "techniqueId",
  "timeSec",
  "temperature",
  "speed",
  "reverse",
  "mode",
  "accessory",
  "turboPulseSec",
  "ingredientRefs",
  "note",
  "varomaSuggestion",
  "cleaningNote",
  "subSteps",
];

const FULL_SNAPSHOT_KEYS: ThermomixReviewerField[] = [...SNAPSHOT_KEYS, "flags"];

const BARE_TECHNIQUE_KEYS = [
  "timeSec",
  "temperature",
  "speed",
  "reverse",
  "mode",
  "accessory",
  "turboPulseSec",
] as const;

function clonePlain<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function snapshotWithKeys(
  step: ThermomixStepSetting,
  keys: ThermomixReviewerField[]
): ThermomixReviewerSnapshot {
  const snapshot: ThermomixReviewerSnapshot = {};
  for (const key of keys) {
    const value = step[key];
    if (value !== undefined) {
      (snapshot as Record<string, unknown>)[key] =
        key === "subSteps"
          ? (value as ThermomixSubStepSetting[]).map((sub) => ({ ...sub, flags: [] }))
          : key === "flags" || key === "ingredientRefs"
            ? clonePlain(value)
            : value;
    }
  }
  return snapshot;
}

function snapshotOf(step: ThermomixStepSetting): ThermomixReviewerSnapshot {
  return snapshotWithKeys(step, SNAPSHOT_KEYS);
}

function cloneStep(step: ThermomixStepSetting): ThermomixStepSetting {
  return clonePlain(step);
}

/** Converted text and step mapping are fixed structure; reviewer/processing never changes them. */
function preserveStepStructure(
  draft: ThermomixStepSetting,
  step: ThermomixStepSetting
): ThermomixStepSetting {
  const next = { ...step };
  if (draft.text !== undefined) next.text = draft.text;
  else delete next.text;
  if (draft.sourceStepIndexes?.length) next.sourceStepIndexes = [...draft.sourceStepIndexes];
  else delete next.sourceStepIndexes;
  if (draft.reordered) next.reordered = true;
  else delete next.reordered;
  return next;
}

function sameSnapshotValue(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(a, b);
}

function logDropped(stepIndex: number, field: string, why: string): void {
  console.warn(
    `[thermomix-reviewer] dropped ${field} correction for step ${stepIndex + 1}: ${why}`
  );
}

function normaliseProposedTemperature(value: unknown): number | "varoma" | null | "invalid" {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value >= 0 ? value : "invalid";
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return "invalid";
    if (trimmed.toLowerCase() === "varoma") return "varoma";
    const numeric = Number(trimmed);
    return Number.isFinite(numeric) && numeric >= 0 ? numeric : "invalid";
  }
  return "invalid";
}

/** Validate the reviewer's JSON shape and drop invalid individual entries or fields. */
export function validateReviewerOutput(raw: unknown, stepCount: number): ReviewerProposal[] {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("The reviewer reply must be a JSON object.");
  }
  const corrections = (raw as { corrections?: unknown }).corrections;
  if (!Array.isArray(corrections)) {
    throw new Error("The reviewer reply must include a corrections list.");
  }
  const proposals: ReviewerProposal[] = [];
  const seenStepIndexes = new Set<number>();
  for (const item of corrections) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      console.warn("[thermomix-reviewer] dropped a malformed correction entry.");
      continue;
    }
    const rawItem = item as Record<string, unknown>;
    if (
      !Number.isInteger(rawItem.stepIndex) ||
      (rawItem.stepIndex as number) < 0 ||
      (rawItem.stepIndex as number) >= stepCount
    ) {
      console.warn("[thermomix-reviewer] dropped a correction with an invalid stepIndex.");
      continue;
    }
    const stepIndex = rawItem.stepIndex as number;
    if (seenStepIndexes.has(stepIndex)) {
      logDropped(stepIndex, "entry", "duplicate correction for this step");
      continue;
    }
    if (typeof rawItem.reason !== "string") {
      logDropped(stepIndex, "entry", "missing reason");
      continue;
    }
    const reason = rawItem.reason.trim().slice(0, 300) || "Reviewer correction";
    const fields: ThermomixReviewerSnapshot = {};
    let fieldCount = 0;
    if (rawItem.techniqueId !== null && rawItem.techniqueId !== undefined) {
      if (typeof rawItem.techniqueId === "string" && rawItem.techniqueId.trim()) {
        fields.techniqueId = rawItem.techniqueId.trim();
        fieldCount += 1;
      } else {
        logDropped(stepIndex, "techniqueId", "not text");
      }
    }
    if (rawItem.timeSec !== null && rawItem.timeSec !== undefined) {
      if (
        typeof rawItem.timeSec === "number" &&
        Number.isInteger(rawItem.timeSec) &&
        rawItem.timeSec >= 0
      ) {
        fields.timeSec = rawItem.timeSec;
        fieldCount += 1;
      } else {
        logDropped(stepIndex, "timeSec", "not whole seconds");
      }
    }
    if (rawItem.temperature !== null && rawItem.temperature !== undefined) {
      const temperature = normaliseProposedTemperature(rawItem.temperature);
      if (temperature === "invalid") {
        logDropped(stepIndex, "temperature", "not a temperature");
      } else if (temperature !== null) {
        fields.temperature = temperature;
        fieldCount += 1;
      }
    }
    if (rawItem.speed !== null && rawItem.speed !== undefined) {
      const speed =
        typeof rawItem.speed === "number" && Number.isFinite(rawItem.speed)
          ? String(rawItem.speed)
          : typeof rawItem.speed === "string" && rawItem.speed.trim()
            ? rawItem.speed.trim()
            : null;
      if (speed === null) logDropped(stepIndex, "speed", "not a speed");
      else {
        fields.speed = speed;
        fieldCount += 1;
      }
    }
    if (rawItem.reverse !== null && rawItem.reverse !== undefined) {
      if (typeof rawItem.reverse === "boolean") {
        fields.reverse = rawItem.reverse;
        fieldCount += 1;
      } else {
        logDropped(stepIndex, "reverse", "not true or false");
      }
    }
    if (rawItem.mode !== null && rawItem.mode !== undefined) {
      if (typeof rawItem.mode === "string" && rawItem.mode.trim()) {
        fields.mode = rawItem.mode.trim();
        fieldCount += 1;
      } else {
        logDropped(stepIndex, "mode", "not text");
      }
    }
    if (rawItem.accessory !== null && rawItem.accessory !== undefined) {
      if (typeof rawItem.accessory === "string") {
        fields.accessory = rawItem.accessory.trim();
        fieldCount += 1;
      } else {
        logDropped(stepIndex, "accessory", "not text");
      }
    }
    if (rawItem.note !== null && rawItem.note !== undefined) {
      if (typeof rawItem.note === "string") {
        fields.note = rawItem.note.trim();
        fieldCount += 1;
      } else {
        logDropped(stepIndex, "note", "not text");
      }
    }
    for (const key of ["varomaSuggestion", "cleaningNote"] as const) {
      if (rawItem[key] !== null && rawItem[key] !== undefined) {
        if (typeof rawItem[key] === "string") {
          fields[key] = rawItem[key].trim().slice(0, 300);
          fieldCount += 1;
        } else {
          logDropped(stepIndex, key, "not text");
        }
      }
    }
    if (rawItem.subSteps !== null && rawItem.subSteps !== undefined) {
      const parsed = parseThermomixSubStepsInput(rawItem.subSteps);
      if (!parsed.ok) {
        logDropped(stepIndex, "subSteps", "malformed sub-steps");
      } else if (parsed.subSteps.length === 0) {
        logDropped(stepIndex, "subSteps", "empty replacement would remove sub-steps");
      } else {
        fields.subSteps = parsed.subSteps.map((sub) => ({
          techniqueId: sub.techniqueId ?? "",
          ...(sub.timeSec !== undefined ? { timeSec: sub.timeSec } : {}),
          ...(sub.temperature !== undefined ? { temperature: sub.temperature } : {}),
          ...(sub.speed !== undefined ? { speed: sub.speed } : {}),
          ...(sub.reverse !== undefined ? { reverse: sub.reverse } : {}),
          ...(sub.mode !== undefined ? { mode: sub.mode } : {}),
          ...(sub.accessory !== undefined ? { accessory: sub.accessory } : {}),
          ...(sub.turboPulseSec !== undefined ? { turboPulseSec: sub.turboPulseSec } : {}),
          ...(sub.text !== undefined ? { text: sub.text } : {}),
          ...(sub.note !== undefined ? { note: sub.note } : {}),
          flags: [],
        }));
        fieldCount += 1;
      }
    }
    if (fieldCount === 0) continue;
    seenStepIndexes.add(stepIndex);
    proposals.push({ stepIndex, fields, reason });
  }
  return proposals;
}

function failureSignatures(flags: ThermomixFlag[]): Set<string> {
  return new Set(
    flags.filter((flag) => flag.severity !== "info").map((flag) => `${flag.code}|${flag.message}`)
  );
}

function validateCandidate(
  model: ThermomixModel,
  step: ThermomixStepSetting,
  library?: TechniqueLibrary
): { setting: ThermomixStepSetting; flags: ThermomixFlag[] } {
  const result = validateThermomixSteps(model, [step], library);
  return { setting: result.steps[0]!, flags: result.flags };
}

function hasNewIssue(
  model: ThermomixModel,
  before: ThermomixStepSetting,
  candidate: ThermomixStepSetting,
  library?: TechniqueLibrary
): boolean {
  const base = failureSignatures(validateCandidate(model, before, library).flags);
  const next = validateCandidate(model, candidate, library).flags;
  return next.some((flag) => flag.severity !== "info" && !base.has(`${flag.code}|${flag.message}`));
}

function withTechniqueDefaults(
  current: ThermomixStepSetting,
  techniqueId: string,
  model: ThermomixModel,
  library: TechniqueLibrary | undefined,
  recipeStepText: string
): ThermomixStepSetting {
  const defaults = techniqueSettingsFor(techniqueId, model, library) ?? {};
  const next: ThermomixStepSetting = { ...current, techniqueId };
  for (const key of BARE_TECHNIQUE_KEYS) {
    delete (next as unknown as Record<string, unknown>)[key];
  }
  for (const key of BARE_TECHNIQUE_KEYS) {
    const value = defaults[key];
    if (value !== undefined) {
      (next as unknown as Record<string, unknown>)[key] = value;
    }
  }
  const statedTimes = timesInStepSeconds(recipeStepText);
  if (stepMentionsTime(recipeStepText) && statedTimes.length > 0) {
    const currentMatchesStated =
      current.timeSec !== undefined &&
      current.timeSec > 0 &&
      statedTimes.some(
        (value) => Math.abs(value - current.timeSec!) <= Math.max(5, current.timeSec! * 0.03)
      );
    next.timeSec = currentMatchesStated ? current.timeSec! : statedTimes[statedTimes.length - 1]!;
  }
  return next;
}

const GENTLE_HEAT =
  /\b(?:gentle|gently|low\s+heat|medium[\s-]*low|low[\s-]*to[\s-]*medium|low[\s-]*medium|very\s+low|simmer(?:ing)?|sweat(?:ing)?|warm)\b/i;
const OFF_MACHINE_STEP =
  /\b(?:preheat(?:\s+the)?\s+oven|oven|bake|baking|baked|roast|roasting|roasted|grill|grilling|grilled|broil|broiling|broiled|deep[\s-]?fr(?:y|ies|ying|ied)|microwave|microwaving|microwaved|chill(?:ing|ed)?|refrigerat(?:e|ing|ed)|freez(?:e|ing|er)|serv(?:e|ing)|plating|plate\s+up|dust(?:ed|ing)?\s+(?:in|with)\s+flour|shake\s+off\s+(?:any\s+)?excess|ladle(?:d|s|ing)?|season\s+to\s+taste|adjust\s+(?:the\s+)?(?:salt(?:\s+and\s+pepper)?|pepper|seasoning)\b[^.]{0,30}\bto\s+taste|add\s+sugar\s+if\s+required|garnish(?:ed|ing)?|top\s+(?:with|the)\b)\b/i;
const HEATING_STEP =
  /\b(?:heat(?:ing)?|reheat(?:ing)?|cook(?:ing)?|simmer(?:ing)?|boil(?:ing)?|saut[eé](?:ing)?|fry|frying|fried|brown(?:ing)?|melt(?:ing)?|warm(?:ing)?|reduce|saucepan|frying\s+pan|casserole|stockpot|pot)\b/i;
const BLEND_OR_MIX_TEXT =
  /\b(?:blend|blitz|pur[eé]e|process|liquidis[e]?|liquidiz[e]?|smooth|combine|mix|stir|whisk|chop|pulse|beat)\b/i;
const COLD_TECHNIQUES = new Set([
  "blend_smooth",
  "puree",
  "mix_batter",
  "mix_combine",
  "chop_coarse",
  "chop_fine",
  "pulse_chop",
  "grate",
  "mill_grind",
  "emulsify",
  "whip_cream",
  "whip_egg_whites",
]);
const BROWNING_TECHNIQUES = new Set(["saute", "brown_meat", "caramelise_onions"]);
const DAIRY_OR_SAUCE_STEP = /\b(?:cream|creamy|milk|cheese|custard|eggs?|sauce)\b/i;
const DAIRY_SAUCE_MAX_C = 100;
const HANDS_ON_MANUAL_STEP =
  /\b(?:greas(?:e|ing|ed)|brush(?:ing)?|line\s+(?:a|the)\b.*\b(?:pan|tin|tray|bowl)|wooden\s+spoon|with\s+your\s+hands|by\s+hand|assemble|assembling|assembled|layer(?:ing|ed)?|top\s+(?:with|the)\b|topping|spread(?:ing)?|smear(?:ing)?|drizzle|sprinkle|scatter|dust(?:ed|ing)?\s+(?:in|with)\s+flour|shake\s+off\s+(?:any\s+)?excess|ladle(?:d|s|ing)?|season\s+to\s+taste|adjust\s+(?:the\s+)?(?:salt(?:\s+and\s+pepper)?|pepper|seasoning)\b[^.]{0,30}\bto\s+taste|add\s+sugar\s+if\s+required|garnish(?:ed|ing)?|shap(?:e|ing|ed)\b|roll\s+out|rolling\s+out|divide\s+(?:the\s+)?dough|transfer|plating|plate\s+up|serv(?:e|ing)\b|storage|store\s+(?:in|the)\b|airtight|keep\s+warm|keep\s+(?:in\s+a|it)\s+warm|warm\s+place|day\s+before|make\s+ahead|pictured|information|see\s+(?:here|video|note|notes|below|above|picture)|method\s+\d|pour(?:ing)?\b[^.]{0,30}\b(?:over|onto|into)\b|tilt\s+pan|bake|baking|baked|oven|roast|grill|microwave|chill(?:ing|ed)?|refrigerat(?:e|ing|ed)|freez(?:e|ing)|tadka|tarka|temper(?:ing)?\s+spices)\b/i;
const THERMOMIX_ACTION =
  /\b(?:mix(?:ing|ed)?|stir(?:ring)?|combine(?:d)?|chop(?:ping|ped)?|blitz(?:ing|ed)?|blend(?:ing|ed)?|whisk(?:ing|ed)?|beat(?:ing|en)?|whip(?:ping|ped)?|knead(?:ing|ed)?|heat(?:ing|ed)?|cook(?:ing|ed)?|simmer(?:ing|ed)?|melt(?:ing|ed)?|steam(?:ing|ed)?|emulsif(?:y|ying)|saut[eé](?:ing|ed)?|fry|fried|brown(?:ing|ed)?|boil(?:ing|ed)?|warm(?:ing|ed)?|process(?:ing|ed)?|pur[eé]e(?:d)?|grat(?:e|ing|ed)|mill(?:ing|ed)?|grind(?:ing)?|mash(?:ing|ed)?)\b/i;
const VAGUE_PROPOSED_TECHNIQUES = new Set(["mix_combine", "stir_gentle"]);
const TECHNIQUE_ACTION_CUE: Record<string, RegExp> = {
  chop_fine: /\b(?:chop(?:ped|ping)?|finely\s+chopped|minc(?:e|ed|ing)|blitz)\b/i,
  chop_coarse: /\b(?:chop(?:ped|ping)?|dice|diced|blitz)\b/i,
  blend_smooth: /\b(?:blend(?:ed|ing)?|blitz(?:ed|ing)?|pur[eé]e|smooth|process)\b/i,
  puree: /\b(?:pur[eé]e|blend|smooth)\b/i,
  whip_egg_whites: /\b(?:whisk|whip|beat|peak|meringue|egg\s*whites?)\b/i,
  whip_cream: /\b(?:whip|beat|cream)\b/i,
  knead_dough: /\b(?:knead|dough)\b/i,
  mash: /\b(?:mash|potato)\b/i,
  grate: /\b(?:grat|shred)\b/i,
  mill_grind: /\b(?:grind|mill|powder|spice)\b/i,
  melt_chocolate: /\b(?:melt|chocolate)\b/i,
  melt_butter: /\b(?:melt|butter)\b/i,
  cook_roux: /\b(?:flour|roux)\b/i,
  cook_caramel: /\b(?:caramel|condensed\s+milk)\b/i,
  simmer: /\b(?:simmer|stew|boil|braise)\b/i,
  saute: /\b(?:saut[eé]|fry|fried|soften|cook\s+the\s+onion)\b/i,
  brown_meat: /\b(?:brown|sear)\b/i,
  reduce: /\b(?:reduce|thicken)\b/i,
  ferment: /\b(?:prove|proof|rise|ferment)\b/i,
};
const SPECIFIC_ACTION_CUE =
  /\b(?:chop(?:ped|ping)?|finely\s+chopped|minc(?:e|ed|ing)|blitz|blend(?:ed|ing)?|pur[eé]e|smooth|whip(?:ped|ping)?|beat(?:en|ing)?|knead(?:ed|ing)?|mash(?:ed|ing)?|grat(?:e|ed|ing)|grind|mill(?:ed|ing)?|melt(?:ed|ing)?|simmer(?:ed|ing)?|boil(?:ed|ing)?|saut[eé](?:ed|ing)?|fry|fried|brown(?:ed|ing)?|reduc(?:e|ed|ing)|cook(?:ed|ing)?|heat(?:ed|ing)?|warm(?:ed|ing)?|steam(?:ed|ing)?|risotto|custard|emulsif(?:y|ying)|hollandaise|fold(?:ed|ing)?|sizzl(?:e|ing)|toast(?:ed|ing)?)\b/i;

/** Positive wording the step text must contain before a reviewer may switch to that technique. */
const TECHNIQUE_TEXT_SUPPORT: Record<string, RegExp> = {
  chop_coarse: /\b(?:chop(?:ped|ping)?|dice|diced|dicing|roughly|coarsely|blitz)\b/i,
  chop_fine: /\b(?:chop(?:ped|ping)?|finely|minc(?:e|ed|ing)|blitz)\b/i,
  pulse_chop: /\b(?:pulse|turbo|chop)\b/i,
  grate: /\b(?:grat(?:e|ed|ing)|shred(?:ded|ding)?)\b/i,
  mill_grind: /\b(?:grind|grinding|mill(?:ed|ing)?|powder|spices?)\b/i,
  blend_smooth:
    /\b(?:blend(?:ed|ing)?|blitz(?:ed|ing)?|pur[eé]e(?:d)?|process(?:ed|ing)?|smooth|liquidis(?:e|ed|ing)?|liquidiz(?:e|ed|ing)?)\b/i,
  puree: /\b(?:pur[eé]e(?:d)?|blend(?:ed|ing)?|smooth)\b/i,
  mix_combine:
    /\b(?:mix(?:ed|ing)?|stir(?:red|ring)?|combine(?:d|ing)?|whisk(?:ed|ing)?|fold(?:ed|ing)?|add(?:ed|ing)?|pour(?:ed|ing)?|beat(?:en|ing)?|incorporat(?:e|ed|ing)|toss(?:ed|ing)?)\b/i,
  mix_batter: /\b(?:batter|cake|muffin|cupcake|pancake|brownie)\b/i,
  stir_gentle: /\b(?:stir(?:red|ring)?|gentl(?:e|y)|delicate|fold(?:ed|ing)?)\b/i,
  fold_reverse: /\bfold(?:ed|ing)?\b/i,
  saute:
    /\b(?:saut[eé](?:ed|ing|e)?|fry(?:ing)?|fried|soften(?:ed|ing)?|sweat(?:ed|ing)?|pan[- ]?fry(?:ing)?|brown(?:ed|ing)?|golden|sear(?:ed|ing)?)\b/i,
  brown_meat:
    /\b(?:brown(?:ed|ing)?|sear(?:ed|ing)?|meat|beef|chicken|pork|lamb|mince|steak|sausage|veal)\b/i,
  caramelise_onions:
    /\b(?:caramelis(?:e|ed|ing)?|carameliz(?:e|ed|ing)?|onions?|deep\s+gold(?:en)?|semi\s+transparent|soften(?:ed|ing)?)\b/i,
  melt_butter: /\bmelt(?:ed|s|ing)?\b[^.]*\bbutter\b|\bbutter\b[^.]*\bmelt(?:ed|s|ing)?\b/i,
  melt_chocolate:
    /\bmelt(?:ed|s|ing)?\b[^.]*\bchocolate\b|\bchocolate\b[^.]*\bmelt(?:ed|s|ing)?\b/i,
  warm_milk: /\b(?:milk|cream)\b/i,
  simmer:
    /\b(?:simmer(?:ed|ing)?|stew(?:ed|ing)?|brais(?:e|ed|ing)|boil(?:ed|ing)?|gently|casserole|saucepan)\b/i,
  risotto: /\brisotto\b/i,
  cook_delicate: /\b(?:zabaglione|delicate|egg\s+yolks?)\b/i,
  custard_egg_sauce:
    /\b(?:custard|cr[eè]me\s+anglaise|coats?\s+(?:the\s+)?(?:back\s+of\s+)?(?:a\s+)?spoon|egg[-\s]thickened|thicken(?:s|ed|ing)?\s+(?:the\s+)?(?:sauce|custard))\b/i,
  bechamel_white_sauce: /\b(?:b[eé]chamel|bechamel|white\s+sauce)\b/i,
  cook_roux: /\b(?:flour|roux)\b/i,
  cook_caramel: /\b(?:caramel|condensed\s+milk)\b/i,
  knead_dough: /\b(?:knead(?:ed|ing)?|dough)\b/i,
  steam_varoma: /\b(?:steam(?:ed|ing)?|varoma|steamer|dumplings?)\b/i,
  steam_basket: /\b(?:steam(?:ed|ing)?|simmering\s+basket|basket)\b/i,
  cook_rice_basket: /\b(?:rice|simmering\s+basket|basket)\b/i,
  emulsify:
    /\b(?:oil|mayonnaise|mayo|emulsif(?:y|ied|ying)|dressing|vinaigrette)\b|\b(?:while\s+whisking|whisking)[^.]*\bpour\b[^.]*\b(?:milk|cream)\b/i,
  hollandaise: /\bhollandaise\b/i,
  whip_cream: /\bcream\b/i,
  whip_egg_whites: /\b(?:egg\s*whites?|eggwhites?|meringue)\b/i,
  mash: /\b(?:mash(?:ed|es|ing)?|potato(?:es)?)\b/i,
  reduce: /\b(?:reduce(?:d|s|ing)?|reduction|evaporat(?:e|ed|ing)|thicken(?:ed|ing)?)\b/i,
  slow_cook: /\b(?:slow\s+cook(?:ing)?|slow-cook|casserole|brais(?:e|ed|ing))\b/i,
  ferment: /\b(?:ferment(?:ed|ing)?|prov(?:e|ed|ing)|proof(?:ed|ing)?|ris(?:e|en|ing)|yogh?urt)\b/i,
};

export function techniqueSupportedByStepText(
  techniqueId: string,
  recipeStepText: string,
  library?: TechniqueLibrary
): boolean {
  const canonical = resolveTechnique(techniqueId, library)?.id ?? techniqueId;
  if (canonical === "manual_offmachine") return true;
  const support = TECHNIQUE_TEXT_SUPPORT[canonical];
  return support ? support.test(recipeStepText) : false;
}

export function isTadkaTemperingStep(recipe: ConversionPromptRecipe, stepIndex: number): boolean {
  const recipeText = [
    recipe.title,
    ...recipe.steps,
    ...recipe.ingredients.map((ingredient) => ingredient.name),
  ].join(" ");
  const smallPanIndex = recipe.steps.findIndex((text) =>
    /\b(?:small\s+pan|separate\s+(?:small\s+)?pan|little\s+pan)\b/i.test(text)
  );
  const tadkaWords = /\b(?:tadka|tarka|temper(?:ing)?)\b/i.test(recipeText);
  const smallPanPouredOverDal =
    smallPanIndex >= 0 &&
    /\b(?:pour|drizzle)\b[^.]{0,60}\b(?:dal|dahl)\b/i.test(
      recipe.steps.slice(smallPanIndex).join(" ")
    );
  if (!tadkaWords && !smallPanPouredOverDal) return false;
  const stepText = recipe.steps[stepIndex] ?? "";
  if (/\b(?:small\s+pan|separate\s+(?:small\s+)?pan|little\s+pan)\b/i.test(stepText)) {
    return true;
  }
  if (smallPanIndex >= 0 && stepIndex >= smallPanIndex) return true;
  return /\b(?:mustard\s+seeds|cumin\s+seeds|sizzl\w*|pour\s+(?:into|over)\s+(?:the\s+)?(?:dal|dahl))\b/i.test(
    stepText
  );
}

/** Cream stirred through and gently reheated: 2–3 minutes at 90 °C, reverse, speed 2. */
export function isCreamReheatStep(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  return (
    /\b(?:reheat(?:ing)?(?:\s+gently)?|warm\s+through|heat\s+gently)\b/.test(lower) &&
    /\b(?:cream|milk|dairy|butter)\b/.test(lower)
  );
}

/** Stated reheat time, otherwise about 2.5 minutes (150 s). */
export function creamReheatTimeSec(stepText: string): number {
  const stated = timesInStepSeconds(stepText);
  return stated.length ? stated[stated.length - 1]! : 150;
}

/** An onion or aromatic softening step that should be sauté at 120 °C, not simmer. */
export function isOnionSofteningStep(stepText: string): boolean {
  const lower = stepText.toLowerCase();
  if (
    !/\b(?:onions?|shallots?|leeks?|garlic|celery|carrots?|capsicums?|bell\s+peppers?|aromatics?|ginger|spring\s+onions?|scallions?|fennel|chillies?|chilis?|chiles?)\b/.test(
      lower
    )
  ) {
    return false;
  }
  if (
    /\b(?:oven|bake|baked|baking|roast(?:ed|ing)?|grill|microwave|serve|serving|garnish|storage|store|fridge|refrigerat\w*|chill|freez\w*|marinat\w*|rinse|drain)\b/.test(
      lower
    )
  ) {
    return false;
  }
  if (timesInStepSeconds(lower).some((value) => value >= 1200)) return false;
  const untilSoft =
    /\buntil\b[^.]{0,40}\b(?:soft|soften(?:ed)?|translucent|transparent|semi[- ]?transparent|golden|lightly\s+golden)\b/.test(
      lower
    );
  const softWords =
    /\b(?:soft|soften(?:ed|ing)?|translucent|transparent|semi[- ]?transparent|golden|lightly\s+golden|sweat(?:ing)?|saut[eé](?:ing|ed)?)\b/.test(
      lower
    );
  const fryOrCook = /\b(?:cook|fry|fried|frying|heat|saut[eé]|sweat)\b/.test(lower);
  const shortCookAromatic =
    fryOrCook &&
    /\b(?:minutes?|mins?)\b/.test(lower) &&
    /\b(?:onions?|shallots?|leeks?|garlic)\b/.test(lower);
  if (!(untilSoft || shortCookAromatic || (softWords && fryOrCook))) return false;
  if (
    /\b(?:soup|stew|stock|broth|water|liquid|sauce|curry|dal|dahl|lentils?|beans?|rice|pasta|potato(?:es)?|chicken|beef|pork|lamb|fish|eggs?|milk|cream|cheese|coconut|tomato(?:es)?)\b/.test(
      lower
    ) &&
    !untilSoft &&
    !/\b(?:soften(?:ed|ing)?)\b/.test(lower)
  ) {
    return false;
  }
  if (/\b(?:simmer|boil|bring\s+to\s+(?:a\s+)?(?:boil|simmer))\b/.test(lower) && !untilSoft) {
    return false;
  }
  return true;
}

function vagueReplacementBlocked(
  currentTechniqueId: string | null,
  proposedTechniqueId: string,
  recipeStepText: string
): boolean {
  if (
    !currentTechniqueId ||
    currentTechniqueId === "manual_offmachine" ||
    currentTechniqueId === proposedTechniqueId
  ) {
    return false;
  }
  if (!VAGUE_PROPOSED_TECHNIQUES.has(proposedTechniqueId)) return false;
  if (VAGUE_PROPOSED_TECHNIQUES.has(currentTechniqueId)) return false;
  const cue = TECHNIQUE_ACTION_CUE[currentTechniqueId];
  if (cue && cue.test(recipeStepText)) return true;
  const hasMixWord =
    /\b(?:mix(?:ed|ing)?|combine(?:d|ing)?|stir(?:red|ring)?|toss(?:ed|ing)?|incorporate(?:d|ing)?)\b/i.test(
      recipeStepText
    );
  if (!hasMixWord) return true;
  return SPECIFIC_ACTION_CUE.test(recipeStepText);
}

function temperatureAboveLimit(temperature: unknown, limit: number): boolean {
  return temperature === "varoma" || (typeof temperature === "number" && temperature > limit);
}

function timeChangeGuardBlocked(
  currentTimeSec: number | undefined,
  proposedTimeSec: number,
  recipeStepText: string
): boolean {
  const stated = timesInStepSeconds(recipeStepText);
  const currentMatchesStated =
    currentTimeSec !== undefined &&
    currentTimeSec > 0 &&
    stated.some((value) => Math.abs(value - currentTimeSec) <= Math.max(5, currentTimeSec * 0.03));
  if (currentMatchesStated && currentTimeSec !== undefined) {
    const tolerance = Math.max(5, currentTimeSec * 0.03);
    return Math.abs(proposedTimeSec - currentTimeSec) > tolerance;
  }
  if (stated.length > 0) {
    if (
      stated.length === 1 &&
      textMentionsTimeNear(recipeStepText, proposedTimeSec) &&
      (currentTimeSec === undefined || currentTimeSec <= 0 || !currentMatchesStated)
    ) {
      return false;
    }
    return true;
  }
  if (currentTimeSec === undefined || currentTimeSec <= 0) return true;
  const tolerance = Math.max(5, currentTimeSec * 0.03);
  return Math.abs(proposedTimeSec - currentTimeSec) > tolerance;
}

function buildProposedSubSteps(
  proposed: ThermomixSubStepSetting[],
  model: ThermomixModel,
  library: TechniqueLibrary | undefined,
  recipeStepText: string,
  context: { text: string; ingredients: string[] }
): ThermomixSubStepSetting[] | null {
  const result: ThermomixSubStepSetting[] = [];
  for (const raw of proposed) {
    const resolved = resolveTechnique(raw.techniqueId, library, {
      text: `${recipeStepText} ${raw.text ?? ""}`,
      ingredients: context.ingredients,
    });
    if (!resolved || !resolved.models.includes(model) || resolved.settings[model] === undefined) {
      return null;
    }
    const defaults = techniqueSettingsFor(resolved.id, model, library) ?? {};
    const next: ThermomixSubStepSetting = { techniqueId: resolved.id, flags: [] };
    for (const key of BARE_TECHNIQUE_KEYS) {
      const value = defaults[key];
      if (value !== undefined) {
        (next as unknown as Record<string, unknown>)[key] = value;
      }
    }
    if (raw.timeSec !== undefined && stepMentionsTime(recipeStepText)) {
      next.timeSec = raw.timeSec;
    }
    if (raw.text?.trim()) next.text = raw.text.trim();
    if (raw.note?.trim()) next.note = raw.note.trim();
    result.push(next);
  }
  return result.length ? result : null;
}

/**
 * Apply valid reviewer corrections to draft steps. Every proposed field is
 * re-validated against the model and technique library and checked against
 * guardrails; invalid or unsafe fields are dropped and logged without secrets.
 * Every difference between the draft and the final reviewed step is recorded
 * with its draft value so it can be shown with the Reviewed badge and undone.
 */
export function applyReviewerCorrections(
  model: ThermomixModel,
  recipe: ConversionPromptRecipe,
  draftSteps: ThermomixStepSetting[],
  proposals: ReviewerProposal[],
  library?: TechniqueLibrary
): { steps: ThermomixStepSetting[]; changes: ThermomixReviewerChange[] } {
  const initialSteps = draftSteps.map((step) => ({
    ...step,
    flags: (step.flags ?? []).slice(),
    ...(step.subSteps
      ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: (sub.flags ?? []).slice() })) }
      : {}),
  }));
  const steps = initialSteps.map((step) => ({
    ...step,
    ...(step.subSteps
      ? { subSteps: step.subSteps.map((sub) => ({ ...sub, flags: (sub.flags ?? []).slice() })) }
      : {}),
  }));
  const reasonsByStep = new Map<number, string[]>();
  const recipeIngredients = recipe.ingredients.map((ingredient) => ingredient.name);

  for (const proposal of proposals) {
    const original = initialSteps.find((step) => step.stepIndex === proposal.stepIndex);
    const currentIndex = steps.findIndex((step) => step.stepIndex === proposal.stepIndex);
    let current = currentIndex >= 0 ? steps[currentIndex] : undefined;
    if (!original || !current) continue;
    const recipeStepText = stepInspectionText(recipe, current);
    const contextIngredients = current.ingredientRefs?.length
      ? current.ingredientRefs
          .map((index) => recipe.ingredients[index]?.name)
          .filter((name): name is string => Boolean(name))
      : recipeIngredients;
    const context = { text: recipeStepText, ingredients: contextIngredients };
    let acceptedAny = false;
    let blendSpeedRejected = false;
    let rouxTempRejected = false;

    if (proposal.fields.techniqueId !== undefined) {
      const rawTechnique = proposal.fields.techniqueId;
      const resolved =
        typeof rawTechnique === "string"
          ? resolveTechnique(rawTechnique, library, context)
          : undefined;
      const resolvedDefaults = resolved
        ? (techniqueSettingsFor(resolved.id, model, library) ?? {})
        : null;
      const currentIsCooking =
        current.techniqueId !== null && current.techniqueId !== "manual_offmachine";
      const currentIsManual =
        current.techniqueId === null || current.techniqueId === "manual_offmachine";
      const currentCanonicalId =
        current.techniqueId === null
          ? null
          : (resolveTechnique(current.techniqueId, library, context)?.id ?? current.techniqueId);
      if (!resolved) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          typeof rawTechnique === "string" ? "unknown technique" : "not text"
        );
      } else if (resolved.id === currentCanonicalId) {
        // Confirming the same technique is a no-op and must not reset draft settings or time.
      } else if (!resolved.models.includes(model) || resolved.settings[model] === undefined) {
        logDropped(proposal.stepIndex, "techniqueId", "technique not available on this model");
      } else if (
        currentIsCooking &&
        resolved.id !== "manual_offmachine" &&
        !techniqueSupportedByStepText(resolved.id, recipeStepText, library)
      ) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "different cooking technique is not supported by the step text"
        );
        continue;
      } else if (
        currentIsCooking &&
        (resolved.id === "whip_egg_whites" || resolved.id === "whip_cream") &&
        /\b(?:egg\s+)?yolks?\b/i.test(recipeStepText) &&
        !/\b(?:egg\s*whites?|eggwhites?|meringue)\b/i.test(recipeStepText)
      ) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "whisking egg yolks must not become whipping egg whites or cream"
        );
        continue;
      } else if (
        currentIsCooking &&
        resolved.id === "manual_offmachine" &&
        !OFF_MACHINE_STEP.test(recipeStepText)
      ) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "convertible cooking step cannot become manual_offmachine"
        );
      } else if (resolved.id !== "manual_offmachine" && OFF_MACHINE_STEP.test(recipeStepText)) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "off-machine step cannot be assigned a cooking technique"
        );
        continue;
      } else if (
        currentIsManual &&
        resolved.id !== "manual_offmachine" &&
        (HANDS_ON_MANUAL_STEP.test(recipeStepText) ||
          thermomixSourceStepIndexes(current).some((index) =>
            isTadkaTemperingStep(recipe, index)
          ) ||
          !THERMOMIX_ACTION.test(recipeStepText))
      ) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "hands-on, informational or off-machine manual step cannot become a machine technique"
        );
        continue;
      } else if (resolved.id === "simmer" && isOnionSofteningStep(recipeStepText)) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "onion or aromatic softening stays sauté, not simmer"
        );
      } else if (
        isCreamReheatStep(recipeStepText) &&
        resolved.id !== currentCanonicalId &&
        typeof resolvedDefaults?.timeSec === "number" &&
        resolvedDefaults.timeSec > creamReheatTimeSec(recipeStepText)
      ) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "cream reheat must stay about 2–3 minutes at 90 °C, reverse, speed 2"
        );
      } else if (vagueReplacementBlocked(currentCanonicalId, resolved.id, recipeStepText)) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "specific draft technique cannot be replaced with a vaguer one"
        );
        continue;
      } else if (
        DAIRY_OR_SAUCE_STEP.test(recipeStepText) &&
        (resolved.id === "reduce" ||
          temperatureAboveLimit(resolvedDefaults?.temperature, DAIRY_SAUCE_MAX_C))
      ) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "cream, dairy or sauce step must stay at or below 100 °C"
        );
      } else if (
        COLD_TECHNIQUES.has(resolved.id) &&
        HEATING_STEP.test(recipeStepText) &&
        !BLEND_OR_MIX_TEXT.test(recipeStepText)
      ) {
        logDropped(
          proposal.stepIndex,
          "techniqueId",
          "heating step cannot be replaced with a cold technique"
        );
        continue;
      } else {
        const candidate = withTechniqueDefaults(
          current,
          resolved.id,
          model,
          library,
          recipeStepText
        );
        if (hasNewIssue(model, current, candidate, library)) {
          logDropped(proposal.stepIndex, "techniqueId", "settings failed validation");
        } else {
          current = validateCandidate(model, candidate, library).setting;
          acceptedAny = true;
        }
      }
    }

    if (proposal.fields.timeSec !== undefined) {
      const sourceStepText = stepSourceTexts(recipe, current).join(" ").trim() || recipeStepText;
      if (
        isCreamReheatStep(recipeStepText) &&
        proposal.fields.timeSec > creamReheatTimeSec(recipeStepText)
      ) {
        logDropped(
          proposal.stepIndex,
          "timeSec",
          "cream reheat stays about 2–3 minutes unless the recipe states a time"
        );
      } else if (timeChangeGuardBlocked(current.timeSec, proposal.fields.timeSec, sourceStepText)) {
        logDropped(
          proposal.stepIndex,
          "timeSec",
          "differs from the time stated in the recipe or changes time by more than half"
        );
      } else {
        const candidate: ThermomixStepSetting = { ...current, timeSec: proposal.fields.timeSec };
        if (hasNewIssue(model, current, candidate, library)) {
          logDropped(proposal.stepIndex, "timeSec", "time failed validation");
        } else {
          current = validateCandidate(model, candidate, library).setting;
          acceptedAny = true;
        }
      }
    }
    if (proposal.fields.temperature !== undefined) {
      const defaults = current.techniqueId
        ? techniqueSettingsFor(current.techniqueId, model, library)
        : null;
      const defaultTemp = typeof defaults?.temperature === "number" ? defaults.temperature : null;
      const proposedTemp = proposal.fields.temperature;
      const raisesDairySauce =
        DAIRY_OR_SAUCE_STEP.test(recipeStepText) &&
        temperatureAboveLimit(proposedTemp, DAIRY_SAUCE_MAX_C);
      const lowersBrownDefault =
        defaultTemp !== null &&
        typeof proposedTemp === "number" &&
        proposedTemp < defaultTemp &&
        BROWNING_TECHNIQUES.has(current.techniqueId ?? "") &&
        !GENTLE_HEAT.test(recipeStepText);
      const caramelTechnique = current.techniqueId === "cook_caramel";
      const lowersCaramel =
        model !== "TM31" &&
        caramelTechnique &&
        typeof proposedTemp === "number" &&
        proposedTemp < 110;
      const rouxTechnique =
        current.techniqueId !== null &&
        (resolveTechnique(current.techniqueId, library, context)?.id ?? current.techniqueId) ===
          "cook_roux";
      const changesRouxTemp =
        rouxTechnique && (typeof proposedTemp !== "number" || Math.abs(proposedTemp - 100) > 0.5);
      if (changesRouxTemp) {
        rouxTempRejected = true;
        logDropped(proposal.stepIndex, "temperature", "cook_roux cooks flour at 100 °C");
      } else if (raisesDairySauce) {
        logDropped(
          proposal.stepIndex,
          "temperature",
          "cream, dairy or sauce step must stay at or below 100 °C"
        );
      } else if (lowersCaramel) {
        logDropped(proposal.stepIndex, "temperature", "cook_caramel must stay at or above 110 °C");
      } else if (lowersBrownDefault) {
        logDropped(
          proposal.stepIndex,
          "temperature",
          "below the sauté/browning default without gentle heat in the recipe"
        );
      } else {
        const candidate: ThermomixStepSetting = {
          ...current,
          temperature: proposedTemp,
        };
        if (hasNewIssue(model, current, candidate, library)) {
          logDropped(proposal.stepIndex, "temperature", "temperature failed validation");
        } else {
          current = validateCandidate(model, candidate, library).setting;
          acceptedAny = true;
        }
      }
    }
    if (proposal.fields.speed !== undefined) {
      const currentResolved =
        current.techniqueId === null
          ? null
          : resolveTechnique(current.techniqueId, library, context);
      const isBlendMode =
        currentResolved?.id === "blend_smooth" ||
        String(current.mode ?? "")
          .toLowerCase()
          .replace(/[\s-]+/g, "_") === "blend";
      const proposedSpeed = Number(proposal.fields.speed);
      if (
        isBlendMode &&
        (!Number.isFinite(proposedSpeed) || proposedSpeed < 8 || proposedSpeed > 10)
      ) {
        blendSpeedRejected = true;
        logDropped(
          proposal.stepIndex,
          "speed",
          "Blend mode uses speed 8–10 (default 8), not a low soup speed"
        );
      } else {
        const candidate: ThermomixStepSetting = { ...current, speed: proposal.fields.speed };
        if (hasNewIssue(model, current, candidate, library)) {
          logDropped(proposal.stepIndex, "speed", "speed failed validation");
        } else {
          current = validateCandidate(model, candidate, library).setting;
          acceptedAny = true;
        }
      }
    }
    if (proposal.fields.reverse !== undefined) {
      const defaults = current.techniqueId
        ? techniqueSettingsFor(current.techniqueId, model, library)
        : null;
      if (proposal.fields.reverse === false && defaults?.reverse === true) {
        logDropped(proposal.stepIndex, "reverse", "technique default uses reverse");
      } else {
        const candidate: ThermomixStepSetting = {
          ...current,
          reverse: proposal.fields.reverse,
        };
        if (hasNewIssue(model, current, candidate, library)) {
          logDropped(proposal.stepIndex, "reverse", "reverse failed validation");
        } else {
          current = validateCandidate(model, candidate, library).setting;
          acceptedAny = true;
        }
      }
    }
    if (proposal.fields.mode !== undefined) {
      const candidate: ThermomixStepSetting = { ...current, mode: proposal.fields.mode };
      if (hasNewIssue(model, current, candidate, library)) {
        logDropped(proposal.stepIndex, "mode", "mode failed validation");
      } else {
        current = validateCandidate(model, candidate, library).setting;
        acceptedAny = true;
      }
    }
    if (proposal.fields.accessory !== undefined) {
      const accessory = proposal.fields.accessory;
      const candidate: ThermomixStepSetting = { ...current };
      if (accessory) candidate.accessory = accessory;
      else delete candidate.accessory;
      if (hasNewIssue(model, current, candidate, library)) {
        logDropped(proposal.stepIndex, "accessory", "accessory failed validation");
      } else {
        current = validateCandidate(model, candidate, library).setting;
        acceptedAny = true;
      }
    }
    if (proposal.fields.note !== undefined) {
      const note = proposal.fields.note;
      if (blendSpeedRejected && /speed/i.test(note ?? "")) {
        logDropped(proposal.stepIndex, "note", "note mentions the rejected blend speed");
      } else if (rouxTempRejected && /(?:\b(?!100\b)\d{2,3})\s*°?\s*C\b/i.test(note ?? "")) {
        logDropped(proposal.stepIndex, "note", "note mentions the rejected roux temperature");
      } else {
        const candidate: ThermomixStepSetting = { ...current };
        if (note) candidate.note = note;
        else delete candidate.note;
        if (hasNewIssue(model, current, candidate, library)) {
          logDropped(proposal.stepIndex, "note", "note failed validation");
        } else {
          current = validateCandidate(model, candidate, library).setting;
          acceptedAny = true;
        }
      }
    }
    for (const key of ["varomaSuggestion", "cleaningNote"] as const) {
      const value = proposal.fields[key];
      if (value === undefined) continue;
      const candidate: ThermomixStepSetting = { ...current };
      if (value) candidate[key] = value;
      else delete candidate[key];
      current = candidate;
      acceptedAny = true;
    }
    if (proposal.fields.subSteps !== undefined) {
      const proposedSubs = proposal.fields.subSteps;
      if (!proposedSubs || proposedSubs.length === 0) {
        logDropped(
          proposal.stepIndex,
          "subSteps",
          current.subSteps?.length ? "would remove the draft sub-steps" : "empty sub-steps list"
        );
      } else {
        const nextSubs = buildProposedSubSteps(
          proposedSubs,
          model,
          library,
          recipeStepText,
          context
        );
        if (!nextSubs) {
          logDropped(proposal.stepIndex, "subSteps", "sub-steps failed validation");
        } else {
          const mainTechniqueId =
            current.techniqueId === null
              ? null
              : (resolveTechnique(current.techniqueId, library, context)?.id ??
                current.techniqueId);
          const existingSubIds = (original.subSteps ?? []).map(
            (sub) =>
              resolveTechnique(String(sub.techniqueId ?? ""), library, context)?.id ??
              String(sub.techniqueId ?? "")
          );
          const addedSubs = nextSubs.filter(
            (sub) =>
              !existingSubIds.includes(
                resolveTechnique(String(sub.techniqueId ?? ""), library, context)?.id ??
                  String(sub.techniqueId ?? "")
              )
          );
          const duplicatesMain = addedSubs.some((sub) => {
            const subId =
              resolveTechnique(String(sub.techniqueId ?? ""), library, context)?.id ??
              String(sub.techniqueId ?? "");
            return mainTechniqueId !== null && subId === mainTechniqueId;
          });
          const unsupportedAdded = addedSubs.some((sub) => {
            const subId =
              resolveTechnique(String(sub.techniqueId ?? ""), library, context)?.id ??
              String(sub.techniqueId ?? "");
            return !techniqueSupportedByStepText(subId, recipeStepText, library);
          });
          if (duplicatesMain) {
            logDropped(proposal.stepIndex, "subSteps", "sub-step duplicates the main action");
          } else if (unsupportedAdded) {
            logDropped(
              proposal.stepIndex,
              "subSteps",
              "added sub-step is not supported by the step text"
            );
          } else if (
            DAIRY_OR_SAUCE_STEP.test(recipeStepText) &&
            nextSubs.some(
              (sub) =>
                sub.techniqueId === "reduce" ||
                temperatureAboveLimit(sub.temperature, DAIRY_SAUCE_MAX_C)
            )
          ) {
            logDropped(
              proposal.stepIndex,
              "subSteps",
              "cream, dairy or sauce sub-step must stay at or below 100 °C"
            );
          } else {
            const candidate: ThermomixStepSetting = { ...current, subSteps: nextSubs };
            if (hasNewIssue(model, current, candidate, library)) {
              logDropped(proposal.stepIndex, "subSteps", "sub-steps failed validation");
            } else {
              current = validateCandidate(model, candidate, library).setting;
              acceptedAny = true;
            }
          }
        }
      }
    }

    if (original.subSteps?.length && !current.subSteps?.length) {
      current = {
        ...current,
        subSteps: original.subSteps.map((sub) => ({
          ...sub,
          flags: (sub.flags ?? []).slice(),
        })),
      };
      logDropped(proposal.stepIndex, "subSteps", "kept the draft sub-steps");
    }

    if (acceptedAny) {
      steps[currentIndex] = current;
      const reasons = reasonsByStep.get(proposal.stepIndex) ?? [];
      if (!reasons.includes(proposal.reason)) reasons.push(proposal.reason);
      reasonsByStep.set(proposal.stepIndex, reasons);
    }
  }

  // Re-validate the final steps and add Needs settings where still null.
  const finalResult = validateThermomixSteps(model, steps, library);
  const originalByIndex = new Map(initialSteps.map((step) => [step.stepIndex, step]));
  const finalSteps = finalResult.steps.map((step) => {
    const original = originalByIndex.get(step.stepIndex);
    const structured = original ? preserveStepStructure(original, step) : step;
    const preserved = (original?.flags ?? []).filter((flag) => flag.code === "post_process_fix");
    const flags = [...preserved, ...step.flags];
    if (step.techniqueId === null && !flags.some((flag) => flag.code === "needs_settings")) {
      flags.unshift({ code: "needs_settings", severity: "warning", message: "Needs settings" });
    }
    return { ...structured, flags };
  });

  // Record every difference from the draft, including fields changed after a
  // correction or validation, with the original draft snapshot for undo.
  const finalByIndex = new Map(finalSteps.map((step) => [step.stepIndex, step]));
  const changes: ThermomixReviewerChange[] = [];
  for (const original of initialSteps) {
    const reviewed = finalByIndex.get(original.stepIndex);
    if (!reviewed) continue;
    const beforeSnapshot = snapshotOf(original);
    const afterSnapshot = snapshotOf(reviewed);
    const changedFields = SNAPSHOT_KEYS.filter(
      (key) =>
        !sameSnapshotValue(
          (beforeSnapshot as Record<string, unknown>)[key],
          (afterSnapshot as Record<string, unknown>)[key]
        )
    );
    if (changedFields.length === 0) continue;
    const reasons = reasonsByStep.get(original.stepIndex) ?? [];
    changes.push({
      stepIndex: original.stepIndex,
      fields: changedFields,
      draft: beforeSnapshot,
      reason: reasons.length ? reasons.join("; ").slice(0, 600) : "Reviewer correction",
    });
  }
  changes.sort((a, b) => a.stepIndex - b.stepIndex);
  return { steps: finalSteps, changes };
}

export interface RunReviewerOptions {
  recipe: ConversionPromptRecipe;
  model: ThermomixModel;
  steps: ThermomixStepSetting[];
  reviewer: ThermomixReviewerSettings;
  apiKey: string | null;
  library: TechniqueLibrary;
  fetchImpl?: AiFetch;
  fallbackState?: Set<string>;
  measurementPrefs?: Partial<MeasurementPrefs> | null;
  accessories?: ThermomixAccessoriesOwned;
}

/**
 * Diff the stored draft against the final reviewed steps field by field (note,
 * flags, settings, refs, sub-steps). Every difference is recorded with draft
 * values and a reason; a difference that cannot be recorded reverts that step
 * to its draft value. A harmless re-validation difference such as added flags
 * uses the generated reason.
 */
export function reconcileReviewerChanges(
  draftSteps: ThermomixStepSetting[],
  finalSteps: ThermomixStepSetting[],
  existingChanges: ThermomixReviewerChange[],
  generatedReason = "Adjusted during review"
): { steps: ThermomixStepSetting[]; changes: ThermomixReviewerChange[] } {
  const draftByIndex = new Map(draftSteps.map((step) => [step.stepIndex, step]));
  const existingByIndex = new Map(existingChanges.map((change) => [change.stepIndex, change]));
  const steps: ThermomixStepSetting[] = [];
  const changes: ThermomixReviewerChange[] = [];
  const finalIndexes = new Set<number>();
  for (const finalStep of finalSteps) {
    const draftStep = draftByIndex.get(finalStep.stepIndex);
    const shiftedCounts = draftSteps.length !== finalSteps.length;
    if (!draftStep && !shiftedCounts) {
      steps.push(finalStep);
      continue;
    }
    if (!draftStep && shiftedCounts) {
      const finalSources = thermomixSourceStepIndexes(finalStep).join(",");
      const candidates = draftSteps.filter(
        (step) => thermomixSourceStepIndexes(step).join(",") === finalSources
      );
      const sameText = candidates.find((step) => (step.text ?? "") === (finalStep.text ?? ""));
      const chosen = sameText ?? (candidates.length === 1 ? candidates[0] : undefined);
      if (!chosen) {
        steps.push(finalStep);
        continue;
      }
      finalIndexes.add(chosen.stepIndex);
      steps.push(preserveStepStructure(chosen, finalStep));
      continue;
    }
    // When repairs insert steps, indexes shift. Pair by source steps only then.
    // When the step count is unchanged, keep the WAN-41 index pairing.
    const shifted = draftSteps.length !== finalSteps.length;
    let pairedDraft = draftStep!;
    if (shifted) {
      const finalSources = thermomixSourceStepIndexes(finalStep).join(",");
      const candidates = draftSteps.filter(
        (step) => thermomixSourceStepIndexes(step).join(",") === finalSources
      );
      const sameText = candidates.find((step) => (step.text ?? "") === (finalStep.text ?? ""));
      if (sameText) pairedDraft = sameText;
      else if (candidates.length === 1) pairedDraft = candidates[0]!;
      else {
        const occurrence =
          finalSteps.filter(
            (step) =>
              step.stepIndex <= finalStep.stepIndex &&
              thermomixSourceStepIndexes(step).join(",") === finalSources
          ).length - 1;
        if (occurrence >= 0 && occurrence < candidates.length)
          pairedDraft = candidates[occurrence]!;
        else {
          steps.push(finalStep);
          continue;
        }
      }
    }
    finalIndexes.add(shifted ? pairedDraft.stepIndex : finalStep.stepIndex);
    const structuredFinal = preserveStepStructure(pairedDraft, finalStep);
    let before: ThermomixReviewerSnapshot;
    let after: ThermomixReviewerSnapshot;
    try {
      before = snapshotWithKeys(pairedDraft, FULL_SNAPSHOT_KEYS);
      after = snapshotWithKeys(structuredFinal, FULL_SNAPSHOT_KEYS);
      clonePlain(structuredFinal);
    } catch {
      logDropped(finalStep.stepIndex, "step", "could not be diffed; reverted to draft");
      steps.push(cloneStep(pairedDraft));
      continue;
    }
    const fields = FULL_SNAPSHOT_KEYS.filter(
      (key) =>
        !isDeepStrictEqual(
          (before as Record<string, unknown>)[key],
          (after as Record<string, unknown>)[key]
        )
    );
    if (fields.length === 0) {
      steps.push(structuredFinal);
      continue;
    }
    const draft: ThermomixReviewerSnapshot = {};
    let recordable = true;
    try {
      for (const field of fields) {
        if (!(FULL_SNAPSHOT_KEYS as string[]).includes(field)) {
          recordable = false;
          break;
        }
      }
      for (const key of FULL_SNAPSHOT_KEYS) {
        const value = (before as Record<string, unknown>)[key];
        if (value !== undefined) {
          (draft as Record<string, unknown>)[key] = clonePlain(value);
        }
      }
    } catch {
      recordable = false;
    }
    if (!recordable) {
      logDropped(finalStep.stepIndex, "step", "change could not be recorded; reverted to draft");
      steps.push(cloneStep(pairedDraft));
      continue;
    }
    const existing = existingByIndex.get(finalStep.stepIndex);
    let reason = generatedReason;
    if (existing) {
      const sameFields =
        existing.fields.length === fields.length &&
        existing.fields.every((field) => fields.includes(field));
      reason = sameFields
        ? existing.reason
        : `${existing.reason}; ${generatedReason}`.slice(0, 600);
    }
    steps.push(structuredFinal);
    changes.push({ stepIndex: finalStep.stepIndex, fields, draft, reason });
  }
  // Never drop a valid moved-prep or combined draft step.
  for (const draftStep of draftSteps) {
    if (!finalIndexes.has(draftStep.stepIndex)) {
      const covered = steps.some(
        (step) =>
          thermomixSourceStepIndexes(step).join(",") ===
            thermomixSourceStepIndexes(draftStep).join(",") &&
          (step.text ?? "") === (draftStep.text ?? "")
      );
      if (!covered) steps.push(cloneStep(draftStep));
    }
  }
  steps.sort((a, b) => a.stepIndex - b.stepIndex);
  changes.sort((a, b) => a.stepIndex - b.stepIndex);
  return { steps, changes };
}

export async function runReviewer(
  options: RunReviewerOptions
): Promise<{ steps: ThermomixStepSetting[]; reviewer: ThermomixReviewerOutcome }> {
  const { recipe, model, steps, reviewer, apiKey, library, fetchImpl, fallbackState } = options;
  const provider = reviewer.provider;
  const reviewerModel = reviewer.model;
  const base = { provider, model: reviewerModel, changes: [] as ThermomixReviewerChange[] };
  if (!apiKey) {
    return {
      steps,
      reviewer: {
        ...base,
        status: "skipped",
        message: "Reviewer skipped: no API key is saved for the reviewer.",
      },
    };
  }

  const prompt = buildReviewerPrompt(
    recipe,
    model,
    steps,
    library,
    options.measurementPrefs,
    options.accessories
  );
  const fallback = fallbackState ?? new Set<string>();
  let proposals: ReviewerProposal[] | null = null;
  let lastError: Error | null = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let text: string;
    try {
      text = await callAi(
        {
          provider,
          apiKey,
          model: reviewerModel,
          baseUrl: reviewer.baseUrl,
          system: prompt.system,
          user: prompt.user,
          schema: REVIEW_CORRECTIONS_SCHEMA,
          schemaName: "thermomix_review",
          maxTokens: 2048,
          temperature: 0,
        },
        { fetchImpl, fallbackState: fallback }
      );
    } catch {
      console.warn("[thermomix-reviewer] request failed; kept the draft conversion.");
      return {
        steps,
        reviewer: {
          ...base,
          status: "failed",
          message: "Reviewer could not be reached; kept the draft conversion.",
        },
      };
    }
    try {
      const raw = parseAiJson(text);
      proposals = validateReviewerOutput(raw, steps.length);
      break;
    } catch (err) {
      lastError = err instanceof Error ? err : new Error("invalid reply");
      if (attempt === 0) {
        if (provider !== "anthropic") {
          fallback.add(jsonFallbackKey(provider, reviewerModel, reviewer.baseUrl));
        }
        continue;
      }
    }
  }
  if (!proposals) {
    console.warn(
      `[thermomix-reviewer] invalid reply (${lastError?.message ?? "unknown"}); kept the draft conversion.`
    );
    return {
      steps,
      reviewer: {
        ...base,
        status: "failed",
        message: "Reviewer returned an invalid reply; kept the draft conversion.",
      },
    };
  }

  const applied = applyReviewerCorrections(model, recipe, steps, proposals, library);
  return {
    steps: applied.steps,
    reviewer: {
      status: "applied",
      provider,
      model: reviewerModel,
      changes: applied.changes,
    },
  };
}

export function parseReviewerChangesInput(
  value: unknown,
  expectedStepCount?: number
): { ok: true; changes: ThermomixReviewerChange[] } | { ok: false; error: string } {
  if (!Array.isArray(value)) return { ok: false, error: "Reviewer changes must be a list." };
  const changes: ThermomixReviewerChange[] = [];
  const seen = new Set<number>();
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      return { ok: false, error: "Each reviewer change must be an object." };
    }
    const raw = item as Record<string, unknown>;
    if (!Number.isInteger(raw.stepIndex) || (raw.stepIndex as number) < 0) {
      return { ok: false, error: "Each reviewer change needs a whole stepIndex." };
    }
    const stepIndex = raw.stepIndex as number;
    if (expectedStepCount !== undefined && stepIndex >= expectedStepCount) {
      return { ok: false, error: `Reviewer change step ${stepIndex} is out of range.` };
    }
    if (seen.has(stepIndex)) {
      return { ok: false, error: `Step ${stepIndex} has duplicate reviewer changes.` };
    }
    seen.add(stepIndex);
    if (!Array.isArray(raw.fields) || !raw.fields.length) {
      return { ok: false, error: "Each reviewer change needs at least one field." };
    }
    const fields: ThermomixReviewerField[] = [];
    for (const field of raw.fields) {
      if (
        typeof field !== "string" ||
        !(FULL_SNAPSHOT_KEYS as string[]).includes(field) ||
        fields.includes(field as ThermomixReviewerField)
      ) {
        return { ok: false, error: "Reviewer change fields are not valid." };
      }
      fields.push(field as ThermomixReviewerField);
    }
    if (!raw.draft || typeof raw.draft !== "object" || Array.isArray(raw.draft)) {
      return { ok: false, error: "Each reviewer change needs the draft values." };
    }
    const rawDraft = raw.draft as Record<string, unknown>;
    const draft: ThermomixReviewerSnapshot = {};
    for (const key of BARE_TECHNIQUE_KEYS) {
      if (rawDraft[key] === undefined || rawDraft[key] === null || rawDraft[key] === "") continue;
      const parsed = parseTechniqueSetting({ [key]: rawDraft[key] });
      if (!parsed.ok) return { ok: false, error: "Reviewer draft values are not valid." };
      (draft as Record<string, unknown>)[key] = parsed.setting[key];
    }
    if ("techniqueId" in rawDraft) {
      if (rawDraft.techniqueId === null) draft.techniqueId = null;
      else if (typeof rawDraft.techniqueId === "string" && rawDraft.techniqueId.trim()) {
        draft.techniqueId = rawDraft.techniqueId.trim();
      } else {
        return { ok: false, error: "Reviewer draft values are not valid." };
      }
    }
    if ("note" in rawDraft && rawDraft.note !== null && rawDraft.note !== undefined) {
      if (typeof rawDraft.note !== "string") {
        return { ok: false, error: "Reviewer draft values are not valid." };
      }
      draft.note = rawDraft.note;
    }
    if (
      "ingredientRefs" in rawDraft &&
      rawDraft.ingredientRefs !== null &&
      rawDraft.ingredientRefs !== undefined
    ) {
      if (
        !Array.isArray(rawDraft.ingredientRefs) ||
        !rawDraft.ingredientRefs.every((ref) => Number.isInteger(ref) && (ref as number) >= 0)
      ) {
        return { ok: false, error: "Reviewer draft values are not valid." };
      }
      draft.ingredientRefs = rawDraft.ingredientRefs as number[];
    }
    if ("flags" in rawDraft && rawDraft.flags !== null && rawDraft.flags !== undefined) {
      if (!Array.isArray(rawDraft.flags)) {
        return { ok: false, error: "Reviewer draft values are not valid." };
      }
      const flags: ThermomixFlag[] = [];
      for (const flag of rawDraft.flags) {
        if (!flag || typeof flag !== "object" || Array.isArray(flag)) {
          return { ok: false, error: "Reviewer draft values are not valid." };
        }
        const rawFlag = flag as Record<string, unknown>;
        if (
          typeof rawFlag.code !== "string" ||
          typeof rawFlag.message !== "string" ||
          (rawFlag.severity !== "info" &&
            rawFlag.severity !== "warning" &&
            rawFlag.severity !== "error")
        ) {
          return { ok: false, error: "Reviewer draft values are not valid." };
        }
        flags.push({
          code: rawFlag.code,
          severity: rawFlag.severity,
          message: rawFlag.message,
        });
      }
      draft.flags = flags;
    }
    if ("subSteps" in rawDraft && rawDraft.subSteps !== null && rawDraft.subSteps !== undefined) {
      const parsedSubs = parseThermomixSubStepsInput(rawDraft.subSteps);
      if (!parsedSubs.ok) return { ok: false, error: "Reviewer draft values are not valid." };
      draft.subSteps = parsedSubs.subSteps.map((sub) => ({
        techniqueId: sub.techniqueId ?? "",
        ...(sub.timeSec !== undefined ? { timeSec: sub.timeSec } : {}),
        ...(sub.temperature !== undefined ? { temperature: sub.temperature } : {}),
        ...(sub.speed !== undefined ? { speed: sub.speed } : {}),
        ...(sub.reverse !== undefined ? { reverse: sub.reverse } : {}),
        ...(sub.mode !== undefined ? { mode: sub.mode } : {}),
        ...(sub.accessory !== undefined ? { accessory: sub.accessory } : {}),
        ...(sub.turboPulseSec !== undefined ? { turboPulseSec: sub.turboPulseSec } : {}),
        ...(sub.text !== undefined ? { text: sub.text } : {}),
        ...(sub.note !== undefined ? { note: sub.note } : {}),
        flags: [],
      }));
    }
    const reason =
      typeof raw.reason === "string" && raw.reason.trim()
        ? raw.reason.trim().slice(0, 300)
        : "Reviewer correction";
    changes.push({ stepIndex, fields, draft, reason });
  }
  return { ok: true, changes };
}
