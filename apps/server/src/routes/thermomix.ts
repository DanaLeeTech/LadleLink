import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { Router } from "express";
import { randomUUID } from "node:crypto";
import type {
  Ingredient,
  Recipe,
  ThermomixConversion,
  ThermomixConversionDraft,
  ThermomixCustomTechnique,
  ThermomixModel,
  ThermomixReviewerOutcome,
  ThermomixSettings,
  ThermomixSettingsResponse,
  ThermomixStepSetting,
} from "@ladlelink/types";
import {
  THERMOMIX_MODELS,
  THERMOMIX_PROVIDERS,
  isThermomixModel,
  isThermomixProvider,
  orderModelFinderResult,
  type ThermomixProvider,
} from "@ladlelink/types";
import { isMeasurementRegion } from "@ladlelink/units";
import type { RecipeStore } from "../db/store.js";
import {
  AskChangeError,
  askThermomixChange,
  classifyAskChangeError,
  normaliseAskChangeSteps,
} from "../thermomix/ask-change.js";
import { testAiConnection } from "../thermomix/ai/index.js";
import type { AiFetch } from "../thermomix/ai/index.js";
import {
  OLDER_SETTINGS_MESSAGE,
  conversionOutdatedReasons,
  isConversionCurrent,
  reviewerCacheKey,
  reviewerPromptVersionFor,
  thermomixRecipeHash,
  type ThermomixVersions,
} from "../thermomix/cache.js";
import {
  createCookidooAdapter,
  translateCookidooError,
  type CookidooAdapter,
  type CookidooAdapterConfig,
} from "../thermomix/cookidoo/index.js";
import { convertRecipe } from "../thermomix/convert.js";
import { estimateModelFinder, runModelFinder } from "../thermomix/model-finder.js";
import {
  createModelFinderJobService,
  type ModelFinderJobRunner,
} from "../thermomix/model-finder-job.js";
import {
  buildTechniqueLibrary,
  resolveTechnique,
  type TechniqueLibrary,
} from "../thermomix/library.js";
import { formatIngredientForThermomix } from "../thermomix/prompt.js";
import {
  normaliseThermomixPrefs,
  preferredIngredientAmount,
  stepSourceTexts,
  thermomixSourceRegion,
} from "../thermomix/ingredients.js";
import type { MeasurementPrefs } from "@ladlelink/types";
import { getProfiles, profileVersion } from "../thermomix/profiles.js";
import { PROMPT_VERSION } from "../thermomix/prompt.js";
import { parseReviewerChangesInput } from "../thermomix/reviewer.js";
import type { ThermomixReviewerSettings } from "@ladlelink/types";
import {
  maskThermomixSecret,
  scrubThermomixSecrets,
  validateThermomixSettingsUpdate,
} from "../thermomix/settings.js";
import {
  parseTechniqueSetting,
  parseThermomixStepsInput,
  resolveThermomixStepTechniques,
  validateThermomixSteps,
} from "../thermomix/validate.js";

export interface ThermomixRouterOptions {
  fetchImpl?: AiFetch;
  fallbackState?: Set<string>;
  cookidooFactory?: (config: CookidooAdapterConfig) => CookidooAdapter;
  /** Enables deterministic mock fixtures for tests only. */
  askChangeFixtures?: boolean;
  /** Test seam for the background Find best models job. */
  modelFinderRunner?: ModelFinderJobRunner;
}

function settingsResponse(store: RecipeStore): ThermomixSettingsResponse {
  const settings = store.getThermomixSettings();
  const cookidooPassword = store.getThermomixSecret("cookidooPassword");
  const aiProviderKeys = store.getThermomixProviderKeyStates("ai");
  const reviewerProviderKeys = store.getThermomixProviderKeyStates("reviewer");
  return {
    ...settings,
    aiApiKey: aiProviderKeys[settings.aiProvider] ?? { saved: false },
    cookidooPassword: maskThermomixSecret(cookidooPassword),
    reviewerApiKey: reviewerProviderKeys[settings.reviewer.provider] ?? { saved: false },
    aiProviderKeys,
    reviewerProviderKeys,
  };
}

const TEST_FORBIDDEN_KEY_FIELDS = new Set([
  "apikey",
  "aiapikey",
  "reviewerapikey",
  "key",
  "secret",
  "password",
  "value",
  "token",
  "authorization",
]);

function containsSecretField(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  if (Array.isArray(value)) return value.some(containsSecretField);
  return Object.entries(value as Record<string, unknown>).some(
    ([name, child]) =>
      TEST_FORBIDDEN_KEY_FIELDS.has(name.toLowerCase()) || containsSecretField(child)
  );
}

/** Optional test-body overrides use the same validation rules as saving settings. */
function testSettingsFromBody(
  body: unknown,
  current: ThermomixSettings
): { ok: true; settings: ThermomixSettings } | { ok: false; error: string } {
  if (body === undefined || body === null) return { ok: true, settings: current };
  if (typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Test settings must be an object." };
  }
  if (Object.keys(body).length === 0) return { ok: true, settings: current };
  if (containsSecretField(body)) {
    return { ok: false, error: "API keys are not accepted in connection tests." };
  }
  return validateThermomixSettingsUpdate(body, current);
}

