import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { REVIEWER_PROMPT_VERSION } from "./reviewer.js";
import { reviewerCacheKey, reviewerPromptVersionFor } from "./cache.js";
import {
  conversionOutdatedReasons,
  isConversionCurrent,
  thermomixMeasurementKey,
  thermomixRecipeHash,
  type RecipeHashInput,
} from "./cache.js";

const recipe: RecipeHashInput = {
  title: "Test soup",
  servings: 4,
  ingredients: [
    { quantity: 1, unit: "cup", name: "onion" },
    { quantity: 100, unit: "g", name: "butter" },
  ],
  steps: ["Chop the onion.", "Melt the butter."],
  sections: [
    { kind: "ingredients", title: "Soup", at: 0 },
    { kind: "steps", title: "Method", at: 0, start: 1 },
  ],
};

const versions = {
  recipeHash: thermomixRecipeHash(recipe),
  promptVersion: "2026-12-20.2",
  profileVersion: "2026-12-20.1",
  libraryVersion: "2026-12-20.1",
  reviewerKey: "",
  reviewerPromptVersion: "",
};

describe("Thermomix recipe hash and conversion freshness", () => {
  it("hashes title, servings, ingredients, steps and sections deterministically", () => {
    assert.equal(thermomixRecipeHash(recipe), thermomixRecipeHash({ ...recipe }));
    assert.notEqual(thermomixRecipeHash({ ...recipe, title: "Other" }), versions.recipeHash);
    assert.notEqual(thermomixRecipeHash({ ...recipe, servings: 2 }), versions.recipeHash);
    assert.notEqual(
      thermomixRecipeHash({
        ...recipe,
        ingredients: [{ ...recipe.ingredients[0]!, name: "leek" }, recipe.ingredients[1]!],
      }),
      versions.recipeHash
    );
    assert.notEqual(
      thermomixRecipeHash({ ...recipe, steps: ["Chop the onion.", "Brown the butter."] }),
      versions.recipeHash
    );
    assert.notEqual(
      thermomixRecipeHash({
        ...recipe,
        sections: [{ kind: "steps", title: "Method", at: 1, start: 1 }],
      }),
      versions.recipeHash
    );
    // Key order inside ingredient objects does not change the hash.
    const reordered = {
      ...recipe,
      ingredients: [
        { name: "onion", unit: "cup", quantity: 1 },
        { unit: "g", name: "butter", quantity: 100 },
      ],
    };
    assert.equal(thermomixRecipeHash(reordered), versions.recipeHash);
  });

  it("includes the effective measurement unit preference in the recipe hash", () => {
    assert.equal(thermomixMeasurementKey(), "au|g|ml|metric|metric");
    const us = { displayRegion: "us" as const };
    assert.notEqual(thermomixMeasurementKey(us), thermomixMeasurementKey());
    assert.notEqual(thermomixRecipeHash(recipe, us), thermomixRecipeHash(recipe));
    assert.notEqual(
      thermomixRecipeHash(recipe, { dryPreferredUnit: "oz" }),
      thermomixRecipeHash(recipe)
    );
    assert.notEqual(
      thermomixRecipeHash(recipe, { volumeSystem: "customary" }),
      thermomixRecipeHash(recipe)
    );
    assert.equal(
      thermomixMeasurementKey({ wetPreferredUnit: "g" }),
      thermomixMeasurementKey({ wetPreferredUnit: "ml" })
    );
    assert.equal(
      thermomixRecipeHash(recipe, { wetPreferredUnit: "g" }),
      thermomixRecipeHash(recipe, { wetPreferredUnit: "ml" })
    );
    assert.equal(
      thermomixMeasurementKey({ dryPreferredUnit: "none", wetPreferredUnit: "none" }),
      thermomixMeasurementKey({ dryPreferredUnit: "g", wetPreferredUnit: "ml" })
    );
    assert.equal(
      thermomixRecipeHash(recipe, { dryPreferredUnit: "none", wetPreferredUnit: "none" }),
      thermomixRecipeHash(recipe, { dryPreferredUnit: "g", wetPreferredUnit: "ml" })
    );
  });

  it("reports which versions make a conversion outdated", () => {
    const current = { ...versions };
    assert.equal(isConversionCurrent(current, versions), true);
    assert.deepEqual(conversionOutdatedReasons(current, versions), []);
    assert.equal(isConversionCurrent({ ...current, recipeHash: "different" }, versions), false);
    assert.deepEqual(
      conversionOutdatedReasons(
        {
          ...current,
          recipeHash: "x",
          promptVersion: "old",
          profileVersion: "old",
          libraryVersion: "old",
          reviewerKey: "old",
          reviewerPromptVersion: "old",
        },
        versions
      ),
      [
        "the recipe changed",
        "the prompt changed",
        "the model profile changed",
        "the technique library changed",
        "the reviewer settings changed",
        "the reviewer prompt changed",
      ]
    );
  });

  it("changes the reviewer cache key for on/off, provider, model, base URL and prompt", () => {
    const off = {
      enabled: false,
      provider: "openai" as const,
      model: "gpt-4o-mini",
      baseUrl: "",
      useMainKey: true,
    };
    const on = { ...off, enabled: true };
    assert.equal(reviewerCacheKey(off), "");
    assert.equal(reviewerPromptVersionFor(off), "");
    assert.match(reviewerCacheKey(on), /^on\|openai\|gpt-4o-mini\|\|main-key$/);
    assert.equal(reviewerPromptVersionFor(on), REVIEWER_PROMPT_VERSION);
    assert.notEqual(reviewerCacheKey(on), reviewerCacheKey({ ...on, provider: "anthropic" }));
    assert.notEqual(reviewerCacheKey(on), reviewerCacheKey({ ...on, model: "other" }));
    assert.notEqual(
      reviewerCacheKey(on),
      reviewerCacheKey({ ...on, baseUrl: "https://example.test/v1" })
    );
    assert.notEqual(reviewerCacheKey(on), reviewerCacheKey({ ...on, useMainKey: false }));
    const reviewerVersions = {
      ...versions,
      reviewerKey: reviewerCacheKey(on),
      reviewerPromptVersion: reviewerPromptVersionFor(on),
    };
    assert.equal(isConversionCurrent({ ...reviewerVersions }, reviewerVersions), true);
    assert.equal(isConversionCurrent({ ...versions }, reviewerVersions), false);
    assert.deepEqual(conversionOutdatedReasons({ ...versions }, reviewerVersions), [
      "the reviewer settings changed",
      "the reviewer prompt changed",
    ]);
  });
});
