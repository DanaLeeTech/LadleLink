import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ThermomixSettings, ThermomixSettingsResponse } from "@ladlelink/types";
import {
  DEFAULT_THERMOMIX_SETTINGS,
  THERMOMIX_DEFAULT_MODELS,
  defaultThermomixAccessories,
} from "@ladlelink/types";
import {
  aiTestLabel,
  aiTestResultText,
  fetchThermomixSettings,
  providerKeyStatusText,
  removeThermomixSecret,
  saveThermomixSecret,
  saveThermomixSettings,
  savedProviderKeysSummary,
  switchThermomixProvider,
  testThermomixAi,
  testThermomixReviewerAi,
} from "./thermomix-settings";

const store = new Map<string, string>();
const g = globalThis as typeof globalThis & {
  localStorage?: Storage;
};

function stubLocalStorage() {
  if (!g.localStorage) {
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
  }
}

const settings: ThermomixSettingsResponse = {
  enabled: true,
  defaultModel: "TM6",
  aiProvider: "abacus",
  aiModel: "gpt-4o-mini",
  aiBaseUrl: "https://routellm.abacus.ai/v1",
  cookidooEnabled: false,
  cookidooCountry: "au",
  cookidooLanguage: "en-AU",
  cookidooEmail: "",
  reviewer: {
    enabled: false,
    provider: "openrouter",
    model: "openai/gpt-4o-mini",
    baseUrl: "",
  },
  accessories: defaultThermomixAccessories("TM6"),
  providerModels: {
    openrouter: { converter: "openrouter/converter", reviewer: "openrouter/reviewer" },
    abacus: { converter: "gpt-4o-mini", reviewer: "gpt-4o-mini" },
  },
  aiApiKey: { saved: true, last4: "5678" },
  cookidooPassword: { saved: false },
  aiProviderKeys: { abacus: { saved: true, last4: "5678" } },
};

