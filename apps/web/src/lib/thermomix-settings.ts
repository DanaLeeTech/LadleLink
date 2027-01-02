import type {
  ThermomixAiTestResult,
  ThermomixProvider,
  ThermomixProviderKeyStates,
  ThermomixProviderModelStates,
  ThermomixReviewerSettings,
  ThermomixSecretState,
  ThermomixSettings,
  ThermomixSettingsResponse,
} from "@ladlelink/types";
import {
  THERMOMIX_ABACUS_BASE_URL,
  THERMOMIX_ACCESSORIES,
  THERMOMIX_DEFAULT_MODELS,
  THERMOMIX_PROVIDERS,
  THERMOMIX_PROVIDER_LABELS,
  THERMOMIX_MODELS,
  defaultThermomixAccessories,
  isThermomixAiTestCode,
  isThermomixModel,
  isThermomixProvider,
} from "@ladlelink/types";
import { readToken } from "../auth-context";

export async function thermomixRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body) headers.set("Content-Type", "application/json");
  const token = readToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(path, { ...options, headers });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const data = (await res.json()) as { error?: unknown };
      if (typeof data?.error === "string" && data.error) message = data.error;
    } catch {
      // Keep the HTTP status text when the error body is not JSON.
    }
    throw new Error(message || "Request failed");
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function parseSecretState(value: unknown): ThermomixSecretState {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The saved secret state could not be read.");
  }
  const state = value as { saved?: unknown; last4?: unknown };
  if (typeof state.saved !== "boolean") {
    throw new Error("The saved secret state could not be read.");
  }
  if (state.last4 !== undefined && typeof state.last4 !== "string") {
    throw new Error("The saved secret state could not be read.");
  }
  return state.last4 === undefined
    ? { saved: state.saved }
    : { saved: state.saved, last4: state.last4 };
}

function parseReviewerSettings(value: unknown): ThermomixReviewerSettings {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The Thermomix settings could not be read.");
  }
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.enabled !== "boolean" ||
    !isThermomixProvider(raw.provider) ||
    typeof raw.model !== "string" ||
    !raw.model.trim() ||
    (raw.baseUrl !== undefined && typeof raw.baseUrl !== "string")
  ) {
    throw new Error("The Thermomix settings could not be read.");
  }
  return {
    enabled: raw.enabled,
    provider: raw.provider,
    model: raw.model,
    baseUrl: typeof raw.baseUrl === "string" ? raw.baseUrl : "",
  };
}

function parseAccessories(
  value: unknown,
  model: ThermomixSettings["defaultModel"]
): ThermomixSettings["accessories"] {
  const defaults = defaultThermomixAccessories(model);
  if (!value || typeof value !== "object" || Array.isArray(value)) return defaults;
  const raw = value as Record<string, unknown>;
  const owned = { ...defaults };
  for (const accessory of THERMOMIX_ACCESSORIES) {
    if (!accessory.models.includes(model)) {
      owned[accessory.id] = false;
      continue;
    }
    if (typeof raw[accessory.id] === "boolean") {
      owned[accessory.id] = raw[accessory.id] as boolean;
    }
  }
  return owned;
}

function parseProviderKeyStates(value: unknown): ThermomixProviderKeyStates {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The saved key states could not be read.");
  }
  const states: ThermomixProviderKeyStates = {};
  for (const provider of THERMOMIX_PROVIDERS) {
    const raw = (value as Record<string, unknown>)[provider];
    if (raw === undefined) continue;
    states[provider] = parseSecretState(raw);
  }
  return states;
}

function parseProviderModelStates(value: unknown): ThermomixProviderModelStates {
  const models: ThermomixProviderModelStates = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return models;
  for (const provider of THERMOMIX_PROVIDERS) {
    const entry = (value as Record<string, unknown>)[provider];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const raw = entry as Record<string, unknown>;
    if (typeof raw.converter !== "string" || !raw.converter.trim()) continue;
    if (typeof raw.reviewer !== "string" || !raw.reviewer.trim()) continue;
    models[provider] = { converter: raw.converter.trim(), reviewer: raw.reviewer.trim() };
  }
  return models;
}