type ConvertibleRecipe = Pick<Recipe, "title" | "servings" | "ingredients" | "steps"> & {
  sections?: Recipe["sections"];
  measurementRegion?: Recipe["measurementRegion"];
};

function readRecipeForConversion(value: unknown): ConvertibleRecipe | { error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return { error: "Recipe must be an object." };
  }
  const recipe = value as Partial<Recipe>;
  if (typeof recipe.title !== "string") return { error: "Recipe title is required." };
  if (
    typeof recipe.servings !== "number" ||
    !Number.isFinite(recipe.servings) ||
    recipe.servings <= 0
  ) {
    return { error: "Recipe servings must be greater than zero." };
  }
  if (
    !Array.isArray(recipe.steps) ||
    recipe.steps.length === 0 ||
    !recipe.steps.every((step) => typeof step === "string")
  ) {
    return { error: "Recipe needs at least one step." };
  }
  if (
    !Array.isArray(recipe.ingredients) ||
    !recipe.ingredients.every(
      (ingredient): ingredient is Ingredient =>
        Boolean(ingredient) &&
        typeof ingredient === "object" &&
        typeof (ingredient as Ingredient).name === "string" &&
        typeof (ingredient as Ingredient).quantity === "number" &&
        typeof (ingredient as Ingredient).unit === "string"
    )
  ) {
    return { error: "Recipe ingredients are not valid." };
  }
  return {
    title: recipe.title,
    servings: recipe.servings,
    ingredients: recipe.ingredients,
    steps: recipe.steps,
    ...(Array.isArray(recipe.sections) ? { sections: recipe.sections } : {}),
    ...(isMeasurementRegion(recipe.measurementRegion)
      ? { measurementRegion: recipe.measurementRegion }
      : {}),
  };
}

function currentLibrary(store: RecipeStore): TechniqueLibrary {
  return buildTechniqueLibrary(
    store.listThermomixOverrides(),
    store.listThermomixCustomTechniques()
  );
}

function versionsFor(
  recipe: Pick<
    Recipe,
    "title" | "servings" | "ingredients" | "steps" | "sections" | "measurementRegion"
  >,
  library: TechniqueLibrary,
  reviewer: ThermomixReviewerSettings | undefined,
  measurementPrefs: ReturnType<RecipeStore["getMeasurementPrefs"]>
): ThermomixVersions {
  return {
    recipeHash: thermomixRecipeHash(recipe, measurementPrefs),
    promptVersion: PROMPT_VERSION,
    profileVersion,
    libraryVersion: library.libraryVersion,
    reviewerKey: reviewerCacheKey(reviewer),
    reviewerPromptVersion: reviewerPromptVersionFor(reviewer),
  };
}

function addNeedsSettingsFlags(steps: ThermomixStepSetting[]): ThermomixStepSetting[] {
  return steps.map((step) => {
    if (step.techniqueId !== null) return step;
    if (step.flags.some((flag) => flag.code === "needs_settings")) return step;
    return {
      ...step,
      flags: [
        { code: "needs_settings", severity: "warning", message: "Needs settings" },
        ...step.flags,
      ],
    };
  });
}

function draftFromConversion(
  conversion: ThermomixConversion,
  cached: boolean
): ThermomixConversionDraft & { recipeId: string; recipeHash: string } {
  return {
    recipeId: conversion.recipeId,
    model: conversion.model,
    steps: conversion.steps,
    recipeHash: conversion.recipeHash,
    flags: conversion.steps.flatMap((step) => step.flags),
    promptVersion: conversion.promptVersion,
    profileVersion: conversion.profileVersion,
    libraryVersion: conversion.libraryVersion,
    ...(conversion.reviewer ? { reviewer: conversion.reviewer } : {}),
    aiProvider: conversion.aiProvider,
    aiModel: conversion.aiModel,
    cached,
  };
}

function errorMessage(err: unknown, fallback: string): string {
  return err instanceof Error && err.message ? err.message : fallback;
}

