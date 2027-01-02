export const THERMOMIX_MODELS = ["TM31", "TM5", "TM6", "TM7"] as const;
export type ThermomixModel = (typeof THERMOMIX_MODELS)[number];

export function isThermomixModel(value: unknown): value is ThermomixModel {
  return typeof value === "string" && (THERMOMIX_MODELS as readonly string[]).includes(value);
}

export type ThermomixProvider =
  | "openai"
  | "gemini"
  | "anthropic"
  | "xai"
  | "deepseek"
  | "openrouter"
  | "mistral"
  | "groq"
  | "together"
  | "fireworks"
  | "abacus"
  | "openai-compatible";

/** Dropdown order by popularity. */
export const THERMOMIX_PROVIDERS: readonly ThermomixProvider[] = [
  "openai",
  "gemini",
  "anthropic",
  "xai",
  "deepseek",
  "openrouter",
  "mistral",
  "groq",
  "together",
  "fireworks",
  "abacus",
  "openai-compatible",
];

export function isThermomixProvider(value: unknown): value is ThermomixProvider {
  return typeof value === "string" && (THERMOMIX_PROVIDERS as readonly string[]).includes(value);
}

export const THERMOMIX_PROVIDER_LABELS: Record<ThermomixProvider, string> = {
  openai: "OpenAI",
  gemini: "Google Gemini",
  anthropic: "Anthropic",
  xai: "xAI Grok",
  deepseek: "DeepSeek",
  openrouter: "OpenRouter",
  mistral: "Mistral",
  groq: "Groq",
  together: "Together AI",
  fireworks: "Fireworks",
  abacus: "Abacus.AI",
  "openai-compatible": "OpenAI-compatible (custom base URL)",
};

/** Abacus.AI RouteLLM self-serve API; enterprise workspaces use their own base URL. */
export const THERMOMIX_ABACUS_BASE_URL = "https://routellm.abacus.ai/v1";

/** Preset API base URLs. Anthropic uses its native Messages endpoint instead. */
export const THERMOMIX_PROVIDER_BASE_URLS: Record<ThermomixProvider, string> = {
  openai: "https://api.openai.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta/openai",
  anthropic: "https://api.anthropic.com",
  xai: "https://api.x.ai/v1",
  deepseek: "https://api.deepseek.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  mistral: "https://api.mistral.ai/v1",
  groq: "https://api.groq.com/openai/v1",
  together: "https://api.together.xyz/v1",
  fireworks: "https://api.fireworks.ai/inference/v1",
  abacus: THERMOMIX_ABACUS_BASE_URL,
  "openai-compatible": "",
};

/** Short provider key pages linked from Settings; empty for custom endpoints. */
export const THERMOMIX_PROVIDER_KEY_URLS: Record<ThermomixProvider, string> = {
  openai: "https://platform.openai.com/api-keys",
  gemini: "https://aistudio.google.com/apikey",
  anthropic: "https://console.anthropic.com/settings/keys",
  xai: "https://console.x.ai/",
  deepseek: "https://platform.deepseek.com/api_keys",
  openrouter: "https://openrouter.ai/keys",
  mistral: "https://console.mistral.ai/api-keys",
  groq: "https://console.groq.com/keys",
  together: "https://api.together.ai/settings/api-keys",
  fireworks: "https://fireworks.ai/account/api-keys",
  abacus: "https://abacus.ai/app/profile/apikey",
  "openai-compatible": "",
};

/** Cheap small defaults; every provider's model stays editable in Settings. */
export const THERMOMIX_DEFAULT_MODELS: Record<ThermomixProvider, string> = {
  openai: "gpt-4o-mini",
  gemini: "gemini-2.5-flash-lite",
  anthropic: "claude-haiku-5-5",
  xai: "grok-4.3",
  deepseek: "deepseek-flash",
  openrouter: "openai/gpt-4o-mini",
  mistral: "mistral-5-nano",
  groq: "openai/gpt-oss-20b",
  together: "zai-org/GLM-5.3-Flash",
  fireworks: "accounts/fireworks/models/glm-5p3-flash",
  abacus: "gpt-4o-mini",
  "openai-compatible": "gpt-4o-mini",
};

