import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_QR_CODES_PER_IMAGE,
  assertImageFileSize,
  assertImagePixels,
  cleanOcrText,
  importRecipeFromImage,
  importRecipeFromImages,
  MAX_IMPORT_IMAGE_BYTES,
  MAX_IMPORT_IMAGE_MB,
  MAX_IMPORT_IMAGE_PIXELS,
  MAX_IMPORT_IMAGES,
  scanQrCodesInImage,
  stitchOcrTexts,
  type PixelImage,
} from "./recipe-card-import";
import {
  buildRecipeCardPayload,
  encodePayloadForQr,
  MIXED_CARD_SETS_MESSAGE,
  planQrParts,
  reassembleQrCardParts,
} from "./recipe-card-payload";

describe("cleanOcrText", () => {
  it("keeps recipe caption lines and drops Instagram chrome", () => {
    const raw = `
16:38
makeretemiringa
28 Milo Weet-Bix Balls for LESS than $5!
Ingredients
12 Weet-Bix, crushed
1/2 cup desiccated coconut
What do you think of this?
49%
`.trim();
    const cleaned = cleanOcrText(raw);
    assert.match(cleaned, /28 Milo Weet-Bix Balls/);
    assert.match(cleaned, /12 Weet-Bix/);
    assert.doesNotMatch(cleaned, /What do you think/);
    assert.doesNotMatch(cleaned, /^16:38$/m);
    assert.doesNotMatch(cleaned, /49%/);
  });
});

describe("stitchOcrTexts", () => {
  it("joins texts with no shared lines", () => {
    const stitched = stitchOcrTexts(["Title\n1 cup flour", "1 tsp salt\nMix."]);
    assert.equal(stitched, "Title\n1 cup flour\n1 tsp salt\nMix.");
  });

  it("drops the one-line overlap between consecutive photos", () => {
    const stitched = stitchOcrTexts([
      "For the dough:\n1/2 cup water\n1 tsp honey",
      "1 tsp honey\n1 tsp yeast\nMix.",
    ]);
    assert.equal(stitched, "For the dough:\n1/2 cup water\n1 tsp honey\n1 tsp yeast\nMix.");
  });

  it("drops a multi-line overlap and ignores case, punctuation and spacing", () => {
    const stitched = stitchOcrTexts([
      "Ingredients\nOlives\nFresh basil leaves",
      "olives\nFRESH basil leaves\nBake 20 min.",
    ]);
    assert.equal(stitched, "Ingredients\nOlives\nFresh basil leaves\nBake 20 min.");
  });

  it("trims blank padding at the seam without keeping double blanks", () => {
    const stitched = stitchOcrTexts(["1 tsp salt\n\n\n", "\n\n1 tsp yeast\nMix."]);
    assert.equal(stitched, "1 tsp salt\n1 tsp yeast\nMix.");
  });
  it("keeps both texts whole when their boundary lines differ", () => {
    const stitched = stitchOcrTexts(["2 eggs", "1 cup milk"]);
    assert.equal(stitched, "2 eggs\n1 cup milk");
  });

  it("skips an OCR junk line at the top of the next image and trims the overlap", () => {
    const stitched = stitchOcrTexts([
      "In a small bowl, mix water and yeast.\nLet it sit for 10 minutes.\nCover the bowl.",
      "1313 j & o=1@\nLet it sit for 10 minutes.\nCover the bowl.\nBake.",
    ]);
    assert.equal(
      stitched,
      "In a small bowl, mix water and yeast.\nLet it sit for 10 minutes.\nCover the bowl.\nBake."
    );
  });

  it("completes a line cut off at the bottom of one image", () => {
    const stitched = stitchOcrTexts([
      "Cover the bowl.\nTip: You can place a bowl of hot water inside your",
      "Tip: You can place a bowl of hot water inside your switched-off oven.\nBake.",
    ]);
    assert.equal(
      stitched,
      "Cover the bowl.\nTip: You can place a bowl of hot water inside your switched-off oven.\nBake."
    );
  });

  it("matches the overlap when OCR junk sits on both sides of the seam", () => {
    const stitched = stitchOcrTexts([
      "Cover the bowl.\ndough rise until doubled.\nTip: You can place a bowl of hot water inside your\n| ® 4",
      "13113 0 & QO=u@\nLet it sit for 10 minutes.\nCover the bowl.\ndough rise until doubled.\n\nTip: You can place a bowl of hot water inside your\nswitched-off oven.\nBake.",
    ]);
    assert.equal(
      stitched,
      "Cover the bowl.\ndough rise until doubled.\nTip: You can place a bowl of hot water inside your\nswitched-off oven.\nBake."
    );
  });

  it("matches when one image has blank lines between lines and the next has none", () => {
    const stitched = stitchOcrTexts([
      "Let it sit for 10 minutes.\n\nIn a large bowl, combine flour.\n\nCover the bowl.\n\nTip: You can place a bowl of hot water inside your\n\n| ® 4",
      "In a large bowl, combine flour.\nCover the bowl.\nTip: You can place a bowl of hot water inside your\nswitched-off oven.\nBake.",
    ]);
    assert.equal(
      stitched,
      "Let it sit for 10 minutes.\nIn a large bowl, combine flour.\nCover the bowl.\nTip: You can place a bowl of hot water inside your\nswitched-off oven.\nBake."
    );
  });
});

