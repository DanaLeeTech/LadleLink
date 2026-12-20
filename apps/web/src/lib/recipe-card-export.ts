import type { Ingredient, Recipe, RecipeCardPayload, RecipeSection } from "@ladlelink/types";
import { splitBySection, withStepGroupStarts } from "@ladlelink/types";
import type { ScaledIngredient } from "@ladlelink/scaling";
import { pluralUnitLabel } from "@ladlelink/units";
import {
  buildRecipeCardPayload,
  encodePayloadForQr,
  injectPngRecipeMetadata,
} from "./recipe-card-payload";
import { capitalizeFirst, softenNameCase } from "./ingredient-ui";
import { photoReadUrl } from "./photo-proxy";
import { formatTemperatures, type TempUnit } from "./temperature";

export const RECIPE_CARD_WIDTH = 1080;
export const RECIPE_CARD_HEIGHT = 1920;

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

export function buildExportPayload(
  recipe: Recipe,
  scaled: ScaledIngredient[],
  servings: number
): RecipeCardPayload {
  return buildRecipeCardPayload({
    title: recipe.title,
    servings,
    ingredients: scaledToExportIngredients(scaled),
    steps: recipe.steps,
    notes: recipe.notes ?? null,
    sourceUrl: recipe.sourceUrl ?? null,
    sections: recipe.sections,
    measurementRegion: recipe.measurementRegion ?? null,
    measurementCountry: recipe.measurementCountry ?? null,
  });
}

export async function generateQrDataUrl(payload: RecipeCardPayload): Promise<{
  dataUrl: string | null;
  truncated: boolean;
  omitted: boolean;
  notice: string | null;
}> {
  const QRCode = (await import("qrcode")).default;
  const candidates = qrPayloadCandidates(payload);
  const levels = ["Q", "M", "L"] as const;
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    const { data, truncated } = await encodePayloadForQr(candidate);
    for (const level of levels) {
      try {
        const dataUrl = await QRCode.toDataURL(data, {
          errorCorrectionLevel: level,
          margin: 2,
          width: 360,
          color: { dark: "#1a1214", light: "#ffffff" },
        });
        const trimmed = index > 0 || truncated;
        return {
          dataUrl,
          truncated: trimmed,
          omitted: false,
          notice: trimmed ? QR_TRIMMED_NOTICE : null,
        };
      } catch {
        // Payload still too large for this error-correction level; try the next.
      }
    }
  }
  return {
    dataUrl: null,
    truncated: true,
    omitted: true,
    notice: QR_OMITTED_NOTICE,
  };
}

export const QR_TRIMMED_NOTICE =
  "This recipe was too long for a full QR code, so optional details were trimmed from the QR — the full recipe is still saved in the PNG file.";
export const QR_OMITTED_NOTICE =
  "This recipe is too long to fit in a QR code — the full recipe is still saved in the PNG file.";

/** QR-only copies: progressively drop non-essential fields; PNG metadata keeps the full payload. */
function qrPayloadCandidates(payload: RecipeCardPayload): RecipeCardPayload[] {
  const candidates: RecipeCardPayload[] = [payload];
  const trims: Array<{
    notes?: boolean;
    sourceUrl?: boolean;
    combinedFrom?: boolean;
    sections?: boolean;
  }> = [
    { notes: true },
    { notes: true, sourceUrl: true },
    { notes: true, sourceUrl: true, combinedFrom: true },
    { notes: true, sourceUrl: true, combinedFrom: true, sections: true },
  ];
  const seen = new Set([JSON.stringify(payload)]);
  for (const trim of trims) {
    const recipe: RecipeCardPayload["recipe"] = { ...payload.recipe };
    if (trim.notes) delete recipe.notes;
    if (trim.sourceUrl) delete recipe.sourceUrl;
    if (trim.combinedFrom) {
      recipe.ingredients = recipe.ingredients.map((ing) => {
        if (!ing.combinedFrom) return ing;
        const copy = { ...ing };
        delete copy.combinedFrom;
        return copy;
      });
    }
    if (trim.sections) delete recipe.sections;
    const candidate: RecipeCardPayload = { ...payload, recipe };
    const key = JSON.stringify(candidate);
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(candidate);
    }
  }
  return candidates;
}

