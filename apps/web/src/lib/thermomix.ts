import type {
  ThermomixConversion,
  ThermomixConversionDraft,
  ThermomixCustomTechnique,
  ThermomixFlag,
  ThermomixModel,
  ThermomixOverride,
  ThermomixStepSetting,
  ThermomixTechniqueSetting,
} from "@ladlelink/types";
import { thermomixRequest } from "./thermomix-settings";

export interface ThermomixTimeFields {
  minutes: string;
  seconds: string;
}

/** Split whole seconds into minutes and seconds fields without losing precision. */
export function thermomixTimeFields(timeSec: number | undefined): ThermomixTimeFields {
  if (timeSec === undefined || !Number.isFinite(timeSec)) return { minutes: "", seconds: "" };
  const total = Math.max(0, Math.round(timeSec));
  return { minutes: String(Math.floor(total / 60)), seconds: String(total % 60) };
}

/** Join minutes and seconds fields back to whole seconds; blank fields mean no time. */
export function thermomixTimeSeconds(minutes: string, seconds: string): number | undefined {
  const minText = minutes.trim();
  const secText = seconds.trim();
  if (minText === "" && secText === "") return undefined;
  const min = minText === "" ? 0 : Number(minText);
  const sec = secText === "" ? 0 : Number(secText);
  if (!Number.isFinite(min) || !Number.isFinite(sec) || min < 0 || sec < 0) return undefined;
  return Math.round(min * 60 + sec);
}

export interface ThermomixProfilesPayload {
  profileVersion: string;
  libraryVersion: string;
  profiles: Record<
    string,
    {
      modes?: { value?: unknown };
      temperature?: { steps?: { value?: unknown; status?: string } };
    }
  >;
  techniques: Array<{
    id: string;
    label: string;
    models: ThermomixModel[];
    status: string;
  }>;
  techniqueSettings: Record<string, Partial<Record<ThermomixModel, ThermomixTechniqueSetting>>>;
  overrides: ThermomixOverride[];
  customTechniques: ThermomixCustomTechnique[];
}

export interface ThermomixConversionLookup {
  conversion: ThermomixConversion | null;
  outdated: boolean;
  message?: string;
  reasons?: string[];
}

