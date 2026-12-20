import type {
  CanonicalUnit,
  Ingredient,
  IngredientKind,
  MeasurementRegion,
  ParsedRecipe,
  ProduceSize,
  RecipeCardPayload,
  RecipeSection,
} from "@ladlelink/types";
import {
  RECIPE_CARD_PNG_KEYWORD,
  RECIPE_CARD_QR_PREFIX,
  RECIPE_CARD_QR_PREFIX_GZ,
  normaliseSections,
  repairSections,
} from "@ladlelink/types";
import { detectRecipeRegion } from "@ladlelink/parser";
import { isMeasurementRegion, normalizeCountryCode } from "@ladlelink/units";
import extract from "png-chunks-extract";
import encode from "png-chunks-encode";
import text from "png-chunk-text";

export function buildRecipeCardPayload(input: {
  title: string;
  servings: number;
  ingredients: Ingredient[];
  steps: string[];
  notes?: string | null;
  sourceUrl?: string | null;
  sections?: RecipeSection[];
  measurementRegion?: MeasurementRegion | null;
  measurementCountry?: string | null;
}): RecipeCardPayload {
  const recipe: RecipeCardPayload["recipe"] = {
    title: input.title,
    servings: input.servings,
    ingredients: input.ingredients,
    steps: input.steps,
  };
  if (input.notes != null && input.notes !== "") recipe.notes = input.notes;
  if (input.sourceUrl != null && input.sourceUrl !== "") {
    recipe.sourceUrl = input.sourceUrl;
  }
  const sections = normaliseSections(input.sections, input.ingredients.length, input.steps.length);
  if (sections.length) recipe.sections = sections;
  if (isMeasurementRegion(input.measurementRegion)) {
    recipe.measurementRegion = input.measurementRegion;
  }
  const country = normalizeCountryCode(input.measurementCountry);
  if (country) recipe.measurementCountry = country;
  return {
    version: 1,
    kind: "ladlelink-recipe-card",
    recipe,
  };
}

export function payloadToParsedRecipe(payload: RecipeCardPayload): ParsedRecipe {
  const { recipe } = payload;
  const ingredients = recipe.ingredients.map(cloneIngredient);
  const parsed: ParsedRecipe = {
    title: recipe.title,
    servings: recipe.servings > 0 ? recipe.servings : 1,
    servingsFromSource: recipe.servings > 0,
    ingredients,
    steps: [...recipe.steps],
    tags: [],
    notes: recipe.notes ?? null,
    sourceUrl: recipe.sourceUrl ?? "",
  };
  const sections = repairSections(recipe.sections, ingredients.length, recipe.steps.length);
  if (sections.length) parsed.sections = sections;
  if (isMeasurementRegion(recipe.measurementRegion)) {
    parsed.regionDetection = {
      region: recipe.measurementRegion,
      country: normalizeCountryCode(recipe.measurementCountry),
      confidence: "high",
      reasons: ["Saved on the recipe card"],
    };
  } else {
    parsed.regionDetection = detectRecipeRegion({
      ingredients,
      steps: parsed.steps,
      notes: parsed.notes,
      title: parsed.title,
    });
  }
  return parsed;
}

function cloneIngredient(ing: Ingredient): Ingredient {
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
  if (ing.displayUnit) next.displayUnit = ing.displayUnit;
  if (ing.combinedFrom) next.combinedFrom = ing.combinedFrom;
  return next;
}

export function isRecipeCardPayload(value: unknown): value is RecipeCardPayload {
  if (!value || typeof value !== "object") return false;
  const v = value as RecipeCardPayload;
  return (
    v.version === 1 &&
    v.kind === "ladlelink-recipe-card" &&
    !!v.recipe &&
    typeof v.recipe.title === "string" &&
    typeof v.recipe.servings === "number" &&
    Array.isArray(v.recipe.ingredients) &&
    Array.isArray(v.recipe.steps)
  );
}

// ——— Compact binary payload (QR parts) ———

/**
 * Compact version 1 schema inside the deflated QR payload. `displayUnit` is
 * display-only and re-derived on import. `conversionKey`, `kind` and
 * `densityGPerMl` stay: a chosen key or density changes conversions and cannot
 * always be re-derived from the ingredient name alone.
 */
