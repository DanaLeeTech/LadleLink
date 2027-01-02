import { isDeepStrictEqual } from "node:util";
import { THERMOMIX_MODELS } from "@ladlelink/types";
import { convertRecipe } from "../convert.js";
import { libraryVersion } from "../library.js";
import { profileVersion } from "../profiles.js";
import { PROMPT_VERSION } from "../prompt.js";
import { scrubThermomixSecrets } from "../settings.js";
import {
  loadGoldenCases,
  loadGoldenExpected,
  normaliseGoldenSteps,
  runGoldenMockedCase,
} from "./golden.js";

interface Failure {
  id: string;
  model: string;
  message: string;
}

function describeDifference(actual: unknown, expected: unknown): string {
  return `Actual:\n${JSON.stringify(actual, null, 2)}\nExpected:\n${JSON.stringify(expected, null, 2)}`;
}

async function runMocked(): Promise<Failure[]> {
  const cases = loadGoldenCases();
  const expected = loadGoldenExpected();
  const failures: Failure[] = [];
  if (
    expected.promptVersion !== PROMPT_VERSION ||
    expected.profileVersion !== profileVersion ||
    expected.libraryVersion !== libraryVersion
  ) {
    failures.push({
      id: "metadata",
      model: "-",
      message: `Golden expectations were made with prompt ${expected.promptVersion}, profile ${expected.profileVersion}, library ${expected.libraryVersion}; now prompt ${PROMPT_VERSION}, profile ${profileVersion}, library ${libraryVersion}. Review the changes and regenerate golden-expected.json deliberately.`,
    });
  }
  for (const entry of cases.recipes) {
    for (const model of THERMOMIX_MODELS) {
      const want = expected.models[entry.id]?.[model];
      if (!want) {
        failures.push({ id: entry.id, model, message: "No expected conversion stored." });
        continue;
      }
      try {
        const got = await runGoldenMockedCase(entry, model);
        if (!isDeepStrictEqual(got, want)) {
          failures.push({
            id: entry.id,
            model,
            message: `Conversion differs.\n${describeDifference(got, want)}`,
          });
        }
      } catch (err) {
        failures.push({
          id: entry.id,
          model,
          message: `Conversion failed: ${err instanceof Error ? err.message : String(err)}`,
        });
      }
    }
  }
  return failures;
}

async function runLive(): Promise<Failure[]> {
  const dataDir = process.env.DATA_DIR;
  if (!dataDir) {
    console.error("Set DATA_DIR to the LadleLink data folder when running with --live.");
    process.exitCode = 1;
    return [];
  }
  const { openDatabase, RecipeStore, resolvePaths } = await import("../../db/store.js");
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  const store = new RecipeStore(db, paths.photosDir);
  try {
    const settings = store.getThermomixSettings();
    const apiKey = store.getThermomixProviderKey("ai", settings.aiProvider);
    const reviewerApiKey = store.getThermomixProviderKey("reviewer", settings.reviewer.provider);
    if (!apiKey) {
      console.error("No AI API key is saved in that data folder.");
      process.exitCode = 1;
      return [];
    }
    const cases = loadGoldenCases();
    const expected = loadGoldenExpected();
    const failures: Failure[] = [];
    for (const entry of cases.recipes) {
      for (const model of THERMOMIX_MODELS) {
        const want = expected.models[entry.id]?.[model];
        try {
          const draft = await convertRecipe({
            recipe: entry.recipe,
            model,
            settings,
            apiKey,
            reviewerApiKey,
          });
          const steps = normaliseGoldenSteps(draft.steps);
          if (!isDeepStrictEqual(steps, want)) {
            failures.push({
              id: entry.id,
              model,
              message: `Live conversion differs from the golden expectation.\n${describeDifference(steps, want)}`,
            });
          }
        } catch (err) {
          failures.push({
            id: entry.id,
            model,
            message: scrubThermomixSecrets(
              `Live conversion failed: ${err instanceof Error ? err.message : String(err)}`,
              [apiKey, reviewerApiKey]
            ),
          });
        }
      }
    }
    return failures;
  } finally {
    db.close();
  }
}

const live = process.argv.includes("--live");
const failures = live ? await runLive() : await runMocked();
if (failures.length) {
  for (const failure of failures) {
    console.error(`FAIL ${failure.id} ${failure.model}: ${failure.message}`);
  }
  console.error(`Thermomix golden set finished with ${failures.length} failure(s).`);
  process.exitCode = 1;
} else if (!process.exitCode) {
  const cases = loadGoldenCases();
  const label = live ? "live provider" : "mocked AI";
  console.log(
    `Thermomix golden set passed: ${cases.recipes.length} recipes x ${THERMOMIX_MODELS.length} models (${label}).`
  );
}
