import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ThermomixModelFinderProgress,
  ThermomixSettings,
  ThermomixStepSetting,
} from "@ladlelink/types";
import {
  THERMOMIX_PROVIDER_BASE_URLS,
  THERMOMIX_STATIC_MODEL_PRICES,
  estimateModelFinderCostUsd,
  estimateModelFinderPairs,
  modelFinderTotalPairCount,
  orderModelFinderResult,
  planModelFinderStage2Pairs,
  thermomixModelFinderCandidates,
  thermomixSourceStepIndexes,
} from "@ladlelink/types";
import type { AiFetch } from "./ai/index.js";
import { convertRecipe, type ConvertibleRecipe } from "./convert.js";
import { detectNonThermomixText, modelBowlStates } from "./repairs.js";

export interface ModelPair {
  converter: string;
  reviewer: string;
}

export interface ModelFinderRow extends ModelPair {
  qualityScore: number;
  costUsd: number | null;
  seconds: number;
  failures: number;
  recipes: number;
}

const TEST_IDS = ["smooth-soup", "bread-dough", "b26-soup-occupied-bowl-prep"];

export function candidatePairs(settings: ThermomixSettings): ModelPair[] {
  const models = thermomixModelFinderCandidates(settings.aiProvider, [
    settings.aiModel,
    settings.reviewer?.model,
  ]);
  return models.map((model) => ({ converter: model, reviewer: model }));
}

export function loadModelFinderRecipes(): Array<{ id: string; recipe: ConvertibleRecipe }> {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, "data", "model-finder-cases.json"),
    join(here, "golden", "golden-cases.json"),
    join(here, "..", "..", "src", "thermomix", "golden", "golden-cases.json"),
  ];
  for (const path of candidates) {
    try {
      const file = JSON.parse(readFileSync(path, "utf8")) as {
        recipes: Array<{ id: string; recipe: ConvertibleRecipe }>;
      };
      return TEST_IDS.map((id) => file.recipes.find((entry) => entry.id === id)).filter(
        (entry): entry is { id: string; recipe: ConvertibleRecipe } => Boolean(entry)
      );
    } catch {
      /* try next */
    }
  }
  return [];
}

interface Usage {
  model: string;
  prompt: number;
  completion: number;
}

function scoreSteps(recipe: ConvertibleRecipe, steps: ThermomixStepSetting[]): number {
  const bowl = modelBowlStates(recipe as never, steps).filter(
    (x: { violation?: boolean }) => x.violation
  ).length;
  const native = detectNonThermomixText(recipe as never, "TM7", steps);
  const stovetop = native.filter(
    (x) => x.code === "equipment_wording" || x.code === "batch_blending"
  ).length;
  const mismatch = native.filter((x) =>
    ["time_mismatch", "temperature_mismatch", "speed_mismatch", "hot_blend_wording"].includes(
      x.code
    )
  ).length;
  const covered = new Set<number>();
  for (const step of steps)
    for (const index of thermomixSourceStepIndexes(step)) covered.add(index);
  let lost = 0;
  for (let i = 0; i < recipe.steps.length; i += 1) if (!covered.has(i)) lost += 1;
  const seen = new Map<string, number>();
  for (const step of steps) {
    const key = (step.text ?? "").toLowerCase().replace(/\s+/g, " ").trim();
    if (key) seen.set(key, (seen.get(key) ?? 0) + 1);
  }
  const duplicates = [...seen.values()].filter((v) => v > 1).reduce((a, b) => a + b - 1, 0);
  const penalty = bowl * 3 + lost * 3 + duplicates * 2 + stovetop + mismatch;
  return Math.max(0, 100 - penalty * 10);
}

const MODEL_LIST_TIMEOUT_MS = 10_000;

interface ModelRate {
  input: number;
  output: number;
}

export interface ModelCatalog {
  /** Model ids the key can access, or null when /models failed, is unsupported or empty. */
  accessible: Set<string> | null;
  /** Per-token USD rates (live for OpenRouter/Abacus, static table for the rest). */
  rates: Map<string, ModelRate>;
}

function staticRates(provider: ThermomixSettings["aiProvider"]): Map<string, ModelRate> {
  const rates = new Map<string, ModelRate>();
  const table = THERMOMIX_STATIC_MODEL_PRICES[provider];
  if (!table) return rates;
  for (const [model, price] of Object.entries(table)) {
    rates.set(model, { input: price.input / 1_000_000, output: price.output / 1_000_000 });
  }
  return rates;
}

