import type { MeasurementPrefs, MeasurementRegion } from "@ladlelink/types";
import { DEFAULT_MEASUREMENT_PREFS, FRESH_MEASUREMENT_PREFS } from "@ladlelink/types";
import { canonicalizeUnit } from "./cups.js";

export interface RegionSizes {
  cup: number;
  tbsp: number;
  tsp: number;
  flOz: number;
  pint: number;
  quart: number;
  gallon: number;
}

/** Millilitres per volume unit for each group (see the region table in README). */
export const REGION_SIZES: Record<MeasurementRegion, RegionSizes> = {
  // Australian: 250 ml cup, 20 ml tbsp, 5 ml tsp, imperial pints and quarts.
  au: {
    cup: 250,
    tbsp: 20,
    tsp: 5,
    flOz: 28.4130625,
    pint: 568.26125,
    quart: 1136.5225,
    gallon: 4546.09,
  },
  // Metric: 250 ml cup, 15 ml tbsp, 5 ml tsp. Pints/quarts are not customary here.
  metric: {
    cup: 250,
    tbsp: 15,
    tsp: 5,
    flOz: 30,
    pint: 500,
    quart: 1000,
    gallon: 4000,
  },
  // UK & Ireland: 250 ml cup (rare), 15 ml tbsp, 5 ml tsp, imperial pints.
  uk: {
    cup: 250,
    tbsp: 15,
    tsp: 5,
    flOz: 28.4130625,
    pint: 568.26125,
    quart: 1136.5225,
    gallon: 4546.09,
  },
  // US: FDA labelling cup 240 ml, US customary spoons and pints.
  us: {
    cup: 240,
    tbsp: 14.78676478125,
    tsp: 4.92892159375,
    flOz: 29.5735295625,
    pint: 473.176473,
    quart: 946.352946,
    gallon: 3785.411784,
  },
  // Japan: 200 ml cup, 15 ml tbsp, 5 ml tsp; gō (rice cup) is 180 ml.
  jp: {
    cup: 200,
    tbsp: 15,
    tsp: 5,
    flOz: 30,
    pint: 500,
    quart: 1000,
    gallon: 4000,
  },
};

export const GLASS_OF_GO_ML = 180;

export const MEASUREMENT_REGIONS: MeasurementRegion[] = ["au", "metric", "uk", "us", "jp"];

export const REGION_LABELS: Record<MeasurementRegion, string> = {
  au: "Australian",
  metric: "Metric",
  uk: "UK & Ireland",
  us: "US",
  jp: "Japan",
};

export interface RegionCountry {
  code: string;
  name: string;
}

/** Countries offered in the grouped picker, alphabetical within each group. */
export const REGION_COUNTRIES: Record<MeasurementRegion, RegionCountry[]> = {
  au: [{ code: "AU", name: "Australia" }],
  metric: [
    { code: "CA", name: "Canada" },
    { code: "NZ", name: "New Zealand" },
    { code: "ZA", name: "South Africa" },
  ],
  uk: [
    { code: "IE", name: "Ireland" },
    { code: "GB", name: "United Kingdom" },
  ],
  us: [{ code: "US", name: "United States" }],
  jp: [{ code: "JP", name: "Japan" }],
};

function mlLabel(ml: number): string {
  const rounded = Math.round(ml * 10) / 10;
  return `${String(rounded).includes(".") ? rounded.toFixed(1).replace(/\.0$/, "") : rounded} ml`;
}

function cupTbspLabel(region: MeasurementRegion): string {
  const s = REGION_SIZES[region];
  return `${mlLabel(s.cup)} cup, ${mlLabel(s.tbsp)} tbsp`;
}