/** Curated Find best models candidates by provider (up to 6, cheap/fast and mid). */
export const THERMOMIX_PROVIDER_CANDIDATES: Record<ThermomixProvider, readonly string[]> = {
  openai: ["gpt-6-luna", "gpt-4o-mini", "gpt-4.1-mini", "gpt-5-nano", "gpt-5-mini", "gpt-5.4-mini"],
  gemini: [
    "gemini-2.5-flash-lite",
    "gemini-3.1-flash-lite",
    "gemini-3.5-flash-lite",
    "gemini-helium",
    "gemini-4-hydrogen",
    "gemini-3.8-flash",
  ],
  anthropic: ["claude-haiku-5-5", "claude-haiku-4.5", "claude-sonnet-5-6"],
  xai: ["grok-4.7", "grok-4.3", "grok-4.20"],
  deepseek: ["deepseek-flash", "deepseek-v4-pro"],
  openrouter: [
    "openai/gpt-4o-mini",
    "openai/gpt-5-mini",
    "google/gemini-2.5-flash-lite",
    "anthropic/claude-haiku-4.5",
    "deepseek/deepseek-v4.1-flash",
    "x-ai/grok-4.3",
  ],
  mistral: ["mistral-5-nano", "mistral-5-flash"],
  groq: ["openai/gpt-oss-20b", "openai/gpt-oss-120b", "qwen/qwen3.8-27b"],
  together: [
    "deepseek-ai/DeepSeek-V4.1-Flash-1214",
    "MiniMaxAI/MiniMax-M3.1-Flash",
    "zai-org/GLM-5.3-Flash",
    "Qwen/Qwen3.5-9B",
  ],
  fireworks: [
    "accounts/fireworks/models/deepseek-v4p1-flash",
    "accounts/fireworks/models/glm-5p3-flash",
    "accounts/fireworks/models/qwen3p8-27b",
  ],
  abacus: [
    "gpt-4.1-mini",
    "gpt-4o-mini",
    "gpt-5.4-nano",
    "gemini-3.1-flash-lite",
    "zai-org/GLM-5.3-Flash",
    "deepseek-ai/DeepSeek-V4.1-Flash-1214",
  ],
  "openai-compatible": [],
};

export const THERMOMIX_PRICE_DATE_LABEL = "Prices as of 2 January 2027";

export interface ThermomixModelPrice {
  /** USD per 1M input tokens. */
  input: number;
  /** USD per 1M output tokens. */
  output: number;
}

/** Static list prices in USD per 1M tokens, checked 2 January 2027. */
export const THERMOMIX_STATIC_MODEL_PRICES: Partial<
  Record<ThermomixProvider, Record<string, ThermomixModelPrice>>
> = {
  openai: {
    "gpt-6-luna": { input: 0.1, output: 0.5 },
    "gpt-4o-mini": { input: 0.15, output: 0.6 },
    "gpt-4.1-mini": { input: 0.4, output: 1.6 },
    "gpt-4.1-nano": { input: 0.1, output: 0.4 },
    "gpt-5-nano": { input: 0.05, output: 0.4 },
    "gpt-5-mini": { input: 0.25, output: 2.0 },
    "gpt-5.4-nano": { input: 0.2, output: 1.25 },
    "gpt-5.4-mini": { input: 0.75, output: 4.5 },
  },
  gemini: {
    "gemini-2.5-flash-lite": { input: 0.1, output: 0.4 },
    "gemini-3.1-flash-lite": { input: 0.25, output: 1.5 },
    "gemini-3.5-flash-lite": { input: 0.3, output: 2.5 },
    "gemini-helium": { input: 1.5, output: 7.5 },
    "gemini-4-hydrogen": { input: 1.5, output: 7.5 },
    "gemini-3.8-flash": { input: 1.5, output: 7.5 },
  },
  anthropic: {
    "claude-haiku-5-5": { input: 0.1, output: 0.5 },
    "claude-haiku-4.5": { input: 1, output: 5 },
    "claude-sonnet-5-6": { input: 2, output: 10 },
  },
  xai: {
    "grok-4.7": { input: 2, output: 6 },
    "grok-4.3": { input: 1.25, output: 2.5 },
    "grok-4.20": { input: 1.25, output: 2.5 },
  },
  deepseek: {
    "deepseek-flash": { input: 0.3, output: 1.2 },
    "deepseek-v4-pro": { input: 1.32, output: 3.96 },
  },
  mistral: {
    "mistral-5-nano": { input: 0.105, output: 0.3 },
    "mistral-5-flash": { input: 0.21, output: 0.6 },
  },
  groq: {
    "openai/gpt-oss-20b": { input: 0.17, output: 0.36 },
    "openai/gpt-oss-120b": { input: 0.33, output: 0.71 },
    "qwen/qwen3.8-27b": { input: 0.8, output: 4 },
  },
  together: {
    "deepseek-ai/DeepSeek-V4.1-Flash-1214": { input: 0.24, output: 0.96 },
    "MiniMaxAI/MiniMax-M3.1-Flash": { input: 0.15, output: 0.6 },
    "zai-org/GLM-5.3-Flash": { input: 0.15, output: 0.5 },
    "Qwen/Qwen3.5-9B": { input: 0.17, output: 0.25 },
  },
  fireworks: {
    "accounts/fireworks/models/deepseek-v4p1-flash": { input: 0.15, output: 0.6 },
    "accounts/fireworks/models/glm-5p3-flash": { input: 0.15, output: 0.5 },
    "accounts/fireworks/models/qwen3p8-27b": { input: 0.35, output: 1.5 },
  },
};

