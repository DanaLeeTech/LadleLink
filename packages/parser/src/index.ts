import type { ParsedRecipe, RecipeSection } from "@ladlelink/types";
import { parseJsonLd } from "./jsonld.js";
import { parseMicrodata } from "./microdata.js";
import { parseHeuristic } from "./heuristic.js";
import {
  extractHtmlIngredientSections,
  extractHtmlInstructionSections,
  finaliseParserSections,
} from "./html-sections.js";
import { detectRecipeRegion } from "./region-detect.js";
import { combineRecipeAmounts } from "./combine-amounts.js";
import {
  cleanRecipeText,
  cleanRecipeTitle,
  parseIngredientLine,
  stripStepNumber,
} from "./ingredient-line.js";

export {
  parseIngredientLine,
  cleanRecipeText,
  cleanRecipeTitle,
  decodeHtmlEntities,
  formatStepsForEditor,
  leadingStepNumber,
  parseStepsFromEditor,
  parseStepsFromEditorWithStart,
  stripStepNumber,
} from "./ingredient-line.js";
export {
  applyCombinedParts,
  combineIngredientsForRegion,
  combinePartsForRegion,
  combineRecipeAmounts,
  formatCombinedParts,
} from "./combine-amounts.js";
export { parseJsonLd } from "./jsonld.js";
export { parseMicrodata } from "./microdata.js";
export { parseHeuristic } from "./heuristic.js";
export { resolvePhotoUrl, resolvePhotoUrls, MAX_PHOTO_CANDIDATES } from "./photo-url.js";
export {
  parseRecipeText,
  repairOcrLine,
  isNoiseLine,
  looksLikeIngredientLine,
  scoreParsedRecipe,
} from "./plaintext.js";
export { detectRecipeRegion, type RegionDetectionInput } from "./region-detect.js";
export { extractHtmlIngredientSections, extractHtmlInstructionSections } from "./html-sections.js";

/**
 * The page was readable but held no recipe. Callers can tell this apart from an
 * unexpected parser failure: the same page from another reader won't help.
 */
export class NotARecipeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotARecipeError";
  }
}

export const USER_AGENT = "LadleLink/0.1 (+local; user-initiated recipe import; not a crawler)";

export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

export interface FetchPageOptions {
  timeoutMs?: number;
  userAgent?: string;
  fetchImpl?: typeof fetch;
}

export async function fetchRecipePage(
  url: string,
  options: FetchPageOptions = {}
): Promise<{ html: string; finalUrl: string }> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
  const userAgent = options.userAgent ?? USER_AGENT;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  if (!fetchImpl) {
    throw new Error("fetch is not available in this environment");
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: {
        "User-Agent": userAgent,
        Accept: "text/html,application/xhtml+xml",
      },
      redirect: "follow",
    });
    if (!response.ok) {
      throw new Error(`Failed to fetch recipe page: HTTP ${response.status}`);
    }
    const html = await response.text();
    return { html, finalUrl: response.url || url };
  } finally {
    clearTimeout(timer);
  }
}

export function parseRecipeHtml(html: string, sourceUrl: string): ParsedRecipe {
  const fromJsonLd = parseJsonLd(html, sourceUrl);
  const fromMicrodata = fromJsonLd ? null : parseMicrodata(html, sourceUrl);
  const parsed = fromJsonLd || fromMicrodata || parseHeuristic(html, sourceUrl);
  const fromMarkup = Boolean(fromJsonLd || fromMicrodata);

  if (!parsed) {
    throw new NotARecipeError("Could not extract a recipe from this page");
  }

  // Drop empty ingredient rows; decode entities in free text fields
  parsed.ingredients = parsed.ingredients.filter((i) => i.name.trim().length > 0);
  if (!parsed.ingredients.length) {
    throw new NotARecipeError("Could not extract ingredients from this page");
  }
  parsed.title = cleanRecipeTitle(cleanRecipeText(parsed.title));
  parsed.steps = parsed.steps.map((step) => stripStepNumber(cleanRecipeText(step))).filter(Boolean);
  if (parsed.notes) parsed.notes = cleanRecipeText(parsed.notes);

  const existing: RecipeSection[] = Array.isArray(parsed.sections)
    ? parsed.sections.map((section) => ({ ...section, title: cleanRecipeText(section.title) }))
    : [];
  const hasIngredientSections = existing.some((section) => section.kind === "ingredients");
  const hasStepSections = existing.some((section) => section.kind === "steps");
  let extra: RecipeSection[] = [];
  if (fromMarkup) {
    if (!hasIngredientSections) {
      const mapped = extractHtmlIngredientSections(html, parsed.title, parsed.ingredients);
      if (mapped) extra = [...extra, ...mapped];
    }
    const mappedSteps = extractHtmlInstructionSections(html, parsed.title, parsed.steps);
    if (mappedSteps) {
      if (!hasStepSections) {
        extra = [...extra, ...mappedSteps];
      } else {
        // Markup numbering (e.g. WPRM groups) refines starts from JSON-LD/position hints.
        for (const mapped of mappedSteps) {
          if (mapped.start == null) continue;
          const target = existing.find(
            (section) => section.kind === "steps" && section.at === mapped.at
          );
          if (target) target.start = mapped.start;
        }
      }
    }
  }
  const finalised = finaliseParserSections(
    [...existing, ...extra],
    parsed.ingredients.length,
    parsed.steps.length
  );
  if (finalised.length) parsed.sections = finalised;
  else delete parsed.sections;
  // Detection is a hint only; it must never make an import fail.
  try {
    parsed.regionDetection = detectRecipeRegion({
      sourceUrl,
      html,
      ingredients: parsed.ingredients,
      steps: parsed.steps,
      notes: parsed.notes,
      title: parsed.title,
    });
  } catch {
    parsed.regionDetection = {
      region: null,
      country: null,
      confidence: "none",
      reasons: [],
    };
  }
  try {
    combineRecipeAmounts(
      parsed,
      parsed.regionDetection.confidence !== "none" && parsed.regionDetection.region
        ? parsed.regionDetection.region
        : "metric"
    );
  } catch {
    // Amount combining is best-effort and must never fail an import.
  }
  return parsed;
}

export async function importRecipeFromUrl(
  url: string,
  options: FetchPageOptions = {}
): Promise<ParsedRecipe> {
  const { html, finalUrl } = await fetchRecipePage(url, options);
  return parseRecipeHtml(html, finalUrl);
}

export function parseIngredientLines(lines: string[]) {
  return lines.map(parseIngredientLine);
}
export { stripMarkdownEmphasis } from "./ingredient-line.js";
