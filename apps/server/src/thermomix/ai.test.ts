import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ThermomixSettings } from "@ladlelink/types";
import { DEFAULT_THERMOMIX_SETTINGS } from "@ladlelink/types";
import { callAi, callAnthropic, callOpenAiCompatible, testAiConnection } from "./ai/index.js";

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

function captureFetch(handler: (call: CapturedCall) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: CapturedCall[];
} {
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

const completion = (content: string) => jsonResponse({ choices: [{ message: { content } }] });

describe("Thermomix AI adapters", () => {
  it("sends Abacus.AI the preset base URL, Bearer key, explicit model and strict schema", async () => {
    const { fetchImpl, calls } = captureFetch(() => completion('{"steps":[]}'));
    const schema = { type: "object", properties: { steps: { type: "array" } } };
    const text = await callOpenAiCompatible(
      {
        provider: "abacus",
        apiKey: "abacus-secret-1234",
        model: "gpt-4o-mini",
        baseUrl: "",
        system: "System rules",
        user: "Recipe text",
        schema,
        schemaName: "thermomix_conversion",
      },
      { fetchImpl, timeoutMs: 1000 }
    );
    assert.equal(text, '{"steps":[]}');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://routellm.abacus.ai/v1/chat/completions");
    assert.equal(calls[0]!.headers.get("authorization"), "Bearer abacus-secret-1234");
    assert.equal(calls[0]!.body.model, "gpt-4o-mini");
    assert.equal(calls[0]!.body.temperature, 0);
    assert.deepEqual(calls[0]!.body.response_format, {
      type: "json_schema",
      json_schema: { name: "thermomix_conversion", strict: true, schema },
    });
    const messages = calls[0]!.body.messages as Array<{ role: string; content: string }>;
    assert.deepEqual(messages[0], { role: "system", content: "System rules" });
    assert.deepEqual(messages[1], { role: "user", content: "Recipe text" });
  });

  it("keeps an editable enterprise Abacus.AI base URL", async () => {
    const { fetchImpl, calls } = captureFetch(() => completion("ok"));
    await callOpenAiCompatible(
      {
        provider: "abacus",
        apiKey: "key",
        model: "gpt-4o-mini",
        baseUrl: "https://ws.example.abacus.ai/v1/",
        system: "",
        user: "Hi",
      },
      { fetchImpl, timeoutMs: 1000 }
    );
    assert.equal(calls[0]!.url, "https://ws.example.abacus.ai/v1/chat/completions");
  });

  it("never sends Abacus.AI route-llm auto-router models", async () => {
    const { fetchImpl, calls } = captureFetch(() => completion("{}"));
    for (const model of ["route-llm", "route-llm-code", "route-llm-code-low", "ROUTE-LLM"]) {
      await assert.rejects(
        callAi(
          {
            provider: "abacus",
            apiKey: "key",
            model,
            baseUrl: "",
            system: "",
            user: "Hi",
          },
          { fetchImpl }
        ),
        /pinned model/i
      );
    }
    assert.equal(calls.length, 0);
  });

  it("falls back to JSON in the prompt on a mocked response_format 400 and remembers it", async () => {
    const schema = {
      type: "object",
      properties: { ok: { type: "boolean" } },
      required: ["ok"],
    };
    const { fetchImpl, calls } = captureFetch((call) => {
      if (call.body.response_format) {
        return jsonResponse({ error: { message: "response_format is not supported" } }, 400);
      }
      return completion('{"ok":true}');
    });
    const fallbackState = new Set<string>();
    const request = {
      provider: "abacus" as const,
      apiKey: "key",
      model: "gpt-4o-mini",
      baseUrl: "",
      system: "System",
      user: "User",
      schema,
    };
    const text = await callOpenAiCompatible(request, { fetchImpl, fallbackState });
    assert.equal(text, '{"ok":true}');
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.body.response_format);
    assert.equal(calls[1]!.body.response_format, undefined);
    const messages = calls[1]!.body.messages as Array<{ role: string; content: string }>;
    assert.match(messages[0]!.content, /Return only JSON/i);
    assert.match(messages[0]!.content, /"required":\["ok"\]/);
    assert.match(messages[0]!.content, /System/);
    assert.match(messages[0]!.content, /"type":"object"/);
    assert.equal(fallbackState.size, 1);

    const beforeSecond = calls.length;
    await callOpenAiCompatible(request, { fetchImpl, fallbackState });
    assert.equal(calls.length, beforeSecond + 1);
    assert.equal(calls[calls.length - 1]!.body.response_format, undefined);

    const other = { ...request, model: "another-model" };
    const { fetchImpl: otherFetch, calls: otherCalls } = captureFetch(() =>
      completion('{"ok":true}')
    );
    await callOpenAiCompatible(other, { fetchImpl: otherFetch, fallbackState });
    assert.ok(otherCalls[0]!.body.response_format);
  });

  it("uses the Anthropic Messages adapter with JSON in the prompt", async () => {
    const { fetchImpl, calls } = captureFetch(() =>
      jsonResponse({ content: [{ type: "text", text: '{"steps":[]}' }] })
    );
    const text = await callAnthropic(
      {
        provider: "anthropic",
        apiKey: "anthropic-secret-key",
        model: "claude-3-5-haiku-latest",
        system: "System rules",
        user: "Recipe",
        schema: { type: "object", properties: { steps: { type: "array" } } },
        maxTokens: 123,
        temperature: 0,
      },
      { fetchImpl, timeoutMs: 1000 }
    );
    assert.equal(text, '{"steps":[]}');
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://api.anthropic.com/v1/messages");
    assert.equal(calls[0]!.headers.get("x-api-key"), "anthropic-secret-key");
    assert.equal(calls[0]!.headers.get("anthropic-version"), "2023-06-01");
    assert.equal(calls[0]!.body.model, "claude-3-5-haiku-latest");
    assert.equal(calls[0]!.body.temperature, 0);
    assert.equal(calls[0]!.body.max_tokens, 123);
    assert.match(String(calls[0]!.body.system), /Return only JSON/i);
    assert.match(String(calls[0]!.body.system), /"type":"object"/);
    assert.deepEqual(calls[0]!.body.messages, [{ role: "user", content: "Recipe" }]);
  });

  it("resolves OpenAI, OpenRouter and custom OpenAI-compatible base URLs", async () => {
    const cases: Array<[string, string, string]> = [
      ["openai", "", "https://api.openai.com/v1/chat/completions"],
      ["openrouter", "", "https://openrouter.ai/api/v1/chat/completions"],
      [
        "openai-compatible",
        "http://localhost:11434/v1",
        "http://localhost:11434/v1/chat/completions",
      ],
    ];
    for (const [provider, baseUrl, expected] of cases) {
      const { fetchImpl, calls } = captureFetch(() => completion("ok"));
      await callAi(
        {
          provider: provider as "openai" | "openrouter" | "openai-compatible",
          apiKey: "key",
          model: "gpt-4o-mini",
          baseUrl,
          system: "",
          user: "Hi",
        },
        { fetchImpl, timeoutMs: 1000 }
      );
      assert.equal(calls[0]!.url, expected);
    }
    await assert.rejects(
      callAi({
        provider: "openai-compatible",
        apiKey: "key",
        model: "m",
        baseUrl: "",
        system: "",
        user: "Hi",
      }),
      /Base URL is required/
    );
  });

  it("checks the saved key with a minimal request and classifies failures without the key", async () => {
    const settings: ThermomixSettings = {
      ...DEFAULT_THERMOMIX_SETTINGS,
      enabled: true,
      aiProvider: "abacus",
      aiModel: "gpt-4o-mini",
      aiBaseUrl: "",
    };
    const { fetchImpl, calls } = captureFetch(() => completion("OK"));
    const ok = await testAiConnection(settings, "abacus-secret-key", { fetchImpl });
    assert.deepEqual(ok, {
      ok: true,
      code: "ok",
      message: "Connected — abacus/gpt-4o-mini replied",
      provider: "abacus",
      model: "gpt-4o-mini",
    });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://routellm.abacus.ai/v1/chat/completions");
    assert.equal(calls[0]!.body.model, "gpt-4o-mini");
    assert.equal(calls[0]!.body.temperature, 0);
    assert.equal(calls[0]!.body.response_format, undefined);

    const noKey = await testAiConnection(settings, null, { fetchImpl });
    assert.deepEqual(noKey, {
      ok: false,
      code: "no_key",
      message: "No key saved",
      provider: "abacus",
      model: "gpt-4o-mini",
    });

    const secret = "sk-very-secret-123456";
    const { fetchImpl: errorFetch } = captureFetch(() =>
      jsonResponse({ error: { message: `Invalid API key: ${secret}` } }, 401)
    );
    const failed = await testAiConnection(settings, secret, { fetchImpl: errorFetch });
    assert.equal(failed.ok, false);
    assert.equal(failed.code, "key_rejected");
    assert.equal(failed.message, "Key rejected (401)");
    assert.equal(JSON.stringify(failed).includes(secret), false);
    await assert.rejects(
      callOpenAiCompatible(
        {
          provider: "openai",
          apiKey: secret,
          model: "gpt-4o-mini",
          system: "",
          user: "Hi",
        },
        { fetchImpl: errorFetch }
      ),
      (err: Error) => {
        assert.equal(err.message.includes(secret), false);
        assert.match(err.message, /HTTP 401/);
        return true;
      }
    );

    const { fetchImpl: notFoundFetch } = captureFetch(() =>
      jsonResponse({ error: { message: "The model `bad-model` does not exist" } }, 404)
    );
    const notFound = await testAiConnection({ ...settings, aiModel: "bad-model" }, "key", {
      fetchImpl: notFoundFetch,
    });
    assert.deepEqual(notFound, {
      ok: false,
      code: "model_not_found",
      message: "Model not found",
      provider: "abacus",
      model: "bad-model",
    });

    const { fetchImpl: badRequestFetch } = captureFetch(() =>
      jsonResponse({ error: { message: "The model `bad-model` does not exist" } }, 400)
    );
    const badModel = await testAiConnection({ ...settings, aiModel: "bad-model" }, "key", {
      fetchImpl: badRequestFetch,
    });
    assert.equal(badModel.code, "model_not_found");

    const hangingFetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("The operation was aborted.", "AbortError"));
        });
      })) as typeof fetch;
    const timedOut = await testAiConnection(settings, "key", {
      fetchImpl: hangingFetch,
      timeoutMs: 20,
    });
    assert.deepEqual(timedOut, {
      ok: false,
      code: "network_timeout",
      message: "Network/timeout",
      provider: "abacus",
      model: "gpt-4o-mini",
    });

    const { fetchImpl: networkFetch } = captureFetch(() => {
      throw new TypeError("fetch failed");
    });
    const network = await testAiConnection(settings, "key", { fetchImpl: networkFetch });
    assert.equal(network.code, "network_timeout");
    assert.equal(network.message, "Network/timeout");

    const { fetchImpl: serverErrorFetch } = captureFetch(() =>
      jsonResponse({ error: { message: "Internal error" } }, 500)
    );
    const providerError = await testAiConnection(settings, "key", {
      fetchImpl: serverErrorFetch,
    });
    assert.equal(providerError.ok, false);
    assert.equal(providerError.code, "provider_error");
    assert.equal(providerError.message, "Provider error");
  });
});
