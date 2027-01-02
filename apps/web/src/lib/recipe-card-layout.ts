export const RECIPE_CARD_WIDTH = 1080;
export const MAX_RECIPE_CARD_IMAGES = 20;

export const CARD_OUTER_PAD_X = 52;
export const CARD_OUTER_PAD_Y = 56;
export const CARD_PAD_X = 52;
export const CARD_PAD_TOP = 56;
export const CARD_PAD_BOTTOM = 48;
export const CARD_RADIUS = 28;

export const CARD_TITLE_SIZE = 64;
export const CARD_TITLE_LINE = CARD_TITLE_SIZE * 1.2;
export const CARD_TITLE_MARGIN_BOTTOM = 28;
export const CARD_CONTINUED_TITLE_SIZE = 38;
export const CARD_CONTINUED_TITLE_LINE = CARD_CONTINUED_TITLE_SIZE * 1.2;
export const CARD_CONTINUED_TITLE_MARGIN_BOTTOM = 20;
export const CARD_COVER_GAP = 26;
export const CARD_COVER_GAP_SHORT = 18;

export const CARD_SECTION_SIZE = 34;
export const CARD_SECTION_LINE = CARD_SECTION_SIZE * 1.25;
export const CARD_SECTION_MARGIN_TOP = 24;
export const CARD_SECTION_MARGIN_BOTTOM = 12;
export const CARD_SUBSECTION_SIZE = 24;
export const CARD_SUBSECTION_LINE = CARD_SUBSECTION_SIZE * 1.3;
export const CARD_SUBSECTION_MARGIN_TOP = 12;
export const CARD_SUBSECTION_MARGIN_BOTTOM = 4;
export const CARD_BODY_SIZE = 28;
export const CARD_BODY_LINE = CARD_BODY_SIZE * 1.4;
export const CARD_INGREDIENT_GAP = 10;
export const CARD_STEP_GAP = 12;
export const CARD_STEP_NUM_SIZE = 32;
export const CARD_STEP_NUM_COL = 48;
/** Oversized single items never shrink below this factor (28 px → 22.4 px body text). */
export const CARD_BODY_MIN_FACTOR = 0.8;

export const CARD_QR_SIZE = 320;
/** Clear quiet gap between two side-by-side QR codes (at least 4+ modules / 36 px). */
export const CARD_QR_GAP = 40;
export const CARD_QR_MAX_PER_PAGE = 2;
/** Gap between text and a 2-QR footer band (text stays above the footer). */
export const CARD_QR_TEXT_GAP = 8;
export const CARD_QR_CAPTION = "Import into LadleLink";
export const CARD_QR_CAPTION_SIZE = 16;
export const CARD_QR_CAPTION_LINE = CARD_QR_CAPTION_SIZE * 1.2;
export const CARD_QR_CAPTION_GAP = 8;
export const CARD_FOOTER_GAP = 24;
export const CARD_FOOTER_HEIGHT = CARD_QR_SIZE + CARD_QR_CAPTION_GAP + CARD_QR_CAPTION_LINE;
export const CARD_QR_CONTENT_GAP = 24;
export const CARD_CONTENT_BOTTOM_GAP = 12;
export const CARD_PAGE_NUMBER_SIZE = 22;
export const CARD_PAGE_NUMBER_LINE = 26;
/** A heading must have at least this many body text rows of page space beneath it. */
export const CARD_HEADING_KEEP_ROWS = 3;

export const CARD_TITLE_FONT = `700 ${CARD_TITLE_SIZE}px Fraunces, Georgia, serif`;
export const CARD_CONTINUED_TITLE_FONT = `700 ${CARD_CONTINUED_TITLE_SIZE}px Fraunces, Georgia, serif`;
export const CARD_SECTION_FONT = `700 ${CARD_SECTION_SIZE}px Fraunces, Georgia, serif`;
export const CARD_SUBSECTION_FONT = `700 ${CARD_SUBSECTION_SIZE}px Fraunces, Georgia, serif`;
export const CARD_BODY_FONT = `400 ${CARD_BODY_SIZE}px "Source Sans 3", sans-serif`;
export const CARD_QR_CAPTION_FONT = `400 ${CARD_QR_CAPTION_SIZE}px "Source Sans 3", sans-serif`;
export const CARD_PAGE_NUMBER_FONT = `600 ${CARD_PAGE_NUMBER_SIZE}px "Source Sans 3", sans-serif`;

export type CardTextAlign = "left" | "center";
export type CardColorKey = "title" | "body" | "section";

export interface CardTextOp {
  kind: "title" | "section" | "subsection" | "ingredient" | "caption" | "pageNumber";
  x: number;
  y: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  color: CardColorKey;
  align?: CardTextAlign;
}

export interface CardStepOp {
  kind: "step";
  x: number;
  y: number;
  numX: number;
  numY: number;
  numText: string;
  numFontSize: number;
  textX: number;
  textY: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  color: CardColorKey;
  numColor: CardColorKey;
}

export interface CardCoverOp {
  kind: "cover";
  x: number;
  y: number;
  w: number;
  h: number;
  radius: number;
}

