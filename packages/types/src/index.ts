export type IngredientKind = "dry" | "wet" | "other";

export type CupStandard = "metric" | "us";
export type MeasurementRegion = "au" | "metric" | "uk" | "us" | "jp";
export type MassSystem = "metric" | "imperial";
export type VolumeSystem = "metric" | "customary";

export type ProduceSize = "small" | "medium" | "large";

export type CanonicalUnit =
  | "tsp"
  | "tbsp"
  | "dessertspoon"
  | "cup"
  | "fl_oz"
  | "pint"
  | "quart"
  | "gallon"
  | "ml"
  | "l"
  | "mg"
  | "g"
  | "kg"
  | "oz"
  | "lb"
  | "piece"
  | "clove"
  | "pinch"
  | "twist"
  | "dash"
  | "drop"
  | "smidgen"
  | "handful"
  | "dollop"
  | "knob"
  | "stick"
  | "cube"
  | "slice"
  | "wedge"
  | "strip"
  | "sheet"
  | "rasher"
  | "fillet"
  | "scoop"
  | "can"
  | "tin"
  | "jar"
  | "package"
  | "packet"
  | "bunch"
  | "sprig"
  | "leaf"
  | "head"
  | "bulb"
  | "stalk"
  | "rib"
  | "spear"
  | "floret"
  | "ear"
  | "pod"
  | "kernel"
  | "segment"
  | "ring"
  | "crown"
  | "whole"
  | "egg"
  | "tomato"
  | "onion"
  | "garlic"
  | "shallot"
  | "leek"
  | "potato"
  | "sweet_potato"
  | "carrot"
  | "asparagus"
  | "shrimp"
  | "cherry_tomato"
  | "celery"
  | "cucumber"
  | "zucchini"
  | "courgette"
  | "eggplant"
  | "aubergine"
  | "pepper"
  | "capsicum"
  | "chili"
  | "chilli"
  | "chile"
  | "beet"
  | "beetroot"
  | "turnip"
  | "parsnip"
  | "radish"
  | "lemon"
  | "lime"
  | "orange"
  | "apple"
  | "banana"
  | "avocado"
  | "mango"
  | "peach"
  | "pear"
  | "plum"
  | "berry"
  | "strawberry"
  | "blueberry"
  | "raspberry"
  | "cherry"
  | "grape"
  | "fig"
  | "date"
  | "olive"
  | "mushroom"
  | "corn"
  | "cob"
  | "lettuce"
  | "cabbage"
  | "cauliflower"
  | "broccoli"
  | "fennel"
  | "ginger"
  | "scallion"
  | "spring_onion"
  | "green_onion"
  | "bay_leaf"
  | "to_taste"
  | "garnish"
  | string;

export type CombinedAmountOperator = "+" | "plus" | "and" | "minus";

/** One original amount part before a compound amount is combined for a recipe region. */
export interface CombinedAmountPart {
  quantity: number;
  unit: CanonicalUnit;
  /** Connector before this part; omitted for the first part or a space-separated pair. */
  operator?: CombinedAmountOperator;
}

export interface Ingredient {
  quantity: number;
  /** Upper bound when the amount is a range (e.g. 4-8 oz → quantity 4, quantityMax 8). */
  quantityMax?: number;
  unit: CanonicalUnit;
  name: string;
  /**
   * Catalog label used for density / piece-weight lookup when different from `name`
   * (e.g. name "yellow onions, chopped" → conversionKey "onion").
   */
  conversionKey?: string;
  size?: ProduceSize;
  notes?: string;
  kind?: IngredientKind;
  densityGPerMl?: number;
  displayUnit?: CanonicalUnit;
  /** Original parts text for a combined import amount ("⅓ cup + 2 tbsp"); display-only. */
  combinedFrom?: string;
  /** Import-time parts used to recombine when the review region changes; stripped before saving. */
  combinedParts?: CombinedAmountPart[];
}

export * from "./photos.js";
export * from "./sections.js";
export * from "./card-themes.js";
export * from "./thermomix.js";
import type { RecipeSection } from "./sections.js";
import type { RecipeCardTheme } from "./card-themes.js";

