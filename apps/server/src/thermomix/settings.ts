import type {
  ThermomixAccessoryId,
  ThermomixModel,
  ThermomixProvider,
  ThermomixProviderModelStates,
  ThermomixReviewerSettings,
  ThermomixSecretState,
  ThermomixSettings,
} from "@ladlelink/types";
import {
  THERMOMIX_ACCESSORIES,
  defaultThermomixAccessories,
  DEFAULT_THERMOMIX_SETTINGS,
  THERMOMIX_ABACUS_BASE_URL,
  THERMOMIX_ABACUS_ROUTER_MODELS,
  THERMOMIX_DEFAULT_MODELS,
  THERMOMIX_MODELS,
  THERMOMIX_PROVIDERS,
  isThermomixModel,
  isThermomixProvider,
} from "@ladlelink/types";

export const THERMOMIX_SETTINGS_KEY = "thermomix";
/** Legacy shared AI key row, kept unchanged for rollback and one-time migration. */
export const THERMOMIX_AI_KEY_SETTING = "thermomix.aiApiKey";
export const THERMOMIX_COOKIDOO_PASSWORD_SETTING = "thermomix.cookidooPassword";
export const THERMOMIX_MODEL_FINDER_JOB_SETTING = "thermomix.modelFinderJob";
export const THERMOMIX_PROVIDER_KEYS_MIGRATED_SETTING = "thermomix.providerKeysMigrated";

export function thermomixProviderKeySetting(provider: ThermomixProvider): string {
  return `${THERMOMIX_AI_KEY_SETTING}.${provider}`;
}

export type SettingsUpdateResult =
  { ok: true; settings: ThermomixSettings } | { ok: false; error: string };

export function isForbiddenAbacusModel(model: string): boolean {
  return (THERMOMIX_ABACUS_ROUTER_MODELS as readonly string[]).includes(model.trim().toLowerCase());
}

export function maskThermomixSecret(secret: string | null | undefined): ThermomixSecretState {
  if (!secret) return { saved: false };
  if (secret.length < 8) return { saved: true };
  return { saved: true, last4: secret.slice(-4) };
}

function isValidHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

/** Best-effort read of stored reviewer settings: invalid fields fall back to defaults. */
export function normaliseStoredReviewerSettings(raw: unknown): ThermomixReviewerSettings {
  const source: Record<string, unknown> =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const reviewer: ThermomixReviewerSettings = {
    ...DEFAULT_THERMOMIX_SETTINGS.reviewer,
  };
  if (typeof source.enabled === "boolean") reviewer.enabled = source.enabled;
  if (isThermomixProvider(source.provider)) reviewer.provider = source.provider;
  if (typeof source.model === "string" && source.model.trim()) {
    reviewer.model = source.model.trim();
  } else {
    reviewer.model = THERMOMIX_DEFAULT_MODELS[reviewer.provider];
  }
  if (typeof source.baseUrl === "string") reviewer.baseUrl = source.baseUrl.trim();
  if (
    reviewer.provider === "abacus" &&
    (!reviewer.model || isForbiddenAbacusModel(reviewer.model))
  ) {
    reviewer.model = THERMOMIX_DEFAULT_MODELS.abacus;
  }
  if (reviewer.provider === "abacus" && !reviewer.baseUrl) {
    reviewer.baseUrl = THERMOMIX_ABACUS_BASE_URL;
  }
  return reviewer;
}

/** Best-effort read of saved per-provider converter and reviewer models. */
export function normaliseProviderModels(raw: unknown): ThermomixProviderModelStates {
  const models: ThermomixProviderModelStates = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return models;
  const source = raw as Record<string, unknown>;
  for (const provider of THERMOMIX_PROVIDERS) {
    const entry = source[provider];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const rawEntry = entry as Record<string, unknown>;
    const converter = typeof rawEntry.converter === "string" ? rawEntry.converter.trim() : "";
    const reviewer = typeof rawEntry.reviewer === "string" ? rawEntry.reviewer.trim() : "";
    if (!converter || !reviewer) continue;
    if (
      provider === "abacus" &&
      (isForbiddenAbacusModel(converter) || isForbiddenAbacusModel(reviewer))
    ) {
      continue;
    }
    models[provider] = { converter, reviewer };
  }
  return models;
}

