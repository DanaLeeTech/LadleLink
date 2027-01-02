import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { Recipe } from "@ladlelink/types";
import type { ScaledIngredient } from "@ladlelink/scaling";
import { RecipeCardExportModal } from "../components/RecipeCardExportModal";
import {
  DEFAULT_RECIPE_CARD_COLORS,
  RECIPE_CARD_SIZES,
  buildExportPayload,
  cardImageFilename,
  cardZipFilename,
  generateQrDataUrl,
  readHideQrPreference,
  renderRecipeCardSet,
  slugFilename,
  writeHideQrPreference,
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

const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    "base64"
  )
);

interface FillCall {
  text: string;
  font: string;
  fillStyle: string;
  textAlign: string;
}

interface FakeCanvasEnv {
  fillCalls: FillCall[];
  drawCalls: unknown[][];
  imageSources: string[];
  canvasSizes: Array<[number, number]>;
  restore(): void;
}

function fakeImageSrc(args: unknown[]): string {
  const image = args[0] as { src?: string } | undefined;
  return image?.src ?? "";
}

function installFakeCanvas(options: { failPhotoLoads?: boolean } = {}): FakeCanvasEnv {
  const fillCalls: FillCall[] = [];
  const drawCalls: unknown[][] = [];
  const imageSources: string[] = [];
  const canvasSizes: Array<[number, number]> = [];
  const contexts: Array<Record<string, unknown>> = [];

  function makeCtx() {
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
      measureText(this: { font: string }, text: string) {
        const match = /(\d+(?:\.\d+)?)px/.exec(this.font);
        const size = match ? Number(match[1]) : 28;
        return { width: text.length * size * 0.55 };
      },
      fillText(this: { font: string; fillStyle: string; textAlign: string }, text: string) {
        fillCalls.push({
          text,
          font: this.font,
          fillStyle: this.fillStyle,
          textAlign: this.textAlign,
        });
      },
      drawImage(...args: unknown[]) {
        drawCalls.push(args);
      },
    };
    contexts.push(ctx);
    return ctx;
  }

  const fakeDoc = {
    fonts: { load: async () => [], ready: Promise.resolve() },
    createElement() {
      const ctx = makeCtx();
      const canvas = {
        width: 0,
        height: 0,
        getContext: () => ctx,
        toBlob(cb: (blob: Blob | null) => void) {
          canvasSizes.push([canvas.width, canvas.height]);
          cb(new Blob([TINY_PNG], { type: "image/png" }));
        },
      };
      return canvas;
    },
  };

  class FakeImage {
    crossOrigin = "";
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    naturalWidth = 800;
    naturalHeight = 600;
    width = 800;
    height = 600;
    private currentSrc = "";
    get src() {
      return this.currentSrc;
    }
    set src(value: string) {
      this.currentSrc = value;
      imageSources.push(value);
      const fail = Boolean(options.failPhotoLoads) && !value.startsWith("data:");
      queueMicrotask(() => (fail ? this.onerror?.() : this.onload?.()));
    }
  }

  const originalDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const originalImage = Object.getOwnPropertyDescriptor(globalThis, "Image");
  Object.defineProperty(globalThis, "document", { value: fakeDoc, configurable: true });
  Object.defineProperty(globalThis, "Image", { value: FakeImage, configurable: true });

  return {
    fillCalls,
    drawCalls,
    imageSources,
    canvasSizes,
    restore() {
      if (originalDocument) Object.defineProperty(globalThis, "document", originalDocument);
      else delete (globalThis as { document?: unknown }).document;
      if (originalImage) Object.defineProperty(globalThis, "Image", originalImage);
      else delete (globalThis as { Image?: unknown }).Image;
    },
  };
}

function pseudoRandomText(length: number, seed = 123456789): string {
  let state = seed >>> 0;
  let out = "";
  for (let i = 0; i < length; i++) {
    state = (state * 1664525 + 1013904223) >>> 0;
    out += String.fromCharCode(33 + (state % 90));
  }
  return out;
}

