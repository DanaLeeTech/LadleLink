import type { ThermomixAiTestResult, ThermomixSettings } from "@ladlelink/types";
import { callAnthropic } from "./anthropic.js";
import { callOpenAiCompatible } from "./openai.js";
import { AiCallError, type AiCallOptions, type AiRequest } from "./types.js";
import { scrubThermomixSecrets } from "../settings.js";

export { callAnthropic } from "./anthropic.js";
export { callOpenAiCompatible, jsonFallbackKey } from "./openai.js";
export { AiCallError, type AiCallOptions, type AiFetch, type AiRequest } from "./types.js";

export async function callAi(request: AiRequest, options: AiCallOptions = {}): Promise<string> {
  if (request.provider === "anthropic") return callAnthropic(request, options);
  return callOpenAiCompatible(request, options);
}

export async function testAiConnection(
  settings: ThermomixSettings,
  apiKey: string | null,
  options: AiCallOptions = {}
): Promise<ThermomixAiTestResult> {
  const provider = settings.aiProvider;
  const model = settings.aiModel;
  if (!apiKey) {
    return { ok: false, code: "no_key", message: "No key saved", provider, model };
  }
  try {
    await callAi(
      {
        provider,
        apiKey,
        model,
        baseUrl: settings.aiBaseUrl,
        system: "",
        user: "Reply with OK.",
        maxTokens: 512,
        temperature: 0,
      },
      options
    );
    return {
      ok: true,
      code: "ok",
      message: `Connected — ${provider}/${model} replied`,
      provider,
      model,
    };
  } catch (err) {
    const code: ThermomixAiTestResult["code"] =
      err instanceof AiCallError ? err.code : "provider_error";
    const status = err instanceof AiCallError ? err.status : undefined;
    let message = "Provider error";
    if (code === "key_rejected") message = status ? `Key rejected (${status})` : "Key rejected";
    else if (code === "model_not_found") message = "Model not found";
    else if (code === "network_timeout") message = "Network/timeout";
    return {
      ok: false,
      code,
      message: scrubThermomixSecrets(message, [apiKey]),
      provider,
      model,
    };
  }
}