/** Switch provider and restore that provider's saved models, else its defaults. */
export function switchThermomixProvider(
  current: ThermomixSettings,
  provider: ThermomixProvider
): ThermomixSettings {
  if (current.aiProvider === provider) return current;
  const saved = current.providerModels?.[provider];
  const converter = saved?.converter.trim() || THERMOMIX_DEFAULT_MODELS[provider];
  const reviewer = saved?.reviewer.trim() || THERMOMIX_DEFAULT_MODELS[provider];
  const next: ThermomixSettings = {
    ...current,
    aiProvider: provider,
    aiModel: converter,
  };
  if (provider === "abacus") {
    next.aiBaseUrl =
      current.aiProvider === "abacus" && current.aiBaseUrl
        ? current.aiBaseUrl
        : THERMOMIX_ABACUS_BASE_URL;
  } else if (provider === "openai-compatible") {
    next.aiBaseUrl = current.aiProvider === "openai-compatible" ? current.aiBaseUrl : "";
  } else {
    next.aiBaseUrl = "";
  }
  // WAN-51: the reviewer shares the converter's provider and base URL.
  next.reviewer = {
    ...current.reviewer,
    provider,
    baseUrl: next.aiBaseUrl ?? "",
    model: reviewer,
  };
  return next;
}

function parseSettingsResponse(value: unknown): ThermomixSettingsResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("The Thermomix settings could not be read.");
  }
  const data = value as Record<string, unknown>;
  if (
    typeof data.enabled !== "boolean" ||
    !isThermomixModel(data.defaultModel) ||
    !isThermomixProvider(data.aiProvider) ||
    typeof data.aiModel !== "string" ||
    typeof data.cookidooEnabled !== "boolean" ||
    typeof data.cookidooCountry !== "string" ||
    typeof data.cookidooLanguage !== "string" ||
    (data.aiBaseUrl !== undefined && typeof data.aiBaseUrl !== "string") ||
    (data.cookidooEmail !== undefined && typeof data.cookidooEmail !== "string")
  ) {
    throw new Error("The Thermomix settings could not be read.");
  }
  return {
    enabled: data.enabled,
    defaultModel: data.defaultModel,
    aiProvider: data.aiProvider,
    aiModel: data.aiModel,
    aiBaseUrl: typeof data.aiBaseUrl === "string" ? data.aiBaseUrl : "",
    cookidooEnabled: data.cookidooEnabled,
    cookidooCountry: data.cookidooCountry,
    cookidooLanguage: data.cookidooLanguage,
    cookidooEmail: typeof data.cookidooEmail === "string" ? data.cookidooEmail : "",
    reviewer: parseReviewerSettings(data.reviewer),
    accessories: parseAccessories(data.accessories, data.defaultModel),
    providerModels: parseProviderModelStates(data.providerModels),
    aiApiKey: parseSecretState(data.aiApiKey),
    cookidooPassword: parseSecretState(data.cookidooPassword),
    aiProviderKeys: parseProviderKeyStates(data.aiProviderKeys),
  };
}

export function providerKeyStatusText(
  provider: ThermomixProvider,
  state: ThermomixSecretState | undefined
): string {
  if (!state?.saved) return `No key saved for ${THERMOMIX_PROVIDER_LABELS[provider]}`;
  return state.last4 ? `Key saved ••••${state.last4}` : "Key saved";
}

export function savedProviderKeysSummary(keys: ThermomixProviderKeyStates): string {
  const labels = THERMOMIX_PROVIDERS.filter((provider) => keys[provider]?.saved).map(
    (provider) => THERMOMIX_PROVIDER_LABELS[provider]
  );
  return `Keys saved for: ${labels.length ? labels.join(", ") : "none"}`;
}