describe("recipe-card export temperatures", () => {
  it("shows a US recipe's °F step as °C on the card when the reader default is °C", async () => {
    const unit = defaultTemperatureUnit("au");
    assert.equal(unit, "c");
    const env = installFakeCanvas();
    try {
      const recipe = usRecipe();
      const payload = buildExportPayload(recipe, scaled, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        sections: recipe.sections,
        temperatureDefaultUnit: unit,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
      });
      const texts = env.fillCalls.map((call) => call.text).join("\n");
      assert.match(texts, /Bake at 177C for 12 minutes\./);
      assert.doesNotMatch(texts, /350F/);
      assert.match(texts, /Cool at room temperature\./);
      const metadata = extractPngRecipeMetadata(
        new Uint8Array(await result.blobs[0]!.arrayBuffer())
      );
      assert.equal(metadata?.recipe.steps[0], "Bake at 350F for 12 minutes.");
      assert.equal(metadata?.recipe.notes, "Best served at 350F.");
    } finally {
      env.restore();
    }
  });

  it("keeps the authored °F on the card when Show original is on", () => {
    const unit = defaultTemperatureUnit("au", true);
    assert.equal(unit, undefined);
    assert.equal(
      formatTemperatures("Bake at 350F for 12 minutes.", unit),
      "Bake at 350F for 12 minutes."
    );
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

describe("recipe-card export modal and sections", () => {
  it("offers the three card sizes as an accessible radio group and removes link wording", () => {
    const markup = cardMarkup();
    assert.match(markup, /<fieldset class="recipe-card-size-choice">/);
    assert.match(markup, /Portrait 9:16/);
    assert.match(markup, /Square 1:1/);
    assert.match(markup, /Portrait 4:5/);
    assert.match(markup, /1080×1920/);
    assert.match(markup, /1080×1080/);
    assert.match(markup, /1080×1350/);
    assert.match(markup, /name="recipe-card-size" checked="" value="portrait"/);
    assert.match(markup, /name="recipe-card-size"/);
    assert.doesNotMatch(markup, /source link/i);
    assert.doesNotMatch(markup, /trimmed|omitted/i);
  });

  it("shows the saved colour theme controls with a built-in Default in the full app", () => {
    const markup = cardMarkup();
    assert.match(markup, /Saved themes/);
    assert.match(markup, /id="card-theme-select"/);
    assert.match(markup, /<option value="default" selected="">Default \(built in\)<\/option>/);
    assert.match(markup, /id="card-theme-name"/);
    assert.match(markup, /Save theme/);
    assert.doesNotMatch(markup, /value="Rename"/);
  });

  it("hides the saved theme controls completely in the demo build", () => {
    const scope = globalThis as typeof globalThis & { __DEMO_MODE__?: boolean };
    const previous = scope.__DEMO_MODE__;
    scope.__DEMO_MODE__ = true;
    try {
      const markup = cardMarkup();
      assert.doesNotMatch(markup, /Saved themes/);
      assert.doesNotMatch(markup, /card-theme/);
      assert.match(markup, /Background/);
      assert.match(markup, /<input type="color"/);
    } finally {
      if (previous === undefined) delete scope.__DEMO_MODE__;
      else scope.__DEMO_MODE__ = previous;
    }
  });

  it("draws ingredient and method headings with continuous step numbers", async () => {
    const env = installFakeCanvas();
    try {
      const recipe: Recipe = {
        ...usRecipe(),
        title: "Cake",
        ingredients: [
          { quantity: 1, unit: "cup", name: "flour" },
          { quantity: 1, unit: "cup", name: "sugar" },
          { quantity: 100, unit: "g", name: "butter" },
        ],
        steps: ["Mix.", "Bake.", "Ice."],
        sections: [
          { kind: "ingredients", at: 0, title: "Dry ingredients" },
          { kind: "ingredients", at: 2, title: "Wet ingredients" },
          { kind: "steps", at: 0, title: "Cake", start: 1 },
          { kind: "steps", at: 2, title: "Icing", start: 1 },
        ],
      };
      const payload = buildExportPayload(
        recipe,
        [
          { quantity: 125, unit: "g", name: "flour", displayQuantity: "125" },
          { quantity: 200, unit: "g", name: "sugar", displayQuantity: "200" },
          { quantity: 100, unit: "g", name: "butter", displayQuantity: "100" },
        ],
        4
      );
      await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour", "200 g sugar", "100 g butter"],
        steps: recipe.steps,
        sections: recipe.sections,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
      });
      const texts = env.fillCalls.map((call) => call.text);
      assert.ok(texts.includes("Dry ingredients"));
      assert.ok(texts.includes("Wet ingredients"));
      assert.ok(texts.includes("Cake"));
      assert.ok(texts.includes("Icing"));
      const drawnSteps = env.fillCalls
        .filter((call) => call.font.includes("Fraunces") && /^\d+$/.test(call.text))
        .map((call) => call.text);
      assert.deepEqual(drawnSteps, ["1", "2", "1"]);
    } finally {
      env.restore();
    }
  });

  it("keeps a restarted method section's own starting number in the layout", () => {
    const recipe: Recipe = {
      ...usRecipe(),
      ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
      steps: ["Mix.", "Bake.", "Ice."],
      sections: [
        { kind: "steps", at: 0, title: "Cake", start: 1 },
        { kind: "steps", at: 2, title: "Icing", start: 1 },
      ],
    };
    const payload = buildExportPayload(recipe, scaled, 4);
    assert.deepEqual(payload.recipe.sections, recipe.sections);
  });

  it("keeps the authored ingredients and region in the card data even when the view is converted", () => {
    const recipe: Recipe = {
      ...usRecipe(),
      title: "Chocolate Cake",
      servings: 8,
      ingredients: [
        { quantity: 1.5, unit: "cup", name: "plain flour" },
        { quantity: 3, unit: "tbsp", name: "cocoa powder", kind: "dry", densityGPerMl: 0.41 },
      ],
      steps: ["Mix.", "Bake."],
      measurementRegion: "uk",
      measurementCountry: "GB",
    };
    const converted: ScaledIngredient[] = [
      {
        quantity: 195,
        unit: "g",
        name: "plain flour",
        notes: "UK recipes rarely use cups; treated as 250 ml",
        displayQuantity: "195",
      },
      {
        quantity: 18.5,
        unit: "g",
        name: "cocoa powder",
        kind: "dry",
        densityGPerMl: 0.41,
        displayQuantity: "18.5",
      },
    ];
    const payload = buildExportPayload(recipe, converted, 8);
    assert.deepEqual(payload.recipe.ingredients, recipe.ingredients);
    assert.equal(payload.recipe.measurementRegion, "uk");
    assert.equal(payload.recipe.measurementCountry, "GB");
  });

  it("scales authored card ingredients for a new serving count", () => {
    const recipe: Recipe = {
      ...usRecipe(),
      ingredients: [{ quantity: 2, unit: "cup", name: "flour" }],
    };
    const payload = buildExportPayload(recipe, scaled, 8);
    assert.equal(payload.recipe.servings, 8);
    assert.equal(payload.recipe.ingredients[0]?.quantity, 4);
    assert.equal(payload.recipe.ingredients[0]?.unit, "cup");
  });

  it("draws no URL, domain or note text on the card", async () => {
    const env = installFakeCanvas();
    try {
      const recipe: Recipe = {
        ...usRecipe(),
        notes: "Super secret note for the cook.",
        sourceUrl: "https://recipes.example.com/secret-path",
      };
      const payload = buildExportPayload(recipe, scaled, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
      });
      const drawn = env.fillCalls.map((call) => call.text).join("\n");
      assert.doesNotMatch(drawn, /https?:\/\//i);
      assert.doesNotMatch(drawn, /example\.com/i);
      assert.doesNotMatch(drawn, /Super secret note/);
      assert.match(drawn, /Import into LadleLink/);
      const metadata = extractPngRecipeMetadata(
        new Uint8Array(await result.blobs[0]!.arrayBuffer())
      );
      assert.equal(metadata?.recipe.notes, recipe.notes);
      assert.equal(metadata?.recipe.sourceUrl, recipe.sourceUrl);
    } finally {
      env.restore();
    }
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

describe("recipe-card QR parts", () => {
  it("renders part 1 without trimming when the recipe needs several parts", async () => {
    const recipe: Recipe = {
      ...usRecipe(),
      notes: "Best next day. ".repeat(120) + pseudoRandomText(2400),
      sourceUrl: "https://example.com/cookies",
    };
    const payload = buildExportPayload(recipe, scaled, 4);
    const result = await generateQrDataUrl(payload);
    assert.match(result.dataUrl, /^data:image\/png;base64,/);
    assert.ok(result.partCount > 1, "the recipe needs a multi-part card set");
    assert.equal(payload.recipe.notes, recipe.notes);
    assert.equal(payload.recipe.sourceUrl, recipe.sourceUrl);
  });

  it("fails with a clear message instead of trimming when the recipe needs more than 20 parts", async () => {
    const recipe: Recipe = {
      ...usRecipe(),
      notes: "Long note",
      steps: Array.from({ length: 260 }, (_, i) => `${i + 1}. ${pseudoRandomText(120, i + 1)}`),
    };
    const payload = buildExportPayload(recipe, scaled, 4);
    await assert.rejects(
      generateQrDataUrl(payload),
      /This recipe is too long for a recipe card set: it needs \d+ QR parts, but a set can hold at most 20 images\./
    );
    assert.equal(payload.recipe.steps.length, 260);
  });

  it("renders one image with two side-by-side QR codes when the text fits", async () => {
    const env = installFakeCanvas();
    try {
      const recipe: Recipe = {
        ...usRecipe(),
        notes: pseudoRandomText(600),
      };
      const payload = buildExportPayload(recipe, scaled, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: ["Mix.", "Bake."],
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
        size: "portrait",
      });
      assert.equal(result.blobs.length, 1, "one image holds the text and both QR parts");
      assert.equal(result.partCount, 2);
      const metadata = extractPngRecipeMetadata(
        new Uint8Array(await result.blobs[0]!.arrayBuffer())
      );
      assert.equal(metadata?.recipe.notes, recipe.notes);
      const qrDraws = env.drawCalls.filter((args) => fakeImageSrc(args).startsWith("data:"));
      assert.equal(qrDraws.length, 2);
      const [first, second] = qrDraws
        .map((args) => ({ args, x: Number(args[1]), y: Number(args[2]), size: Number(args[4]) }))
        .sort((a, b) => a.x - b.x);
      assert.equal(first!.y, second!.y);
      assert.ok(first!.size >= 320 && second!.size >= 320, "QR modules are not shrunk");
      const gap = second!.x - (first!.x + first!.size);
      assert.ok(gap >= 36, `side-by-side QR gap ${gap} >= 36 px`);
      const pageNumbers = env.fillCalls
        .map((call) => call.text)
        .filter((text) => /^\d+\/\d+$/.test(text));
      assert.deepEqual(pageNumbers, [], "single image has no page number");
    } finally {
      env.restore();
    }
  });

  it("adds text-driven images for extra QR parts and embeds one full payload in every PNG", async () => {
    const env = installFakeCanvas();
    try {
      const recipe: Recipe = {
        ...usRecipe(),
        notes: "Best next day. ".repeat(120) + pseudoRandomText(2400),
        sourceUrl: "https://example.com/cookies",
      };
      const payload = buildExportPayload(recipe, scaled, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
        size: "square",
      });
      assert.equal(result.partCount, 5);
      assert.equal(result.blobs.length, 3, "2 QR codes per image need 3 images for 5 parts");
      for (let i = 0; i < result.blobs.length; i++) {
        const metadata = extractPngRecipeMetadata(
          new Uint8Array(await result.blobs[i]!.arrayBuffer())
        );
        assert.equal(metadata?.recipe.notes, recipe.notes);
        assert.equal(metadata?.recipe.sourceUrl, recipe.sourceUrl);
      }
      const pageNumbers = env.fillCalls
        .map((call) => call.text)
        .filter((text) => /^\d+\/\d+$/.test(text));
      assert.deepEqual(pageNumbers, ["1/3", "2/3", "3/3"]);
      const qrDraws = env.drawCalls.filter((args) => fakeImageSrc(args).startsWith("data:"));
      assert.equal(qrDraws.length, result.partCount, "every QR part is drawn once");
    } finally {
      env.restore();
    }
  });

  it("hides QR codes and uses the freed space for recipe text", async () => {
    const env = installFakeCanvas();
    try {
      const recipe: Recipe = {
        ...usRecipe(),
        notes: "Best next day. ".repeat(120) + pseudoRandomText(2400),
        sourceUrl: "https://example.com/cookies",
      };
      const payload = buildExportPayload(recipe, scaled, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
        size: "square",
        hideQr: true,
      });
      assert.equal(result.partCount, 0);
      assert.equal(result.blobs.length, 1, "no extra QR-only images are added");
      assert.equal(
        env.drawCalls.filter((args) => fakeImageSrc(args).startsWith("data:")).length,
        0,
        "no QR code is drawn"
      );
      assert.equal(
        env.imageSources.some((src) => src.startsWith("data:")),
        false,
        "no QR image is generated"
      );
      const drawn = env.fillCalls.map((call) => call.text).join("\n");
      assert.doesNotMatch(drawn, /Import into LadleLink/);
      const metadata = extractPngRecipeMetadata(
        new Uint8Array(await result.blobs[0]!.arrayBuffer())
      );
      assert.equal(metadata?.recipe.notes, recipe.notes);
    } finally {
      env.restore();
    }
  });

  it("restores QR codes when hiding is turned off", async () => {
    const env = installFakeCanvas();
    try {
      const recipe = usRecipe();
      const payload = buildExportPayload(recipe, scaled, 4);
      const shown = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
        hideQr: false,
      });
      assert.ok(shown.partCount >= 1);
      const qrDraws = env.drawCalls.filter((args) => fakeImageSrc(args).startsWith("data:"));
      assert.equal(qrDraws.length, shown.partCount);
      assert.match(env.fillCalls.map((call) => call.text).join("\n"), /Import into LadleLink/);
    } finally {
      env.restore();
    }
  });

  it("renders every size at its pixel dimensions", async () => {
    for (const size of RECIPE_CARD_SIZES) {
      const env = installFakeCanvas();
      try {
        const recipe = usRecipe();
        const payload = buildExportPayload(recipe, scaled, 4);
        const result = await renderRecipeCardSet({
          title: "Cookies",
          ingredients: ["125 g flour"],
          steps: ["Mix."],
          colors: DEFAULT_RECIPE_CARD_COLORS,
          payload,
          size: size.id,
        });
        assert.equal(result.width, size.width);
        assert.equal(result.height, size.height);
        assert.equal(result.size, size.id);
        assert.ok(env.canvasSizes.length >= 1);
        assert.deepEqual(env.canvasSizes[0], [size.width, size.height]);
      } finally {
        env.restore();
      }
    }
  });

  it("rejects a recipe that would need more than 20 images at readable sizes", async () => {
    const env = installFakeCanvas();
    try {
      const recipe = usRecipe();
      const manyIngredients: ScaledIngredient[] = Array.from({ length: 320 }, (_, i) => ({
        quantity: 1,
        unit: "g",
        name: `item ${i + 1}`,
        displayQuantity: "1",
      }));
      const payload = buildExportPayload(recipe, manyIngredients, 4);
      await assert.rejects(
        renderRecipeCardSet({
          title: recipe.title,
          ingredients: manyIngredients.map((item) => `1 g ${item.name}`),
          steps: recipe.steps,
          colors: DEFAULT_RECIPE_CARD_COLORS,
          payload,
          size: "square",
        }),
        /This recipe is too long for a recipe card set: it needs \d+ images at readable text sizes, but a set can hold at most 20 images\./
      );
    } finally {
      env.restore();
    }
  });
});

