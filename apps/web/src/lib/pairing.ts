export interface PairingConfig {
  baseUrl: string;
  authToken: string;
}

export type PairingParseResult = { ok: true; config: PairingConfig } | { ok: false; error: string };

export const PAIRING_QR_ERROR = "That QR code isn't a LadleLink pairing code.";
export const PAIRING_QR_DAMAGED = "That QR code is damaged. Scan it again or type the address.";
export const PAIRING_BAD_URL = "The server address must start with http:// or https://.";

/** Keep the address a server actually uses, without a trailing slash. */
export function normaliseServerUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    if ((url.protocol !== "http:" && url.protocol !== "https:") || !url.hostname) return null;
    return trimmed.replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function buildPairingPayload(baseUrl: string, authToken = ""): string {
  const payload: { ladlelink: 1; url: string; token?: string } = {
    ladlelink: 1,
    url: baseUrl.trim().replace(/\/+$/, ""),
  };
  if (authToken) payload.token = authToken;
  return JSON.stringify(payload);
}

/** Accept only a LadleLink pairing payload; unknown fields are ignored, never stored. */
export function parsePairingPayload(raw: string): PairingParseResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {
      ok: false,
      error: raw.trim().startsWith("{") ? PAIRING_QR_DAMAGED : PAIRING_QR_ERROR,
    };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: PAIRING_QR_ERROR };
  }
  const record = parsed as Record<string, unknown>;
  if (record.ladlelink !== 1) return { ok: false, error: PAIRING_QR_ERROR };
  if (typeof record.url !== "string") return { ok: false, error: PAIRING_BAD_URL };
  const baseUrl = normaliseServerUrl(record.url);
  if (!baseUrl) return { ok: false, error: PAIRING_BAD_URL };
  const authToken =
    typeof record.token === "string" && record.token.trim() ? record.token.trim() : "";
  return { ok: true, config: { baseUrl, authToken } };
}

export function isLoopbackAddress(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]";
  } catch {
    return false;
  }
}
