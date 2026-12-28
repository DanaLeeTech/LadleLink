import type { ParsedRecipe, RecipeSection } from "@ladlelink/types";
import { mergeSections } from "@ladlelink/types";
import {
  cleanRecipeText,
  cleanRecipeTitle,
  leadingStepNumber,
  parseIngredientLine,
  parseServingsValue,
  stripStepNumber,
  stripMarkdownEmphasis,
} from "./ingredient-line.js";
import { combineRecipeAmounts } from "./combine-amounts.js";
import { detectRecipeRegion } from "./region-detect.js";

/** "Ingredients", "Ingredients:", "Ingredients List", "🧑‍🍳 Ingredients", "@& Ingredients" (OCR). */
const INGREDIENTS_HEADER = /^(?:[^\p{L}\p{N}]{1,4}\s*)?ingredients?(?:\s+list)?\b[:\s\-–—]*$/iu;
/** "Instructions", "Method:", "Directions", "Steps", "🍽 Instructions", "®. Preparation" (OCR). */
const STEPS_HEADER =
  /^(?:[^\p{L}\p{N}]{1,4}\s*)?(?:instructions?|directions?|method|preparation|steps?)\b[:\s\-–—]*$/iu;
/** Markdown heading: "## Method" → "Method"; ATX closing hashes are dropped. */
const MD_HEADING = /^\s*#{1,6}\s+(.+?)(?:\s+#+)?\s*$/;
const METADATA_LINE =
  /^(prep(?:\s*time)?|bake(?:\s*time)?|cook(?:\s*time)?|total(?:\s*time)?|temperature|temp|servings?|serves|yield|makes)\b/i;
/**
 * Servings metadata lines. "Pour 4 personnes" is French servings text — never a
 * bare "pour", which would swallow steps like "Pour the batter…".
 */
const SERVINGS_LINE = /^(?:servings?|serves|yield|makes)\b|^pour\s+\d+\s+personnes?\b/i;
/** Common bullets plus frequent emoji used as list markers in social captions. */
const BULLET_PREFIX = /^\s*(?:[-*•●◦▪▫✅✔☑☐🥣🥄🧂🍪]|[\u{1F300}-\u{1F9FF}])\s*/u;

const LEADING_QTY = /^(?:\d+\s+\d+\/\d+|\d+\/\d+|[¼½¾⅓⅔⅛⅜⅝⅞]|\d+(?:\.\d+)?)\b/;

const IG_CHROME =
  /^(?:liked by|view (?:all )?(?:\d+ )?comments?|what do you think(?: of this)?\??|add a comment(?:\.\.\.)?|suggested for you|sponsored|follow|following|message|share|save|send|reel|reels|posts?|tagged|original audio|see translation|view replies?|hours? ago|minutes? ago|days? ago|just now|\d+\s*(?:h|m|d|w)$)/i;