export const MODEL_FINDER_MAX_CANDIDATES = 6;

/**
 * Curated candidates for the provider plus the user's current converter and reviewer
 * models, keeping the list at six. Current models replace trailing curated entries
 * when they are not already in the list.
 */
export function thermomixModelFinderCandidates(
  provider: ThermomixProvider,
  currentModels: readonly (string | null | undefined)[] = []
): string[] {
  const uniqueCurrent: string[] = [];
  for (const raw of currentModels) {
    const model = typeof raw === "string" ? raw.trim() : "";
    if (model && !uniqueCurrent.includes(model)) uniqueCurrent.push(model);
  }
  const list = [...(THERMOMIX_PROVIDER_CANDIDATES[provider] ?? [])].slice(
    0,
    MODEL_FINDER_MAX_CANDIDATES
  );
  for (const model of uniqueCurrent) {
    if (list.includes(model)) continue;
    let replaceIndex = -1;
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (!uniqueCurrent.includes(list[index]!)) {
        replaceIndex = index;
        break;
      }
    }
    if (replaceIndex >= 0) list.splice(replaceIndex, 1);
    if (list.length < MODEL_FINDER_MAX_CANDIDATES) list.push(model);
    else list[list.length - 1] = model;
  }
  return list;
}

/** Abacus.AI auto-router models change the underlying model per request, so never pin them. */
export const THERMOMIX_ABACUS_ROUTER_MODELS = [
  "route-llm",
  "route-llm-code",
  "route-llm-code-low",
] as const;

export const THERMOMIX_ACCESSORY_IDS = [
  "mixing_bowl",
  "mixing_knife",
  "lid",
  "measuring_cup",
  "lid_cap",
  "spatula",
  "butterfly",
  "simmering_basket",
  "varoma",
  "dough_blade",
  "extra_mixing_bowl_tm6",
  "extra_mixing_bowl_tm7",
  "cutter_tm6",
  "cutter_plus_tm6",
  "sensor",
  "spiralizer_tm6",
  "blade_cover_peeler",
] as const;

export type ThermomixAccessoryId = (typeof THERMOMIX_ACCESSORY_IDS)[number];

export interface ThermomixAccessoryDefinition {
  id: ThermomixAccessoryId;
  label: string;
  kind: "standard" | "optional";
  models: readonly ThermomixModel[];
  fallback?: string;
}

/**
 * Standard contents verified against Vorwerk manuals/support pages:
 * TM31/TM5 manuals and Vorwerk Canada TM6 / US TM7 included-accessory lists.
 * Optional accessories verified against the Vorwerk UK accessories listing.
 */
