import * as cheerio from "cheerio";
import type { Ingredient, RecipeSection } from "@ladlelink/types";
import { mergeSections, normaliseSections, splitBySection } from "@ladlelink/types";
import {
  cleanRecipeText,
  leadingStepNumber,
  parseIngredientLine,
  stripStepNumber,
} from "./ingredient-line.js";

export interface RawSectionGroup {
  title: string | null;
  items: string[];
  start?: number;
}

type CheerioAPI = cheerio.CheerioAPI;
type CheerioEl = ReturnType<CheerioAPI>;

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function sectionTitle(value: string): string | null {
  const title = collapse(cleanRecipeText(value));
  if (!title || title.length > 80) return null;
  if (/^(?:ingredients?|instructions?|directions?|method|steps?)$/i.test(title)) return null;
  return title;
}

const COMPARABLE_FRACTIONS: Record<string, string> = {
  "¼": "1/4",
  "½": "1/2",
  "¾": "3/4",
  "⅓": "1/3",
  "⅔": "2/3",
  "⅛": "1/8",
  "⅜": "3/8",
  "⅝": "5/8",
  "⅞": "7/8",
};

function comparable(value: string): string {
  return collapse(value)
    .toLowerCase()
    .replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g, (char) => COMPARABLE_FRACTIONS[char] ?? char)
    .replace(/[.,;:]+$/g, "")
    .trim();
}

/** Names line up even when one side keeps a weight/parenthetical the other strips. */
function ingredientComparable(value: string): string {
  let text = collapse(value);
  let previous = "";
  while (text !== previous) {
    previous = text;
    text = text.replace(/\s*\([^()]*\)/g, " ");
  }
  return comparable(text);
}

function classTokens($el: CheerioEl): string[] {
  return ($el.attr("class") ?? "").toLowerCase().split(/\s+/).filter(Boolean);
}

function looksLikeGroupClass($el: CheerioEl): boolean {
  return classTokens($el).some(
    (token) =>
      token === "group" ||
      token === "heading" ||
      /(?:^|[-_])group[-_]?(?:name|title|heading)(?:$|[-_])/.test(token) ||
      token.endsWith("-group") ||
      token.startsWith("group-")
  );
}

function headingText($: CheerioAPI, $el: CheerioEl): string | null {
  if ($el.is("h3, h4, h5, h6")) return sectionTitle($el.text());
  if ($el.is("p") || $el.is("li")) {
    const $children = $el.children();
    if ($children.length === 1) {
      const $only = $children.first();
      if ($only.is("strong, b") && collapse($el.text()) === collapse($only.text())) {
        return sectionTitle($only.text());
      }
    }
    if ($el.is("li") && /group|heading/i.test($el.attr("class") ?? "")) {
      return sectionTitle(itemText($, $el));
    }
  }
  if (
    looksLikeGroupClass($el) &&
    !$el.find("ul, ol, li").length &&
    !$el.is("div:has(> ul), div:has(> ol)")
  ) {
    return sectionTitle(itemText($, $el));
  }
  return null;
}

function itemText($: CheerioAPI, $el: CheerioEl): string {
  const $copy = $el.clone();
  $copy
    .find(
      ".wprm-checkbox-container, .sr-only, .screen-reader-text, script, style, button, .tick-circle"
    )
    .remove();
  return collapse($copy.text());
}

/** Positive `<ol start>` / `<li value>` / leading step number, else 1 for a new list. */
function listStart($: CheerioAPI, $list: CheerioEl, firstLine: string): number {
  const parse = (value: string | undefined): number | undefined => {
    const n = Number(value);
    return Number.isInteger(n) && n > 0 ? n : undefined;
  };
  return (
    parse($list.attr("start")) ??
    parse($list.children("li").first().attr("value")) ??
    leadingStepNumber(firstLine) ??
    1
  );
}

