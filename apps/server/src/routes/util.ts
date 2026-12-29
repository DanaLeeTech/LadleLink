import { Router } from "express";
import type { Ingredient, MeasurementPrefs, Recipe } from "@ladlelink/types";
import {
  DEFAULT_MEASUREMENT_PREFS,
  normalisePhotoList,
  photoCoverFields,
  repairSections,
  resolveStoredPhotos,
} from "@ladlelink/types";
import { validateCardThemes } from "@ladlelink/types";
import { scaleRecipe } from "@ladlelink/scaling";
import {
  convertIngredient,
  convertIngredientsForRegion,
  displayRegionFor,
  isAsEnteredIngredient,
  isMeasurementRegion,
  legacyPrefsForRegion,
  normaliseMeasurementPrefs,
  normalizeCountryCode,
  oldUnitDefaultsForMissingFields,
} from "@ladlelink/units";
import type { RecipeStore } from "../db/store.js";

export function utilRouter(store: RecipeStore): Router {
  const router = Router();

  router.post("/scale", (req, res) => {
    const recipe = req.body?.recipe as Pick<Recipe, "servings" | "ingredients"> | undefined;
    const targetServings = Number(req.body?.targetServings);
    const prefs = normaliseMeasurementPrefs({
      ...store.getMeasurementPrefs(),
      ...(req.body?.prefs ?? {}),
    });
    const applyPreferredUnits = Boolean(req.body?.applyPreferredUnits);
    const unitOverrides = req.body?.unitOverrides as Record<number, string> | undefined;
    const recipeRegion = isMeasurementRegion(req.body?.recipeRegion)
      ? req.body.recipeRegion
      : undefined;

    if (!recipe || !Array.isArray(recipe.ingredients) || !(recipe.servings > 0)) {
      res.status(400).json({ error: "recipe with servings and ingredients is required" });
      return;
    }
    if (!(targetServings > 0)) {
      res.status(400).json({ error: "targetServings must be > 0" });
      return;
    }

    let ingredients = recipe.ingredients;
    if (recipeRegion) {
      const displayRegion = displayRegionFor(prefs);
      if (recipeRegion !== displayRegion) {
        const preserve = ingredients.map(
          (ing, index) =>
            unitOverrides?.[index] === undefined &&
            !ing.displayUnit &&
            isAsEnteredIngredient(ing, prefs)
        );
        ingredients = convertIngredientsForRegion(ingredients, recipeRegion, displayRegion, prefs, {
          preserve,
        });
      }
    }

    const result = scaleRecipe({ ...recipe, ingredients }, targetServings, {
      prefs,
      applyPreferredUnits,
      unitOverrides,
    });
    res.json(result);
  });

  router.post("/convert", (req, res) => {
    const ingredient = req.body?.ingredient as Ingredient | undefined;
    const targetUnit = req.body?.targetUnit as string | undefined;
    const prefs = normaliseMeasurementPrefs({
      ...store.getMeasurementPrefs(),
      ...(req.body?.prefs ?? {}),
    });
    const recipeRegion = isMeasurementRegion(req.body?.recipeRegion)
      ? req.body.recipeRegion
      : undefined;

    if (!ingredient || typeof ingredient.name !== "string") {
      res.status(400).json({ error: "ingredient is required" });
      return;
    }
    if (!targetUnit) {
      res.status(400).json({ error: "targetUnit is required" });
      return;
    }

    const result = convertIngredient(ingredient, targetUnit, prefs, {
      sourceRegion: recipeRegion,
    });
    res.json(result);
  });

  router.get("/settings/measurement", (_req, res) => {
    res.json(store.getMeasurementPrefs());
  });

  router.put("/settings/measurement", (req, res) => {
    const body = (
      req.body && typeof req.body === "object" ? req.body : {}
    ) as Partial<MeasurementPrefs>;
    const next = nextMeasurementPrefs(body, store.getMeasurementPrefs());
    res.json(store.setMeasurementPrefs(next));
  });

  router.get("/settings/card-themes", (_req, res) => {
    res.json(store.getCardThemes());
  });

  router.put("/settings/card-themes", (req, res) => {
    const result = validateCardThemes(req.body);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.json(store.setCardThemes(result.themes));
  });

  router.get("/export", (_req, res) => {
    const payload = store.exportAll();
    res.setHeader("Content-Disposition", 'attachment; filename="ladlelink-export.json"');
    res.json(payload);
  });

  router.post("/import", (req, res) => {
    const payload = req.body;
    if (!payload || payload.version !== 1 || !Array.isArray(payload.recipes)) {
      res.status(400).json({ error: "Invalid export payload" });
      return;
    }
    // Same rules as the browser import: skip rows that would render a blank page.
    const sanitized = payload.recipes.map((value: unknown) => sanitizeImportedRecipe(value));
    const recipes = sanitized.filter((recipe: Recipe | null): recipe is Recipe => recipe !== null);
    const reasons = sanitized.flatMap((recipe: Recipe | null, index: number) =>
      recipe ? [] : [`Skipped #${index + 1}: missing or invalid fields.`]
    );
    const mode = req.query.mode === "replace" ? "replace" : "merge";
    // Never wipe the library for a file with nothing importable in it.
    const result =
      mode === "replace" && !recipes.length
        ? { imported: 0 }
        : store.importAll({ ...payload, recipes }, mode);
    res.json({ ...result, skipped: reasons.length, reasons });
  });

  return router;
}