function modelsEndpoint(provider: ThermomixSettings["aiProvider"], baseUrl?: string): string {
  const trimmed = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (provider === "anthropic") {
    return `${trimmed || "https://api.anthropic.com/v1"}/models`;
  }
  const base = trimmed || THERMOMIX_PROVIDER_BASE_URLS[provider];
  return base ? `${base}/models` : "";
}

function parseModelEntries(data: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(data)) {
    return data.filter(
      (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object"
    );
  }
  if (!data || typeof data !== "object") return [];
  const record = data as Record<string, unknown>;
  const list = Array.isArray(record.data)
    ? record.data
    : Array.isArray(record.models)
      ? record.models
      : [];
  return list.filter(
    (item): item is Record<string, unknown> => Boolean(item) && typeof item === "object"
  );
}

function parseRate(input: unknown, output: unknown): ModelRate | null {
  if (input === "" || output === "" || input === null || output === null) return null;
  const inputRate = Number(input);
  const outputRate = Number(output);
  if (!Number.isFinite(inputRate) || !Number.isFinite(outputRate)) return null;
  if (inputRate < 0 || outputRate < 0) return null;
  return { input: inputRate, output: outputRate };
}

export async function loadModelCatalog(
  provider: ThermomixSettings["aiProvider"],
  apiKey: string,
  baseUrl: string | undefined,
  fetchImpl: AiFetch
): Promise<ModelCatalog> {
  const rates = staticRates(provider);
  const url = modelsEndpoint(provider, baseUrl);
  if (!url) return { accessible: null, rates };
  let res: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), MODEL_LIST_TIMEOUT_MS);
  try {
    const headers: Record<string, string> =
      provider === "anthropic"
        ? { "x-api-key": apiKey, "anthropic-version": "2023-06-01" }
        : { Authorization: `Bearer ${apiKey}` };
    res = await fetchImpl(url, { headers, signal: controller.signal });
  } catch {
    return { accessible: null, rates };
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) return { accessible: null, rates };
  let data: unknown;
  try {
    data = await res.json();
  } catch {
    return { accessible: null, rates };
  }
  const entries = parseModelEntries(data);
  const ids = new Set<string>();
  for (const entry of entries) {
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (!id) continue;
    ids.add(id);
    if (id.startsWith("models/")) ids.add(id.slice("models/".length));
  }
  if (provider === "openrouter") {
    for (const entry of entries) {
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      const pricing = entry.pricing;
      if (!id || !pricing || typeof pricing !== "object") continue;
      const record = pricing as Record<string, unknown>;
      const rate = parseRate(record.prompt, record.completion);
      if (rate) rates.set(id, rate);
    }
  } else if (provider === "abacus") {
    for (const entry of entries) {
      const id = typeof entry.id === "string" ? entry.id.trim() : "";
      if (!id) continue;
      const rate = parseRate(entry.input_token_rate, entry.output_token_rate);
      if (rate) rates.set(id, rate);
    }
  }
  return { accessible: ids.size > 0 ? ids : null, rates };
}

/** Resolve filtered candidates and per-token rates; failed /models never blocks a run. */
export async function resolveModelFinder(
  settings: ThermomixSettings,
  apiKey: string,
  fetchImpl: AiFetch
): Promise<{ candidates: string[]; rates: Map<string, ModelRate> }> {
  const baseCandidates = thermomixModelFinderCandidates(settings.aiProvider, [
    settings.aiModel,
    settings.reviewer?.model,
  ]);
  if (baseCandidates.length === 0) {
    return { candidates: [], rates: staticRates(settings.aiProvider) };
  }
  const catalog = await loadModelCatalog(
    settings.aiProvider,
    apiKey,
    settings.aiBaseUrl,
    fetchImpl
  );
  const candidates = catalog.accessible
    ? baseCandidates.filter((model) => catalog.accessible!.has(model))
    : baseCandidates;
  return { candidates, rates: catalog.rates };
}

export async function estimateModelFinder(
  settings: ThermomixSettings,
  apiKey: string,
  fetchImpl: AiFetch = globalThis.fetch
): Promise<{
  pairs: ModelPair[];
  recipes: number;
  estimatedCostUsd: number | null;
  calls: number;
}> {
  const { candidates, rates } = await resolveModelFinder(settings, apiKey, fetchImpl);
  const recipes = loadModelFinderRecipes().length;
  const pairs = estimateModelFinderPairs(candidates);
  return {
    pairs,
    recipes,
    calls: pairs.length * recipes * 2,
    estimatedCostUsd: estimateModelFinderCostUsd(candidates, recipes, rates),
  };
}

