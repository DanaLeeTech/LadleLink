import { parseRecipeText, scoreParsedRecipe } from "@ladlelink/parser";
import type { ParsedRecipe, RecipeCardPayload } from "@ladlelink/types";
import {
  decodePayloadFromQrData,
  extractPngRecipeMetadata,
  looksLikeQrCardPart,
  parseQrCardPart,
  payloadToParsedRecipe,
  reassembleQrCardParts,
} from "./recipe-card-payload";

export type ImageImportSource = "metadata" | "qr" | "ocr";

export interface ImageImportResult {
  recipe: ParsedRecipe;
  source: ImageImportSource;
}

export const MAX_IMPORT_IMAGES = 20;
export const MAX_IMPORT_IMAGE_MB = 25;
export const MAX_IMPORT_IMAGE_BYTES = MAX_IMPORT_IMAGE_MB * 1024 * 1024;
export const MAX_IMPORT_IMAGE_PIXELS = 25_000_000;
const MAX_QR_BUFFER_PIXELS = 12_000_000;

export function assertImageFileSize(name: string, bytes: number): void {
  if (bytes > MAX_IMPORT_IMAGE_BYTES) {
    throw new Error(
      `"${name || "image"}" is too large to import (over ${MAX_IMPORT_IMAGE_MB} MB per image). Choose a smaller image.`
    );
  }
}

export function assertImagePixels(name: string, width: number, height: number): void {
  if (!(width > 0) || !(height > 0)) {
    throw new Error(`"${name || "image"}" could not be read as an image.`);
  }
  if (width * height > MAX_IMPORT_IMAGE_PIXELS) {
    const megapixels = Math.round(MAX_IMPORT_IMAGE_PIXELS / 1_000_000);
    throw new Error(
      `"${name || "image"}" is too large to import (${width} × ${height} pixels is over the ${megapixels} megapixel limit). Resize it and try again.`
    );
  }
}

export interface PixelImage {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

interface QrScan {
  data: string;
  binaryData: number[];
}

/** Up to this many QR codes are read from one image. */
export const MAX_QR_CODES_PER_IMAGE = 6;

export interface QrScanResult {
  payload: RecipeCardPayload | null;
  /** Unique new-format binary QR parts found in the image, in scan order. */
  parts: Uint8Array[];
}

function isPngBytes(buf: Uint8Array): boolean {
  return (
    buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
  );
}

async function readImageFileBytes(file: File): Promise<Uint8Array> {
  assertImageFileSize(file.name, file.size);
  const buf = new Uint8Array(await file.arrayBuffer());
  assertImageFileSize(file.name, buf.byteLength);
  return buf;
}

function releaseCanvas(canvas: HTMLCanvasElement): void {
  canvas.width = 0;
  canvas.height = 0;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Could not load image"));
    img.src = url;
  });
}

async function decodeImageBytesToData(bytes: Uint8Array, file: File): Promise<PixelImage> {
  const isPng = isPngBytes(bytes);
  const blob = new Blob([Uint8Array.from(bytes)], {
    type: file.type || (isPng ? "image/png" : "image/*"),
  });
  const url = URL.createObjectURL(blob);
  try {
    const img = await loadImage(url);
    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    assertImagePixels(file.name, width, height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      releaseCanvas(canvas);
      throw new Error("Could not read image");
    }
    ctx.drawImage(img, 0, 0);
    const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    releaseCanvas(canvas);
    return imageData;
  } finally {
    URL.revokeObjectURL(url);
  }
}

function cropImageData(source: PixelImage, x: number, y: number, w: number, h: number): PixelImage {
  const sx = Math.max(0, Math.floor(x));
  const sy = Math.max(0, Math.floor(y));
  const sw = Math.max(1, Math.min(Math.floor(w), source.width - sx));
  const sh = Math.max(1, Math.min(Math.floor(h), source.height - sy));
  const data = new Uint8ClampedArray(sw * sh * 4);
  for (let row = 0; row < sh; row++) {
    const start = ((sy + row) * source.width + sx) * 4;
    data.set(source.data.subarray(start, start + sw * 4), row * sw * 4);
  }
  return { data, width: sw, height: sh };
}

