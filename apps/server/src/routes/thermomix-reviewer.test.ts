import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RecipeInput, ThermomixStepSetting } from "@ladlelink/types";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";
import { authMiddleware } from "../middleware/auth.js";
import { thermomixRouter } from "./thermomix.js";
import { utilRouter } from "./util.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

interface CapturedCall {
  url: string;
  method: string;
  headers: Headers;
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

function sequenceFetch(responses: Response[]) {
  const queue = [...responses];
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body,
    });
    const next = queue.shift();
    if (!next) throw new Error("Unexpected extra network request");
    return next;
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function withServer(
  options: { fetchImpl?: typeof fetch },
  run: (ctx: { store: RecipeStore; baseUrl: string }) => Promise<void>
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-thermomix-reviewer-"));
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
  app.use("/api", authMiddleware(undefined));
  app.use("/api/thermomix", thermomixRouter(store, { fetchImpl }));
  app.use("/api", utilRouter(store));
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  try {
    await run({ store, baseUrl: `http://127.0.0.1:${address.port}` });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

const recipeInput: RecipeInput = {
  title: "[QA-TEMP] Reviewer test soup",
  servings: 4,
  ingredients: [
    { quantity: 1, unit: "cup", name: "onion" },
    { quantity: 100, unit: "g", name: "butter" },
  ],
  steps: ["Chop the onion.", "Melt the butter for 2 minutes."],
};

const mainAiSteps = [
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

async function jsonRequest(
  baseUrl: string,
  path: string,
  method: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    ...(body !== undefined
      ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
  const text = await res.text();
  return {
    status: res.status,
    data: text ? (JSON.parse(text) as Record<string, unknown>) : {},
  };
}

async function enableThermomixWithReviewer(baseUrl: string): Promise<void> {
  assert.equal(
    (
      await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
        enabled: true,
        aiProvider: "openai-compatible",
        aiModel: "main-model",
        aiBaseUrl: "http://reviewer-a.test/v1",
      })
    ).status,
    200
  );
  assert.equal(
    (
      await jsonRequest(baseUrl, "/api/thermomix/secrets/ai-key", "PUT", {
        value: "main-secret-key-1234",
      })
    ).status,
    200
  );
  assert.equal(
    (
      await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
        reviewer: {
          enabled: true,
          provider: "openai-compatible",
          model: "review-model-a",
          baseUrl: "http://reviewer-a.test/v1",
          useMainKey: true,
        },
      })
    ).status,
    200
  );
}

