import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RecipeInput, ThermomixStepSetting } from "@ladlelink/types";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";
import { authMiddleware } from "../middleware/auth.js";
import { thermomixRouter } from "./thermomix.js";
import { recipesRouter } from "./recipes.js";
import { thermomixRecipeHash } from "../thermomix/cache.js";
import { buildTechniqueLibrary } from "../thermomix/library.js";
import { profileVersion } from "../thermomix/profiles.js";
import { PROMPT_VERSION } from "../thermomix/prompt.js";
import type {
  CookidooAdapter,
  CookidooAdapterConfig,
  CookidooPushRecipe,
} from "../thermomix/cookidoo/index.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

interface CapturedCall {
  url: string;
  method: string;
  body: Record<string, unknown>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function completion(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

function completionQueue(responses: Response[]) {
  const queue = [...responses];
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      body:
        typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {},
    });
    const next = queue.shift();
    if (!next) throw new Error("Unexpected extra AI request in test");
    return next;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function withServer(
  options: {
    authToken?: string;
    fetchImpl?: typeof fetch;
    cookidooFactory?: (config: CookidooAdapterConfig) => CookidooAdapter;
  },
  run: (ctx: {
    store: RecipeStore;
    baseUrl: string;
    dbPath: string;
    photosDir: string;
  }) => Promise<void>
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-thermomix2-test-"));
  tempDirs.push(dataDir);
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  const store = new RecipeStore(db, paths.photosDir);
  const fetchImpl =
    options.fetchImpl ??
    ((async () => {
      throw new Error("Unexpected network request in test");
    }) as typeof fetch);
  const app = express();
  app.use(express.json());
  app.use("/api", authMiddleware(options.authToken));
  app.use(
    "/api/thermomix",
    thermomixRouter(store, {
      fetchImpl,
      cookidooFactory: options.cookidooFactory,
    })
  );
  app.use("/api/recipes", recipesRouter(store));
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  try {
    await run({
      store,
      baseUrl: `http://127.0.0.1:${address.port}`,
      dbPath: paths.dbPath,
      photosDir: paths.photosDir,
    });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

const recipeInput: RecipeInput = {
  title: "[QA-TEMP] Build2 soup",
  servings: 4,
  ingredients: [
    { quantity: 1, unit: "cup", name: "onion" },
    { quantity: 100, unit: "g", name: "butter" },
  ],
  steps: ["Chop the onion.", "Melt the butter for 2 minutes."],
};

const aiSteps = [
  {
    stepIndex: 0,
    text: "Chop the onion.",
    techniqueId: "chop_coarse",
    timeSec: null,
    ingredientRefs: [0],
    note: "",
  },
  {
    stepIndex: 1,
    text: "Melt the butter for 2 minutes.",
    techniqueId: "melt_butter",
    timeSec: 120,
    ingredientRefs: [1],
    note: "",
  },
];

async function enableThermomix(baseUrl: string, extra: Record<string, unknown> = {}) {
  const settings = await fetch(`${baseUrl}/api/thermomix/settings`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      enabled: true,
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      ...extra,
    }),
  });
  assert.equal(settings.status, 200);
  const secret = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ value: "build2-test-key-1234" }),
  });
  assert.equal(secret.status, 200);
}