export const REGION_OPTIONS: Array<{ value: MeasurementRegion; label: string }> = [
  { value: "au", label: `Australian (${cupTbspLabel("au")})` },
  {
    value: "metric",
    label: `Metric — NZ, Canada, South Africa, most of Europe and Asia (${cupTbspLabel("metric")})`,
  },
  { value: "uk", label: `UK & Ireland (${cupTbspLabel("uk")})` },
  { value: "us", label: `US (${cupTbspLabel("us")})` },
  { value: "jp", label: `Japan (${cupTbspLabel("jp")})` },
];

export function isMeasurementRegion(value: unknown): value is MeasurementRegion {
  return typeof value === "string" && (MEASUREMENT_REGIONS as string[]).includes(value);
}

/** Valid ISO 3166-1 alpha-2 letters, uppercased; anything else is dropped. */
export function normalizeCountryCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** Country → group. Anything unrecognised (or missing) falls back to Metric. */
export function countryToRegion(code: string | null | undefined): MeasurementRegion {
  const c = normalizeCountryCode(code);
  switch (c) {
    case "AU":
      return "au";
    case "GB":
    case "IE":
      return "uk";
    case "US":
      return "us";
    case "JP":
      return "jp";
    case "NZ":
    case "CA":
    case "ZA":
    default:
      return "metric";
  }
}

/** Millilitres in one `unit` under `region`, or null when not a volume unit. */
export function mlPerUnitInRegion(unit: string, region: MeasurementRegion): number | null {
  const sizes = REGION_SIZES[region];
  switch (canonicalizeUnit(unit)) {
    case "ml":
      return 1;
    case "l":
      return 1000;
    case "tsp":
      return sizes.tsp;
    case "tbsp":
      return sizes.tbsp;
    case "dessertspoon":
      return 10;
    case "cup":
      return sizes.cup;
    case "fl_oz":
      return sizes.flOz;
    case "pint":
      return sizes.pint;
    case "quart":
      return sizes.quart;
    case "gallon":
      return sizes.gallon;
    default:
      return null;
  }
}

/**
 * Display group derived from the stored prefs. `displayRegion` wins when valid;
 * otherwise the old controls map as they behaved before:
 * Australian measures on → au; else US cup → us; else metric.
 */
export function displayRegionFor(prefs?: Partial<MeasurementPrefs> | null): MeasurementRegion {
  if (isMeasurementRegion(prefs?.displayRegion)) return prefs.displayRegion;
  const p = prefs ?? {};
  const australian = p.australianMeasures ?? p.cupStandard !== "us";
  if (australian) return "au";
  return p.cupStandard === "us" ? "us" : "metric";
}

/** Default recipe region: the explicit setting, else the display group. */
export function defaultRecipeRegionFor(
  prefs?: Partial<MeasurementPrefs> | null
): MeasurementRegion {
  if (isMeasurementRegion(prefs?.defaultRecipeRegion)) return prefs.defaultRecipeRegion;
  return displayRegionFor(prefs);
}

/** Old fields kept in step when the display group is chosen, for older clients. */
export function legacyPrefsForRegion(
  region: MeasurementRegion
): Pick<MeasurementPrefs, "cupStandard" | "australianMeasures"> {
  if (region === "au") return { cupStandard: "metric", australianMeasures: true };
  if (region === "us") return { cupStandard: "us", australianMeasures: false };
  return { cupStandard: "metric", australianMeasures: false };
}

/** Short sizes line under a region picker. */
export function regionHint(region: MeasurementRegion): string {
  const s = REGION_SIZES[region];
  const cup = mlLabel(s.cup);
  const tbsp = mlLabel(s.tbsp);
  const tsp = mlLabel(s.tsp);
  if (region === "uk") {
    return `UK & Ireland: ${cup} cup (rare), ${tbsp} tbsp, ${tsp} tsp.`;
  }
  if (region === "us") {
    return `US: ${cup} cup, ${tbsp} tbsp, ${tsp} tsp; sticks of butter and °F oven temperatures.`;
  }
  return `${REGION_LABELS[region]}: ${cup} cup, ${tbsp} tbsp, ${tsp} tsp.`;
}