const HASHTAG_OR_HANDLE_LINE = /^(?:#\w[\w.]*|\@\w[\w.]*)(?:\s+(?:#\w[\w.]*|\@\w[\w.]*))*$/;
const URL_LINE = /^https?:\/\/\S+$/i;
const PRICING_CHATTER =
  /^(?:that's just|thats just|only\s+\$|approx\.?\s+\$|\$[\d.]+(?:\s*each)?|[\d.]+\s*c(?:ents?)?\s+each)\b/i;

/** Units that often appear after a quantity in ingredient lines (OCR-friendly). */
const UNIT_WORD =
  /\b(?:cups?|tbsps?|tbsp|tsps?|tsp|tablespoons?|teaspoons?|tins?|cans?|jars?|packets?|packages?|oz|ounces?|lbs?|pounds?|kg|g|ml|l|grams?|kilograms?|millilitres?|milliliters?|pints?|quarts?|cloves?|slices?|pinches?)\b/i;

/**
 * Repair common OCR mistakes on recipe lines (½→%, glued units).
 */
export function repairOcrLine(line: string): string {
  let s = line;
  // Unicode ½ / ¼ often become % / 4% in phone screenshots
  s = s.replace(/^%\s+/g, "1/2 ");
  s = s.replace(/(?<=^|\s)%\s+(?=[A-Za-z])/g, "1/2 ");
  s = s.replace(/\b4%\s+/g, "1/4 ");
  s = s.replace(/\b3%\s+/g, "3/4 ");
  s = s.replace(/\b2%\s+/g, "1/2 ");
  s = s.replace(/\b8%\s+/g, "1/8 ");
  // ½ read as "Y2" / "V2" at the start of a line ("Y2 cup warm water")
  s = s.replace(/^\s*[YV]\s*2\s+(?=[A-Za-z])/i, "1/2 ");
  // "1tin" / "2cups" → "1 tin" / "2 cups"
  s = s.replace(
    /(\d)(tins?|cups?|tbsp|tbsps?|tsp|tsps?|cans?|jars?|packets?|packages?|oz|lbs?|kg|mg|ml)\b/gi,
    "$1 $2"
  );
  // "1in condensed milk" — OCR dropped the "t" from "tin"
  s = s.replace(
    /(\d)\s*in\s+(condensed|evaporated|coconut|tomato|soup|beans|chickpeas|tuna)\b/gi,
    "$1 tin $2"
  );
  return s;
}

function normalizeLine(raw: string): string {
  return cleanRecipeText(repairOcrLine(raw.replace(MD_HEADING, "$1").replace(BULLET_PREFIX, "")));
}

function isBlank(line: string): boolean {
  return !line.trim();
}

/** True for status-bar clocks and other weak title candidates. */
export function isWeakTitleCandidate(line: string): boolean {
  // Markdown emphasis wrappers are not part of the title's letters
  const t = line.trim().replace(/^[*_]+|[*_]+$/g, "");
  if (!t) return true;
  if (/^\d{1,2}:\d{2}\b/.test(t)) return true;
  const letters = (t.match(/[A-Za-z]/g) || []).length;
  if (letters < 3) return true;
  if (/^[^A-Za-z0-9]*$/.test(t)) return true;
  // Need at least one real word (filters OCR crumbs like "Rs A")
  if (!/\b[A-Za-z]{3,}\b/.test(t)) return true;
  return false;
}

/**
 * Drop hashtags, @handles, URLs, IG chrome, pricing chatter, OCR junk.
 * `fromHeading` skips the lone-username rule: "# Brownies" is a title, not a handle.
 */
export function isNoiseLine(line: string, fromHeading = false): boolean {
  const t = line.trim();
  if (!t) return true;
  if (HASHTAG_OR_HANDLE_LINE.test(t)) return true;
  if (URL_LINE.test(t)) return true;
  if (IG_CHROME.test(t)) return true;
  if (PRICING_CHATTER.test(t)) return true;
  if (/^\d{1,2}:\d{2}\b/.test(t)) return true;
  if (/^#[\w.\s#]+$/.test(t) && t.includes("#")) return true;
  // A word wrapped in Markdown emphasis is a heading/title, not a username
  if (/^[*_]{1,3}[^*_].*[*_]{1,3}$/.test(t)) return false;
  // Lone Instagram-style username (a handle never ends in a period; prose does)
  if (!fromHeading && /^[a-z0-9._]{3,30}$/i.test(t) && !/\.$/.test(t) && !LEADING_QTY.test(t)) {
    if (!/\b(?:cup|tsp|tbsp|ball|balls|mix|bake|recipe|flour|milk|egg|oat|oats)\b/i.test(t)) {
      return true;
    }
  }
  if (isTitleWithSiteSuffix(t)) return false;
  if (isLowQualityOcrJunk(t)) return true;
  return false;
}

/**
 * Page titles often carry a site suffix ("Pancakes | Woolworths"); the pipe in
 * them is not the OCR/UI junk the line filter is hunting.
 */
function isTitleWithSiteSuffix(line: string): boolean {
  return /^[\p{L}\p{N}][\p{L}\p{N}'’&.\- ]*\s\|\s[\p{L}\p{N}'’&.\- ]+$/u.test(line);
}

function isLowQualityOcrJunk(line: string): boolean {
  const t = line.trim();
  if (t.length < 3) return true;
  const letters = (t.match(/[A-Za-z]/g) || []).length;
  if (letters === 0) return true;
  if (letters / t.length < 0.4 && !UNIT_WORD.test(t) && !LEADING_QTY.test(t)) return true;
  // Short lines with UI/OCR symbols and no measure
  if (t.length < 28 && /[#\[\]|¥©®]/.test(t) && !looksLikeIngredientLine(t) && !UNIT_WORD.test(t)) {
    return true;
  }
  return false;
}

/**
 * True when a line looks like an ingredient (qty/unit parsed, or leading measure).
 */
export function looksLikeIngredientLine(line: string): boolean {
  const t = line.trim();
  if (!t || METADATA_LINE.test(t)) return false;
  if (INGREDIENTS_HEADER.test(t) || STEPS_HEADER.test(t)) return false;
  // Avoid recursion via isNoiseLine → isLowQualityOcrJunk → looksLikeIngredientLine
  if (HASHTAG_OR_HANDLE_LINE.test(t) || URL_LINE.test(t) || IG_CHROME.test(t)) return false;

  const parsed = parseIngredientLine(t);
  const wordCount = t.split(/\s+/).length;
  if (parsed.quantity > 0 || (parsed.unit && parsed.unit.length > 0)) {
    // Bare number + long marketing prose is a caption title, not an ingredient
    // e.g. "28 Milo Weet-Bix Balls for LESS than $5!"
    if (!parsed.unit) {
      if (wordCount > 8) return false;
      if (/[!?]/.test(t)) return false;
      if (/\b(?:for less|recipe|lunchbox|ingredients?|perfect for)\b/i.test(t)) {
        return false;
      }
    }
    if (wordCount > 14 && !parsed.unit) return false;
    return parsed.name.trim().length > 0;
  }

  if (LEADING_QTY.test(t) && parsed.name.trim().length > 0) {
    if (/[!?]/.test(t) || wordCount > 8) return false;
    return true;
  }

  // "salt, to taste" / "Parmesan cheese, shaved, to serve" — a name plus a short
  // prep note is an ingredient even with no quantity.
  if (parsed.notes && parsed.name.trim() && wordCount <= 8 && !/[!?]/.test(t)) {
    return true;
  }

  // OCR-damaged qty but clear unit + short name ("cup desiccated coconut")
  if (
    UNIT_WORD.test(t) &&
    t.split(/\s+/).length <= 10 &&
    !/^(mix|stir|bake|roll|cook|add)\b/i.test(t)
  ) {
    return true;
  }

  return false;
}

function isNumberedStep(line: string): boolean {
  return /^\d+\s*[.):\-]\s+\S/.test(line);
}

/** "For the sauce" / "To the topping" / "To serve" — a group heading, not something you can buy. */
function isBareSubHeading(line: string): boolean {
  if (!/^(?:for\s+(?:the|a|an)|to\s+(?:the|a|an|serve))\b/i.test(line.trim())) return false;
  const parsed = parseIngredientLine(line);
  return parsed.quantity === 0 && !parsed.unit && !parsed.notes;
}

/** Words that mark a short quantity-less line as a group name ("Wet ingredients", "Topping"). */
const SUB_HEADING_WORDS =
  /^(?:wet|dry|remaining|rest|other|main|optional|assembly|assemble|topping|filling|frosting|icing|glaze|dough|batter|crumb|streusel|sauce|dressing|marinade|rub|spice mix|garnish|decorat\w*|coating|syrup|ganache|cream|base|crust|pastry|shell|salsa|dip|broth|stock|soup)\b/i;

function isSubHeadingLike(line: string): boolean {
  const t = line.trim();
  if (!t || t.length > 60) return false;
  if (isNoiseLine(t, true)) return false;
  if (INGREDIENTS_HEADER.test(t) || STEPS_HEADER.test(t)) return false;
  if (isNumberedStep(t)) return false;
  if (/\d/.test(t)) return false;
  const parsed = parseIngredientLine(t);
  if (parsed.quantity > 0 || parsed.unit) return false;
  if (t.endsWith(":")) return true;
  if (isBareSubHeading(t)) return true;
  if (t.split(/\s+/).length > 6) return false;
  if (/[.!?]$/.test(t)) return false;
  return SUB_HEADING_WORDS.test(t) || /\bingredients?$/i.test(t);
}

function headingTitle(line: string): string {
  return line
    .trim()
    .replace(/[:\s]+$/g, "")
    .trim();
}

/** Short label-shaped line, not a sentence or quantity line. */
function isMethodHeadingShape(line: string): boolean {
  const t = line.trim();
  if (!t || t.length > 60) return false;
  if (isNoiseLine(t, true)) return false;
  if (INGREDIENTS_HEADER.test(t) || STEPS_HEADER.test(t)) return false;
  if (isNumberedStep(t)) return false;
  if (/\d/.test(t)) return false;
  if (/[.!?]$/.test(t)) return false;
  if (t.split(/\s+/).length > 6) return false;
  const parsed = parseIngredientLine(t);
  if (parsed.quantity > 0 || parsed.unit) return false;
  return true;
}

/** Pasted method label ("Make the batter", "Bake") when a numbered step follows it. */
function isMethodSubHeading(line: string, nextLine: string | undefined): boolean {
  if (!nextLine || !isNumberedStep(nextLine)) return false;
  return isMethodHeadingShape(line);
}

/**
 * Turn sub-heading lines inside an ingredient or step block into sections, keeping
 * the remaining item lines in order. Conservative: a heading only counts when an
 * item line follows it.
 */
function extractLineSections(
  kind: "ingredients" | "steps",
  lines: string[]
): { lines: string[]; sections: RecipeSection[] } {
  const nextContentLine = (from: number): string | undefined => {
    for (let j = from; j < lines.length; j++) {
      if (lines[j]!.trim()) return lines[j];
    }
    return undefined;
  };
  const isHeadingAt = (index: number): boolean => {
    const line = lines[index]!;
    if (isSubHeadingLike(line)) return true;
    if (kind !== "steps") return false;
    return isMethodSubHeading(line, nextContentLine(index + 1));
  };
  const itemLines: string[] = [];
  const marks: { at: number; title: string }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (isHeadingAt(i)) {
      let followedByItem = false;
      for (let j = i + 1; j < lines.length; j++) {
        const next = lines[j]!;
        if (!next.trim()) continue;
        followedByItem = !isHeadingAt(j);
        break;
      }
      const title = headingTitle(line);
      if (title) {
        if (followedByItem) marks.push({ at: itemLines.length, title });
        continue;
      }
    }
    itemLines.push(line);
  }
  const groups: { title: string | null; items: string[]; start?: number }[] = [];
  let start = 0;
  let title: string | null = null;
  for (const mark of marks) {
    if (mark.at > start) groups.push({ title, items: itemLines.slice(start, mark.at) });
    title = mark.title;
    start = mark.at;
  }
  groups.push({ title, items: itemLines.slice(start) });
  const nonEmpty = groups.filter((group) => group.items.length > 0);
  if (nonEmpty.length > 1) {
    const placeholder = kind === "ingredients" ? "Ingredients" : "Method";
    nonEmpty.forEach((group, index) => {
      if (!group.title) group.title = index === 0 ? placeholder : `Section ${index + 1}`;
    });
  }
  if (kind === "steps") {
    for (const group of nonEmpty) {
      for (const line of group.items) {
        const number = leadingStepNumber(line);
        if (number != null) {
          group.start = number;
          break;
        }
      }
    }
  }
  const merged = mergeSections(kind, nonEmpty);
  return { lines: itemLines, sections: merged.sections };
}

/** Drop leading Markdown emphasis so "**Serves:** 4" reads like "Serves: 4". */
function plainMetadataLine(line: string): string {
  return line.replace(/^[*_\s]+/, "").replace(/[*_]+(?=\s*:)/g, "");
}

function findServingsRaw(lines: string[]): string | undefined {
  for (const raw of lines) {
    const line = plainMetadataLine(raw);
    if (SERVINGS_LINE.test(line) && !PRICING_CHATTER.test(line)) return line;
  }
  return undefined;
}

function coalesceStepLines(lines: string[]): string[] {
  const out: string[] = [];
  for (const line of lines) {
    if (
      out.length &&
      /^[a-z]/.test(line) &&
      !looksLikeIngredientLine(line) &&
      !isNumberedStep(line) &&
      !STEPS_HEADER.test(line)
    ) {
      out[out.length - 1] = `${out[out.length - 1]} ${line}`;
    } else {
      out.push(line);
    }
  }
  return out;
}

/**
 * Split body lines into ingredients then steps when there is no Steps header.
 * With `authoritative` (a real Ingredients header was found) the list runs until a
 * steps heading or numbered step: quantity-less entries like "Olives" stay ingredients.
 */
function splitIngredientsAndSteps(
  body: string[],
  authoritative = false
): {
  ingredientLines: string[];
  stepLines: string[];
} {
  const ingredientLines: string[] = [];
  const stepLines: string[] = [];
  let inSteps = false;

  for (const line of body) {
    if (isBlank(line) || INGREDIENTS_HEADER.test(line)) continue;
    if (isNoiseLine(line, !inSteps && authoritative)) continue;
    if (METADATA_LINE.test(line) && SERVINGS_LINE.test(line)) continue;
    if (METADATA_LINE.test(line) && !looksLikeIngredientLine(line)) {
      if (!inSteps) continue;
    }

    if (!inSteps) {
      if (STEPS_HEADER.test(line)) {
        inSteps = true;
        continue;
      }
      if (authoritative && isSubHeadingLike(line)) {
        ingredientLines.push(line);
        continue;
      }
      if (
        isNumberedStep(line) ||
        (!authoritative && !looksLikeIngredientLine(line) && ingredientLines.length > 0)
      ) {
        inSteps = true;
        stepLines.push(line);
        continue;
      }
      if (looksLikeIngredientLine(line)) {
        ingredientLines.push(line);
        continue;
      }
      if (ingredientLines.length === 0) continue;
      inSteps = true;
      stepLines.push(line);
      continue;
    }

    if (STEPS_HEADER.test(line)) continue;
    if (METADATA_LINE.test(line) && SERVINGS_LINE.test(line)) continue;
    if (isNoiseLine(line)) continue;
    stepLines.push(line);
  }

  return { ingredientLines, stepLines };
}

/**
 * Parse a pasted plain-text recipe into a ParsedRecipe.
 * Supports structured headers and social-caption styles (loose headers,
 * freeform method, hashtags / chrome noise, common OCR repairs).
 */
export function parseRecipeText(text: string): ParsedRecipe {
  const rawLines = text.replace(/\r\n?/g, "\n").split("\n");
  const lines = rawLines.map(normalizeLine);

  // A Markdown heading ("# Chilli Prawns") names the recipe ahead of intro prose.
  const headingTitle = rawLines
    .map((raw) => MD_HEADING.exec(raw)?.[1])
    .map((raw) => (raw ? cleanRecipeText(repairOcrLine(raw)) : raw))
    .find(
      (candidate): candidate is string =>
        !!candidate &&
        !INGREDIENTS_HEADER.test(candidate) &&
        !STEPS_HEADER.test(candidate) &&
        !METADATA_LINE.test(candidate) &&
        !isNoiseLine(candidate, true) &&
        !isWeakTitleCandidate(candidate)
    );

  let ingredientsIdx = -1;
  let stepsIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ingredientsIdx < 0 && INGREDIENTS_HEADER.test(line)) {
      ingredientsIdx = i;
      continue;
    }
    if (ingredientsIdx >= 0 && stepsIdx < 0 && STEPS_HEADER.test(line)) {
      stepsIdx = i;
      break;
    }
  }

  const noteLines: string[] = [];
  let title = "";

  const preambleEnd = ingredientsIdx >= 0 ? ingredientsIdx : -1;
  const preamble =
    preambleEnd >= 0
      ? lines.slice(0, preambleEnd).filter((l) => !isBlank(l) && !isNoiseLine(l))
      : [];

  for (const line of preamble) {
    if (METADATA_LINE.test(line)) {
      noteLines.push(line);
      continue;
    }
    if (!title && !isWeakTitleCandidate(line) && !looksLikeIngredientLine(line)) {
      title = line;
    }
  }

  let ingredientLines: string[];
  let stepLines: string[];
  let ingredientSections: RecipeSection[] = [];
  let stepSections: RecipeSection[] = [];

  if (ingredientsIdx >= 0 && stepsIdx >= 0) {
    ingredientLines = lines.slice(ingredientsIdx + 1, stepsIdx).filter(
      (l) =>
        !isBlank(l) &&
        !INGREDIENTS_HEADER.test(l) &&
        // A real ingredient list keeps short quantity-less entries ("Olives").
        !isNoiseLine(l, true) &&
        !METADATA_LINE.test(l)
    );
    stepLines = lines
      .slice(stepsIdx + 1)
      .filter((l) => !isBlank(l) && !STEPS_HEADER.test(l) && !isNoiseLine(l));
  } else if (ingredientsIdx >= 0) {
    const body = lines.slice(ingredientsIdx + 1);
    const split = splitIngredientsAndSteps(body, true);
    ingredientLines = split.ingredientLines;
    stepLines = split.stepLines;
  } else {
    const usable = lines.filter((l) => !isBlank(l));
    let start = 0;
    for (let i = 0; i < usable.length; i++) {
      const line = usable[i];
      if (isNoiseLine(line)) continue;
      if (METADATA_LINE.test(line)) {
        noteLines.push(line);
        continue;
      }
      if (!title) {
        if (looksLikeIngredientLine(line)) {
          start = i;
          break;
        }
        if (isWeakTitleCandidate(line)) continue;
        title = line;
        start = i + 1;
        while (start < usable.length) {
          const next = usable[start];
          if (isNoiseLine(next) || METADATA_LINE.test(next)) {
            if (METADATA_LINE.test(next)) noteLines.push(next);
            start++;
            continue;
          }
          if (looksLikeIngredientLine(next) || isNumberedStep(next) || STEPS_HEADER.test(next)) {
            break;
          }
          start++;
        }
        break;
      }
    }

    const body = usable.slice(start).filter((l) => !isNoiseLine(l));
    const split = splitIngredientsAndSteps(body);
    ingredientLines = split.ingredientLines;
    stepLines = split.stepLines;
  }

  // Inside an explicit Ingredients section the list is authoritative: keep lines as
  // written, turning group sub-headings into sections instead of ingredient rows.
  const inIngredientsSection = ingredientsIdx >= 0;
  if (inIngredientsSection) {
    const extracted = extractLineSections("ingredients", ingredientLines);
    ingredientLines = extracted.lines;
    ingredientSections = extracted.sections;
  }
  const extractedSteps = extractLineSections("steps", stepLines);
  stepLines = coalesceStepLines(extractedSteps.lines);
  stepSections = extractedSteps.sections;

  const candidateLines = inIngredientsSection
    ? ingredientLines
    : ingredientLines.some((l) => looksLikeIngredientLine(l))
      ? ingredientLines.filter((l) => looksLikeIngredientLine(l))
      : ingredientLines;

  const ingredients = candidateLines
    .map((line) => stripMarkdownEmphasis(line))
    .map(parseIngredientLine)
    .map((ing) =>
      ing.notes
        ? {
            ...ing,
            notes: stripMarkdownEmphasis(ing.notes)
              .replace(/\s*\*\s*/g, " ")
              .replace(/\s+/g, " ")
              .trim(),
          }
        : ing
    )
    .filter((ing) => ing.name.trim().length > 0);

  if (!ingredients.length) {
    throw new Error("Could not extract ingredients from this text");
  }

  const steps = stepLines
    .filter((l) => !isNoiseLine(l) && !SERVINGS_LINE.test(l))
    .map(stripStepNumber)
    .map(cleanRecipeText)
    .map(stripMarkdownEmphasis)
    .map((step) => step.trim())
    .filter(Boolean);

  const servingsRaw = findServingsRaw(lines) ?? findServingsRaw(noteLines);

  for (const line of lines) {
    if (METADATA_LINE.test(line) && !noteLines.includes(line) && !isNoiseLine(line)) {
      if (SERVINGS_LINE.test(line) || /time|temp/i.test(line)) {
        noteLines.push(line);
      }
    }
  }

  // Strip trailing OCR/social crumbs on titles ("… $5! @ #4")
  const cleanedTitle = cleanRecipeTitle(
    (headingTitle || title || "Untitled recipe").replace(/\s*[@#][\s#\d!?.]*$/g, "")
  ).trim();

  const sections = [...ingredientSections, ...stepSections];
  const sourceServings = parseServingsValue(servingsRaw);
  const recipe: ParsedRecipe = {
    title: cleanedTitle || "Untitled recipe",
    servings: sourceServings ?? 1,
    servingsFromSource: sourceServings != null,
    ingredients,
    steps,
    ...(sections.length ? { sections } : {}),
    notes: noteLines.length ? noteLines.join("\n") : null,
    sourceUrl: "",
  };
  // Pasted text and OCR have no page markup: detect from units and words only.
  try {
    recipe.regionDetection = detectRecipeRegion({
      ingredients,
      steps,
      notes: recipe.notes,
      title: recipe.title,
    });
  } catch {
    recipe.regionDetection = {
      region: null,
      country: null,
      confidence: "none",
      reasons: [],
    };
  }
  try {
    combineRecipeAmounts(
      recipe,
      recipe.regionDetection.confidence !== "none" && recipe.regionDetection.region
        ? recipe.regionDetection.region
        : "metric"
    );
  } catch {
    // Amount combining is best-effort and must never fail an import.
  }
  return recipe;
}

/** Rough quality score for choosing among OCR candidates. */
export function scoreParsedRecipe(recipe: ParsedRecipe): number {
  let score = recipe.ingredients.length * 10;
  score += Math.min(recipe.steps.length, 5) * 3;
  const title = recipe.title || "";
  if (title && title !== "Untitled recipe") {
    if (isWeakTitleCandidate(title) || looksLikeIngredientLine(title)) {
      score -= 12;
    } else {
      score += 8;
      // Prefer longer descriptive titles (social captions)
      if (title.length >= 20) score += 4;
    }
  }
  if (recipe.servings > 1) score += 2;
  // Prefer ingredients that have a real quantity
  score += recipe.ingredients.filter((i) => i.quantity > 0).length * 2;
  // Prefer a real method sentence over leftover ingredient fragments as steps
  if (recipe.steps.some((s) => s.length > 40)) score += 4;
  return score;
}
