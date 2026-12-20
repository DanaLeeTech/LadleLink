import * as cheerio from "cheerio";
import type { Ingredient, MeasurementRegion, RegionDetection } from "@ladlelink/types";
import { canonicalizeUnit, countryToRegion, normalizeCountryCode } from "@ladlelink/units";

export interface RegionDetectionInput {
  sourceUrl?: string | null;
  html?: string | null;
  ingredients?: Array<Ingredient | string>;
  steps?: string[];
  notes?: string | null;
  title?: string;
}

type Strength = "strong" | "weak";

interface RegionSignal {
  region: MeasurementRegion;
  strength: Strength;
  reason: string;
  kind: "tld" | "site" | "locale" | "evidence";
  country?: string | null;
  /** Metric-only evidence (can override a lone US locale). */
  metricOnly?: boolean;
  /** Other regions this evidence also agrees with (e.g. AU/UK shared spelling). */
  agreesWith?: MeasurementRegion[];
}

const TLD_REGIONS: Array<{ suffix: string; region: MeasurementRegion; country: string }> = [
  { suffix: ".au", region: "au", country: "AU" },
  { suffix: ".uk", region: "uk", country: "GB" },
  { suffix: ".ie", region: "uk", country: "IE" },
  { suffix: ".nz", region: "metric", country: "NZ" },
  { suffix: ".ca", region: "metric", country: "CA" },
  { suffix: ".za", region: "metric", country: "ZA" },
  { suffix: ".jp", region: "jp", country: "JP" },
  { suffix: ".us", region: "us", country: "US" },
];

/** A short, easily extended list of well-known sites on generic TLDs. */
const KNOWN_SITES: Array<{ site: string; region: MeasurementRegion; country: string }> = [
  // Australia
  { site: "recipetineats.com", region: "au", country: "AU" },
  { site: "bakeplaysmile.com", region: "au", country: "AU" },
  { site: "wandercooks.com", region: "au", country: "AU" },
  // UK & Ireland
  { site: "bbcgoodfood.com", region: "uk", country: "GB" },
  { site: "jamieoliver.com", region: "uk", country: "GB" },
  { site: "nigella.com", region: "uk", country: "GB" },
  { site: "greatbritishchefs.com", region: "uk", country: "GB" },
  // New Zealand (Metric group)
  { site: "nadialim.com", region: "metric", country: "NZ" },
  { site: "cloudykitchen.com", region: "metric", country: "NZ" },
  { site: "annabel-langbein.com", region: "metric", country: "NZ" },
  // United States
  { site: "allrecipes.com", region: "us", country: "US" },
  { site: "seriouseats.com", region: "us", country: "US" },
  { site: "foodnetwork.com", region: "us", country: "US" },
  { site: "bonappetit.com", region: "us", country: "US" },
  { site: "kingarthurbaking.com", region: "us", country: "US" },
  { site: "simplyrecipes.com", region: "us", country: "US" },
  { site: "tasty.co", region: "us", country: "US" },
  { site: "sallysbakingaddiction.com", region: "us", country: "US" },
  { site: "epicurious.com", region: "us", country: "US" },
  // Japan
  { site: "justonecookbook.com", region: "jp", country: "JP" },
];

function siteSuffix(host: string, suffix: string): string {
  const labels = host.split(".");
  if (
    labels.length >= 3 &&
    ["com", "co", "org", "net", "gov", "ac"].includes(labels[labels.length - 2]!)
  ) {
    return `.${labels[labels.length - 2]}.${labels[labels.length - 1]}`;
  }
  return suffix;
}

function signalsFromUrl(sourceUrl: string | null | undefined): RegionSignal[] {
  if (!sourceUrl) return [];
  let host: string;
  try {
    const parsed = new URL(sourceUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return [];
    host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return [];
  }
  const out: RegionSignal[] = [];
  for (const entry of TLD_REGIONS) {
    if (host.endsWith(entry.suffix)) {
      out.push({
        region: entry.region,
        strength: "strong",
        kind: "tld",
        country: entry.country,
        reason: `Site ends in ${siteSuffix(host, entry.suffix)}`,
      });
      break;
    }
  }
  for (const entry of KNOWN_SITES) {
    if (host === entry.site || host.endsWith(`.${entry.site}`)) {
      out.push({
        region: entry.region,
        strength: "strong",
        kind: "site",
        country: entry.country,
        reason: `Known recipe site (${entry.site})`,
      });
      break;
    }
  }
  return out;
}

function looksLikeLocale(value: string): boolean {
  return /^[a-zA-Z]{2,3}(?:[-_][a-zA-Z]{2,4})?$/.test(value.trim());
}

function collectLanguages(value: unknown, out: string[]): void {
  if (typeof value === "string") {
    if (looksLikeLocale(value)) out.push(value.trim());
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectLanguages(item, out));
    return;
  }
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    let found = false;
    for (const key of ["@value", "alternateName", "name", "inLanguage"]) {
      if (obj[key] !== undefined) {
        collectLanguages(obj[key], out);
        found = true;
      }
    }
    if (!found) {
      for (const child of Object.values(obj)) {
        if (typeof child === "string" || (child && typeof child === "object")) {
          collectLanguages(child, out);
        }
      }
    }
  }
}