/** Walk a container in document order, grouping lists under headings / in-list headings. */
function walkHeadingLists(
  $: CheerioAPI,
  $container: CheerioEl,
  kind: "ingredients" | "steps" = "ingredients"
): RawSectionGroup[] {
  const groups: RawSectionGroup[] = [];
  let title: string | null = null;
  let items: string[] = [];
  let groupStart: number | undefined;

  const flush = () => {
    if (items.length) {
      groups.push({
        title,
        items,
        ...(kind === "steps" && groupStart != null ? { start: groupStart } : {}),
      });
      items = [];
      title = null;
      groupStart = undefined;
    }
  };

  const addList = ($list: CheerioEl) => {
    let listItems: string[] = [];
    let first = true;
    $list.children().each((_, child) => {
      const $child = $(child);
      const heading = headingText($, $child);
      if (heading) {
        if (listItems.length) {
          if (kind === "steps" && groupStart == null) {
            groupStart = listStart($, $list, listItems[0]!);
          }
          items.push(...listItems);
          listItems = [];
        }
        flush();
        title = heading;
        first = true;
        return;
      }
      if (!$child.is("li")) return;
      const line = itemText($, $child);
      if (!line) return;
      if (first && kind === "steps" && groupStart == null) {
        groupStart = listStart($, $list, line);
      }
      first = false;
      listItems.push(line);
    });
    if (listItems.length) {
      items.push(...listItems);
    }
  };

  const walk = ($parent: CheerioEl) => {
    $parent.children().each((_, child) => {
      const $child = $(child);
      if ($child.is("ul, ol")) {
        addList($child);
        return;
      }
      if (
        $child.is(
          "script, style, nav, footer, aside, form, .tasty-recipes-ingredients-header, .tasty-recipes-instructions-header, .wprm-recipe-template-chic-print-button, button"
        )
      ) {
        return;
      }
      const heading = headingText($, $child);
      if (heading) {
        flush();
        title = heading;
        return;
      }
      if ($child.is("li, p")) return;
      walk($child);
    });
  };

  walk($container);
  flush();
  return groups;
}

function findWprmCard($: CheerioAPI, title: string): CheerioEl | null {
  const containers = $(".wprm-recipe-container");
  const cards = (containers.length ? containers : $(".wprm-recipe")).toArray();
  if (!cards.length) return null;
  if (cards.length === 1) return $(cards[0]!);
  const wanted = comparable(title);
  for (const card of cards) {
    const $card = $(card);
    const name = collapse(
      $card.find(".wprm-recipe-name").first().text() || $card.find("h2, h3").first().text()
    );
    if (comparable(name) === wanted) return $card;
  }
  return null;
}

function wprmIngredientGroups($: CheerioAPI, $card: CheerioEl): RawSectionGroup[] {
  const $container = $card.find(".wprm-recipe-ingredients-container").first();
  if (!$container.length) return [];
  const groups: RawSectionGroup[] = [];
  let title: string | null = null;
  let items: string[] = [];
  let sawHeading = false;

  const flush = () => {
    if (items.length) {
      groups.push({ title, items });
      items = [];
    }
  };

  const walk = ($parent: CheerioEl) => {
    $parent.children().each((_, child) => {
      const $child = $(child);
      if ($child.hasClass("wprm-recipe-ingredient-group-name")) {
        flush();
        title = sectionTitle($child.text());
        sawHeading = true;
        return;
      }
      if ($child.is("li.wprm-recipe-ingredient")) {
        const $copy = $child.clone();
        $copy.find(".wprm-checkbox-container").remove();
        const line = collapse($copy.text());
        if (line) items.push(line);
        return;
      }
      if ($child.find(".wprm-recipe-ingredient-group-name, li.wprm-recipe-ingredient").length) {
        walk($child);
      }
    });
  };
  walk($container);
  flush();
  if (!groups.length && sawHeading) return [];
  return groups;
}

function wprmInstructionGroups($: CheerioAPI, $card: CheerioEl): RawSectionGroup[] {
  const $container = $card.find(".wprm-recipe-instructions-container").first();
  if (!$container.length) return [];
  const groups: RawSectionGroup[] = [];
  let title: string | null = null;
  let items: string[] = [];
  let sawHeading = false;

  const flush = () => {
    if (items.length) {
      groups.push({ title, items, start: leadingStepNumber(items[0] ?? "") ?? 1 });
      items = [];
    }
  };

  const stepText = ($li: CheerioEl): string => {
    const $copy = $li.clone();
    $copy.find(".wprm-recipe-instruction-ingredients, .wprm-recipe-instruction-media").remove();
    const $text = $copy.find(".wprm-recipe-instruction-text").first();
    return collapse(($text.length ? $text : $copy).text());
  };

  const walk = ($parent: CheerioEl) => {
    $parent.children().each((_, child) => {
      const $child = $(child);
      if ($child.hasClass("wprm-recipe-instruction-group-name")) {
        flush();
        title = sectionTitle($child.text());
        sawHeading = true;
        return;
      }
      if ($child.is("li.wprm-recipe-instruction")) {
        const line = stepText($child);
        if (line) items.push(line);
        return;
      }
      if ($child.find(".wprm-recipe-instruction-group-name, li.wprm-recipe-instruction").length) {
        walk($child);
      }
    });
  };
  walk($container);
  flush();
  if (!groups.length && sawHeading) return [];
  return groups;
}