export async function fetchThermomixSettings(): Promise<ThermomixSettingsResponse> {
  return parseSettingsResponse(await thermomixRequest<unknown>("/api/thermomix/settings"));
}

export async function saveThermomixSettings(
  settings: ThermomixSettings
): Promise<ThermomixSettingsResponse> {
  return parseSettingsResponse(
    await thermomixRequest<unknown>("/api/thermomix/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    })
  );
}

export type ThermomixSecretKind = "ai-key" | "cookidoo-password";

function secretPath(kind: ThermomixSecretKind, provider?: ThermomixProvider): string {
  const base = `/api/thermomix/secrets/${kind}`;
  return provider && kind !== "cookidoo-password"
    ? `${base}/${encodeURIComponent(provider)}`
    : base;
}

export async function saveThermomixSecret(
  kind: ThermomixSecretKind,
  value: string,
  provider?: ThermomixProvider
): Promise<ThermomixSecretState> {
  return parseSecretState(
    await thermomixRequest<unknown>(secretPath(kind, provider), {
      method: "PUT",
      body: JSON.stringify({ value }),
    })
  );
}

export async function removeThermomixSecret(
  kind: ThermomixSecretKind,
  provider?: ThermomixProvider
): Promise<ThermomixSecretState> {
  return parseSecretState(
    await thermomixRequest<unknown>(secretPath(kind, provider), { method: "DELETE" })
  );
}

async function callAiTestRoute(path: string, body?: unknown): Promise<ThermomixAiTestResult> {
  const result = await thermomixRequest<Record<string, unknown>>(path, {
    method: "POST",
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (
    typeof result?.ok !== "boolean" ||
    !isThermomixAiTestCode(result?.code) ||
    typeof result?.message !== "string" ||
    !isThermomixProvider(result?.provider) ||
    typeof result?.model !== "string"
  ) {
    throw new Error("The AI test result could not be read.");
  }
  return {
    ok: result.ok,
    code: result.code,
    message: result.message,
    provider: result.provider,
    model: result.model,
  };
}

export async function testThermomixAi(overrides?: {
  aiProvider: ThermomixSettings["aiProvider"];
  aiModel: string;
  aiBaseUrl?: string;
}): Promise<ThermomixAiTestResult> {
  return callAiTestRoute(
    "/api/thermomix/ai/test",
    overrides
      ? {
          aiProvider: overrides.aiProvider,
          aiModel: overrides.aiModel,
          aiBaseUrl: overrides.aiBaseUrl ?? "",
        }
      : undefined
  );
}

export async function testThermomixReviewerAi(
  overrides?: ThermomixReviewerSettings
): Promise<ThermomixAiTestResult> {
  return callAiTestRoute(
    "/api/thermomix/reviewer/test",
    overrides
      ? {
          reviewer: {
            provider: overrides.provider,
            model: overrides.model,
            baseUrl: overrides.baseUrl ?? "",
          },
        }
      : undefined
  );
}

/** Test result text for the Settings panel; names the tested provider/model. */
export function aiTestResultText(result: ThermomixAiTestResult): string {
  const label = aiTestLabel(result);
  if (result.ok) return label;
  const tested = `${result.provider}/${result.model}`;
  if (result.code === "no_key") return `${label} — ${tested} (save the key first)`;
  return `${label} — ${tested}`;
}

/** Specific inline text for an AI connection test result; never includes a key. */
export function aiTestLabel(result: ThermomixAiTestResult): string {
  if (result.ok) return `Connected — ${result.provider}/${result.model} replied`;
  if (result.code === "no_key") return "No key saved";
  if (result.code === "key_rejected") {
    return /^Key rejected \(\d{3}\)$/.test(result.message) ? result.message : "Key rejected";
  }
  if (result.code === "model_not_found") return "Model not found";
  if (result.code === "network_timeout") return "Network/timeout";
  return result.message.trim() || "Provider error";
}

export { THERMOMIX_MODELS, THERMOMIX_PROVIDERS };
