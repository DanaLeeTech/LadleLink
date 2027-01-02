import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import type Database from "better-sqlite3";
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
  run: (ctx: {
    baseUrl: string;
    store: RecipeStore;
    calls: CapturedCall[];
    db: Database.Database;
  }) => Promise<void>,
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
    await run({ baseUrl: `http://127.0.0.1:${address.port}`, store, calls, db });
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

  it("ignores old separate reviewer keys, uses the shared main key everywhere and leaves old rows untouched", async () => {
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return new Response(JSON.stringify({ data: [] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      const body =
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as {
              response_format?: { json_schema?: { name?: string } };
            })
          : {};
      const schema = body.response_format?.json_schema?.name ?? "";
      if (schema === "thermomix_review") return completion(JSON.stringify({ corrections: [] }));
      return completion(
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
      );
    }) as typeof fetch;
    await withServer(fetchImpl, async ({ baseUrl, calls, db }) => {
      const oldRows: Array<[string, string]> = [
        ["thermomix.reviewerApiKey", "legacy-reviewer-1111"],
        ["thermomix.reviewerApiKey.openai", "old-reviewer-openai-4444"],
        ["thermomix.reviewerApiKey.gemini", "old-reviewer-gemini-5555"],
      ];
      for (const [key, value] of oldRows) {
        db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)").run(key, value);
      }
      const putSettings = await json(baseUrl, "/api/thermomix/settings", "PUT", {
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
      assert.equal(putSettings.status, 200);
      assert.equal("useMainKey" in (putSettings.data.reviewer as Record<string, unknown>), false);
      assert.equal("reviewerApiKey" in putSettings.data, false);
      assert.equal("reviewerProviderKeys" in putSettings.data, false);
      const storedSettings = db
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get(THERMOMIX_SETTINGS_KEY) as { value: string };
      assert.equal(storedSettings.value.includes("useMainKey"), false);

      await json(baseUrl, "/api/thermomix/secrets/ai-key/openai", "PUT", {
        value: "main-openai-3333",
      });
      const settings = await json(baseUrl, "/api/thermomix/settings");
      assert.deepEqual(settings.data.aiProviderKeys, { openai: { saved: true, last4: "3333" } });
      assert.equal("reviewerProviderKeys" in settings.data, false);
      assert.equal("reviewerApiKey" in settings.data, false);
      for (const secret of oldRows.map(([, value]) => value)) {
        assert.equal(settings.text.includes(secret), false);
      }

      const chatCalls = () => calls.filter((call) => call.url.endsWith("/chat/completions"));
      const reviewerTest = await json(baseUrl, "/api/thermomix/reviewer/test", "POST");
      assert.equal(reviewerTest.data.ok, true);
      assert.equal(chatCalls().at(-1)?.headers.get("authorization"), "Bearer main-openai-3333");

      const converted = await json(baseUrl, "/api/thermomix/convert", "POST", {
        model: "TM7",
        recipe: {
          title: "Test",
          servings: 2,
          ingredients: [{ quantity: 1, unit: "g", name: "salt" }],
          steps: ["Mix salt."],
        },
      });
      assert.equal(converted.status, 200);
      assert.equal(chatCalls().length, 3);
      assert.deepEqual(
        chatCalls()
          .slice(1)
          .map((call) => call.headers.get("authorization")),
        ["Bearer main-openai-3333", "Bearer main-openai-3333"]
      );
      assert.equal(converted.text.includes("old-reviewer"), false);

      const beforeFind = chatCalls().length;
      const found = await json(baseUrl, "/api/thermomix/models/find", "POST", { confirm: true });
      assert.equal(found.status, 200);
      const findCalls = chatCalls().slice(beforeFind);
      assert.ok(findCalls.length > 0);
      assert.equal(
        findCalls.every((call) => call.headers.get("authorization") === "Bearer main-openai-3333"),
        true
      );
      assert.equal(found.text.includes("old-reviewer"), false);

      // Switching provider uses that provider's main key, never an old reviewer key.
      await json(baseUrl, "/api/thermomix/settings", "PUT", {
        aiProvider: "gemini",
        aiModel: "gemini-2.5-flash-lite",
        reviewer: {
          enabled: true,
          provider: "gemini",
          model: "gemini-2.5-flash-lite",
          baseUrl: "",
        },
      });
      const noMainKey = await json(baseUrl, "/api/thermomix/reviewer/test", "POST");
      assert.equal(noMainKey.data.ok, false);
      assert.equal(noMainKey.data.code, "no_key");
      await json(baseUrl, "/api/thermomix/secrets/ai-key/gemini", "PUT", {
        value: "main-gemini-6666",
      });
      const geminiTest = await json(baseUrl, "/api/thermomix/reviewer/test", "POST");
      assert.equal(geminiTest.data.ok, true);
      assert.equal(chatCalls().at(-1)?.headers.get("authorization"), "Bearer main-gemini-6666");

      for (const [key, value] of oldRows) {
        const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
          { value: string } | undefined;
        assert.equal(row?.value, value, key);
      }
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
          },
        })
      );
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
        THERMOMIX_AI_KEY_SETTING,
        "legacy-abacus-key-7777"
      );
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
        "thermomix.reviewerApiKey",
        "legacy-reviewer-key-8888"
      );

      const first = new RecipeStore(db, paths.photosDir);
      assert.equal(first.getThermomixAiKey("abacus"), "legacy-abacus-key-7777");
      assert.equal(first.getThermomixAiKey("openai"), null);

      // The old rows are kept untouched so a rollback build still finds its key,
      // and the old reviewer key is never migrated or read into a slot.
      const legacyAi = db
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get(THERMOMIX_AI_KEY_SETTING) as { value: string };
      const legacyReviewer = db
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get("thermomix.reviewerApiKey") as { value: string };
      assert.equal(legacyAi.value, "legacy-abacus-key-7777");
      assert.equal(legacyReviewer.value, "legacy-reviewer-key-8888");
      const migratedReviewer = db
        .prepare("SELECT value FROM settings WHERE key = ?")
        .get("thermomix.reviewerApiKey.abacus");
      assert.equal(migratedReviewer, undefined);

      // Idempotent and never overwrites a slot that already has a key.
      first.setThermomixAiKey("abacus", "new-abacus-key-9999");
      const second = new RecipeStore(db, paths.photosDir);
      assert.equal(second.getThermomixAiKey("abacus"), "new-abacus-key-9999");
      assert.equal(
        (
          db.prepare("SELECT value FROM settings WHERE key = ?").get("thermomix.reviewerApiKey") as
            { value: string } | undefined
        )?.value,
        "legacy-reviewer-key-8888"
      );

      // A key removed after migration stays removed on later startups.
      second.deleteThermomixAiKey("abacus");
      const afterDelete = new RecipeStore(db, paths.photosDir);
      assert.equal(afterDelete.getThermomixAiKey("abacus"), null);
      assert.equal(afterDelete.getThermomixAiKey("openai"), null);

      // A slot that already has a key before first migration is not overwritten either.
      db.prepare("DELETE FROM settings WHERE key = ?").run(
        THERMOMIX_PROVIDER_KEYS_MIGRATED_SETTING
      );
      db.prepare("INSERT INTO settings (key, value) VALUES (?, ?)").run(
        thermomixProviderKeySetting("openai"),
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
      assert.equal(third.getThermomixAiKey("openai"), "existing-openai-key-0000");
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