function tastyIngredientGroups($: CheerioAPI, title: string): RawSectionGroup[] {
  const $root = $(".tasty-recipes-ingredients-body").first();
  const $container = $root.length ? $root : $(".tasty-recipes-ingredients").first();
  if (!$container.length) return [];
  const $card = $container.closest(".tasty-recipes");
  if ($card.length && collapse($card.find(".tasty-recipes-title, h2").first().text())) {
    const name = collapse($card.find(".tasty-recipes-title, h2").first().text());
    if (comparable(name) !== comparable(title)) return [];
  }
  return walkHeadingLists($, $container, "ingredients");
}

function tastyInstructionGroups($: CheerioAPI, title: string): RawSectionGroup[] {
  const $root = $(".tasty-recipes-instructions-body").first();
  const $container = $root.length ? $root : $(".tasty-recipes-instructions").first();
  if (!$container.length) return [];
  const $card = $container.closest(".tasty-recipes");
  if ($card.length && collapse($card.find(".tasty-recipes-title, h2").first().text())) {
    const name = collapse($card.find(".tasty-recipes-title, h2").first().text());
    if (comparable(name) !== comparable(title)) return [];
  }
  return walkHeadingLists($, $container, "steps");
}

/** Groups from siblings following an "Ingredients" / "Method" heading. */
function groupsAroundHeading(
  $: CheerioAPI,
  start: RegExp,
  stop: RegExp,
  kind: "ingredients" | "steps"
): RawSectionGroup[] {
  const headings = $("h2, h3, h4, h5, h6").toArray();
  for (const el of headings) {
    const $heading = $(el);
    if (!$heading.text().trim() || !start.test(collapse($heading.text()))) continue;
    const $wrap = $("<div></div>");
    let $next = $heading.next();
    while ($next.length) {
      if ($next.is("h1")) break;
      if ($next.is("h2, h3, h4, h5, h6") && stop.test(collapse($next.text()))) break;
      $wrap.append($next.clone());
      $next = $next.next();
    }
    const groups = walkHeadingLists($, $wrap, kind);
    if (groups.some((group) => group.items.length)) return groups;
  }
  return [];
}

/** Plain h3–h6 or in-list sub-headings inside a recipe card or plugin list. */
function plainIngredientGroups($: CheerioAPI): RawSectionGroup[] {
  const candidates = $(
    '.wprm-recipe-ingredients-container, .mv-create-ingredients, .recipe-card-ingredients, .ingredients-list, .ingredients, #ingredients, [class*="recipe-ingredients"], [id*="recipe-ingredients"]'
  ).toArray();
  for (const el of candidates) {
    const groups = walkHeadingLists($, $(el), "ingredients");
    if (groups.some((group) => group.items.length)) return groups;
  }
  return groupsAroundHeading(
    $,
    /^ingredients?\b/i,
    /^(?:method|instructions?|directions?|steps?|notes?|tips?|nutrition|equipment|reviews?|comments?)\b/i,
    "ingredients"
  );
}

function plainInstructionGroups($: CheerioAPI): RawSectionGroup[] {
  const candidates = $(
    '.wprm-recipe-instructions-container, .mv-create-instructions, .recipe-card-directions, .directions-list, .instructions, #instructions, [class*="recipe-instructions"], [id*="recipe-instructions"]'
  ).toArray();
  for (const el of candidates) {
    const groups = walkHeadingLists($, $(el), "steps");
    if (groups.some((group) => group.items.length)) return groups;
  }
  return groupsAroundHeading(
    $,
    /^(?:instructions?|directions?|method|steps?)\b/i,
    /^(?:notes?|tips?|nutrition|equipment|ingredients?|reviews?|comments?)\b/i,
    "steps"
  );
}

function finaliseSections(
  kind: "ingredients" | "steps",
  groups: RawSectionGroup[]
): RecipeSection[] {
  const nonEmpty = groups.filter((group) => group.items.length > 0);
  // A single group is not a split: keep one flat section instead.
  if (nonEmpty.length < 2) return [];
  const placeholder = kind === "ingredients" ? "Ingredients" : "Method";
  nonEmpty.forEach((group, index) => {
    if (!(group.title ?? "").trim()) {
      group.title = index === 0 ? placeholder : `Section ${index + 1}`;
    }
  });
  return mergeSections(
    kind,
    nonEmpty.map((group) => ({
      title: group.title,
      items: group.items,
      ...(kind === "steps" && group.start != null ? { start: group.start } : {}),
    }))
  ).sections;
}

const NAME_STOP_WORDS = new Set([
  "of",
  "the",
  "a",
  "an",
  "and",
  "or",
  "for",
  "to",
  "with",
  "in",
  "on",
  "if",
  "you",
  "have",
  "any",
  "more",
  "about",
  "some",
  "optional",
]);