describe("image import limits", () => {
  it("accepts up to 20 images and rejects a larger batch with a clear message", async () => {
    assert.equal(MAX_IMPORT_IMAGES, 20);
    const files = Array.from({ length: 21 }, (_, i) => ({
      name: `card-${i + 1}.png`,
      size: 100,
      type: "image/png",
    })) as unknown as File[];
    await assert.rejects(importRecipeFromImages(files), /Choose up to 20 images at a time\./);
  });

  it("caps each image at 25 MB and names the oversized image", async () => {
    assert.equal(MAX_IMPORT_IMAGE_MB, 25);
    assert.equal(MAX_IMPORT_IMAGE_BYTES, 25 * 1024 * 1024);
    assert.doesNotThrow(() => assertImageFileSize("ok.jpg", MAX_IMPORT_IMAGE_BYTES));
    assert.throws(
      () => assertImageFileSize("holiday-pic.jpg", MAX_IMPORT_IMAGE_BYTES + 1),
      /"holiday-pic\.jpg" is too large to import \(over 25 MB per image\)\. Choose a smaller image\./
    );
    const oversized = {
      name: "huge-card.png",
      size: MAX_IMPORT_IMAGE_BYTES + 1,
      type: "image/png",
      arrayBuffer: async () => new ArrayBuffer(0),
    } as unknown as File;
    await assert.rejects(
      importRecipeFromImage(oversized),
      /"huge-card\.png" is too large to import \(over 25 MB per image\)/
    );
    await assert.rejects(
      importRecipeFromImages([
        { name: "small.png", size: 100, type: "image/png" } as unknown as File,
        oversized,
      ]),
      /"huge-card\.png" is too large to import \(over 25 MB per image\)/
    );
  });

  it("caps images at 25 megapixels before decoding and names the image", async () => {
    assert.equal(MAX_IMPORT_IMAGE_PIXELS, 25_000_000);
    assert.doesNotThrow(() => assertImagePixels("5000.png", 5000, 5000));
    assert.throws(
      () => assertImagePixels("poster.png", 6000, 5000),
      /"poster\.png" is too large to import \(6000 × 5000 pixels is over the 25 megapixel limit\)\. Resize it and try again\./
    );
  });
});

function pseudoRandomText(length: number, seed = 123456789): string {
  let state = seed >>> 0;
  let out = "";
  for (let i = 0; i < length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    out += String.fromCharCode(33 + (state % 90));
  }
  return out;
}

function twoPartPayload(notes = pseudoRandomText(600)) {
  const payload = buildRecipeCardPayload({
    title: "Two QR Muffins",
    servings: 6,
    ingredients: [
      { quantity: 2, unit: "cup", name: "flour" },
      { quantity: 1, unit: "cup", name: "milk" },
    ],
    steps: ["Mix the batter.", "Bake until golden."],
    notes,
    sourceUrl: "https://example.com/muffins",
  });
  return payload;
}

interface QrMatrix {
  size: number;
  get(x: number, y: number): boolean;
}

async function byteQrMatrix(bytes: Uint8Array): Promise<QrMatrix> {
  const { default: QRCode } = await import("qrcode");
  const qr = QRCode.create([{ data: bytes, mode: "byte" }], {
    errorCorrectionLevel: "M",
    version: 18,
  });
  return { size: qr.modules.size, get: (x, y) => Boolean(qr.modules.get(x, y)) };
}

async function textQrMatrix(data: string): Promise<QrMatrix> {
  const { default: QRCode } = await import("qrcode");
  const qr = QRCode.create(data, { errorCorrectionLevel: "M" });
  return { size: qr.modules.size, get: (x, y) => Boolean(qr.modules.get(x, y)) };
}

function drawQr(image: PixelImage, matrix: QrMatrix, x: number, y: number, scale: number): void {
  for (let my = 0; my < matrix.size; my++) {
    for (let mx = 0; mx < matrix.size; mx++) {
      if (!matrix.get(mx, my)) continue;
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const i = ((y + my * scale + dy) * image.width + (x + mx * scale + dx)) * 4;
          image.data[i] = 0;
          image.data[i + 1] = 0;
          image.data[i + 2] = 0;
        }
      }
    }
  }
}