/** Nearest-neighbour resize so small QRs in screenshots have more modules for jsQR. */
function scaleImageData(source: PixelImage, scale: number): PixelImage {
  if (scale === 1) return source;
  const dw = Math.max(1, Math.round(source.width * scale));
  const dh = Math.max(1, Math.round(source.height * scale));
  const data = new Uint8ClampedArray(dw * dh * 4);
  for (let y = 0; y < dh; y++) {
    const sy = Math.min(source.height - 1, Math.floor(y / scale));
    for (let x = 0; x < dw; x++) {
      const sx = Math.min(source.width - 1, Math.floor(x / scale));
      const si = (sy * source.width + sx) * 4;
      const di = (y * dw + x) * 4;
      data[di] = source.data[si]!;
      data[di + 1] = source.data[si + 1]!;
      data[di + 2] = source.data[si + 2]!;
      data[di + 3] = source.data[si + 3]!;
    }
  }
  return { data, width: dw, height: dh };
}

type JsQR = typeof import("jsqr").default;

interface QrRegion {
  x: number;
  y: number;
  w: number;
  h: number;
}

function qrRegionSpecs(width: number, height: number): QrRegion[] {
  const regions: QrRegion[] = [{ x: 0, y: 0, w: width, h: height }];
  // Footer crops sized to isolate one of two side-by-side card QR codes.
  const footY = Math.round(height * 0.65);
  const footH = Math.max(1, height - footY);
  const leftW = Math.min(width, Math.max(1, Math.round(width * 0.6)));
  const rightX = Math.min(width - 1, Math.round(width * 0.55));
  regions.push({ x: 0, y: footY, w: leftW, h: footH });
  regions.push({ x: rightX, y: footY, w: width - rightX, h: footH });
  regions.push({ x: 0, y: footY, w: width, h: footH });
  const halfW = Math.max(1, Math.round(width / 2));
  const halfH = Math.max(1, Math.round(height / 2));
  const bandY = height - halfH;
  regions.push({ x: 0, y: bandY, w: halfW, h: halfH });
  regions.push({ x: width - halfW, y: bandY, w: halfW, h: halfH });
  const cropW = Math.max(1, Math.round(width * 0.7));
  const cropH = Math.max(1, Math.round(height * 0.55));
  const xs = [0, width - cropW];
  const ys = [0, Math.round((height - cropH) / 2), height - cropH];
  for (const y of ys) {
    for (const x of xs) regions.push({ x, y, w: cropW, h: cropH });
  }
  return regions;
}