export function thermomixRouter(store: RecipeStore, options: ThermomixRouterOptions = {}): Router {
  const router = Router();
  const fetchImpl = options.fetchImpl;
  const fallbackState = options.fallbackState ?? new Set<string>();
  const cookidooFactory = options.cookidooFactory ?? createCookidooAdapter;
  const askChangeFixtureMode =
    options.askChangeFixtures === true ||
    (process.env.THERMOMIX_ASK_CHANGE_FIXTURES === "1" &&
      (process.env.NODE_ENV === "test" || process.env.THERMOMIX_SANDBOX === "1"));
  const modelFinderRunner = options.modelFinderRunner ?? runModelFinder;
  const modelFinderJobs = createModelFinderJobService(store, modelFinderRunner);

  function requireEnabled(res: import("express").Response) {
    const settings = store.getThermomixSettings();
    if (!settings.enabled) {
      res.status(400).json({ error: "Thermomix is turned off. Turn it on in Settings." });
      return null;
    }
    return settings;
  }

  function resolveModel(
    value: unknown,
    fallback: ThermomixModel,
    res: import("express").Response
  ): ThermomixModel | null {
    if (value === undefined || value === null || value === "") return fallback;
    if (!isThermomixModel(value)) {
      res.status(400).json({
        error: `Thermomix model must be one of ${THERMOMIX_MODELS.join(", ")}.`,
      });
      return null;
    }
    return value;
  }

  function cookidooContext(res: import("express").Response) {
    const settings = requireEnabled(res);
    if (!settings) return null;
    if (!settings.cookidooEnabled) {
      res.status(400).json({ error: "Cookidoo is turned off. Enable it in Settings." });
      return null;
    }
    if (!settings.cookidooEmail) {
      res.status(400).json({ error: "Add your Cookidoo email in Settings." });
      return null;
    }
    const password = store.getThermomixSecret("cookidooPassword");
    if (!password) {
      res.status(400).json({ error: "Save your Cookidoo password in Settings." });
      return null;
    }
    return { settings, password };
  }

  router.get("/settings", (_req, res) => {
    res.json(settingsResponse(store));
  });

  router.put("/settings", (req, res) => {
    const current = store.getThermomixSettings();
    const result = validateThermomixSettingsUpdate(req.body, current);
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    store.setThermomixSettings(result.settings);
    res.json(settingsResponse(store));
  });

  function requestedProvider(
    provider: unknown,
    res: import("express").Response
  ): ThermomixProvider | null {
    if (isThermomixProvider(provider)) return provider;
    res.status(400).json({
      error: `AI provider must be one of ${THERMOMIX_PROVIDERS.join(", ")}.`,
    });
    return null;
  }

  function saveSecret(
    req: import("express").Request,
    res: import("express").Response,
    kind: "ai" | "reviewer",
    provider: ThermomixProvider
  ) {
    const value = req.body?.value;
    if (typeof value !== "string" || value.trim() === "") {
      res.status(400).json({
        error:
          kind === "ai" ? "AI API key cannot be empty." : "Reviewer AI API key cannot be empty.",
      });
      return;
    }
    store.setThermomixProviderKey(kind, provider, value);
    res.json(maskThermomixSecret(value));
  }

  // Existing endpoints act on the selected provider.
  router.put("/secrets/ai-key", (req, res) => {
    saveSecret(req, res, "ai", store.getThermomixSettings().aiProvider);
  });

  router.delete("/secrets/ai-key", (_req, res) => {
    store.deleteThermomixProviderKey("ai", store.getThermomixSettings().aiProvider);
    res.json({ saved: false });
  });

  router.put("/secrets/ai-key/:provider", (req, res) => {
    const provider = requestedProvider(req.params.provider, res);
    if (!provider) return;
    saveSecret(req, res, "ai", provider);
  });

  router.delete("/secrets/ai-key/:provider", (req, res) => {
    const provider = requestedProvider(req.params.provider, res);
    if (!provider) return;
    store.deleteThermomixProviderKey("ai", provider);
    res.json({ saved: false });
  });

  router.put("/secrets/cookidoo-password", (req, res) => {
    const value = req.body?.value;
    if (typeof value !== "string" || value.trim() === "") {
      res.status(400).json({ error: "Cookidoo password cannot be empty." });
      return;
    }
    store.setThermomixSecret("cookidooPassword", value);
    res.json(maskThermomixSecret(value));
  });

  router.delete("/secrets/cookidoo-password", (_req, res) => {
    store.deleteThermomixSecret("cookidooPassword");
    res.json({ saved: false });
  });

  router.put("/secrets/reviewer-api-key", (req, res) => {
    saveSecret(req, res, "reviewer", store.getThermomixSettings().reviewer.provider);
  });

  router.delete("/secrets/reviewer-api-key", (_req, res) => {
    store.deleteThermomixProviderKey("reviewer", store.getThermomixSettings().reviewer.provider);
    res.json({ saved: false });
  });

  router.put("/secrets/reviewer-api-key/:provider", (req, res) => {
    const provider = requestedProvider(req.params.provider, res);
    if (!provider) return;
    saveSecret(req, res, "reviewer", provider);
  });

  router.delete("/secrets/reviewer-api-key/:provider", (req, res) => {
    const provider = requestedProvider(req.params.provider, res);
    if (!provider) return;
    store.deleteThermomixProviderKey("reviewer", provider);
    res.json({ saved: false });
  });

  router.post("/models/estimate", async (_req, res) => {
    const settings = requireEnabled(res);
    if (!settings) return;
    const apiKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    if (!apiKey) {
      res.status(400).json({ error: "No AI API key is saved. Add one in Settings." });
      return;
    }
    res.json(await estimateModelFinder(settings, apiKey, fetchImpl ?? globalThis.fetch));
  });

  router.post("/models/find/jobs", (req, res) => {
    const settings = requireEnabled(res);
    if (!settings) return;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      confirm?: unknown;
    };
    if (body.confirm !== true) {
      res.status(400).json({ error: "Confirm the estimated cost before finding the best models." });
      return;
    }
    const apiKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    if (!apiKey) {
      res.status(400).json({ error: "No AI API key is saved. Add one in Settings." });
      return;
    }
    const reviewerApiKey = store.getThermomixProviderKey("reviewer", settings.reviewer.provider);
    const cookidooPassword = store.getThermomixSecret("cookidooPassword");
    const { job, created } = modelFinderJobs.start(
      settings,
      apiKey,
      reviewerApiKey,
      [apiKey, reviewerApiKey ?? "", cookidooPassword ?? ""].filter(Boolean),
      fetchImpl ?? globalThis.fetch
    );
    res.status(created ? 202 : 200).json(job);
  });

  router.get("/models/find/jobs/latest", (_req, res) => {
    res.json({ job: modelFinderJobs.latest() });
  });

  router.get("/models/find/jobs/:id", (req, res) => {
    const job = modelFinderJobs.get(req.params.id);
    if (!job) {
      res.status(404).json({ error: "Job not found." });
      return;
    }
    res.json(job);
  });

  router.post("/models/find", async (req, res) => {
    const settings = requireEnabled(res);
    if (!settings) return;
    const body = (req.body && typeof req.body === "object" ? req.body : {}) as {
      confirm?: unknown;
    };
    if (body.confirm !== true) {
      res.status(400).json({ error: "Confirm the estimated cost before finding the best models." });
      return;
    }
    const apiKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    if (!apiKey) {
      res.status(400).json({ error: "No AI API key is saved. Add one in Settings." });
      return;
    }
    const reviewerApiKey = store.getThermomixProviderKey("reviewer", settings.reviewer.provider);
    try {
      const result = await modelFinderRunner(
        settings,
        apiKey,
        reviewerApiKey,
        fetchImpl ?? globalThis.fetch,
        () => undefined
      );
      res.json(orderModelFinderResult(result));
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not compare models.";
      res.status(502).json({
        error: scrubThermomixSecrets(message, [
          apiKey,
          reviewerApiKey,
          store.getThermomixSecret("cookidooPassword"),
        ]),
      });
    }
  });

  router.get("/profiles", (_req, res) => {
    const profiles = getProfiles();
    const library = currentLibrary(store);
    res.json({
      profileVersion: profiles.profileVersion,
      libraryVersion: library.libraryVersion,
      profiles: profiles.models,
      techniques: library.techniques.map((technique) => ({
        id: technique.id,
        label: technique.label,
        models: technique.models,
        status: technique.status,
      })),
      techniqueSettings: Object.fromEntries(
        library.techniques.map((technique) => [technique.id, technique.settings])
      ),
      overrides: store.listThermomixOverrides(),
      customTechniques: store.listThermomixCustomTechniques(),
    });
  });

  router.get("/overrides", (_req, res) => {
    res.json(store.listThermomixOverrides());
  });

  router.post("/overrides", (req, res) => {
    if (!requireEnabled(res)) return;
    const body = (
      req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}
    ) as Record<string, unknown>;
    if (typeof body.techniqueId !== "string" || !body.techniqueId.trim()) {
      res.status(400).json({ error: "A technique is required." });
      return;
    }
    const techniqueId = body.techniqueId.trim();
    if (!isThermomixModel(body.model)) {
      res.status(400).json({
        error: `Thermomix model must be one of ${THERMOMIX_MODELS.join(", ")}.`,
      });
      return;
    }
    const model = body.model;
    const parsedSettings = parseTechniqueSetting(body.settings);
    if (!parsedSettings.ok) {
      res.status(400).json({ error: parsedSettings.error });
      return;
    }
    const library = currentLibrary(store);
    const technique = resolveTechnique(techniqueId, library);
    if (!technique) {
      res.status(400).json({ error: `Technique “${techniqueId}” is not in the library.` });
      return;
    }
    if (!technique.models.includes(model) || technique.settings[model] === undefined) {
      res.status(400).json({
        error: `Technique “${technique.label}” is not available on ${model}.`,
      });
      return;
    }
    const override = store.saveThermomixOverride(technique.id, model, parsedSettings.setting);
    res.status(201).json({
      override,
      libraryVersion: currentLibrary(store).libraryVersion,
    });
  });

  router.delete("/overrides/:techniqueId", (req, res) => {
    if (!requireEnabled(res)) return;
    const model = req.query.model;
    if (!isThermomixModel(model)) {
      res.status(400).json({
        error: `Thermomix model must be one of ${THERMOMIX_MODELS.join(", ")}.`,
      });
      return;
    }
    const removed = store.deleteThermomixOverride(req.params.techniqueId, model);
    if (!removed) {
      res.status(404).json({ error: "Override not found." });
      return;
    }
    res.json({ removed: true, libraryVersion: currentLibrary(store).libraryVersion });
  });

  router.get("/custom-techniques", (_req, res) => {
    res.json(store.listThermomixCustomTechniques());
  });

  router.post("/custom-techniques", (req, res) => {
    if (!requireEnabled(res)) return;
    const body = (
      req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}
    ) as Record<string, unknown>;
    if (typeof body.label !== "string" || !body.label.trim()) {
      res.status(400).json({ error: "A technique label is required." });
      return;
    }
    const label = body.label.trim();
    if (label.length > 60) {
      res.status(400).json({ error: "Technique label must be 60 characters or fewer." });
      return;
    }
    if (!isThermomixModel(body.model)) {
      res.status(400).json({
        error: `Thermomix model must be one of ${THERMOMIX_MODELS.join(", ")}.`,
      });
      return;
    }
    const model = body.model;
    const parsedSettings = parseTechniqueSetting(body.settings);
    if (!parsedSettings.ok) {
      res.status(400).json({ error: parsedSettings.error });
      return;
    }
    const slug = label
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 30);
    const now = new Date().toISOString();
    const technique: ThermomixCustomTechnique = {
      id: `custom-${slug || "technique"}-${randomUUID().slice(0, 8)}`,
      label,
      models: [model],
      settings: { [model]: parsedSettings.setting },
      status: "custom",
      createdAt: now,
      updatedAt: now,
    };
    store.saveThermomixCustomTechnique(technique);
    res.status(201).json({
      technique,
      libraryVersion: currentLibrary(store).libraryVersion,
    });
  });

  router.delete("/custom-techniques/:id", (req, res) => {
    if (!requireEnabled(res)) return;
    const removed = store.deleteThermomixCustomTechnique(req.params.id);
    if (!removed) {
      res.status(404).json({ error: "Custom technique not found." });
      return;
    }
    res.json({ removed: true, libraryVersion: currentLibrary(store).libraryVersion });
  });

  router.post("/ai/test", async (req, res) => {
    const current = store.getThermomixSettings();
    const validated = testSettingsFromBody(req.body, current);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const settings = validated.settings;
    const apiKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    try {
      const result = await testAiConnection(settings, apiKey, { fetchImpl });
      res.json({ ...result, message: scrubThermomixSecrets(result.message, [apiKey]) });
    } catch {
      res.json({
        ok: false,
        code: "provider_error",
        message: "Provider error",
        provider: settings.aiProvider,
        model: settings.aiModel,
      });
    }
  });

  router.post("/reviewer/test", async (req, res) => {
    const current = store.getThermomixSettings();
    const validated = testSettingsFromBody(req.body, current);
    if (!validated.ok) {
      res.status(400).json({ error: validated.error });
      return;
    }
    const settings = validated.settings;
    const reviewer = settings.reviewer;
    const mainKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    const ownKey = store.getThermomixProviderKey("reviewer", reviewer.provider);
    const chosenKey = reviewer.useMainKey ? mainKey : ownKey;
    const connection = {
      ...settings,
      aiProvider: reviewer.provider,
      aiModel: reviewer.model,
      aiBaseUrl: reviewer.baseUrl,
    };
    try {
      const result = await testAiConnection(connection, chosenKey, { fetchImpl });
      res.json({
        ...result,
        message: scrubThermomixSecrets(result.message, [mainKey, ownKey]),
      });
    } catch {
      res.json({
        ok: false,
        code: "provider_error",
        message: "Provider error",
        provider: reviewer.provider,
        model: reviewer.model,
      });
    }
  });

  router.get("/conversions/:recipeId", (req, res) => {
    const settings = requireEnabled(res);
    if (!settings) return;
    const model = resolveModel(req.query.model, settings.defaultModel, res);
    if (!model) return;
    const recipe = store.get(req.params.recipeId);
    if (!recipe) {
      res.status(404).json({ error: "Recipe not found." });
      return;
    }
    const conversion = store.getThermomixConversion(recipe.id, model);
    if (!conversion) {
      res.json({ conversion: null, outdated: false });
      return;
    }
    const library = currentLibrary(store);
    const versions = versionsFor(recipe, library, settings.reviewer, store.getMeasurementPrefs());
    const outdated = !isConversionCurrent(conversion, versions);
    res.json({
      conversion: {
        ...conversion,
        steps: resolveThermomixStepTechniques(model, conversion.steps, library),
      },
      outdated,
      ...(outdated
        ? {
            message: OLDER_SETTINGS_MESSAGE,
            reasons: conversionOutdatedReasons(conversion, versions),
          }
        : {}),
    });
  });

  router.put("/conversions/:recipeId", (req, res) => {
    const settings = requireEnabled(res);
    if (!settings) return;
    const recipe = store.get(req.params.recipeId);
    if (!recipe) {
      res.status(404).json({ error: "Recipe not found." });
      return;
    }
    const body = (
      req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}
    ) as Record<string, unknown>;
    const model = resolveModel(body.model, settings.defaultModel, res);
    if (!model) return;
    if (typeof body.steps !== "undefined" && !Array.isArray(body.steps)) {
      res.status(400).json({ error: "Steps must be a list." });
      return;
    }
    const parsedSteps = parseThermomixStepsInput(body.steps, recipe.steps.length, {
      allowDifferentStepCount: true,
    });
    if (!parsedSteps.ok) {
      res.status(400).json({ error: parsedSteps.error });
      return;
    }
    if (parsedSteps.steps.length === 0) {
      res.status(400).json({ error: "Add at least one step." });
      return;
    }
    const library = currentLibrary(store);
    const validated = validateThermomixSteps(model, parsedSteps.steps, library);
    const steps = addNeedsSettingsFlags(validated.steps);
    const versions = versionsFor(recipe, library, settings.reviewer, store.getMeasurementPrefs());
    const existing = store.getThermomixConversion(recipe.id, model);
    let reviewer: ThermomixReviewerOutcome | undefined = existing?.reviewer;
    if (body.reviewerChanges !== undefined) {
      const parsedChanges = parseReviewerChangesInput(body.reviewerChanges, steps.length);
      if (!parsedChanges.ok) {
        res.status(400).json({ error: parsedChanges.error });
        return;
      }
      const base = existing?.reviewer;
      const status =
        base && base.status !== "off"
          ? base.status
          : parsedChanges.changes.length
            ? "applied"
            : "off";
      reviewer = {
        status,
        ...(base?.message ? { message: base.message } : {}),
        ...(base?.provider ? { provider: base.provider } : {}),
        ...(base?.model ? { model: base.model } : {}),
        changes: parsedChanges.changes,
      };
    }
    const conversion = store.saveThermomixConversion({
      recipeId: recipe.id,
      model,
      steps,
      recipeHash: versions.recipeHash,
      promptVersion: versions.promptVersion,
      profileVersion: versions.profileVersion,
      libraryVersion: versions.libraryVersion,
      reviewerKey: versions.reviewerKey,
      reviewerPromptVersion: versions.reviewerPromptVersion,
      ...(reviewer ? { reviewer } : {}),
      aiProvider: settings.aiProvider,
      aiModel: settings.aiModel,
      editedByUser: body.editedByUser === false ? false : true,
    });
    res.json(conversion);
  });

  router.post("/validate", (req, res) => {
    const settings = requireEnabled(res);
    if (!settings) return;
    const body = (
      req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}
    ) as Record<string, unknown>;
    const model = resolveModel(body.model, settings.defaultModel, res);
    if (!model) return;
    const parsedSteps = parseThermomixStepsInput(body.steps);
    if (!parsedSteps.ok) {
      res.status(400).json({ error: parsedSteps.error });
      return;
    }
    const library = currentLibrary(store);
    const validated = validateThermomixSteps(model, parsedSteps.steps, library);
    const steps = addNeedsSettingsFlags(validated.steps);
    res.json({ steps, flags: steps.flatMap((step) => step.flags) });
  });

  router.post("/convert", async (req, res) => {
    const body = (
      req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}
    ) as Record<string, unknown>;
    const settings = requireEnabled(res);
    if (!settings) return;
    const apiKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    if (!apiKey) {
      res.status(400).json({ error: "No AI API key is saved. Add one in Settings." });
      return;
    }
    const reviewerApiKey = store.getThermomixProviderKey("reviewer", settings.reviewer.provider);
    const model = resolveModel(body.model, settings.defaultModel, res);
    if (!model) return;

    let recipe: ConvertibleRecipe;
    let storedRecipe: Recipe | null = null;
    if (body.recipe !== undefined) {
      const parsed = readRecipeForConversion(body.recipe);
      if ("error" in parsed) {
        res.status(400).json({ error: parsed.error });
        return;
      }
      recipe = parsed;
    } else if (typeof body.recipeId === "string" && body.recipeId.trim()) {
      const stored = store.get(body.recipeId.trim());
      if (!stored) {
        res.status(404).json({ error: "Recipe not found." });
        return;
      }
      storedRecipe = stored;
      recipe = stored;
    } else {
      res.status(400).json({ error: "A recipe or recipeId is required." });
      return;
    }

    const library = currentLibrary(store);
    const measurementPrefs = store.getMeasurementPrefs();
    const versions = versionsFor(
      storedRecipe ?? recipe,
      library,
      settings.reviewer,
      measurementPrefs
    );
    const force = body.force === true;

    if (storedRecipe && !force) {
      const cached = store.getThermomixConversion(storedRecipe.id, model);
      if (cached && isConversionCurrent(cached, versions)) {
        res.json(
          draftFromConversion(
            {
              ...cached,
              steps: resolveThermomixStepTechniques(model, cached.steps, library),
            },
            true
          )
        );
        return;
      }
    }

    try {
      const draft = await convertRecipe({
        recipe,
        model,
        settings,
        apiKey,
        reviewerApiKey,
        fetchImpl,
        fallbackState,
        library,
        measurementPrefs,
      });
      const steps = addNeedsSettingsFlags(draft.steps);
      const flags = steps.flatMap((step) => step.flags);
      if (storedRecipe) {
        const saved = store.saveThermomixConversion({
          recipeId: storedRecipe.id,
          model,
          steps,
          recipeHash: versions.recipeHash,
          promptVersion: draft.promptVersion,
          profileVersion: draft.profileVersion,
          libraryVersion: draft.libraryVersion,
          reviewerKey: versions.reviewerKey,
          reviewerPromptVersion: versions.reviewerPromptVersion,
          reviewer: draft.reviewer,
          aiProvider: draft.aiProvider,
          aiModel: draft.aiModel,
          editedByUser: false,
        });
        res.json({
          ...draftFromConversion(saved, false),
          steps,
          flags,
        });
        return;
      }
      res.json({
        ...draft,
        steps,
        flags,
        recipeHash: versions.recipeHash,
        cached: false,
      });
    } catch (err) {
      const message = errorMessage(err, "Thermomix conversion failed.");
      res.status(502).json({
        error: scrubThermomixSecrets(message, [
          apiKey,
          reviewerApiKey,
          store.getThermomixSecret("cookidooPassword"),
        ]),
      });
    }
  });

  router.post("/conversions/:recipeId/ask-change", async (req, res) => {
    const settings = requireEnabled(res);
    if (!settings) return;
    const recipe = store.get(req.params.recipeId);
    if (!recipe) {
      res.status(404).json({ error: "Recipe not found." });
      return;
    }
    const body = (
      req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}
    ) as Record<string, unknown>;
    const model = resolveModel(body.model, settings.defaultModel, res);
    if (!model) return;
    if (typeof body.request !== "string" || !body.request.trim()) {
      res.status(400).json({ code: "invalid_request", error: "Describe what you want to change." });
      return;
    }
    if (body.request.trim().length > 2000) {
      res.status(400).json({
        code: "invalid_request",
        error: "Keep the request under 2000 characters.",
      });
      return;
    }
    const recipeSteps = normaliseAskChangeSteps(body.steps);
    if (!recipeSteps.ok) {
      res.status(400).json({ code: "invalid_request", error: recipeSteps.error });
      return;
    }
    if (body.fixture !== undefined && body.fixture !== null && typeof body.fixture !== "string") {
      res.status(400).json({ code: "invalid_request", error: "Mock fixture must be text." });
      return;
    }
    if (typeof body.fixture === "string" && body.fixture.trim() && !askChangeFixtureMode) {
      res.status(400).json({ code: "invalid_request", error: "Mock fixtures are not enabled." });
      return;
    }
    const apiKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    if (!askChangeFixtureMode && !apiKey) {
      res
        .status(400)
        .json({ code: "no_key", error: "No AI API key is saved. Add one in Settings." });
      return;
    }
    try {
      const library = currentLibrary(store);
      const result = await askThermomixChange({
        recipe: {
          title: recipe.title,
          servings: recipe.servings,
          ingredients: recipe.ingredients,
          steps: recipe.steps,
        },
        model,
        request: body.request.trim(),
        steps: recipeSteps.steps,
        settings,
        apiKey,
        library,
        fetchImpl,
        fallbackState,
        fixtureMode: askChangeFixtureMode,
        fixture: typeof body.fixture === "string" ? body.fixture : null,
      });
      res.json(result);
    } catch (err) {
      const classified = classifyAskChangeError(err);
      const safe =
        err instanceof AskChangeError
          ? classified
          : {
              ...classified,
              message: classified.message,
            };
      res.status(safe.status).json({ code: safe.code, error: safe.message });
    }
  });

  router.post("/cookidoo/test", async (_req, res) => {
    const context = cookidooContext(res);
    if (!context) return;
    const { settings, password } = context;
    try {
      const adapter = cookidooFactory({
        email: settings.cookidooEmail ?? "",
        password,
        country: settings.cookidooCountry,
        language: settings.cookidooLanguage,
      });
      await adapter.login();
      res.json({ ok: true, message: "Cookidoo login works." });
    } catch (err) {
      const message =
        err instanceof Error && err.message ? err.message : translateCookidooError(err);
      res.json({
        ok: false,
        message: scrubThermomixSecrets(message, [password]),
      });
    }
  });

  router.post("/cookidoo/push", async (req, res) => {
    const context = cookidooContext(res);
    if (!context) return;
    const { settings, password } = context;
    const body = (
      req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {}
    ) as Record<string, unknown>;
    if (typeof body.recipeId !== "string" || !body.recipeId.trim()) {
      res.status(400).json({ error: "A recipe id is required." });
      return;
    }
    const recipe = store.get(body.recipeId.trim());
    if (!recipe) {
      res.status(404).json({ error: "Recipe not found." });
      return;
    }
    const model = resolveModel(body.model, settings.defaultModel, res);
    if (!model) return;
    const conversion = store.getThermomixConversion(recipe.id, model);
    if (!conversion) {
      res.status(400).json({
        error: "Save a Thermomix version before sending it to Cookidoo.",
      });
      return;
    }
    const resolvedSteps = resolveThermomixStepTechniques(
      model,
      conversion.steps,
      currentLibrary(store)
    );
    try {
      const adapter = cookidooFactory({
        email: settings.cookidooEmail ?? "",
        password,
        country: settings.cookidooCountry,
        language: settings.cookidooLanguage,
      });
      const ingredients = cookidooIngredientLines(recipe, store.getMeasurementPrefs());
      const steps = cookidooStepLines(recipe, resolvedSteps);
      const totalTimeSec = steps.reduce(
        (sum, step) =>
          sum +
          (step.setting?.timeSec ?? 0) +
          (step.setting && "turboPulseSec" in step.setting && !step.setting.timeSec
            ? (step.setting.turboPulseSec ?? 0)
            : 0),
        0
      );
      const image = await loadRecipeImageForCookidoo(recipe, fetchImpl);
      const result = await adapter.pushCreatedRecipe({
        title: recipe.title,
        servings: recipe.servings,
        ingredients,
        steps,
        // Device comes from the Thermomix model of the version being sent
        // (the request model, otherwise the LadleLink default model).
        model,
        hints: recipe.notes ?? null,
        ...(totalTimeSec > 0 ? { totalTimeSec } : {}),
        image,
      });
      const failures = result.failures ?? [];
      if (failures.length > 0) {
        const detail = failures.map((f) => `${f.part} failed: ${f.reason}`).join("; ");
        res.json({
          ok: false,
          id: result.id,
          ...(result.url ? { url: result.url } : {}),
          message: scrubThermomixSecrets(
            `Sent to Cookidoo, but ${detail}. The recipe ${result.id} on Cookidoo may be incomplete.`,
            [password]
          ),
        });
        return;
      }
      res.json({
        ok: true,
        id: result.id,
        ...(result.url ? { url: result.url } : {}),
        message: "Sent to Cookidoo.",
      });
    } catch (err) {
      const message = errorMessage(err, translateCookidooError(err));
      res.json({
        ok: false,
        message: scrubThermomixSecrets(message, [password]),
      });
    }
  });

  return router;
}