export interface CardQrOp {
  kind: "qr";
  x: number;
  y: number;
  size: number;
  /** 1-based QR part number for this code. */
  partIndex: number;
}

export type CardDrawOp = CardTextOp | CardStepOp | CardCoverOp | CardQrOp;

export interface RecipeCardPageLayout {
  index: number;
  width: number;
  height: number;
  cardX: number;
  cardY: number;
  cardW: number;
  cardH: number;
  ops: CardDrawOp[];
}

export interface RecipeCardGroup {
  title: string | null;
  items: string[];
}

export interface RecipeCardStepGroup extends RecipeCardGroup {
  start: number;
}

export interface CardLayoutOptions {
  width: number;
  height: number;
  title: string;
  ingredientGroups: RecipeCardGroup[];
  stepGroups: RecipeCardStepGroup[];
  hasCoverPhoto: boolean;
  measureText: (text: string, font: string) => number;
  /** QR parts the payload needs; images stay driven by the recipe text. */
  qrParts?: number;
  /** Leave QR codes and their caption off every page and use that space for text. */
  hideQr?: boolean;
}

export interface CardLayoutResult {
  width: number;
  height: number;
  pages: RecipeCardPageLayout[];
  shrunkStepNumbers: number[];
  /** Total QR codes placed across the pages (one per page normally, two on shared pages). */
  qrPartCount: number;
}

export interface CardSections {
  ingredients: RecipeCardGroup[];
  steps: RecipeCardStepGroup[];
}

export function bodyFont(size: number): string {
  return `400 ${size}px "Source Sans 3", sans-serif`;
}

export function stepNumFont(size: number): string {
  return `700 ${size}px Fraunces, Georgia, serif`;
}

function wrapTextWithWidths(
  measureText: (text: string, font: string) => number,
  text: string,
  font: string,
  widthForLine: (lineIndex: number) => number
): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  if (!words.length) return [""];
  const lines: string[] = [];
  let current = "";
  const maxFor = (lineIndex: number) => Math.max(1, widthForLine(lineIndex));
  const addWord = (word: string) => {
    const lineIndex = lines.length;
    if (!current) {
      if (measureText(word, font) <= maxFor(lineIndex)) {
        current = word;
        return;
      }
      for (const char of Array.from(word)) {
        const index = lines.length;
        if (current && measureText(current + char, font) > maxFor(index)) {
          lines.push(current);
          current = char;
        } else {
          current += char;
        }
      }
      return;
    }
    const test = `${current} ${word}`;
    if (measureText(test, font) <= maxFor(lineIndex)) {
      current = test;
      return;
    }
    lines.push(current);
    current = "";
    addWord(word);
  };
  for (const word of words) addWord(word);
  if (current) lines.push(current);
  return lines.length ? lines : [""];
}

export function wrapCardText(
  measureText: (text: string, font: string) => number,
  text: string,
  font: string,
  maxWidth: number
): string[] {
  const max = Math.max(1, maxWidth);
  return wrapTextWithWidths(measureText, text, font, () => max);
}

function coverMetrics(height: number): { height: number; gap: number } {
  if (height >= 1800) return { height: 300, gap: CARD_COVER_GAP };
  if (height >= 1200) return { height: 240, gap: 22 };
  return { height: 200, gap: CARD_COVER_GAP_SHORT };
}

interface FlattenedItem {
  kind: "ingredient" | "step";
  part: "ingredients" | "steps";
  text: string;
  groupId: number;
  groupTitle: string | null;
  isGroupFirst: boolean;
  stepNumber?: number;
}

function flattenGroups(sections: CardSections): FlattenedItem[] {
  const out: FlattenedItem[] = [];
  let groupId = 0;
  for (const group of sections.ingredients) {
    for (let i = 0; i < group.items.length; i++) {
      out.push({
        kind: "ingredient",
        part: "ingredients",
        text: group.items[i]!,
        groupId,
        groupTitle: group.title?.trim() || null,
        isGroupFirst: i === 0,
      });
    }
    groupId++;
  }
  for (const group of sections.steps) {
    for (let i = 0; i < group.items.length; i++) {
      out.push({
        kind: "step",
        part: "steps",
        text: group.items[i]!,
        groupId,
        groupTitle: group.title?.trim() || null,
        isGroupFirst: i === 0,
        stepNumber: group.start + i,
      });
    }
    groupId++;
  }
  return out;
}

interface LayoutContext {
  items: FlattenedItem[];
  firstPartIndex: Record<"ingredients" | "steps", number | null>;
  innerW: number;
  measure: (text: string, font: string) => number;
  options: CardLayoutOptions;
  cover: { height: number; gap: number };
  firstTitleLines: string[];
  continuedTitleLines: string[];
}

interface ItemLayout {
  lines: string[];
  fontSize: number;
  lineHeight: number;
  numFontSize: number;
  height: number;
}

interface PlacedHeading {
  kind: "section" | "subsection";
  y: number;
  lines: string[];
}

interface PlacedBlock {
  headings: PlacedHeading[];
  itemKind: "ingredient" | "step";
  itemY: number;
  lines: string[];
  fontSize: number;
  lineHeight: number;
  numFontSize: number;
  height: number;
  stepNumber?: number;
  shrunk: boolean;
}

