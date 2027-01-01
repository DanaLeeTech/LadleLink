export type ListEmptyKind = "none" | "first-run" | "search-empty";

/**
 * Decides which empty state the recipes list shows. Loading and errors never flash
 * first-run, and a filtered list never counts as the first-run state when recipes exist.
 */
export function listEmptyKind(
  recipeCount: number,
  query: string,
  loading: boolean,
  error = false,
  hasAnyRecipes = recipeCount > 0
): ListEmptyKind {
  if (loading || error) return "none";
  if (query.trim()) return recipeCount > 0 ? "none" : "search-empty";
  return recipeCount === 0 && !hasAnyRecipes ? "first-run" : "none";
}

/** First line of the setup note: the wording follows the demo build flag. */
export function firstRunSetupPrefix(demo: boolean): string {
  return demo ? "Units and backup options are in" : "Setup options are in";
}

export interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface Point {
  x: number;
  y: number;
}

export interface FirstRunLayout {
  viewportWidth: number;
  viewportHeight: number;
  importButton: Box;
  addButton: Box;
  mainNote: Box;
  secondNote: Box;
  card: Box;
  hamburger: Box;
}

export interface ArrowPath {
  line: string;
  head: string;
  tip: Point;
}

export interface FirstRunArrows {
  import: ArrowPath;
  add: ArrowPath;
  setup: ArrowPath;
}

