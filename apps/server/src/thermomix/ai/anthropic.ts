import type { AiCallOptions, AiRequest } from "./types.js";
import {
  AI_REQUEST_TIMEOUT_MS,
  AiCallError,
  assertExplicitModel,
  classifyProviderFailure,
  fetchWithTimeout,
  jsonPromptInstruction,
  readProviderError,
} from "./types.js";

const ANTHROPIC_ENDPOINT = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";

export async function callAnthropic(
  request: AiRequest,
  options: AiCallOptions = {}
): Promise<string> {
  assertExplicitModel(request.provider, request.model);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? AI_REQUEST_TIMEOUT_MS;

  let system = request.system;
  if (request.schema) {
    const instruction = jsonPromptInstruction(request.schema);
    system = system ? `${system}\n\n${instruction}` : instruction;
  }
  const body: Record<string, unknown> = {
    model: request.model,
    max_tokens: request.maxTokens ?? 4096,
    temperature: request.temperature ?? 0,
    messages: [{ role: "user", content: request.user }],
  };
  if (system) body.system = system;

  const res = await fetchWithTimeout(
    fetchImpl,
    ANTHROPIC_ENDPOINT,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": request.apiKey,
        "anthropic-version": ANTHROPIC_VERSION,
      },
      body: JSON.stringify(body),
    },
    timeoutMs,
    request.apiKey
  );
  if (!res.ok) {
    const detail = await readProviderError(res, request.apiKey);
    const suffix = detail ? `: ${detail}` : "";
    throw new AiCallError(
      `AI provider error (HTTP ${res.status})${suffix}`,
      classifyProviderFailure(res.status, detail),
      res.status
    );
  }
  const data = (await res.json().catch(() => null)) as { content?: unknown };
  if (data && Array.isArray(data.content)) {
    const text = data.content
      .filter((block): block is { type?: string; text?: unknown } =>
        Boolean(block && typeof block === "object")
      )
      .filter((block) => block.type === "text")
      .map((block) => (typeof block.text === "string" ? block.text : ""))
      .join("");
    if (text) return text;
  }
  throw new Error("The AI provider returned an empty response.");
}
