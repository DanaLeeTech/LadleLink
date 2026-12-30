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

function captureFetch(
  handler: (call: CapturedCall) => Response | Promise<Response> = () =>
    completion(JSON.stringify({ summary: "No changes needed.", changes: [] }))
): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const call: CapturedCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

async function withServer(
  options: { askChangeFixtures?: boolean; fetchImpl?: typeof fetch },
  run: (ctx: { store: RecipeStore; baseUrl: string; recipeId: string }) => Promise<void>
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-ask-change-"));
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
  app.use(
    "/api/thermomix",
    thermomixRouter(store, {
      fetchImpl,
      askChangeFixtures: options.askChangeFixtures === true,
    })
  );
  app.use("/api", utilRouter(store));
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
      enabled: true,
      aiProvider: "openai",
      aiModel: "main-model",
    });
    const recipe = store.create(recipeInput);
    await run({ store, baseUrl, recipeId: recipe.id });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

async function jsonRequest(
  baseUrl: string,
  path: string,
  method: string,
  body?: unknown
): Promise<{ status: number; data: Record<string, unknown>; text: string }> {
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
    text,
  };
}

const recipeInput: RecipeInput = {
  title: "[QA-TEMP] Ask change test soup",
  servings: 4,
  ingredients: [
    { quantity: 1, unit: "piece", name: "onion" },
    { quantity: 2, unit: "piece", name: "garlic" },
    { quantity: 500, unit: "ml", name: "stock" },
  ],
  steps: [
    "Chop the garlic and onion.",
    "Add the stock and simmer for 5 minutes.",
    "Blend until smooth.",
    "Serve hot.",
  ],
};