interface PageHeader {
  lines: string[];
  fontSize: number;
  lineHeight: number;
  marginBottom: number;
  hasCover: boolean;
  height: number;
  contentTop: number;
}

interface PageGeometry {
  contentTop: number;
  qrTop: number;
  usableBottom: number;
  fullWidth: number;
  narrowWidth: number;
}

interface PagePlan {
  index: number;
  from: number;
  nextIndex: number;
  contentTop: number;
  header: PageHeader;
  blocks: PlacedBlock[];
  maxContentBottom: number;
  /** QR codes placed on this page (1 or 2 side by side). */
  qrCount: number;
  /** Body text scale used for every item on this page. */
  bodyFactor: number;
}

interface PageState {
  from: number;
  prevPart: "ingredients" | "steps" | null;
  prevGroup: number;
  partHasItems: boolean;
  y: number;
  placedCount: number;
}

interface PlacementCandidate {
  headings: PlacedHeading[];
  itemY: number;
  item: ItemLayout;
  blockEnd: number;
}

function layoutItemAt(
  raw: FlattenedItem,
  yStart: number,
  factor: number,
  geometry: PageGeometry,
  measure: (text: string, font: string) => number
): ItemLayout {
  const fontSize = CARD_BODY_SIZE * factor;
  const lineHeight = CARD_BODY_LINE * factor;
  const font = bodyFont(fontSize);
  const widthForLine = (lineIndex: number) =>
    yStart + (lineIndex + 1) * lineHeight <= geometry.qrTop + 1e-6
      ? geometry.fullWidth
      : geometry.narrowWidth;
  if (raw.kind === "ingredient") {
    const lines = wrapTextWithWidths(measure, raw.text, font, widthForLine);
    return {
      lines,
      fontSize,
      lineHeight,
      numFontSize: 0,
      height: lines.length * lineHeight,
    };
  }
  const numFontSize = CARD_STEP_NUM_SIZE * factor;
  const lines = wrapTextWithWidths(measure, raw.text, font, (lineIndex) =>
    Math.max(1, widthForLine(lineIndex) - CARD_STEP_NUM_COL)
  );
  return {
    lines,
    fontSize,
    lineHeight,
    numFontSize,
    height: Math.max(numFontSize * 1.4, lines.length * lineHeight),
  };
}

function headerForPage(pageIndex: number, ctx: LayoutContext): PageHeader {
  if (pageIndex === 0) {
    const hasCover = ctx.options.hasCoverPhoto;
    const height =
      ctx.firstTitleLines.length * CARD_TITLE_LINE +
      CARD_TITLE_MARGIN_BOTTOM +
      (hasCover ? ctx.cover.height + ctx.cover.gap : 0);
    return {
      lines: ctx.firstTitleLines,
      fontSize: CARD_TITLE_SIZE,
      lineHeight: CARD_TITLE_LINE,
      marginBottom: CARD_TITLE_MARGIN_BOTTOM,
      hasCover,
      height,
      contentTop: CARD_PAD_TOP + height,
    };
  }
  const height =
    ctx.continuedTitleLines.length * CARD_CONTINUED_TITLE_LINE + CARD_CONTINUED_TITLE_MARGIN_BOTTOM;
  return {
    lines: ctx.continuedTitleLines,
    fontSize: CARD_CONTINUED_TITLE_SIZE,
    lineHeight: CARD_CONTINUED_TITLE_LINE,
    marginBottom: CARD_CONTINUED_TITLE_MARGIN_BOTTOM,
    hasCover: false,
    height,
    contentTop: CARD_PAD_TOP + height,
  };
}

function pageGeometry(
  cardH: number,
  innerW: number,
  contentTop: number,
  qrCount = 1
): PageGeometry {
  const innerBottom = cardH - CARD_PAD_BOTTOM;
  if (qrCount <= 0) {
    return {
      contentTop,
      qrTop: innerBottom,
      usableBottom: innerBottom,
      fullWidth: innerW,
      narrowWidth: innerW,
    };
  }
  const qrTop = innerBottom - CARD_FOOTER_HEIGHT;
  if (qrCount >= 2) {
    return {
      contentTop,
      qrTop,
      usableBottom: qrTop - CARD_QR_TEXT_GAP,
      fullWidth: innerW,
      narrowWidth: innerW,
    };
  }
  const usableBottom = innerBottom - CARD_QR_CAPTION_LINE - CARD_CONTENT_BOTTOM_GAP;
  return {
    contentTop,
    qrTop,
    usableBottom,
    fullWidth: innerW,
    narrowWidth: innerW - CARD_QR_SIZE - CARD_QR_CONTENT_GAP,
  };
}

function partHeadingText(part: "ingredients" | "steps", continued: boolean): string {
  const label = part === "ingredients" ? "Ingredients" : "Steps";
  return continued ? `${label} (continued)` : label;
}

function headingWidths(
  geometry: PageGeometry,
  yStart: number,
  lineHeight: number
): (lineIndex: number) => number {
  return (lineIndex) =>
    yStart + (lineIndex + 1) * lineHeight <= geometry.qrTop + 1e-6
      ? geometry.fullWidth
      : geometry.narrowWidth;
}