/**
 * Ingredient line for Cookidoo. Unit codes such as `to_taste` and `garnish` are written
 * as words, e.g. "Freshly ground black pepper, to taste".
 */
export function cookidooIngredientText(
  ingredient: Parameters<typeof formatIngredientForThermomix>[0],
  prefs?: Partial<MeasurementPrefs> | null,
  sourceRegion?: Parameters<typeof preferredIngredientAmount>[2]
): string {
  const unit = (ingredient.unit || "").trim();
  if (unit !== "to_taste" && unit !== "garnish" && prefs) {
    // Same preferred-unit conversion and kitchen rounding the Thermomix steps use.
    const amount = preferredIngredientAmount(ingredient, prefs, sourceRegion);
    if (amount) {
      return formatIngredientForThermomix({
        ...ingredient,
        quantity: amount.quantity,
        ...(amount.quantityMax !== undefined
          ? { quantityMax: amount.quantityMax }
          : { quantityMax: undefined }),
        unit: amount.unit,
      });
    }
  }
  if (unit !== "to_taste" && unit !== "garnish") return formatIngredientForThermomix(ingredient);
  const base = formatIngredientForThermomix({ ...ingredient, unit: "" });
  const phrase = unit === "to_taste" ? "to taste" : "to garnish";
  if (base.toLowerCase().includes(phrase)) return base;
  return `${base}, ${phrase}`;
}

