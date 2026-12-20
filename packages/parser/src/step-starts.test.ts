import { describe, expect, it } from "vitest";
import { mergeSections, splitBySection, withStepGroupStarts } from "@ladlelink/types";
import {
  formatStepsForEditor,
  parseRecipeHtml,
  parseRecipeText,
  parseStepsFromEditorWithStart,
} from "./index.js";

function jsonLdPage(instructions: unknown): string {
  return `<!doctype html><html><head><script type="application/ld+json">${JSON.stringify({
    "@context": "https://schema.org",
    "@type": "Recipe",
    name: "Test Cake",
    recipeIngredient: ["1 cup flour", "2 eggs"],
    recipeInstructions: instructions,
  })}</script></head><body></body></html>`;
}

describe("method step start numbers", () => {
  it("keeps pasted leading numbers when a second section continues", () => {
    const recipe = parseRecipeText(`Cake

Ingredients
1 cup flour
2 eggs

Method
First part
1. Mix.
2. Bake.
Second part
9. Preheat.
10. Bake longer.`);
    expect(recipe.steps).toEqual(["Mix.", "Bake.", "Preheat.", "Bake longer."]);
    expect(recipe.sections).toEqual([
      { kind: "steps", at: 0, title: "First part", start: 1 },
      { kind: "steps", at: 2, title: "Second part", start: 9 },
    ]);
  });

  it("keeps pasted leading numbers when a second section restarts", () => {
    const recipe = parseRecipeText(`Cake

Ingredients
1 cup flour
2 eggs

Method
First part
1. Mix.
2. Bake.
Second part
1. Preheat.
2. Bake longer.`);
    expect(recipe.sections).toEqual([
      { kind: "steps", at: 0, title: "First part", start: 1 },
      { kind: "steps", at: 2, title: "Second part", start: 1 },
    ]);
  });

  it("uses HowToStep positions from JSON-LD", () => {
    const recipe = parseRecipeHtml(
      jsonLdPage([
        {
          "@type": "HowToSection",
          name: "Bread",
          itemListElement: [
            { "@type": "HowToStep", position: 1, text: "Mix." },
            { "@type": "HowToStep", position: 2, text: "Bake." },
          ],
        },
        {
          "@type": "HowToSection",
          name: "Oven",
          itemListElement: [
            { "@type": "HowToStep", position: 9, text: "Preheat." },
            { "@type": "HowToStep", position: 10, text: "Bake longer." },
          ],
        },
      ]),
      "https://example.com/cake"
    );
    expect(recipe.sections).toEqual([
      { kind: "steps", at: 0, title: "Bread", start: 1 },
      { kind: "steps", at: 2, title: "Oven", start: 9 },
    ]);
  });

  it("continues unnumbered sections from the previous last number", () => {
    const sections = [
      { kind: "steps" as const, at: 0, title: "Bread", start: 1 },
      { kind: "steps" as const, at: 2, title: "Oven" },
    ];
    const groups = splitBySection("steps", ["Mix.", "Bake.", "Preheat.", "Bake longer."], sections);
    expect(withStepGroupStarts(groups).map((group) => group.start)).toEqual([1, 3]);
    expect(mergeSections("steps", groups).sections).toEqual(sections);
  });

  it("renders mixed edits with a restarted middle section and continuing third", () => {
    const groups = withStepGroupStarts([
      { title: "One", items: ["A", "B"], start: 1 },
      { title: "Two", items: ["C"], start: 1 },
      { title: "Three", items: ["D", "E"] },
    ]);
    expect(groups.map((group) => group.start)).toEqual([1, 1, 2]);
  });

  it("accepts unnumbered editor steps and captures the first typed number", () => {
    expect(formatStepsForEditor(["Mix.", "Bake."], 9)).toBe("9. Mix.\n\n10. Bake.");
    expect(parseStepsFromEditorWithStart("9. Mix.\n\n10. Bake.")).toEqual({
      steps: ["Mix.", "Bake."],
      start: 9,
    });
    expect(parseStepsFromEditorWithStart("Mix.\n\nBake.")).toEqual({
      steps: ["Mix.", "Bake."],
    });
  });
});