describe("Thermomix reviewer settings and key routes", () => {
  it("validates reviewer settings, stores its own key write-only and tests the chosen key", async () => {
    const { fetchImpl, calls } = sequenceFetch([completion("OK"), completion("OK")]);
    await withServer({ fetchImpl }, async ({ baseUrl }) => {
      const initial = await jsonRequest(baseUrl, "/api/thermomix/settings", "GET");
      assert.equal(initial.status, 200);
      const initialReviewer = initial.data.reviewer as Record<string, unknown>;
      assert.equal(initialReviewer.enabled, false);
      assert.deepEqual(initial.data.reviewerApiKey, { saved: false });

      for (const bad of [
        { reviewer: { enabled: true, provider: "bogus", model: "x", useMainKey: true } },
        { reviewer: { enabled: true, provider: "openai", model: "", useMainKey: true } },
        {
          reviewer: {
            enabled: true,
            provider: "openai-compatible",
            model: "x",
            baseUrl: "",
            useMainKey: true,
          },
        },
        {
          reviewer: {
            enabled: true,
            provider: "abacus",
            model: "route-llm",
            baseUrl: "",
            useMainKey: true,
          },
        },
        { reviewer: { enabled: "yes" } },
        { reviewer: { useMainKey: "main" } },
        { reviewer: { baseUrl: "not a url" } },
      ]) {
        const badRes = await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", bad);
        assert.equal(badRes.status, 400, JSON.stringify(bad));
      }

      const saved = await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
        enabled: true,
        aiProvider: "openai-compatible",
        aiBaseUrl: "http://reviewer-a.test/v1",
        aiModel: "main-model",
        reviewer: {
          enabled: true,
          provider: "openai-compatible",
          model: "review-model-a",
          baseUrl: "http://reviewer-a.test/v1",
          useMainKey: false,
        },
      });
      assert.equal(saved.status, 200);
      assert.equal((saved.data.reviewer as { enabled: boolean }).enabled, true);

      // No own key saved yet: the test says so clearly and makes no network call.
      const noKey = await jsonRequest(baseUrl, "/api/thermomix/reviewer/test", "POST");
      assert.equal(noKey.status, 200);
      assert.equal(noKey.data.ok, false);
      assert.equal(noKey.data.code, "no_key");
      assert.equal(noKey.data.provider, "openai-compatible");
      assert.equal(noKey.data.model, "review-model-a");
      assert.equal(calls.length, 0);

      const savedKey = await jsonRequest(
        baseUrl,
        "/api/thermomix/secrets/reviewer-api-key",
        "PUT",
        { value: "reviewer-secret-abcd" }
      );
      assert.equal(savedKey.status, 200);
      assert.deepEqual(savedKey.data, { saved: true, last4: "abcd" });
      const settingsAfter = await jsonRequest(baseUrl, "/api/thermomix/settings", "GET");
      assert.deepEqual(settingsAfter.data.reviewerApiKey, { saved: true, last4: "abcd" });
      assert.equal(JSON.stringify(settingsAfter.data).includes("reviewer-secret-abcd"), false);
      const backup = await jsonRequest(baseUrl, "/api/export", "GET");
      assert.equal(backup.status, 200);
      assert.equal(JSON.stringify(backup.data).includes("reviewer-secret-abcd"), false);
      assert.equal(JSON.stringify(backup.data).includes("main-secret-key-1234"), false);

      const tested = await jsonRequest(baseUrl, "/api/thermomix/reviewer/test", "POST");
      assert.equal(tested.status, 200);
      assert.equal(tested.data.ok, true);
      assert.equal(tested.data.code, "ok");
      assert.equal(tested.data.provider, "openai-compatible");
      assert.equal(tested.data.model, "review-model-a");
      assert.equal(JSON.stringify(tested.data).includes("reviewer-secret-abcd"), false);
      assert.equal(calls.length, 1);
      assert.equal(calls[0]!.url, "http://reviewer-a.test/v1/chat/completions");
      assert.equal(calls[0]!.headers.get("authorization"), "Bearer reviewer-secret-abcd");

      // Switch to the main key: the reviewer test now uses the main saved key.
      assert.equal(
        (
          await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
            aiProvider: "openai",
            aiModel: "main-model",
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "review-model-b",
              baseUrl: "",
              useMainKey: true,
            },
          })
        ).status,
        200
      );
      await jsonRequest(baseUrl, "/api/thermomix/secrets/ai-key", "PUT", {
        value: "main-secret-key-5678",
      });
      const mainKeyTest = await jsonRequest(baseUrl, "/api/thermomix/reviewer/test", "POST");
      assert.equal(mainKeyTest.data.ok, true);
      assert.equal(calls.length, 2);
      assert.equal(calls[1]!.url, "https://api.openai.com/v1/chat/completions");
      assert.equal(calls[1]!.headers.get("authorization"), "Bearer main-secret-key-5678");
      assert.equal(calls[1]!.body.model, "review-model-b");
      assert.equal(JSON.stringify(mainKeyTest.data).includes("main-secret-key-5678"), false);

      const removed = await jsonRequest(
        baseUrl,
        "/api/thermomix/secrets/reviewer-api-key",
        "DELETE"
      );
      assert.deepEqual(removed.data, { saved: false });
      const empty = await jsonRequest(baseUrl, "/api/thermomix/secrets/reviewer-api-key", "PUT", {
        value: "",
      });
      assert.equal(empty.status, 400);
    });
  });

  it("tests form-supplied reviewer settings without saving, rejects bad bodies and never accepts keys", async () => {
    const { fetchImpl, calls } = sequenceFetch([completion("OK"), completion("OK")]);
    await withServer({ fetchImpl }, async ({ baseUrl }) => {
      await enableThermomixWithReviewer(baseUrl);
      assert.equal(
        (
          await jsonRequest(baseUrl, "/api/thermomix/secrets/reviewer-api-key", "PUT", {
            value: "reviewer-own-key-9876",
          })
        ).status,
        200
      );

      const formTest = await jsonRequest(baseUrl, "/api/thermomix/reviewer/test", "POST", {
        reviewer: {
          enabled: true,
          provider: "abacus",
          model: "gpt-4o-mini",
          baseUrl: "",
          useMainKey: true,
        },
      });
      assert.equal(formTest.status, 200);
      assert.equal(formTest.data.ok, true);
      assert.equal(formTest.data.provider, "abacus");
      assert.equal(formTest.data.model, "gpt-4o-mini");
      assert.match(formTest.data.message as string, /abacus\/gpt-4o-mini/);
      assert.equal(calls[0]!.url, "https://routellm.abacus.ai/v1/chat/completions");
      assert.equal(calls[0]!.body.model, "gpt-4o-mini");
      assert.equal(calls[0]!.headers.get("authorization"), "Bearer main-secret-key-1234");
      assert.equal(JSON.stringify(formTest.data).includes("main-secret-key-1234"), false);
      assert.equal(JSON.stringify(formTest.data).includes("reviewer-own-key-9876"), false);

      const afterTest = await jsonRequest(baseUrl, "/api/thermomix/settings", "GET");
      const savedReviewer = afterTest.data.reviewer as Record<string, unknown>;
      assert.equal(savedReviewer.provider, "openai-compatible");
      assert.equal(savedReviewer.model, "review-model-a");

      const ownKeyTest = await jsonRequest(baseUrl, "/api/thermomix/reviewer/test", "POST", {
        reviewer: {
          enabled: true,
          provider: "openai-compatible",
          model: "form-model",
          baseUrl: "http://form-reviewer.test/v1",
          useMainKey: false,
        },
      });
      assert.equal(ownKeyTest.status, 200);
      assert.equal(ownKeyTest.data.ok, true);
      assert.equal(calls[1]!.url, "http://form-reviewer.test/v1/chat/completions");
      assert.equal(calls[1]!.body.model, "form-model");
      assert.equal(calls[1]!.headers.get("authorization"), "Bearer reviewer-own-key-9876");

      for (const bad of [
        { reviewer: { provider: "bogus", model: "x" } },
        { reviewer: { provider: "openai-compatible", model: "x", baseUrl: "" } },
        { reviewer: { provider: "abacus", model: "route-llm" } },
        { reviewer: "not-an-object" },
        { aiProvider: "nope" },
        { reviewer: { provider: "openai", model: "x", apiKey: "leak-me-secret" } },
      ]) {
        const res = await jsonRequest(baseUrl, "/api/thermomix/reviewer/test", "POST", bad);
        assert.equal(res.status, 400, JSON.stringify(bad));
        assert.equal(JSON.stringify(res.data).includes("leak-me-secret"), false);
      }
      const keyBody = await jsonRequest(baseUrl, "/api/thermomix/reviewer/test", "POST", {
        reviewer: { provider: "openai", model: "x", useMainKey: true },
        apiKey: "leak-me-secret",
      });
      assert.equal(keyBody.status, 400);
      assert.equal(JSON.stringify(keyBody.data).includes("leak-me-secret"), false);
      assert.equal(calls.length, 2);
    });
  });
});

