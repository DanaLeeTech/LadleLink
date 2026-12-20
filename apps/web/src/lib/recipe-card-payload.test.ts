import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  RECIPE_CARD_PNG_KEYWORD,
  RECIPE_CARD_QR_PREFIX,
  RECIPE_CARD_QR_PREFIX_GZ,
} from "@ladlelink/types";
import extract from "png-chunks-extract";
import encode from "png-chunks-encode";
import text from "png-chunk-text";
import {
  buildRecipeCardPayload,
  compactToPayload,
  crc32,
  decodeCompactPayload,
  decodePayloadFromQrData,
  encodeCompactPayload,
  encodePayloadForQr,
  extractPngRecipeMetadata,
  injectPngRecipeMetadata,
  isRecipeCardPayload,
  looksLikeQrCardPart,
  MIXED_CARD_SETS_MESSAGE,
  parseQrCardPart,
  parseRecipeCardJson,
  payloadToCompact,
  payloadToParsedRecipe,
  planQrParts,
  QR_MAX_PARTS,
  QR_PART_DATA_BYTES,
  QR_PART_HEADER_BYTES,
  reassembleQrCardParts,
  renderQrPartDataUrl,
} from "./recipe-card-payload";

/** Minimal valid 1×1 PNG */
function tinyPng(): Uint8Array {
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
    0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
    0xde, 0x00, 0x00, 0x00, 0x0b, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x60, 0x00, 0x03, 0x00,
    0x00, 0x07, 0x00, 0x01, 0xb2, 0x86, 0xac, 0xf4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
    0xae, 0x42, 0x60, 0x82,
  ]);
}