export const THERMOMIX_ACCESSORIES: readonly ThermomixAccessoryDefinition[] = [
  {
    id: "mixing_bowl",
    label: "Mixing bowl",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback: "A Thermomix mixing bowl is required for machine steps.",
  },
  {
    id: "mixing_knife",
    label: "Mixing knife",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback: "A mixing knife is required for machine steps.",
  },
  {
    id: "lid",
    label: "Lid",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback: "A lid is required for machine cooking steps.",
  },
  {
    id: "measuring_cup",
    label: "Measuring cup",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback:
      "Place the simmering basket on the lid instead of the measuring cup as a splash guard.",
  },
  {
    id: "lid_cap",
    label: "Lid cap",
    kind: "standard",
    models: ["TM7"],
    fallback: "Use the measuring cup instead of the lid cap.",
  },
  {
    id: "spatula",
    label: "Spatula",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback: "Use a regular heat-safe spatula instead of the Thermomix spatula.",
  },
  {
    id: "butterfly",
    label: "Butterfly whisk",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback: "Whisk by hand with a balloon whisk or hand mixer instead.",
  },
  {
    id: "simmering_basket",
    label: "Simmering basket",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback: "Use the Varoma or a stovetop sieve/steamer basket instead, or cook by hand.",
  },
  {
    id: "varoma",
    label: "Varoma",
    kind: "standard",
    models: THERMOMIX_MODELS,
    fallback: "Steam on the stovetop in a steamer basket or saucepan instead of the Varoma.",
  },
  {
    id: "dough_blade",
    label: "Dough blade (kneading knife)",
    kind: "optional",
    models: ["TM5", "TM6", "TM7"],
  },
  {
    id: "extra_mixing_bowl_tm6",
    label: "Extra mixing bowl (TM6)",
    kind: "optional",
    models: ["TM6"],
  },
  {
    id: "extra_mixing_bowl_tm7",
    label: "Extra mixing bowl (TM7)",
    kind: "optional",
    models: ["TM7"],
  },
  {
    id: "cutter_tm6",
    label: "Cutter (TM5/TM6)",
    kind: "optional",
    models: ["TM5", "TM6"],
  },
  {
    id: "cutter_plus_tm6",
    label: "Cutter Plus (TM6)",
    kind: "optional",
    models: ["TM6"],
  },
  {
    id: "sensor",
    label: "Sensor",
    kind: "optional",
    models: ["TM6", "TM7"],
  },
  {
    id: "spiralizer_tm6",
    label: "Spiralizer (TM6)",
    kind: "optional",
    models: ["TM6"],
  },
  {
    id: "blade_cover_peeler",
    label: "Blade cover & peeler (TM7)",
    kind: "optional",
    models: ["TM7"],
  },
];

export function defaultThermomixAccessories(
  model: ThermomixModel = "TM7"
): Record<ThermomixAccessoryId, boolean> {
  const owned = {} as Record<ThermomixAccessoryId, boolean>;
  for (const accessory of THERMOMIX_ACCESSORIES) {
    const compatible = accessory.models.includes(model);
    owned[accessory.id] = compatible && accessory.kind === "standard";
  }
  return owned;
}

export type ThermomixAccessoriesOwned = Record<ThermomixAccessoryId, boolean>;

export interface ThermomixProviderModels {
  converter: string;
  reviewer: string;
}

export type ThermomixProviderModelStates = Partial<
  Record<ThermomixProvider, ThermomixProviderModels>
>;

export interface ThermomixSettings {
  enabled: boolean;
  defaultModel: ThermomixModel;
  aiProvider: ThermomixProvider;
  aiModel: string;
  aiBaseUrl?: string;
  cookidooEnabled: boolean;
  cookidooCountry: string;
  cookidooLanguage: string;
  cookidooEmail?: string;
  reviewer: ThermomixReviewerSettings;
  accessories: ThermomixAccessoriesOwned;
  /** Saved converter and reviewer models by provider, restored when switching back. */
  providerModels?: ThermomixProviderModelStates;
}

export interface ThermomixSecretState {
  saved: boolean;
  last4?: string;
}

export const THERMOMIX_AI_TEST_CODES = [
  "ok",
  "no_key",
  "key_rejected",
  "model_not_found",
  "network_timeout",
  "provider_error",
] as const;

export type ThermomixAiTestCode = (typeof THERMOMIX_AI_TEST_CODES)[number];

export function isThermomixAiTestCode(value: unknown): value is ThermomixAiTestCode {
  return (
    typeof value === "string" && (THERMOMIX_AI_TEST_CODES as readonly string[]).includes(value)
  );
}

/** Structured result of POST /api/thermomix/ai/test; never contains the key. */
export interface ThermomixAiTestResult {
  ok: boolean;
  code: ThermomixAiTestCode;
  message: string;
  provider: ThermomixProvider;
  model: string;
}

export type ThermomixProviderKeyStates = Partial<Record<ThermomixProvider, ThermomixSecretState>>;

export interface ThermomixSettingsResponse extends ThermomixSettings {
  /** State of the saved key for the selected AI provider (old single-key field). */
  aiApiKey: ThermomixSecretState;
  cookidooPassword: ThermomixSecretState;
  /** Saved AI keys by provider; only masked state, never key values. */
  aiProviderKeys: ThermomixProviderKeyStates;
}

