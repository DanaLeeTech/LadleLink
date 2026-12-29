export interface SettingsTabDefinition {
  id: string;
  label: string;
}

/** Ordered Settings tabs. Add a new tab here and render its panel in SettingsPage. */
export const SETTINGS_TABS = [
  { id: "general", label: "General" },
  { id: "thermomix", label: "Thermomix" },
  { id: "backup", label: "Backup" },
] as const satisfies readonly SettingsTabDefinition[];

export type SettingsTabId = (typeof SETTINGS_TABS)[number]["id"];

export const SETTINGS_TAB_STORAGE_KEY = "ladlelink.settings.tab";

type StorageLike = Pick<Storage, "getItem" | "setItem">;

function defaultStorage(): StorageLike | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function readRememberedSettingsTab(
  storage: StorageLike | null = defaultStorage()
): string | null {
  if (!storage) return null;
  try {
    return storage.getItem(SETTINGS_TAB_STORAGE_KEY);
  } catch {
    return null;
  }
}

export function rememberSettingsTab(tab: string, storage: StorageLike | null = defaultStorage()) {
  if (!storage) return;
  try {
    storage.setItem(SETTINGS_TAB_STORAGE_KEY, tab);
  } catch {
    // Storage can be blocked; the selected tab still lasts for this visit.
  }
}

export function resolveSettingsTab(
  requested: string | null | undefined,
  remembered: string | null | undefined,
  available: readonly string[]
): string {
  const fallback = available[0] ?? "general";
  if (requested && available.includes(requested)) return requested;
  if (remembered && available.includes(remembered)) return remembered;
  return fallback;
}

export function resolveSettingsTabFromSearch(
  search: string,
  remembered: string | null | undefined,
  available: readonly string[]
): string {
  return resolveSettingsTab(new URLSearchParams(search).get("tab"), remembered, available);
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