/**
 * Merge an incoming PUT (possibly from an older client that sends only the old
 * cup fields) without wiping defaultRecipeRegion or accepting unknown regions.
 */
export function nextMeasurementPrefs(
  body: Partial<MeasurementPrefs>,
  current: MeasurementPrefs
): MeasurementPrefs {
  const merged: Partial<MeasurementPrefs> = {
    ...DEFAULT_MEASUREMENT_PREFS,
    ...current,
    ...body,
    ...oldUnitDefaultsForMissingFields(current, body),
  };
  // Older clients send only the old cup fields: map them to a display group.
  if (!isMeasurementRegion(body.displayRegion)) {
    const legacy = { ...merged, displayRegion: undefined };
    delete legacy.displayRegion;
    merged.displayRegion = displayRegionFor(legacy);
  }
  // An older client that omits defaultRecipeRegion must not wipe our saved one.
  if (!isMeasurementRegion(body.defaultRecipeRegion)) {
    merged.defaultRecipeRegion = isMeasurementRegion(current.defaultRecipeRegion)
      ? current.defaultRecipeRegion
      : merged.displayRegion;
  }
  const next = normaliseMeasurementPrefs(merged);
  next.displayRegion = displayRegionFor(next);
  next.defaultRecipeRegion = isMeasurementRegion(merged.defaultRecipeRegion)
    ? merged.defaultRecipeRegion
    : next.displayRegion;
  if (next.displayRegion) Object.assign(next, legacyPrefsForRegion(next.displayRegion));
  return next;
}

/** Required fields, non-blank title and ingredient names, and something to render. */
function isImportableRecipe(value: unknown): value is Recipe {
  if (typeof value !== "object" || value === null) return false;
  const r = value as Partial<Recipe>;
  return (
    typeof r.id === "string" &&
    r.id.trim() !== "" &&
    typeof r.title === "string" &&
    r.title.trim() !== "" &&
    typeof r.servings === "number" &&
    Number.isFinite(r.servings) &&
    r.servings > 0 &&
    typeof r.createdAt === "string" &&
    typeof r.updatedAt === "string" &&
    Array.isArray(r.steps) &&
    r.steps.length > 0 &&
    r.steps.every((step) => typeof step === "string") &&
    Array.isArray(r.ingredients) &&
    r.ingredients.length > 0 &&
    r.ingredients.every(
      (ingredient) =>
        typeof ingredient === "object" &&
        ingredient !== null &&
        typeof ingredient.quantity === "number" &&
        Number.isFinite(ingredient.quantity) &&
        typeof ingredient.name === "string" &&
        ingredient.name.trim() !== "" &&
        typeof ingredient.unit === "string"
    )
  );
}

const OPTIONAL_TEXT_FIELDS = ["notes", "photoPath", "imageUrl", "sourceUrl"] as const;

/**
 * Same as the browser import: drop junk optional fields rather than storing them.
 * Required fields stay untouched so isImportableRecipe decides validity.
 */
export function sanitizeImportedRecipe(value: unknown): Recipe | null {
  if (!isImportableRecipe(value)) return null;
  const recipe: Recipe = {
    ...value,
    tags: Array.isArray(value.tags)
      ? value.tags.filter((tag: unknown) => typeof tag === "string")
      : [],
  };
  const sections = repairSections(value.sections, value.ingredients.length, value.steps.length);
  if (sections.length) recipe.sections = sections;
  else delete recipe.sections;
  recipe.ingredients = value.ingredients.map((ingredient) => {
    if (!ingredient || typeof ingredient !== "object" || Array.isArray(ingredient))
      return ingredient;
    const rest = { ...(ingredient as unknown as Record<string, unknown>) };
    delete rest.combinedParts;
    if (typeof rest.combinedFrom === "string" && rest.combinedFrom.trim()) {
      rest.combinedFrom = rest.combinedFrom.trim();
    } else {
      delete rest.combinedFrom;
    }
    return rest as unknown as (typeof recipe.ingredients)[number];
  });
  for (const field of OPTIONAL_TEXT_FIELDS) {
    const fieldValue = recipe[field];
    if (fieldValue !== undefined && fieldValue !== null && typeof fieldValue !== "string") {
      delete recipe[field];
    }
  }
  if (Array.isArray(value.photos)) {
    const photos = normalisePhotoList(value.photos);
    recipe.photos = photos;
    const cover = photoCoverFields(photos);
    if (cover.photoPath) recipe.photoPath = cover.photoPath;
    else delete recipe.photoPath;
    if (cover.imageUrl) recipe.imageUrl = cover.imageUrl;
    else delete recipe.imageUrl;
  } else {
    const photos = resolveStoredPhotos(undefined, recipe.photoPath, recipe.imageUrl);
    if (photos.length) {
      recipe.photos = photos;
      const cover = photoCoverFields(photos);
      if (cover.photoPath) recipe.photoPath = cover.photoPath;
      else delete recipe.photoPath;
      if (cover.imageUrl) recipe.imageUrl = cover.imageUrl;
      else delete recipe.imageUrl;
    }
  }
  if (recipe.measurementRegion !== undefined && recipe.measurementRegion !== null) {
    if (!isMeasurementRegion(recipe.measurementRegion)) delete recipe.measurementRegion;
  }
  if (recipe.measurementCountry !== undefined && recipe.measurementCountry !== null) {
    const country = normalizeCountryCode(recipe.measurementCountry);
    if (country) recipe.measurementCountry = country;
    else delete recipe.measurementCountry;
  }
  return recipe;
}