function evaluateCandidate(
  raw: FlattenedItem,
  state: PageState,
  factor: number,
  geometry: PageGeometry,
  ctx: LayoutContext
): PlacementCandidate {
  const sameGroup =
    state.placedCount > 0 && state.prevPart === raw.part && state.prevGroup === raw.groupId;
  const gap = sameGroup ? (raw.part === "ingredients" ? CARD_INGREDIENT_GAP : CARD_STEP_GAP) : 0;
  let cursor = state.y + gap;
  const needPart = raw.part !== state.prevPart;
  const partHasItems = needPart ? false : state.partHasItems;
  const effectivePrevGroup = needPart ? -1 : state.prevGroup;
  const needGroup = Boolean(raw.groupTitle) && raw.groupId !== effectivePrevGroup;
  const headings: PlacedHeading[] = [];
  if (needPart) {
    const first = ctx.firstPartIndex[raw.part];
    const continued = first !== null && first < state.from;
    cursor += CARD_SECTION_MARGIN_TOP;
    const lines = wrapTextWithWidths(
      ctx.measure,
      partHeadingText(raw.part, continued),
      CARD_SECTION_FONT,
      headingWidths(geometry, cursor, CARD_SECTION_LINE)
    );
    headings.push({ kind: "section", y: cursor, lines });
    cursor += lines.length * CARD_SECTION_LINE + CARD_SECTION_MARGIN_BOTTOM;
  }
  if (needGroup) {
    if (partHasItems) cursor += CARD_SUBSECTION_MARGIN_TOP;
    const title = raw.groupTitle!;
    const text = raw.isGroupFirst ? title : `${title} (continued)`;
    const lines = wrapTextWithWidths(
      ctx.measure,
      text,
      CARD_SUBSECTION_FONT,
      headingWidths(geometry, cursor, CARD_SUBSECTION_LINE)
    );
    headings.push({ kind: "subsection", y: cursor, lines });
    cursor += lines.length * CARD_SUBSECTION_LINE + CARD_SUBSECTION_MARGIN_BOTTOM;
  }
  const itemY = cursor;
  const item = layoutItemAt(raw, itemY, factor, geometry, ctx.measure);
  return {
    headings,
    itemY,
    item,
    blockEnd: itemY + item.height,
  };
}

function candidateFits(candidate: PlacementCandidate, geometry: PageGeometry): boolean {
  if (candidate.blockEnd > geometry.usableBottom + 1e-6) return false;
  for (const heading of candidate.headings) {
    const lineHeight = heading.kind === "section" ? CARD_SECTION_LINE : CARD_SUBSECTION_LINE;
    const bottom = heading.y + heading.lines.length * lineHeight;
    if (geometry.usableBottom - bottom < CARD_HEADING_KEEP_ROWS * CARD_BODY_LINE - 1e-6) {
      return false;
    }
  }
  return true;
}

function tryPlaceItem(
  raw: FlattenedItem,
  state: PageState,
  factor: number,
  geometry: PageGeometry,
  ctx: LayoutContext
): PlacementCandidate | null {
  const candidate = evaluateCandidate(raw, state, factor, geometry, ctx);
  return candidateFits(candidate, geometry) ? candidate : null;
}

function tooLongError(raw: FlattenedItem): Error {
  if (raw.kind === "step") {
    return new Error(`Step ${raw.stepNumber ?? 1} is too long to fit on one recipe card image.`);
  }
  return new Error("An ingredient is too long to fit on one recipe card image.");
}

function layoutPageFrom(
  cardH: number,
  pageIndex: number,
  from: number,
  maxItems: number | undefined,
  ctx: LayoutContext,
  qrCount = 1,
  bodyFactor = 1
): PagePlan {
  const header = headerForPage(pageIndex, ctx);
  const geometry = pageGeometry(cardH, ctx.innerW, header.contentTop, qrCount);
  if (geometry.qrTop < geometry.contentTop - 1e-6) {
    throw new Error("Could not fit the recipe card header above the QR code.");
  }
  let y = header.contentTop;
  let prevPart: "ingredients" | "steps" | null = null;
  let prevGroup = -1;
  let partHasItems = false;
  let placed = 0;
  const blocks: PlacedBlock[] = [];
  let maxContentBottom = header.contentTop;
  let i = from;
  while (i < ctx.items.length && (maxItems === undefined || placed < maxItems)) {
    const raw = ctx.items[i]!;
    const state: PageState = {
      from,
      prevPart,
      prevGroup,
      partHasItems,
      y,
      placedCount: placed,
    };
    let candidate = tryPlaceItem(raw, state, bodyFactor, geometry, ctx);
    let shrunk = false;
    if (!candidate) {
      if (placed > 0) break;
      const factors = [0.95, 0.9, 0.85, CARD_BODY_MIN_FACTOR];
      for (const factor of factors) {
        if (factor >= bodyFactor - 1e-9) continue;
        if (factor < CARD_BODY_MIN_FACTOR - 1e-9) continue;
        const trial = tryPlaceItem(raw, state, factor, geometry, ctx);
        if (trial) {
          candidate = trial;
          shrunk = true;
          break;
        }
      }
      if (!candidate) throw tooLongError(raw);
    }
    blocks.push({
      headings: candidate.headings,
      itemKind: raw.kind,
      itemY: candidate.itemY,
      lines: candidate.item.lines,
      fontSize: candidate.item.fontSize,
      lineHeight: candidate.item.lineHeight,
      numFontSize: candidate.item.numFontSize,
      height: candidate.item.height,
      stepNumber: raw.kind === "step" ? raw.stepNumber : undefined,
      shrunk,
    });
    y = candidate.blockEnd;
    maxContentBottom = Math.max(maxContentBottom, y);
    prevPart = raw.part;
    prevGroup = raw.groupId;
    partHasItems = true;
    placed++;
    i++;
    if (shrunk) break;
  }
  return {
    index: pageIndex,
    from,
    nextIndex: i,
    contentTop: header.contentTop,
    header,
    blocks,
    maxContentBottom,
    qrCount,
    bodyFactor,
  };
}