interface FoundQrScan {
  scan: QrScan;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

function findOneQr(
  jsQR: JsQR,
  working: PixelImage,
  regions: QrRegion[],
  scales: number[]
): FoundQrScan | null {
  const full = { x: 0, y: 0, w: working.width, h: working.height };
  for (const scale of scales) {
    for (const spec of regions) {
      const targetW = scale === 1 ? spec.w : Math.max(1, Math.round(spec.w * scale));
      const targetH = scale === 1 ? spec.h : Math.max(1, Math.round(spec.h * scale));
      if (targetW * targetH > MAX_QR_BUFFER_PIXELS) continue;
      const isFull =
        spec.x === full.x && spec.y === full.y && spec.w === full.w && spec.h === full.h;
      const base = isFull ? working : cropImageData(working, spec.x, spec.y, spec.w, spec.h);
      const scaled = scale === 1 ? base : scaleImageData(base, scale);
      let code: ReturnType<JsQR> = null;
      try {
        code = jsQR(scaled.data, scaled.width, scaled.height, {
          inversionAttempts: "attemptBoth",
        });
      } catch {
        code = null;
      }
      if (!code) continue;
      const corners = [
        code.location.topLeftCorner,
        code.location.topRightCorner,
        code.location.bottomRightCorner,
        code.location.bottomLeftCorner,
      ];
      const mapX = (value: number) => spec.x + (value / scaled.width) * base.width;
      const mapY = (value: number) => spec.y + (value / scaled.height) * base.height;
      const xs = corners.map((point) => mapX(point.x));
      const ys = corners.map((point) => mapY(point.y));
      return {
        scan: { data: code.data, binaryData: code.binaryData },
        minX: Math.min(...xs),
        minY: Math.min(...ys),
        maxX: Math.max(...xs),
        maxY: Math.max(...ys),
      };
    }
  }
  return null;
}

/** Mask a decoded QR (slightly padded) with white so the next scan finds others. */
function maskFoundQr(working: PixelImage, found: FoundQrScan): void {
  const width = found.maxX - found.minX;
  const height = found.maxY - found.minY;
  const pad = Math.max(4, Math.ceil(Math.max(width, height) * 0.06));
  const x0 = Math.max(0, Math.floor(found.minX - pad));
  const y0 = Math.max(0, Math.floor(found.minY - pad));
  const x1 = Math.min(working.width, Math.ceil(found.maxX + pad));
  const y1 = Math.min(working.height, Math.ceil(found.maxY + pad));
  for (let y = y0; y < y1; y++) {
    working.data.fill(255, (y * working.width + x0) * 4, (y * working.width + x1) * 4);
  }
}

function bytesKey(bytes: Uint8Array): string {
  return Array.from(bytes).join(",");
}

/**
 * Read every QR code on one image (up to MAX_QR_CODES_PER_IMAGE): the full
 * frame, footer halves/band and overlapping crops at a few scales. Each decoded
 * code is masked on a working pixel copy and rescanned, so side-by-side QR codes
 * are all found. New binary card parts are deduplicated; old LL1:/LL1Z: text
 * QRs still decode as payloads.
 */
export async function scanQrCodesInImage(imageData: PixelImage): Promise<QrScanResult> {
  const { default: jsQR } = await import("jsqr");
  const working: PixelImage = {
    data: new Uint8ClampedArray(imageData.data),
    width: imageData.width,
    height: imageData.height,
  };
  const regions = qrRegionSpecs(working.width, working.height);
  const scales = [1, 0.75, 2];
  const parts: Uint8Array[] = [];
  const seenParts = new Set<string>();
  for (let foundCount = 0; foundCount < MAX_QR_CODES_PER_IMAGE; foundCount++) {
    const found = findOneQr(jsQR, working, regions, scales);
    if (!found) break;
    maskFoundQr(working, found);
    const bytes = Uint8Array.from(found.scan.binaryData);
    if (looksLikeQrCardPart(bytes)) {
      const key = bytesKey(bytes);
      if (!seenParts.has(key)) {
        seenParts.add(key);
        parts.push(bytes);
        const parsed = parseQrCardPart(bytes);
        if (parsed && !parsed.malformed && parsed.valid && parts.length >= parsed.total) {
          return { payload: null, parts };
        }
      }
      continue;
    }
    const payload = await decodePayloadFromQrData(found.scan.data);
    if (payload) return { payload, parts: [] };
  }
  return { payload: null, parts };
}

/** Instagram / phone-screenshot chrome that OCR often picks up. */
const OCR_CHROME_LINE =
  /^(?:liked by|view (?:all )?(?:\d+ )?comments?|what do you think(?: of this)?\??|add a comment(?:\.\.\.)?|suggested for you|sponsored|follow|following|message|share|save|send|see translation|view replies?|original audio|\d+\s*(?:hours?|minutes?|days?|weeks?)\s+ago|just now|\d+[hmwd]|photo by|video by)$/i;

/**
 * Strip obvious phone / Instagram UI lines from OCR text before parsing.
 */
export function cleanOcrText(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((raw) => {
      const line = raw.trim();
      if (!line) return true;
      // Status-bar clock ("16:38" or "16:38 cm")
      if (/^\d{1,2}:\d{2}\b/.test(line)) return false;
      if (OCR_CHROME_LINE.test(line)) return false;
      // Battery / signal glyphs
      if (/^[\d\s%|]+$/.test(line) && line.includes("%")) return false;
      return true;
    })
    .join("\n");
}

function tryParseOcrText(text: string): ParsedRecipe | null {
  const cleaned = cleanOcrText(text);
  if (!cleaned.trim()) return null;
  try {
    return parseRecipeText(cleaned);
  } catch {
    return null;
  }
}

/** OCR lines that differ only in case, spacing or punctuation still count as the same line. */
function normalizeOcrLine(line: string): string {
  return line
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

const MAX_STITCH_OVERLAP_LINES = 60;
/** Status-bar / nav-bar OCR crumbs at the seam before the real overlap starts. */
const STITCH_SEAM_JUNK_LINES = 3;

function sameOcrLine(a: string, b: string): boolean {
  return normalizeOcrLine(a) === normalizeOcrLine(b);
}

/**
 * Where the next photo's text resumes the previous one: return how much of the
 * accumulated text to keep and which line of the next text starts the new content.
 */
function findStitchOverlap(a: string[], b: string[]): { keepA: number; fromB: number } | null {
  // Clean overlap: the next text starts exactly on the shared lines.
  for (let k = Math.min(a.length, b.length, MAX_STITCH_OVERLAP_LINES); k > 0; k--) {
    let same = true;
    for (let i = 0; i < k && same; i++) same = sameOcrLine(a[a.length - k + i], b[i]);
    if (same) return { keepA: a.length, fromB: k };
  }

  // Noisy seam: junk ahead of the shared run (status bar) and after it (nav bar, cut-off line).
  let best: { keepA: number; fromB: number; run: number } | null = null;
  const mostHeadJunk = Math.min(STITCH_SEAM_JUNK_LINES, b.length - 1);
  for (let fromB = 0; fromB <= mostHeadJunk; fromB++) {
    for (let keepA = Math.max(0, a.length - MAX_STITCH_OVERLAP_LINES); keepA < a.length; keepA++) {
      let run = 0;
      while (
        keepA + run < a.length &&
        fromB + run < b.length &&
        sameOcrLine(a[keepA + run], b[fromB + run])
      ) {
        run++;
      }
      if (run >= 2 && (!best || run > best.run)) best = { keepA, fromB, run };
    }
  }
  if (best) return { keepA: best.keepA, fromB: best.fromB };

  // A line cut at the bottom of the first photo reappears complete at the top of the next.
  const cut = normalizeOcrLine(a[a.length - 1] ?? "");
  if (cut.length >= 20 && normalizeOcrLine(b[0] ?? "").startsWith(cut)) {
    return { keepA: a.length - 1, fromB: 0 };
  }
  return null;
}

/**
 * Join OCR texts from consecutive photos of one recipe, dropping the lines the
 * photos overlap on. Small OCR junk at the seam is tolerated both sides.
 * Blank OCR lines are dropped: the parser ignores them, and one screenshot may
 * have a blank between every line while the next has none.
 */
export function stitchOcrTexts(texts: string[]): string {
  let lines: string[] = [];
  for (const text of texts) {
    const next = text.split("\n").filter((line) => line.trim());
    if (!next.length) continue;

    const overlap = lines.length ? findStitchOverlap(lines, next) : null;
    lines = overlap
      ? lines.slice(0, overlap.keepA).concat(next.slice(overlap.fromB))
      : lines.concat(next);
  }
  return lines.join("\n");
}

function pickBestRecipe(candidates: ParsedRecipe[]): ParsedRecipe | null {
  if (!candidates.length) return null;
  return candidates.reduce((best, cur) => {
    const curScore = scoreParsedRecipe(cur);
    const bestScore = scoreParsedRecipe(best);
    if (curScore !== bestScore) return curScore > bestScore ? cur : best;
    // Tie-break: prefer the longer, non-ingredient title
    return (cur.title?.length ?? 0) > (best.title?.length ?? 0) ? cur : best;
  });
}

async function imageDataToPngBlob(imageData: PixelImage): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = imageData.width;
  canvas.height = imageData.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Could not prepare image for OCR");
  const pixels = ctx.createImageData(imageData.width, imageData.height);
  pixels.data.set(imageData.data);
  ctx.putImageData(pixels, 0, 0);
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      releaseCanvas(canvas);
      if (blob) resolve(blob);
      else reject(new Error("Could not encode image for OCR"));
    }, "image/png");
  });
}

