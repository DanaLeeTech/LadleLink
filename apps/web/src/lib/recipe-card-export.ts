import type { Ingredient, Recipe, RecipeCardPayload, RecipeSection } from "@ladlelink/types";
import { splitBySection, withStepGroupStarts } from "@ladlelink/types";
import type { ScaledIngredient } from "@ladlelink/scaling";
import { scaleRecipeIngredients } from "@ladlelink/scaling";
import { pluralUnitLabel } from "@ladlelink/units";
import {
  buildRecipeCardPayload,
  injectPngRecipeMetadata,
  planQrParts,
  renderQrPartDataUrl,
} from "./recipe-card-payload";
import {
  CARD_BODY_SIZE,
  CARD_CONTINUED_TITLE_SIZE,
  CARD_SECTION_SIZE,
  CARD_STEP_NUM_SIZE,
  CARD_SUBSECTION_SIZE,
  CARD_TITLE_SIZE,
  drawRecipeCardPage,
  layoutRecipeCardPages,
  type CardSections,
} from "./recipe-card-layout";
import { capitalizeFirst, softenNameCase } from "./ingredient-ui";
import { photoReadUrl } from "./photo-proxy";
import { formatTemperatures, type TempUnit } from "./temperature";

export { RECIPE_CARD_WIDTH } from "./recipe-card-layout";
export const RECIPE_CARD_HEIGHT = 1920;

export type RecipeCardSizeId = "portrait" | "square" | "four-five";

export interface RecipeCardSizeOption {
  id: RecipeCardSizeId;
  label: string;
  width: number;
  height: number;
}

export const RECIPE_CARD_SIZES: RecipeCardSizeOption[] = [
  { id: "portrait", label: "Portrait 9:16", width: 1080, height: 1920 },
  { id: "square", label: "Square 1:1", width: 1080, height: 1080 },
  { id: "four-five", label: "Portrait 4:5", width: 1080, height: 1350 },
];

export const DEFAULT_RECIPE_CARD_SIZE: RecipeCardSizeId = "portrait";

export function recipeCardSize(id: RecipeCardSizeId): RecipeCardSizeOption {
  return RECIPE_CARD_SIZES.find((size) => size.id === id) ?? RECIPE_CARD_SIZES[0]!;
}

export interface RecipeCardColors {
  background: string;
  card: string;
  title: string;
  body: string;
  section: string;
}

export const DEFAULT_RECIPE_CARD_COLORS: RecipeCardColors = {
  background: "#35121f",
  card: "#ffffff",
  title: "#2c2427",
  body: "#2c2427",
  section: "#5a1d34",
};

export function scaledToExportIngredients(scaled: ScaledIngredient[]): Ingredient[] {
  return scaled.map((ing) => {
    const next: Ingredient = {
      quantity: ing.quantity,
      unit: ing.unit,
      name: ing.name,
    };
    if (ing.quantityMax != null) next.quantityMax = ing.quantityMax;
    if (ing.size) next.size = ing.size;
    if (ing.notes) next.notes = ing.notes;
    if (ing.conversionKey) next.conversionKey = ing.conversionKey;
    if (ing.kind) next.kind = ing.kind;
    if (ing.densityGPerMl != null) next.densityGPerMl = ing.densityGPerMl;
    if (ing.unit) next.displayUnit = ing.unit;
    if (ing.combinedFrom) next.combinedFrom = ing.combinedFrom;
    return next;
  });
}

export function formatIngredientLine(ing: ScaledIngredient): string {
  const parts: string[] = [];
  if (ing.displayQuantity) parts.push(ing.displayQuantity);
  if (ing.size) {
    parts.push(parts.length === 0 ? capitalizeFirst(ing.size) : ing.size);
  }
  const unitText = String(ing.unit || "");
  if (unitText && !ing.size) {
    const label = pluralUnitLabel(unitText, ing.quantityMax ?? ing.quantity);
    parts.push(parts.length === 0 ? capitalizeFirst(label) : label);
  }
  const name = softenNameCase(ing.name);
  parts.push(parts.length === 0 ? capitalizeFirst(name) : name);
  if (ing.notes) parts.push(`(${ing.notes})`);
  return parts.join(" ");
}