async function convert(baseUrl: string, body: Record<string, unknown>) {
  return fetch(`${baseUrl}/api/thermomix/convert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("Thermomix conversion cache and versions", () => {
  it("caches by recipe hash and versions, marks older conversions, and reconverts on change", async () => {
    const { fetchImpl, calls } = completionQueue(
      Array.from({ length: 8 }, () => completion(JSON.stringify({ steps: aiSteps })))
    );
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await enableThermomix(baseUrl);
      const recipe = store.create(recipeInput);

      const first = await convert(baseUrl, { recipeId: recipe.id });
      assert.equal(first.status, 200);
      const firstBody = (await first.json()) as {
        cached: boolean;
        recipeId: string;
        recipeHash: string;
        model: string;
        steps: ThermomixStepSetting[];
      };
      assert.equal(firstBody.cached, false);
      assert.equal(firstBody.recipeId, recipe.id);
      assert.equal(firstBody.model, "TM7");
      assert.equal(firstBody.steps[0]!.timeSec, 5);
      assert.equal(firstBody.steps[1]!.timeSec, 120);
      assert.equal(calls.length, 1);

      const saved = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}?model=TM7`);
      assert.equal(saved.status, 200);
      const savedBody = (await saved.json()) as {
        conversion: {
          recipeId: string;
          model: string;
          recipeHash: string;
          editedByUser: boolean;
          steps: ThermomixStepSetting[];
        };
        outdated: boolean;
      };
      assert.equal(savedBody.outdated, false);
      assert.equal(savedBody.conversion.recipeId, recipe.id);
      assert.equal(savedBody.conversion.model, "TM7");
      assert.equal(savedBody.conversion.recipeHash, firstBody.recipeHash);
      assert.equal(savedBody.conversion.editedByUser, false);
      assert.equal(savedBody.conversion.steps[1]!.timeSec, 120);

      // Second conversion with the same recipe/model/versions reuses the cache.
      const cached = await convert(baseUrl, { recipeId: recipe.id, model: "TM7" });
      assert.equal(cached.status, 200);
      assert.equal(((await cached.json()) as { cached: boolean }).cached, true);
      assert.equal(calls.length, 1);

      // Change the recipe: the saved conversion is marked older and convert calls the AI again.
      store.update(recipe.id, { ...recipeInput, title: "[QA-TEMP] Build2 soup changed" });
      const stale = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}?model=TM7`);
      const staleBody = (await stale.json()) as {
        outdated: boolean;
        message: string;
        reasons: string[];
      };
      assert.equal(staleBody.outdated, true);
      assert.equal(staleBody.message, "Conversion was made with older settings.");
      assert.ok(staleBody.reasons.includes("the recipe changed"));

      const reconverted = await convert(baseUrl, { recipeId: recipe.id, model: "TM7" });
      assert.equal(reconverted.status, 200);
      assert.equal(((await reconverted.json()) as { cached: boolean }).cached, false);
      assert.equal(calls.length, 2);

      // Another model has its own cache entry.
      const tm6 = await convert(baseUrl, { recipeId: recipe.id, model: "TM6" });
      assert.equal(tm6.status, 200);
      const tm6Body = (await tm6.json()) as { model: string; cached: boolean };
      assert.equal(tm6Body.model, "TM6");
      assert.equal(tm6Body.cached, false);
      assert.equal(calls.length, 3);
      const tm7StillCurrent = (await (
        await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}?model=TM7`)
      ).json()) as { outdated: boolean };
      assert.equal(tm7StillCurrent.outdated, false);

      // A learned override changes the library version: older conversions flag and convert misses.
      const override = await fetch(`${baseUrl}/api/thermomix/overrides`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          techniqueId: "chop_coarse",
          model: "TM7",
          settings: { timeSec: 7, speed: "4" },
        }),
      });
      assert.equal(override.status, 201);
      const overrideBody = (await override.json()) as { libraryVersion: string };
      assert.notEqual(overrideBody.libraryVersion, "2026-12-26.1");

      const libraryStale = (await (
        await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}?model=TM7`)
      ).json()) as {
        outdated: boolean;
        message: string;
        reasons: string[];
      };
      assert.equal(libraryStale.outdated, true);
      assert.equal(libraryStale.message, "Conversion was made with older settings.");
      assert.ok(libraryStale.reasons.includes("the technique library changed"));

      const afterOverride = await convert(baseUrl, { recipeId: recipe.id, model: "TM7" });
      assert.equal(afterOverride.status, 200);
      const afterOverrideBody = (await afterOverride.json()) as {
        cached: boolean;
        steps: ThermomixStepSetting[];
      };
      assert.equal(afterOverrideBody.cached, false);
      assert.equal(afterOverrideBody.steps[0]!.timeSec, 7);
      assert.equal(afterOverrideBody.steps[0]!.speed, "4");
      assert.equal(calls.length, 4);

      // Forced conversion skips the cache.
      const forced = await convert(baseUrl, { recipeId: recipe.id, model: "TM7", force: true });
      assert.equal(forced.status, 200);
      assert.equal(((await forced.json()) as { cached: boolean }).cached, false);
      assert.equal(calls.length, 5);
    });
  });

  it("saves reviewed/edited conversions with validation flags and removes them with the recipe", async () => {
    await withServer({}, async ({ baseUrl, store }) => {
      await enableThermomix(baseUrl);
      const recipe = store.create(recipeInput);

      const put = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "TM31",
          steps: [
            {
              stepIndex: 0,
              techniqueId: "melt_butter",
              timeSec: 120,
              temperature: 75,
              speed: "2",
              reverse: false,
            },
            { stepIndex: 1, techniqueId: null },
          ],
        }),
      });
      assert.equal(put.status, 200);
      const saved = (await put.json()) as {
        recipeId: string;
        model: string;
        editedByUser: boolean;
        steps: ThermomixStepSetting[];
      };
      assert.equal(saved.recipeId, recipe.id);
      assert.equal(saved.model, "TM31");
      assert.equal(saved.editedByUser, true);
      // TM31 temp 75 is not a button; stored normalised copy rounds and flags it (never silent).
      assert.equal(saved.steps[0]!.temperature, 70);
      assert.equal(
        saved.steps[0]!.flags.some(
          (flag) => flag.code === "temperature_rounded" && flag.severity === "info"
        ),
        true
      );
      assert.equal(
        saved.steps[1]!.flags.some((flag) => flag.code === "needs_settings"),
        true
      );

      const validate = await fetch(`${baseUrl}/api/thermomix/validate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "TM31",
          steps: [
            {
              stepIndex: 0,
              techniqueId: "chop_coarse",
              timeSec: 10,
              temperature: 100,
              speed: "8",
            },
          ],
        }),
      });
      assert.equal(validate.status, 200);
      const validated = (await validate.json()) as {
        steps: ThermomixStepSetting[];
        flags: Array<{ code: string; severity: string }>;
      };
      assert.equal(validated.steps[0]!.speed, "8");
      assert.equal(
        validated.flags.some(
          (flag) => flag.code === "speed_with_heat" && flag.severity === "warning"
        ),
        true
      );

      const invalidBodies: Array<[unknown, RegExp]> = [
        [{ model: "TM99", steps: [] }, /Thermomix model/],
        [{ model: "TM31", steps: "nope" }, /Steps must be a list/],
        [{ model: "TM31", steps: [] }, /Add at least one step/],
        [
          {
            model: "TM31",
            steps: [
              { stepIndex: 0, techniqueId: "chop_coarse", temperature: "hot" },
              { stepIndex: 1, techniqueId: null },
            ],
          },
          /Temperature must be/,
        ],
        [
          {
            model: "TM31",
            steps: [
              { stepIndex: 0, techniqueId: "chop_coarse", speed: "warp" },
              { stepIndex: 1, techniqueId: null },
            ],
          },
          /Speed must be/,
        ],
        [
          {
            model: "TM31",
            steps: [
              { stepIndex: 0, techniqueId: "" },
              { stepIndex: 1, techniqueId: null },
            ],
          },
          /Technique must be/,
        ],
      ];
      for (const [body, pattern] of invalidBodies) {
        const res = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.match(((await res.json()) as { error: string }).error, pattern);
      }

      // Delete recipe via API cleans up conversions.
      const deleted = await fetch(`${baseUrl}/api/recipes/${recipe.id}`, { method: "DELETE" });
      assert.equal(deleted.status, 204);
      assert.equal(store.getThermomixConversion(recipe.id, "TM31"), null);
      const missing = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}`);
      assert.equal(missing.status, 404);

      const missingSave = await fetch(`${baseUrl}/api/thermomix/conversions/does-not-exist`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: "TM31", steps: [] }),
      });
      assert.equal(missingSave.status, 404);
    });
  });

  it("migrations 006 and 007 are additive and applied with migrations 001-007", async () => {
    const migration = readFileSync(
      fileURLToPath(new URL("../db/migrations/006_thermomix.sql", import.meta.url)),
      "utf8"
    );
    assert.match(migration, /CREATE TABLE IF NOT EXISTS thermomix_conversions/);
    assert.match(migration, /CREATE TABLE IF NOT EXISTS thermomix_overrides/);
    assert.match(migration, /CREATE TABLE IF NOT EXISTS thermomix_custom_techniques/);
    assert.equal(
      /\b(ALTER TABLE|DROP TABLE|UPDATE recipes|DELETE FROM recipes|INSERT INTO recipes)\b/i.test(
        migration
      ),
      false
    );
    const migration7 = readFileSync(
      fileURLToPath(new URL("../db/migrations/007_thermomix_reviewer.sql", import.meta.url)),
      "utf8"
    );
    assert.match(migration7, /ALTER TABLE thermomix_conversions ADD COLUMN reviewer_key/);
    assert.match(
      migration7,
      /ALTER TABLE thermomix_conversions ADD COLUMN reviewer_prompt_version/
    );
    assert.equal(
      /\b(DROP TABLE|UPDATE recipes|DELETE FROM recipes|INSERT INTO recipes)\b/i.test(migration7),
      false
    );

    const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-thermomix-migrate-"));
    tempDirs.push(dataDir);
    const paths = resolvePaths(dataDir);
    const first = openDatabase(paths.dbPath);
    const store = new RecipeStore(first, paths.photosDir);
    const recipe = store.create(recipeInput);
    const migrations = (
      first.prepare("SELECT id FROM schema_migrations ORDER BY id").all() as Array<{ id: string }>
    ).map((row) => row.id);
    assert.deepEqual(migrations, [
      "001_init.sql",
      "002_sections.sql",
      "003_image_url.sql",
      "004_measurement_region.sql",
      "005_photos.sql",
      "006_thermomix.sql",
      "007_thermomix_reviewer.sql",
      "008_thermomix_accessories.sql",
    ]);
    const tables = (
      first
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    assert.ok(tables.includes("thermomix_conversions"));
    assert.ok(tables.includes("thermomix_overrides"));
    assert.ok(tables.includes("thermomix_custom_techniques"));
    first.close();

    // Reopening the database leaves the existing recipe untouched.
    const second = openDatabase(paths.dbPath);
    try {
      const reopened = new RecipeStore(second, paths.photosDir).get(recipe.id);
      assert.equal(reopened?.title, recipe.title);
      assert.deepEqual(reopened?.steps, recipe.steps);
      assert.deepEqual(reopened?.ingredients, recipe.ingredients);
    } finally {
      second.close();
    }
  });
});

describe("Thermomix learned overrides and custom techniques", () => {
  it("lists, applies, validates and removes overrides and custom techniques", async () => {
    let customTechniqueId = "";
    let aiCall = 0;
    const calls: CapturedCall[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      aiCall += 1;
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {},
      });
      const steps =
        aiCall === 1 ? aiSteps : [{ ...aiSteps[0], techniqueId: customTechniqueId }, aiSteps[1]];
      return completion(JSON.stringify({ steps }));
    }) as typeof fetch;
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await enableThermomix(baseUrl);
      const recipe = store.create(recipeInput);

      const initial = await fetch(`${baseUrl}/api/thermomix/profiles`);
      const initialBody = (await initial.json()) as {
        libraryVersion: string;
        techniques: Array<{ id: string; label: string; models: string[]; status: string }>;
        overrides: unknown[];
        customTechniques: unknown[];
      };
      assert.equal(initialBody.libraryVersion, "2026-12-26.1");
      assert.equal(initialBody.techniques.length, 45);
      assert.deepEqual(initialBody.overrides, []);
      assert.deepEqual(initialBody.customTechniques, []);

      const created = await fetch(`${baseUrl}/api/thermomix/overrides`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          techniqueId: "chop_coarse",
          model: "TM6",
          settings: { timeSec: 7, speed: "4", reverse: false },
        }),
      });
      assert.equal(created.status, 201);
      const createdBody = (await created.json()) as {
        override: { techniqueId: string; model: string; settings: Record<string, unknown> };
        libraryVersion: string;
      };
      assert.equal(createdBody.override.techniqueId, "chop_coarse");
      assert.equal(createdBody.override.model, "TM6");
      assert.deepEqual(createdBody.override.settings, { timeSec: 7, speed: "4", reverse: false });
      assert.notEqual(createdBody.libraryVersion, "2026-12-26.1");

      const profiles = (await (await fetch(`${baseUrl}/api/thermomix/profiles`)).json()) as {
        libraryVersion: string;
        overrides: Array<{ techniqueId: string; model: string }>;
      };
      assert.equal(profiles.libraryVersion, createdBody.libraryVersion);
      assert.equal(profiles.overrides.length, 1);

      // Next conversion uses the override's settings for the technique.
      const converted = await convert(baseUrl, { recipeId: recipe.id, model: "TM6" });
      assert.equal(converted.status, 200);
      const convertedBody = (await converted.json()) as {
        steps: ThermomixStepSetting[];
        libraryVersion: string;
      };
      assert.equal(convertedBody.libraryVersion, createdBody.libraryVersion);
      assert.equal(convertedBody.steps[0]!.timeSec, 7);
      assert.equal(convertedBody.steps[0]!.speed, "4");
      assert.equal(calls.length, 1);

      for (const [body, pattern] of [
        [{ techniqueId: "missing", model: "TM6", settings: {} }, /not in the library/],
        [{ techniqueId: "slow_cook", model: "TM31", settings: {} }, /not available on TM31/],
        [{ techniqueId: "chop_coarse", model: "TM99", settings: {} }, /Thermomix model/],
        [{ techniqueId: "chop_coarse", model: "TM6", settings: { timeSec: -1 } }, /Time must be/],
      ] as Array<[Record<string, unknown>, RegExp]>) {
        const res = await fetch(`${baseUrl}/api/thermomix/overrides`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.match(((await res.json()) as { error: string }).error, pattern);
      }

      // Custom technique created from an edited step.
      const custom = await fetch(`${baseUrl}/api/thermomix/custom-techniques`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          label: "Gentle fold",
          model: "TM6",
          settings: { timeSec: 15, speed: "1", reverse: true },
        }),
      });
      assert.equal(custom.status, 201);
      const customBody = (await custom.json()) as {
        technique: {
          id: string;
          label: string;
          models: string[];
          status: string;
          settings: Record<string, Record<string, unknown>>;
        };
        libraryVersion: string;
      };
      assert.equal(customBody.technique.label, "Gentle fold");
      assert.deepEqual(customBody.technique.models, ["TM6"]);
      assert.equal(customBody.technique.status, "custom");
      assert.deepEqual(customBody.technique.settings.TM6, {
        timeSec: 15,
        speed: "1",
        reverse: true,
      });

      const customProfiles = (await (await fetch(`${baseUrl}/api/thermomix/profiles`)).json()) as {
        libraryVersion: string;
        techniques: Array<{ id: string; label: string; status: string }>;
        customTechniques: Array<{ id: string }>;
      };
      assert.equal(customProfiles.libraryVersion, customBody.libraryVersion);
      assert.equal(customProfiles.techniques.length, 46);
      assert.equal(
        customProfiles.techniques.find((technique) => technique.id === customBody.technique.id)
          ?.label,
        "Gentle fold"
      );
      assert.equal(customProfiles.customTechniques.length, 1);
      customTechniqueId = customBody.technique.id;
      assert.match(customTechniqueId, /^custom-gentle-fold-/);

      // Conversion using the custom technique id picks up its settings.
      const customConverted = await convert(baseUrl, { recipeId: recipe.id, model: "TM6" });
      assert.equal(customConverted.status, 200);
      const customConvertedBody = (await customConverted.json()) as {
        cached: boolean;
        steps: ThermomixStepSetting[];
      };
      assert.equal(customConvertedBody.cached, false);
      assert.equal(customConvertedBody.steps[0]!.techniqueId, customTechniqueId);
      assert.equal(customConvertedBody.steps[0]!.timeSec, 15);
      assert.equal(customConvertedBody.steps[0]!.speed, "1");
      assert.equal(customConvertedBody.steps[0]!.reverse, true);
      assert.equal(calls.length, 2);

      // Removing the override restores the seed library version; unknown removals 404.
      const removed = await fetch(`${baseUrl}/api/thermomix/overrides/chop_coarse?model=TM6`, {
        method: "DELETE",
      });
      assert.equal(removed.status, 200);
      const removedBody = (await removed.json()) as { removed: boolean; libraryVersion: string };
      assert.equal(removedBody.removed, true);
      // The custom technique is still saved, so the library still has a user hash.
      assert.notEqual(removedBody.libraryVersion, "2026-12-26.1");
      assert.notEqual(removedBody.libraryVersion, createdBody.libraryVersion);
      const removeAgain = await fetch(`${baseUrl}/api/thermomix/overrides/chop_coarse?model=TM6`, {
        method: "DELETE",
      });
      assert.equal(removeAgain.status, 404);
      const badDelete = await fetch(`${baseUrl}/api/thermomix/overrides/chop_coarse`, {
        method: "DELETE",
      });
      assert.equal(badDelete.status, 400);

      const removedCustom = await fetch(
        `${baseUrl}/api/thermomix/custom-techniques/${customBody.technique.id}`,
        { method: "DELETE" }
      );
      assert.equal(removedCustom.status, 200);
      const removedCustomBody = (await removedCustom.json()) as { libraryVersion: string };
      assert.equal(removedCustomBody.libraryVersion, "2026-12-26.1");
      const missingCustom = await fetch(
        `${baseUrl}/api/thermomix/custom-techniques/${customBody.technique.id}`,
        { method: "DELETE" }
      );
      assert.equal(missingCustom.status, 404);

      for (const [body, pattern] of [
        [{ label: "", model: "TM6", settings: {} }, /label is required/],
        [{ label: "x".repeat(61), model: "TM6", settings: {} }, /60 characters/],
        [{ label: "Fold", model: "TM99", settings: {} }, /Thermomix model/],
        [{ label: "Fold", model: "TM6", settings: { speed: "warp" } }, /Speed must be/],
      ] as Array<[Record<string, unknown>, RegExp]>) {
        const res = await fetch(`${baseUrl}/api/thermomix/custom-techniques`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.match(((await res.json()) as { error: string }).error, pattern);
      }

      // Feature off: learning routes refuse changes.
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: false }),
      });
      const off = await fetch(`${baseUrl}/api/thermomix/overrides`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ techniqueId: "chop_coarse", model: "TM6", settings: {} }),
      });
      assert.equal(off.status, 400);
      assert.match(((await off.json()) as { error: string }).error, /turned off/);
    });
  });
});

describe("Thermomix Cookidoo routes", () => {
  it("tests login and pushes saved conversions through the injected adapter, scrubbing secrets", async () => {
    const configs: CookidooAdapterConfig[] = [];
    const logins: number[] = [];
    const pushes: CookidooPushRecipe[] = [];
    let failMessage: string | null = null;
    const password = "cookidoo-password-4321";
    const fakeAdapter: CookidooAdapter = {
      login: async () => {
        logins.push(1);
        if (failMessage) throw new Error(failMessage);
      },
      pushCreatedRecipe: async (recipe) => {
        pushes.push(recipe);
        if (failMessage) throw new Error(failMessage);
        return {
          id: "push-123",
          url: "https://cookidoo.com.au/created-recipes/public/recipes/en-AU/push-123",
          failures: [],
          imageUploaded: false,
        };
      },
    };
    await withServer(
      {
        cookidooFactory: (config) => {
          configs.push(config);
          return fakeAdapter;
        },
      },
      async ({ baseUrl, store }) => {
        const recipe = store.create(recipeInput);

        const off = await fetch(`${baseUrl}/api/thermomix/cookidoo/test`, { method: "POST" });
        assert.equal(off.status, 400);
        assert.match(((await off.json()) as { error: string }).error, /turned off/);

        await enableThermomix(baseUrl);

        const cookidooOff = await fetch(`${baseUrl}/api/thermomix/cookidoo/test`, {
          method: "POST",
        });
        assert.equal(cookidooOff.status, 400);
        assert.match(
          ((await cookidooOff.json()) as { error: string }).error,
          /Cookidoo is turned off/
        );

        await fetch(`${baseUrl}/api/thermomix/settings`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            cookidooEnabled: true,
            cookidooEmail: "cook@example.com",
            cookidooCountry: "au",
            cookidooLanguage: "en-AU",
          }),
        });
        const noPassword = await fetch(`${baseUrl}/api/thermomix/cookidoo/test`, {
          method: "POST",
        });
        assert.equal(noPassword.status, 400);
        assert.match(((await noPassword.json()) as { error: string }).error, /Cookidoo password/);

        await fetch(`${baseUrl}/api/thermomix/secrets/cookidoo-password`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value: password }),
        });

        const tested = await fetch(`${baseUrl}/api/thermomix/cookidoo/test`, { method: "POST" });
        assert.equal(tested.status, 200);
        assert.deepEqual(await tested.json(), { ok: true, message: "Cookidoo login works." });
        assert.equal(configs.length, 1);
        assert.equal(configs[0]!.email, "cook@example.com");
        assert.equal(configs[0]!.password, password);
        assert.equal(configs[0]!.country, "au");
        assert.equal(configs[0]!.language, "en-AU");
        assert.equal(logins.length, 1);

        const beforeSave = await fetch(`${baseUrl}/api/thermomix/cookidoo/push`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recipeId: recipe.id }),
        });
        assert.equal(beforeSave.status, 400);
        assert.match(
          ((await beforeSave.json()) as { error: string }).error,
          /Save a Thermomix version/
        );

        const saved = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model: "TM7",
            steps: [
              {
                stepIndex: 0,
                techniqueId: "chop_coarse",
                timeSec: 5,
                speed: "5",
                reverse: false,
              },
              {
                stepIndex: 1,
                techniqueId: "melt_butter",
                timeSec: 120,
                temperature: 70,
                speed: "2",
                reverse: false,
              },
            ],
          }),
        });
        assert.equal(saved.status, 200);

        const pushed = await fetch(`${baseUrl}/api/thermomix/cookidoo/push`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recipeId: recipe.id, model: "TM7" }),
        });
        assert.equal(pushed.status, 200);
        const pushedBody = (await pushed.json()) as {
          ok: boolean;
          id: string;
          url: string;
          message: string;
        };
        assert.equal(pushedBody.ok, true);
        assert.equal(pushedBody.id, "push-123");
        assert.match(pushedBody.url, /cookidoo\.com\.au/);
        assert.equal(pushes.length, 1);
        assert.equal(pushes[0]!.title, recipe.title);
        assert.equal(pushes[0]!.servings, 4);
        assert.deepEqual(pushes[0]!.ingredients, [
          { text: "250 ml onion", name: "onion" },
          { text: "100 g butter", name: "butter" },
        ]);
        assert.equal(pushes[0]!.steps.length, 2);
        assert.equal(pushes[0]!.steps[0]!.setting?.timeSec, 5);
        assert.equal(pushes[0]!.steps[0]!.setting?.speed, "5");
        assert.equal(pushes[0]!.steps[1]!.setting?.temperature, 70);

        // Failures come back as a clear message with the password scrubbed.
        failMessage = `Cookidoo rejected password ${password}`;
        const testFailure = await fetch(`${baseUrl}/api/thermomix/cookidoo/test`, {
          method: "POST",
        });
        assert.equal(testFailure.status, 200);
        const testFailureBody = (await testFailure.json()) as { ok: boolean; message: string };
        assert.equal(testFailureBody.ok, false);
        assert.equal(testFailureBody.message.includes(password), false);
        assert.match(testFailureBody.message, /\[redacted\]/);

        const pushFailure = await fetch(`${baseUrl}/api/thermomix/cookidoo/push`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recipeId: recipe.id }),
        });
        assert.equal(pushFailure.status, 200);
        const pushFailureBody = (await pushFailure.json()) as { ok: boolean; message: string };
        assert.equal(pushFailureBody.ok, false);
        assert.equal(pushFailureBody.message.includes(password), false);
        assert.match(pushFailureBody.message, /\[redacted\]/);

        const badModel = await fetch(`${baseUrl}/api/thermomix/cookidoo/push`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recipeId: recipe.id, model: "TM99" }),
        });
        assert.equal(badModel.status, 400);
        const missingRecipe = await fetch(`${baseUrl}/api/thermomix/cookidoo/push`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ recipeId: "missing-id" }),
        });
        assert.equal(missingRecipe.status, 404);
      }
    );
  });

  it("keeps Cookidoo routes behind the bearer token when AUTH_TOKEN is set", async () => {
    await withServer({ authToken: "secret-token" }, async ({ baseUrl }) => {
      const denied = await fetch(`${baseUrl}/api/thermomix/cookidoo/test`, { method: "POST" });
      assert.equal(denied.status, 401);
      const allowed = await fetch(`${baseUrl}/api/thermomix/cookidoo/test`, {
        method: "POST",
        headers: { Authorization: "Bearer secret-token" },
      });
      assert.equal(allowed.status, 400);
      const deniedOverride = await fetch(`${baseUrl}/api/thermomix/overrides`);
      assert.equal(deniedOverride.status, 401);
    });
  });
});

describe("Thermomix cached conversion technique resolution", () => {
  it("resolves stored accented and alias techniques on read without rewriting or calling AI", async () => {
    const fetchImpl = (async () => {
      throw new Error("Unexpected AI request in test");
    }) as typeof fetch;
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await enableThermomix(baseUrl);
      const recipe = store.create({
        ...recipeInput,
        title: "[QA-TEMP] Cached technique soup",
        steps: ["Sauté the onion.", "Fry gently the spices.", "Mystery step."],
      });
      const recipeBefore = store.get(recipe.id);
      const library = buildTechniqueLibrary();
      store.saveThermomixConversion({
        recipeId: recipe.id,
        model: "TM6",
        steps: [
          {
            stepIndex: 0,
            techniqueId: "sauté",
            flags: [
              {
                code: "unknown_technique",
                severity: "warning",
                message: "Technique “sauté” is not in the technique library.",
              },
            ],
          },
          {
            stepIndex: 1,
            techniqueId: "fry gently",
            flags: [
              {
                code: "unknown_technique",
                severity: "warning",
                message: "Technique “fry gently” is not in the technique library.",
              },
            ],
          },
          {
            stepIndex: 2,
            techniqueId: "mystery_move",
            flags: [
              {
                code: "unknown_technique",
                severity: "warning",
                message: "Technique “mystery_move” is not in the technique library.",
              },
            ],
          },
        ],
        recipeHash: thermomixRecipeHash(recipe),
        promptVersion: PROMPT_VERSION,
        profileVersion,
        libraryVersion: library.libraryVersion,
        aiProvider: "openai",
        aiModel: "gpt-4o-mini",
        editedByUser: false,
      });

      const cached = await convert(baseUrl, { recipeId: recipe.id, model: "TM6" });
      assert.equal(cached.status, 200);
      const cachedBody = (await cached.json()) as {
        cached: boolean;
        steps: ThermomixStepSetting[];
      };
      assert.equal(cachedBody.cached, true);
      for (const index of [0, 1]) {
        const step = cachedBody.steps[index]!;
        assert.equal(step.techniqueId, "saute");
        assert.equal(step.timeSec, 180);
        assert.equal(step.temperature, 120);
        assert.equal(step.speed, "1");
        assert.equal(step.reverse, true);
        assert.equal(
          step.flags.some((flag) => flag.code === "unknown_technique"),
          false
        );
      }
      assert.equal(cachedBody.steps[2]!.techniqueId, "mystery_move");
      assert.equal(
        cachedBody.steps[2]!.flags.some((flag) => flag.code === "unknown_technique"),
        true
      );

      const lookup = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}?model=TM6`);
      assert.equal(lookup.status, 200);
      const lookupBody = (await lookup.json()) as {
        conversion: { steps: ThermomixStepSetting[] };
        outdated: boolean;
      };
      assert.equal(lookupBody.outdated, false);
      for (const index of [0, 1]) {
        const step = lookupBody.conversion.steps[index]!;
        assert.equal(step.techniqueId, "saute");
        assert.equal(step.timeSec, 180);
        assert.equal(step.temperature, 120);
        assert.equal(step.speed, "1");
        assert.equal(step.reverse, true);
        assert.deepEqual(step.flags, []);
      }
      assert.equal(
        lookupBody.conversion.steps[2]!.flags.some((flag) => flag.code === "unknown_technique"),
        true
      );

      // Reading must not rewrite the stored row or the recipe.
      const storedRaw = store.getThermomixConversion(recipe.id, "TM6");
      assert.equal(storedRaw?.steps[0]!.techniqueId, "sauté");
      assert.equal(storedRaw?.steps[1]!.techniqueId, "fry gently");
      assert.equal(storedRaw?.steps[0]!.timeSec, undefined);
      assert.equal(storedRaw?.steps[1]!.timeSec, undefined);
      assert.deepEqual(store.get(recipe.id), recipeBefore);

      // Saving the resolved steps stores canonical ids.
      const put = await fetch(`${baseUrl}/api/thermomix/conversions/${recipe.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          model: "TM6",
          steps: lookupBody.conversion.steps,
          editedByUser: true,
        }),
      });
      assert.equal(put.status, 200);
      const storedAfter = store.getThermomixConversion(recipe.id, "TM6");
      assert.equal(storedAfter?.steps[0]!.techniqueId, "saute");
      assert.equal(storedAfter?.steps[1]!.techniqueId, "saute");
      assert.equal(storedAfter?.steps[0]!.timeSec, 180);
    });
  });
});

describe("Thermomix regenerate existing version", () => {
  it("replaces the stored version on forced success and keeps the previous version on failure", async () => {
    const regeneratedSteps = [
      { ...aiSteps[0], techniqueId: "chop_fine" },
      { ...aiSteps[1], timeSec: 240 },
    ];
    const { fetchImpl, calls } = completionQueue([
      completion(JSON.stringify({ steps: aiSteps })),
      completion(JSON.stringify({ steps: regeneratedSteps })),
      completion("not json"),
      completion("not json"),
    ]);
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await enableThermomix(baseUrl);
      const recipe = store.create(recipeInput);
      const initial = await convert(baseUrl, { recipeId: recipe.id, model: "TM7" });
      assert.equal(initial.status, 200);
      const initialBody = (await initial.json()) as { steps: ThermomixStepSetting[] };
      assert.equal(initialBody.steps[0]!.techniqueId, "chop_coarse");
      assert.equal(initialBody.steps[0]!.timeSec, 5);
      assert.equal(initialBody.steps[1]!.timeSec, 120);
      const recipeBefore = store.get(recipe.id);
      const before = store.getThermomixConversion(recipe.id, "TM7");
      assert.ok(before);

      const regenerated = await convert(baseUrl, {
        recipeId: recipe.id,
        model: "TM7",
        force: true,
      });
      assert.equal(regenerated.status, 200);
      const regeneratedBody = (await regenerated.json()) as {
        cached: boolean;
        steps: ThermomixStepSetting[];
      };
      assert.equal(regeneratedBody.cached, false);
      assert.equal(regeneratedBody.steps[0]!.techniqueId, "chop_fine");
      assert.equal(regeneratedBody.steps[0]!.timeSec, 5);
      assert.equal(regeneratedBody.steps[0]!.speed, "5");
      assert.equal(regeneratedBody.steps[1]!.timeSec, 240);
      const replaced = store.getThermomixConversion(recipe.id, "TM7");
      assert.equal(replaced?.steps[0]!.techniqueId, "chop_fine");
      assert.equal(replaced?.steps[0]!.timeSec, 5);
      assert.equal(replaced?.editedByUser, false);
      assert.deepEqual(store.get(recipe.id), recipeBefore);
      assert.equal(calls.length, 2);

      const failed = await convert(baseUrl, {
        recipeId: recipe.id,
        model: "TM7",
        force: true,
      });
      assert.equal(failed.status, 502);
      assert.match(((await failed.json()) as { error: string }).error, /two attempts/);
      assert.equal(calls.length, 4);
      assert.deepEqual(store.getThermomixConversion(recipe.id, "TM7"), replaced);
      assert.deepEqual(store.get(recipe.id), recipeBefore);
    });
  });
});