function makeEmptyPlan(
  pageIndex: number,
  ctx: LayoutContext,
  qrCount = 1,
  bodyFactor = 1
): PagePlan {
  const header = headerForPage(pageIndex, ctx);
  return {
    index: pageIndex,
    from: ctx.items.length,
    nextIndex: ctx.items.length,
    contentTop: header.contentTop,
    header,
    blocks: [],
    maxContentBottom: header.contentTop,
    qrCount,
    bodyFactor,
  };
}

function paginateGreedy(
  cardH: number,
  ctx: LayoutContext,
  qrCount = 1,
  bodyFactor = 1
): PagePlan[] {
  const plans: PagePlan[] = [];
  if (ctx.items.length === 0) {
    plans.push(makeEmptyPlan(0, ctx, qrCount, bodyFactor));
    return plans;
  }
  let from = 0;
  while (from < ctx.items.length) {
    const plan = layoutPageFrom(cardH, plans.length, from, undefined, ctx, qrCount, bodyFactor);
    if (plan.nextIndex <= from) {
      throw new Error("Could not fit this recipe on a recipe card image.");
    }
    plans.push(plan);
    from = plan.nextIndex;
  }
  return plans;
}

/**
 * Fill images greedily in order. Any images still needed for extra QR parts are
 * added after the text, never by moving items that already fit on an earlier image.
 */
function paginateGreedyPadded(
  cardH: number,
  totalPages: number,
  ctx: LayoutContext,
  qrCountAt: (pageIndex: number) => number = () => 1,
  factorAt: (pageIndex: number) => number = () => 1
): PagePlan[] | null {
  const plans: PagePlan[] = [];
  let from = 0;
  while (from < ctx.items.length) {
    if (plans.length >= totalPages) return null;
    const pageIndex = plans.length;
    const plan = layoutPageFrom(
      cardH,
      pageIndex,
      from,
      undefined,
      ctx,
      qrCountAt(pageIndex),
      factorAt(pageIndex)
    );
    if (plan.nextIndex <= from) {
      throw new Error("Could not fit this recipe on a recipe card image.");
    }
    plans.push(plan);
    from = plan.nextIndex;
  }
  while (plans.length < totalPages) {
    const pageIndex = plans.length;
    plans.push(makeEmptyPlan(pageIndex, ctx, qrCountAt(pageIndex), factorAt(pageIndex)));
  }
  return plans;
}

const MULTI_QR_BODY_FACTORS = [1, 0.95, 0.9, 0.85, CARD_BODY_MIN_FACTOR];

function tryMultiQrLayout(
  cardH: number,
  targetPages: number,
  qrCounts: number[],
  ctx: LayoutContext
): PagePlan[] | null {
  for (const twoQrFactor of MULTI_QR_BODY_FACTORS) {
    const qrCountAt = (pageIndex: number) => qrCounts[pageIndex] ?? 1;
    const factorAt = (pageIndex: number) => (qrCountAt(pageIndex) >= 2 ? twoQrFactor : 1);
    try {
      const plans = paginateGreedyPadded(cardH, targetPages, ctx, qrCountAt, factorAt);
      if (plans) return plans;
    } catch {
      continue;
    }
  }
  return null;
}

function neededCardHeight(plan: PagePlan): number {
  const headerMin =
    plan.qrCount <= 0
      ? plan.contentTop + CARD_PAD_BOTTOM
      : plan.contentTop +
        CARD_PAD_BOTTOM +
        CARD_FOOTER_HEIGHT +
        (plan.qrCount >= 2 ? CARD_QR_TEXT_GAP : 0);
  let contentBottom = plan.maxContentBottom;
  for (const block of plan.blocks) {
    for (const heading of block.headings) {
      const lineHeight = heading.kind === "section" ? CARD_SECTION_LINE : CARD_SUBSECTION_LINE;
      const bottom =
        heading.y + heading.lines.length * lineHeight + CARD_HEADING_KEEP_ROWS * CARD_BODY_LINE;
      contentBottom = Math.max(contentBottom, bottom);
    }
  }
  const contentMin =
    plan.qrCount <= 0
      ? contentBottom + CARD_PAD_BOTTOM
      : plan.qrCount >= 2
        ? contentBottom + CARD_QR_TEXT_GAP + CARD_FOOTER_HEIGHT + CARD_PAD_BOTTOM
        : contentBottom + CARD_PAD_BOTTOM + CARD_QR_CAPTION_LINE + CARD_CONTENT_BOTTOM_GAP;
  return Math.max(headerMin, contentMin);
}