type Recognize = (input: File | Blob) => Promise<string>;

async function withOcrWorker<T>(fn: (recognize: Recognize) => Promise<T>): Promise<T> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng");
  try {
    const recognize: Recognize = async (input) => {
      const {
        data: { text },
      } = await worker.recognize(input);
      return text;
    };
    return await fn(recognize);
  } finally {
    await worker.terminate();
  }
}

/**
 * Import a recipe from an image file.
 * Order: PNG metadata → QR (old card or new card part) → OCR + plaintext parse
 * (caption-band compare on portraits).
 */
export async function importRecipeFromImage(
  file: File,
  onProgress?: (message: string) => void
): Promise<ImageImportResult> {
  onProgress?.("Reading image…");
  const pngBytes = await readImageFileBytes(file);

  if (isPngBytes(pngBytes)) {
    onProgress?.("Checking embedded recipe data…");
    const fromMeta = extractPngRecipeMetadata(pngBytes);
    if (fromMeta) {
      return { recipe: payloadToParsedRecipe(fromMeta), source: "metadata" };
    }
  }

  const imageData = await decodeImageBytesToData(pngBytes, file);
  const width = imageData.width;
  const height = imageData.height;

  onProgress?.("Scanning QR code…");
  const scanned = await scanQrCodesInImage(imageData);
  if (scanned.payload) {
    return { recipe: payloadToParsedRecipe(scanned.payload), source: "qr" };
  }
  if (scanned.parts.length) {
    // A card part alone: a 1-part card works; a multi-part set reports missing parts.
    const payload = await reassembleQrCardParts(scanned.parts);
    if (payload) return { recipe: payloadToParsedRecipe(payload), source: "qr" };
  }

  onProgress?.("Reading text from image (OCR)…");
  const recipe = await withOcrWorker(async (recognize) => {
    const candidates: ParsedRecipe[] = [];
    const texts: string[] = [];

    const fullText = await recognize(file);
    texts.push(fullText);
    const fromFull = tryParseOcrText(fullText);
    if (fromFull) candidates.push(fromFull);

    // Tall phone screenshots: also OCR the caption band and keep the better parse
    const isPortrait = height >= width * 1.35;
    const fullLooksWeak =
      !fromFull || fromFull.ingredients.length < 2 || scoreParsedRecipe(fromFull) < 25;

    if (isPortrait || fullLooksWeak) {
      onProgress?.("Trying caption area…");
      const captionBand = cropImageData(imageData, 0, height * 0.45, width, height * 0.55);
      const captionBlob = await imageDataToPngBlob(captionBand);
      const captionText = await recognize(captionBlob);
      texts.push(captionText);
      const fromCaption = tryParseOcrText(captionText);
      if (fromCaption) candidates.push(fromCaption);
    }

    const best = pickBestRecipe(candidates);
    if (best) return best;

    if (texts.every((t) => !t.trim())) {
      throw new Error("No text found in the image");
    }

    const fallback = cleanOcrText(texts.find((t) => t.trim()) || "");
    return parseRecipeText(fallback);
  });

  onProgress?.("Parsing recipe text…");
  return { recipe, source: "ocr" };
}