/** Ingredient lines with section headings (as their own lines) in recipe order. */
export function cookidooIngredientLines(
  recipe: {
    ingredients: Array<Parameters<typeof formatIngredientForThermomix>[0] & { name: string }>;
    sections?: Array<{ kind: string; at: number; title: string }>;
    measurementRegion?: Parameters<typeof thermomixSourceRegion>[0]["measurementRegion"];
  },
  prefs?: Partial<MeasurementPrefs> | null
): Array<{ text: string; name: string }> {
  const sourceRegion = prefs
    ? thermomixSourceRegion(recipe, normaliseThermomixPrefs(prefs))
    : undefined;
  const headings = (recipe.sections ?? []).filter(
    (section) => section.kind === "ingredients" && section.title?.trim()
  );
  const lines: Array<{ text: string; name: string }> = [];
  recipe.ingredients.forEach((ingredient, index) => {
    for (const heading of headings.filter((section) => section.at === index)) {
      lines.push({ text: heading.title.trim(), name: "" });
    }
    lines.push({
      text: cookidooIngredientText(ingredient, prefs, sourceRegion),
      name: ingredient.name,
    });
  });
  for (const heading of headings.filter((section) => section.at >= recipe.ingredients.length)) {
    lines.push({ text: heading.title.trim(), name: "" });
  }
  return lines;
}