/** Name tokens after dropping bracketed and comma preparation notes and punctuation. */
function nameTokens(value: string): string[] {
  const base = ingredientComparable(value)
    .split(",")[0]!
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!base) return [];
  return base
    .split(/\s+/)
    .filter((token) => token.length > 1 && !NAME_STOP_WORDS.has(token))
    .map((token) => (token.length > 3 && token.endsWith("s") ? token.slice(0, -1) : token));
}

function namesSimilar(a: string, b: string): boolean {
  const aNorm = ingredientComparable(a)
    .split(",")[0]!
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const bNorm = ingredientComparable(b)
    .split(",")[0]!
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  if (!aNorm || !bNorm) return false;
  if (aNorm === bNorm) return true;
  const aTokens = nameTokens(a);
  const bTokens = nameTokens(b);
  if (!aTokens.length || !bTokens.length) return false;
  const bSet = new Set(bTokens);
  const shared = aTokens.filter((token) => bSet.has(token)).length;
  const containment = shared / Math.min(new Set(aTokens).size, bSet.size);
  return shared > 0 && containment >= 0.5;
}

function ingredientCountsMatch(groups: RawSectionGroup[], ingredients: Ingredient[]): boolean {
  const flat = groups.flatMap((group) => group.items);
  if (flat.length !== ingredients.length) return false;
  return flat.every((line, index) => {
    const parsed = parseIngredientLine(line);
    const name = ingredientComparable(parsed.name);
    return Boolean(name) && namesSimilar(parsed.name, ingredients[index]!.name);
  });
}

function instructionCountsMatch(groups: RawSectionGroup[], steps: string[]): boolean {
  const flat = groups.flatMap((group) => group.items);
  if (flat.length !== steps.length) return false;
  return flat.every((line, index) => {
    const normalised = comparable(stripStepNumber(cleanRecipeText(line)));
    return (
      Boolean(normalised) &&
      normalised === comparable(stripStepNumber(cleanRecipeText(steps[index]!)))
    );
  });
}

/**
 * Read grouped ingredient lists from recipe-plugin markup (WPRM, Tasty, plain
 * card headings) and map them onto the already-parsed ingredient list. Returns
 * null when no card lines up by count and names — the caller keeps one section.
 */
export function extractHtmlIngredientSections(
  html: string,
  title: string,
  ingredients: Ingredient[]
): RecipeSection[] | null {
  if (!ingredients.length) return null;
  const $ = cheerio.load(html);
  const $wprm = findWprmCard($, title);
  const candidates: RawSectionGroup[][] = [];
  if ($wprm) candidates.push(wprmIngredientGroups($, $wprm));
  candidates.push(tastyIngredientGroups($, title));
  candidates.push(plainIngredientGroups($));
  for (const groups of candidates) {
    if (!groups.length) continue;
    if (!ingredientCountsMatch(groups, ingredients)) continue;
    return finaliseSections("ingredients", groups);
  }
  return null;
}

export function extractHtmlInstructionSections(
  html: string,
  title: string,
  steps: string[]
): RecipeSection[] | null {
  if (!steps.length) return null;
  const $ = cheerio.load(html);
  const $wprm = findWprmCard($, title);
  const candidates: RawSectionGroup[][] = [];
  if ($wprm) candidates.push(wprmInstructionGroups($, $wprm));
  candidates.push(tastyInstructionGroups($, title));
  candidates.push(plainInstructionGroups($));
  for (const groups of candidates) {
    if (!groups.length) continue;
    if (!instructionCountsMatch(groups, steps)) continue;
    return finaliseSections("steps", groups);
  }
  return null;
}

/** Heuristic/parser sections: keep titles, give a leading untitled group a neutral title when needed. */
export function finaliseParserSections(
  sections: RecipeSection[] | undefined,
  ingredientCount: number,
  stepCount: number
): RecipeSection[] {
  const clean = normaliseSections(sections, ingredientCount, stepCount);
  const result: RecipeSection[] = [];
  for (const kind of ["ingredients", "steps"] as const) {
    const count = kind === "ingredients" ? ingredientCount : stepCount;
    const groups = splitBySection(kind, Array.from({ length: count }), clean);
    const nonEmpty = groups.filter((group) => group.items.length > 0);
    if (nonEmpty.length > 1) {
      const placeholder = kind === "ingredients" ? "Ingredients" : "Method";
      groups.forEach((group, index) => {
        if (group.items.length && !(group.title ?? "").trim()) {
          group.title = index === 0 ? placeholder : `Section ${index + 1}`;
        }
      });
    }
    const merged = mergeSections(kind, groups);
    for (const section of merged.sections) {
      if (section.title.trim() || (section.kind === "steps" && section.start != null)) {
        result.push(section);
      }
    }
  }
  return result;
}