export interface RenderRecipeCardOptions {
  title: string;
  ingredients: string[];
  steps: string[];
  sections?: RecipeSection[];
  /** Same default temperature unit as the reader (e.g. US °F shown as °C). */
  temperatureDefaultUnit?: TempUnit;
  colors: RecipeCardColors;
  /** Null/omitted when the recipe is too long for a QR: the card renders without one. */
  qrDataUrl?: string | null;
  /** Cover photo banner under the title; omitted from the card if it can't load. */
  coverPhotoUrl?: string | null;
  payload: RecipeCardPayload;
  dense?: boolean;
}

const CARD_PHOTO_TIMEOUT_MS = 4000;
const COVER_BANNER_HEIGHT = 300;
const COVER_BANNER_HEIGHT_DENSE = 200;
const COVER_BANNER_GAP = 26;
const COVER_BANNER_GAP_DENSE = 18;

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

function drawCoverImage(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number,
  radius: number
) {
  const iw = img.naturalWidth || img.width;
  const ih = img.naturalHeight || img.height;
  if (!iw || !ih) return;
  ctx.save();
  roundRect(ctx, x, y, w, h, radius);
  ctx.clip();
  const scale = Math.max(w / iw, h / ih);
  const dw = iw * scale;
  const dh = ih * scale;
  ctx.drawImage(img, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  ctx.restore();
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

function wrapText(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length === 0) return [""];
  const lines: string[] = [];
  let current = words[0]!;
  for (let i = 1; i < words.length; i++) {
    const word = words[i]!;
    const test = `${current} ${word}`;
    if (ctx.measureText(test).width <= maxWidth) {
      current = test;
    } else {
      lines.push(current);
      current = word;
    }
  }
  lines.push(current);
  return lines;
}

async function ensureCardFonts(dense: boolean): Promise<void> {
  const titleSize = dense ? 48 : 64;
  const sectionSize = dense ? 28 : 34;
  const bodySize = dense ? 22 : 28;
  const stepNumSize = dense ? 24 : 32;
  await Promise.all([
    document.fonts.load(`700 ${titleSize}px Fraunces`),
    document.fonts.load(`700 ${sectionSize}px Fraunces`),
    document.fonts.load(`700 ${stepNumSize}px Fraunces`),
    document.fonts.load(`400 ${bodySize}px "Source Sans 3"`),
    document.fonts.load(`400 16px "Source Sans 3"`),
  ]);
  await document.fonts.ready;
}

/**
 * Paint the recipe card with Canvas 2D so export layout matches measured text
 * (DOM→image libraries mis-measure Fraunces and cause overlaps).
 */
export async function renderRecipeCardPng(options: RenderRecipeCardOptions): Promise<Blob> {
  const dense = Boolean(options.dense);
  const steps = options.steps.map((step) =>
    formatTemperatures(step, options.temperatureDefaultUnit)
  );
  const sections = options.sections ?? options.payload.recipe.sections;
  const ingredientGroups = splitBySection("ingredients", options.ingredients, sections);
  const stepGroups = withStepGroupStarts(splitBySection("steps", steps, sections));
  await ensureCardFonts(dense);
  const [qrImage, coverImage] = await Promise.all([
    options.qrDataUrl ? loadImage(options.qrDataUrl) : Promise.resolve(null),
    options.coverPhotoUrl ? loadCardPhoto(options.coverPhotoUrl) : Promise.resolve(null),
  ]);

  const outerPadX = 52;
  const outerPadY = 56;
  const cardPadX = 52;
  const cardPadTop = 56;
  const cardPadBottom = 48;
  const cardRadius = 28;
  const qrSize = dense ? 260 : 320;
  const qrGap = 52;
  const qrCaption = "Import into LadleLink";
  const qrCaptionSize = dense ? 14 : 16;
  const qrCaptionGap = 8;

  const titleSize = dense ? 48 : 64;
  const sectionSize = dense ? 28 : 34;
  const bodySize = dense ? 22 : 28;
  const stepNumSize = dense ? 24 : 32;
  const titleLine = titleSize * 1.2;
  const sectionLine = sectionSize * 1.25;
  const bodyLine = bodySize * 1.4;
  const titleMarginBottom = dense ? 16 : 28;
  const coverHeight = dense ? COVER_BANNER_HEIGHT_DENSE : COVER_BANNER_HEIGHT;
  const coverGap = dense ? COVER_BANNER_GAP_DENSE : COVER_BANNER_GAP;
  const sectionMarginTop = dense ? 14 : 24;
  const sectionMarginBottom = dense ? 8 : 12;
  const ingredientGap = dense ? 6 : 10;
  const stepGap = dense ? 8 : 12;
  const stepNumCol = 48;
  const subSectionSize = dense ? 20 : 24;
  const subSectionLine = subSectionSize * 1.3;
  const subSectionMarginTop = dense ? 8 : 12;
  const subSectionMarginBottom = dense ? 3 : 4;
  const subSectionFont = `700 ${subSectionSize}px Fraunces, Georgia, serif`;
  const bodyFont = `400 ${bodySize}px "Source Sans 3", sans-serif`;

  const canvas = document.createElement("canvas");
  canvas.width = RECIPE_CARD_WIDTH;
  canvas.height = RECIPE_CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not create canvas");

  const cardW = RECIPE_CARD_WIDTH - outerPadX * 2;
  const innerW = cardW - cardPadX * 2;
  const qrBlockW = qrImage ? qrSize : 0;
  const ingredientColW = Math.max(120, innerW - qrBlockW - (qrImage ? qrGap : 0));

  // ——— Measure content height ———
  ctx.font = `700 ${titleSize}px Fraunces, Georgia, serif`;
  const titleLines = wrapText(ctx, options.title, innerW);
  let contentH = titleLines.length * titleLine + titleMarginBottom;
  if (coverImage) contentH += coverHeight + coverGap;

  contentH += sectionMarginTop + sectionLine + sectionMarginBottom;

  ctx.font = bodyFont;
  let ingredientBlockH = 0;
  for (let gi = 0; gi < ingredientGroups.length; gi++) {
    const group = ingredientGroups[gi]!;
    if (!group.items.length) continue;
    if (group.title) {
      if (ingredientBlockH > 0) ingredientBlockH += subSectionMarginTop;
      ctx.font = subSectionFont;
      const headingLines = wrapText(ctx, group.title, ingredientColW);
      ingredientBlockH += headingLines.length * subSectionLine + subSectionMarginBottom;
      ctx.font = bodyFont;
    }
    for (let i = 0; i < group.items.length; i++) {
      const lines = wrapText(ctx, group.items[i]!, ingredientColW);
      ingredientBlockH += lines.length * bodyLine;
      if (i < group.items.length - 1) ingredientBlockH += ingredientGap;
    }
  }
  const qrBlockH = qrImage ? qrSize + qrCaptionGap + qrCaptionSize * 1.2 : 0;
  contentH += qrImage ? Math.max(ingredientBlockH, qrBlockH) : ingredientBlockH;

  contentH += sectionMarginTop + sectionLine + sectionMarginBottom;

  ctx.font = bodyFont;
  const stepTextW = innerW - stepNumCol;
  let measuredSteps = 0;
  for (const group of stepGroups) {
    if (!group.items.length) continue;
    if (group.title) {
      if (measuredSteps > 0) contentH += subSectionMarginTop;
      ctx.font = subSectionFont;
      const headingLines = wrapText(ctx, group.title, innerW);
      contentH += headingLines.length * subSectionLine + subSectionMarginBottom;
      ctx.font = bodyFont;
    }
    for (const item of group.items) {
      measuredSteps++;
      const lines = wrapText(ctx, item, stepTextW);
      contentH += Math.max(stepNumSize * 1.4, lines.length * bodyLine);
      if (measuredSteps < steps.length) contentH += stepGap;
    }
  }

  const cardH = Math.min(RECIPE_CARD_HEIGHT - outerPadY * 2, cardPadTop + contentH + cardPadBottom);
  const cardX = outerPadX;
  const cardY = (RECIPE_CARD_HEIGHT - cardH) / 2;

  // ——— Paint ———
  ctx.fillStyle = options.colors.background;
  ctx.fillRect(0, 0, RECIPE_CARD_WIDTH, RECIPE_CARD_HEIGHT);

  ctx.save();
  ctx.shadowColor = "rgba(42, 20, 28, 0.18)";
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = options.colors.card;
  roundRect(ctx, cardX, cardY, cardW, cardH, cardRadius);
  ctx.fill();
  ctx.restore();

  // Clip to card for safety
  ctx.save();
  roundRect(ctx, cardX, cardY, cardW, cardH, cardRadius);
  ctx.clip();

  let y = cardY + cardPadTop;
  const textLeft = cardX + cardPadX;

  ctx.fillStyle = options.colors.title;
  ctx.font = `700 ${titleSize}px Fraunces, Georgia, serif`;
  ctx.textBaseline = "top";
  for (const line of titleLines) {
    ctx.fillText(line, textLeft, y);
    y += titleLine;
  }
  y += titleMarginBottom;
  if (coverImage) {
    drawCoverImage(ctx, coverImage, textLeft, y, innerW, coverHeight, 20);
    y += coverHeight + coverGap;
  }

  y += sectionMarginTop;
  ctx.fillStyle = options.colors.section;
  ctx.font = `700 ${sectionSize}px Fraunces, Georgia, serif`;
  ctx.fillText("Ingredients", textLeft, y);
  y += sectionLine + sectionMarginBottom;

  const ingredientsTop = y;
  ctx.fillStyle = options.colors.body;
  ctx.font = bodyFont;
  let ingY = ingredientsTop;
  for (let gi = 0; gi < ingredientGroups.length; gi++) {
    const group = ingredientGroups[gi]!;
    if (!group.items.length) continue;
    if (group.title) {
      if (ingY > ingredientsTop) ingY += subSectionMarginTop;
      ctx.fillStyle = options.colors.section;
      ctx.font = subSectionFont;
      const headingLines = wrapText(ctx, group.title, ingredientColW);
      for (const line of headingLines) {
        ctx.fillText(line, textLeft, ingY);
        ingY += subSectionLine;
      }
      ingY += subSectionMarginBottom;
      ctx.fillStyle = options.colors.body;
      ctx.font = bodyFont;
    }
    for (let i = 0; i < group.items.length; i++) {
      const lines = wrapText(ctx, group.items[i]!, ingredientColW);
      for (const line of lines) {
        ctx.fillText(line, textLeft, ingY);
        ingY += bodyLine;
      }
      if (i < group.items.length - 1) ingY += ingredientGap;
    }
  }

  if (qrImage) {
    const qrX = textLeft + ingredientColW + qrGap;
    const qrY = ingredientsTop;
    ctx.drawImage(qrImage, qrX, qrY, qrSize, qrSize);
    ctx.fillStyle = options.colors.body;
    ctx.font = `400 ${qrCaptionSize}px "Source Sans 3", sans-serif`;
    ctx.textAlign = "center";
    ctx.fillText(qrCaption, qrX + qrSize / 2, qrY + qrSize + qrCaptionGap);
    ctx.textAlign = "left";
    y = Math.max(ingY, qrY + qrBlockH);
  } else {
    y = ingY;
  }

  y += sectionMarginTop;
  ctx.fillStyle = options.colors.section;
  ctx.font = `700 ${sectionSize}px Fraunces, Georgia, serif`;
  ctx.textBaseline = "top";
  ctx.fillText("Steps", textLeft, y);
  y += sectionLine + sectionMarginBottom;

  let paintedSteps = 0;
  for (const group of stepGroups) {
    if (!group.items.length) continue;
    if (group.title) {
      if (paintedSteps > 0) y += subSectionMarginTop;
      ctx.fillStyle = options.colors.section;
      ctx.font = subSectionFont;
      const headingLines = wrapText(ctx, group.title, innerW);
      for (const line of headingLines) {
        ctx.fillText(line, textLeft, y);
        y += subSectionLine;
      }
      y += subSectionMarginBottom;
    }
    for (let i = 0; i < group.items.length; i++) {
      const item = group.items[i]!;
      paintedSteps++;
      const stepTop = y;
      ctx.fillStyle = options.colors.section;
      ctx.font = `700 ${stepNumSize}px Fraunces, Georgia, serif`;
      ctx.fillText(String(group.start + i), textLeft, stepTop);

      ctx.fillStyle = options.colors.body;
      ctx.font = bodyFont;
      const lines = wrapText(ctx, item, stepTextW);
      let stepY = stepTop;
      for (const line of lines) {
        ctx.fillText(line, textLeft + stepNumCol, stepY);
        stepY += bodyLine;
      }
      y = Math.max(stepTop + stepNumSize * 1.4, stepY);
      if (paintedSteps < steps.length) y += stepGap;
    }
  }

  ctx.restore();

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("PNG encode failed"))), "image/png");
  });
  const buf = new Uint8Array(await blob.arrayBuffer());
  const withMeta = injectPngRecipeMetadata(buf, options.payload);
  return new Blob([Uint8Array.from(withMeta)], { type: "image/png" });
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function slugFilename(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${slug || "recipe"}-card.png`;
}
