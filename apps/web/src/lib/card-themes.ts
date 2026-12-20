import type { RecipeCardTheme } from "@ladlelink/types";
import { validateCardThemes } from "@ladlelink/types";
import { readToken } from "../auth-context";

async function themeRequest(path: string, options: RequestInit = {}): Promise<RecipeCardTheme[]> {
  const headers = new Headers(options.headers);
  if (options.body) headers.set("Content-Type", "application/json");
  const token = readToken();
  if (token) headers.set("Authorization", `Bearer ${token}`);
  const res = await fetch(path, { ...options, headers });
  if (!res.ok) {
    let message = res.statusText;
    try {
      const data = (await res.json()) as { error?: unknown };
      if (typeof data?.error === "string" && data.error) message = data.error;
    } catch {
      // Keep the HTTP status text when the error body is not JSON.
    }
    throw new Error(message || "Request failed");
  }
  const parsed = validateCardThemes(await res.json());
  if (!parsed.ok) throw new Error("The saved theme list could not be read.");
  return parsed.themes;
}

export function fetchCardThemes(): Promise<RecipeCardTheme[]> {
  return themeRequest("/api/settings/card-themes");
}

export function saveCardThemes(themes: RecipeCardTheme[]): Promise<RecipeCardTheme[]> {
  return themeRequest("/api/settings/card-themes", {
    method: "PUT",
    body: JSON.stringify(themes),
  });
}