function compactSinglePage(
  initial: PagePlan,
  maxCardH: number,
  ctx: LayoutContext
): { plan: PagePlan; cardH: number } {
  let bestPlan = initial;
  let bestH = maxCardH;
  if (initial.blocks.some((block) => block.shrunk)) return { plan: initial, cardH: maxCardH };
  let candidate = Math.min(maxCardH, Math.max(1, neededCardHeight(initial)));
  for (let iter = 0; iter < 12; iter++) {
    if (candidate >= bestH - 0.5) break;
    let trial: PagePlan[];
    try {
      trial = paginateGreedy(candidate, ctx, initial.qrCount, initial.bodyFactor);
    } catch {
      break;
    }
    if (trial.length !== 1) break;
    if (trial[0]!.nextIndex !== ctx.items.length) break;
    if (trial[0]!.blocks.some((block) => block.shrunk)) break;
    bestPlan = trial[0]!;
    bestH = candidate;
    const needed = Math.min(maxCardH, Math.max(1, neededCardHeight(bestPlan)));
    if (Math.abs(needed - candidate) < 0.5) break;
    if (needed >= candidate) break;
    candidate = needed;
  }
  return { plan: bestPlan, cardH: bestH };
}

function firstPartIndices(items: FlattenedItem[]): Record<"ingredients" | "steps", number | null> {
  const out: Record<"ingredients" | "steps", number | null> = {
    ingredients: null,
    steps: null,
  };
  for (let i = 0; i < items.length; i++) {
    const part = items[i]!.part;
    if (out[part] === null) out[part] = i;
  }
  return out;
}

function emitPageOps(
  plan: PagePlan,
  totalPages: number,
  options: CardLayoutOptions,
  innerW: number,
  cardX: number,
  cardY: number,
  cardW: number,
  cardH: number,
  firstTitleLines: string[],
  continuedTitleLines: string[],
  cover: { height: number; gap: number },
  firstPartIndex: number
): CardDrawOp[] {
  const ops: CardDrawOp[] = [];
  const textLeft = cardX + CARD_PAD_X;
  const firstPage = plan.index === 0;
  const headerLines = firstPage ? firstTitleLines : continuedTitleLines;
  const headerSize = firstPage ? CARD_TITLE_SIZE : CARD_CONTINUED_TITLE_SIZE;
  const headerLine = firstPage ? CARD_TITLE_LINE : CARD_CONTINUED_TITLE_LINE;
  const headerMargin = firstPage ? CARD_TITLE_MARGIN_BOTTOM : CARD_CONTINUED_TITLE_MARGIN_BOTTOM;
  let y = cardY + CARD_PAD_TOP;
  ops.push({
    kind: "title",
    x: textLeft,
    y,
    lines: headerLines,
    fontSize: headerSize,
    lineHeight: headerLine,
    color: "title",
  });
  y += headerLines.length * headerLine + headerMargin;
  if (firstPage && options.hasCoverPhoto) {
    ops.push({
      kind: "cover",
      x: textLeft,
      y,
      w: innerW,
      h: cover.height,
      radius: 20,
    });
    y += cover.height + cover.gap;
  }

  for (const block of plan.blocks) {
    for (const heading of block.headings) {
      if (heading.kind === "section") {
        ops.push({
          kind: "section",
          x: textLeft,
          y: cardY + heading.y,
          lines: heading.lines,
          fontSize: CARD_SECTION_SIZE,
          lineHeight: CARD_SECTION_LINE,
          color: "section",
        });
      } else {
        ops.push({
          kind: "subsection",
          x: textLeft,
          y: cardY + heading.y,
          lines: heading.lines,
          fontSize: CARD_SUBSECTION_SIZE,
          lineHeight: CARD_SUBSECTION_LINE,
          color: "section",
        });
      }
    }
    const itemY = cardY + block.itemY;
    if (block.itemKind === "ingredient") {
      ops.push({
        kind: "ingredient",
        x: textLeft,
        y: itemY,
        lines: block.lines,
        fontSize: block.fontSize,
        lineHeight: block.lineHeight,
        color: "body",
      });
    } else {
      ops.push({
        kind: "step",
        x: textLeft,
        y: itemY,
        numX: textLeft,
        numY: itemY,
        numText: String(block.stepNumber ?? 1),
        numFontSize: block.numFontSize,
        textX: textLeft + CARD_STEP_NUM_COL,
        textY: itemY,
        lines: block.lines,
        fontSize: block.fontSize,
        lineHeight: block.lineHeight,
        color: "body",
        numColor: "section",
      });
    }
  }

  const innerBottom = cardY + cardH - CARD_PAD_BOTTOM;
  const hideQr = plan.qrCount <= 0;
  const footerTop = innerBottom - CARD_FOOTER_HEIGHT;
  const qrX = textLeft + innerW - CARD_QR_SIZE;
  const qrCaptionY = footerTop + CARD_QR_SIZE + CARD_QR_CAPTION_GAP;
  if (!hideQr) {
    if (plan.qrCount >= 2) {
      const qrLeftX = qrX - CARD_QR_GAP - CARD_QR_SIZE;
      ops.push({
        kind: "qr",
        x: qrLeftX,
        y: footerTop,
        size: CARD_QR_SIZE,
        partIndex: firstPartIndex,
      });
      ops.push({
        kind: "qr",
        x: qrX,
        y: footerTop,
        size: CARD_QR_SIZE,
        partIndex: firstPartIndex + 1,
      });
    } else {
      ops.push({
        kind: "qr",
        x: qrX,
        y: footerTop,
        size: CARD_QR_SIZE,
        partIndex: firstPartIndex,
      });
    }
    ops.push({
      kind: "caption",
      x: plan.qrCount >= 2 ? qrX - CARD_QR_GAP / 2 : qrX + CARD_QR_SIZE / 2,
      y: qrCaptionY,
      lines: [CARD_QR_CAPTION],
      fontSize: CARD_QR_CAPTION_SIZE,
      lineHeight: CARD_QR_CAPTION_LINE,
      color: "body",
      align: "center",
    });
  }
  if (totalPages > 1) {
    ops.push({
      kind: "pageNumber",
      x: textLeft,
      y: hideQr ? innerBottom + 10 : qrCaptionY,
      lines: [`${plan.index + 1}/${totalPages}`],
      fontSize: CARD_PAGE_NUMBER_SIZE,
      lineHeight: CARD_PAGE_NUMBER_LINE,
      color: "body",
      align: "left",
    });
  }
  return ops;
}