export interface ThermomixModelFinderRow {
  converter: string;
  reviewer: string;
  qualityScore: number;
  costUsd: number | null;
  seconds: number;
  failures: number;
  recipes: number;
}

export interface ThermomixModelFinderResult {
  rows: ThermomixModelFinderRow[];
  recommended: { converter: string; reviewer: string } | null;
  recipes: number;
}

export function sortModelFinderRows<
  Row extends Pick<ThermomixModelFinderRow, "qualityScore" | "costUsd" | "seconds">,
>(rows: readonly Row[]): Row[] {
  return rows
    .map((row, index) => ({ row, index }))
    .sort((a, b) => {
      const score = b.row.qualityScore - a.row.qualityScore;
      if (score !== 0) return score;
      const aKnown = typeof a.row.costUsd === "number" && Number.isFinite(a.row.costUsd);
      const bKnown = typeof b.row.costUsd === "number" && Number.isFinite(b.row.costUsd);
      if (aKnown !== bKnown) return aKnown ? -1 : 1;
      if (aKnown && bKnown) {
        const cost = (a.row.costUsd as number) - (b.row.costUsd as number);
        if (cost !== 0) return cost;
      }
      const time = a.row.seconds - b.row.seconds;
      if (time !== 0) return time;
      return a.index - b.index;
    })
    .map((entry) => entry.row);
}

export function orderModelFinderResult(
  result: ThermomixModelFinderResult
): ThermomixModelFinderResult {
  const rows = sortModelFinderRows(result.rows);
  const first = rows[0];
  return {
    ...result,
    rows,
    recommended: first ? { converter: first.converter, reviewer: first.reviewer } : null,
  };
}

export interface ThermomixModelFinderProgress {
  completed: number;
  total: number;
}

export interface ThermomixModelPair {
  converter: string;
  reviewer: string;
}

/** Stage 1 tests up to six candidate models, each converting and reviewing with itself. */
export const MODEL_FINDER_STAGE2_CONVERTER_LIMIT = 3;
/** Each stage 1 top converter is paired with its two best other models as reviewer. */
export const MODEL_FINDER_STAGE2_REVIEWER_LIMIT = 2;
/** Assumed tokens per conversion call (converter + reviewer) when pricing a run. */
export const MODEL_FINDER_EST_INPUT_TOKENS = 9000;
export const MODEL_FINDER_EST_OUTPUT_TOKENS = 900;

/** Maximum stage 2 mixed pairs for a given number of stage 1 candidates (3 x 2 = 6 at six). */
export function modelFinderStage2PairCount(candidateCount: number): number {
  const count = Math.max(0, Math.floor(candidateCount));
  return (
    Math.min(MODEL_FINDER_STAGE2_CONVERTER_LIMIT, count) *
    Math.min(MODEL_FINDER_STAGE2_REVIEWER_LIMIT, Math.max(0, count - 1))
  );
}

/** Maximum pairs across stage 1 and stage 2 (12 at six candidates). */
export function modelFinderTotalPairCount(candidateCount: number): number {
  const count = Math.max(0, Math.floor(candidateCount));
  return count + modelFinderStage2PairCount(count);
}

/**
 * Choose stage 2 mixed pairs from stage 1 results: the top three converters, each paired
 * with the two best other models as reviewer. Never pairs a model with itself or repeats a pair.
 */
export function planModelFinderStage2Pairs(
  stage1Rows: readonly Pick<
    ThermomixModelFinderRow,
    "converter" | "reviewer" | "qualityScore" | "costUsd" | "seconds"
  >[],
  candidates: readonly string[] = stage1Rows.map((row) => row.converter)
): ThermomixModelPair[] {
  const converters: string[] = [];
  for (const row of sortModelFinderRows(stage1Rows)) {
    if (!converters.includes(row.converter)) converters.push(row.converter);
  }
  const rankedModels = [...converters];
  for (const model of candidates) {
    if (!rankedModels.includes(model)) rankedModels.push(model);
  }
  const pairs: ThermomixModelPair[] = [];
  const seen = new Set<string>();
  for (const converter of converters.slice(0, MODEL_FINDER_STAGE2_CONVERTER_LIMIT)) {
    const reviewers = rankedModels
      .filter((model) => model !== converter)
      .slice(0, MODEL_FINDER_STAGE2_REVIEWER_LIMIT);
    for (const reviewer of reviewers) {
      if (converter === reviewer) continue;
      const key = `${converter}\u0000${reviewer}`;
      if (seen.has(key)) continue;
      seen.add(key);
      pairs.push({ converter, reviewer });
    }
  }
  return pairs;
}