describe("Thermomix reviewer conversion flow and cache", () => {
  it("applies reviewer changes, stores draft undo values, regenerates and misses the cache on setting changes", async () => {
    const correctionA = JSON.stringify({
      corrections: [
        {
          stepIndex: 1,
          temperature: 55,
          reason: "Melt butter a little cooler.",
        },
      ],
    });
    const correctionB = JSON.stringify({
      corrections: [
        {
          stepIndex: 1,
          temperature: 50,
          reason: "Even gentler melt.",
        },
      ],
    });
    const { fetchImpl, calls } = sequenceFetch([
      completion(JSON.stringify({ steps: mainAiSteps })),
      completion(correctionA),
      completion(JSON.stringify({ steps: mainAiSteps })),
      completion(correctionB),
      completion(JSON.stringify({ steps: mainAiSteps })),
      completion(correctionB),
      completion(JSON.stringify({ steps: mainAiSteps })),
    ]);
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await enableThermomixWithReviewer(baseUrl);
      const recipe = store.create(recipeInput);

      const first = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(first.status, 200);
      assert.equal(calls.length, 2);
      assert.match(calls[1]!.url, /^http:\/\/reviewer-a\.test\/v1\/chat\/completions$/);
      assert.equal(calls[1]!.body.model, "review-model-a");
      assert.equal(calls[1]!.headers.get("authorization"), "Bearer main-secret-key-1234");
      const firstSteps = first.data.steps as ThermomixStepSetting[];
      assert.equal(firstSteps[1]!.temperature, 55);
      assert.equal(firstSteps[1]!.timeSec, 120);
      const firstReviewer = first.data.reviewer as {
        status: string;
        changes: Array<{
          stepIndex: number;
          fields: string[];
          draft: Record<string, unknown>;
          reason: string;
        }>;
      };
      assert.equal(firstReviewer.status, "applied");
      assert.equal(firstReviewer.changes.length, 1);
      assert.equal(firstReviewer.changes[0]!.stepIndex, 1);
      assert.equal(firstReviewer.changes[0]!.draft.temperature, 60);
      assert.equal(firstReviewer.changes[0]!.draft.timeSec, 120);
      assert.equal(firstReviewer.changes[0]!.reason, "Melt butter a little cooler.");
      assert.equal(JSON.stringify(first.data).includes("main-secret-key-1234"), false);

      const cached = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(cached.status, 200);
      assert.equal(cached.data.cached, true);
      assert.equal(calls.length, 2);
      assert.equal(((cached.data.reviewer as { changes: unknown[] }).changes ?? []).length, 1);

      const lookup = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipe.id}?model=TM7`,
        "GET"
      );
      assert.equal(lookup.status, 200);
      assert.equal(lookup.data.outdated, false);
      const savedConversion = lookup.data.conversion as {
        steps: ThermomixStepSetting[];
        reviewer: { changes: unknown[] };
      };
      assert.equal(savedConversion.steps[1]!.temperature, 55);
      assert.equal(savedConversion.reviewer.changes.length, 1);

      // Saving an edit without reviewerChanges keeps the stored reviewer data.
      const edited = await jsonRequest(baseUrl, `/api/thermomix/conversions/${recipe.id}`, "PUT", {
        model: "TM7",
        steps: savedConversion.steps,
        editedByUser: true,
      });
      assert.equal(edited.status, 200);
      assert.equal(((edited.data.reviewer as { changes: unknown[] }).changes ?? []).length, 1);
      assert.equal(calls.length, 2);

      // Undo the reviewer change in review and save: the saved version drops it.
      const undone = await jsonRequest(baseUrl, `/api/thermomix/conversions/${recipe.id}`, "PUT", {
        model: "TM7",
        steps: savedConversion.steps,
        editedByUser: true,
        reviewerChanges: [],
      });
      assert.equal(undone.status, 200);
      assert.equal(((undone.data.reviewer as { changes: unknown[] }).changes ?? []).length, 0);
      const afterUndo = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipe.id}?model=TM7`,
        "GET"
      );
      assert.equal(
        ((afterUndo.data.conversion as { reviewer: { changes: unknown[] } }).reviewer.changes ?? [])
          .length,
        0
      );
      const badChanges = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipe.id}`,
        "PUT",
        {
          model: "TM7",
          steps: savedConversion.steps,
          reviewerChanges: [{ stepIndex: 0, fields: ["bogus"], draft: {}, reason: "x" }],
        }
      );
      assert.equal(badChanges.status, 400);
      assert.equal(calls.length, 2);

      // Regenerate (force) also runs the reviewer and replaces the saved version.
      const regenerated = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
        force: true,
      });
      assert.equal(regenerated.status, 200);
      assert.equal(calls.length, 4);
      assert.equal((regenerated.data.steps as ThermomixStepSetting[])[1]!.temperature, 50);
      assert.equal((regenerated.data.steps as ThermomixStepSetting[])[1]!.timeSec, 120);
      assert.equal((regenerated.data.reviewer as { changes: unknown[] }).changes.length > 0, true);

      // Changing reviewer model makes the saved conversion outdated and misses cache.
      assert.equal(
        (
          await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
            reviewer: {
              enabled: true,
              provider: "openai-compatible",
              model: "review-model-b",
              baseUrl: "http://reviewer-a.test/v1",
              useMainKey: true,
            },
          })
        ).status,
        200
      );
      const stale = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipe.id}?model=TM7`,
        "GET"
      );
      assert.equal(stale.data.outdated, true);
      assert.ok((stale.data.reasons as string[]).includes("the reviewer settings changed"));
      const second = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(second.status, 200);
      assert.equal(second.data.cached, false);
      assert.equal(calls.length, 6);
      assert.equal(calls[5]!.body.model, "review-model-b");
      const cachedAgain = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(cachedAgain.data.cached, true);
      assert.equal(calls.length, 6);

      // Turning the reviewer off also misses the cache and keeps reviewer off on convert.
      assert.equal(
        (
          await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
            reviewer: {
              enabled: false,
              provider: "openai-compatible",
              model: "review-model-b",
              baseUrl: "http://reviewer-a.test/v1",
              useMainKey: true,
            },
          })
        ).status,
        200
      );
      const staleOff = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipe.id}?model=TM7`,
        "GET"
      );
      assert.equal(staleOff.data.outdated, true);
      const mainOnly = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(mainOnly.status, 200);
      assert.equal(mainOnly.data.cached, false);
      assert.equal((mainOnly.data.reviewer as { status: string }).status, "off");
      assert.equal(calls.length, 7);
      const cachedOff = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(cachedOff.data.cached, true);
      assert.equal(calls.length, 7);
    });
  });
});

describe("Thermomix reviewer failure fallback on convert", () => {
  it("returns the draft, reports failure, hides keys and caches/stores the conversion when the reviewer errors", async () => {
    const { fetchImpl, calls } = sequenceFetch([
      completion(JSON.stringify({ steps: mainAiSteps })),
      jsonResponse({ error: { message: "bad key main-secret-key-1234" } }, 500),
    ]);
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await enableThermomixWithReviewer(baseUrl);
      const recipe = store.create(recipeInput);
      const converted = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(converted.status, 200);
      assert.equal(calls.length, 2);
      const reviewer = converted.data.reviewer as { status: string; changes: unknown[] };
      assert.equal(reviewer.status, "failed");
      assert.deepEqual(reviewer.changes, []);
      const steps = converted.data.steps as ThermomixStepSetting[];
      assert.equal(steps[0]!.techniqueId, "chop_coarse");
      assert.equal(steps[1]!.techniqueId, "melt_butter");
      assert.equal(steps[1]!.temperature, 60);
      assert.equal(JSON.stringify(converted.data).includes("main-secret-key-1234"), false);

      const cached = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(cached.status, 200);
      assert.equal(cached.data.cached, true);
      assert.equal(calls.length, 2);
      const cachedReviewer = cached.data.reviewer as { status: string; changes: unknown[] };
      assert.equal(cachedReviewer.status, "failed");
      assert.deepEqual(cachedReviewer.changes, []);

      const lookup = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipe.id}?model=TM7`,
        "GET"
      );
      assert.equal(lookup.status, 200);
      assert.equal(lookup.data.outdated, false);
      const stored = lookup.data.conversion as {
        steps: ThermomixStepSetting[];
        reviewer: { status: string; changes: unknown[] };
      };
      assert.equal(stored.steps[0]!.techniqueId, "chop_coarse");
      assert.equal(stored.steps[1]!.techniqueId, "melt_butter");
      assert.equal(stored.reviewer.status, "failed");
      assert.deepEqual(stored.reviewer.changes, []);
      assert.equal(JSON.stringify(lookup.data).includes("main-secret-key-1234"), false);
    });
  });

  it("keeps the draft and caches normally when the reviewer has no key", async () => {
    const { fetchImpl, calls } = sequenceFetch([
      completion(JSON.stringify({ steps: mainAiSteps })),
    ]);
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await enableThermomixWithReviewer(baseUrl);
      assert.equal(
        (
          await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
            reviewer: {
              enabled: true,
              provider: "openai-compatible",
              model: "review-model-a",
              baseUrl: "http://reviewer-a.test/v1",
              useMainKey: false,
            },
          })
        ).status,
        200
      );
      const recipe = store.create(recipeInput);
      const converted = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(converted.status, 200);
      assert.equal(calls.length, 1);
      const reviewer = converted.data.reviewer as { status: string; changes: unknown[] };
      assert.equal(reviewer.status, "skipped");
      assert.deepEqual(reviewer.changes, []);
      const steps = converted.data.steps as ThermomixStepSetting[];
      assert.equal(steps[0]!.techniqueId, "chop_coarse");
      assert.equal(steps[1]!.techniqueId, "melt_butter");
      assert.equal(JSON.stringify(converted.data).includes("main-secret-key-1234"), false);

      const cached = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(cached.data.cached, true);
      assert.equal(calls.length, 1);
      assert.equal((cached.data.reviewer as { status: string }).status, "skipped");
    });
  });
});