/** Converted steps, each followed by its sub-steps (e.g. a blend after a simmer). */
export function cookidooStepLines(
  recipe: { steps: string[] },
  resolvedSteps: ThermomixStepSetting[]
): Array<{ text: string; setting: ThermomixStepSetting | null }> {
  const out: Array<{ text: string; setting: ThermomixStepSetting | null }> = [];
  for (const step of resolvedSteps) {
    out.push({ text: step.text ?? stepSourceTexts(recipe, step).join(" "), setting: step });
    for (const sub of step.subSteps ?? []) {
      const text = sub.text?.trim();
      if (!text) continue;
      out.push({
        text,
        setting: { ...sub, stepIndex: step.stepIndex, flags: sub.flags ?? [] },
      });
    }
  }
  return out;
}

/** Cover image bytes for Cookidoo: an uploaded photo from the data folder or the imported image URL. */
async function loadRecipeImageForCookidoo(
  recipe: { photos?: string[]; photoPath?: string | null; imageUrl?: string | null },
  fetchImpl?: AiFetch
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  const candidates = [
    ...(recipe.photos ?? []),
    recipe.photoPath ?? "",
    recipe.imageUrl ?? "",
  ].filter(Boolean);
  const source = candidates[0];
  if (!source) return null;
  try {
    if (source.startsWith("/api/photos/")) {
      const name = source.slice("/api/photos/".length);
      if (!name || name.includes("/") || name.includes("..")) return null;
      const dataDir = resolve(process.env.DATA_DIR || join(process.cwd(), "data"));
      const bytes = new Uint8Array(readFileSync(join(dataDir, "photos", name)));
      const contentType = /\.png$/i.test(name)
        ? "image/png"
        : /\.webp$/i.test(name)
          ? "image/webp"
          : "image/jpeg";
      return { bytes, contentType };
    }
    if (!/^https?:\/\//i.test(source)) return null;
    const doFetch = (fetchImpl ?? globalThis.fetch) as typeof fetch;
    const res = await doFetch(source);
    if (!res.ok) return null;
    const contentType = res.headers.get("content-type") ?? "image/jpeg";
    if (!/^image\//i.test(contentType)) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.byteLength === 0 || bytes.byteLength > 10 * 1024 * 1024) return null;
    return { bytes, contentType };
  } catch {
    return null;
  }
}
