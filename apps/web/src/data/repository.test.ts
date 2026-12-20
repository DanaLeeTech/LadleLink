import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isNotFound } from "./repository";
import { sortRecipesByDateAdded } from "./local-db";
import type { Recipe } from "@ladlelink/types";

describe("isNotFound", () => {
  it("matches what the demo store and the API throw for a missing recipe", () => {
    // Demo repository getRecipe throws this exact message.
    assert.equal(isNotFound(new Error("Recipe not found")), true);
    // API 404 body { error: "Recipe not found" }.
    assert.equal(isNotFound(new Error("Not Found")), true);
  });

  it("does not turn other failures into Recipe not found", () => {
    for (const err of [
      new Error("Failed to fetch"),
      new Error("Import failed"),
      new Error("Save failed"),
      "Recipe not found",
      null,
      undefined,
    ]) {
      assert.equal(isNotFound(err), false, String(err));
    }
  });
});

describe("local recipe list order", () => {
  it("sorts by createdAt newest first and ignores updatedAt", () => {
    const base = {
      servings: 4,
      ingredients: [{ quantity: 1, unit: "cup", name: "flour" }],
      steps: ["Mix."],
      tags: [],
      notes: null,
      photoPath: null,
      imageUrl: null,
      sourceUrl: null,
    };
    const recipes: Recipe[] = [
      {
        ...base,
        id: "old",
        title: "Old",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-03-01T00:00:00.000Z",
      },
      {
        ...base,
        id: "new",
        title: "New",
        createdAt: "2026-02-01T00:00:00.000Z",
        updatedAt: "2026-02-02T00:00:00.000Z",
      },
      {
        ...base,
        id: "middle",
        title: "Middle",
        createdAt: "2026-01-15T00:00:00.000Z",
        updatedAt: "2026-04-01T00:00:00.000Z",
      },
    ];
    assert.deepEqual(
      sortRecipesByDateAdded(recipes).map((r) => r.id),
      ["new", "middle", "old"]
    );
    assert.deepEqual(
      sortRecipesByDateAdded([
        ...recipes.slice(0, 2),
        { ...recipes[1]!, id: "tie-a", createdAt: recipes[1]!.createdAt },
        { ...recipes[1]!, id: "tie-z", createdAt: recipes[1]!.createdAt },
      ]).map((r) => r.id),
      ["tie-z", "tie-a", "new", "old"]
    );
  });
});
