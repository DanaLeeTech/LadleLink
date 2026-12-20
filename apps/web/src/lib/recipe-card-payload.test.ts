import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildRecipeCardPayload,
  decodePayloadFromQrData,
  encodePayloadForQr,
  extractPngRecipeMetadata,
  injectPngRecipeMetadata,
  isRecipeCardPayload,
  parseRecipeCardJson,
  payloadToParsedRecipe,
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
});