function collectJsonLdLanguages(node: unknown, out: string[]): void {
  if (Array.isArray(node)) {
    node.forEach((item) => collectJsonLdLanguages(item, out));
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  if (obj.inLanguage !== undefined) collectLanguages(obj.inLanguage, out);
  for (const value of Object.values(obj)) {
    if (value && typeof value === "object") collectJsonLdLanguages(value, out);
  }
}

function localeSignal(raw: string): RegionSignal | null {
  const norm = raw.trim().replace(/_/g, "-");
  const parts = norm.split("-").filter(Boolean);
  if (!parts.length) return null;
  const language = parts[0]!.toLowerCase();
  if (language === "ja") {
    const country = normalizeCountryCode(parts[1]);
    return {
      region: "jp",
      strength: "strong",
      kind: "locale",
      country: country ?? "JP",
      reason: `Locale ${norm}`,
    };
  }
  if (parts.length > 1) {
    const country = normalizeCountryCode(parts[parts.length - 1]!.slice(0, 2));
    if (country) {
      return {
        region: countryToRegion(country),
        strength: "strong",
        kind: "locale",
        country,
        reason: `Locale ${norm}`,
      };
    }
  }
  if (language === "en") return null;
  // A bare non-English language ("fr", "de") says metric rather than nothing.
  if (/^[a-z]{2,3}$/.test(language) && language !== "en") {
    return {
      region: "metric",
      strength: "strong",
      kind: "locale",
      reason: `Locale ${norm}`,
    };
  }
  return null;
}

function signalsFromHtml(html: string | null | undefined): RegionSignal[] {
  if (!html) return [];
  let $: cheerio.CheerioAPI;
  try {
    $ = cheerio.load(html);
  } catch {
    return [];
  }
  const out: RegionSignal[] = [];
  const seen = new Set<string>();
  const add = (raw: string | undefined) => {
    if (!raw || seen.has(raw)) return;
    seen.add(raw);
    const signal = localeSignal(raw);
    if (signal) out.push(signal);
  };

  const htmlLang = $("html").attr("lang");
  add(htmlLang);
  $('meta[property="og:locale"], meta[name="og:locale"]')
    .toArray()
    .forEach((el) => add($(el).attr("content")));
  $('script[type="application/ld+json"]')
    .toArray()
    .forEach((el) => {
      const raw = $(el).html();
      if (!raw) return;
      try {
        const parsed = JSON.parse(raw.replace(/[\u0000-\u0019]+/g, " "));
        const langs: string[] = [];
        collectJsonLdLanguages(parsed, langs);
        langs.forEach((lang) => add(lang));
      } catch {
        // Malformed JSON-LD is not a reason to fail import.
      }
    });
  return out;
}

function unitEvidenceSignals(
  ingredients: Array<Ingredient | string> | undefined,
  text: string
): RegionSignal[] {
  const out: RegionSignal[] = [];
  const seenReasons = new Set<string>();
  const add = (region: MeasurementRegion, strength: Strength, reason: string) => {
    if (seenReasons.has(reason)) return;
    seenReasons.add(reason);
    const signal: RegionSignal = { region, strength, kind: "evidence", reason };
    // Australian sites use the same words and spellings as UK recipes.
    if (region === "uk" && strength === "strong") signal.agreesWith = ["au", "uk", "metric"];
    out.push(signal);
  };

  const hasStickUnit = (ingredients ?? []).some(
    (ing) => typeof ing !== "string" && canonicalizeUnit(ing.unit) === "stick"
  );
  if (hasStickUnit || /\bsticks?\s+(?:of\s+)?(?:unsalted\s+|salted\s+)?butter\b/i.test(text)) {
    add("us", "strong", "Uses sticks of butter");
  }
  if (
    (ingredients ?? []).some(
      (ing) => typeof ing !== "string" && ["quart", "gallon"].includes(canonicalizeUnit(ing.unit))
    ) ||
    /\b(?:quarts?|gallons?)\b/i.test(text)
  ) {
    add("us", "strong", "Uses quarts or gallons");
  }
  if (/\ball[- ]purpose flour\b/i.test(text)) add("us", "strong", "Uses all-purpose flour");
  if (/\bheavy cream\b/i.test(text)) add("us", "strong", "Uses heavy cream");
  if (/\bconfectioners'?\s+sugar\b/i.test(text)) add("us", "strong", "Uses confectioners' sugar");

  const hasF = /\d+(?:\.\d+)?\s*°?\s*f(?![a-zA-Z])/i.test(text);
  const hasC = /\d+(?:\.\d+)?\s*°?\s*c(?![a-zA-Z])/i.test(text);
  if (hasF && !hasC) add("us", "strong", "Uses °F oven temperatures");

  if (/\bcilantro\b/i.test(text)) add("us", "weak", "Uses cilantro");
  if (/\bzucchini\b/i.test(text)) add("us", "weak", "Uses zucchini");

  if (/\d+\s*カップ|カップ/.test(text)) add("jp", "strong", "Uses Japanese cup measures");
  if (/大さじ|小さじ/.test(text)) add("jp", "strong", "Uses Japanese spoon measures");
  if (/\d+\s*合/.test(text)) add("jp", "strong", "Uses gō (合)");

  if (/\bcaster sugar\b/i.test(text)) add("uk", "strong", "Uses caster sugar");
  if (/\bcourgettes?\b/i.test(text)) add("uk", "strong", "Uses courgette");
  if (/\baubergines?\b/i.test(text)) add("uk", "strong", "Uses aubergine");
  if (/\bgas\s*mark\b/i.test(text)) add("uk", "strong", "Mentions gas mark");
  if (/\bplain flour\b/i.test(text)) add("uk", "strong", "Uses plain flour");
  if (/\bcapsicums?\b/i.test(text)) add("uk", "strong", "Uses capsicum");
  if (/\bbicarb\b/i.test(text)) add("uk", "strong", "Uses bicarb");
  if (/\bcoriander\b/i.test(text)) add("uk", "weak", "Uses coriander");
  if (/\b(?:flavours?|flavoured|colours?|coloured|yoghurts?)\b/i.test(text)) {
    add("uk", "strong", "Uses Australian/UK spelling");
  }

  // Metric-only measures (no other strong evidence) count against a lone US locale.
  const hasStrongEvidence = out.some((s) => s.kind === "evidence" && s.strength === "strong");
  const hasMetricUnits =
    /\b\d+(?:[.,]\d+)?\s*(?:kg|g|ml|l|grams?|kilograms?|millilit(?:er|re)s?|lit(?:er|re)s?)(?![a-zA-Z])/i.test(
      text
    ) || /\b\d+(?:[.,]\d+)?\s*°?\s*c(?![a-zA-Z])/i.test(text);
  if (!hasStrongEvidence && hasMetricUnits) {
    const metric = {
      region: "metric" as const,
      strength: "strong" as const,
      kind: "evidence" as const,
      reason: "Uses metric measures",
      metricOnly: true,
    };
    out.push(metric);
  }

  return out;
}

function ingredientsText(ingredients: Array<Ingredient | string> | undefined): string {
  if (!ingredients) return "";
  return ingredients
    .map((ing) => {
      if (typeof ing === "string") return ing;
      // Detection reads authored units, not the default-region combined amount.
      const parts = ing.combinedParts?.length
        ? `${ing.combinedParts.map((part) => `${part.quantity} ${part.unit}`).join(" ")} `
        : `${ing.quantity} ${ing.unit} `;
      return `${parts}${ing.name} ${ing.notes ?? ""}`;
    })
    .join("\n");
}

function hasOverrideEvidence(signal: RegionSignal): boolean {
  return signal.kind === "evidence" && signal.region !== "us";
}

/**
 * Deterministic region detection from the URL, page languages, measures and words.
 * Medium/high confidence gives a region; low/none gives null so the default applies.
 * A locale signal on its own is at most medium; a known site beats a lone locale,
 * as do Australian/UK words/spellings or metric-only measures against a US locale.
 */
export function detectRecipeRegion(input: RegionDetectionInput): RegionDetection {
  const text = [
    input.title ?? "",
    ingredientsText(input.ingredients),
    ...(input.steps ?? []),
    input.notes ?? "",
  ]
    .filter(Boolean)
    .join("\n");

  const signals: RegionSignal[] = [
    ...signalsFromUrl(input.sourceUrl),
    ...signalsFromHtml(input.html),
    ...unitEvidenceSignals(input.ingredients, text),
  ];

  const strong = signals.filter((s) => s.strength === "strong");
  const weak = signals.filter((s) => s.strength === "weak");

  if (!strong.length) {
    if (!weak.length) {
      return { region: null, country: null, confidence: "none", reasons: [] };
    }
    return {
      region: null,
      country: null,
      confidence: "low",
      reasons: [...new Set(weak.map((s) => s.reason))],
    };
  }

  const countryFor = (list: RegionSignal[]): string | null =>
    list.find((s) => s.country)?.country ?? null;
  const uniqueReasons = (list: RegionSignal[]): string[] => [...new Set(list.map((s) => s.reason))];
  const localeRegions = [
    ...new Set(strong.filter((s) => s.kind === "locale").map((s) => s.region)),
  ];
  const hard = strong.filter((s) => s.kind !== "locale");
  const METRIC_USING_REGIONS = new Set<MeasurementRegion>(["au", "uk", "metric", "jp"]);
  const anchorRegions = new Set(
    hard.filter((s) => !s.metricOnly && !s.agreesWith).map((s) => s.region)
  );
  const foldRegion = anchorRegions.size === 1 ? [...anchorRegions][0]! : null;
  const foldedHard = hard.map((s) => {
    if (!foldRegion) return s;
    if (s.metricOnly && METRIC_USING_REGIONS.has(foldRegion)) {
      return { ...s, region: foldRegion };
    }
    if (s.agreesWith?.includes(foldRegion)) return { ...s, region: foldRegion };
    return s;
  });
  const hardRegions = new Map<MeasurementRegion, RegionSignal[]>();
  for (const signal of foldedHard) {
    const list = hardRegions.get(signal.region) ?? [];
    list.push(signal);
    hardRegions.set(signal.region, list);
  }

  if (!hardRegions.size) {
    if (localeRegions.length === 1) {
      const region = localeRegions[0]!;
      const matching = strong.filter((s) => s.region === region);
      const agreeingWeak = weak.filter((s) => s.region === region);
      return {
        region,
        country: countryFor(matching),
        // A locale signal on its own never gives high confidence.
        confidence: "medium",
        reasons: uniqueReasons([...matching, ...agreeingWeak]),
      };
    }
    return {
      region: null,
      country: null,
      confidence: "low",
      reasons: uniqueReasons(signals),
    };
  }

  if (hardRegions.size === 1) {
    const [region, matching] = [...hardRegions.entries()][0]!;
    const localeMatching = strong.filter((s) => s.kind === "locale" && s.region === region);
    const localeConflicting = strong.filter((s) => s.kind === "locale" && s.region !== region);
    const agreeingWeak = weak.filter((s) => s.region === region);

    if (!localeConflicting.length) {
      const allForRegion = [...matching, ...localeMatching];
      return {
        region,
        country: countryFor(allForRegion),
        confidence: allForRegion.length >= 2 ? "high" : "medium",
        reasons: uniqueReasons([...allForRegion, ...agreeingWeak]),
      };
    }

    const hasSite = matching.some((s) => s.kind === "site");
    const usLocaleOnly = localeRegions.length === 1 && localeRegions[0] === "us";
    const nonUsLocaleOnly = localeRegions.length === 1 && localeRegions[0] !== "us";
    const metricOnly = matching.every((s) => s.metricOnly);

    if (hasSite) {
      // A known site beats a lone locale.
      return {
        region,
        country: countryFor(matching),
        confidence: "medium",
        reasons: uniqueReasons([...matching, ...agreeingWeak]),
      };
    }
    if (usLocaleOnly && matching.some(hasOverrideEvidence)) {
      // Australian/UK words, spellings or metric-only measures beat a lone US locale.
      return {
        region,
        country: countryFor(matching),
        confidence: "medium",
        reasons: uniqueReasons([...matching, ...agreeingWeak]),
      };
    }
    if (metricOnly && nonUsLocaleOnly) {
      // Metric measures agree with an Australian, UK or other metric-using locale.
      const localeRegion = localeRegions[0]!;
      const localeSignals = strong.filter((s) => s.kind === "locale" && s.region === localeRegion);
      return {
        region: localeRegion,
        country: countryFor(localeSignals),
        confidence: "high",
        reasons: uniqueReasons([
          ...localeSignals,
          ...matching,
          ...weak.filter((s) => s.region === localeRegion),
        ]),
      };
    }
    return {
      region: null,
      country: null,
      confidence: "low",
      reasons: uniqueReasons(signals),
    };
  }

  // Conflicting strong signals: trust the locale only when unit evidence agrees with it.
  const localeRegion = localeRegions.length === 1 ? localeRegions[0]! : null;
  if (localeRegion && foldedHard.some((s) => s.kind === "evidence" && s.region === localeRegion)) {
    const agreeing = signals.filter((s) => s.region === localeRegion);
    return {
      region: localeRegion,
      country: countryFor(agreeing),
      confidence: "medium",
      reasons: uniqueReasons(agreeing),
    };
  }

  return {
    region: null,
    country: null,
    confidence: "low",
    reasons: uniqueReasons(signals),
  };
}