export interface Recipe {
  id: string;
  title: string;
  servings: number;
  steps: string[];
  ingredients: Ingredient[];
  sections?: RecipeSection[];
  tags: string[];
  notes?: string | null;
  /** Ordered photos; the first is the cover. */
  photos?: string[];
  photoPath?: string | null;
  /** Remote image address from the imported page (photoPath is a local uploaded file). */
  imageUrl?: string | null;
  sourceUrl?: string | null;
  /** Measurement region used to interpret the authored units (group value). */
  measurementRegion?: MeasurementRegion | null;
  /** ISO 3166-1 alpha-2 country when known (picker context only). */
  measurementCountry?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RecipeInput {
  title: string;
  servings: number;
  steps: string[];
  ingredients: Ingredient[];
  sections?: RecipeSection[];
  tags?: string[];
  notes?: string | null;
  /** Ordered photos; the first is the cover. */
  photos?: string[];
  photoPath?: string | null;
  imageUrl?: string | null;
  sourceUrl?: string | null;
  measurementRegion?: MeasurementRegion | null;
  measurementCountry?: string | null;
}

export interface RegionDetection {
  region: MeasurementRegion | null;
  country?: string | null;
  confidence: "high" | "medium" | "low" | "none";
  reasons: string[];
}

export interface ParsedRecipe {
  title: string;
  servings: number;
  /** True when the source actually stated a yield; false when servings fell back to 1. */
  servingsFromSource?: boolean;
  steps: string[];
  ingredients: Ingredient[];
  sections?: RecipeSection[];
  tags?: string[];
  notes?: string | null;
  photoUrl?: string | null;
  /** Every image the page offered, in order (photoUrl is the first). */
  photoUrlCandidates?: string[];
  sourceUrl: string;
  /** Prefill hint for the import review screen; never stored with the recipe. */
  regionDetection?: RegionDetection;
}

export interface MeasurementPrefs {
  cupStandard: CupStandard;
  /**
   * Australian measures: 20 ml tbsp, 5 ml tsp, 250 ml cup, imperial pint/quart.
   * On by default whenever cups are metric; off means US customary spoons/pints.
   */
  australianMeasures?: boolean;
  dryPreferredUnit: CanonicalUnit;
  wetPreferredUnit: CanonicalUnit;
  massSystem: MassSystem;
  volumeSystem: VolumeSystem;
  /**
   * Tapping a temperature also cycles through Kelvin (C → F → K).
   * Off by default (C ⇄ F), except temperatures authored in K, which always cycle all three.
   */
  includeKelvin?: boolean;
  /** Group whose measures recipes are shown in ("Show recipes in"). */
  displayRegion?: MeasurementRegion;
  /** Group used for new recipes and undetected imports. Defaults to displayRegion. */
  defaultRecipeRegion?: MeasurementRegion;
}

export const DEFAULT_MEASUREMENT_PREFS: MeasurementPrefs = {
  cupStandard: "metric",
  dryPreferredUnit: "g",
  wetPreferredUnit: "ml",
  massSystem: "metric",
  volumeSystem: "metric",
};

/** Brand-new setups with no saved measurement settings show amounts as entered. */
export const FRESH_MEASUREMENT_PREFS: MeasurementPrefs = {
  ...DEFAULT_MEASUREMENT_PREFS,
  dryPreferredUnit: "none",
  wetPreferredUnit: "none",
};

export interface ConvertResult {
  quantity: number;
  quantityMax?: number;
  unit: CanonicalUnit;
  displayQuantity: string;
  /** Volume↔mass conversion missing a pantry density. */
  needsDensity?: boolean;
  /** Countable↔mass conversion missing a piece weight. */
  needsWeight?: boolean;
  kind?: IngredientKind;
}

export interface ExportPayload {
  version: 1;
  exportedAt: string;
  recipes: Recipe[];
  settings?: {
    measurement?: MeasurementPrefs;
    /** Saved recipe-card colour themes (full app only). */
    cardThemes?: RecipeCardTheme[];
  };
}

/** Embedded in recipe-card PNG metadata / QR for lossless re-import. */
export interface RecipeCardPayload {
  version: 1;
  kind: "ladlelink-recipe-card";
  recipe: {
    title: string;
    servings: number;
    ingredients: Ingredient[];
    steps: string[];
    notes?: string | null;
    sourceUrl?: string | null;
    sections?: RecipeSection[];
    measurementRegion?: MeasurementRegion | null;
    measurementCountry?: string | null;
  };
}

export const RECIPE_CARD_PNG_KEYWORD = "ladlelink-recipe";
export const RECIPE_CARD_QR_PREFIX = "LL1:";
export const RECIPE_CARD_QR_PREFIX_GZ = "LL1Z:";