/** All pairs used for the pre-run estimate: stage 1 plus the maximum possible stage 2 pairs. */
export function estimateModelFinderPairs(candidates: readonly string[]): ThermomixModelPair[] {
  const stage1 = candidates.map((model) => ({ converter: model, reviewer: model }));
  const assumedRows = candidates.map((model) => ({
    converter: model,
    reviewer: model,
    qualityScore: 0,
    costUsd: 0,
    seconds: 0,
  }));
  return [...stage1, ...planModelFinderStage2Pairs(assumedRows, candidates)];
}

/**
 * Estimate a run's cost, with stage 2 priced at its most expensive possible mixed pair.
 * Returns null when any candidate model's rate is unknown.
 */
export function estimateModelFinderCostUsd(
  candidates: readonly string[],
  recipes: number,
  rates: ReadonlyMap<string, { input: number; output: number }>,
  stage2Pairs: number = modelFinderStage2PairCount(candidates.length)
): number | null {
  if (!rates.size) return null;
  const modelCosts: number[] = [];
  for (const model of candidates) {
    const rate = rates.get(model);
    if (!rate) return null;
    modelCosts.push(
      recipes *
        (MODEL_FINDER_EST_INPUT_TOKENS * rate.input + MODEL_FINDER_EST_OUTPUT_TOKENS * rate.output)
    );
  }
  let total = modelCosts.reduce((sum, cost) => sum + cost, 0) * 2;
  if (stage2Pairs > 0) {
    let mostExpensive = 0;
    for (let i = 0; i < modelCosts.length; i += 1) {
      for (let j = 0; j < modelCosts.length; j += 1) {
        if (i !== j) mostExpensive = Math.max(mostExpensive, modelCosts[i] + modelCosts[j]);
      }
    }
    total += mostExpensive * stage2Pairs;
  }
  return Math.round(total * 10000) / 10000;
}

export interface ThermomixModelFinderJob {
  id: string;
  status: "running" | "done" | "failed";
  progress: ThermomixModelFinderProgress;
  result: ThermomixModelFinderResult | null;
  error: string | null;
  interrupted?: boolean;
  createdAt: string;
  updatedAt: string;
  finishedAt: string | null;
}

export const DEFAULT_THERMOMIX_SETTINGS: ThermomixSettings = {
  enabled: false,
  defaultModel: "TM7",
  aiProvider: "openrouter",
  aiModel: THERMOMIX_DEFAULT_MODELS.openrouter,
  aiBaseUrl: "",
  cookidooEnabled: false,
  cookidooCountry: "au",
  cookidooLanguage: "en-AU",
  cookidooEmail: "",
  reviewer: {
    enabled: false,
    provider: "openrouter",
    model: THERMOMIX_DEFAULT_MODELS.openrouter,
    baseUrl: "",
  },
  accessories: /* @__PURE__ */ defaultThermomixAccessories("TM7"),
  providerModels: {
    openrouter: {
      converter: THERMOMIX_DEFAULT_MODELS.openrouter,
      reviewer: THERMOMIX_DEFAULT_MODELS.openrouter,
    },
  },
};

export type ThermomixFlagSeverity = "info" | "warning" | "error";

export interface ThermomixFlag {
  code: string;
  severity: ThermomixFlagSeverity;
  message: string;
}

export type ThermomixSpeed =
  "spoon" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "10" | "turbo" | "dough";

export interface ThermomixSubStepSetting {
  techniqueId: string;
  timeSec?: number;
  temperature?: number | "varoma";
  speed?: string;
  reverse?: boolean;
  mode?: string;
  accessory?: string;
  turboPulseSec?: number;
  text?: string;
  note?: string;
  flags: ThermomixFlag[];
}

