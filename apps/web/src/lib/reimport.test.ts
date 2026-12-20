import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { ParsedRecipe, Recipe } from "@ladlelink/types";
import {
  mergeSections,
  normaliseSections,
  splitBySection,
  validateSections,
} from "@ladlelink/types";
import { parseIngredientLine, parseRecipeHtml } from "@ladlelink/parser";
import {
  buildReimportDraft,
  clearReimportDraft,
  loadReimportDraft,
  mergeReimportPhotos,
  saveReimportDraft,
} from "./reimport";
import { recipeInputFromDraft } from "./import-draft";

function existingRecipe(): Recipe {
  return {
    id: "recipe-1",
    title: "Old Cake",
    servings: 8,
    ingredients: [{ quantity: 1, unit: "cup", name: "old flour" }],
    steps: ["Old method."],
    tags: ["cake", "favourite"],
    notes: "My own notes to keep",
    photos: ["https://example.com/uploads/old-cover.jpg", "/api/photos/kept.jpg"],
    photoPath: null,
    imageUrl: "https://example.com/uploads/old-cover.jpg",
    sourceUrl: "https://example.com/old-cake",
    measurementRegion: "au",
    measurementCountry: "AU",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
  };
}

function freshParsed(): ParsedRecipe {
  const oil = parseIngredientLine("1/3 cup + 2 tbsp olive oil");
  return {
    title: "Fresh Cake",
    servings: 10,
    ingredients: [oil, { quantity: 2, unit: "cup", name: "new flour" }],
    steps: ["Fresh method one.", "Fresh method two."],
    notes: "Site notes",
    photoUrl: "https://example.com/uploads/new-cover-1024x683.jpg",
    photoUrlCandidates: [
      "https://example.com/uploads/new-cover-1024x683.jpg",
      "https://example.com/uploads/old-cover-300x200.jpg",
      "https://example.com/uploads/another.jpg",
    ],
    sourceUrl: "https://example.com/fresh-cake",
    regionDetection: {
      region: "us",
      country: "US",
      confidence: "high",
      reasons: ["US measures"],
    },
  };
}