describe("recipe-card-payload", () => {
  const payload = buildRecipeCardPayload({
    title: "Banana muffins",
    servings: 12,
    ingredients: [
      { quantity: 2, unit: "cup", name: "flour", displayUnit: "cup" },
      { quantity: 3, unit: "piece", name: "bananas", size: "medium" },
    ],
    steps: ["Mix dry ingredients.", "Bake at 180°C."],
    notes: "Best the next day.",
    sourceUrl: "https://example.com/muffins",
  });

  it("builds a valid payload", () => {
    assert.equal(isRecipeCardPayload(payload), true);
    assert.equal(payload.kind, "ladlelink-recipe-card");
    assert.equal(payload.recipe.notes, "Best the next day.");
    assert.equal(payload.recipe.sourceUrl, "https://example.com/muffins");
  });

  it("round-trips through JSON", () => {
    const again = parseRecipeCardJson(JSON.stringify(payload));
    assert.ok(again);
    assert.deepEqual(again, payload);
  });

  it("converts to ParsedRecipe with notes and sourceUrl", () => {
    const parsed = payloadToParsedRecipe(payload);
    assert.equal(parsed.title, "Banana muffins");
    assert.equal(parsed.notes, "Best the next day.");
    assert.equal(parsed.sourceUrl, "https://example.com/muffins");
    assert.equal(parsed.ingredients.length, 2);
  });

  it("carries the measurement region when present and detects it otherwise", () => {
    const withRegion = buildRecipeCardPayload({
      title: "Cake",
      servings: 8,
      ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
      steps: ["Mix."],
      measurementRegion: "us",
      measurementCountry: "US",
    });
    assert.equal(withRegion.recipe.measurementRegion, "us");
    assert.equal(withRegion.recipe.measurementCountry, "US");
    const roundTripped = parseRecipeCardJson(JSON.stringify(withRegion));
    assert.ok(roundTripped);
    const parsed = payloadToParsedRecipe(roundTripped);
    assert.equal(parsed.regionDetection?.region, "us");
    assert.equal(parsed.regionDetection?.country, "US");
    assert.equal(parsed.regionDetection?.confidence, "high");

    const withoutRegion = buildRecipeCardPayload({
      title: "Cookies",
      servings: 4,
      ingredients: [
        { quantity: 1, unit: "stick", name: "butter" },
        { quantity: 2, unit: "cup", name: "flour" },
      ],
      steps: ["Bake at 350F."],
    });
    assert.equal(withoutRegion.recipe.measurementRegion, undefined);
    const detected = payloadToParsedRecipe(withoutRegion);
    assert.equal(detected.regionDetection?.region, "us");
    assert.equal(detected.regionDetection?.confidence, "high");
  });

  it("encodes and decodes QR data (plain or gzip)", async () => {
    const { data } = await encodePayloadForQr(payload);
    const decoded = await decodePayloadFromQrData(data);
    assert.ok(decoded);
    assert.equal(decoded.recipe.title, payload.recipe.title);
    assert.equal(decoded.recipe.notes, payload.recipe.notes);
    assert.equal(decoded.recipe.sourceUrl, payload.recipe.sourceUrl);
    assert.equal(decoded.recipe.ingredients.length, 2);
  });

  it("injects and extracts PNG tEXt metadata", () => {
    const withMeta = injectPngRecipeMetadata(tinyPng(), payload);
    const extracted = extractPngRecipeMetadata(withMeta);
    assert.ok(extracted);
    assert.deepEqual(extracted, payload);
  });

  it("carries ingredient and method sections in JSON, QR and PNG metadata", async () => {
    const sectioned = buildRecipeCardPayload({
      title: "Cake",
      servings: 8,
      ingredients: [
        { quantity: 1, unit: "cup", name: "flour" },
        { quantity: 1, unit: "cup", name: "sugar" },
        { quantity: 2, unit: "tbsp", name: "butter" },
      ],
      steps: ["Mix.", "Bake.", "Ice."],
      sections: [
        { kind: "ingredients", at: 0, title: "Dry" },
        { kind: "ingredients", at: 2, title: "Wet" },
        { kind: "steps", at: 0, title: "Cake" },
        { kind: "steps", at: 2, title: "Icing" },
      ],
    });
    assert.deepEqual(sectioned.recipe.sections, [
      { kind: "ingredients", at: 0, title: "Dry" },
      { kind: "ingredients", at: 2, title: "Wet" },
      { kind: "steps", at: 0, title: "Cake" },
      { kind: "steps", at: 2, title: "Icing" },
    ]);
    const parsed = payloadToParsedRecipe(sectioned);
    assert.deepEqual(parsed.sections, sectioned.recipe.sections);

    const json = parseRecipeCardJson(JSON.stringify(sectioned));
    assert.deepEqual(json, sectioned);
    const { data } = await encodePayloadForQr(sectioned);
    const decoded = await decodePayloadFromQrData(data);
    assert.deepEqual(decoded?.recipe.sections, sectioned.recipe.sections);
    const meta = extractPngRecipeMetadata(injectPngRecipeMetadata(tinyPng(), sectioned));
    assert.deepEqual(meta?.recipe.sections, sectioned.recipe.sections);
  });

  it("carries combinedFrom on ingredients through JSON, QR and PNG metadata", async () => {
    const payloadWithParts = buildRecipeCardPayload({
      title: "Cake",
      servings: 8,
      ingredients: [
        {
          quantity: 109.6,
          unit: "ml",
          name: "olive oil",
          combinedFrom: "⅓ cup + 2 tbsp",
        },
      ],
      steps: ["Mix."],
    });
    const parsed = payloadToParsedRecipe(payloadWithParts);
    assert.equal(parsed.ingredients[0]?.combinedFrom, "⅓ cup + 2 tbsp");
    const json = parseRecipeCardJson(JSON.stringify(payloadWithParts));
    assert.equal(json?.recipe.ingredients[0]?.combinedFrom, "⅓ cup + 2 tbsp");
    const { data } = await encodePayloadForQr(payloadWithParts);
    const decoded = await decodePayloadFromQrData(data);
    assert.equal(decoded?.recipe.ingredients[0]?.combinedFrom, "⅓ cup + 2 tbsp");
    const meta = extractPngRecipeMetadata(injectPngRecipeMetadata(tinyPng(), payloadWithParts));
    assert.equal(meta?.recipe.ingredients[0]?.combinedFrom, "⅓ cup + 2 tbsp");
  });

  it("imports old cards without sections as one untitled section", () => {
    const old = JSON.parse(JSON.stringify(payload)) as Record<string, unknown>;
    const recipe = old.recipe as Record<string, unknown>;
    delete recipe.sections;
    const parsedOld = payloadToParsedRecipe(old as unknown as typeof payload);
    assert.equal(parsedOld.sections, undefined);
  });

  it("normalises odd card sections instead of dropping the card", () => {
    const parsed = payloadToParsedRecipe({
      version: 1,
      kind: "ladlelink-recipe-card",
      recipe: {
        title: "Cake",
        servings: 4,
        ingredients: [
          { quantity: 1, unit: "cup", name: "flour" },
          { quantity: 1, unit: "cup", name: "sugar" },
        ],
        steps: ["Mix.", "Bake."],
        sections: [
          { kind: "ingredients", at: 1, title: "Dry" },
          { kind: "steps", at: 99, title: "Gone" },
        ],
      },
    });
    assert.deepEqual(parsed.sections, [
      { kind: "ingredients", at: 0, title: "Section 1" },
      { kind: "ingredients", at: 1, title: "Dry" },
    ]);
  });

  it("stores non-Latin-1 recipe text in PNG metadata", () => {
    const unicode = buildRecipeCardPayload({
      title: "Café crème — 180°C",
      servings: 2,
      ingredients: [{ quantity: 1, unit: "cup", name: "crème fraîche" }],
      steps: ["Bake at 180°C until golden."],
      notes: "Best with a “pinch” of salt.",
      sourceUrl: "https://example.com/café",
    });
    const withMeta = injectPngRecipeMetadata(tinyPng(), unicode);
    const extracted = extractPngRecipeMetadata(withMeta);
    assert.ok(extracted);
    assert.deepEqual(extracted, unicode);
  });

  it("still decodes old plain LL1: and gzipped LL1Z: QRs", async () => {
    const pay = butterChickenPayload();
    const plain = await decodePayloadFromQrData(RECIPE_CARD_QR_PREFIX + JSON.stringify(pay));
    assert.deepEqual(plain, pay);
    const { data } = await encodePayloadForQr(pay);
    assert.ok(data.startsWith(RECIPE_CARD_QR_PREFIX_GZ));
    const gz = await decodePayloadFromQrData(data);
    assert.deepEqual(gz, pay);
    assert.equal(await decodePayloadFromQrData("not a ladlelink QR"), null);
  });

  it("still extracts legacy plain JSON PNG tEXt metadata", () => {
    const pay = buildRecipeCardPayload({
      title: "Old card",
      servings: 2,
      ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
      steps: ["Mix."],
    });
    const chunks = extract(tinyPng());
    const ihdr = chunks.findIndex((c) => c.name === "IHDR");
    chunks.splice(ihdr + 1, 0, text.encode(RECIPE_CARD_PNG_KEYWORD, JSON.stringify(pay)));
    const legacyPng = encode(chunks);
    assert.deepEqual(extractPngRecipeMetadata(legacyPng), pay);
  });
});