export interface ThermomixStepSetting {
  stepIndex: number;
  /** Cookidoo-style converted instruction text; absent on legacy 1:1 conversions. */
  text?: string;
  /** Zero-based recipe.steps indexes this converted step covers (2+ when steps are combined). */
  sourceStepIndexes?: number[];
  /** True when a prep step was moved to the start of the converted steps. */
  reordered?: boolean;
  techniqueId: string | null;
  timeSec?: number;
  temperature?: number | "varoma";
  speed?: string;
  reverse?: boolean;
  mode?: string;
  accessory?: string;
  turboPulseSec?: number;
  /** Recipe ingredient indexes used in this step (from AI output; used by Cookidoo push later). */
  ingredientRefs?: number[];
  note?: string;
  /** Optional Varoma or simmering-basket opportunity while the bowl cooks. */
  varomaSuggestion?: string;
  /** Optional bowl cleaning reminder before this step. */
  cleaningNote?: string;
  /** Extra Thermomix actions for a multi-action recipe step, in order. */
  subSteps?: ThermomixSubStepSetting[];
  flags: ThermomixFlag[];
}

/** Recipe step indexes a converted step maps to; legacy 1:1 conversions fall back to [stepIndex]. */
export function thermomixSourceStepIndexes(
  step: Pick<ThermomixStepSetting, "stepIndex" | "sourceStepIndexes">
): number[] {
  const raw =
    Array.isArray(step.sourceStepIndexes) && step.sourceStepIndexes.length > 0
      ? step.sourceStepIndexes
      : [step.stepIndex];
  const cleaned = [...new Set(raw.filter((value) => Number.isInteger(value) && value >= 0))].sort(
    (a, b) => a - b
  );
  return cleaned.length ? cleaned : [Math.max(0, step.stepIndex)];
}

export type ThermomixReviewerField =
  | "techniqueId"
  | "timeSec"
  | "temperature"
  | "speed"
  | "reverse"
  | "mode"
  | "accessory"
  | "turboPulseSec"
  | "ingredientRefs"
  | "note"
  | "varomaSuggestion"
  | "cleaningNote"
  | "subSteps"
  | "flags";

export type ThermomixReviewerSnapshot = Partial<Pick<ThermomixStepSetting, ThermomixReviewerField>>;

export interface ThermomixReviewerChange {
  stepIndex: number;
  fields: ThermomixReviewerField[];
  /** Values before the reviewer changed the step, so each change can be undone. */
  draft: ThermomixReviewerSnapshot;
  reason: string;
}

export type ThermomixReviewerStatus = "off" | "applied" | "skipped" | "failed";

export interface ThermomixReviewerOutcome {
  status: ThermomixReviewerStatus;
  message?: string;
  provider?: ThermomixProvider;
  model?: string;
  changes: ThermomixReviewerChange[];
}

export interface ThermomixReviewerSettings {
  enabled: boolean;
  provider: ThermomixProvider;
  model: string;
  baseUrl?: string;
}

/** Technique defaults (one model) shared by the seed library, overrides and custom techniques. */
export interface ThermomixTechniqueSetting {
  timeSec?: number;
  temperature?: number | "varoma";
  speed?: string;
  reverse?: boolean;
  mode?: string;
  accessory?: string;
  turboPulseSec?: number;
}

export interface ThermomixOverride {
  techniqueId: string;
  model: ThermomixModel;
  settings: ThermomixTechniqueSetting;
  createdAt: string;
  updatedAt: string;
}

export interface ThermomixCustomTechnique {
  id: string;
  label: string;
  models: ThermomixModel[];
  settings: Partial<Record<ThermomixModel, ThermomixTechniqueSetting>>;
  status: "custom";
  createdAt: string;
  updatedAt: string;
}

export interface ThermomixConversion {
  recipeId: string;
  model: ThermomixModel;
  steps: ThermomixStepSetting[];
  recipeHash: string;
  promptVersion: string;
  profileVersion: string;
  libraryVersion: string;
  reviewerKey?: string;
  reviewerPromptVersion?: string;
  reviewer?: ThermomixReviewerOutcome;
  aiProvider: ThermomixProvider;
  aiModel: string;
  createdAt: string;
  updatedAt: string;
  editedByUser: boolean;
}

export interface ThermomixConversionDraft {
  recipeId?: string;
  model: ThermomixModel;
  steps: ThermomixStepSetting[];
  recipeHash?: string;
  flags: ThermomixFlag[];
  promptVersion: string;
  profileVersion: string;
  libraryVersion: string;
  reviewer?: ThermomixReviewerOutcome;
  aiProvider: ThermomixProvider;
  aiModel: string;
  cached?: boolean;
}