async function composeQrImage(
  matrices: QrMatrix[],
  options: { scale?: number; gap?: number; isText?: boolean } = {}
): Promise<PixelImage> {
  const scale = options.scale ?? 3;
  const gap = options.gap ?? 36;
  const quiet = 4 * scale;
  let x = quiet;
  let maxH = 0;
  const placements: Array<{ matrix: QrMatrix; x: number }> = [];
  for (const matrix of matrices) {
    placements.push({ matrix, x });
    const w = matrix.size * scale;
    x += w + gap;
    maxH = Math.max(maxH, matrix.size * scale);
  }
  const width = x - gap + quiet;
  const height = Math.max(maxH + quiet * 2, width);
  const data = new Uint8ClampedArray(width * height * 4).fill(255);
  const image: PixelImage = { data, width, height };
  const y = height - quiet - maxH;
  for (const placement of placements) {
    drawQr(image, placement.matrix, placement.x, y, scale);
  }
  return image;
}

describe("multi-QR recipe card import", () => {
  it("reads two side-by-side QR parts on one image and reassembles the recipe", async () => {
    const payload = twoPartPayload();
    const parts = await planQrParts(payload);
    assert.equal(parts.length, 2);
    const matrices = await Promise.all(parts.map((part) => byteQrMatrix(part.bytes)));
    const image = await composeQrImage(matrices);
    const scanned = await scanQrCodesInImage(image);
    assert.equal(scanned.payload, null);
    assert.equal(scanned.parts.length, 2);
    const restored = await reassembleQrCardParts(scanned.parts);
    assert.deepEqual(restored, payload);
  });

  it("deduplicates identical QR parts read from one image", async () => {
    const payload = twoPartPayload();
    const parts = await planQrParts(payload);
    const first = await byteQrMatrix(parts[0]!.bytes);
    const image = await composeQrImage([first, first]);
    const scanned = await scanQrCodesInImage(image);
    assert.equal(scanned.parts.length, 1);
    assert.deepEqual(scanned.parts[0], parts[0]!.bytes);
    const restored = await reassembleQrCardParts([scanned.parts[0]!, parts[1]!.bytes]);
    assert.deepEqual(restored, payload);
  });

  it("collects shuffled multi-image parts in any order and reports a missing part", async () => {
    const payload = twoPartPayload();
    const parts = await planQrParts(payload);
    const matrices = await Promise.all(parts.map((part) => byteQrMatrix(part.bytes)));
    const second = await composeQrImage([matrices[1]!]);
    const first = await composeQrImage([matrices[0]!]);
    const scannedFirst = await scanQrCodesInImage(second);
    const scannedSecond = await scanQrCodesInImage(first);
    const collected = [...scannedFirst.parts, ...scannedSecond.parts];
    assert.equal(collected.length, 2);
    assert.deepEqual(await reassembleQrCardParts(collected), payload);

    const onlyOne = await scanQrCodesInImage(first);
    assert.equal(onlyOne.parts.length, 1);
    await assert.rejects(
      reassembleQrCardParts(onlyOne.parts),
      /This recipe card set is incomplete: part 2 of 2 is missing\. Add the missing image and try again\./
    );
  });

  it("rejects parts from two different card sets read from one image", async () => {
    const a = await planQrParts(twoPartPayload(pseudoRandomText(600, 11)), 2, 111);
    const b = await planQrParts(twoPartPayload(pseudoRandomText(600, 22)), 2, 222);
    const matrices = await Promise.all([byteQrMatrix(a[0]!.bytes), byteQrMatrix(b[1]!.bytes)]);
    const image = await composeQrImage(matrices);
    const scanned = await scanQrCodesInImage(image);
    assert.equal(scanned.parts.length, 2);
    await assert.rejects(
      reassembleQrCardParts(scanned.parts),
      (err: Error) => err.message === MIXED_CARD_SETS_MESSAGE
    );
  });

  it("still decodes a legacy single text QR card", async () => {
    const payload = twoPartPayload();
    const { data } = await encodePayloadForQr(payload);
    const matrix = await textQrMatrix(data);
    const image = await composeQrImage([matrix], { scale: 4 });
    const scanned = await scanQrCodesInImage(image);
    assert.equal(scanned.parts.length, 0);
    assert.deepEqual(scanned.payload, payload);
  });

  it("reads both side-by-side QR parts after lossy recompression noise", async () => {
    const payload = twoPartPayload();
    const parts = await planQrParts(payload);
    const matrices = await Promise.all(parts.map((part) => byteQrMatrix(part.bytes)));
    const image = await composeQrImage(matrices);
    // Deterministic pixel noise roughly like JPEG q70 artefacts on module edges.
    let state = 424242 >>> 0;
    for (let i = 0; i < image.data.length; i += 4) {
      state = (state * 1664525 + 1013904223) >>> 0;
      const delta = (state % 13) - 6;
      for (let c = 0; c < 3; c++) {
        image.data[i + c] = Math.max(0, Math.min(255, image.data[i + c]! + delta));
      }
    }
    const scanned = await scanQrCodesInImage(image);
    assert.equal(scanned.parts.length, 2);
    assert.deepEqual(await reassembleQrCardParts(scanned.parts), payload);
    assert.ok(MAX_QR_CODES_PER_IMAGE >= 2);
  });
});
