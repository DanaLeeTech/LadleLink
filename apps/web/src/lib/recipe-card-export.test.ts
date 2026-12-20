import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Recipe } from "@ladlelink/types";
import type { ScaledIngredient } from "@ladlelink/scaling";
import { RecipeCardExportModal } from "../components/RecipeCardExportModal";
import {
  QR_OMITTED_NOTICE,
  QR_TRIMMED_NOTICE,
  buildExportPayload,
  generateQrDataUrl,
  renderRecipeCardPng,
} from "./recipe-card-export";
import { extractPngRecipeMetadata } from "./recipe-card-payload";
import { defaultTemperatureUnit, formatTemperatures } from "./temperature";

function usRecipe(): Recipe {
  return {
    id: "r1",
    title: "Cookies",
    servings: 4,
    ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
    steps: ["Bake at 350F for 12 minutes.", "Cool at room temperature."],
    notes: "Best served at 350F.",
    tags: [],
    measurementRegion: "us",
    measurementCountry: "US",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

const scaled: ScaledIngredient[] = [
  { quantity: 125, unit: "g", name: "flour", displayQuantity: "125" },
];

function cardMarkup(
  temperatureDefaultUnit?: "c" | "f" | "k",
  overrides: Partial<Recipe> = {}
): string {
  return renderToStaticMarkup(
    createElement(RecipeCardExportModal, {
      recipe: { ...usRecipe(), ...overrides },
      scaled,
      servings: 4,
      temperatureDefaultUnit,
      onClose: () => undefined,
    })
  );
}

describe("recipe-card export temperatures", () => {
  it("shows a US recipe's °F step as °C in the card preview when the reader default is °C", () => {
    const unit = defaultTemperatureUnit("au");
    assert.equal(unit, "c");
    const markup = cardMarkup(unit);
    assert.match(markup, /Bake at 177C for 12 minutes\./);
    assert.doesNotMatch(markup, /350F/);
    assert.match(markup, /Cool at room temperature\./);
  });

  it("keeps the authored °F in the card when Show original is on", () => {
    const unit = defaultTemperatureUnit("au", true);
    assert.equal(unit, undefined);
    const markup = cardMarkup(unit);
    assert.match(markup, /Bake at 350F for 12 minutes\./);
    assert.doesNotMatch(markup, /177C/);
  });

  it("keeps the authored unit in a US display region and for glueless °F forms", () => {
    assert.equal(defaultTemperatureUnit("us"), undefined);
    assert.equal(
      formatTemperatures("Bake at 380F.", defaultTemperatureUnit("au")),
      "Bake at 193C."
    );
    assert.equal(
      formatTemperatures("Roast 350-375F.", defaultTemperatureUnit("uk")),
      "Roast 177-191C."
    );
    assert.equal(
      formatTemperatures("Bake at 380F.", defaultTemperatureUnit("us")),
      "Bake at 380F."
    );
  });

  it("converts note temperatures for the card with the same default", () => {
    const recipe = usRecipe();
    assert.equal(
      formatTemperatures(recipe.notes ?? "", defaultTemperatureUnit("au")),
      "Best served at 177C."
    );
    assert.equal(
      formatTemperatures(recipe.notes ?? "", defaultTemperatureUnit("au", true)),
      "Best served at 350F."
    );
  });

  it("leaves the recipe data embedded in the card authored (QR and metadata)", () => {
    const payload = buildExportPayload(usRecipe(), scaled, 4);
    assert.deepEqual(payload.recipe.steps, [
      "Bake at 350F for 12 minutes.",
      "Cool at room temperature.",
    ]);
    assert.equal(payload.recipe.notes, "Best served at 350F.");
    assert.equal(payload.recipe.measurementRegion, "us");
  });
});

describe("recipe-card export sections", () => {
  it("draws ingredient and method headings in the preview with continuous step numbers", () => {
    const recipe: Recipe = {
      ...usRecipe(),
      ingredients: [
        { quantity: 1, unit: "cup", name: "flour" },
        { quantity: 1, unit: "cup", name: "sugar" },
      ],
      steps: ["Mix.", "Bake.", "Ice."],
      sections: [
        { kind: "ingredients", at: 0, title: "Dry ingredients" },
        { kind: "ingredients", at: 1, title: "Wet ingredients" },
        { kind: "steps", at: 0, title: "Cake" },
        { kind: "steps", at: 1, title: "Icing" },
      ],
    };
    const markup = renderToStaticMarkup(
      createElement(RecipeCardExportModal, {
        recipe,
        scaled: [
          { quantity: 125, unit: "g", name: "flour", displayQuantity: "125" },
          { quantity: 200, unit: "g", name: "sugar", displayQuantity: "200" },
        ],
        servings: 4,
        onClose: () => undefined,
      })
    );
    assert.match(markup, /Dry ingredients/);
    assert.match(markup, /Wet ingredients/);
    assert.match(markup, /Cake/);
    assert.match(markup, /Icing/);
    // Section headings are headings outside the lists, not list items.
    assert.doesNotMatch(markup, /<li[^>]*recipe-card-subsection/);
    assert.match(markup, /<h3[^>]*recipe-card-subsection/);
    const numbers = [...markup.matchAll(/recipe-card-step-num[^>]*>(\d+)</g)].map((m) => m[1]);
    assert.deepEqual(numbers, ["1", "2", "3"]);
  });

  it("keeps a restarted method section's own starting number in the preview", () => {
    const recipe: Recipe = {
      ...usRecipe(),
      ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
      steps: ["Mix.", "Bake.", "Ice."],
      sections: [
        { kind: "steps", at: 0, title: "Cake", start: 1 },
        { kind: "steps", at: 2, title: "Icing", start: 1 },
      ],
    };
    const markup = renderToStaticMarkup(
      createElement(RecipeCardExportModal, {
        recipe,
        scaled: [{ quantity: 125, unit: "g", name: "flour", displayQuantity: "125" }],
        servings: 4,
        onClose: () => undefined,
      })
    );
    const numbers = [...markup.matchAll(/recipe-card-step-num[^>]*>(\d+)</g)].map((m) => m[1]);
    assert.deepEqual(numbers, ["1", "2", "1"]);
    // Headings sit outside the ordered lists.
    assert.match(markup, /<\/h3><ol class="recipe-card-steps" start="1">/);
  });

  it("carries sections in the card payload in ingredient order", () => {
    const recipe: Recipe = {
      ...usRecipe(),
      ingredients: [
        { quantity: 1, unit: "cup", name: "flour" },
        { quantity: 1, unit: "cup", name: "butter" },
      ],
      steps: ["Mix.", "Bake."],
      sections: [
        { kind: "ingredients", at: 0, title: "Dry" },
        { kind: "ingredients", at: 1, title: "Wet" },
        { kind: "steps", at: 1, title: "Bake" },
      ],
    };
    const twoScaled: ScaledIngredient[] = [
      { quantity: 125, unit: "g", name: "flour", displayQuantity: "125" },
      { quantity: 113, unit: "g", name: "butter", displayQuantity: "113" },
    ];
    const payload = buildExportPayload(recipe, twoScaled, 4);
    assert.deepEqual(payload.recipe.sections, recipe.sections);
    assert.deepEqual(
      payload.recipe.ingredients.map((ing) => ing.name),
      recipe.ingredients.map((ing) => ing.name)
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

describe("recipe-card QR overflow fallback", () => {
  it("trims optional fields from the QR copy when the full payload is too large", async () => {
    const recipe: Recipe = {
      ...usRecipe(),
      notes: "Best next day. ".repeat(120) + pseudoRandomText(2400),
      sourceUrl: "https://example.com/cookies",
    };
    const payload = buildExportPayload(recipe, scaled, 4);
    const result = await generateQrDataUrl(payload);
    assert.ok(result.dataUrl, "a trimmed QR image is still produced");
    assert.equal(result.omitted, false);
    assert.equal(result.truncated, true);
    assert.equal(result.notice, QR_TRIMMED_NOTICE);
  });

  it("omits the QR code with a friendly notice when even the trimmed recipe is too long", async () => {
    const recipe: Recipe = {
      ...usRecipe(),
      notes: "Long note",
      steps: Array.from({ length: 180 }, (_, i) => `${i + 1}. ${pseudoRandomText(90, i + 1)}`),
    };
    const payload = buildExportPayload(recipe, scaled, 4);
    const result = await generateQrDataUrl(payload);
    assert.equal(result.dataUrl, null);
    assert.equal(result.omitted, true);
    assert.equal(result.truncated, true);
    assert.equal(result.notice, QR_OMITTED_NOTICE);
    // The full payload is still what the PNG metadata stores.
    assert.equal(payload.recipe.steps.length, 180);
  });
});

const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  )
);

async function renderWithFakeCanvas(
  coverPhotoUrl: string | null,
  photoLoads = true
): Promise<{
  blob: Blob;
  drawCalls: unknown[][];
  ctx: Record<string, unknown>;
  imageSources: string[];
}> {
  const drawCalls: unknown[][] = [];
  const imageSources: string[] = [];
  const ctx: Record<string, unknown> = {
    fillStyle: "",
    font: "",
    textBaseline: "",
    textAlign: "",
    shadowColor: "",
    shadowBlur: 0,
    shadowOffsetY: 0,
    fillRect() {},
    save() {},
    restore() {},
    beginPath() {},
    moveTo() {},
    arcTo() {},
    closePath() {},
    fill() {},
    clip() {},
    measureText: (text: string) => ({ width: text.length * 12 }),
    fillText() {},
    drawImage(...args: unknown[]) {
      drawCalls.push(args);
    },
  };
  const fakeDoc = {
    fonts: { load: async () => [], ready: Promise.resolve() },
    createElement: () => ({
      width: 0,
      height: 0,
      getContext: () => ctx,
      toBlob: (cb: (blob: Blob | null) => void) => cb(new Blob([TINY_PNG], { type: "image/png" })),
    }),
  };
  class FakeImage {
    crossOrigin = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 800;
    naturalHeight = 600;
    width = 800;
    height = 600;
    set src(value: string) {
      imageSources.push(value);
      const fail = !photoLoads || value.includes("fail");
      queueMicrotask(() => (fail ? this.onerror?.() : this.onload?.()));
    }
  }
  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "document", { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, "Image", { value: FakeImage, configurable: true });
  try {
    const recipe: Recipe = {
      ...usRecipe(),
      sourceUrl: `https://example.com/${"a".repeat(6000)}`,
    };
    const payload = buildExportPayload(recipe, scaled, 4);
    const blob = await renderRecipeCardPng({
      title: recipe.title,
      ingredients: ["125 g flour"],
      steps: recipe.steps,
      colors: {
        background: "#35121f",
        card: "#ffffff",
        title: "#2c2427",
        body: "#2c2427",
        section: "#5a1d34",
      },
      qrDataUrl: null,
      coverPhotoUrl,
      payload,
    });
    return { blob, drawCalls, ctx, imageSources };
  } finally {
    if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
    else delete (globalThis as { document?: unknown }).document;
    if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
    else delete (globalThis as { Image?: unknown }).Image;
  }
}

describe("recipe-card cover photo", () => {
  it("shows the cover photo in the preview only when the recipe has one", () => {
    const remote = "https://example.com/cover.jpg";
    const withPhoto = cardMarkup(undefined, {
      photos: [remote],
    });
    assert.ok(
      withPhoto.includes(
        `class="recipe-card-photo" src="/api/photo-proxy?url=${encodeURIComponent(remote)}"`
      )
    );
    const withLocal = cardMarkup(undefined, { photos: ["/api/photos/local.jpg"] });
    assert.match(withLocal, /class="recipe-card-photo" src="\/api\/photos\/local\.jpg"/);
    assert.doesNotMatch(cardMarkup(), /recipe-card-photo/);
  });

  it("draws a loadable cover photo on the card and keeps ingredients, steps and metadata", async () => {
    const coverUrl = "https://example.com/cover.jpg";
    const { blob, drawCalls, imageSources } = await renderWithFakeCanvas(coverUrl);
    assert.deepEqual(
      imageSources.filter((src) => src.includes("photo-proxy")),
      [`/api/photo-proxy?url=${encodeURIComponent(coverUrl)}`]
    );
    assert.equal(blob.type, "image/png");
    assert.equal(drawCalls.length, 1);
    const [image, x, y, w, h] = drawCalls[0]!;
    assert.equal((image as { naturalWidth: number }).naturalWidth, 800);
    assert.equal(Math.round(Number(x)), 104);
    assert.equal(Math.round(Number(w)), 872);
    assert.equal(Math.round(Number(h)), 654);
    assert.equal(typeof y, "number");
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const metadata = extractPngRecipeMetadata(bytes);
    assert.equal(metadata?.recipe.title, "Cookies");
    assert.equal(metadata?.recipe.sourceUrl?.length, 6020);
  });

  it("draws a local cover photo directly without the proxy", async () => {
    const { blob, drawCalls, imageSources } = await renderWithFakeCanvas("/api/photos/local.jpg");
    assert.equal(blob.type, "image/png");
    assert.equal(drawCalls.length, 1);
    assert.ok(imageSources.includes("/api/photos/local.jpg"));
    assert.equal(
      imageSources.some((src) => src.includes("photo-proxy")),
      false
    );
  });

  it("renders without a photo, and renders without it when the photo fails to load", async () => {
    const noPhoto = await renderWithFakeCanvas(null);
    assert.equal(noPhoto.blob.type, "image/png");
    assert.equal(noPhoto.drawCalls.length, 0);

    const failed = await renderWithFakeCanvas("https://example.com/fail.jpg");
    assert.equal(failed.blob.type, "image/png");
    assert.equal(failed.drawCalls.length, 0);
  });
});