/** Best-effort read of stored settings: invalid fields fall back to defaults. */
export function normaliseStoredThermomixSettings(raw: unknown): ThermomixSettings {
  const source: Record<string, unknown> =
    raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const settings: ThermomixSettings = { ...DEFAULT_THERMOMIX_SETTINGS };
  if (typeof source.enabled === "boolean") settings.enabled = source.enabled;
  if (isThermomixModel(source.defaultModel)) settings.defaultModel = source.defaultModel;
  if (isThermomixProvider(source.aiProvider)) settings.aiProvider = source.aiProvider;
  if (typeof source.aiModel === "string" && source.aiModel.trim()) {
    settings.aiModel = source.aiModel.trim();
  }
  if (typeof source.aiBaseUrl === "string") settings.aiBaseUrl = source.aiBaseUrl.trim();
  if (typeof source.cookidooEnabled === "boolean")
    settings.cookidooEnabled = source.cookidooEnabled;
  if (
    typeof source.cookidooCountry === "string" &&
    /^[a-z]{2}$/i.test(source.cookidooCountry.trim())
  ) {
    settings.cookidooCountry = source.cookidooCountry.trim().toLowerCase();
  }
  if (
    typeof source.cookidooLanguage === "string" &&
    /^[a-z]{2}-[a-z]{2}$/i.test(source.cookidooLanguage.trim())
  ) {
    settings.cookidooLanguage = source.cookidooLanguage.trim();
  }
  if (typeof source.cookidooEmail === "string")
    settings.cookidooEmail = source.cookidooEmail.trim();
  if (
    settings.aiProvider === "abacus" &&
    (!settings.aiModel || isForbiddenAbacusModel(settings.aiModel))
  ) {
    settings.aiModel = THERMOMIX_DEFAULT_MODELS.abacus;
  }
  if (settings.aiProvider === "abacus" && !settings.aiBaseUrl) {
    settings.aiBaseUrl = THERMOMIX_ABACUS_BASE_URL;
  }
  settings.reviewer = normaliseStoredReviewerSettings(source.reviewer);
  // WAN-51: one shared AI provider. If the stored reviewer provider differs from the
  // converter's, the converter's provider wins. Both models are kept unless the reviewer
  // model is not valid for that provider. The reviewer always uses the main key.
  if (settings.reviewer.provider !== settings.aiProvider) {
    const reviewer = { ...settings.reviewer, provider: settings.aiProvider };
    reviewer.baseUrl = settings.aiBaseUrl ?? "";
    if (reviewer.provider === "abacus") {
      if (!reviewer.model || isForbiddenAbacusModel(reviewer.model)) {
        reviewer.model = THERMOMIX_DEFAULT_MODELS.abacus;
      }
      if (!reviewer.baseUrl) reviewer.baseUrl = THERMOMIX_ABACUS_BASE_URL;
    }
    settings.reviewer = reviewer;
  }
  settings.accessories = normaliseStoredAccessories(source.accessories, settings.defaultModel);
  const providerModels = normaliseProviderModels(source.providerModels);
  providerModels[settings.aiProvider] = {
    converter: settings.aiModel,
    reviewer: settings.reviewer.model,
  };
  settings.providerModels = providerModels;
  return settings;
}

export function normaliseStoredAccessories(
  raw: unknown,
  model: ThermomixModel = "TM7"
): ThermomixSettings["accessories"] {
  const defaults = defaultThermomixAccessories(model);
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
  const source = raw as Record<string, unknown>;
  const owned = { ...defaults };
  for (const accessory of THERMOMIX_ACCESSORIES) {
    if (!accessory.models.includes(model)) {
      owned[accessory.id] = false;
      continue;
    }
    if (typeof source[accessory.id] === "boolean") {
      owned[accessory.id] = source[accessory.id] as boolean;
    }
  }
  return owned;
}