export const THERMOMIX_ASK_CHANGE_KINDS = [
  "changed",
  "inserted",
  "removed",
  "moved",
  "split",
] as const;

export type ThermomixAskChangeKind = (typeof THERMOMIX_ASK_CHANGE_KINDS)[number];

export interface ThermomixAskChangeField {
  field: string;
  label: string;
  from: string;
  to: string;
}

export interface ThermomixAskChangeStep {
  id: string;
  stepIndex: number;
  step: ThermomixStepSetting;
}

export interface ThermomixAskChange {
  id: string;
  kind: ThermomixAskChangeKind;
  title: string;
  stepIds: string[];
  stepIndexes: number[];
  before: ThermomixAskChangeStep[];
  after: ThermomixAskChangeStep[];
  placeAfterStepId?: string | null;
  fields: ThermomixAskChangeField[];
}

export interface ThermomixAskChangeChangesResult {
  status: "changes";
  summary: string;
  changes: ThermomixAskChange[];
  steps: ThermomixStepSetting[];
}

export interface ThermomixAskChangeNoChangesResult {
  status: "no_changes";
  summary: string;
  changes: [];
}

export type ThermomixAskChangeResult =
  ThermomixAskChangeChangesResult | ThermomixAskChangeNoChangesResult;

export const THERMOMIX_ASK_CHANGE_ERROR_CODES = [
  "invalid_request",
  "no_key",
  "out_of_credits",
  "ai_unavailable",
  "timeout",
  "malformed_response",
  "invalid_diff",
  "whole_recipe_rewrite",
] as const;

export type ThermomixAskChangeErrorCode = (typeof THERMOMIX_ASK_CHANGE_ERROR_CODES)[number];

export function isThermomixAskChangeErrorCode(
  value: unknown
): value is ThermomixAskChangeErrorCode {
  return (
    typeof value === "string" &&
    (THERMOMIX_ASK_CHANGE_ERROR_CODES as readonly string[]).includes(value)
  );
}

/** Plain-text settings snippet such as `5 min/120°C/speed 1/reverse`. */
export function formatThermomixSnippet(
  setting: Partial<
    Pick<
      ThermomixStepSetting,
      "timeSec" | "temperature" | "speed" | "reverse" | "mode" | "accessory"
    >
  >
): string {
  const parts: string[] = [];
  if (typeof setting.timeSec === "number" && Number.isFinite(setting.timeSec)) {
    const total = Math.max(0, Math.round(setting.timeSec));
    if (total >= 60) {
      const minutes = Math.floor(total / 60);
      const seconds = total % 60;
      parts.push(seconds ? `${minutes} min ${seconds} sec` : `${minutes} min`);
    } else {
      parts.push(`${total} sec`);
    }
  }
  if (setting.temperature === "varoma") parts.push("Varoma");
  else if (typeof setting.temperature === "number") parts.push(`${setting.temperature}°C`);
  if (setting.speed) parts.push(`speed ${setting.speed}`);
  if (setting.reverse) parts.push("reverse");
  if (setting.mode) parts.push(`mode ${setting.mode}`);
  if (setting.accessory) parts.push(`accessory ${setting.accessory}`);
  return parts.join("/");
}

/** Original step text with a trailing settings snippet, as used on Cookidoo and copied recipes. */
export function formatThermomixStepText(
  stepText: string,
  setting: Partial<
    Pick<
      ThermomixStepSetting,
      "timeSec" | "temperature" | "speed" | "reverse" | "mode" | "accessory"
    >
  >
): string {
  const base = stepText.trim();
  const snippet = formatThermomixSnippet(setting);
  if (!snippet) return base;
  return base ? `${base} (${snippet})` : snippet;
}

/** Locate the settings snippet inside `formatThermomixStepText` for annotation offsets. */
export function thermomixSnippetPosition(
  stepText: string,
  setting: Partial<
    Pick<
      ThermomixStepSetting,
      "timeSec" | "temperature" | "speed" | "reverse" | "mode" | "accessory"
    >
  >
): { text: string; snippet: string; offset: number; length: number } {
  const base = stepText.trim();
  const snippet = formatThermomixSnippet(setting);
  if (!snippet) return { text: base, snippet, offset: -1, length: 0 };
  const prefix = base ? `${base} (` : "";
  const suffix = base ? ")" : "";
  return {
    text: `${prefix}${snippet}${suffix}`,
    snippet,
    offset: prefix.length,
    length: snippet.length,
  };
}