export function isCupStandard(value: unknown): value is MeasurementPrefs["cupStandard"] {
  return value === "metric" || value === "us";
}

const DRY_PREFERRED_UNITS = new Set(["g", "kg", "oz", "lb", "cup", "none"]);
const WET_PREFERRED_UNITS = new Set(["ml", "l", "cup", "fl_oz", "tbsp", "tsp", "g", "none"]);

export const AS_ENTERED_UNIT = "none";

export function isAsEnteredUnit(value: unknown): boolean {
  return typeof value === "string" && canonicalizeUnit(value) === AS_ENTERED_UNIT;
}

/**
 * Merge stored/imported prefs with defaults, derive the new region fields when
 * older payloads lack them, and drop unknown region values.
 */
export function normaliseMeasurementPrefs(raw: unknown): MeasurementPrefs {
  const input = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const prefs: MeasurementPrefs = {
    ...DEFAULT_MEASUREMENT_PREFS,
    ...(input as Partial<MeasurementPrefs>),
  };
  if (!isCupStandard(prefs.cupStandard)) prefs.cupStandard = "metric";
  if (prefs.massSystem !== "metric" && prefs.massSystem !== "imperial") {
    prefs.massSystem = "metric";
  }
  if (prefs.volumeSystem !== "metric" && prefs.volumeSystem !== "customary") {
    prefs.volumeSystem = "metric";
  }
  if (
    typeof prefs.dryPreferredUnit !== "string" ||
    !DRY_PREFERRED_UNITS.has(canonicalizeUnit(prefs.dryPreferredUnit))
  ) {
    prefs.dryPreferredUnit = "g";
  }
  if (
    typeof prefs.wetPreferredUnit !== "string" ||
    !WET_PREFERRED_UNITS.has(canonicalizeUnit(prefs.wetPreferredUnit))
  ) {
    prefs.wetPreferredUnit = "ml";
  }
  if (prefs.australianMeasures !== undefined && typeof prefs.australianMeasures !== "boolean") {
    delete prefs.australianMeasures;
  }
  if (prefs.includeKelvin !== undefined && typeof prefs.includeKelvin !== "boolean") {
    delete prefs.includeKelvin;
  }
  const legacy = { ...prefs, displayRegion: undefined };
  delete legacy.displayRegion;
  prefs.displayRegion = isMeasurementRegion(input.displayRegion)
    ? input.displayRegion
    : displayRegionFor(legacy);
  prefs.defaultRecipeRegion = isMeasurementRegion(input.defaultRecipeRegion)
    ? input.defaultRecipeRegion
    : prefs.displayRegion;
  return prefs;
}

/** No saved settings yet means a fresh setup (none); saved old settings keep g/ml. */
export function normaliseStoredMeasurementPrefs(raw: unknown): MeasurementPrefs {
  return normaliseMeasurementPrefs(raw == null ? FRESH_MEASUREMENT_PREFS : raw);
}

/** Old payloads missing dry/wet fields must still land on g/ml, never fresh none. */
export function oldUnitDefaultsForMissingFields(
  current: Partial<MeasurementPrefs>,
  incoming: Partial<MeasurementPrefs>
): Partial<MeasurementPrefs> {
  const patch: Partial<MeasurementPrefs> = {};
  if (incoming.dryPreferredUnit === undefined && isAsEnteredUnit(current.dryPreferredUnit)) {
    patch.dryPreferredUnit = "g";
  }
  if (incoming.wetPreferredUnit === undefined && isAsEnteredUnit(current.wetPreferredUnit)) {
    patch.wetPreferredUnit = "ml";
  }
  return patch;
}

/** True when stored raw prefs still need the region fields written back. */
export function needsRegionMigration(raw: unknown): boolean {
  if (!raw || typeof raw !== "object") return true;
  const input = raw as Record<string, unknown>;
  return (
    !isMeasurementRegion(input.displayRegion) || !isMeasurementRegion(input.defaultRecipeRegion)
  );
}
