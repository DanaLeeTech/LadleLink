import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ThermomixModelFinderProgress,
  ThermomixSettings,
  ThermomixStepSetting,
} from "@ladlelink/types";
import {
  estimateModelFinderCostUsd,
  estimateModelFinderPairs,
  modelFinderTotalPairCount,
  orderModelFinderResult,
  planModelFinderStage2Pairs,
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

const ABACUS_CANDIDATES = [
  "gpt-4.1-mini",
  "gpt-4o-mini",
  "gpt-5.4-nano",
  "gemini-3.1-flash-lite",
  "zai-org/GLM-5.3-Flash",
  "deepseek-ai/DeepSeek-V4.1-Flash-1214",
];

export function candidatePairs(settings: ThermomixSettings): ModelPair[] {
  const models = new Set<string>();
  if (settings.aiProvider === "abacus") for (const model of ABACUS_CANDIDATES) models.add(model);
  if (settings.aiModel) models.add(settings.aiModel);
  if (settings.reviewer?.model) models.add(settings.reviewer.model);
  return [...models].slice(0, 6).map((model) => ({ converter: model, reviewer: model }));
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

async function loadRates(
  settings: ThermomixSettings,
  apiKey: string,
  fetchImpl: AiFetch
): Promise<Map<string, { input: number; output: number }>> {
  const rates = new Map<string, { input: number; output: number }>();
  if (settings.aiProvider !== "abacus") return rates;
  try {
    const base = (settings.aiBaseUrl || "https://routellm.abacus.ai/v1").replace(/\/$/, "");
    const res = await fetchImpl(`${base}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    if (!res.ok) return rates;
    const data = (await res.json()) as { data?: Array<Record<string, unknown>> };
    for (const model of data.data ?? []) {
      const id = String(model.id ?? "");
      const input = Number(model.input_token_rate);
      const output = Number(model.output_token_rate);
      if (id && Number.isFinite(input) && Number.isFinite(output)) rates.set(id, { input, output });
    }
  } catch {
    /* rates stay unknown */
  }
  return rates;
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
  const candidates = candidatePairs(settings).map((pair) => pair.converter);
  const recipes = loadModelFinderRecipes().length;
  const rates = await loadRates(settings, apiKey, fetchImpl);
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
  const stage1Pairs = candidatePairs(settings);
  const candidates = stage1Pairs.map((pair) => pair.converter);
  const recipes = loadModelFinderRecipes();
  const totalPairs = modelFinderTotalPairCount(candidates.length);
  const total = totalPairs * recipes.length;
  let completed = 0;
  onProgress?.({ completed, total });
  const rates = await loadRates(settings, apiKey, fetchImpl);
  const rows: ModelFinderRow[] = [];

  const runPair = async (pair: ModelPair) => {
    const usage: Usage[] = [];
    const wrapped: AiFetch = async (input, init) => {
      const res = await fetchImpl(input, init);
      try {
        const clone = res.clone();
        const data = (await clone.json()) as {
          usage?: { prompt_tokens?: number; completion_tokens?: number };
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
            prompt: data.usage.prompt_tokens ?? 0,
            completion: data.usage.completion_tokens ?? 0,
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