function butterChickenPayload() {
  return buildRecipeCardPayload({
    title: "Butter Chicken",
    servings: 4,
    ingredients: [
      { quantity: 800, unit: "g", name: "chicken thigh fillets", notes: "cut into 3 cm pieces" },
      { quantity: 0.5, unit: "cup", name: "plain yoghurt", conversionKey: "yoghurt" },
      { quantity: 1, unit: "tbsp", name: "ginger garlic paste" },
      {
        quantity: 1,
        unit: "tsp",
        name: "garam masala",
        conversionKey: "spice",
        kind: "dry",
        densityGPerMl: 0.4,
      },
      { quantity: 2, unit: "tbsp", name: "unsalted butter", conversionKey: "butter", kind: "dry" },
      {
        quantity: 1,
        unit: "cup",
        name: "tomato passata",
        combinedFrom: "400 g tinned tomatoes + 2 tbsp tomato paste",
      },
      { quantity: 0.5, unit: "cup", name: "thickened cream" },
      { quantity: 2, quantityMax: 3, unit: "clove", name: "garlic", size: "small" },
      { quantity: 2, unit: "tbsp", name: "coriander leaves", notes: "roughly chopped" },
      { quantity: 0.25, unit: "cup", name: "roasted cashews" },
    ],
    steps: [
      "Mix the yoghurt, ginger garlic paste and garam masala in a bowl.",
      "Add the chicken, coat well and marinate for at least 30 minutes.",
      "Melt the butter in a wide pan and cook the garlic until fragrant.",
      "Add the tomato passata and simmer for 10 minutes, then stir in the cream.",
      "Add the chicken and cook through; finish with coriander and cashews.",
    ],
    sections: [
      { kind: "ingredients", at: 0, title: "Marinade" },
      { kind: "ingredients", at: 4, title: "Butter chicken sauce" },
      { kind: "ingredients", at: 8, title: "To serve" },
      { kind: "steps", at: 0, title: "Marinate" },
      { kind: "steps", at: 2, title: "Cook the curry" },
    ],
    notes: "Serve with basmati rice or warm naan — ½ cup rice per person.",
    sourceUrl: "https://example.com/butter-chicken?region=au",
    measurementRegion: "au",
    measurementCountry: "AU",
  });
}

