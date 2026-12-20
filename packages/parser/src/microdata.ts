import * as cheerio from "cheerio";
import type { ParsedRecipe } from "@ladlelink/types";
import { leadingStepNumber, parseIngredientLine, parseServingsValue } from "./ingredient-line.js";
import { resolvePhotoUrls } from "./photo-url.js";

export function parseMicrodata(html: string, sourceUrl: string): ParsedRecipe | null {
  const $ = cheerio.load(html);
  const recipeEl = $('[itemtype*="schema.org/Recipe"], [itemtype*="schema.org/recipe"]').first();
  if (!recipeEl.length) return null;

  const title =
    recipeEl.find('[itemprop="name"]').first().text().trim() ||
    $("h1").first().text().trim() ||
    "Untitled recipe";

  const ingredients = recipeEl
    .find('[itemprop="recipeIngredient"], [itemprop="ingredients"]')
    .toArray()
    .map((el) => parseIngredientLine($(el).text()));

  const steps: string[] = [];
  const sections: NonNullable<ParsedRecipe["sections"]> = [];
  const seen = new Set<string>();
  let currentTitle: string | null = null;
  let currentSection: (typeof sections)[number] | null = null;
  let untitledStart: number | null = null;

  const instructionEls = recipeEl
    .find('[itemprop="recipeInstructions"] [itemprop="text"], [itemprop="recipeInstructions"] li')
    .toArray();

  for (const el of instructionEls) {
    const $el = $(el);
    // Wrapper nodes (a section or list) are represented by their children.
    if ($el.find('[itemprop="text"], li').length) continue;
    const stepText = $el.text().replace(/\s+/g, " ").trim();
    if (!stepText || stepText.length >= 2000 || seen.has(stepText)) continue;
    const stepNumber = leadingStepNumber(stepText);

    // Group steps under their HowToSection name ("For the icing").
    const $section = $el.parents('[itemtype*="HowToSection"]').first();
    if ($section.length) {
      const title =
        $section.find('[itemprop="name"]').first().text().replace(/\s+/g, " ").trim() ||
        $section.find("h1, h2, h3, h4, h5, h6").first().text().replace(/\s+/g, " ").trim();
      if (title && title !== currentTitle) {
        const created = { kind: "steps" as const, at: steps.length, title };
        sections.push(created);
        currentTitle = title;
        currentSection = created;
      }
    }

    seen.add(stepText);
    steps.push(stepText);
    if (stepNumber != null) {
      if (currentSection) {
        if (currentSection.start == null) currentSection.start = stepNumber;
      } else if (untitledStart == null) {
        untitledStart = stepNumber;
      }
    }
  }
  if (!sections.length && untitledStart != null && untitledStart !== 1) {
    sections.push({ kind: "steps", at: 0, title: "", start: untitledStart });
  }

  if (!instructionEls.length) {
    const whole = recipeEl
      .find('[itemprop="recipeInstructions"]')
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();
    if (whole && whole.length < 2000) steps.push(whole);
  }

  const yieldText = recipeEl.find('[itemprop="recipeYield"]').first().text();
  const sourceServings = parseServingsValue(yieldText);
  const itempropImages = recipeEl
    .find('[itemprop="image"]')
    .toArray()
    .map((el) => $(el).attr("src") || $(el).attr("content"));
  const ogImages = $('meta[property="og:image"]')
    .toArray()
    .map((el) => $(el).attr("content")?.trim() || "")
    .filter(Boolean);
  const photoUrlCandidates = resolvePhotoUrls([...itempropImages, ...ogImages], sourceUrl);
  const photoUrl = photoUrlCandidates[0] ?? null;

  if (!ingredients.length) return null;

  return {
    title,
    servings: sourceServings ?? 1,
    servingsFromSource: sourceServings != null,
    ingredients,
    steps,
    ...(sections.length ? { sections } : {}),
    photoUrl,
    ...(photoUrlCandidates.length ? { photoUrlCandidates } : {}),
    sourceUrl,
  };
}
