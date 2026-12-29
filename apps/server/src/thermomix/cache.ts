import { createHash } from "node:crypto";
import type {
  MeasurementPrefs,
  Recipe,
  ThermomixConversion,
  ThermomixReviewerSettings,
} from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS } from "@ladlelink/types";
import { canonicalizeUnit, displayRegionFor, normaliseMeasurementPrefs } from "@ladlelink/units";
import { REVIEWER_PROMPT_VERSION } from "./reviewer.js";

export type RecipeHashInput = Pick<Recipe, "title" | "servings" | "ingredients" | "steps"> & {
  sections?: Recipe["sections"];
  measurementRegion?: Recipe["measurementRegion"];
};

export interface ThermomixVersions {
  recipeHash: string;
  promptVersion: string;
  profileVersion: string;
  libraryVersion: string;
  reviewerKey: string;
  reviewerPromptVersion: string;
}

export const OLDER_SETTINGS_MESSAGE = "Conversion was made with older settings.";

/** Cache key for reviewer settings: on/off, provider, model, base URL and key source. */
export function reviewerCacheKey(reviewer: ThermomixReviewerSettings | undefined): string {
  if (!reviewer?.enabled) return "";
  return [
    "on",
    reviewer.provider,
    reviewer.model,
    (reviewer.baseUrl ?? "").trim(),
    reviewer.useMainKey ? "main-key" : "own-key",
  ].join("|");
}

/** Reviewer prompt version only affects the cache while the reviewer is on. */
export function reviewerPromptVersionFor(reviewer: ThermomixReviewerSettings | undefined): string {
  return reviewer?.enabled ? REVIEWER_PROMPT_VERSION : "";
}

function stableStringify(value: unknown): string {
  if (value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/** Effective unit preference: changing any of these changes the converted step amounts. */
export function thermomixMeasurementKey(prefs?: Partial<MeasurementPrefs> | null): string {
  const normalised = normaliseMeasurementPrefs(prefs ?? DEFAULT_MEASUREMENT_PREFS);
  const dryPreferredUnit =
    canonicalizeUnit(normalised.dryPreferredUnit) === "none"
      ? "g"
      : canonicalizeUnit(normalised.dryPreferredUnit);
  const wetCanonical = canonicalizeUnit(normalised.wetPreferredUnit);
  const wetPreferredUnit = wetCanonical === "g" || wetCanonical === "none" ? "ml" : wetCanonical;
  return [
    displayRegionFor(normalised),
    dryPreferredUnit,
    wetPreferredUnit,
    normalised.massSystem,
    normalised.volumeSystem,
  ].join("|");
}

/**
 * Hash of the recipe fields and measurement preference a conversion depends on:
 * title, servings, ingredients, steps, sections, recipe region and unit prefs.
 */
export function thermomixRecipeHash(
  recipe: RecipeHashInput,
  prefs?: Partial<MeasurementPrefs> | null
): string {
  const payload = {
    title: recipe.title,
    servings: recipe.servings,
    ingredients: recipe.ingredients,
    steps: recipe.steps,
    sections: recipe.sections ?? [],
    measurementRegion: recipe.measurementRegion ?? "",
    measurement: thermomixMeasurementKey(prefs),
  };
  return createHash("sha256").update(stableStringify(payload)).digest("hex");
}

export function isConversionCurrent(
  conversion: Pick<
    ThermomixConversion,
    | "recipeHash"
    | "promptVersion"
    | "profileVersion"
    | "libraryVersion"
    | "reviewerKey"
    | "reviewerPromptVersion"
  >,
  versions: ThermomixVersions
): boolean {
  return (
    conversion.recipeHash === versions.recipeHash &&
    conversion.promptVersion === versions.promptVersion &&
    conversion.profileVersion === versions.profileVersion &&
    conversion.libraryVersion === versions.libraryVersion &&
    (conversion.reviewerKey ?? "") === versions.reviewerKey &&
    (conversion.reviewerPromptVersion ?? "") === versions.reviewerPromptVersion
  );
}

/** Human-readable list of what changed since a conversion was made. */
export function conversionOutdatedReasons(
  conversion: Pick<
    ThermomixConversion,
    | "recipeHash"
    | "promptVersion"
    | "profileVersion"
    | "libraryVersion"
    | "reviewerKey"
    | "reviewerPromptVersion"
  >,
  versions: ThermomixVersions
): string[] {
  const reasons: string[] = [];
  if (conversion.recipeHash !== versions.recipeHash) reasons.push("the recipe changed");
  if (conversion.promptVersion !== versions.promptVersion) reasons.push("the prompt changed");
  if (conversion.profileVersion !== versions.profileVersion)
    reasons.push("the model profile changed");
  if (conversion.libraryVersion !== versions.libraryVersion)
    reasons.push("the technique library changed");
  if ((conversion.reviewerKey ?? "") !== versions.reviewerKey)
    reasons.push("the reviewer settings changed");
  if ((conversion.reviewerPromptVersion ?? "") !== versions.reviewerPromptVersion)
    reasons.push("the reviewer prompt changed");
  return reasons;
}