/** Validate a partial settings update from PUT /api/thermomix/settings. */
export function validateThermomixSettingsUpdate(
  body: unknown,
  current: ThermomixSettings
): SettingsUpdateResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "Settings must be an object." };
  }
  const update = body as Record<string, unknown>;
  const next: ThermomixSettings = { ...current };
  const providerChanged =
    typeof update.aiProvider === "string" && update.aiProvider !== current.aiProvider;

  if ("enabled" in update) {
    if (typeof update.enabled !== "boolean") {
      return { ok: false, error: "Show Thermomix options must be true or false." };
    }
    next.enabled = update.enabled;
  }
  if ("defaultModel" in update) {
    if (!isThermomixModel(update.defaultModel)) {
      return {
        ok: false,
        error: `Default Thermomix model must be one of ${THERMOMIX_MODELS.join(", ")}.`,
      };
    }
    next.defaultModel = update.defaultModel as ThermomixModel;
  }
  if ("accessories" in update) {
    if (
      !update.accessories ||
      typeof update.accessories !== "object" ||
      Array.isArray(update.accessories)
    ) {
      return { ok: false, error: "Accessories must be an object of on/off choices." };
    }
    const rawAccessories = update.accessories as Record<string, unknown>;
    const owned = normaliseStoredAccessories(current.accessories, next.defaultModel);
    for (const accessory of THERMOMIX_ACCESSORIES) {
      const value = rawAccessories[accessory.id];
      if (value === undefined) continue;
      if (typeof value !== "boolean") {
        return { ok: false, error: `${accessory.label} must be on or off.` };
      }
      if (!accessory.models.includes(next.defaultModel)) {
        if (value) {
          return {
            ok: false,
            error: `${accessory.label} is not compatible with ${next.defaultModel}.`,
          };
        }
        owned[accessory.id as ThermomixAccessoryId] = false;
        continue;
      }
      owned[accessory.id as ThermomixAccessoryId] = value;
    }
    next.accessories = owned;
  } else if (next.defaultModel !== current.defaultModel) {
    next.accessories = normaliseStoredAccessories(current.accessories, next.defaultModel);
  }
  if ("aiProvider" in update) {
    if (!isThermomixProvider(update.aiProvider)) {
      return {
        ok: false,
        error: `AI provider must be one of ${THERMOMIX_PROVIDERS.join(", ")}.`,
      };
    }
    next.aiProvider = update.aiProvider as ThermomixProvider;
  }
  if ("aiModel" in update) {
    if (typeof update.aiModel !== "string" || !update.aiModel.trim()) {
      return { ok: false, error: "AI model is required." };
    }
    next.aiModel = update.aiModel.trim();
  } else if (providerChanged) {
    next.aiModel = THERMOMIX_DEFAULT_MODELS[next.aiProvider];
  }
  if ("aiBaseUrl" in update) {
    if (typeof update.aiBaseUrl !== "string") {
      return { ok: false, error: "Base URL must be text." };
    }
    const trimmed = update.aiBaseUrl.trim();
    if (trimmed && !isValidHttpUrl(trimmed)) {
      return { ok: false, error: "Base URL must be a valid http(s) address." };
    }
    next.aiBaseUrl = trimmed;
  } else if (providerChanged && next.aiProvider !== "abacus") {
    next.aiBaseUrl = "";
  }
  if (next.aiProvider === "abacus") {
    if (isForbiddenAbacusModel(next.aiModel)) {
      return {
        ok: false,
        error:
          "Abacus.AI needs a pinned model; route-llm, route-llm-code and route-llm-code-low cannot be used.",
      };
    }
    if (!next.aiBaseUrl) next.aiBaseUrl = THERMOMIX_ABACUS_BASE_URL;
  }
  if (next.aiProvider === "openai-compatible" && !next.aiBaseUrl) {
    return { ok: false, error: "Base URL is required for OpenAI-compatible." };
  }
  if ("cookidooEnabled" in update) {
    if (typeof update.cookidooEnabled !== "boolean") {
      return { ok: false, error: "Cookidoo enable must be true or false." };
    }
    next.cookidooEnabled = update.cookidooEnabled;
  }
  if ("cookidooCountry" in update) {
    if (
      typeof update.cookidooCountry !== "string" ||
      !/^[a-z]{2}$/i.test(update.cookidooCountry.trim())
    ) {
      return { ok: false, error: "Cookidoo country must be a two-letter code such as au." };
    }
    next.cookidooCountry = update.cookidooCountry.trim().toLowerCase();
  }
  if ("cookidooLanguage" in update) {
    if (
      typeof update.cookidooLanguage !== "string" ||
      !/^[a-z]{2}-[a-z]{2}$/i.test(update.cookidooLanguage.trim())
    ) {
      return { ok: false, error: "Cookidoo language must look like en-AU." };
    }
    next.cookidooLanguage = update.cookidooLanguage.trim();
  }
  if ("cookidooEmail" in update) {
    if (typeof update.cookidooEmail !== "string") {
      return { ok: false, error: "Cookidoo email must be text." };
    }
    const email = update.cookidooEmail.trim();
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return { ok: false, error: "Cookidoo email address is not valid." };
    }
    next.cookidooEmail = email;
  }
  if ("reviewer" in update) {
    if (!update.reviewer || typeof update.reviewer !== "object" || Array.isArray(update.reviewer)) {
      return { ok: false, error: "Reviewer settings must be an object." };
    }
    const raw = update.reviewer as Record<string, unknown>;
    const currentReviewer = current.reviewer ?? DEFAULT_THERMOMIX_SETTINGS.reviewer;
    const reviewer: ThermomixReviewerSettings = { ...currentReviewer };
    const providerChanged =
      typeof raw.provider === "string" && raw.provider !== currentReviewer.provider;
    if ("enabled" in raw) {
      if (typeof raw.enabled !== "boolean") {
        return { ok: false, error: "Reviewer enable must be true or false." };
      }
      reviewer.enabled = raw.enabled;
    }
    if ("provider" in raw) {
      if (!isThermomixProvider(raw.provider)) {
        return {
          ok: false,
          error: `Reviewer provider must be one of ${THERMOMIX_PROVIDERS.join(", ")}.`,
        };
      }
      reviewer.provider = raw.provider as ThermomixProvider;
    }
    if ("model" in raw) {
      if (typeof raw.model !== "string" || !raw.model.trim()) {
        return { ok: false, error: "Reviewer model is required." };
      }
      reviewer.model = raw.model.trim();
    } else if (providerChanged) {
      reviewer.model = THERMOMIX_DEFAULT_MODELS[reviewer.provider];
    }
    if ("baseUrl" in raw) {
      if (typeof raw.baseUrl !== "string") {
        return { ok: false, error: "Reviewer base URL must be text." };
      }
      const trimmed = raw.baseUrl.trim();
      if (trimmed && !isValidHttpUrl(trimmed)) {
        return { ok: false, error: "Reviewer base URL must be a valid http(s) address." };
      }
      reviewer.baseUrl = trimmed;
    } else if (providerChanged && reviewer.provider !== "abacus") {
      reviewer.baseUrl = "";
    }
    if (reviewer.provider === "abacus") {
      if (isForbiddenAbacusModel(reviewer.model)) {
        return {
          ok: false,
          error:
            "Abacus.AI needs a pinned model; route-llm, route-llm-code and route-llm-code-low cannot be used.",
        };
      }
      if (!reviewer.baseUrl) reviewer.baseUrl = THERMOMIX_ABACUS_BASE_URL;
    }
    if (reviewer.provider === "openai-compatible" && !reviewer.baseUrl) {
      return { ok: false, error: "Reviewer base URL is required for OpenAI-compatible." };
    }
    next.reviewer = reviewer;
  }
  const providerModels = normaliseProviderModels(current.providerModels);
  providerModels[next.aiProvider] = {
    converter: next.aiModel.trim(),
    reviewer: next.reviewer.model,
  };
  next.providerModels = providerModels;
  return { ok: true, settings: { ...next, aiModel: next.aiModel.trim() } };
}

/** Remove any saved secret from a message before it reaches a response or a log. */
export function scrubThermomixSecrets(
  message: string,
  secrets: Array<string | null | undefined>
): string {
  let result = message;
  for (const secret of secrets) {
    if (!secret) continue;
    result = result.split(secret).join("[redacted]");
  }
  return result;
}