describe("thermomix-settings client", () => {
  it("restores a provider's saved converter and reviewer models when switching back", () => {
    const start: ThermomixSettings = {
      ...settings,
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      reviewer: { ...settings.reviewer, enabled: true, provider: "openai", model: "gpt-4o-mini" },
      providerModels: {
        openai: { converter: "gpt-4o-mini", reviewer: "gpt-4o" },
        openrouter: {
          converter: "openrouter/custom-converter",
          reviewer: "openrouter/custom-reviewer",
        },
      },
    };
    const switched = switchThermomixProvider(start, "openrouter");
    assert.equal(switched.aiProvider, "openrouter");
    assert.equal(switched.aiModel, "openrouter/custom-converter");
    assert.equal(switched.reviewer.model, "openrouter/custom-reviewer");
    assert.equal(switched.reviewer.provider, "openrouter");
  });

  it("falls back to provider defaults only when nothing is saved for it", () => {
    const start: ThermomixSettings = {
      ...DEFAULT_THERMOMIX_SETTINGS,
      providerModels: {
        openai: { converter: "gpt-4o-mini", reviewer: "gpt-4o" },
      },
    };
    const switched = switchThermomixProvider(start, "gemini");
    assert.equal(switched.aiModel, THERMOMIX_DEFAULT_MODELS.gemini);
    assert.equal(switched.reviewer.model, THERMOMIX_DEFAULT_MODELS.gemini);
    const withNoMap = switchThermomixProvider(
      { ...DEFAULT_THERMOMIX_SETTINGS, providerModels: undefined },
      "anthropic"
    );
    assert.equal(withNoMap.aiModel, THERMOMIX_DEFAULT_MODELS.anthropic);
    assert.equal(withNoMap.reviewer.model, THERMOMIX_DEFAULT_MODELS.anthropic);
  });

  it("leaves every provider's saved models untouched when switching without saving", () => {
    const saved = {
      openai: { converter: "gpt-4o-mini", reviewer: "gpt-4o" },
      openrouter: { converter: "openrouter/custom", reviewer: "openrouter/reviewer" },
    };
    const start: ThermomixSettings = {
      ...settings,
      aiProvider: "openai",
      aiModel: "gpt-4o-mini",
      providerModels: saved,
    };
    const away = switchThermomixProvider(start, "gemini");
    const back = switchThermomixProvider(away, "openai");
    assert.equal(back.aiModel, "gpt-4o-mini");
    assert.equal(back.reviewer.model, "gpt-4o");
    assert.deepEqual(away.providerModels, saved);
    assert.deepEqual(back.providerModels, saved);
    assert.deepEqual(start.providerModels, saved);
  });

  it("orders the AI card as provider, key entry, Base URL, then the rest", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../components/ThermomixSettingsSection.tsx"), "utf8");
    const cardStart = source.indexOf('className="tm-settings-card tm-ai-card"');
    assert.ok(cardStart >= 0);
    const card = source.slice(cardStart);
    const order = [
      'id="thermomix-provider"',
      "savedProviderKeysSummary(aiKeys)",
      "<ProviderKeyControls",
      'status("aikey")',
      'id="thermomix-base-url"',
      "tm-model-finder",
      'id="thermomix-ai-model"',
      "thermomix-reviewer-enabled",
    ];
    const positions = order.map((needle) => card.indexOf(needle));
    assert.ok(
      positions.every((position) => position >= 0),
      JSON.stringify(positions)
    );
    assert.deepEqual(
      [...positions].sort((a, b) => a - b),
      positions
    );
    const beforeFinder = card.slice(0, card.indexOf("tm-model-finder"));
    assert.doesNotMatch(beforeFinder, /href=\{THERMOMIX_PROVIDER_KEY_URLS/);

    const controls = source.slice(
      source.indexOf("function ProviderKeyControls"),
      source.indexOf("function updateProviderKeyState")
    );
    const inputAt = controls.indexOf("id={`${idPrefix}-input`}");
    const keyLinkAt = controls.indexOf("Get a key");
    const submitAt = controls.indexOf('type="submit"');
    const removeAt = controls.indexOf("Remove key");
    assert.ok(inputAt >= 0 && keyLinkAt > inputAt && submitAt > keyLinkAt);
    assert.ok(removeAt > submitAt);
    assert.match(controls.slice(0, keyLinkAt), /className="hint tm-provider-key"/);
  });

  it("loads masked settings with the auth token", async () => {
    stubLocalStorage();
    store.clear();
    store.set("ladlelink-auth-token", "abc123");
    const realFetch = globalThis.fetch;
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seenUrl = String(input);
      seenInit = init;
      return new Response(JSON.stringify(settings), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(await fetchThermomixSettings(), settings);
      assert.equal(seenUrl, "/api/thermomix/settings");
      assert.equal(seenInit?.method, undefined);
      const headers = seenInit?.headers as Headers;
      assert.equal(headers.get("Authorization"), "Bearer abc123");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("saves non-secret settings with PUT and surfaces server 400 errors", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    const update: ThermomixSettings = {
      enabled: true,
      defaultModel: "TM7",
      aiProvider: "openrouter",
      aiModel: "openai/gpt-4o-mini",
      aiBaseUrl: "",
      cookidooEnabled: true,
      cookidooCountry: "au",
      cookidooLanguage: "en-AU",
      cookidooEmail: "cook@example.com",
      reviewer: {
        enabled: true,
        provider: "anthropic",
        model: "claude-3-5-haiku-latest",
        baseUrl: "",
      },
      accessories: defaultThermomixAccessories("TM7"),
    };
    let seenBody = "";
    let seenMethod = "";
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      seenMethod = init?.method ?? "";
      seenBody = typeof init?.body === "string" ? init.body : "";
      return new Response(JSON.stringify(settings), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(await saveThermomixSettings(update), settings);
      assert.equal(seenMethod, "PUT");
      assert.equal(seenBody, JSON.stringify(update));
    } finally {
      globalThis.fetch = realFetch;
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: "AI model is required." }), {
        status: 400,
        statusText: "Bad Request",
      })) as typeof fetch;
    try {
      await assert.rejects(saveThermomixSettings(update), /AI model is required/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("saves and removes secrets with write-only bodies and masked responses", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    const seen: Array<{ url: string; method: string; body: string }> = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      seen.push({
        url: String(input),
        method: init?.method ?? "",
        body: typeof init?.body === "string" ? init.body : "",
      });
      if (init?.method === "DELETE") {
        return new Response(JSON.stringify({ saved: false }), { status: 200 });
      }
      return new Response(JSON.stringify({ saved: true, last4: "abcd" }), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(await saveThermomixSecret("ai-key", "sk-test-abcd"), {
        saved: true,
        last4: "abcd",
      });
      assert.equal(seen[0]!.url, "/api/thermomix/secrets/ai-key");
      assert.equal(seen[0]!.method, "PUT");
      assert.deepEqual(JSON.parse(seen[0]!.body), { value: "sk-test-abcd" });
      assert.deepEqual(await removeThermomixSecret("ai-key"), { saved: false });
      assert.equal(seen[1]!.url, "/api/thermomix/secrets/ai-key");
      assert.equal(seen[1]!.method, "DELETE");
      assert.deepEqual(await saveThermomixSecret("cookidoo-password", "secret-pass"), {
        saved: true,
        last4: "abcd",
      });
      assert.equal(seen[2]!.url, "/api/thermomix/secrets/cookidoo-password");
      assert.deepEqual(await saveThermomixSecret("ai-key", "provider-secret", "openai"), {
        saved: true,
        last4: "abcd",
      });
      assert.equal(seen[3]!.url, "/api/thermomix/secrets/ai-key/openai");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("describes per-provider key status and saved-provider summaries", () => {
    assert.equal(providerKeyStatusText("openai", undefined), "No key saved for OpenAI");
    assert.equal(providerKeyStatusText("openai", { saved: false }), "No key saved for OpenAI");
    assert.equal(
      providerKeyStatusText("abacus", { saved: true, last4: "1234" }),
      "Key saved ••••1234"
    );
    assert.equal(providerKeyStatusText("openai", { saved: true }), "Key saved");
    assert.equal(
      savedProviderKeysSummary({
        abacus: { saved: true, last4: "1234" },
        openai: { saved: true, last4: "5678" },
      }),
      "Keys saved for: OpenAI, Abacus.AI"
    );
    assert.equal(savedProviderKeysSummary({}), "Keys saved for: none");
  });

  it("calls the AI test route and labels success and failure codes inline", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    const result = {
      ok: true,
      code: "ok",
      message: "Connected — openai/gpt-4o-mini replied",
      provider: "openai",
      model: "gpt-4o-mini",
    };
    globalThis.fetch = (async () =>
      new Response(JSON.stringify(result), { status: 200 })) as typeof fetch;
    try {
      assert.deepEqual(await testThermomixAi(), result);
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(aiTestLabel(result), "Connected — openai/gpt-4o-mini replied");
    assert.equal(
      aiTestLabel({
        ok: false,
        code: "no_key",
        message: "No key saved",
        provider: "openai",
        model: "gpt-4o-mini",
      }),
      "No key saved"
    );
    assert.equal(
      aiTestLabel({
        ok: false,
        code: "key_rejected",
        message: "Key rejected (401)",
        provider: "openai",
        model: "gpt-4o-mini",
      }),
      "Key rejected (401)"
    );
    assert.equal(
      aiTestLabel({
        ok: false,
        code: "model_not_found",
        message: "Model not found",
        provider: "openai",
        model: "bad-model",
      }),
      "Model not found"
    );
    assert.equal(
      aiTestLabel({
        ok: false,
        code: "network_timeout",
        message: "Network/timeout",
        provider: "openai",
        model: "gpt-4o-mini",
      }),
      "Network/timeout"
    );
    assert.equal(
      aiTestLabel({
        ok: false,
        code: "provider_error",
        message: "Provider error",
        provider: "openai",
        model: "gpt-4o-mini",
      }),
      "Provider error"
    );
  });

  it("rejects malformed AI test responses instead of showing them", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ok: true, message: "AI connection works." }), {
        status: 200,
      })) as typeof fetch;
    try {
      await assert.rejects(testThermomixAi(), /could not be read/);
      await assert.rejects(testThermomixReviewerAi(), /could not be read/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("calls the reviewer test route with its own inline result shape", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    const result = {
      ok: false,
      code: "no_key",
      message: "No key saved",
      provider: "anthropic",
      model: "claude-test",
    };
    let seenUrl = "";
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      seenUrl = String(input);
      return new Response(JSON.stringify(result), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(await testThermomixReviewerAi(), result);
      assert.equal(seenUrl, "/api/thermomix/reviewer/test");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  it("sends form overrides in AI test bodies and labels failures with the tested provider/model", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    const seen: Array<{ url: string; body: string; contentType: string | null }> = [];
    const result = {
      ok: true,
      code: "ok",
      message: "Connected — abacus/gpt-4o-mini replied",
      provider: "abacus",
      model: "gpt-4o-mini",
    };
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = init?.headers as Headers;
      seen.push({
        url: String(input),
        body: typeof init?.body === "string" ? init.body : "",
        contentType: headers.get("Content-Type"),
      });
      return new Response(JSON.stringify(result), { status: 200 });
    }) as typeof fetch;
    try {
      assert.deepEqual(
        await testThermomixAi({
          aiProvider: "abacus",
          aiModel: "gpt-4o-mini",
          aiBaseUrl: "",
        }),
        result
      );
      assert.equal(seen[0]!.url, "/api/thermomix/ai/test");
      assert.equal(seen[0]!.contentType, "application/json");
      assert.deepEqual(JSON.parse(seen[0]!.body), {
        aiProvider: "abacus",
        aiModel: "gpt-4o-mini",
        aiBaseUrl: "",
      });

      assert.deepEqual(
        await testThermomixReviewerAi({
          enabled: true,
          provider: "abacus",
          model: "gpt-4o-mini",
          baseUrl: "",
        }),
        result
      );
      assert.equal(seen[1]!.url, "/api/thermomix/reviewer/test");
      assert.equal(seen[1]!.contentType, "application/json");
      assert.deepEqual(JSON.parse(seen[1]!.body), {
        reviewer: {
          provider: "abacus",
          model: "gpt-4o-mini",
          baseUrl: "",
        },
      });
    } finally {
      globalThis.fetch = realFetch;
    }

    assert.equal(
      aiTestResultText({
        ok: false,
        code: "key_rejected",
        message: "Key rejected (401)",
        provider: "abacus",
        model: "gpt-4o-mini",
      }),
      "Key rejected (401) — abacus/gpt-4o-mini"
    );
    assert.equal(
      aiTestResultText({
        ok: false,
        code: "no_key",
        message: "No key saved",
        provider: "openrouter",
        model: "openai/gpt-4o-mini",
      }),
      "No key saved — openrouter/openai/gpt-4o-mini (save the key first)"
    );
  });

  it("has no separate reviewer key controls and sends no key field in reviewer tests", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../components/ThermomixSettingsSection.tsx"), "utf8");
    for (const removed of [
      "Reviewer key",
      "Use its own key",
      "Use the main provider",
      "thermomix-reviewer-ai-key",
      "onSaveReviewerAiKey",
      "reviewer-api-key",
      "reviewerProviderKeys",
      "reviewerApiKey",
    ]) {
      assert.equal(source.includes(removed), false, removed);
    }
    assert.match(source, /The reviewer uses the same saved AI key/);
  });

  it("rejects malformed responses instead of showing them", async () => {
    stubLocalStorage();
    store.clear();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ ...settings, defaultModel: "TM9" }), {
        status: 200,
      })) as typeof fetch;
    try {
      await assert.rejects(fetchThermomixSettings(), /could not be read/);
    } finally {
      globalThis.fetch = realFetch;
    }

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ enabled: true }), {
        status: 200,
      })) as typeof fetch;
    try {
      await assert.rejects(fetchThermomixSettings(), /could not be read/);
    } finally {
      globalThis.fetch = realFetch;
    }
  });
});