const TIP_GAP = 7;
const SETUP_ARROW_GAP = 11;
const HEAD_LENGTH = 8;
const HEAD_SPREAD = 0.5;
const CURVE_STEPS = 28;
const STRAIGHT_STEP = 9;
const PHONE_BREAKPOINT = 720;

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function pointString(point: Point): string {
  return `${round2(point.x)} ${round2(point.y)}`;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cubicPoint(p0: Point, p1: Point, p2: Point, p3: Point, t: number): Point {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const d = t * t * t;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

function addLine(points: Point[], target: Point): void {
  const from = points[points.length - 1]!;
  const distance = Math.hypot(target.x - from.x, target.y - from.y);
  const steps = Math.max(1, Math.ceil(distance / STRAIGHT_STEP));
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    points.push({
      x: from.x + (target.x - from.x) * t,
      y: from.y + (target.y - from.y) * t,
    });
  }
}

function addCubic(
  points: Point[],
  p0: Point,
  p1: Point,
  p2: Point,
  p3: Point,
  steps: number
): void {
  for (let i = 1; i <= steps; i += 1) {
    points.push(cubicPoint(p0, p1, p2, p3, i / steps));
  }
}

function wobblyPath(raw: Point[], seed: number): string {
  const lengths: number[] = [0];
  for (let i = 1; i < raw.length; i += 1) {
    const previous = raw[i - 1]!;
    const current = raw[i]!;
    lengths.push(lengths[i - 1]! + Math.hypot(current.x - previous.x, current.y - previous.y));
  }
  const total = lengths[lengths.length - 1] ?? 0;
  const adjusted = raw.map((point, index) => {
    if (index === 0 || index === raw.length - 1) return point;
    const previous = raw[index - 1]!;
    const next = raw[index + 1]!;
    const dx = next.x - previous.x;
    const dy = next.y - previous.y;
    const length = Math.hypot(dx, dy) || 1;
    const s = lengths[index]!;
    const envelope = Math.min(1, s / 18, (total - s) / 18);
    const offset =
      envelope * (0.65 * Math.sin(s * 0.075 + seed) + 0.3 * Math.sin(s * 0.21 + seed * 1.7));
    return {
      x: point.x - (dy / length) * offset,
      y: point.y + (dx / length) * offset,
    };
  });
  return `M ${adjusted.map(pointString).join(" L ")}`;
}

function arrowHead(tip: Point, incomingFrom: Point): string {
  const angle = Math.atan2(tip.y - incomingFrom.y, tip.x - incomingFrom.x);
  const wing = (delta: number): Point => ({
    x: tip.x + HEAD_LENGTH * Math.cos(angle + Math.PI + delta),
    y: tip.y + HEAD_LENGTH * Math.sin(angle + Math.PI + delta),
  });
  return `M ${pointString(wing(HEAD_SPREAD))} L ${pointString(tip)} L ${pointString(
    wing(-HEAD_SPREAD)
  )}`;
}

function curvedArrow(
  start: Point,
  tip: Point,
  seed: number,
  tallBow: boolean,
  outward: -1 | 1
): ArrowPath {
  const dy = Math.max(start.y - tip.y, 16);
  const bow = tallBow ? clamp(dy * 0.27, 12, 30) : clamp(dy * 0.48, 18, 56);
  // The outward control point makes the line bow away from centre before turning
  // straight up under the button; the second keeps the tip and arrowhead upright.
  const c1 = { x: start.x + outward * bow, y: start.y - dy * (tallBow ? 0.52 : 0.64) };
  const c2 = { x: tip.x, y: tip.y + dy * (tallBow ? 0.68 : 0.15) };
  const raw: Point[] = [];
  for (let i = 0; i <= CURVE_STEPS; i += 1) {
    raw.push(cubicPoint(start, c1, c2, tip, i / CURVE_STEPS));
  }
  return { line: wobblyPath(raw, seed), head: arrowHead(tip, c2), tip };
}

/** Measures targets into three hand-drawn arrow paths in viewport coordinates. */
export function computeFirstRunArrows(layout: FirstRunLayout): FirstRunArrows {
  const { importButton, addButton, mainNote, secondNote, card, hamburger } = layout;
  const tipImport = {
    x: importButton.left + importButton.width / 2,
    y: importButton.bottom + TIP_GAP,
  };
  const tipAdd = {
    x: addButton.left + addButton.width / 2,
    y: addButton.bottom + TIP_GAP,
  };
  const midX = (tipImport.x + tipAdd.x) / 2;
  const noteLeft = mainNote.left + 8;
  const noteRight = mainNote.right - 8;
  const tallBow = layout.viewportWidth < PHONE_BREAKPOINT;
  let startLeftX: number;
  let startRightX: number;
  if (tallBow) {
    startLeftX = clamp(Math.min(tipImport.x + 46, midX - 12), noteLeft, noteRight);
    startRightX = clamp(Math.max(tipAdd.x - 46, midX + 12), noteLeft, noteRight);
  } else {
    startLeftX = clamp(tipImport.x - 12, noteLeft, noteRight);
    startRightX = clamp(tipAdd.x - 14, noteLeft, noteRight);
  }
  if (startLeftX > startRightX - 8) {
    startLeftX = mainNote.left + mainNote.width * 0.3;
    startRightX = mainNote.left + mainNote.width * 0.7;
  }
  const startY = mainNote.top - 10;

  const importArrow = curvedArrow({ x: startLeftX, y: startY }, tipImport, 0.8, tallBow, -1);
  const addArrow = curvedArrow({ x: startRightX, y: startY }, tipAdd, 2.1, tallBow, 1);

  const tipSetup = {
    x: hamburger.left + hamburger.width / 2,
    y: hamburger.bottom + TIP_GAP,
  };
  const trackX = Math.max(4, card.left - 6);
  const startSetup = {
    x: secondNote.left - SETUP_ARROW_GAP,
    y: secondNote.top + Math.min(secondNote.height * 0.28, 16),
  };
  const corner = Math.min(12, Math.max(3, (startSetup.x - trackX) / 2));
  const bendY = Math.min(tipSetup.y + 30, startSetup.y - corner - 8);
  const raw: Point[] = [startSetup];
  addLine(raw, { x: trackX + corner, y: startSetup.y });
  const centerX = trackX + corner;
  const centerY = startSetup.y - corner;
  for (let i = 1; i <= 8; i += 1) {
    const angle = Math.PI / 2 + (Math.PI / 2) * (i / 8);
    raw.push({
      x: centerX + corner * Math.cos(angle),
      y: centerY + corner * Math.sin(angle),
    });
  }
  addLine(raw, { x: trackX, y: bendY });
  const c1 = { x: trackX, y: tipSetup.y + 14 };
  const c2 = { x: tipSetup.x, y: tipSetup.y + 18 };
  addCubic(raw, { x: trackX, y: bendY }, c1, c2, tipSetup, CURVE_STEPS);
  const setupArrow: ArrowPath = {
    line: wobblyPath(raw, 3.4),
    head: arrowHead(tipSetup, c2),
    tip: tipSetup,
  };

  return {
    import: importArrow,
    add: addArrow,
    setup: setupArrow,
  };
}
