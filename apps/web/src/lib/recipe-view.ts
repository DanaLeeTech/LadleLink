import type { MeasurementPrefs, MeasurementRegion, ProduceSize, Recipe } from "@ladlelink/types";
import { scaleRecipeIngredients, type ScaledIngredient } from "@ladlelink/scaling";
import {
  convertIngredientsForRegion,
  defaultRecipeRegionFor,
  displayRegionFor,
  isAsEnteredIngredient,
  isMeasurementRegion,
} from "@ladlelink/units";

export interface RecipeRegionView {
  displayRegion: MeasurementRegion;
  recipeRegion: MeasurementRegion;
  regionDiffers: boolean;
}

export function recipeRegionView(
  recipe: Pick<Recipe, "measurementRegion"> | null | undefined,
  prefs: MeasurementPrefs
): RecipeRegionView {
  const displayRegion = displayRegionFor(prefs);
  const recipeRegion =
    recipe && isMeasurementRegion(recipe.measurementRegion)
      ? recipe.measurementRegion
      : defaultRecipeRegionFor(prefs);
  return {
    displayRegion,
    recipeRegion,
    regionDiffers: Boolean(recipe && recipeRegion !== displayRegion),
  };
}

export interface ViewIngredientsOptions {
  unitOverrides?: Record<number, string>;
  sizeOverrides?: Record<number, ProduceSize>;
  showOriginal?: boolean;
}

/**
 * Ingredients as shown in the reader, cooking mode and recipe-card export:
 * region conversion, then servings scaling, then preferred default units and overrides.
 * Show original skips region conversion and default units (authored amounts only).
 */
export function viewIngredients(
  recipe: Recipe,
  prefs: MeasurementPrefs,
  targetServings: number,
  options: ViewIngredientsOptions = {}
): ScaledIngredient[] {
  const { displayRegion, recipeRegion, regionDiffers } = recipeRegionView(recipe, prefs);
  const showingOriginal = regionDiffers && Boolean(options.showOriginal);
  const preserve = recipe.ingredients.map(
    (ing, index) =>
      options.unitOverrides?.[index] === undefined &&
      !ing.displayUnit &&
      isAsEnteredIngredient(ing, prefs)
  );
  const regionIngredients =
    regionDiffers && !showingOriginal
      ? convertIngredientsForRegion(recipe.ingredients, recipeRegion, displayRegion, prefs, {
          preserve,
        })
      : recipe.ingredients;
  const scaled = scaleRecipeIngredients(regionIngredients, recipe.servings, targetServings, {
    prefs,
    unitOverrides: options.unitOverrides,
    sizeOverrides: options.sizeOverrides,
    applyPreferredUnits: !showingOriginal,
    ...(showingOriginal ? { sourceRegion: recipeRegion } : {}),
  });
  if (!showingOriginal) return scaled;
  // Show original displays the authored compound parts ("⅓ cup + 2 tbsp") when present.
  return scaled.map((ing, index) => {
    const combinedFrom = recipe.ingredients[index]?.combinedFrom;
    return combinedFrom ? { ...ing, displayQuantity: combinedFrom, unit: "" } : ing;
  });
}