function exportAuthoredIngredients(recipe: Recipe, servings: number): Ingredient[] {
  const target = servings > 0 ? servings : recipe.servings;
  if (target === recipe.servings) return recipe.ingredients.map((ing) => ({ ...ing }));
  const scaled = scaleRecipeIngredients(recipe.ingredients, recipe.servings, target);
  return scaled.map((ing, index) => {
    const next = scaledToExportIngredients([ing])[0]!;
    if (!recipe.ingredients[index]?.displayUnit) delete next.displayUnit;
    return next;
  });
}

export function buildExportPayload(
  recipe: Recipe,
  _scaled: ScaledIngredient[],
  servings: number
): RecipeCardPayload {
  return buildRecipeCardPayload({
    title: recipe.title,
    servings,
    ingredients: exportAuthoredIngredients(recipe, servings),
    steps: recipe.steps,
    notes: recipe.notes ?? null,
    sourceUrl: recipe.sourceUrl ?? null,
    sections: recipe.sections,
    measurementRegion: recipe.measurementRegion ?? null,
    measurementCountry: recipe.measurementCountry ?? null,
  });
}

/** Render the first QR part of the card set. */
export async function generateQrDataUrl(
  payload: RecipeCardPayload
): Promise<{ dataUrl: string; partCount: number }> {
  const parts = await planQrParts(payload, 1);
  const dataUrl = await renderQrPartDataUrl(parts[0]!);
  return { dataUrl, partCount: parts.length };
}

const CARD_PHOTO_TIMEOUT_MS = 4000;

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load QR image"));
    img.src = src;
  });
}

/** Load the cover photo (remote via the same-origin proxy); null on error/timeout so export never fails. */
function loadCardPhoto(url: string): Promise<HTMLImageElement | null> {
  if (typeof Image === "undefined") return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    const src = photoReadUrl(url);
    if (/^https?:\/\//i.test(src)) img.crossOrigin = "anonymous";
    let settled = false;
    const finish = (value: HTMLImageElement | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), CARD_PHOTO_TIMEOUT_MS);
    img.onload = () => finish(img.naturalWidth || img.width ? img : null);
    img.onerror = () => finish(null);
    img.src = src;
  });
}

async function ensureCardFonts(): Promise<void> {
  const loads = [
    `700 ${CARD_TITLE_SIZE}px Fraunces`,
    `700 ${CARD_CONTINUED_TITLE_SIZE}px Fraunces`,
    `700 ${CARD_SECTION_SIZE}px Fraunces`,
    `700 ${CARD_SUBSECTION_SIZE}px Fraunces`,
    `700 ${CARD_STEP_NUM_SIZE}px Fraunces`,
    `400 ${CARD_BODY_SIZE}px "Source Sans 3"`,
    `400 22px "Source Sans 3"`,
    `400 16px "Source Sans 3"`,
    `600 22px "Source Sans 3"`,
  ];
  await Promise.all(loads.map((font) => document.fonts.load(font)));
  await document.fonts.ready;
}

export interface RenderRecipeCardSetOptions {
  title: string;
  ingredients: string[];
  /** Raw recipe steps; temperatures are formatted with temperatureDefaultUnit. */
  steps: string[];
  sections?: RecipeSection[];
  temperatureDefaultUnit?: TempUnit;
  colors: RecipeCardColors;
  coverPhotoUrl?: string | null;
  payload: RecipeCardPayload;
  size?: RecipeCardSizeId;
  hideQr?: boolean;
}

const HIDE_QR_PREFERENCE_KEY = "ladlelink.cardExport.hideQr";
type PreferenceStorage = Pick<Storage, "getItem" | "setItem">;

function defaultPreferenceStorage(): PreferenceStorage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readHideQrPreference(
  storage: PreferenceStorage | null = defaultPreferenceStorage()
): boolean {
  try {
    return storage?.getItem(HIDE_QR_PREFERENCE_KEY) === "1";
  } catch {
    return false;
  }
}

export function writeHideQrPreference(
  value: boolean,
  storage: PreferenceStorage | null = defaultPreferenceStorage()
): void {
  try {
    storage?.setItem(HIDE_QR_PREFERENCE_KEY, value ? "1" : "0");
  } catch {
    // Storage can be unavailable; the choice still applies for this open dialog.
  }
}

