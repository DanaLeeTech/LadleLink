import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ThermomixModel, ThermomixSettings, ThermomixStepSetting } from "@ladlelink/types";
import { DEFAULT_THERMOMIX_SETTINGS } from "@ladlelink/types";
import type { AiFetch } from "../ai/index.js";
import { convertRecipe, type AiStepOutput, type ConvertibleRecipe } from "../convert.js";
import type { TechniqueLibrary } from "../library.js";

export interface GoldenCase {
  id: string;
  covers: string;
  recipe: ConvertibleRecipe;
  aiSteps: AiStepOutput[];
  aiStepsByModel?: Partial<Record<ThermomixModel, AiStepOutput[]>>;
}

export interface GoldenCasesFile {
  schemaVersion: number;
  recipes: GoldenCase[];
}

export interface GoldenExpectedFile {
  schemaVersion: number;
  promptVersion: string;
  profileVersion: string;
  libraryVersion: string;
  models: Record<string, Partial<Record<ThermomixModel, ThermomixStepSetting[]>>>;
}

const dataDir = dirname(fileURLToPath(import.meta.url));

export function loadGoldenCases(): GoldenCasesFile {
  return JSON.parse(readFileSync(join(dataDir, "golden-cases.json"), "utf8")) as GoldenCasesFile;
}

export function loadGoldenExpected(): GoldenExpectedFile {
  return JSON.parse(
    readFileSync(join(dataDir, "golden-expected.json"), "utf8")
  ) as GoldenExpectedFile;
}

export function goldenAiSteps(entry: GoldenCase, model: ThermomixModel): AiStepOutput[] {
  return entry.aiStepsByModel?.[model] ?? entry.aiSteps;
}

export function mockGoldenFetch(aiSteps: AiStepOutput[]): AiFetch {
  return (async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ steps: aiSteps }) } }] }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    )) as typeof fetch;
}

export function goldenSettings(overrides: Partial<ThermomixSettings> = {}): ThermomixSettings {
  return {
    ...DEFAULT_THERMOMIX_SETTINGS,
    enabled: true,
    aiProvider: "openai",
    aiModel: "gpt-4o-mini",
    ...overrides,
  };
}

/** JSON round trip drops undefined optional fields, matching what is stored and expected. */
export function normaliseGoldenSteps(steps: ThermomixStepSetting[]): ThermomixStepSetting[] {
  return JSON.parse(JSON.stringify(steps)) as ThermomixStepSetting[];
}

export async function runGoldenMockedCase(
  entry: GoldenCase,
  model: ThermomixModel,
  options: { library?: TechniqueLibrary } = {}
): Promise<ThermomixStepSetting[]> {
  const draft = await convertRecipe({
    recipe: entry.recipe,
    model,
    settings: goldenSettings(),
    apiKey: "golden-mock-key",
    fetchImpl: mockGoldenFetch(goldenAiSteps(entry, model)),
    ...(options.library ? { library: options.library } : {}),
  });
  return normaliseGoldenSteps(draft.steps);
}