function chocolateCakePayload() {
  return buildRecipeCardPayload({
    title: "Chocolate Cake in Bread Machine",
    servings: 8,
    ingredients: [
      { quantity: 1.5, unit: "cup", name: "plain flour" },
      { quantity: 0.75, unit: "cup", name: "caster sugar" },
      { quantity: 3, unit: "tbsp", name: "cocoa powder", kind: "dry", densityGPerMl: 0.41 },
      { quantity: 2, unit: "tsp", name: "baking powder" },
      { quantity: 2, unit: "piece", name: "eggs", notes: "room temperature" },
      { quantity: 0.5, unit: "cup", name: "milk" },
      {
        quantity: 0.333,
        unit: "cup",
        name: "vegetable oil",
        combinedFrom: "⅓ cup + 2 tbsp",
      },
      { quantity: 1, unit: "tsp", name: "vanilla extract" },
      {
        quantity: 0.5,
        unit: "cup",
        name: "dark chocolate chips",
        conversionKey: "chocolate_chips",
        kind: "dry",
        densityGPerMl: 0.9375,
      },
      { quantity: 2, unit: "tbsp", name: "flaked almonds", notes: "optional" },
    ],
    steps: [
      "Whisk the flour, sugar, cocoa and baking powder in a bowl.",
      "Whisk the eggs, milk, oil and vanilla in a jug.",
      "Pour the wet mix into the dry mix and stir until just combined.",
      "Add the chocolate chips and almonds to the bread pan.",
      "Pour the batter over the top and select the cake setting.",
      "Bake until a skewer comes out clean, then cool for 10 minutes before turning out.",
    ],
    sections: [
      { kind: "ingredients", at: 0, title: "Dry ingredients" },
      { kind: "ingredients", at: 4, title: "Wet ingredients" },
      { kind: "ingredients", at: 8, title: "Add-ins" },
      { kind: "steps", at: 0, title: "Make the batter", start: 1 },
      { kind: "steps", at: 4, title: "Bake", start: 7 },
    ],
    notes: "Use the cake or quick bread setting — not the jam cycle. Best served warm with cream.",
    sourceUrl: "https://example.com/chocolate-cake-bread-machine",
    measurementRegion: "uk",
    measurementCountry: "GB",
  });
}