describe("Thermomix soup blend sub-step persistence", () => {
  it("keeps the added blend sub-step through caching, reads, validation and saving", async () => {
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
        text: "Simmer the onion and pumpkin in the stock for 20 minutes, then blend until smooth.",
        techniqueId: "simmer",
        timeSec: 1200,
        ingredientRefs: [0, 1, 2],
        note: "",
      },
    ];
    const { fetchImpl, calls } = sequenceFetch([completion(JSON.stringify({ steps: aiSteps }))]);
    await withServer({ fetchImpl }, async ({ baseUrl, store }) => {
      assert.equal(
        (
          await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
            enabled: true,
            aiProvider: "openai",
            aiModel: "main-model",
          })
        ).status,
        200
      );
      assert.equal(
        (
          await jsonRequest(baseUrl, "/api/thermomix/secrets/ai-key", "PUT", {
            value: "soup-secret-key-1234",
          })
        ).status,
        200
      );
      const recipe = store.create({
        title: "[QA-TEMP] Soup sub-step test",
        servings: 4,
        ingredients: [
          { quantity: 1, unit: "", name: "onion" },
          { quantity: 1, unit: "kg", name: "pumpkin" },
          { quantity: 1, unit: "l", name: "vegetable stock" },
        ],
        steps: [
          "Chop the onion.",
          "Simmer the onion and pumpkin in the stock for 20 minutes, then blend until smooth.",
        ],
      });
      const converted = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(converted.status, 200);
      const firstSteps = converted.data.steps as ThermomixStepSetting[];
      assert.equal(firstSteps[1]!.subSteps?.[0]!.techniqueId, "blend_smooth");
      assert.equal(firstSteps[1]!.subSteps?.[0]!.timeSec, 30);
      assert.equal(firstSteps[1]!.subSteps?.[0]!.mode, "blend");
      assert.equal(calls.length, 1);

      const cached = await jsonRequest(baseUrl, "/api/thermomix/convert", "POST", {
        recipeId: recipe.id,
      });
      assert.equal(cached.data.cached, true);
      const cachedSteps = cached.data.steps as ThermomixStepSetting[];
      assert.equal(cachedSteps[1]!.subSteps?.[0]!.techniqueId, "blend_smooth");
      assert.equal(calls.length, 1);

      const read = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipe.id}?model=TM7`,
        "GET"
      );
      assert.equal(read.status, 200);
      const storedSteps = (read.data.conversion as { steps: ThermomixStepSetting[] }).steps;
      assert.equal(storedSteps[1]!.subSteps?.[0]!.techniqueId, "blend_smooth");
      assert.equal(storedSteps[1]!.subSteps?.[0]!.speed, "8");

      const validated = await jsonRequest(baseUrl, "/api/thermomix/validate", "POST", {
        model: "TM7",
        steps: storedSteps,
      });
      assert.equal(validated.status, 200);
      const validatedSteps = validated.data.steps as ThermomixStepSetting[];
      assert.equal(validatedSteps[1]!.subSteps?.[0]!.techniqueId, "blend_smooth");
      assert.equal(validatedSteps[1]!.subSteps?.[0]!.timeSec, 30);

      const saved = await jsonRequest(baseUrl, `/api/thermomix/conversions/${recipe.id}`, "PUT", {
        model: "TM7",
        steps: storedSteps,
        editedByUser: true,
      });
      assert.equal(saved.status, 200);
      const savedSteps = (saved.data as { steps: ThermomixStepSetting[] }).steps;
      assert.equal(savedSteps[1]!.subSteps?.[0]!.techniqueId, "blend_smooth");
      assert.equal(JSON.stringify(saved.data).includes("soup-secret-key-1234"), false);
    });
  });
});
