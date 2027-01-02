import type { AiCallOptions, AiRequest } from "./types.js";
import {
  AI_REQUEST_TIMEOUT_MS,
  AiCallError,
  assertExplicitModel,
  classifyProviderFailure,
  fetchWithTimeout,
  jsonPromptInstruction,
  readProviderError,
  resolveOpenAiBaseUrl,
} from "./types.js";

interface OpenAiAttemptResult {
  ok: boolean;
  status: number;
  text: string;
  detail: string;
}

// OpenAI reasoning models reject max_tokens, temperature and non-strict schema details.
const OPENAI_REASONING_MODEL = /^(?:o[134](?:-|$)|gpt-5|gpt-6)/i;

export function openAiRequestCompatibility(
  provider: AiRequest["provider"],
  model: string
): {
  tokenField: "max_tokens" | "max_completion_tokens";
  sendTemperature: boolean;
  supportsJsonSchema: boolean;
  strictSchema: boolean;
} {
  const reasoning = provider === "openai" && OPENAI_REASONING_MODEL.test(model.trim());
  return {
    tokenField: reasoning ? "max_completion_tokens" : "max_tokens",
    sendTemperature: !reasoning,
    supportsJsonSchema: provider !== "deepseek",
    strictSchema:
      provider === "openai" || provider === "abacus" || provider === "openai-compatible",
  };
}

function buildMessages(
  request: AiRequest,
  useSchema: boolean
): Array<{ role: string; content: string }> {
  let system = request.system;
  if (request.schema && !useSchema) {
    const instruction = jsonPromptInstruction(request.schema);
    system = system ? `${system}\n\n${instruction}` : instruction;
  }
  const messages: Array<{ role: string; content: string }> = [];
  if (system) messages.push({ role: "system", content: system });
  messages.push({ role: "user", content: request.user });
  return messages;
}

function extractOpenAiText(data: unknown): string {
  const choices = (data as { choices?: unknown })?.choices;
  if (!Array.isArray(choices) || !choices.length) {
    throw new Error("The AI provider returned an empty response.");
  }
  const message = (choices[0] as { message?: { content?: unknown } })?.message;
  const content = message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const text = content
      .map((part) =>
        part && typeof part === "object" && "text" in part
          ? String((part as { text: unknown }).text ?? "")
          : ""
      )
      .join("");
    if (text) return text;
  }
  throw new Error("The AI provider returned an empty response.");
}

export function jsonFallbackKey(
  provider: AiRequest["provider"],
  model: string,
  baseUrl?: string
): string {
  return `${provider}|${model}|${resolveOpenAiBaseUrl(provider, baseUrl)}`;
}

export async function callOpenAiCompatible(
  request: AiRequest,
  options: AiCallOptions = {}
): Promise<string> {
  assertExplicitModel(request.provider, request.model);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS;
  const baseUrl = resolveOpenAiBaseUrl(request.provider, request.baseUrl);
  const endpoint = `${baseUrl}/chat/completions`;
  const fallbackKey = jsonFallbackKey(request.provider, request.model, request.baseUrl);
  const fallbackState = options.fallbackState ?? new Set<string>();
  const hasSchema = Boolean(request.schema);
  const compat = openAiRequestCompatibility(request.provider, request.model);

  const attempt = async (useSchema: boolean): Promise<OpenAiAttemptResult> => {
    const body: Record<string, unknown> = {
      model: request.model,
      messages: buildMessages(request, useSchema),
    };
    if (compat.sendTemperature) body.temperature = request.temperature ?? 0;
    if (request.maxTokens !== undefined) body[compat.tokenField] = request.maxTokens;
    if (request.schema && useSchema) {
      body.response_format = {
        type: "json_schema",
        json_schema: {
          name: request.schemaName ?? "response",
          ...(compat.strictSchema ? { strict: true } : {}),
          schema: request.schema,
        },
      };
    }
    const res = await fetchWithTimeout(
      fetchImpl,
      endpoint,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${request.apiKey}`,
        },
        body: JSON.stringify(body),
      },
      timeoutMs,
      request.apiKey
    );
    if (!res.ok) {
      return {
        ok: false,
        status: res.status,
        text: "",
        detail: await readProviderError(res, request.apiKey),
      };
    }
    const data = (await res.json().catch(() => null)) as unknown;
    const usage = (
      data as { usage?: { prompt_tokens?: number; completion_tokens?: number } } | null
    )?.usage;
    if (usage && process.env.THERMOMIX_LOG_USAGE === "1") {
      console.info(
        `[thermomix-usage] model=${request.model} prompt_tokens=${usage.prompt_tokens ?? 0} completion_tokens=${usage.completion_tokens ?? 0}`
      );
    }
    const text = extractOpenAiText(data);
    return { ok: true, status: res.status, text, detail: "" };
  };

  let useSchema = hasSchema && compat.supportsJsonSchema && !fallbackState.has(fallbackKey);
  let result = await attempt(useSchema);
  if (!result.ok && hasSchema && useSchema && (result.status === 400 || result.status === 422)) {
    fallbackState.add(fallbackKey);
    useSchema = false;
    result = await attempt(false);
  }
  if (!result.ok) {
    const suffix = result.detail ? `: ${result.detail}` : "";
    throw new AiCallError(
      `AI provider error (HTTP ${result.status})${suffix}`,
      classifyProviderFailure(result.status, result.detail),
      result.status
    );
  }
  return result.text;
}