function objectValue(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

export async function fetchThermomixProfiles(): Promise<ThermomixProfilesPayload> {
  const data = objectValue(
    await thermomixRequest<unknown>("/api/thermomix/profiles"),
    "Thermomix profiles could not be read."
  );
  if (
    typeof data.profileVersion !== "string" ||
    typeof data.libraryVersion !== "string" ||
    !data.profiles ||
    typeof data.profiles !== "object" ||
    !Array.isArray(data.techniques)
  ) {
    throw new Error("Thermomix profiles could not be read.");
  }
  return {
    profileVersion: data.profileVersion,
    libraryVersion: data.libraryVersion,
    profiles: data.profiles as ThermomixProfilesPayload["profiles"],
    techniques: data.techniques as ThermomixProfilesPayload["techniques"],
    techniqueSettings: (data.techniqueSettings ??
      {}) as ThermomixProfilesPayload["techniqueSettings"],
    overrides: Array.isArray(data.overrides) ? (data.overrides as ThermomixOverride[]) : [],
    customTechniques: Array.isArray(data.customTechniques)
      ? (data.customTechniques as ThermomixCustomTechnique[])
      : [],
  };
}

export async function fetchThermomixConversion(
  recipeId: string,
  model: ThermomixModel
): Promise<ThermomixConversionLookup> {
  const data = objectValue(
    await thermomixRequest<unknown>(
      `/api/thermomix/conversions/${encodeURIComponent(recipeId)}?model=${encodeURIComponent(model)}`
    ),
    "The saved Thermomix conversion could not be read."
  );
  if (typeof data.outdated !== "boolean") {
    throw new Error("The saved Thermomix conversion could not be read.");
  }
  return {
    conversion: (data.conversion ?? null) as ThermomixConversion | null,
    outdated: data.outdated,
    ...(typeof data.message === "string" ? { message: data.message } : {}),
    ...(Array.isArray(data.reasons) ? { reasons: data.reasons.map(String) } : {}),
  };
}

export async function convertForThermomix(input: {
  recipeId: string;
  model: ThermomixModel;
  force?: boolean;
}): Promise<ThermomixConversionDraft> {
  return thermomixRequest<ThermomixConversionDraft>("/api/thermomix/convert", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

/** Force a fresh AI conversion; the server only replaces the stored version on success. */
export async function regenerateThermomixVersion(input: {
  recipeId: string;
  model: ThermomixModel;
}): Promise<ThermomixConversionDraft> {
  return convertForThermomix({ ...input, force: true });
}

export async function saveThermomixConversion(
  recipeId: string,
  input: {
    model: ThermomixModel;
    steps: ThermomixStepSetting[];
    editedByUser?: boolean;
  }
): Promise<ThermomixConversion> {
  return thermomixRequest<ThermomixConversion>(
    `/api/thermomix/conversions/${encodeURIComponent(recipeId)}`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    }
  );
}

export async function validateThermomixStepSettings(
  model: ThermomixModel,
  steps: ThermomixStepSetting[]
): Promise<{ steps: ThermomixStepSetting[]; flags: ThermomixFlag[] }> {
  return thermomixRequest<{ steps: ThermomixStepSetting[]; flags: ThermomixFlag[] }>(
    "/api/thermomix/validate",
    {
      method: "POST",
      body: JSON.stringify({ model, steps }),
    }
  );
}

export async function saveThermomixOverride(input: {
  techniqueId: string;
  model: ThermomixModel;
  settings: ThermomixTechniqueSetting;
}): Promise<{ override: ThermomixOverride; libraryVersion: string }> {
  return thermomixRequest<{ override: ThermomixOverride; libraryVersion: string }>(
    "/api/thermomix/overrides",
    {
      method: "POST",
      body: JSON.stringify(input),
    }
  );
}

export async function deleteThermomixOverride(
  techniqueId: string,
  model: ThermomixModel
): Promise<{ removed: boolean; libraryVersion: string }> {
  return thermomixRequest<{ removed: boolean; libraryVersion: string }>(
    `/api/thermomix/overrides/${encodeURIComponent(techniqueId)}?model=${encodeURIComponent(model)}`,
    { method: "DELETE" }
  );
}

export async function saveThermomixCustomTechnique(input: {
  label: string;
  model: ThermomixModel;
  settings: ThermomixTechniqueSetting;
}): Promise<{ technique: ThermomixCustomTechnique; libraryVersion: string }> {
  return thermomixRequest<{ technique: ThermomixCustomTechnique; libraryVersion: string }>(
    "/api/thermomix/custom-techniques",
    {
      method: "POST",
      body: JSON.stringify(input),
    }
  );
}

export async function deleteThermomixCustomTechnique(
  id: string
): Promise<{ removed: boolean; libraryVersion: string }> {
  return thermomixRequest<{ removed: boolean; libraryVersion: string }>(
    `/api/thermomix/custom-techniques/${encodeURIComponent(id)}`,
    { method: "DELETE" }
  );
}

export async function testThermomixCookidoo(): Promise<{ ok: boolean; message: string }> {
  const result = await thermomixRequest<{ ok?: unknown; message?: unknown }>(
    "/api/thermomix/cookidoo/test",
    { method: "POST" }
  );
  if (typeof result?.ok !== "boolean" || typeof result?.message !== "string") {
    throw new Error("The Cookidoo test result could not be read.");
  }
  return { ok: result.ok, message: result.message };
}

export async function pushThermomixCookidoo(input: {
  recipeId: string;
  model?: ThermomixModel;
}): Promise<{ ok: boolean; message: string; id?: string; url?: string }> {
  const result = await thermomixRequest<{
    ok?: unknown;
    message?: unknown;
    id?: unknown;
    url?: unknown;
  }>("/api/thermomix/cookidoo/push", {
    method: "POST",
    body: JSON.stringify(input),
  });
  if (typeof result?.ok !== "boolean" || typeof result?.message !== "string") {
    throw new Error("The Cookidoo result could not be read.");
  }
  return {
    ok: result.ok,
    message: result.message,
    ...(typeof result.id === "string" ? { id: result.id } : {}),
    ...(typeof result.url === "string" ? { url: result.url } : {}),
  };
}