/**
 * Import one recipe spread across up to 20 images. Full PNG metadata or a full
 * old-style QR in any image wins. New QR parts are collected one image at a
 * time, then reassembled in any order (missing/corrupt parts produce a clear
 * message). Otherwise each image's OCR text is stitched and parsed as before.
 */
export async function importRecipeFromImages(
  files: File[],
  onProgress?: (message: string) => void
): Promise<ImageImportResult> {
  if (!files.length) throw new Error("Choose an image file first.");
  if (files.length > MAX_IMPORT_IMAGES) {
    throw new Error(`Choose up to ${MAX_IMPORT_IMAGES} images at a time.`);
  }
  if (files.length === 1) return importRecipeFromImage(files[0]!, onProgress);

  // Check file sizes up front so an oversized image is named before any decode.
  for (const file of files) assertImageFileSize(file.name, file.size);

  const parts: Uint8Array[] = [];
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!;
    const label = `Checking image ${i + 1} of ${files.length} for recipe data…`;
    onProgress?.(label);
    const pngBytes = await readImageFileBytes(file);
    if (isPngBytes(pngBytes)) {
      const fromMeta = extractPngRecipeMetadata(pngBytes);
      if (fromMeta) {
        return { recipe: payloadToParsedRecipe(fromMeta), source: "metadata" };
      }
    }
    const imageData = await decodeImageBytesToData(pngBytes, file);
    const scanned = await scanQrCodesInImage(imageData);
    if (scanned.payload) {
      return { recipe: payloadToParsedRecipe(scanned.payload), source: "qr" };
    }
    if (scanned.parts.length) parts.push(...scanned.parts);
  }

  if (parts.length) {
    const payload = await reassembleQrCardParts(parts);
    if (payload) return { recipe: payloadToParsedRecipe(payload), source: "qr" };
  }

  const recipe = await withOcrWorker(async (recognize) => {
    const texts: string[] = [];
    for (let i = 0; i < files.length; i++) {
      onProgress?.(`Reading image ${i + 1} of ${files.length} (OCR)…`);
      texts.push(cleanOcrText(await recognize(files[i]!)));
    }
    const stitched = stitchOcrTexts(texts);
    if (!stitched.trim()) throw new Error("No text found in the images");
    return parseRecipeText(stitched);
  });

  onProgress?.("Parsing recipe text…");
  return { recipe, source: "ocr" };
}
