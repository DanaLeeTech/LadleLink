export const CARD_THEME_COLOR_KEYS = ["background", "card", "title", "body", "section"] as const;
export type CardThemeColorKey = (typeof CARD_THEME_COLOR_KEYS)[number];
export type CardThemeColors = Record<CardThemeColorKey, string>;

export interface RecipeCardTheme {
  id: string;
  name: string;
  colors: CardThemeColors;
}

export const MAX_CARD_THEMES = 30;
export const MAX_CARD_THEME_NAME_LENGTH = 40;
export const DEFAULT_CARD_THEME_NAME = "Default";
/** Built-in colours only; saved themes cannot use this id. */
export const BUILT_IN_CARD_THEME_ID = "default";

const THEME_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const HEX_COLOUR_PATTERN = /^#[0-9a-fA-F]{6}$/;
const COLOR_LABELS: Record<CardThemeColorKey, string> = {
  background: "Background",
  card: "Card",
  title: "Title",
  body: "Body text",
  section: "Section labels",
};

export type CardThemesValidation =
  { ok: true; themes: RecipeCardTheme[] } | { ok: false; error: string };

/** Validate and normalise saved recipe-card colour themes from storage or a request. */
export function validateCardThemes(value: unknown): CardThemesValidation {
  if (!Array.isArray(value)) return { ok: false, error: "Themes must be a list." };
  if (value.length > MAX_CARD_THEMES) {
    return { ok: false, error: `You can save at most ${MAX_CARD_THEMES} colour themes.` };
  }
  const themes: RecipeCardTheme[] = [];
  const ids = new Set<string>();
  const names = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const raw = value[index];
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return { ok: false, error: `Theme ${index + 1} is not valid.` };
    }
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    if (!THEME_ID_PATTERN.test(id) || id === BUILT_IN_CARD_THEME_ID) {
      return { ok: false, error: `Theme ${index + 1} has an invalid id.` };
    }
    if (ids.has(id)) return { ok: false, error: `Theme ${index + 1} repeats an id.` };

    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!name) return { ok: false, error: `Give theme ${index + 1} a name.` };
    if (name.length > MAX_CARD_THEME_NAME_LENGTH) {
      return {
        ok: false,
        error: `Theme names can be at most ${MAX_CARD_THEME_NAME_LENGTH} characters.`,
      };
    }
    const nameKey = name.toLowerCase();
    if (nameKey === DEFAULT_CARD_THEME_NAME.toLowerCase()) {
      return {
        ok: false,
        error: `“${DEFAULT_CARD_THEME_NAME}” is built in — choose another theme name.`,
      };
    }
    if (names.has(nameKey)) {
      return { ok: false, error: `Theme names must be unique: “${name}” is already used.` };
    }

    const rawColors = item.colors;
    if (typeof rawColors !== "object" || rawColors === null || Array.isArray(rawColors)) {
      return { ok: false, error: `Theme “${name}” needs five colours.` };
    }
    const colorSource = rawColors as Record<string, unknown>;
    const colors = {} as CardThemeColors;
    for (const key of CARD_THEME_COLOR_KEYS) {
      const color = colorSource[key];
      if (typeof color !== "string" || !HEX_COLOUR_PATTERN.test(color)) {
        return {
          ok: false,
          error: `Theme “${name}” needs a #rrggbb colour for ${COLOR_LABELS[key]}.`,
        };
      }
      colors[key] = color.toLowerCase();
    }
    ids.add(id);
    names.add(nameKey);
    themes.push({ id, name, colors });
  }
  return { ok: true, themes };
}