describe("reimport draft", () => {
  it("keeps notes, tags, manual region and existing photos while refreshing ingredients and steps", async () => {
    const existing = existingRecipe();
    const parsed = freshParsed();
    const merged = await mergeReimportPhotos(existing.photos ?? [], parsed, async (url) =>
      url === "/api/photos/kept.jpg" ? new Uint8Array([7, 8]) : null
    );

    assert.deepEqual(merged.photos, [
      "https://example.com/uploads/old-cover.jpg",
      "/api/photos/kept.jpg",
      "https://example.com/uploads/new-cover-1024x683.jpg",
      "https://example.com/uploads/another.jpg",
    ]);
    assert.deepEqual(merged.added, [
      "https://example.com/uploads/new-cover-1024x683.jpg",
      "https://example.com/uploads/another.jpg",
    ]);

    const draft = buildReimportDraft(existing, parsed, merged, "au", "AU");
    assert.equal(draft.reimportOf, "recipe-1");
    assert.equal(draft.title, "Old Cake");
    assert.equal(draft.siteTitle, "Fresh Cake");
    assert.equal(draft.servings, 10);
    assert.equal(draft.sourceUrl, "https://example.com/fresh-cake");
    assert.equal(draft.notes, "My own notes to keep");
    assert.deepEqual(draft.tags, ["cake", "favourite"]);
    assert.equal(draft.measurementRegion, "au");
    assert.equal(draft.measurementCountry, "AU");
    assert.equal(draft.regionDetection?.region, "us");
    assert.deepEqual(draft.steps, ["Fresh method one.", "Fresh method two."]);
    // Combined amounts follow the kept AU region (1/3 cup + 2 tbsp = 123.3 ml).
    assert.equal(draft.ingredients[0]?.quantity, 123.3);
    assert.equal(draft.ingredients[0]?.unit, "ml");
    assert.deepEqual(draft.photos, merged.photos);
    assert.deepEqual(draft.newPhotos, merged.added);
    // The existing-size duplicate variant is not offered again.
    assert.deepEqual(draft.photoUrlCandidates, [
      "https://example.com/uploads/new-cover-1024x683.jpg",
      "https://example.com/uploads/another.jpg",
    ]);
    assert.equal(draft.photoUrl, merged.photos[0]);

    const input = recipeInputFromDraft(draft, draft.ingredients, draft.steps);
    assert.equal(input.title, "Old Cake");
    assert.equal(input.notes, "My own notes to keep");
    assert.equal(input.measurementRegion, "au");
    assert.equal(input.measurementCountry, "AU");
    assert.deepEqual(input.photos, merged.photos);
    assert.equal(input.imageUrl, merged.photos[0]);
    assert.equal(input.photoPath, null);
  });

  it("restores a saved reimport draft from sessionStorage by recipe id", () => {
    const store = new Map<string, string>();
    const stub = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", { value: stub, configurable: true });
    try {
      const existing = existingRecipe();
      const draft = buildReimportDraft(
        existing,
        freshParsed(),
        { photos: existing.photos ?? [], added: [] },
        "au",
        "AU"
      );
      saveReimportDraft(draft);
      const restored = loadReimportDraft("recipe-1");
      assert.equal(restored?.title, "Old Cake");
      assert.equal(restored?.notes, "My own notes to keep");
      assert.deepEqual(restored?.tags, ["cake", "favourite"]);
      assert.equal(loadReimportDraft("another-id"), null);
      clearReimportDraft();
      assert.equal(loadReimportDraft("recipe-1"), null);
    } finally {
      if (original) Object.defineProperty(globalThis, "sessionStorage", original);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });

  it("keeps existing servings when the source has no yield and uses a real yield", () => {
    const existing = { ...existingRecipe(), servings: 4 };
    const noYield = parseRecipeHtml(
      readFileSync(
        new URL("../../../../packages/parser/fixtures/bc.html", import.meta.url),
        "utf8"
      ),
      "https://amateurprochef.com/2024/08/09/the-best-butter-chicken/"
    );
    assert.equal(noYield.servingsFromSource, false);
    const kept = buildReimportDraft(existing, noYield, { photos: [], added: [] }, "au", "AU");
    assert.equal(kept.servings, 4);
    assert.equal(kept.servingsFromSource, false);

    const withYield = { ...freshParsed(), servings: 6, servingsFromSource: true };
    const updated = buildReimportDraft(existing, withYield, { photos: [], added: [] }, "au", "AU");
    assert.equal(updated.servings, 6);

    const newRecipe = buildReimportDraft(
      { ...existing, servings: 4 },
      { ...freshParsed(), servings: 1, servingsFromSource: false },
      { photos: [], added: [] },
      "au",
      "AU"
    );
    assert.equal(newRecipe.servings, 4);
    // A brand-new import with no yield stays at the fallback 1, flagged as not from source.
    assert.equal(noYield.servings, 1);
  });

  it("keeps a reloaded reimport draft's servings when the source had no yield", () => {
    const store = new Map<string, string>();
    const stub = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", { value: stub, configurable: true });
    try {
      const existing = existingRecipe();
      const draft = buildReimportDraft(
        existing,
        { ...freshParsed(), servings: 1, servingsFromSource: false },
        { photos: existing.photos ?? [], added: [] },
        "au",
        "AU"
      );
      saveReimportDraft(draft);
      const restored = loadReimportDraft("recipe-1");
      assert.equal(restored?.servings, 8);
      assert.equal(restored?.servingsFromSource, false);
    } finally {
      if (original) Object.defineProperty(globalThis, "sessionStorage", original);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
  });

  it("keeps stored comma tags exactly through reimport save unless the review edits them", () => {
    const existing = { ...existingRecipe(), tags: ["chicken, curry"] };
    const draft = buildReimportDraft(
      existing,
      freshParsed(),
      { photos: existing.photos ?? [], added: [] },
      "au",
      "AU"
    );
    assert.deepEqual(draft.tags, ["chicken, curry"]);
    assert.deepEqual(draft.keptTags, ["chicken, curry"]);
    assert.deepEqual(recipeInputFromDraft(draft, draft.ingredients, draft.steps).tags, [
      "chicken, curry",
    ]);

    const edited = { ...draft, tags: ["chicken, curry", "dinner"] };
    assert.deepEqual(recipeInputFromDraft(edited, edited.ingredients, edited.steps).tags, [
      "chicken",
      "curry",
      "dinner",
    ]);
  });

  it("keeps parsed ingredient sections through the reimport draft and review save", () => {
    const html = readFileSync(
      new URL("../../../../packages/parser/fixtures/bc.html", import.meta.url),
      "utf8"
    );
    const parsed = parseRecipeHtml(html, "https://amateurprochef.com/butter-chicken/");
    assert.deepEqual(
      parsed.sections?.filter((section) => section.kind === "ingredients"),
      [
        { kind: "ingredients", at: 0, title: "Ingredients" },
        { kind: "ingredients", at: 5, title: "SPICES FOR CURRY" },
        { kind: "ingredients", at: 12, title: "CHICKEN MARINADE" },
      ]
    );
    const existing = existingRecipe();
    const draft = buildReimportDraft(
      existing,
      parsed,
      { photos: existing.photos ?? [], added: [] },
      "au",
      "AU"
    );
    assert.deepEqual(
      draft.sections?.filter((section) => section.kind === "ingredients"),
      parsed.sections?.filter((section) => section.kind === "ingredients")
    );

    // Reload from the handoff storage, then merge groups the way the review Save does.
    const store = new Map<string, string>();
    const stub = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
      removeItem: (key: string) => void store.delete(key),
    };
    const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage");
    Object.defineProperty(globalThis, "sessionStorage", { value: stub, configurable: true });
    let loaded = null;
    try {
      saveReimportDraft(draft);
      loaded = loadReimportDraft("recipe-1");
    } finally {
      if (original) Object.defineProperty(globalThis, "sessionStorage", original);
      else delete (globalThis as { sessionStorage?: unknown }).sessionStorage;
    }
    assert.ok(loaded);
    const ingredientGroups = splitBySection(
      "ingredients",
      loaded.ingredients,
      loaded.sections ?? []
    );
    const stepGroups = splitBySection("steps", loaded.steps, loaded.sections ?? []);
    assert.deepEqual(
      ingredientGroups.map((group) => group.title),
      ["Ingredients", "SPICES FOR CURRY", "CHICKEN MARINADE"]
    );
    assert.equal(stepGroups.length, 1);
    assert.equal(ingredientGroups[1]?.items.length, 7);
    assert.equal(ingredientGroups[2]?.items.length, 6);

    const mergedIngredients = mergeSections("ingredients", ingredientGroups);
    const mergedSteps = mergeSections("steps", stepGroups);
    const input = recipeInputFromDraft(
      {
        ...loaded,
        sections: [...mergedIngredients.sections, ...mergedSteps.sections],
      },
      mergedIngredients.items,
      mergedSteps.items
    );
    assert.deepEqual(input.sections, parsed.sections);
    const sections = normaliseSections(
      input.sections ?? [],
      input.ingredients.length,
      input.steps.length
    );
    assert.equal(validateSections(sections, input.ingredients.length, input.steps.length), null);
    assert.equal(input.title, "Old Cake");
    assert.equal(input.notes, "My own notes to keep");
    assert.deepEqual(input.tags, ["cake", "favourite"]);
    assert.equal(input.measurementRegion, "au");
    assert.equal(input.measurementCountry, "AU");
    assert.deepEqual(input.photos, existing.photos);
  });

  it("uses the site title only when the existing title is empty", () => {
    const existing = { ...existingRecipe(), title: "   " };
    const draft = buildReimportDraft(
      existing,
      freshParsed(),
      { photos: [], added: [] },
      "au",
      "AU"
    );
    assert.equal(draft.title, "Fresh Cake");
    assert.equal(draft.siteTitle, undefined);
  });

  it("does not duplicate a site photo that matches an existing local photo by content", async () => {
    const bytes: Record<string, Uint8Array> = {
      "/api/photos/kept.jpg": new Uint8Array([1, 2, 3]),
      "https://example.com/uploads/same.jpg": new Uint8Array([1, 2, 3]),
    };
    const merged = await mergeReimportPhotos(
      ["/api/photos/kept.jpg"],
      {
        title: "Cake",
        servings: 4,
        ingredients: [],
        steps: [],
        sourceUrl: "https://example.com/cake",
        photoUrlCandidates: ["https://example.com/uploads/same.jpg"],
      },
      async (url) => bytes[url] ?? null
    );
    // No canvas in this unit test; the remote URL differs so URL matching keeps it.
    // The full-app proxy path is covered by the photo-set tests.
    assert.deepEqual(merged.photos, [
      "/api/photos/kept.jpg",
      "https://example.com/uploads/same.jpg",
    ]);
    assert.deepEqual(merged.added, ["https://example.com/uploads/same.jpg"]);

    const localDup = await mergeReimportPhotos(
      ["/api/photos/kept.jpg"],
      {
        title: "Cake",
        servings: 4,
        ingredients: [],
        steps: [],
        sourceUrl: "https://example.com/cake",
        photoUrlCandidates: ["/api/photos/kept-copy.jpg"],
      },
      async (url) =>
        url === "/api/photos/kept.jpg" || url === "/api/photos/kept-copy.jpg"
          ? new Uint8Array([1, 2, 3])
          : null
    );
    assert.deepEqual(localDup.photos, ["/api/photos/kept.jpg"]);
    assert.deepEqual(localDup.added, []);
  });

  it("drops a site photo whose content matches an existing local upload and keeps a different crop", async () => {
    const signatures: Record<string, string | null> = {
      "/api/photos/local-cover.jpg": "1111222233334444",
      "https://example.com/uploads/site-cover-500x500.jpeg": "1111222233334444",
      "https://example.com/uploads/site-cover-crop.jpeg": "9999888877776666",
    };
    const merged = await mergeReimportPhotos(
      ["/api/photos/local-cover.jpg"],
      {
        title: "Cake",
        servings: 4,
        ingredients: [],
        steps: [],
        sourceUrl: "https://example.com/cake",
        photoUrlCandidates: [
          "https://example.com/uploads/site-cover-500x500.jpeg",
          "https://example.com/uploads/site-cover-crop.jpeg",
        ],
      },
      async () => null,
      async (url) => signatures[url] ?? null
    );
    assert.deepEqual(merged.photos, [
      "/api/photos/local-cover.jpg",
      "https://example.com/uploads/site-cover-crop.jpeg",
    ]);
    assert.deepEqual(merged.added, ["https://example.com/uploads/site-cover-crop.jpeg"]);
  });
});
