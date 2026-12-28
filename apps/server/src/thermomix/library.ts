import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import type {
  ThermomixCustomTechnique,
  ThermomixModel,
  ThermomixOverride,
  ThermomixTechniqueSetting,
} from "@ladlelink/types";

export type TechniqueSetting = ThermomixTechniqueSetting;

export interface TechniqueDefinition {
  id: string;
  label: string;
  description: string;
  models: ThermomixModel[];
  settings: Partial<Record<ThermomixModel, TechniqueSetting>>;
  basis: string;
  status: string;
  sources: string[];
  notes: string;
}

export interface TechniquesFile {
  schemaVersion: number;
  libraryVersion: string;
  notes: string;
  techniques: TechniqueDefinition[];
}

export interface TechniqueLibrary {
  techniques: TechniqueDefinition[];
  libraryVersion: string;
}

interface RawTechniqueSetting {
  timeSec?: number;
  temperature?: number | string;
  speed?: string;
  reverse?: boolean;
  mode?: string;
  accessory?: string;
  turboPulseSec?: number;
}

interface RawTechnique extends Omit<TechniqueDefinition, "settings"> {
  settings: Partial<Record<ThermomixModel, RawTechniqueSetting>>;
}

interface RawTechniquesFile extends Omit<TechniquesFile, "techniques"> {
  techniques: RawTechnique[];
}

const dataDir = join(dirname(fileURLToPath(import.meta.url)), "data");

function normaliseSeedTemperature(
  value: number | string | undefined
): number | "varoma" | undefined {
  if (value === undefined) return undefined;
  if (value === "varoma") return "varoma";
  if (typeof value === "number") return value;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
}

function convertSetting(raw: RawTechniqueSetting): TechniqueSetting {
  const setting: TechniqueSetting = {};
  if (raw.timeSec !== undefined) setting.timeSec = raw.timeSec;
  const temperature = normaliseSeedTemperature(raw.temperature);
  if (temperature !== undefined) setting.temperature = temperature;
  if (raw.speed !== undefined) setting.speed = raw.speed;
  if (raw.reverse !== undefined) setting.reverse = raw.reverse;
  if (raw.mode !== undefined) setting.mode = raw.mode;
  if (raw.accessory !== undefined) setting.accessory = raw.accessory;
  if (raw.turboPulseSec !== undefined) setting.turboPulseSec = raw.turboPulseSec;
  return setting;
}

let cachedLibrary: TechniquesFile | null = null;

export function getLibrary(): TechniquesFile {
  if (!cachedLibrary) {
    const raw = JSON.parse(
      readFileSync(join(dataDir, "techniques.json"), "utf8")
    ) as RawTechniquesFile;
    cachedLibrary = {
      ...raw,
      techniques: raw.techniques.map((technique) => ({
        ...technique,
        settings: Object.fromEntries(
          Object.entries(technique.settings).map(([model, setting]) => [
            model,
            convertSetting(setting ?? {}),
          ])
        ),
      })),
    };
  }
  return cachedLibrary;
}

export const libraryVersion = getLibrary().libraryVersion;

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/**
 * Merge user-learned overrides and custom techniques over the seed library.
 * With no user changes the seed version is kept; otherwise the version is a
 * hash of the seeds plus the user's overrides/custom techniques so caches miss.
 */
export function buildTechniqueLibrary(
  overrides: ThermomixOverride[] = [],
  customTechniques: ThermomixCustomTechnique[] = []
): TechniqueLibrary {
  const seed = getLibrary();
  if (!overrides.length && !customTechniques.length) {
    return { techniques: seed.techniques, libraryVersion };
  }
  const sortedOverrides = [...overrides].sort(
    (a, b) => a.techniqueId.localeCompare(b.techniqueId) || a.model.localeCompare(b.model)
  );
  const sortedCustoms = [...customTechniques].sort((a, b) => a.id.localeCompare(b.id));
  const techniques: TechniqueDefinition[] = seed.techniques.map((technique) => ({
    ...technique,
    settings: { ...technique.settings },
  }));
  for (const override of sortedOverrides) {
    const technique = techniques.find((item) => item.id === override.techniqueId);
    if (!technique) continue;
    technique.settings[override.model] = { ...override.settings };
  }
  for (const custom of sortedCustoms) {
    techniques.push({
      id: custom.id,
      label: custom.label,
      description: "Custom technique",
      models: [...custom.models],
      settings: Object.fromEntries(
        Object.entries(custom.settings).map(([model, setting]) => [model, { ...(setting ?? {}) }])
      ),
      basis: "custom",
      status: custom.status,
      sources: [],
      notes: "",
    });
  }
  const digest = createHash("sha256")
    .update(
      stableStringify({
        seed: seed.libraryVersion,
        overrides: sortedOverrides,
        customTechniques: sortedCustoms,
      })
    )
    .digest("hex")
    .slice(0, 12);
  return { techniques, libraryVersion: `${seed.libraryVersion}+${digest}` };
}