export interface CompactCardIngredient {
  q: number;
  m?: number;
  u?: string;
  n: string;
  z?: ProduceSize;
  o?: string;
  k?: string;
  d?: IngredientKind;
  g?: number;
  f?: string;
}

export interface CompactCardSection {
  k: "i" | "s";
  a: number;
  t: string;
  s?: number;
}

export interface CompactCardPayload {
  v: 1;
  t: string;
  s: number;
  i: CompactCardIngredient[];
  p: string[];
  n?: string;
  u?: string;
  x?: CompactCardSection[];
  r?: MeasurementRegion;
  c?: string;
}

function compactIngredient(ing: Ingredient): CompactCardIngredient {
  const out: CompactCardIngredient = { q: ing.quantity, n: ing.name };
  if (ing.quantityMax != null) out.m = ing.quantityMax;
  if (ing.unit) out.u = ing.unit;
  if (ing.size) out.z = ing.size;
  if (ing.notes) out.o = ing.notes;
  if (ing.conversionKey) out.k = ing.conversionKey;
  if (ing.kind) out.d = ing.kind;
  if (ing.densityGPerMl != null) out.g = ing.densityGPerMl;
  if (ing.combinedFrom) out.f = ing.combinedFrom;
  return out;
}

export function payloadToCompact(payload: RecipeCardPayload): CompactCardPayload {
  const recipe = payload.recipe;
  const compact: CompactCardPayload = {
    v: 1,
    t: recipe.title,
    s: recipe.servings,
    i: recipe.ingredients.map(compactIngredient),
    p: [...recipe.steps],
  };
  if (recipe.notes) compact.n = recipe.notes;
  if (recipe.sourceUrl) compact.u = recipe.sourceUrl;
  if (recipe.sections?.length) {
    compact.x = recipe.sections.map((section) => {
      const out: CompactCardSection = {
        k: section.kind === "ingredients" ? "i" : "s",
        a: section.at,
        t: section.title,
      };
      if (section.kind === "steps" && section.start != null) out.s = section.start;
      return out;
    });
  }
  if (recipe.measurementRegion) compact.r = recipe.measurementRegion;
  if (recipe.measurementCountry) compact.c = recipe.measurementCountry;
  return compact;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function compactToPayload(compact: unknown): RecipeCardPayload | null {
  if (!compact || typeof compact !== "object") return null;
  const c = compact as Record<string, unknown>;
  if (c.v !== 1 || typeof c.t !== "string" || !isFiniteNumber(c.s)) return null;
  if (!Array.isArray(c.i) || !Array.isArray(c.p)) return null;
  if (!c.p.every((step) => typeof step === "string")) return null;
  const ingredients: Ingredient[] = [];
  for (const raw of c.i) {
    if (!raw || typeof raw !== "object") return null;
    const r = raw as Record<string, unknown>;
    if (!isFiniteNumber(r.q) || typeof r.n !== "string") return null;
    if (r.u != null && typeof r.u !== "string") return null;
    const ing: Ingredient = {
      quantity: r.q,
      unit: (r.u as CanonicalUnit | undefined) ?? "",
      name: r.n,
    };
    if (r.m != null) {
      if (!isFiniteNumber(r.m)) return null;
      ing.quantityMax = r.m;
    }
    if (r.z != null) {
      if (r.z !== "small" && r.z !== "medium" && r.z !== "large") return null;
      ing.size = r.z;
    }
    if (r.o != null) {
      if (typeof r.o !== "string") return null;
      ing.notes = r.o;
    }
    if (r.k != null) {
      if (typeof r.k !== "string") return null;
      ing.conversionKey = r.k;
    }
    if (r.d != null) {
      if (r.d !== "dry" && r.d !== "wet" && r.d !== "other") return null;
      ing.kind = r.d;
    }
    if (r.g != null) {
      if (!isFiniteNumber(r.g)) return null;
      ing.densityGPerMl = r.g;
    }
    if (r.f != null) {
      if (typeof r.f !== "string") return null;
      ing.combinedFrom = r.f;
    }
    ingredients.push(ing);
  }
  const recipe: RecipeCardPayload["recipe"] = {
    title: c.t,
    servings: c.s,
    ingredients,
    steps: c.p as string[],
  };
  if (c.n != null) {
    if (typeof c.n !== "string") return null;
    recipe.notes = c.n;
  }
  if (c.u != null) {
    if (typeof c.u !== "string") return null;
    recipe.sourceUrl = c.u;
  }
  if (c.x != null) {
    if (!Array.isArray(c.x)) return null;
    const sections: RecipeSection[] = [];
    for (const raw of c.x) {
      if (!raw || typeof raw !== "object") return null;
      const r = raw as Record<string, unknown>;
      if (r.k !== "i" && r.k !== "s") return null;
      if (typeof r.a !== "number" || !Number.isInteger(r.a) || r.a < 0) return null;
      if (typeof r.t !== "string") return null;
      const section: RecipeSection = {
        kind: r.k === "i" ? "ingredients" : "steps",
        at: r.a,
        title: r.t,
      };
      if (r.s != null) {
        if (typeof r.s !== "number" || !Number.isInteger(r.s) || r.s <= 0) return null;
        if (section.kind === "steps") section.start = r.s;
      }
      sections.push(section);
    }
    recipe.sections = sections;
  }
  if (c.r != null) {
    if (!isMeasurementRegion(c.r)) return null;
    recipe.measurementRegion = c.r;
  }
  if (c.c != null) {
    if (typeof c.c !== "string") return null;
    recipe.measurementCountry = normalizeCountryCode(c.c);
  }
  return { version: 1, kind: "ladlelink-recipe-card", recipe };
}

const COMPACT_ENVELOPE_DEFLATE = 0;
const COMPACT_ENVELOPE_RAW = 1;

async function deflateBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream === "undefined") throw new Error("Compression unavailable");
  const stream = new Blob([Uint8Array.from(bytes)])
    .stream()
    .pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function inflateBytes(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new Error("Decompression unavailable");
  const stream = new Blob([Uint8Array.from(bytes)])
    .stream()
    .pipeThrough(new DecompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Compact JSON, deflated when available; envelope byte + bytes. */
export async function encodeCompactPayload(payload: RecipeCardPayload): Promise<Uint8Array> {
  const utf8 = new TextEncoder().encode(JSON.stringify(payloadToCompact(payload)));
  try {
    const deflated = await deflateBytes(utf8);
    const out = new Uint8Array(deflated.length + 1);
    out[0] = COMPACT_ENVELOPE_DEFLATE;
    out.set(deflated, 1);
    return out;
  } catch {
    // CompressionStream unavailable: carry the UTF-8 JSON as-is.
    const out = new Uint8Array(utf8.length + 1);
    out[0] = COMPACT_ENVELOPE_RAW;
    out.set(utf8, 1);
    return out;
  }
}

export async function decodeCompactPayload(bytes: Uint8Array): Promise<RecipeCardPayload | null> {
  if (bytes.length < 2) return null;
  let jsonBytes: Uint8Array;
  if (bytes[0] === COMPACT_ENVELOPE_DEFLATE) {
    try {
      jsonBytes = await inflateBytes(bytes.subarray(1));
    } catch {
      return null;
    }
  } else if (bytes[0] === COMPACT_ENVELOPE_RAW) {
    jsonBytes = bytes.subarray(1);
  } else {
    return null;
  }
  try {
    return compactToPayload(JSON.parse(new TextDecoder().decode(jsonBytes)));
  } catch {
    return null;
  }
}

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Binary QR part format: magic "LLC" (not old "LL1:"/"LL1Z:" text),
 * format version, random set id, 1-based part index, total parts, data length,
 * CRC32 of this part's data and CRC32 of the whole compressed payload.
 */
export const QR_CARD_MAGIC = [0x4c, 0x4c, 0x43] as const;
export const QR_CARD_FORMAT_VERSION = 1;
export const QR_PART_HEADER_BYTES = 20;
/** QR version 18 at error correction M: 560-byte byte-mode capacity. */
export const QR_MAX_VERSION = 18;
export const QR_ERROR_CORRECTION_LEVEL = "M" as const;
/** 560 bytes capacity minus the 20-byte part header. */
export const QR_PART_DATA_BYTES = 540;
export const QR_MAX_PARTS = 20;

export interface QrCardPart {
  setKey: number;
  /** 1-based part number. */
  index: number;
  total: number;
  data: Uint8Array;
  /** Header + data bytes, ready for byte-mode QR rendering. */
  bytes: Uint8Array;
}

export interface ParsedQrCardPart {
  setKey: number;
  index: number;
  total: number;
  data: Uint8Array;
  wholeCrc: number;
  valid: boolean;
  malformed?: boolean;
}

function randomSetKey(): number {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) {
    const buf = new Uint32Array(1);
    cryptoObj.getRandomValues(buf);
    return buf[0]!;
  }
  return Math.floor(Math.random() * 0x1_0000_0000) >>> 0;
}

function buildQrPartBytes(part: Omit<QrCardPart, "bytes">, wholeCrc: number): Uint8Array {
  const out = new Uint8Array(QR_PART_HEADER_BYTES + part.data.length);
  out[0] = QR_CARD_MAGIC[0];
  out[1] = QR_CARD_MAGIC[1];
  out[2] = QR_CARD_MAGIC[2];
  out[3] = QR_CARD_FORMAT_VERSION;
  const view = new DataView(out.buffer);
  view.setUint32(4, part.setKey >>> 0, true);
  out[8] = part.index;
  out[9] = part.total;
  view.setUint16(10, part.data.length, true);
  view.setUint32(12, crc32(part.data), true);
  view.setUint32(16, wholeCrc >>> 0, true);
  out.set(part.data, QR_PART_HEADER_BYTES);
  return out;
}

/** Split the compact payload into max(minImages, needed) QR parts (at most 20). */
export async function planQrParts(
  payload: RecipeCardPayload,
  minImages = 1,
  setKey: number = randomSetKey()
): Promise<QrCardPart[]> {
  const bytes = await encodeCompactPayload(payload);
  const needed = Math.max(1, Math.ceil(bytes.length / QR_PART_DATA_BYTES));
  const minimum = Math.max(1, Math.ceil(Number.isFinite(minImages) ? minImages : 1));
  const total = Math.max(needed, minimum);
  if (total > QR_MAX_PARTS) {
    throw new Error(
      `This recipe is too long for a recipe card set: it needs ${total} QR parts, but a set can hold at most ${QR_MAX_PARTS} images.`
    );
  }
  const wholeCrc = crc32(bytes);
  const chunkSize = Math.ceil(bytes.length / total);
  const parts: QrCardPart[] = [];
  for (let i = 0; i < total; i++) {
    const start = i * chunkSize;
    const data = bytes.slice(start, Math.min(bytes.length, start + chunkSize));
    const part: QrCardPart = {
      setKey: setKey >>> 0,
      index: i + 1,
      total,
      data,
      bytes: new Uint8Array(0),
    };
    part.bytes = buildQrPartBytes(part, wholeCrc);
    parts.push(part);
  }
  return parts;
}

export function looksLikeQrCardPart(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 4 &&
    bytes[0] === QR_CARD_MAGIC[0] &&
    bytes[1] === QR_CARD_MAGIC[1] &&
    bytes[2] === QR_CARD_MAGIC[2] &&
    bytes[3] === QR_CARD_FORMAT_VERSION
  );
}