describe("compact recipe card payload", () => {
  it("omits empty/null fields", () => {
    const payload = buildRecipeCardPayload({
      title: "Plain toast",
      servings: 2,
      ingredients: [{ quantity: 0, unit: "", name: "salt" }],
      steps: ["Toast the bread."],
    });
    const compact = payloadToCompact(payload);
    assert.deepEqual(compact, {
      v: 1,
      t: "Plain toast",
      s: 2,
      i: [{ q: 0, n: "salt" }],
      p: ["Toast the bread."],
    });
    assert.equal("n" in compact, false);
    assert.equal("u" in compact, false);
    assert.equal("x" in compact, false);
    assert.equal(compactToPayload(compact)?.recipe.ingredients[0]?.unit, "");
  });

  it("drops displayUnit but keeps conversion key, kind and density", async () => {
    const payload = buildRecipeCardPayload({
      title: "Conversion test",
      servings: 1,
      ingredients: [
        {
          quantity: 125,
          unit: "g",
          name: "plain flour",
          displayUnit: "ml",
          conversionKey: "flour",
          kind: "dry",
          densityGPerMl: 0.53,
        },
      ],
      steps: ["Mix."],
    });
    const compact = payloadToCompact(payload);
    assert.equal("displayUnit" in compact.i[0]!, false);
    assert.equal(compact.i[0]!.k, "flour");
    assert.equal(compact.i[0]!.d, "dry");
    assert.equal(compact.i[0]!.g, 0.53);
    const decoded = await decodeCompactPayload(await encodeCompactPayload(payload));
    assert.ok(decoded);
    const decodedIng = decoded.recipe.ingredients[0]!;
    assert.equal(decodedIng.displayUnit, undefined);
    assert.equal(decodedIng.conversionKey, "flour");
    assert.equal(decodedIng.kind, "dry");
    assert.equal(decodedIng.densityGPerMl, 0.53);
  });

  for (const [name, fixture] of [
    ["Butter Chicken", butterChickenPayload],
    ["Chocolate Cake in Bread Machine", chocolateCakePayload],
  ] as const) {
    it(`round-trips ${name} through the compressed compact payload`, async () => {
      const payload = fixture();
      const bytes = await encodeCompactPayload(payload);
      assert.equal(bytes[0]! <= 1, true, "envelope type byte");
      const decoded = await decodeCompactPayload(bytes);
      assert.deepEqual(decoded, payload);
      assert.deepEqual(payloadToParsedRecipe(decoded!), payloadToParsedRecipe(payload));
    });

    it(`splits and reassembles ${name} shuffled with duplicates`, async () => {
      const payload = fixture();
      const parts = await planQrParts(payload);
      assert.ok(parts.length >= 1 && parts.length <= QR_MAX_PARTS);
      for (const part of parts) {
        assert.ok(part.data.length <= QR_PART_DATA_BYTES);
        assert.ok(part.bytes.length <= QR_PART_HEADER_BYTES + QR_PART_DATA_BYTES);
        const parsed = parseQrCardPart(part.bytes);
        assert.equal(parsed?.valid, true);
        assert.equal(parsed?.setKey, part.setKey);
        assert.equal(parsed?.index, part.index);
        assert.equal(parsed?.total, parts.length);
      }
      const raw = parts.map((part) => part.bytes);
      const shuffled = [...raw].reverse();
      shuffled.push(raw[0]!);
      const restored = await reassembleQrCardParts(shuffled);
      assert.deepEqual(restored, payload);
      assert.deepEqual(payloadToParsedRecipe(restored!), payloadToParsedRecipe(payload));
    });
  }

  it("grows to minImages parts and caps a set at 20 images", async () => {
    const payload = chocolateCakePayload();
    const three = await planQrParts(payload, 3);
    assert.equal(three.length, 3);
    assert.equal(three[2]!.index, 3);
    assert.deepEqual(await reassembleQrCardParts(three.map((part) => part.bytes)), payload);
    await assert.rejects(
      planQrParts(payload, QR_MAX_PARTS + 1),
      /it needs 21 QR parts, but a set can hold at most 20 images/
    );
  });

  it("names a missing part and plural missing parts", async () => {
    const payload = butterChickenPayload();
    const parts = await planQrParts(payload, 4);
    const withoutTwo = parts.filter((part) => part.index !== 2).map((part) => part.bytes);
    await assert.rejects(
      reassembleQrCardParts(withoutTwo),
      (err: Error) =>
        err.message ===
        "This recipe card set is incomplete: part 2 of 4 is missing. Add the missing image and try again."
    );
    const withoutTwoAndFour = parts
      .filter((part) => part.index !== 2 && part.index !== 4)
      .map((part) => part.bytes);
    await assert.rejects(
      reassembleQrCardParts(withoutTwoAndFour),
      (err: Error) =>
        err.message ===
        "This recipe card set is incomplete: parts 2 and 4 of 4 are missing. Add the missing images and try again."
    );
  });

  it("treats a part checksum failure as an unreadable (missing) part", async () => {
    const parts = await planQrParts(butterChickenPayload(), 3);
    const corrupted = parts.map((part) => part.bytes.slice());
    const target = corrupted[1]!;
    target[target.length - 1] = target[target.length - 1]! ^ 0xff;
    assert.equal(parseQrCardPart(target)?.valid, false);
    await assert.rejects(
      reassembleQrCardParts(corrupted),
      /This recipe card set is incomplete: part 2 of 3 is missing\. Add the missing image and try again\./
    );
  });

  it("treats a conflicting copy of the same part index as unreadable", async () => {
    const setKey = 0x12345678;
    const a = await planQrParts(butterChickenPayload(), 2, setKey);
    const b = await planQrParts(chocolateCakePayload(), 2, setKey);
    await assert.rejects(
      reassembleQrCardParts([a[0]!.bytes, b[0]!.bytes, a[1]!.bytes]),
      /This recipe card set is incomplete: part 1 of 2 is missing\./
    );
  });

  it("rejects parts from two different set ids with a clear message", async () => {
    const payload = butterChickenPayload();
    const a = await planQrParts(payload, 2, 111);
    const b = await planQrParts(payload, 2, 222);
    await assert.rejects(
      reassembleQrCardParts([a[0]!.bytes, b[1]!.bytes]),
      (err: Error) => err.message === MIXED_CARD_SETS_MESSAGE
    );
  });

  it("reports damaged card data and which images to re-download when the whole checksum fails", async () => {
    const parts = await planQrParts(butterChickenPayload(), 3);
    const bytes = parts.map((part) => part.bytes.slice());
    const tampered = bytes[0]!;
    tampered[tampered.length - 1] = tampered[tampered.length - 1]! ^ 0x55;
    const data = tampered.slice(QR_PART_HEADER_BYTES);
    new DataView(tampered.buffer).setUint32(12, crc32(data), true);
    assert.equal(parseQrCardPart(tampered)?.valid, true);
    await assert.rejects(
      reassembleQrCardParts(bytes),
      (err: Error) =>
        err.message ===
        "This recipe card data is damaged. Re-download all 3 card images in the set and try again."
    );
  });

  it("ignores old text QR bytes when checking for new parts", async () => {
    const oldBytes = new TextEncoder().encode(RECIPE_CARD_QR_PREFIX + "{}");
    assert.equal(looksLikeQrCardPart(oldBytes), false);
    assert.equal(parseQrCardPart(oldBytes), null);
    assert.equal(await reassembleQrCardParts([oldBytes]), null);
  });

  it("renders a part to a QR data URL and jsQR reads the binary bytes back in byte mode", async () => {
    const part = (await planQrParts(chocolateCakePayload(), 2))[0]!;
    const url = await renderQrPartDataUrl(part);
    assert.match(url, /^data:image\/png;base64,/);
    const { default: QRCode } = await import("qrcode");
    const { default: jsQR } = await import("jsqr");
    const qr = QRCode.create([{ data: part.bytes, mode: "byte" }], {
      errorCorrectionLevel: "M",
      version: 18,
    });
    const size = qr.modules.size;
    const scale = 4;
    const margin = 16;
    const w = size * scale + margin * 2;
    const pixels = new Uint8ClampedArray(w * w * 4).fill(255);
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        if (!qr.modules.get(x, y)) continue;
        for (let dy = 0; dy < scale; dy++) {
          for (let dx = 0; dx < scale; dx++) {
            const i = ((y * scale + margin + dy) * w + (x * scale + margin + dx)) * 4;
            pixels[i] = pixels[i + 1] = pixels[i + 2] = 0;
          }
        }
      }
    }
    const decoded = jsQR(pixels, w, w, { inversionAttempts: "attemptBoth" });
    assert.ok(decoded);
    const bytes = Uint8Array.from(decoded!.binaryData);
    assert.deepEqual(bytes, part.bytes);
    assert.equal(parseQrCardPart(bytes)?.valid, true);
  });
});