/** Trim, lowercase, strip accents and treat hyphens, underscores and spaces alike. */
export function normaliseTechniqueName(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\s_-]+/g, " ")
    .trim();
}

export interface TechniqueContext {
  text?: string;
  ingredients?: string[];
}

export type TechniqueContextInput = string | TechniqueContext;

/** Common names the AI may use instead of a library id. Values must be existing library ids. */
const TECHNIQUE_ALIASES: Record<string, string> = {
  sautee: "saute",
  sauteing: "saute",
  "fry gently": "saute",
  sweat: "saute",
  sweating: "saute",
  soften: "saute",
  softening: "saute",
  "cook onions": "saute",
  "cook onion": "saute",
  "cooking onions": "saute",
  "caramelise onions": "caramelise_onions",
  "caramelize onions": "caramelise_onions",
  chop: "chop_coarse",
  chopping: "chop_coarse",
  chopped: "chop_coarse",
  dice: "chop_coarse",
  dicing: "chop_coarse",
  mince: "chop_fine",
  mincing: "chop_fine",
  crush: "chop_fine",
  crushing: "chop_fine",
  blend: "blend_smooth",
  blending: "blend_smooth",
  blitz: "blend_smooth",
  liquidise: "blend_smooth",
  liquidize: "blend_smooth",
  liquidising: "blend_smooth",
  liquidizing: "blend_smooth",
  process: "blend_smooth",
  processing: "blend_smooth",
  puree: "puree",
  pureeing: "puree",
  knead: "knead_dough",
  kneading: "knead_dough",
  dough: "knead_dough",
  "knead dough": "knead_dough",
  "steam basket": "steam_basket",
  "simmering basket": "steam_basket",
  varoma: "steam_varoma",
  "melt butter": "melt_butter",
  "melted butter": "melt_butter",
  "melt chocolate": "melt_chocolate",
  "melted chocolate": "melt_chocolate",
  "warm milk": "warm_milk",
  "heat milk": "warm_milk",
  "warm cream": "warm_milk",
  "heat cream": "warm_milk",
  "whip cream": "whip_cream",
  "whipped cream": "whip_cream",
  "whip egg whites": "whip_egg_whites",
  "whipped egg whites": "whip_egg_whites",
  "whisk egg whites": "whip_egg_whites",
  "beat egg whites": "whip_egg_whites",
  "beat cream": "whip_cream",
  "brown meat": "brown_meat",
  "brown mince": "brown_meat",
  simmer: "simmer",
  simmering: "simmer",
  stew: "simmer",
  stewing: "simmer",
  boil: "simmer",
  boiling: "simmer",
  stir: "stir_gentle",
  stirring: "stir_gentle",
  fold: "fold_reverse",
  folding: "fold_reverse",
  mix: "mix_combine",
  mixing: "mix_combine",
  combine: "mix_combine",
  combining: "mix_combine",
  grate: "grate",
  grating: "grate",
  grated: "grate",
  grind: "mill_grind",
  grinding: "mill_grind",
  mill: "mill_grind",
  milling: "mill_grind",
  powder: "mill_grind",
  "icing sugar": "mill_grind",
  "powdered sugar": "mill_grind",
  mash: "mash",
  mashing: "mash",
  reduce: "reduce",
  reducing: "reduce",
  ferment: "ferment",
  prove: "ferment",
  proving: "ferment",
  proofing: "ferment",
  "prove dough": "ferment",
  "proving dough": "ferment",
  "rise dough": "ferment",
  "rest dough": "ferment",
  pulse: "pulse_chop",
  emulsify: "emulsify",
  emulsifying: "emulsify",
  mayonnaise: "emulsify",
  "make mayonnaise": "emulsify",
  "make mayo": "emulsify",
  mayo: "emulsify",
  emulsion: "emulsify",
  "blender mayonnaise": "emulsify",
  "stick blender mayonnaise": "emulsify",
  "food processor mayonnaise": "emulsify",
  "whisk mayonnaise": "emulsify",
  hollandaise: "hollandaise",
  "make hollandaise": "hollandaise",
  "hollandaise sauce": "hollandaise",
  "blender hollandaise": "hollandaise",
  "stick blender hollandaise": "hollandaise",
  custard: "custard_egg_sauce",
  "egg custard": "custard_egg_sauce",
  "custard sauce": "custard_egg_sauce",
  "creme anglaise": "custard_egg_sauce",
  "creme anglaise sauce": "custard_egg_sauce",
  bechamel: "bechamel_white_sauce",
  "white sauce": "bechamel_white_sauce",
  roux: "cook_roux",
  "flour roux": "cook_roux",
  "cook flour": "cook_roux",
  "cook caramel": "cook_caramel",
  "caramel sauce": "cook_caramel",
  "condensed milk caramel": "cook_caramel",
  "caramel slice": "cook_caramel",
  buttercream: "mix_combine",
  "butter cream": "mix_combine",
  "buttercream frosting": "mix_combine",
  frosting: "mix_combine",
  risotto: "risotto",
  "cook rice": "cook_rice_basket",
  "rice in basket": "cook_rice_basket",
  "rice in simmering basket": "cook_rice_basket",
  "slow cook": "slow_cook",
  "slow cooking": "slow_cook",
  sear: "brown_meat",
  searing: "brown_meat",
  manual: "manual_offmachine",
  "by hand": "manual_offmachine",
  bake: "manual_offmachine",
  baking: "manual_offmachine",
  roast: "manual_offmachine",
  roasting: "manual_offmachine",
  grill: "manual_offmachine",
  grilling: "manual_offmachine",
  broil: "manual_offmachine",
  broiling: "manual_offmachine",
  refrigerate: "manual_offmachine",
  refrigerating: "manual_offmachine",
  chill: "manual_offmachine",
  chilling: "manual_offmachine",
  cool: "manual_offmachine",
  cooling: "manual_offmachine",
  marinate: "manual_offmachine",
  marinating: "manual_offmachine",
  marinade: "manual_offmachine",
  rest: "manual_offmachine",
  resting: "manual_offmachine",
  stand: "manual_offmachine",
  standing: "manual_offmachine",
  serve: "manual_offmachine",
  serving: "manual_offmachine",
  garnish: "manual_offmachine",
  garnishing: "manual_offmachine",
  preheat: "manual_offmachine",
  preheating: "manual_offmachine",
  "preheat oven": "manual_offmachine",
  microwave: "manual_offmachine",
  microwaving: "manual_offmachine",
  toast: "manual_offmachine",
  toasting: "manual_offmachine",
  storage: "manual_offmachine",
  store: "manual_offmachine",
  temper: "manual_offmachine",
  tempering: "manual_offmachine",
  scramble: "manual_offmachine",
  scrambling: "manual_offmachine",
  pound: "manual_offmachine",
  pounding: "manual_offmachine",
  slice: "manual_offmachine",
  slicing: "manual_offmachine",
  "deep fry": "manual_offmachine",
  "deep fries": "manual_offmachine",
  "deep frying": "manual_offmachine",
  "deep fried": "manual_offmachine",
};