export function parseQrCardPart(bytes: Uint8Array): ParsedQrCardPart | null {
  if (bytes.length < 4) return null;
  if (
    bytes[0] !== QR_CARD_MAGIC[0] ||
    bytes[1] !== QR_CARD_MAGIC[1] ||
    bytes[2] !== QR_CARD_MAGIC[2] ||
    bytes[3] !== QR_CARD_FORMAT_VERSION
  ) {
    return null;
  }
  if (bytes.length < QR_PART_HEADER_BYTES) {
    return {
      setKey: 0,
      index: 0,
      total: 0,
      data: new Uint8Array(),
      wholeCrc: 0,
      valid: false,
      malformed: true,
    };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const setKey = view.getUint32(4, true);
  const index = bytes[8]!;
  const total = bytes[9]!;
  const dataLength = view.getUint16(10, true);
  const partCrc = view.getUint32(12, true);
  const wholeCrc = view.getUint32(16, true);
  const rangeOk =
    total >= 1 &&
    total <= QR_MAX_PARTS &&
    index >= 1 &&
    index <= total &&
    dataLength <= QR_PART_DATA_BYTES;
  if (!rangeOk) {
    return {
      setKey,
      index,
      total,
      data: new Uint8Array(),
      wholeCrc,
      valid: false,
      malformed: true,
    };
  }
  const lengthOk = bytes.length === QR_PART_HEADER_BYTES + dataLength;
  const data = lengthOk ? bytes.slice(QR_PART_HEADER_BYTES) : new Uint8Array();
  return {
    setKey,
    index,
    total,
    data,
    wholeCrc,
    valid: lengthOk && crc32(data) === partCrc,
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function joinNumbers(items: number[]): string {
  if (items.length <= 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

export function incompleteCardSetMessage(missing: number[], total: number): string {
  const single = missing.length === 1;
  const which = single
    ? `part ${missing[0]} of ${total} is missing`
    : `parts ${joinNumbers(missing)} of ${total} are missing`;
  return `This recipe card set is incomplete: ${which}. Add the missing image${single ? "" : "s"} and try again.`;
}

export function damagedCardDataMessage(total?: number): string {
  if (total != null && total > 1) {
    return `This recipe card data is damaged. Re-download all ${total} card images in the set and try again.`;
  }
  return "This recipe card data is damaged. Re-download the card image and try again.";
}

export const MIXED_CARD_SETS_MESSAGE =
  "These images are from different recipe card sets. Use images from one set and try again.";

/**
 * Reassemble scanned QR part bytes in any order. Duplicate identical parts are
 * ignored; conflicting/corrupt parts are unreadable (reported as missing).
 * Returns null when none of the bytes are new-format card parts.
 */
export async function reassembleQrCardParts(
  rawParts: Uint8Array[]
): Promise<RecipeCardPayload | null> {
  const parsed: ParsedQrCardPart[] = [];
  for (const raw of rawParts) {
    const part = parseQrCardPart(raw);
    if (part) parsed.push(part);
  }
  if (!parsed.length) return null;

  const setKey = parsed[0]!.setKey;
  if (parsed.some((part) => part.setKey !== setKey)) {
    throw new Error(MIXED_CARD_SETS_MESSAGE);
  }
  const total = parsed.find((part) => !part.malformed)?.total ?? 0;
  if (
    total < 1 ||
    total > QR_MAX_PARTS ||
    parsed.some((part) => part.malformed || part.total !== total)
  ) {
    throw new Error(
      damagedCardDataMessage(total >= 1 && total <= QR_MAX_PARTS ? total : undefined)
    );
  }

  const valid = new Map<number, ParsedQrCardPart>();
  const conflicted = new Set<number>();
  for (const part of parsed) {
    if (!part.valid || conflicted.has(part.index)) continue;
    const existing = valid.get(part.index);
    if (!existing) {
      valid.set(part.index, part);
    } else if (!sameBytes(existing.data, part.data) || existing.wholeCrc !== part.wholeCrc) {
      valid.delete(part.index);
      conflicted.add(part.index);
    }
  }

  const missing: number[] = [];
  for (let i = 1; i <= total; i++) if (!valid.has(i)) missing.push(i);
  if (missing.length) throw new Error(incompleteCardSetMessage(missing, total));

  const ordered = Array.from({ length: total }, (_, i) => valid.get(i + 1)!);
  const wholeCrc = ordered[0]!.wholeCrc;
  if (ordered.some((part) => part.wholeCrc !== wholeCrc)) {
    throw new Error(damagedCardDataMessage(total));
  }
  const payloadBytes = new Uint8Array(ordered.reduce((sum, part) => sum + part.data.length, 0));
  let offset = 0;
  for (const part of ordered) {
    payloadBytes.set(part.data, offset);
    offset += part.data.length;
  }
  if (crc32(payloadBytes) !== wholeCrc) throw new Error(damagedCardDataMessage(total));
  const payload = await decodeCompactPayload(payloadBytes);
  if (!payload) throw new Error(damagedCardDataMessage(total));
  return payload;
}

/** Render one part as a byte-mode QR code at error correction M. */
export async function renderQrPartDataUrl(part: QrCardPart): Promise<string> {
  const QRCode = (await import("qrcode")).default;
  return QRCode.toDataURL([{ data: part.bytes, mode: "byte" }], {
    errorCorrectionLevel: QR_ERROR_CORRECTION_LEVEL,
    version: QR_MAX_VERSION,
    margin: 2,
    width: 360,
    color: { dark: "#1a1214", light: "#ffffff" },
  });
}

export function parseRecipeCardJson(raw: string): RecipeCardPayload | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecipeCardPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function gzipBase64(json: string): Promise<string> {
  const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
  const buf = await new Response(stream).arrayBuffer();
  const bytes = new Uint8Array(buf);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

async function gunzipBase64(b64: string): Promise<string> {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).text();
}

/**
 * Legacy text QR encoding (LL1Z: gzip + base64 JSON, else LL1: JSON). New card
 * exports use the compact binary parts above; old cards still decode.
 */
export async function encodePayloadForQr(
  payload: RecipeCardPayload
): Promise<{ data: string; truncated: boolean }> {
  const full = JSON.stringify(payload);
  try {
    return { data: RECIPE_CARD_QR_PREFIX_GZ + (await gzipBase64(full)), truncated: false };
  } catch {
    return { data: RECIPE_CARD_QR_PREFIX + full, truncated: false };
  }
}

export async function decodePayloadFromQrData(data: string): Promise<RecipeCardPayload | null> {
  if (data.startsWith(RECIPE_CARD_QR_PREFIX_GZ)) {
    try {
      const json = await gunzipBase64(data.slice(RECIPE_CARD_QR_PREFIX_GZ.length));
      return parseRecipeCardJson(json);
    } catch {
      return null;
    }
  }
  if (data.startsWith(RECIPE_CARD_QR_PREFIX)) {
    return parseRecipeCardJson(data.slice(RECIPE_CARD_QR_PREFIX.length));
  }
  // Bare JSON QR
  return parseRecipeCardJson(data);
}

/** PNG tEXt is Latin-1 only — store UTF-8 JSON as base64. */
const METADATA_B64_PREFIX = "b64:";

function utf8ToBase64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

function base64ToUtf8(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function encodeMetadataText(payload: RecipeCardPayload): string {
  return METADATA_B64_PREFIX + utf8ToBase64(JSON.stringify(payload));
}

function decodeMetadataText(raw: string): RecipeCardPayload | null {
  if (raw.startsWith(METADATA_B64_PREFIX)) {
    try {
      return parseRecipeCardJson(base64ToUtf8(raw.slice(METADATA_B64_PREFIX.length)));
    } catch {
      return null;
    }
  }
  // Legacy plain JSON (ASCII-only exports)
  return parseRecipeCardJson(raw);
}

export function injectPngRecipeMetadata(
  pngBytes: Uint8Array,
  payload: RecipeCardPayload
): Uint8Array {
  const chunks = extract(pngBytes);
  const filtered = chunks.filter((c) => {
    if (c.name !== "tEXt" && c.name !== "zTXt") return true;
    try {
      const decoded = text.decode(c.data);
      return decoded.keyword !== RECIPE_CARD_PNG_KEYWORD;
    } catch {
      return true;
    }
  });
  const textChunk = text.encode(RECIPE_CARD_PNG_KEYWORD, encodeMetadataText(payload));
  // Insert after IHDR
  const ihdrIdx = filtered.findIndex((c) => c.name === "IHDR");
  const insertAt = ihdrIdx >= 0 ? ihdrIdx + 1 : 1;
  filtered.splice(insertAt, 0, textChunk);
  return encode(filtered);
}

export function extractPngRecipeMetadata(pngBytes: Uint8Array): RecipeCardPayload | null {
  try {
    const chunks = extract(pngBytes);
    for (const chunk of chunks) {
      if (chunk.name !== "tEXt" && chunk.name !== "zTXt") continue;
      try {
        const decoded = text.decode(chunk.data);
        if (decoded.keyword === RECIPE_CARD_PNG_KEYWORD) {
          return decodeMetadataText(decoded.text);
        }
      } catch {
        // One unreadable tEXt chunk must not hide the others.
      }
    }
  } catch {
    return null;
  }
  return null;
}

export async function pngDataUrlWithMetadata(
  dataUrl: string,
  payload: RecipeCardPayload
): Promise<string> {
  const res = await fetch(dataUrl);
  const buf = new Uint8Array(await res.arrayBuffer());
  const withMeta = injectPngRecipeMetadata(buf, payload);
  const blob = new Blob([Uint8Array.from(withMeta)], { type: "image/png" });
  return URL.createObjectURL(blob);
}
