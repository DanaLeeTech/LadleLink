import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_THERMOMIX_SETTINGS } from "@ladlelink/types";
import { candidatePairs, loadModelFinderRecipes } from "./model-finder.js";

describe("Find best models", () => {
  it("includes the current converter and reviewer and cheap Abacus candidates", () => {
    const pairs = candidatePairs({
      ...DEFAULT_THERMOMIX_SETTINGS,
      aiProvider: "abacus",
      aiModel: "gpt-4.1-mini",
      reviewer: { ...DEFAULT_THERMOMIX_SETTINGS.reviewer, enabled: true, model: "gpt-4.1-mini" },
    });
    assert.ok(pairs.some((pair) => pair.converter === "gpt-4.1-mini"));
    assert.ok(pairs.some((pair) => pair.converter === "gpt-4o-mini"));
    assert.ok(pairs.every((pair) => pair.converter === pair.reviewer));
    assert.ok(pairs.length <= 6);
  });

  it("loads the small built-in test set", () => {
    const recipes = loadModelFinderRecipes();
    assert.equal(recipes.length, 3);
    assert.ok(recipes.every((entry) => entry.recipe.steps.length > 0));
  });
});