export function layoutRecipeCardPages(options: CardLayoutOptions): CardLayoutResult {
  const { width, height, measureText } = options;
  const maxCardH = height - CARD_OUTER_PAD_Y * 2;
  const cardW = width - CARD_OUTER_PAD_X * 2;
  const innerW = cardW - CARD_PAD_X * 2;
  const cover = coverMetrics(height);
  const firstTitleLines = wrapCardText(measureText, options.title, CARD_TITLE_FONT, innerW);
  const continuedTitleLines = wrapCardText(
    measureText,
    options.title,
    CARD_CONTINUED_TITLE_FONT,
    innerW
  );
  const items = flattenGroups({
    ingredients: options.ingredientGroups,
    steps: options.stepGroups,
  });
  const ctx: LayoutContext = {
    items,
    firstPartIndex: firstPartIndices(items),
    innerW,
    measure: measureText,
    options,
    cover,
    firstTitleLines,
    continuedTitleLines,
  };

  const hideQr = Boolean(options.hideQr);
  const singlePlans = paginateGreedy(maxCardH, ctx, hideQr ? 0 : 1);
  const naturalPages = singlePlans.length;
  if (naturalPages > MAX_RECIPE_CARD_IMAGES) {
    throw new Error(
      `This recipe is too long for a recipe card set: it needs ${naturalPages} images at readable text sizes, but a set can hold at most ${MAX_RECIPE_CARD_IMAGES} images.`
    );
  }
  const requestedQrParts = Math.max(
    1,
    Math.ceil(Number.isFinite(options.qrParts) ? (options.qrParts as number) : 1)
  );
  let plans: PagePlan[];
  if (hideQr) {
    plans = singlePlans;
  } else if (requestedQrParts <= naturalPages) {
    plans = singlePlans;
  } else {
    const targetPages = Math.max(naturalPages, Math.ceil(requestedQrParts / CARD_QR_MAX_PER_PAGE));
    if (targetPages > MAX_RECIPE_CARD_IMAGES) {
      throw new Error(
        `This recipe is too long for a recipe card set: it needs ${targetPages} images at readable text sizes, but a set can hold at most ${MAX_RECIPE_CARD_IMAGES} images.`
      );
    }
    const extraPages = requestedQrParts - targetPages;
    const qrCounts = Array.from({ length: targetPages }, (_, p) =>
      p >= targetPages - extraPages ? 2 : 1
    );
    const multiPlans = tryMultiQrLayout(maxCardH, targetPages, qrCounts, ctx);
    if (multiPlans) {
      plans = multiPlans;
    } else {
      const fallbackPages = Math.max(naturalPages, requestedQrParts);
      if (fallbackPages > MAX_RECIPE_CARD_IMAGES) {
        throw new Error(
          `This recipe is too long for a recipe card set: it needs ${fallbackPages} images at readable text sizes, but a set can hold at most ${MAX_RECIPE_CARD_IMAGES} images.`
        );
      }
      const fallbackPlans = paginateGreedyPadded(maxCardH, fallbackPages, ctx);
      if (!fallbackPlans) {
        throw new Error("Could not fit this recipe into the recipe card set.");
      }
      plans = fallbackPlans;
    }
  }
  const totalPages = plans.length;

  let cardH = maxCardH;
  if (totalPages === 1) {
    const compact = compactSinglePage(plans[0]!, maxCardH, ctx);
    plans = [compact.plan];
    cardH = compact.cardH;
  }

  let nextPartIndex = 1;
  const pages: RecipeCardPageLayout[] = [];
  for (let p = 0; p < totalPages; p++) {
    const plan = plans[p] ?? makeEmptyPlan(p, ctx);
    const compact = totalPages === 1;
    const pageCardH = compact ? cardH : maxCardH;
    const cardY = compact ? (height - cardH) / 2 : CARD_OUTER_PAD_Y;
    const ops = emitPageOps(
      plan,
      totalPages,
      options,
      innerW,
      CARD_OUTER_PAD_X,
      cardY,
      cardW,
      pageCardH,
      firstTitleLines,
      continuedTitleLines,
      cover,
      nextPartIndex
    );
    nextPartIndex += plan.qrCount;
    pages.push({
      index: p,
      width,
      height,
      cardX: CARD_OUTER_PAD_X,
      cardY,
      cardW,
      cardH: pageCardH,
      ops,
    });
  }

  const shrunkStepNumbers: number[] = [];
  for (const plan of plans) {
    for (const block of plan.blocks) {
      if (block.shrunk && block.itemKind === "step" && block.stepNumber != null) {
        if (!shrunkStepNumbers.includes(block.stepNumber)) {
          shrunkStepNumbers.push(block.stepNumber);
        }
      }
    }
  }
  return { width, height, pages, shrunkStepNumbers, qrPartCount: nextPartIndex - 1 };
}