function contextText(context?: TechniqueContextInput): string {
  if (!context) return "";
  if (typeof context === "string") return normaliseTechniqueName(context);
  return normaliseTechniqueName([context.text ?? "", ...(context.ingredients ?? [])].join(" "));
}

function mentions(text: string, pattern: RegExp): boolean {
  return pattern.test(text);
}

const MEAT_WORDS =
  /\b(?:meat|beef|chicken|pork|lamb|turkey|duck|mince|steak|sausage|bacon|veal|venison)\b/;
const VEG_WORDS =
  /\b(?:onion|onions|shallot|shallots|leek|leeks|garlic|vegetable|vegetables|mushroom|mushrooms|carrot|carrots|celery|potato|potatoes|capsicum|pepper|peppers)\b/;

/** Ambiguous aliases only resolve when the step wording or ingredients make them unambiguous. */
function resolveAmbiguousAlias(name: string, context?: TechniqueContextInput): string | undefined {
  const text = contextText(context);
  if (!text) return undefined;
  switch (name) {
    case "melt":
    case "melting":
    case "melted":
      if (mentions(text, /\b(?:chocolate|cacao|cocoa)\b/)) return "melt_chocolate";
      if (mentions(text, /\bbutter\b/)) return "melt_butter";
      return undefined;
    case "brown":
    case "browning":
    case "browned": {
      const meat = mentions(text, MEAT_WORDS);
      const veg = mentions(text, VEG_WORDS);
      if (veg && !meat) return "saute";
      if (meat) return "brown_meat";
      return undefined;
    }
    case "heat":
    case "heating":
    case "heated":
    case "warm":
    case "warming":
    case "warmed":
      if (mentions(text, /\b(?:milk|cream)\b/)) return "warm_milk";
      if (mentions(text, /\b(?:preheat|oven|grill|broil|roast|bake|baking)\b/)) {
        return "manual_offmachine";
      }
      return undefined;
    case "steam":
    case "steaming":
    case "steamed":
      if (mentions(text, /\bbasket\b/)) {
        return mentions(text, /\brice\b/) ? "cook_rice_basket" : "steam_basket";
      }
      if (mentions(text, /\bvaroma\b/)) return "steam_varoma";
      return undefined;
    case "fry":
    case "frying":
    case "fried":
      if (mentions(text, /\bdeep\s+fry|\bdeep\s+fried|\bdeep\s+frying\b/)) {
        return "manual_offmachine";
      }
      return "saute";
    case "shred":
    case "shredding":
    case "shredded":
      return mentions(text, MEAT_WORDS) ? "manual_offmachine" : "grate";
    case "beat":
    case "beating":
    case "beaten":
      if (mentions(text, /\b(?:cream|creme|chantilly)\b/)) return "whip_cream";
      if (mentions(text, /\begg\s*whites?\b|\bmeringue\b/)) return "whip_egg_whites";
      return "mix_combine";
    case "whisk":
    case "whisking":
    case "whisked":
      if (mentions(text, /\begg\s*whites?\b|\bmeringue\b/)) return "whip_egg_whites";
      return "whip_cream";
    case "whip":
    case "whipping":
    case "whipped":
      if (mentions(text, /\begg\s*whites?\b|\bmeringue\b/)) return "whip_egg_whites";
      return "whip_cream";
    case "caramelise":
    case "caramelize":
    case "caramelising":
    case "caramelizing":
    case "caramelised":
    case "caramelized":
    case "caramel":
      if (mentions(text, VEG_WORDS)) return "caramelise_onions";
      if (mentions(text, /\b(?:sugar|toffee|caramel\s+sauce|dry\s+caramel)\b/)) {
        return mentions(text, /\b(?:dry|toffee|sugar\s+work)\b/)
          ? "manual_offmachine"
          : "cook_caramel";
      }
      if (mentions(text, /\b(?:condensed\s+milk|butter)\b/)) return "cook_caramel";
      return undefined;
    case "rise":
    case "rising":
      return mentions(text, /\b(?:dough|yeast|bread|prove|proof|ferment)\b/)
        ? "ferment"
        : undefined;
    default:
      return undefined;
  }
}