const initialSteps: ThermomixStepSetting[] = [
  {
    stepIndex: 0,
    text: "Chop the garlic and onion.",
    techniqueId: "chop_coarse",
    timeSec: 4,
    speed: "5",
    reverse: false,
    ingredientRefs: [0, 1],
    flags: [],
  },
  {
    stepIndex: 1,
    text: "Add the stock and simmer for 5 minutes.",
    techniqueId: "simmer",
    timeSec: 300,
    temperature: 100,
    speed: "1",
    reverse: true,
    ingredientRefs: [2],
    flags: [],
  },
  {
    stepIndex: 2,
    text: "Blend until smooth at speed 8.",
    techniqueId: "blend_smooth",
    timeSec: 30,
    speed: "8",
    reverse: false,
    ingredientRefs: [],
    flags: [],
  },
  {
    stepIndex: 3,
    text: "Serve hot.",
    techniqueId: null,
    reverse: false,
    flags: [],
  },
];

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, item]) => `${JSON.stringify(key)}:${stable(item)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function withoutStepIndex(step: ThermomixStepSetting): Record<string, unknown> {
  const copy: Record<string, unknown> = { ...step };
  delete copy.stepIndex;
  return copy;
}

describe("Thermomix ask-change endpoint", () => {
  it("returns a step-level changed diff with fields and leaves untouched steps identical", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId, store }) => {
      const res = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Use speed 4 instead for blending",
          steps: initialSteps,
          fixture: "speed-4",
        }
      );
      assert.equal(res.status, 200);
      assert.equal(res.data.status, "changes");
      const changes = res.data.changes as Array<Record<string, unknown>>;
      assert.equal(changes.length, 1);
      const change = changes[0]!;
      assert.equal(change.kind, "changed");
      assert.equal(change.id, "change-1");
      assert.ok(Array.isArray(change.stepIds));
      assert.ok((change.stepIds as string[]).includes("step-2"));
      assert.ok((change.stepIndexes as number[]).includes(2));
      const before = change.before as Array<{
        id: string;
        stepIndex: number;
        step: ThermomixStepSetting;
      }>;
      const after = change.after as Array<{
        id: string;
        stepIndex: number;
        step: ThermomixStepSetting;
      }>;
      assert.equal(before[0]!.id, "step-2");
      assert.equal(before[0]!.stepIndex, 2);
      assert.equal(before[0]!.step.speed, "8");
      assert.equal(after[0]!.step.speed, "4");
      const fields = change.fields as Array<{ label: string; from: string; to: string }>;
      assert.ok(
        fields.some((field) => field.label === "Speed" && field.from === "8" && field.to === "4")
      );
      const proposed = res.data.steps as ThermomixStepSetting[];
      assert.equal(proposed.length, 4);
      assert.equal(proposed[2]!.speed, "4");
      for (const index of [0, 1, 3]) {
        assert.equal(
          stable(withoutStepIndex(proposed[index]!)),
          stable(withoutStepIndex(initialSteps[index]!)),
          `untouched step ${index} changed`
        );
      }
      // Endpoint must not save anything.
      assert.equal(store.getThermomixConversion(recipeId, "TM7"), null);
    });
  });

  it("splits a combined garlic/onion chop into two steps with stable ids", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId }) => {
      const res = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Chop the garlic first and set it aside, then chop the onions.",
          steps: initialSteps,
        }
      );
      assert.equal(res.status, 200);
      assert.equal(res.data.status, "changes");
      const changes = res.data.changes as Array<Record<string, unknown>>;
      assert.equal(changes[0]!.kind, "split");
      const before = changes[0]!.before as Array<{ id: string }>;
      const after = changes[0]!.after as Array<{
        id: string;
        stepIndex: number;
        step: ThermomixStepSetting;
      }>;
      assert.equal(before.length, 1);
      assert.equal(before[0]!.id, "step-0");
      assert.equal(after.length, 2);
      assert.equal(after[0]!.id, "step-0");
      assert.notEqual(after[1]!.id, "step-0");
      assert.equal(after[0]!.step.text, "Chop the garlic and set aside.");
      assert.equal(after[1]!.step.text, "Chop the onions.");
      assert.equal(after[0]!.step.techniqueId, "chop_fine");
      assert.equal(after[0]!.step.timeSec, 3);
      assert.equal(after[0]!.step.speed, "7");
      assert.equal(after[0]!.step.temperature, undefined);
      assert.equal(after[0]!.step.reverse, false);
      assert.deepEqual(after[0]!.step.ingredientRefs, [1]);
      assert.equal(after[1]!.step.techniqueId, "chop_coarse");
      assert.equal(after[1]!.step.timeSec, 5);
      assert.equal(after[1]!.step.speed, "5");
      assert.equal(after[1]!.step.temperature, undefined);
      assert.equal(after[1]!.step.reverse, false);
      assert.deepEqual(after[1]!.step.ingredientRefs, [0]);
      const fields = changes[0]!.fields as Array<{
        label: string;
        from: string;
        to: string;
      }>;
      assert.ok(
        fields.some(
          (field) => field.label === "Step 2 time" && field.from === "4 s" && field.to === "5 s"
        )
      );
      const proposed = res.data.steps as ThermomixStepSetting[];
      assert.equal(proposed.length, 5);
      assert.deepEqual(
        proposed.map((step) => step.stepIndex),
        [0, 1, 2, 3, 4]
      );
      for (let index = 1; index < initialSteps.length; index += 1) {
        assert.equal(
          stable(withoutStepIndex(proposed[index + 1]!)),
          stable(withoutStepIndex(initialSteps[index]!)),
          `untouched step ${index} changed`
        );
      }

      const noRefs = initialSteps.map((step, index) =>
        index === 0 ? { ...step, ingredientRefs: undefined } : step
      );
      const derived = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Chop the garlic first and set it aside, then chop the onions.",
          steps: noRefs,
        }
      );
      assert.equal(derived.status, 200);
      const derivedAfter = (derived.data.changes as Array<Record<string, unknown>>)[0]!
        .after as Array<{
        step: ThermomixStepSetting;
      }>;
      assert.deepEqual(derivedAfter[0]!.step.ingredientRefs, [1]);
      assert.deepEqual(derivedAfter[1]!.step.ingredientRefs, [0]);

      const splitOther = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        { model: "TM7", request: "Split step 2 into two steps", steps: initialSteps }
      );
      assert.equal(splitOther.status, 200);
      const otherAfter = (splitOther.data.changes as Array<Record<string, unknown>>)[0]!
        .after as Array<{
        step: ThermomixStepSetting;
      }>;
      assert.equal(otherAfter[0]!.step.text, "Add the stock.");
      assert.equal(otherAfter[1]!.step.text, "Simmer for 5 minutes.");
      assert.deepEqual(otherAfter[0]!.step.ingredientRefs, [2]);
      assert.deepEqual(otherAfter[1]!.step.ingredientRefs ?? [], []);
    });
  });

  it("moves a step after its destination anchor", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId }) => {
      const res = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Move the stock to after blending",
          steps: initialSteps,
        }
      );
      assert.equal(res.status, 200);
      const changes = res.data.changes as Array<Record<string, unknown>>;
      assert.equal(changes[0]!.kind, "moved");
      assert.equal(changes[0]!.placeAfterStepId, "step-2");
      const before = changes[0]!.before as Array<{ id: string; stepIndex: number }>;
      const after = changes[0]!.after as Array<{ id: string; stepIndex: number }>;
      assert.equal(before[0]!.id, "step-1");
      assert.equal(before[0]!.stepIndex, 1);
      assert.equal(after[0]!.id, "step-1");
      assert.equal(after[0]!.stepIndex, 2);
      const proposed = res.data.steps as ThermomixStepSetting[];
      assert.deepEqual(
        proposed.map((step) => step.text),
        [
          "Chop the garlic and onion.",
          "Blend until smooth at speed 8.",
          "Add the stock and simmer for 5 minutes.",
          "Serve hot.",
        ]
      );
      assert.deepEqual(
        proposed.map((step) => step.stepIndex),
        [0, 1, 2, 3]
      );
      for (const originalIndex of [0, 2, 3]) {
        const finalIndex = originalIndex === 3 ? 3 : originalIndex === 2 ? 1 : 0;
        assert.equal(
          stable(withoutStepIndex(proposed[finalIndex]!)),
          stable(withoutStepIndex(initialSteps[originalIndex]!)),
          `untouched step ${originalIndex} changed`
        );
      }
    });
  });

  it("removes a step and renumbers the rest without changing untouched steps", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId }) => {
      const res = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Remove step 2",
          steps: initialSteps,
        }
      );
      assert.equal(res.status, 200);
      const changes = res.data.changes as Array<Record<string, unknown>>;
      assert.equal(changes[0]!.kind, "removed");
      const before = changes[0]!.before as Array<{ id: string; stepIndex: number }>;
      assert.equal(before[0]!.id, "step-1");
      const after = changes[0]!.after as unknown[];
      assert.equal(after.length, 0);
      const proposed = res.data.steps as ThermomixStepSetting[];
      assert.equal(proposed.length, 3);
      assert.deepEqual(
        proposed.map((step) => step.text),
        ["Chop the garlic and onion.", "Blend until smooth at speed 8.", "Serve hot."]
      );
      for (const [finalIndex, originalIndex] of [
        [0, 0],
        [1, 2],
        [2, 3],
      ] as const) {
        assert.equal(
          stable(withoutStepIndex(proposed[finalIndex]!)),
          stable(withoutStepIndex(initialSteps[originalIndex]!)),
          `untouched step ${originalIndex} changed`
        );
      }
    });
  });

  it("trims changes that touch unrelated steps and rejects whole-recipe rewrites", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId }) => {
      const trimmed = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Use speed 4 instead for blending",
          steps: initialSteps,
          fixture: "unrelated-step",
        }
      );
      assert.equal(trimmed.status, 200);
      const changes = trimmed.data.changes as Array<Record<string, unknown>>;
      assert.equal(changes.length, 1);
      assert.equal(changes[0]!.kind, "changed");
      const proposed = trimmed.data.steps as ThermomixStepSetting[];
      assert.equal(proposed[0]!.text, "Chop the garlic and onion.");

      const none = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Use speed 4 instead for blending",
          steps: initialSteps,
          fixture: "unrelated-only",
        }
      );
      assert.equal(none.status, 200);
      assert.equal(none.data.status, "no_changes");
      assert.deepEqual(none.data.changes, []);

      const whole = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Rewrite the whole recipe",
          steps: initialSteps,
          fixture: "whole-recipe",
        }
      );
      assert.equal(whole.status, 422);
      assert.equal(whole.data.code, "whole_recipe_rewrite");
    });
  });

  it("maps malformed output, provider errors, credits exhaustion, timeouts and missing keys to clear codes", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId }) => {
      const path = `/api/thermomix/conversions/${recipeId}/ask-change`;
      const malformed = await jsonRequest(baseUrl, path, "POST", {
        model: "TM7",
        request: "Use speed 4 instead for blending",
        steps: initialSteps,
        fixture: "malformed",
      });
      assert.equal(malformed.status, 422);
      assert.equal(malformed.data.code, "malformed_response");
      assert.doesNotMatch(JSON.stringify(malformed.data), /sk-|apiKey|provider.*http/i);

      const provider = await jsonRequest(baseUrl, path, "POST", {
        model: "TM7",
        request: "Use speed 4 instead for blending",
        steps: initialSteps,
        fixture: "provider-error",
      });
      assert.equal(provider.status, 502);
      assert.equal(provider.data.code, "ai_unavailable");
      assert.doesNotMatch(JSON.stringify(provider.data), /fixture|HTTP 500|provider/i);

      const credits = await jsonRequest(baseUrl, path, "POST", {
        model: "TM7",
        request: "Use speed 4 instead for blending",
        steps: initialSteps,
        fixture: "out-of-credits",
      });
      assert.equal(credits.status, 503);
      assert.equal(credits.data.code, "out_of_credits");
      assert.doesNotMatch(JSON.stringify(credits.data), /fixture|429|credits.*no/i);

      const timeout = await jsonRequest(baseUrl, path, "POST", {
        model: "TM7",
        request: "Use speed 4 instead for blending",
        steps: initialSteps,
        fixture: "timeout",
      });
      assert.equal(timeout.status, 504);
      assert.equal(timeout.data.code, "timeout");

      const noChanges = await jsonRequest(baseUrl, path, "POST", {
        model: "TM7",
        request: "Leave it as is",
        steps: initialSteps,
        fixture: "no-changes",
      });
      assert.equal(noChanges.status, 200);
      assert.equal(noChanges.data.status, "no_changes");
    });

    await withServer({ askChangeFixtures: false }, async ({ baseUrl, recipeId }) => {
      const res = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Use speed 4 instead for blending",
          steps: initialSteps,
          fixture: "speed-4",
        }
      );
      assert.equal(res.status, 400);
      assert.equal(res.data.code, "invalid_request");

      const noKey = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Use speed 4 instead for blending",
          steps: initialSteps,
        }
      );
      assert.equal(noKey.status, 400);
      assert.equal(noKey.data.code, "no_key");
      assert.doesNotMatch(noKey.text, /key.*=/i);
    });
  });

  it("uses the saved converter provider/model/key, not reviewer settings, and validates AI output", async () => {
    const { fetchImpl, calls } = captureFetch((call) => {
      const user = String(call.body.messages ? JSON.stringify(call.body.messages) : "");
      if (user.includes("invalid-speed")) {
        return completion(
          JSON.stringify({
            summary: "Set an invalid speed.",
            changes: [
              {
                id: "bad",
                kind: "changed",
                stepIds: ["custom-blend"],
                title: "Set an invalid speed for blending",
                placeAfterStepId: null,
                afterSteps: [
                  {
                    text: "Blend until smooth at speed 99.",
                    techniqueId: "blend_smooth",
                    timeSec: 30,
                    temperature: null,
                    speed: "99",
                    reverse: false,
                    mode: null,
                    accessory: null,
                    turboPulseSec: null,
                    ingredientRefs: [],
                    sourceStepIndexes: null,
                    reordered: false,
                    note: null,
                    varomaSuggestion: null,
                    cleaningNote: null,
                    subSteps: [],
                  },
                ],
              },
            ],
          })
        );
      }
      return completion(JSON.stringify({ summary: "No changes needed.", changes: [] }));
    });
    await withServer({ fetchImpl }, async ({ baseUrl, recipeId }) => {
      await jsonRequest(baseUrl, "/api/thermomix/settings", "PUT", {
        reviewer: {
          enabled: true,
          provider: "anthropic",
          model: "review-model",
          baseUrl: "",
          useMainKey: false,
        },
        aiProvider: "openai-compatible",
        aiModel: "main-model",
        aiBaseUrl: "https://main.example/v1",
      });
      await jsonRequest(baseUrl, "/api/thermomix/secrets/ai-key", "PUT", {
        value: "main-secret-key-1234",
      });

      const edited = initialSteps.map((step, index) =>
        index === 2
          ? { ...step, id: "custom-blend", text: "Manual edit before asking", speed: "7" }
          : step
      );
      const ok = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        { model: "TM7", request: "Leave it as is", steps: edited }
      );
      assert.equal(ok.status, 200);
      assert.equal(ok.data.status, "no_changes");
      assert.equal(calls.length, 1);
      assert.match(calls[0]!.url, /main\.example/);
      assert.equal(calls[0]!.body.model, "main-model");
      assert.match(calls[0]!.headers.get("authorization") ?? "", /^Bearer main-secret-key-1234$/);
      assert.doesNotMatch(JSON.stringify(ok.data), /main-secret-key-1234/);
      const promptText = JSON.stringify(calls[0]!.body.messages);
      assert.match(
        promptText,
        /When a step is split, give each new step settings that suit its action, and reassign ingredientRefs so each new step lists only the ingredients it uses\./
      );

      const invalid = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "invalid-speed use speed 99 for blending",
          steps: edited,
        }
      );
      assert.equal(invalid.status, 422);
      assert.equal(invalid.data.code, "invalid_diff");
      assert.doesNotMatch(JSON.stringify(invalid.data), /main-secret|main\.example/i);
    });
  });

  it("uses unsaved edits as the input and does not overwrite a stored conversion", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId, store }) => {
      await jsonRequest(baseUrl, `/api/thermomix/conversions/${recipeId}`, "PUT", {
        model: "TM7",
        steps: initialSteps,
        editedByUser: true,
      });
      const storedBefore = store.getThermomixConversion(recipeId, "TM7");
      assert.ok(storedBefore);
      const edited = initialSteps.map((step, index) =>
        index === 2 ? { ...step, text: "Unsaved blend edit", speed: "7" } : step
      );
      const res = await jsonRequest(
        baseUrl,
        `/api/thermomix/conversions/${recipeId}/ask-change`,
        "POST",
        {
          model: "TM7",
          request: "Use speed 4 instead for blending",
          steps: edited,
          fixture: "speed-4",
        }
      );
      assert.equal(res.status, 200);
      const change = (res.data.changes as Array<Record<string, unknown>>)[0]!;
      const before = change.before as Array<{ step: ThermomixStepSetting }>;
      assert.equal(before[0]!.step.speed, "7");
      assert.equal(before[0]!.step.text, "Unsaved blend edit");
      const fields = change.fields as Array<{ label: string; from: string; to: string }>;
      assert.ok(
        fields.some((field) => field.label === "Speed" && field.from === "7" && field.to === "4")
      );
      const storedAfter = store.getThermomixConversion(recipeId, "TM7");
      assert.deepEqual(storedAfter, storedBefore);
    });
  });

  it("saves split, removed and inserted user-edited step counts and reloads them", async () => {
    await withServer({ askChangeFixtures: true }, async ({ baseUrl, recipeId }) => {
      const path = `/api/thermomix/conversions/${recipeId}`;
      const reload = async () => {
        const res = await jsonRequest(baseUrl, `${path}?model=TM7`, "GET");
        assert.equal(res.status, 200);
        return (res.data.conversion as { steps: ThermomixStepSetting[] }).steps;
      };

      const splitSteps = [
        {
          ...initialSteps[0]!,
          stepIndex: 0,
          text: "Chop the garlic and set aside.",
          sourceStepIndexes: [0],
        },
        {
          ...initialSteps[0]!,
          stepIndex: 1,
          text: "Chop the onions.",
          sourceStepIndexes: [0],
        },
        { ...initialSteps[1]!, stepIndex: 2, sourceStepIndexes: [1] },
        { ...initialSteps[2]!, stepIndex: 3, sourceStepIndexes: [2] },
        { ...initialSteps[3]!, stepIndex: 4, sourceStepIndexes: [3] },
      ];
      const splitSave = await jsonRequest(baseUrl, path, "PUT", {
        model: "TM7",
        steps: splitSteps,
        editedByUser: true,
      });
      assert.equal(splitSave.status, 200);
      assert.deepEqual(
        (await reload()).map((step) => step.text),
        [
          "Chop the garlic and set aside.",
          "Chop the onions.",
          "Add the stock and simmer for 5 minutes.",
          "Blend until smooth at speed 8.",
          "Serve hot.",
        ]
      );

      const removedSteps = [
        { ...initialSteps[0]!, stepIndex: 0, sourceStepIndexes: [0] },
        { ...initialSteps[2]!, stepIndex: 1, sourceStepIndexes: [2] },
        { ...initialSteps[3]!, stepIndex: 2, sourceStepIndexes: [3] },
      ];
      const removeSave = await jsonRequest(baseUrl, path, "PUT", {
        model: "TM7",
        steps: removedSteps,
        editedByUser: true,
      });
      assert.equal(removeSave.status, 200);
      assert.deepEqual(
        (await reload()).map((step) => step.text),
        ["Chop the garlic and onion.", "Blend until smooth at speed 8.", "Serve hot."]
      );

      const insertedStep: ThermomixStepSetting = {
        stepIndex: 1,
        text: "Add the tomato paste.",
        techniqueId: null,
        sourceStepIndexes: [0],
        ingredientRefs: [1],
        reverse: false,
        flags: [],
      };
      const insertedSteps = [
        { ...initialSteps[0]!, stepIndex: 0, sourceStepIndexes: [0] },
        insertedStep,
        { ...initialSteps[1]!, stepIndex: 2, sourceStepIndexes: [1] },
        { ...initialSteps[2]!, stepIndex: 3, sourceStepIndexes: [2] },
        { ...initialSteps[3]!, stepIndex: 4, sourceStepIndexes: [3] },
      ];
      const insertSave = await jsonRequest(baseUrl, path, "PUT", {
        model: "TM7",
        steps: insertedSteps,
        editedByUser: true,
      });
      assert.equal(insertSave.status, 200);
      assert.deepEqual(
        (await reload()).map((step) => step.text),
        [
          "Chop the garlic and onion.",
          "Add the tomato paste.",
          "Add the stock and simmer for 5 minutes.",
          "Blend until smooth at speed 8.",
          "Serve hot.",
        ]
      );

      for (const [steps, pattern] of [
        [
          [{ stepIndex: 0, techniqueId: null, sourceStepIndexes: [4] }],
          /Source step index is out of range/,
        ],
        [
          [
            { stepIndex: 0, techniqueId: null },
            { stepIndex: 0, techniqueId: null },
          ],
          /appears more than once/,
        ],
        [
          [{ stepIndex: 0, techniqueId: null, ingredientRefs: ["x"] }],
          /Ingredient references must be ingredient indexes/,
        ],
        [[{ stepIndex: 0, techniqueId: null, ingredientRefs: [-1] }], /Ingredient references/],
        [[], /Add at least one step/],
      ] as Array<[unknown[], RegExp]>) {
        const res = await jsonRequest(baseUrl, path, "PUT", { model: "TM7", steps });
        assert.equal(res.status, 400, JSON.stringify(steps));
        assert.match((res.data.error as string) ?? "", pattern);
      }
    });
  });
});