export async function runModelFinder(
  settings: ThermomixSettings,
  apiKey: string,
  reviewerApiKey: string | null,
  fetchImpl: AiFetch = globalThis.fetch,
  onProgress?: (progress: ThermomixModelFinderProgress) => void
): Promise<{ rows: ModelFinderRow[]; recommended: ModelPair | null; recipes: number }> {
  const { candidates, rates } = await resolveModelFinder(settings, apiKey, fetchImpl);
  const stage1Pairs = candidates.map((model) => ({ converter: model, reviewer: model }));
  const recipes = loadModelFinderRecipes();
  const totalPairs = modelFinderTotalPairCount(candidates.length);
  const total = totalPairs * recipes.length;
  let completed = 0;
  onProgress?.({ completed, total });
  const rows: ModelFinderRow[] = [];

  const runPair = async (pair: ModelPair) => {
    const usage: Usage[] = [];
    const wrapped: AiFetch = async (input, init) => {
      const res = await fetchImpl(input, init);
      try {
        const clone = res.clone();
        const data = (await clone.json()) as {
          usage?: {
            prompt_tokens?: number;
            completion_tokens?: number;
            input_tokens?: number;
            output_tokens?: number;
          };
          model?: string;
        };
        if (data?.usage) {
          let model = pair.converter;
          try {
            const body =
              typeof init?.body === "string"
                ? (JSON.parse(init.body) as {
                    model?: string;
                    response_format?: { json_schema?: { name?: string } };
                  })
                : {};
            if (body.model) model = body.model;
            else if (body.response_format?.json_schema?.name === "thermomix_review") {
              model = pair.reviewer;
            }
          } catch {
            /* ignore */
          }
          usage.push({
            model,
            prompt: data.usage.prompt_tokens ?? data.usage.input_tokens ?? 0,
            completion: data.usage.completion_tokens ?? data.usage.output_tokens ?? 0,
          });
        }
      } catch {
        /* usage optional */
      }
      return res;
    };
    const started = Date.now();
    const scores: number[] = [];
    let failures = 0;
    for (const entry of recipes) {
      try {
        const draft = await convertRecipe({
          recipe: entry.recipe,
          model: "TM7",
          settings: {
            ...settings,
            aiModel: pair.converter,
            reviewer: { ...settings.reviewer, enabled: true, model: pair.reviewer },
          },
          apiKey,
          reviewerApiKey,
          fetchImpl: wrapped,
        });
        scores.push(scoreSteps(entry.recipe, draft.steps));
      } catch {
        failures += 1;
        scores.push(0);
      }
      completed += 1;
      onProgress?.({ completed, total });
    }
    let cost: number | null = 0;
    for (const item of usage) {
      const rate = rates.get(item.model);
      if (!rate) {
        cost = null;
        break;
      }
      cost = (cost ?? 0) + item.prompt * rate.input + item.completion * rate.output;
    }
    if (!usage.length) cost = null;
    rows.push({
      ...pair,
      qualityScore: scores.length
        ? Math.round(scores.reduce((a, b) => a + b, 0) / scores.length)
        : 0,
      costUsd: cost === null ? null : Math.round(cost * 10000) / 10000,
      seconds: Math.round((Date.now() - started) / 100) / 10,
      failures,
      recipes: recipes.length,
    });
  };

  for (const pair of stage1Pairs) await runPair(pair);
  const seen = new Set(rows.map((row) => `${row.converter}\u0000${row.reviewer}`));
  for (const pair of planModelFinderStage2Pairs([...rows], candidates)) {
    if (pair.converter === pair.reviewer) continue;
    const key = `${pair.converter}\u0000${pair.reviewer}`;
    if (seen.has(key)) continue;
    seen.add(key);
    await runPair(pair);
  }
  onProgress?.({ completed: total, total });
  const ordered = orderModelFinderResult({
    rows,
    recommended: null,
    recipes: recipes.length,
  });
  return {
    rows: ordered.rows as ModelFinderRow[],
    recommended: ordered.recommended,
    recipes: ordered.recipes,
  };
}