describe("recipe-card hide QR codes option", () => {
  function withFakeStorage(fn: (storage: Storage) => void) {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
      clear: () => values.clear(),
      key: (index: number) => Array.from(values.keys())[index] ?? null,
      get length() {
        return values.size;
      },
    } as Storage;
    const original = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { value: storage, configurable: true });
    try {
      fn(storage);
    } finally {
      if (original) Object.defineProperty(globalThis, "localStorage", original);
      else delete (globalThis as { localStorage?: unknown }).localStorage;
    }
  }

  it("puts the option directly under the colour selection", () => {
    const markup = cardMarkup();
    const colorGrid = markup.indexOf("recipe-card-color-grid");
    const option = markup.indexOf("recipe-card-hide-qr");
    const themes = markup.indexOf("recipe-card-themes");
    assert.ok(colorGrid >= 0 && option > colorGrid, "option sits under the colour grid");
    assert.ok(themes === -1 || option < themes, "option sits above saved themes");
    assert.match(markup, /<span>Hide QR codes<\/span>/);
    const optionHtml = markup.slice(option, markup.indexOf("Hide QR codes") + 15);
    assert.doesNotMatch(optionHtml, /checked=""/);
  });

  it("shows the import disclaimer only when hide QR is on", () => {
    const disclaimer =
      "Downloaded cards still import exactly from the file data; if that data is removed and QR codes are hidden, LadleLink reads the image text and can lose servings, quantities or the title.";
    withFakeStorage(() => {
      const offMarkup = cardMarkup();
      assert.equal(offMarkup.includes(disclaimer), false);

      writeHideQrPreference(true);
      const onMarkup = cardMarkup();
      const option = onMarkup.indexOf("recipe-card-hide-qr");
      const note = onMarkup.indexOf(`>${disclaimer}</p>`);
      const themes = onMarkup.indexOf("recipe-card-themes");
      assert.ok(note > option, "disclaimer sits under the option");
      assert.ok(themes === -1 || note < themes, "disclaimer sits above saved themes");

      writeHideQrPreference(false);
      assert.equal(cardMarkup().includes(disclaimer), false);
    });
  });

  it("persists the hide QR choice locally and restores it on reopen", () => {
    withFakeStorage(() => {
      assert.equal(readHideQrPreference(), false);
      writeHideQrPreference(true);
      assert.equal(readHideQrPreference(), true);
      const markupOn = cardMarkup();
      const optionStart = markupOn.indexOf("recipe-card-hide-qr");
      const optionHtml = markupOn.slice(
        optionStart,
        markupOn.indexOf("Hide QR codes", optionStart) + 15
      );
      assert.match(optionHtml, /checked=""/, "reopening shows the saved choice");

      writeHideQrPreference(false);
      assert.equal(readHideQrPreference(), false);
      const markupOff = cardMarkup();
      const offStart = markupOff.indexOf("recipe-card-hide-qr");
      const offHtml = markupOff.slice(offStart, markupOff.indexOf("Hide QR codes", offStart) + 15);
      assert.doesNotMatch(offHtml, /checked=""/);
    });
  });
});

