import type { Ingredient, MeasurementRegion, ParsedRecipe, RecipeInput } from "@ladlelink/types";
import { normalisePhotoList, photoCoverFields } from "@ladlelink/types";
import { isMeasurementRegion, normalizeCountryCode } from "@ladlelink/units";
import { cleanIngredientForStorage } from "../data/recipe-validation";
import { splitTags } from "./recipe-form";

/** The review draft after the servings field has been validated. */
export type DraftForSave = Omit<ParsedRecipe, "servings"> & {
  servings: number;
  measurementRegion?: MeasurementRegion | null;
  measurementCountry?: string | null;
  /** Ordered photos kept in the review; falls back to `photoUrl` when absent. */
  photos?: string[];
  /** Reimport draft marker and stored tags it started with. */
  reimportOf?: string;
  keptTags?: string[];
};

function tagsUnchanged(a: string[] | undefined, b: string[] | undefined): boolean {
  if (!a || !b || a.length !== b.length) return false;
  return a.every((tag, index) => tag === b[index]);
}

/** Map a reviewed import draft to the recipe that gets saved (keeps chosen photos in order). */
export function recipeInputFromDraft(
  draft: DraftForSave,
  ingredients: Ingredient[],
  steps: string[]
): RecipeInput {
  const photos = Array.isArray(draft.photos)
    ? normalisePhotoList(draft.photos)
    : draft.photoUrl
      ? [draft.photoUrl]
      : [];
  const cover = photoCoverFields(photos);
  const input: RecipeInput = {
    title: draft.title,
    servings: draft.servings,
    ingredients: ingredients.map(cleanIngredientForStorage),
    steps,
    sections: draft.sections?.filter(
      (s) => s.at <= (s.kind === "steps" ? steps.length : ingredients.length)
    ),
    tags:
      draft.reimportOf && draft.keptTags && tagsUnchanged(draft.tags, draft.keptTags)
        ? [...draft.keptTags]
        : splitTags(draft.tags ?? []),
    notes: draft.notes ?? null,
    photos,
    photoPath: cover.photoPath,
    imageUrl: cover.imageUrl,
    sourceUrl: draft.sourceUrl || null,
  };
  if (draft.measurementRegion !== undefined) {
    input.measurementRegion = isMeasurementRegion(draft.measurementRegion)
      ? draft.measurementRegion
      : null;
  }
  if (draft.measurementCountry !== undefined) {
    input.measurementCountry = normalizeCountryCode(draft.measurementCountry);
  }
  return input;
}
