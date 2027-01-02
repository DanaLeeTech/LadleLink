import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ThermomixSettingsResponse } from "@ladlelink/types";
import { DEFAULT_THERMOMIX_SETTINGS } from "@ladlelink/types";
import { openDatabase, RecipeStore, resolvePaths } from "../db/store.js";
import { thermomixRouter } from "./thermomix.js";
import { utilRouter } from "./util.js";
import {
  THERMOMIX_AI_KEY_SETTING,
  THERMOMIX_PROVIDER_KEYS_MIGRATED_SETTING,
  THERMOMIX_REVIEWER_AI_KEY_SETTING,
  THERMOMIX_SETTINGS_KEY,
  thermomixProviderKeySetting,
} from "../thermomix/settings.js";

const tempDirs: string[] = [];
after(() => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "ladlelink-provider-keys-"));
  tempDirs.push(dir);
  return dir;
}

interface CapturedCall {
  url: string;
  headers: Headers;
  body: Record<string, unknown>;
}

async function withServer(
  fetchImpl: typeof fetch,
  run: (ctx: { baseUrl: string; store: RecipeStore; calls: CapturedCall[] }) => Promise<void>,
  options: { dataDir?: string } = {}
): Promise<void> {
  const dataDir = options.dataDir ?? tempDir();
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  const store = new RecipeStore(db, paths.photosDir);
  const calls: CapturedCall[] = [];
  const wrapped = (async (input: RequestInfo | URL, init?: RequestInit) => {
    let body: Record<string, unknown> = {};
    if (typeof init?.body === "string") body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ url: String(input), headers: new Headers(init?.headers), body });
    return fetchImpl(input, init);
  }) as typeof fetch;
  const app = express();
  app.use(express.json());
  app.use("/api/thermomix", thermomixRouter(store, { fetchImpl: wrapped }));
  app.use("/api", utilRouter(store));
  const server: Server = await new Promise((resolve) => {
    const listening = app.listen(0, "127.0.0.1", () => resolve(listening));
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test server address");
  try {
    await run({ baseUrl: `http://127.0.0.1:${address.port}`, store, calls });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    db.close();
  }
}

function completion(content = "OK"): Response {
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

async function json(
  baseUrl: string,
  path: string,
  method = "GET",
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

describe("per-provider Thermomix AI keys", () => {
  it("keeps separate keys per provider and uses the selected provider's key", async () => {
    const fetchImpl = (async () =>
      completion(
        JSON.stringify({
          steps: [
            {
              stepIndex: 0,
              text: "Mix salt.",
              techniqueId: "mix_combine",
              timeSec: 20,
              ingredientRefs: [0],
              note: "",
            },
          ],
        })
      )) as typeof fetch;
    await withServer(fetchImpl, async ({ baseUrl, calls }) => {
      assert.equal(
        (
          await json(baseUrl, "/api/thermomix/settings", "PUT", {
            enabled: true,
            aiProvider: "openai",
            aiModel: "gpt-4o-mini",
          })
        ).status,
        200
      );

      const saveOpenAi = await json(baseUrl, "/api/thermomix/secrets/ai-key", "PUT", {
        value: "sk-openai-key-1111",
      });
      assert.deepEqual(saveOpenAi.data, { saved: true, last4: "1111" });

      // Saving another provider's key never touches the first one.
      const saveDeepSeek = await json(baseUrl, "/api/thermomix/secrets/ai-key/deepseek", "PUT", {
        value: "sk-deepseek-key-2222",
      });
      assert.deepEqual(saveDeepSeek.data, { saved: true, last4: "2222" });

      const settings = (await json(baseUrl, "/api/thermomix/settings"))
        .data as unknown as ThermomixSettingsResponse;
      assert.deepEqual(settings.aiProviderKeys, {
        openai: { saved: true, last4: "1111" },
        deepseek: { saved: true, last4: "2222" },
      });
      assert.deepEqual(settings.aiApiKey, { saved: true, last4: "1111" });
      assert.equal(
        (await json(baseUrl, "/api/thermomix/settings")).text.includes("sk-openai"),
        false
      );
      assert.equal(
        (await json(baseUrl, "/api/thermomix/settings")).text.includes("sk-deepseek"),
        false
      );

      const openAiTest = await json(baseUrl, "/api/thermomix/ai/test", "POST", {
        aiProvider: "openai",
        aiModel: "gpt-4o-mini",
      });
      assert.equal(openAiTest.data.ok, true);
      assert.equal(calls[0]!.url, "https://api.openai.com/v1/chat/completions");
      assert.equal(calls[0]!.headers.get("authorization"), "Bearer sk-openai-key-1111");

      const deepSeekTest = await json(baseUrl, "/api/thermomix/ai/test", "POST", {
        aiProvider: "deepseek",
        aiModel: "deepseek-flash",
      });
      assert.equal(deepSeekTest.data.ok, true);
      assert.equal(calls[1]!.url, "https://api.deepseek.com/v1/chat/completions");
      assert.equal(calls[1]!.headers.get("authorization"), "Bearer sk-deepseek-key-2222");

      // Switching the saved provider automatically uses that provider's key.
      await json(baseUrl, "/api/thermomix/settings", "PUT", { aiProvider: "deepseek" });
      const selected = (await json(baseUrl, "/api/thermomix/settings"))
        .data as unknown as ThermomixSettingsResponse;
      assert.deepEqual(selected.aiApiKey, { saved: true, last4: "2222" });
      const convert = await json(baseUrl, "/api/thermomix/convert", "POST", {
        model: "TM7",
        recipe: {
          title: "Test",
          servings: 2,
          ingredients: [{ quantity: 1, unit: "g", name: "salt" }],
          steps: ["Mix salt."],
        },
      });
      assert.equal(convert.status, 200);
      assert.equal(calls[2]!.headers.get("authorization"), "Bearer sk-deepseek-key-2222");

      // Removing one keeps the others.
      const removed = await json(baseUrl, "/api/thermomix/secrets/ai-key/deepseek", "DELETE");
      assert.deepEqual(removed.data, { saved: false });
      const afterRemove = (await json(baseUrl, "/api/thermomix/settings"))
        .data as unknown as ThermomixSettingsResponse;
      assert.deepEqual(afterRemove.aiProviderKeys, { openai: { saved: true, last4: "1111" } });
      assert.deepEqual(afterRemove.aiApiKey, { saved: false });
      const openAiStill = await json(baseUrl, "/api/thermomix/ai/test", "POST", {
        aiProvider: "openai",
        aiModel: "gpt-4o-mini",
      });
      assert.equal(openAiStill.data.ok, true);
      assert.equal(calls[3]!.headers.get("authorization"), "Bearer sk-openai-key-1111");

      for (const bad of ["nope", "constructor", "OpenAI"]) {
        const rejected = await json(baseUrl, `/api/thermomix/secrets/ai-key/${bad}`, "PUT", {
          value: "x",
        });
        assert.equal(rejected.status, 400, bad);
        assert.match(String(rejected.data.error), /AI provider must be one of/);
      }
      const empty = await json(baseUrl, "/api/thermomix/secrets/ai-key/openai", "PUT", {
        value: "  ",
      });
      assert.equal(empty.status, 400);
      assert.match(String(empty.data.error), /cannot be empty/);

      const backup = await json(baseUrl, "/api/export");
      assert.equal(backup.text.includes("sk-openai-key-1111"), false);
      assert.equal(backup.text.includes("sk-deepseek-key-2222"), false);
      assert.equal(backup.text.includes("aiProviderKeys"), false);
    });
  });

  it("stores separate reviewer keys per provider and keeps them apart from main keys", async () => {
    const fetchImpl = (async () => completion("OK")) as typeof fetch;
    await withServer(fetchImpl, async ({ baseUrl, calls }) => {
      await json(baseUrl, "/api/thermomix/settings", "PUT", {
        enabled: true,
        aiProvider: "openai",
        aiModel: "gpt-4o-mini",
        reviewer: {
          enabled: true,
          provider: "openai",
          model: "gpt-4o-mini",
          baseUrl: "",
          useMainKey: false,
        },
      });
      await json(baseUrl, "/api/thermomix/secrets/ai-key/openai", "PUT", {
        value: "main-openai-3333",
      });
      await json(baseUrl, "/api/thermomix/secrets/reviewer-api-key", "PUT", {
        value: "rev-openai-4444",
      });
      await json(baseUrl, "/api/thermomix/secrets/reviewer-api-key/gemini", "PUT", {
        value: "rev-gemini-5555",
      });

      const settings = (await json(baseUrl, "/api/thermomix/settings"))
        .data as unknown as ThermomixSettingsResponse;
      assert.deepEqual(settings.reviewerProviderKeys, {
        openai: { saved: true, last4: "4444" },
        gemini: { saved: true, last4: "5555" },
      });
      assert.deepEqual(settings.reviewerApiKey, { saved: true, last4: "4444" });
      assert.deepEqual(settings.aiProviderKeys, { openai: { saved: true, last4: "3333" } });

      const openAiReviewer = await json(baseUrl, "/api/thermomix/reviewer/test", "POST", {
        reviewer: { provider: "openai", model: "gpt-4o-mini", baseUrl: "", useMainKey: false },
      });
      assert.equal(openAiReviewer.data.ok, true);
      assert.equal(calls[0]!.headers.get("authorization"), "Bearer rev-openai-4444");

      const geminiReviewer = await json(baseUrl, "/api/thermomix/reviewer/test", "POST", {
        reviewer: {
          provider: "gemini",
          model: "gemini-2.5-flash-lite",
          baseUrl: "",
          useMainKey: false,
        },
      });
      assert.equal(geminiReviewer.data.ok, true);
      assert.equal(calls[1]!.headers.get("authorization"), "Bearer rev-gemini-5555");

      // Form test with useMainKey still uses the main provider's saved key.
      const mainKeyReviewer = await json(baseUrl, "/api/thermomix/reviewer/test", "POST", {
        reviewer: { provider: "openai", model: "gpt-4o-mini", baseUrl: "", useMainKey: true },
      });
      assert.equal(mainKeyReviewer.data.ok, true);
      assert.equal(calls[2]!.headers.get("authorization"), "Bearer main-openai-3333");

      // Switching saved provider uses that provider's reviewer key when it has one.
      await json(baseUrl, "/api/thermomix/settings", "PUT", {
        aiProvider: "gemini",
        aiModel: "gemini-2.5-flash-lite",
        reviewer: {
          enabled: true,
          provider: "gemini",
          model: "gemini-2.5-flash-lite",
          baseUrl: "",
          useMainKey: false,
        },
      });
      const switched = (await json(baseUrl, "/api/thermomix/settings"))
        .data as unknown as ThermomixSettingsResponse;
      assert.deepEqual(switched.reviewerApiKey, { saved: true, last4: "5555" });
      assert.deepEqual(switched.aiApiKey, { saved: false });
      const switchedReviewer = await json(baseUrl, "/api/thermomix/reviewer/test", "POST");
      assert.equal(switchedReviewer.data.ok, true);
      assert.equal(calls[3]!.headers.get("authorization"), "Bearer rev-gemini-5555");

      const removed = await json(
        baseUrl,
        "/api/thermomix/secrets/reviewer-api-key/gemini",
        "DELETE"
      );
      assert.deepEqual(removed.data, { saved: false });
      const afterRemove = (await json(baseUrl, "/api/thermomix/settings"))
        .data as unknown as ThermomixSettingsResponse;
      assert.deepEqual(afterRemove.reviewerProviderKeys, {
        openai: { saved: true, last4: "4444" },
      });
      assert.deepEqual(afterRemove.aiProviderKeys, { openai: { saved: true, last4: "3333" } });
      assert.equal(
        (await json(baseUrl, "/api/thermomix/settings")).text.includes("rev-gemini-5555"),
        false
      );
    });
  });

  it("migrates legacy single keys once, never overwrites a slot and keeps the old rows for rollback", () => {
    const dataDir = tempDir();
    const paths = resolvePaths(dataDir);
    const db = openDatabase(paths.dbPath);
    try {
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
        THERMOMIX_SETTINGS_KEY,
        JSON.stringify({
          ...DEFAULT_THERMOMIX_SETTINGS,
          enabled: true,
          aiProvider: "abacus",
          aiModel: "gpt-4o-mini",
          reviewer: {
            enabled: true,
            provider: "abacus",
            model: "gpt-4o-mini",
            baseUrl: "https://routellm.abacus.ai/v1",
            useMainKey: false,
          },
        })
      );
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
        THERMOMIX_AI_KEY_SETTING,
        "legacy-abacus-key-7777"
      );
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
        THERMOMIX_REVIEWER_AI_KEY_SETTING,
        "legacy-reviewer-key-8888"
      );

      const first = new RecipeStore(db, paths.photosDir);
      assert.equal(first.getThermomixProviderKey("ai", "abacus"), "legacy-abacus-key-7777");
      assert.equal(first.getThermomixProviderKey("reviewer", "abacus"), "legacy-reviewer-key-8888");
      assert.equal(first.getThermomixProviderKey("ai", "openai"), null);
      assert.equal(first.getThermomixProviderKey("reviewer", "openai"), null);

      // The old rows are kept untouched so a rollback build still finds its key.
      const legacyAi = db
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get(THERMOMIX_AI_KEY_SETTING) as { value: string };
      const legacyReviewer = db
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get(THERMOMIX_REVIEWER_AI_KEY_SETTING) as { value: string };
      assert.equal(legacyAi.value, "legacy-abacus-key-7777");
      assert.equal(legacyReviewer.value, "legacy-reviewer-key-8888");

      // Idempotent and never overwrites a slot that already has a key.
      first.setThermomixProviderKey("ai", "abacus", "new-abacus-key-9999");
      const second = new RecipeStore(db, paths.photosDir);
      assert.equal(second.getThermomixProviderKey("ai", "abacus"), "new-abacus-key-9999");
      assert.equal(
        second.getThermomixProviderKey("reviewer", "abacus"),
        "legacy-reviewer-key-8888"
      );

      // A key removed after migration stays removed on later startups.
      second.deleteThermomixProviderKey("reviewer", "abacus");
      const afterDelete = new RecipeStore(db, paths.photosDir);
      assert.equal(afterDelete.getThermomixProviderKey("reviewer", "abacus"), null);
      assert.equal(afterDelete.getThermomixProviderKey("ai", "abacus"), "new-abacus-key-9999");

      // A slot that already has a key before first migration is not overwritten either.
      db.prepare("DELETE FROM settings WHERE key = ?").run(
        THERMOMIX_PROVIDER_KEYS_MIGRATED_SETTING
      );
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
        thermomixProviderKeySetting("ai", "openai"),
        "existing-openai-key-0000"
      );
      db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(
        JSON.stringify({
          ...DEFAULT_THERMOMIX_SETTINGS,
          aiProvider: "openai",
        }),
        THERMOMIX_SETTINGS_KEY
      );
      db.prepare("UPDATE settings SET value = ? WHERE key = ?").run(
        "legacy-openai-key-6666",
        THERMOMIX_AI_KEY_SETTING
      );
      const third = new RecipeStore(db, paths.photosDir);
      assert.equal(third.getThermomixProviderKey("ai", "openai"), "existing-openai-key-0000");
    } finally {
      db.close();
    }
  });

  it("Find best models uses the selected provider's key, never another provider's key", async () => {
    let capturedAuth: string | null = null;
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/chat/completions")) {
        capturedAuth = new Headers(init?.headers).get("authorization");
        return completion(JSON.stringify({ steps: [] }));
      }
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }) as typeof fetch;
    await withServer(fetchImpl, async ({ baseUrl, calls }) => {
      await json(baseUrl, "/api/thermomix/settings", "PUT", {
        enabled: true,
        aiProvider: "openai",
        aiModel: "gpt-4o-mini",
      });
      await json(baseUrl, "/api/thermomix/secrets/ai-key", "PUT", {
        value: "openai-main-key-1212",
      });
      await json(baseUrl, "/api/thermomix/settings", "PUT", { aiProvider: "abacus" });
      const noKey = await json(baseUrl, "/api/thermomix/models/estimate", "POST", {});
      assert.equal(noKey.status, 400);
      assert.match(String(noKey.data.error), /No AI API key is saved/);
      assert.equal(calls.length, 0);

      await json(baseUrl, "/api/thermomix/secrets/ai-key/abacus", "PUT", {
        value: "abacus-main-key-3434",
      });
      const estimate = await json(baseUrl, "/api/thermomix/models/estimate", "POST", {});
      assert.equal(estimate.status, 200);
      assert.ok(calls.length > 0);
      assert.equal(
        calls.every((call) => call.headers.get("authorization") === "Bearer abacus-main-key-3434"),
        true
      );
      void capturedAuth;
    });
  });
});
