export interface SettingsTabDefinition {
  id: string;
  label: string;
}

/** Ordered Settings tabs. Add a new tab here and render its panel in SettingsPage. */
export const SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "thermomix", label: "Thermomix" },
  { id: "backup", label: "Backup" },
  { id: "devices", label: "Devices" },
] as const satisfies readonly SettingsTabDefinition[];

export type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

export function resolveSettingsTab(
  requested: string | null | undefined,
  available: readonly string[]
): string {
  const fallback = available[0] ?? "general";
  if (requested && available.includes(requested)) return requested;
  return fallback;
}

export function resolveSettingsTabFromSearch(search: string, available: readonly string[]): string {
  return resolveSettingsTab(new URLSearchParams(search).get("tab"), available);
}

export function nextSettingsTabId(
  current: string,
  key: string,
  available: readonly string[]
): string | null {
  if (available.length === 0) return null;
  const index = Math.max(0, available.indexOf(current));
  switch (key) {
    case "ArrowRight":
      return available[(index + 1) % available.length]!;
    case "ArrowLeft":
      return available[(index - 1 + available.length) % available.length]!;
    case "Home":
      return available[0]!;
    case "End":
      return available[available.length - 1]!;
    default:
      return null;
  }
}