export interface RenderedRecipeCardSet {
  size: RecipeCardSizeId;
  width: number;
  height: number;
  blobs: Blob[];
  partCount: number;
  shrunkStepNumbers: number[];
}

/**
 * Lay out and render a recipe card set: one image per page, driven by the
 * recipe text, with every QR part placed (two side by side on shared pages)
 * and the full recipe in each PNG's tEXt metadata.
 */
export async function renderRecipeCardSet(
  options: RenderRecipeCardSetOptions
): Promise<RenderedRecipeCardSet> {
  const size = recipeCardSize(options.size ?? DEFAULT_RECIPE_CARD_SIZE);
  const steps = options.steps.map((step) =>
    formatTemperatures(step, options.temperatureDefaultUnit)
  );
  const sections = options.sections ?? options.payload.recipe.sections;
  const ingredientGroups = splitBySection("ingredients", options.ingredients, sections);
  const stepGroups = withStepGroupStarts(splitBySection("steps", steps, sections));
  const cardSections: CardSections = {
    ingredients: ingredientGroups.map((group) => ({
      title: group.title,
      items: group.items,
    })),
    steps: stepGroups.map((group) => ({
      title: group.title,
      items: group.items,
      start: group.start,
    })),
  };

  await ensureCardFonts();
  const coverImage = options.coverPhotoUrl ? await loadCardPhoto(options.coverPhotoUrl) : null;

  const measureCanvas = document.createElement("canvas");
  measureCanvas.width = 1;
  measureCanvas.height = 1;
  const measureCtx = measureCanvas.getContext("2d");
  if (!measureCtx) throw new Error("Could not create canvas");
  const measureText = (text: string, font: string) => {
    measureCtx.font = font;
    return measureCtx.measureText(text).width;
  };
  const layoutBase = {
    width: size.width,
    height: size.height,
    title: options.title,
    ingredientGroups: cardSections.ingredients,
    stepGroups: cardSections.steps,
    hasCoverPhoto: Boolean(coverImage),
    measureText,
  };

  let layout: ReturnType<typeof layoutRecipeCardPages>;
  let qrImages: HTMLImageElement[] = [];
  let partCount = 0;
  if (options.hideQr) {
    layout = layoutRecipeCardPages({ ...layoutBase, hideQr: true });
  } else {
    const neededParts = await planQrParts(options.payload, 1);
    layout = layoutRecipeCardPages({ ...layoutBase, qrParts: neededParts.length });
    const parts =
      layout.qrPartCount === neededParts.length
        ? neededParts
        : await planQrParts(options.payload, layout.qrPartCount);
    if (parts.length !== layout.qrPartCount) {
      throw new Error("Could not plan the QR codes for the recipe card set.");
    }
    const qrDataUrls = await Promise.all(parts.map((part) => renderQrPartDataUrl(part)));
    qrImages = await Promise.all(qrDataUrls.map((url) => loadImage(url)));
    partCount = parts.length;
  }

  const blobs: Blob[] = [];
  for (let i = 0; i < layout.pages.length; i++) {
    const page = layout.pages[i]!;
    const canvas = document.createElement("canvas");
    canvas.width = page.width;
    canvas.height = page.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Could not create canvas");
    drawRecipeCardPage(ctx, page, {
      colors: options.colors,
      qrImages,
      coverImage: i === 0 ? coverImage : null,
    });
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encode failed"))), "image/png");
    });
    canvas.width = 0;
    canvas.height = 0;
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const withMeta = injectPngRecipeMetadata(bytes, options.payload);
    blobs.push(new Blob([Uint8Array.from(withMeta)], { type: "image/png" }));
  }

  return {
    size: size.id,
    width: size.width,
    height: size.height,
    blobs,
    partCount,
    shrunkStepNumbers: layout.shrunkStepNumbers,
  };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function cardSlug(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return slug || "recipe";
}

export function slugFilename(title: string): string {
  return `${cardSlug(title)}-card.png`;
}

export function cardImageFilename(title: string, index: number, total: number): string {
  const slug = cardSlug(title);
  return total > 1 ? `${slug}-card-${index + 1}-of-${total}.png` : `${slug}-card.png`;
}

export function cardZipFilename(title: string): string {
  return `${cardSlug(title)}-cards.zip`;
}