describe("recipe-card cover photo", () => {
  it("draws a loadable cover photo on the first image through the proxy", async () => {
    const env = installFakeCanvas();
    try {
      const coverUrl = "https://example.com/cover.jpg";
      const recipe = usRecipe();
      const manyIngredients = Array.from({ length: 20 }, (_, i) => ({
        quantity: 1,
        unit: "g",
        name: `item ${i + 1}`,
        displayQuantity: "1",
      }));
      const payload = buildExportPayload(recipe, manyIngredients, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: manyIngredients.map((item) => `1 g ${item.name}`),
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        coverPhotoUrl: coverUrl,
        payload,
        size: "square",
      });
      assert.ok(result.blobs.length > 1);
      assert.deepEqual(
        env.imageSources.filter((src) => src.includes("photo-proxy")),
        [`/api/photo-proxy?url=${encodeURIComponent(coverUrl)}`]
      );
      const coverDraws = env.drawCalls.filter((args) => fakeImageSrc(args).includes("photo-proxy"));
      assert.equal(coverDraws.length, 1);
      const [, x, , w, h] = coverDraws[0]!;
      assert.equal(Math.round(Number(x)), 104);
      assert.equal(Math.round(Number(w)), 872);
      assert.equal(Math.round(Number(h)), 654);
    } finally {
      env.restore();
    }
  });

  it("draws a local cover photo directly without the proxy", async () => {
    const env = installFakeCanvas();
    try {
      const recipe = usRecipe();
      const payload = buildExportPayload(recipe, scaled, 4);
      await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        coverPhotoUrl: "/api/photos/local.jpg",
        payload,
      });
      assert.ok(env.imageSources.includes("/api/photos/local.jpg"));
      assert.equal(
        env.imageSources.some((src) => src.includes("photo-proxy")),
        false
      );
    } finally {
      env.restore();
    }
  });

  it("renders without a photo, and renders without it when the photo fails to load", async () => {
    const noPhoto = installFakeCanvas();
    try {
      const recipe = usRecipe();
      const payload = buildExportPayload(recipe, scaled, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        payload,
      });
      assert.equal(result.blobs.length >= 1, true);
    } finally {
      noPhoto.restore();
    }
    const failed = installFakeCanvas({ failPhotoLoads: true });
    try {
      const recipe = usRecipe();
      const payload = buildExportPayload(recipe, scaled, 4);
      const result = await renderRecipeCardSet({
        title: recipe.title,
        ingredients: ["125 g flour"],
        steps: recipe.steps,
        colors: DEFAULT_RECIPE_CARD_COLORS,
        coverPhotoUrl: "https://example.com/fail.jpg",
        payload,
      });
      assert.equal(result.blobs.length >= 1, true);
      assert.equal(
        failed.drawCalls.some((args) => fakeImageSrc(args).includes("fail.jpg")),
        false
      );
    } finally {
      failed.restore();
    }
  });

  it("names single and set downloads", () => {
    assert.equal(slugFilename("Banana Bread!"), "banana-bread-card.png");
    assert.equal(cardImageFilename("Banana Bread!", 0, 1), "banana-bread-card.png");
    assert.equal(cardImageFilename("Banana Bread!", 1, 3), "banana-bread-card-2-of-3.png");
    assert.equal(cardZipFilename("Banana Bread!"), "banana-bread-cards.zip");
  });
});
