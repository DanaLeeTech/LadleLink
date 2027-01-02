import { describe, it, after } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import type { Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_THERMOMIX_SETTINGS,
  THERMOMIX_ABACUS_BASE_URL,
  THERMOMIX_DEFAULT_MODELS,
} from "@ladlelink/types";
import type { ThermomixSettingsResponse } from "@ladlelink/types";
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
  handler: (call: CapturedCall) => Response | Promise<Response> = () => completion('{"steps":[]}')
): { fetchImpl: typeof fetch; calls: CapturedCall[] } {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    let body: Record<string, unknown> = {};
    if (typeof init?.body === "string") {
      body = JSON.parse(init.body) as Record<string, unknown>;
    }
    const call: CapturedCall = {
      url,
      method: init?.method ?? "GET",
      headers,
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

interface ThermomixServer {
  store: RecipeStore;
  baseUrl: string;
  dbPath: string;
  photosDir: string;
}

async function withThermomixServer(
  options: { authToken?: string; fetchImpl?: typeof fetch },
  run: (ctx: ThermomixServer) => Promise<void>
): Promise<void> {
  const dataDir = mkdtempSync(join(tmpdir(), "ladlelink-thermomix-test-"));
  tempDirs.push(dataDir);
  const paths = resolvePaths(dataDir);
  const db = openDatabase(paths.dbPath);
  const store = new RecipeStore(db, paths.photosDir);
  const fetchImpl =
    options.fetchImpl ??
    ((async () => {
      throw new Error("Unexpected AI request in test");
    }) as typeof fetch);
  const app = express();
  app.use(express.json());
  app.use("/api", authMiddleware(options.authToken));
  app.use("/api/thermomix", thermomixRouter(store, { fetchImpl }));
  app.use("/api", utilRouter(store));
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

const recipePayload = {
  title: "Test soup",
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

function authHeaders(token: string): Record<string, string> {
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

describe("Thermomix settings routes", () => {
  it("returns off-by-default settings with masked secrets and no raw secret fields", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/api/thermomix/settings`);
      assert.equal(res.status, 200);
      const settings = (await res.json()) as ThermomixSettingsResponse;
      assert.equal(settings.enabled, false);
      assert.equal(settings.defaultModel, "TM7");
      assert.equal(settings.aiProvider, "openrouter");
      assert.equal(settings.aiModel, THERMOMIX_DEFAULT_MODELS.openrouter);
      assert.equal(settings.aiBaseUrl, "");
      assert.equal(settings.cookidooEnabled, false);
      assert.equal(settings.cookidooCountry, "au");
      assert.equal(settings.cookidooLanguage, "en-AU");
      assert.deepEqual(settings.aiApiKey, { saved: false });
      assert.deepEqual(settings.aiProviderKeys, {});
      assert.deepEqual(settings.cookidooPassword, { saved: false });
      assert.deepEqual(settings.reviewer, DEFAULT_THERMOMIX_SETTINGS.reviewer);
      assert.equal(settings.reviewer.enabled, false);
      assert.deepEqual(
        { ...settings },
        {
          ...DEFAULT_THERMOMIX_SETTINGS,
          ...{
            enabled: false,
            defaultModel: "TM7",
            aiProvider: "openrouter",
            aiModel: THERMOMIX_DEFAULT_MODELS.openrouter,
            aiBaseUrl: "",
            cookidooEnabled: false,
            cookidooCountry: "au",
            cookidooLanguage: "en-AU",
            cookidooEmail: "",
          },
          aiApiKey: { saved: false },
          aiProviderKeys: {},
          cookidooPassword: { saved: false },
        }
      );
    });
  });

  it("saves non-secret settings, persists across restarts and validates input", async () => {
    await withThermomixServer({}, async ({ baseUrl, dbPath, photosDir }) => {
      const put = await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          enabled: true,
          defaultModel: "TM6",
          aiProvider: "openai",
          aiModel: "gpt-4o-mini",
          cookidooEnabled: true,
          cookidooEmail: " cook@example.com ",
          cookidooCountry: "NZ",
          cookidooLanguage: "en-NZ",
        }),
      });
      assert.equal(put.status, 200);
      const saved = (await put.json()) as ThermomixSettingsResponse;
      assert.equal(saved.enabled, true);
      assert.equal(saved.defaultModel, "TM6");
      assert.equal(saved.aiProvider, "openai");
      assert.equal(saved.aiModel, "gpt-4o-mini");
      assert.equal(saved.cookidooEnabled, true);
      assert.equal(saved.cookidooEmail, "cook@example.com");
      assert.equal(saved.cookidooCountry, "nz");
      assert.equal(saved.cookidooLanguage, "en-NZ");

      const fetched = (await (
        await fetch(`${baseUrl}/api/thermomix/settings`)
      ).json()) as ThermomixSettingsResponse;
      assert.equal(fetched.defaultModel, "TM6");

      const reopened = openDatabase(dbPath);
      try {
        const persisted = new RecipeStore(reopened, photosDir).getThermomixSettings();
        assert.equal(persisted.enabled, true);
        assert.equal(persisted.defaultModel, "TM6");
        assert.equal(persisted.cookidooCountry, "nz");
      } finally {
        reopened.close();
      }

      const invalidBodies: Array<[unknown, RegExp]> = [
        [{ defaultModel: "TM9" }, /Default Thermomix model/],
        [{ aiProvider: "bogus" }, /AI provider/],
        [{ aiProvider: "openai", aiModel: " " }, /AI model is required/],
        [{ aiBaseUrl: "not-a-url" }, /Base URL/],
        [{ cookidooCountry: "australia" }, /Cookidoo country/],
        [{ cookidooLanguage: "english" }, /Cookidoo language/],
        [{ cookidooEmail: "not-an-email" }, /Cookidoo email/],
        [{ enabled: "yes" }, /true or false/],
        [[], /Settings must be an object/],
      ];
      for (const [body, pattern] of invalidBodies) {
        const res = await fetch(`${baseUrl}/api/thermomix/settings`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(res.status, 400, JSON.stringify(body));
        assert.match(((await res.json()) as { error: string }).error, pattern);
      }
    });
  });

  it("handles Abacus.AI presets, explicit models and the route-llm rejection", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const abacus = await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "abacus" }),
      });
      assert.equal(abacus.status, 200);
      const saved = (await abacus.json()) as ThermomixSettingsResponse;
      assert.equal(saved.aiProvider, "abacus");
      assert.equal(saved.aiModel, "gpt-4o-mini");
      assert.equal(saved.aiBaseUrl, THERMOMIX_ABACUS_BASE_URL);

      for (const model of ["route-llm", "route-llm-code", "route-llm-code-low"]) {
        const rejected = await fetch(`${baseUrl}/api/thermomix/settings`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ aiModel: model }),
        });
        assert.equal(rejected.status, 400);
        assert.match(((await rejected.json()) as { error: string }).error, /pinned model/);
      }

      const enterprise = await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProvider: "abacus",
          aiModel: "claude-3-5-sonnet",
          aiBaseUrl: "https://ws.example.abacus.ai/v1",
        }),
      });
      assert.equal(enterprise.status, 200);
      const savedEnterprise = (await enterprise.json()) as ThermomixSettingsResponse;
      assert.equal(savedEnterprise.aiModel, "claude-3-5-sonnet");
      assert.equal(savedEnterprise.aiBaseUrl, "https://ws.example.abacus.ai/v1");

      const missingBase = await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "openai-compatible", aiModel: "llama3" }),
      });
      assert.equal(missingBase.status, 400);
      assert.match(((await missingBase.json()) as { error: string }).error, /Base URL is required/);

      const compatible = await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProvider: "openai-compatible",
          aiModel: "llama3",
          aiBaseUrl: "http://localhost:11434/v1",
        }),
      });
      assert.equal(compatible.status, 200);
      const savedCompatible = (await compatible.json()) as ThermomixSettingsResponse;
      assert.equal(savedCompatible.aiBaseUrl, "http://localhost:11434/v1");
    });
  });

  it("remembers converter and reviewer models per provider without wiping others", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const initial = (await (
        await fetch(`${baseUrl}/api/thermomix/settings`)
      ).json()) as ThermomixSettingsResponse;
      assert.deepEqual(initial.providerModels, {
        openrouter: {
          converter: THERMOMIX_DEFAULT_MODELS.openrouter,
          reviewer: THERMOMIX_DEFAULT_MODELS.openrouter,
        },
      });

      const saveOpenRouter = await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProvider: "openrouter",
          aiModel: "openrouter/custom-converter",
          reviewer: {
            enabled: true,
            provider: "openrouter",
            model: "openrouter/custom-reviewer",
            baseUrl: "",
          },
        }),
      });
      assert.equal(saveOpenRouter.status, 200);
      const openRouterSaved = (await saveOpenRouter.json()) as ThermomixSettingsResponse;
      assert.deepEqual(openRouterSaved.providerModels?.openrouter, {
        converter: "openrouter/custom-converter",
        reviewer: "openrouter/custom-reviewer",
      });

      const saveOpenAi = await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          aiProvider: "openai",
          aiModel: "gpt-4.1-mini",
          reviewer: { enabled: false, provider: "openai", model: "gpt-4o", baseUrl: "" },
        }),
      });
      assert.equal(saveOpenAi.status, 200);
      const openAiSaved = (await saveOpenAi.json()) as ThermomixSettingsResponse;
      assert.deepEqual(openAiSaved.providerModels, {
        openrouter: {
          converter: "openrouter/custom-converter",
          reviewer: "openrouter/custom-reviewer",
        },
        openai: { converter: "gpt-4.1-mini", reviewer: "gpt-4o" },
      });

      const fetched = (await (
        await fetch(`${baseUrl}/api/thermomix/settings`)
      ).json()) as ThermomixSettingsResponse;
      assert.deepEqual(fetched.providerModels, openAiSaved.providerModels);
    });
  });

  it("stores secrets write-only with masking, replace, remove and empty rejection", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const save = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "sk-test-12345678" }),
      });
      assert.equal(save.status, 200);
      assert.deepEqual(await save.json(), { saved: true, last4: "5678" });

      const listed = await (await fetch(`${baseUrl}/api/thermomix/settings`)).text();
      assert.equal(listed.includes("sk-test-12345678"), false);
      const initial = JSON.parse(listed) as ThermomixSettingsResponse;
      assert.deepEqual(initial.aiApiKey, { saved: true, last4: "5678" });
      assert.deepEqual(initial.cookidooPassword, { saved: false });

      for (const body of [{ value: "" }, { value: "   " }, {}, { value: 12 }]) {
        const rejected = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(rejected.status, 400);
        assert.match(((await rejected.json()) as { error: string }).error, /cannot be empty/);
      }
      const unchanged = (await (
        await fetch(`${baseUrl}/api/thermomix/settings`)
      ).json()) as ThermomixSettingsResponse;
      assert.deepEqual(unchanged.aiApiKey, { saved: true, last4: "5678" });

      const replace = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "sk-new-key-abcdefgh" }),
      });
      assert.equal(replace.status, 200);
      assert.deepEqual(await replace.json(), { saved: true, last4: "efgh" });

      const short = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "short" }),
      });
      assert.equal(short.status, 200);
      const shortJson = (await short.json()) as { saved: boolean; last4?: string };
      assert.equal(shortJson.saved, true);
      assert.equal("last4" in shortJson, false);

      const remove = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, { method: "DELETE" });
      assert.equal(remove.status, 200);
      assert.deepEqual(await remove.json(), { saved: false });
      const cleared = (await (
        await fetch(`${baseUrl}/api/thermomix/settings`)
      ).json()) as ThermomixSettingsResponse;
      assert.deepEqual(cleared.aiApiKey, { saved: false });

      const cookidoo = await fetch(`${baseUrl}/api/thermomix/secrets/cookidoo-password`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "cookidoo-pass-9999" }),
      });
      assert.equal(cookidoo.status, 200);
      assert.deepEqual(await cookidoo.json(), { saved: true, last4: "9999" });
      const cookidooListed = await (await fetch(`${baseUrl}/api/thermomix/settings`)).text();
      assert.equal(cookidooListed.includes("cookidoo-pass-9999"), false);
      const cookidooRemoved = await fetch(`${baseUrl}/api/thermomix/secrets/cookidoo-password`, {
        method: "DELETE",
      });
      assert.deepEqual(await cookidooRemoved.json(), { saved: false });
    });
  });

  it("never exports saved secrets in the backup JSON", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const aiSecret = "sk-export-secret-123456";
      const cookidooSecret = "cookidoo-export-secret-987654";
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: aiSecret }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/cookidoo-password`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: cookidooSecret }),
      });
      const res = await fetch(`${baseUrl}/api/export`);
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.equal(text.includes(aiSecret), false);
      assert.equal(text.includes(cookidooSecret), false);
      assert.equal(text.includes("aiApiKey"), false);
      assert.equal(text.includes("cookidooPassword"), false);
      const payload = JSON.parse(text) as { version: number; recipes: unknown[] };
      assert.equal(payload.version, 1);
      assert.ok(Array.isArray(payload.recipes));
    });
  });

  it("serves profiles and technique labels with status flags intact", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const res = await fetch(`${baseUrl}/api/thermomix/profiles`);
      assert.equal(res.status, 200);
      const data = (await res.json()) as {
        profileVersion: string;
        libraryVersion: string;
        profiles: Record<string, { temperature: { steps?: { status: string; value: unknown } } }>;
        techniques: Array<{ id: string; label: string; models: string[]; status: string }>;
      };
      assert.equal(data.profileVersion, "2026-12-21.1");
      assert.equal(data.libraryVersion, "2026-12-26.1");
      assert.equal(data.profiles.TM6!.temperature.steps?.status, "verified");
      assert.equal((data.profiles.TM6!.temperature.steps?.value as number[]).includes(98), true);
      assert.deepEqual(data.profiles.TM31!.temperature.steps?.value, [37, 50, 60, 70, 80, 90, 100]);
      assert.equal(data.profiles.TM31!.temperature.steps?.status, "verified");
      assert.equal(data.techniques.length, 45);
      const chop = data.techniques.find((technique) => technique.id === "chop_coarse");
      assert.deepEqual(chop, {
        id: "chop_coarse",
        label: "Chop coarsely",
        models: ["TM31", "TM5", "TM6", "TM7"],
        status: "typical",
      });
      const slowCook = data.techniques.find((technique) => technique.id === "slow_cook");
      assert.deepEqual(slowCook?.models, ["TM6", "TM7"]);
      const whip = data.techniques.find((technique) => technique.id === "whip_cream");
      assert.equal(whip?.status, "UNVERIFIED");
    });
  });

  it("requires the bearer token when AUTH_TOKEN is set and works without one", async () => {
    await withThermomixServer({ authToken: "secret-token" }, async ({ baseUrl }) => {
      const denied = await fetch(`${baseUrl}/api/thermomix/settings`);
      assert.equal(denied.status, 401);
      const allowed = await fetch(`${baseUrl}/api/thermomix/settings`, {
        headers: { Authorization: "Bearer secret-token" },
      });
      assert.equal(allowed.status, 200);
      const deniedSecret = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "sk-token-test-1234" }),
      });
      assert.equal(deniedSecret.status, 401);
      const allowedSecret = await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: authHeaders("secret-token"),
        body: JSON.stringify({ value: "sk-token-test-1234" }),
      });
      assert.equal(allowedSecret.status, 200);
    });

    await withThermomixServer({}, async ({ baseUrl }) => {
      const open = await fetch(`${baseUrl}/api/thermomix/settings`);
      assert.equal(open.status, 200);
    });
  });
});