export interface DrawRecipeCardPageOptions {
  colors: {
    background: string;
    card: string;
    title: string;
    body: string;
    section: string;
  };
  qrImages?: Array<HTMLImageElement | null>;
  coverImage?: HTMLImageElement | null;
}

function roundRectPath(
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

export function drawRecipeCardPage(
  ctx: CanvasRenderingContext2D,
  page: RecipeCardPageLayout,
  options: DrawRecipeCardPageOptions
): void {
  const { colors } = options;
  ctx.fillStyle = colors.background;
  ctx.fillRect(0, 0, page.width, page.height);

  ctx.save();
  ctx.shadowColor = "rgba(42, 20, 28, 0.18)";
  ctx.shadowBlur = 40;
  ctx.shadowOffsetY = 18;
  ctx.fillStyle = colors.card;
  roundRectPath(ctx, page.cardX, page.cardY, page.cardW, page.cardH, CARD_RADIUS);
  ctx.fill();
  ctx.restore();

  ctx.save();
  roundRectPath(ctx, page.cardX, page.cardY, page.cardW, page.cardH, CARD_RADIUS);
  ctx.clip();

  const colorFor = (key: CardColorKey) => colors[key];
  ctx.textBaseline = "top";
  for (const op of page.ops) {
    if (op.kind === "cover") {
      const img = options.coverImage;
      const iw = img?.naturalWidth || img?.width || 0;
      const ih = img?.naturalHeight || img?.height || 0;
      if (img && iw && ih) {
        ctx.save();
        roundRectPath(ctx, op.x, op.y, op.w, op.h, op.radius);
        ctx.clip();
        const scale = Math.max(op.w / iw, op.h / ih);
        const dw = iw * scale;
        const dh = ih * scale;
        ctx.drawImage(img, op.x + (op.w - dw) / 2, op.y + (op.h - dh) / 2, dw, dh);
        ctx.restore();
      }
      continue;
    }
    if (op.kind === "qr") {
      const image = options.qrImages?.[op.partIndex - 1] ?? null;
      if (image) ctx.drawImage(image, op.x, op.y, op.size, op.size);
      continue;
    }
    if (op.kind === "step") {
      ctx.textAlign = "left";
      ctx.fillStyle = colorFor(op.numColor);
      ctx.font = stepNumFont(op.numFontSize);
      ctx.textBaseline = "top";
      ctx.fillText(op.numText, op.numX, op.numY);
      ctx.fillStyle = colorFor(op.color);
      ctx.font = bodyFont(op.fontSize);
      let y = op.textY;
      for (const line of op.lines) {
        ctx.fillText(line, op.textX, y);
        y += op.lineHeight;
      }
      continue;
    }
    ctx.textAlign = op.align ?? "left";
    ctx.textBaseline = "top";
    ctx.fillStyle = colorFor(op.color);
    if (op.kind === "title") {
      ctx.font = op.fontSize === CARD_TITLE_SIZE ? CARD_TITLE_FONT : CARD_CONTINUED_TITLE_FONT;
    } else if (op.kind === "section") {
      ctx.font = CARD_SECTION_FONT;
    } else if (op.kind === "subsection") {
      ctx.font = CARD_SUBSECTION_FONT;
    } else if (op.kind === "ingredient") {
      ctx.font = bodyFont(op.fontSize);
    } else if (op.kind === "caption") {
      ctx.font = CARD_QR_CAPTION_FONT;
    } else {
      ctx.font = CARD_PAGE_NUMBER_FONT;
    }
    let y = op.y;
    for (const line of op.lines) {
      ctx.fillText(line, op.x, y);
      y += op.lineHeight;
    }
  }
  ctx.restore();
}