/**
 * Resolve a technique name (id, label or common alias) against ids and labels in
 * the library, including custom techniques and merged overrides. Ambiguous aliases
 * (such as "melt", "brown", "heat" or "steam") need step context and otherwise stay
 * unmatched rather than guessing.
 */
export function resolveTechnique(
  name: string,
  library?: TechniqueLibrary,
  context?: TechniqueContextInput
): TechniqueDefinition | undefined {
  const normal = normaliseTechniqueName(name);
  if (!normal) return undefined;
  const techniques = library ? library.techniques : getLibrary().techniques;
  const direct = techniques.find(
    (technique) =>
      normaliseTechniqueName(technique.id) === normal ||
      normaliseTechniqueName(technique.label) === normal
  );
  if (direct) return direct;
  const aliasId = TECHNIQUE_ALIASES[normal] ?? resolveAmbiguousAlias(normal, context);
  return aliasId ? techniques.find((technique) => technique.id === aliasId) : undefined;
}

export function getTechnique(
  id: string,
  library?: TechniqueLibrary
): TechniqueDefinition | undefined {
  return resolveTechnique(id, library);
}

export function techniquesForModel(
  model: ThermomixModel,
  library?: TechniqueLibrary
): TechniqueDefinition[] {
  const techniques = library ? library.techniques : getLibrary().techniques;
  return techniques.filter(
    (technique) => technique.models.includes(model) && technique.settings[model] !== undefined
  );
}

export function techniqueSettingsFor(
  techniqueId: string,
  model: ThermomixModel,
  library?: TechniqueLibrary
): TechniqueSetting | null {
  const technique = getTechnique(techniqueId, library);
  if (!technique || !technique.models.includes(model)) return null;
  return technique.settings[model] ?? null;
}