describe("Thermomix AI test and conversion routes", () => {
  it("tests the saved AI key with a minimal request and scrubs echoed secrets", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const noKey = await fetch(`${baseUrl}/api/thermomix/ai/test`, { method: "POST" });
      assert.equal(noKey.status, 200);
      assert.deepEqual(await noKey.json(), {
        ok: false,
        code: "no_key",
        message: "No key saved",
        provider: "openrouter",
        model: THERMOMIX_DEFAULT_MODELS.openrouter,
      });
    });

    const { fetchImpl, calls } = captureFetch(() => completion("OK"));
    await withThermomixServer({ fetchImpl }, async ({ baseUrl }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "abacus", aiModel: "gpt-4o-mini" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "abacus-secret-key" }),
      });
      const res = await fetch(`${baseUrl}/api/thermomix/ai/test`, { method: "POST" });
      assert.equal(res.status, 200);
      assert.deepEqual(await res.json(), {
        ok: true,
        code: "ok",
        message: "Connected — abacus/gpt-4o-mini replied",
        provider: "abacus",
        model: "gpt-4o-mini",
      });
      assert.equal(calls[0]!.url, `${THERMOMIX_ABACUS_BASE_URL}/chat/completions`);
      assert.equal(calls[0]!.headers.get("authorization"), "Bearer abacus-secret-key");
      assert.equal(calls[0]!.body.model, "gpt-4o-mini");
      assert.equal(calls[0]!.body.temperature, 0);
      assert.equal(calls[0]!.body.response_format, undefined);
    });

    const secret = "sk-echoed-secret-123456";
    const { fetchImpl: errorFetch } = captureFetch(() =>
      jsonResponse({ error: { message: `Bad key ${secret}` } }, 401)
    );
    await withThermomixServer({ fetchImpl: errorFetch }, async ({ baseUrl }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "openai", aiModel: "gpt-4o-mini" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: secret }),
      });
      const res = await fetch(`${baseUrl}/api/thermomix/ai/test`, { method: "POST" });
      const body = (await res.json()) as {
        ok: boolean;
        code: string;
        message: string;
        provider: string;
        model: string;
      };
      assert.deepEqual(body, {
        ok: false,
        code: "key_rejected",
        message: "Key rejected (401)",
        provider: "openai",
        model: "gpt-4o-mini",
      });
      assert.equal(JSON.stringify(body).includes(secret), false);
    });

    const { fetchImpl: notFoundFetch } = captureFetch(() =>
      jsonResponse({ error: { message: "The model `bad-model` does not exist" } }, 404)
    );
    await withThermomixServer({ fetchImpl: notFoundFetch }, async ({ baseUrl }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "openai", aiModel: "bad-model" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "fake-key-1234" }),
      });
      const res = await fetch(`${baseUrl}/api/thermomix/ai/test`, { method: "POST" });
      const body = (await res.json()) as { ok: boolean; code: string; message: string };
      assert.equal(body.ok, false);
      assert.equal(body.code, "model_not_found");
      assert.equal(body.message, "Model not found");
    });

    const timeoutFetch = (async () => {
      throw new DOMException("The operation was aborted.", "AbortError");
    }) as typeof fetch;
    await withThermomixServer({ fetchImpl: timeoutFetch }, async ({ baseUrl }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "openai", aiModel: "gpt-4o-mini" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "fake-key-1234" }),
      });
      const res = await fetch(`${baseUrl}/api/thermomix/ai/test`, { method: "POST" });
      const body = (await res.json()) as { ok: boolean; code: string; message: string };
      assert.equal(body.ok, false);
      assert.equal(body.code, "network_timeout");
      assert.equal(body.message, "Network/timeout");
    });
  });

  it("tests form-supplied AI settings without saving them, rejects bad bodies and never accepts keys", async () => {
    const { fetchImpl, calls } = captureFetch(() => completion("OK"));
    await withThermomixServer({ fetchImpl }, async ({ baseUrl }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "openai", aiModel: "gpt-4o-mini" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "form-test-secret-key" }),
      });
      // Keys belong to the provider they were saved for, so Abacus has no key yet.
      const noAbacusKey = await fetch(`${baseUrl}/api/thermomix/ai/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "abacus", aiModel: "gpt-4o-mini" }),
      });
      assert.equal(noAbacusKey.status, 200);
      const noAbacusBody = (await noAbacusKey.json()) as Record<string, unknown>;
      assert.equal(noAbacusBody.ok, false);
      assert.equal(noAbacusBody.code, "no_key");
      assert.equal(calls.length, 0);
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key/abacus`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "abacus-form-test-secret" }),
      });
      const res = await fetch(`${baseUrl}/api/thermomix/ai/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ aiProvider: "abacus", aiModel: "gpt-4o-mini" }),
      });
      assert.equal(res.status, 200);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(body.ok, true);
      assert.equal(body.provider, "abacus");
      assert.equal(body.model, "gpt-4o-mini");
      assert.equal(calls[0]!.url, `${THERMOMIX_ABACUS_BASE_URL}/chat/completions`);
      assert.equal(calls[0]!.body.model, "gpt-4o-mini");
      assert.equal(calls[0]!.headers.get("authorization"), "Bearer abacus-form-test-secret");
      assert.equal(JSON.stringify(body).includes("form-test-secret-key"), false);
      assert.equal(JSON.stringify(body).includes("abacus-form-test-secret"), false);

      const saved = await fetch(`${baseUrl}/api/thermomix/settings`);
      const savedBody = (await saved.json()) as { aiProvider: string; aiModel: string };
      assert.equal(savedBody.aiProvider, "openai");

      for (const bad of [
        { aiProvider: "bogus", aiModel: "x" },
        { aiProvider: "openai", aiModel: "" },
        { aiProvider: "abacus", aiModel: "route-llm" },
        { aiProvider: "openai-compatible", aiModel: "x", aiBaseUrl: "" },
        { aiProvider: "openai", aiModel: "x", aiBaseUrl: "not a url" },
        { aiProvider: "openai", aiModel: "x", apiKey: "leak-me-secret" },
        "not-an-object",
      ]) {
        const badRes = await fetch(`${baseUrl}/api/thermomix/ai/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bad),
        });
        assert.equal(badRes.status, 400, JSON.stringify(bad));
        const text = await badRes.text();
        assert.equal(text.includes("leak-me-secret"), false);
      }
      assert.equal(calls.length, 1);
    });
  });

  it("refuses conversion when the feature is off or no AI key is saved", async () => {
    await withThermomixServer({}, async ({ baseUrl }) => {
      const off = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: recipePayload }),
      });
      assert.equal(off.status, 400);
      assert.match(((await off.json()) as { error: string }).error, /turned off/);

      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true }),
      });
      const noKey = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: recipePayload }),
      });
      assert.equal(noKey.status, 400);
      assert.match(((await noKey.json()) as { error: string }).error, /No AI API key/);
    });
  });

  it("converts an inline recipe and a saved recipeId with the locked model and library settings", async () => {
    const responses = [
      completion(JSON.stringify({ steps: aiSteps })),
      completion(JSON.stringify({ steps: aiSteps })),
      completion(JSON.stringify({ steps: aiSteps })),
    ];
    const { fetchImpl, calls } = captureFetch(() => responses.shift() ?? completion("{}"));
    await withThermomixServer({ fetchImpl }, async ({ baseUrl, store }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, aiProvider: "openai", aiModel: "gpt-4o-mini" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "route-test-key-1234" }),
      });

      const converted = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: recipePayload }),
      });
      assert.equal(converted.status, 200);
      const draft = (await converted.json()) as {
        model: string;
        aiProvider: string;
        aiModel: string;
        promptVersion: string;
        profileVersion: string;
        libraryVersion: string;
        steps: Array<{
          techniqueId: string;
          timeSec?: number;
          temperature?: number;
          speed?: string;
          flags: unknown[];
        }>;
        flags: unknown[];
      };
      assert.equal(draft.model, "TM7");
      assert.equal(draft.aiProvider, "openai");
      assert.equal(draft.aiModel, "gpt-4o-mini");
      assert.equal(draft.promptVersion.length > 0, true);
      assert.equal(draft.profileVersion, "2026-12-21.1");
      assert.equal(draft.libraryVersion, "2026-12-26.1");
      assert.equal(draft.steps[0]!.timeSec, 5);
      assert.equal(draft.steps[0]!.speed, "5");
      assert.equal(draft.steps[1]!.timeSec, 120);
      assert.equal(draft.steps[1]!.temperature, 60);
      assert.equal(calls[0]!.body.model, "gpt-4o-mini");
      assert.equal(calls[0]!.body.temperature, 0);
      assert.ok(calls[0]!.body.response_format);

      const modelOverride = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: recipePayload, model: "TM6" }),
      });
      assert.equal(modelOverride.status, 200);
      assert.equal(((await modelOverride.json()) as { model: string }).model, "TM6");

      const savedRecipe = store.create({
        title: "[QA-TEMP] Stored soup",
        servings: 2,
        ingredients: recipePayload.ingredients,
        steps: recipePayload.steps,
      });
      const byId = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipeId: savedRecipe.id, model: "TM31" }),
      });
      assert.equal(byId.status, 200);
      const byIdJson = (await byId.json()) as {
        model: string;
        steps: Array<{ techniqueId: string; temperature?: number; speed?: string }>;
      };
      assert.equal(byIdJson.model, "TM31");
      assert.equal(byIdJson.steps[0]!.techniqueId, "chop_coarse");
      assert.equal(byIdJson.steps[0]!.speed, "5");

      const missing = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipeId: "does-not-exist" }),
      });
      assert.equal(missing.status, 404);
      assert.match(((await missing.json()) as { error: string }).error, /Recipe not found/);

      const badModel = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: recipePayload, model: "TM99" }),
      });
      assert.equal(badModel.status, 400);

      const noRecipe = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(noRecipe.status, 400);

      const emptySteps = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: { ...recipePayload, steps: [] } }),
      });
      assert.equal(emptySteps.status, 400);
    });
  });

  it("returns readable errors for repeated invalid JSON and scrubs provider errors", async () => {
    const { fetchImpl: invalidFetch, calls: invalidCalls } = (() => {
      const queue = [completion("still not json"), completion("still not json")];
      return captureFetch(() => queue.shift() ?? completion("{}"));
    })();
    await withThermomixServer({ fetchImpl: invalidFetch }, async ({ baseUrl }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, aiProvider: "openai", aiModel: "gpt-4o-mini" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: "conversion-secret-1234" }),
      });
      const res = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: recipePayload }),
      });
      assert.equal(res.status, 502);
      assert.match(((await res.json()) as { error: string }).error, /after two attempts/);
      assert.equal(invalidCalls.length, 2);
    });

    const secret = "conversion-secret-1234";
    const { fetchImpl: errorFetch } = captureFetch(() =>
      jsonResponse({ error: { message: `Invalid key ${secret}` } }, 401)
    );
    await withThermomixServer({ fetchImpl: errorFetch }, async ({ baseUrl }) => {
      await fetch(`${baseUrl}/api/thermomix/settings`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: true, aiProvider: "openai", aiModel: "gpt-4o-mini" }),
      });
      await fetch(`${baseUrl}/api/thermomix/secrets/ai-key`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ value: secret }),
      });
      const res = await fetch(`${baseUrl}/api/thermomix/convert`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ recipe: recipePayload }),
      });
      assert.equal(res.status, 502);
      const body = (await res.json()) as { error: string };
      assert.equal(JSON.stringify(body).includes(secret), false);
      assert.match(body.error, /\[redacted\]/);
    });
  });
});
