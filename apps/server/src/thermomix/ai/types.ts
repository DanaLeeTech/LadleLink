import type { ThermomixProvider } from "@ladlelink/types";
import {
  THERMOMIX_ABACUS_BASE_URL,
  THERMOMIX_ABACUS_ROUTER_MODELS,
  type ThermomixAiTestCode,
} from "@ladlelink/types";
import { scrubThermomixSecrets } from "../settings.js";

export type AiFailureCode = Exclude<ThermomixAiTestCode, "ok" | "no_key">;

/** Error with a classified failure code so the connection test can report a specific reason. */
export class AiCallError extends Error {
  readonly code: AiFailureCode;
  readonly status?: number;

  constructor(message: string, code: AiFailureCode, status?: number) {
    super(message);
    this.name = "AiCallError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

export function classifyProviderFailure(status: number, detail: string): AiFailureCode {
  if (status === 401 || status === 403) return "key_rejected";
  if (
    status === 404 ||
    /(?:model[^\n]{0,80}(?:not found|does not exist|doesn't exist|not exist|unknown|invalid|not available|not supported)|(?:unknown|invalid|no such|unsupported)\s+(?:model|deployment)|model_not_found)/i.test(
      detail
    )
  ) {
    return "model_not_found";
  }
  return "provider_error";
}

export type AiFetch = typeof fetch;

export interface AiCallOptions {
  fetchImpl?: AiFetch;
  fallbackState?: Set<string>;
  timeoutMs?: number;
}

export interface AiRequest {
  provider: ThermomixProvider;
  apiKey: string;
  model: string;
  baseUrl?: string;
  system: string;
  user: string;
  schema?: Record<string, unknown>;
  schemaName?: string;
  maxTokens?: number;
  temperature?: number;
}

export const AI_REQUEST_TIMEOUT_MS = 60_000;

const PROVIDER_BASE_URLS: Record<Exclude<ThermomixProvider, "anthropic" | "abacus">, string> = {
  openai: "https://api.openai.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  "openai-compatible": "",
};

export function resolveOpenAiBaseUrl(provider: ThermomixProvider, baseUrl?: string): string {
  const trimmed = (baseUrl ?? "").trim().replace(/\/+$/, "");
  if (provider === "abacus") return trimmed || THERMOMIX_ABACUS_BASE_URL;
  if (provider === "openai-compatible") {
    if (!trimmed) throw new Error("Base URL is required for OpenAI-compatible.");
    return trimmed;
  }
  return (PROVIDER_BASE_URLS as Record<string, string>)[provider] || PROVIDER_BASE_URLS.openai;
}

export function assertExplicitModel(provider: ThermomixProvider, model: string): void {
  const trimmed = (model ?? "").trim();
  if (!trimmed) throw new Error("AI model is required.");
  if (
    provider === "abacus" &&
    (THERMOMIX_ABACUS_ROUTER_MODELS as readonly string[]).includes(trimmed.toLowerCase())
  ) {
    throw new Error(
      "Abacus.AI needs a pinned model; route-llm, route-llm-code and route-llm-code-low cannot be used."
    );
  }
}

export function jsonPromptInstruction(schema: Record<string, unknown>): string {
  return `Return only JSON matching this JSON Schema, with no prose or Markdown fences:\n${JSON.stringify(schema)}`;
}

export async function fetchWithTimeout(
  fetchImpl: AiFetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
  apiKey: string
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (controller.signal.aborted) {
      throw new AiCallError("The AI provider took too long to respond.", "network_timeout");
    }
    const message = err instanceof Error ? err.message : "network error";
    throw new AiCallError(
      `Could not reach the AI provider: ${scrubThermomixSecrets(message, [apiKey])}`,
      "network_timeout"
    );
  } finally {
    clearTimeout(timer);
  }
}

export async function readProviderError(res: Response, apiKey: string): Promise<string> {
  let detail = "";
  try {
    detail = await res.text();
  } catch {
    detail = "";
  }
  let message = detail.slice(0, 300);
  try {
    const data = JSON.parse(detail) as {
      error?: { message?: unknown } | unknown;
      message?: unknown;
    };
    if (data && typeof data === "object") {
      const nested = data.error;
      if (nested && typeof nested === "object" && "message" in nested) {
        const nestedMessage = (nested as { message?: unknown }).message;
        if (typeof nestedMessage === "string") message = nestedMessage;
      } else if (typeof nested === "string") {
        message = nested;
      } else if (typeof data.message === "string") {
        message = data.message;
      }
    }
  } catch {
    // Keep the plain-text slice when the error body is not JSON.
  }
  return scrubThermomixSecrets(message, [apiKey]);
}
