import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { RecipeSection } from "@ladlelink/types";
import {
  addSection,
  mergeSections,
  moveItem,
  moveItemToSection,
  moveSection,
  normaliseSections,
  removeItem,
  removeSection,
  renameSection,
  repairSections,
  sectionTitleAt,
  splitBySection,
  validateSections,
  withStepGroupStarts,
} from "@ladlelink/types";

const ingredients = ["flour", "sugar", "butter", "milk"];
const steps = ["Mix.", "Bake.", "Cool.", "Ice."];

describe("splitBySection / mergeSections", () => {
  it("keeps one untitled group when there are no sections", () => {
    assert.deepEqual(splitBySection("ingredients", ingredients), [
      { title: null, items: ingredients },
    ]);
    assert.deepEqual(splitBySection("steps", steps, []), [{ title: null, items: steps }]);
  });

  it("cuts both kinds independently and ignores the other kind", () => {
    const sections: RecipeSection[] = [
      { kind: "ingredients", at: 0, title: "Wet ingredients" },
      { kind: "ingredients", at: 2, title: "Dry ingredients" },
      { kind: "steps", at: 1, title: "Icing" },
    ];
    assert.deepEqual(splitBySection("ingredients", ingredients, sections), [
      { title: "Wet ingredients", items: ["flour", "sugar"] },
      { title: "Dry ingredients", items: ["butter", "milk"] },
    ]);
    assert.deepEqual(splitBySection("steps", steps, sections), [
      { title: null, items: ["Mix."] },
      { title: "Icing", items: ["Bake.", "Cool.", "Ice."] },
    ]);
  });

  it("keeps a leading untitled group and drops headings past the end", () => {
    assert.deepEqual(
      splitBySection("ingredients", ingredients, [
        { kind: "ingredients", at: 1, title: "Wet ingredients" },
        { kind: "ingredients", at: 99, title: "Later" },
      ]),
      [
        { title: null, items: ["flour"] },
        { title: "Wet ingredients", items: ["sugar", "butter", "milk"] },
      ]
    );
  });

  it("round-trips split → merge for both kinds", () => {
    const ingredientSections: RecipeSection[] = [
      { kind: "ingredients", at: 0, title: "Wet ingredients" },
      { kind: "ingredients", at: 2, title: "Dry Ingredients" },
    ];
    const mergedIngredients = mergeSections(
      "ingredients",
      splitBySection("ingredients", ingredients, ingredientSections)
    );
    assert.deepEqual(mergedIngredients.items, ingredients);
    assert.deepEqual(mergedIngredients.sections, ingredientSections);

    const stepSections: RecipeSection[] = [
      { kind: "steps", at: 0, title: "For the cake" },
      { kind: "steps", at: 2, title: "For the icing" },
    ];
    const mergedSteps = mergeSections("steps", splitBySection("steps", steps, stepSections));
    assert.deepEqual(mergedSteps.items, steps);
    assert.deepEqual(mergedSteps.sections, stepSections);
  });

  it("drops empty groups and untitled single headings on merge", () => {
    const merged = mergeSections("steps", [
      { title: "Empty", items: [] },
      { title: "Icing", items: ["Beat."] },
    ]);
    assert.deepEqual(merged.items, ["Beat."]);
    assert.deepEqual(merged.sections, [{ kind: "steps", at: 0, title: "Icing" }]);

    const single = mergeSections("ingredients", [{ title: "  ", items: ["salt"] }]);
    assert.deepEqual(single.sections, []);
  });
});

describe("normaliseSections", () => {
  it("sorts, trims, drops past-the-end headings and merges duplicate positions keeping the first", () => {
    const normalised = normaliseSections(
      [
        { kind: "steps", at: 2, title: "  Icing  " },
        { kind: "ingredients", at: 4, title: "Past end" },
        { kind: "ingredients", at: 2, title: " Dry " },
        { kind: "ingredients", at: 2, title: "Duplicate" },
        { kind: "ingredients", at: 0, title: "Wet" },
        { kind: "bogus", at: 0, title: "Nope" },
        { kind: "ingredients", at: -1, title: "Negative" },
        { kind: "ingredients", at: 0, title: 42 },
        null,
        "x",
      ],
      ingredients.length,
      steps.length
    );
    assert.deepEqual(normalised, [
      { kind: "ingredients", at: 0, title: "Wet" },
      { kind: "ingredients", at: 2, title: "Dry" },
      { kind: "steps", at: 2, title: "Icing" },
    ]);
  });

  it("drops headings on the end boundary", () => {
    assert.deepEqual(normaliseSections([{ kind: "steps", at: 4, title: "End" }], 4, 4), []);
  });

  it("keeps valid method starts and drops invalid or ingredient starts", () => {
    assert.deepEqual(
      normaliseSections(
        [
          { kind: "steps", at: 0, title: "One", start: 9 },
          { kind: "steps", at: 1, title: "Bad", start: 0 },
          { kind: "steps", at: 2, title: "Float", start: 2.5 },
          { kind: "ingredients", at: 0, title: "Base", start: 5 },
        ],
        4,
        4
      ),
      [
        { kind: "ingredients", at: 0, title: "Base" },
        { kind: "steps", at: 0, title: "One", start: 9 },
        { kind: "steps", at: 1, title: "Bad" },
        { kind: "steps", at: 2, title: "Float" },
      ]
    );
  });
});

describe("title rule", () => {
  it("allows one untitled or titled section", () => {
    assert.equal(validateSections([], 4, 4), null);
    assert.equal(validateSections([{ kind: "ingredients", at: 0, title: "Cake" }], 4, 4), null);
    assert.equal(validateSections([{ kind: "ingredients", at: 0, title: "" }], 4, 4), null);
  });

  it("requires every title when a kind has more than one section, including a leading untitled group", () => {
    const ingredientError = validateSections([{ kind: "ingredients", at: 2, title: "Dry" }], 4, 4);
    assert.equal(
      ingredientError?.message,
      "Give each ingredient section a title when there is more than one."
    );
    assert.equal(ingredientError?.kind, "ingredients");
    assert.equal(ingredientError?.index, 0);

    const stepError = validateSections(
      [
        { kind: "steps", at: 0, title: "Cake" },
        { kind: "steps", at: 2, title: " " },
      ],
      4,
      4
    );
    assert.equal(
      stepError?.message,
      "Give each method section a title when there is more than one."
    );
    assert.equal(stepError?.kind, "steps");
    assert.equal(stepError?.index, 1);

    assert.equal(
      validateSections(
        [
          { kind: "ingredients", at: 0, title: "Wet" },
          { kind: "ingredients", at: 2, title: "Dry" },
        ],
        4,
        4
      ),
      null
    );
  });
});

describe("repairSections", () => {
  it("fills missing titles with position placeholders instead of dropping data", () => {
    const repaired = repairSections(
      [
        { kind: "ingredients", at: 2, title: "Dry" },
        { kind: "ingredients", at: 3, title: "" },
        { kind: "steps", at: 0, title: "Cake" },
        { kind: "steps", at: 2, title: "  " },
      ],
      4,
      4
    );
    assert.deepEqual(repaired, [
      { kind: "ingredients", at: 0, title: "Section 1" },
      { kind: "ingredients", at: 2, title: "Dry" },
      { kind: "ingredients", at: 3, title: "Section 3" },
      { kind: "steps", at: 0, title: "Cake" },
      { kind: "steps", at: 2, title: "Section 2" },
    ]);
  });

  it("normalises odd input without throwing", () => {
    assert.deepEqual(repairSections("nope", 2, 2), []);
    assert.deepEqual(repairSections([null, { kind: "ingredients", at: 99, title: "x" }], 2, 2), []);
  });

  it("keeps method starts when repairing missing titles", () => {
    assert.deepEqual(
      repairSections(
        [
          { kind: "steps", at: 0, title: " ", start: 9 },
          { kind: "steps", at: 1, title: "Icing", start: 1 },
        ],
        2,
        2
      ),
      [
        { kind: "steps", at: 0, title: "Section 1", start: 9 },
        { kind: "steps", at: 1, title: "Icing", start: 1 },
      ]
    );
  });
});

describe("group operations", () => {
  const groups = [
    { title: "Wet", items: ["water", "oil"] },
    { title: "Dry", items: ["flour", "salt"] },
  ];

  it("adds an empty section or splits a group at an item position", () => {
    assert.deepEqual(addSection(groups), [
      { title: "Wet", items: ["water", "oil"] },
      { title: "Dry", items: ["flour", "salt"] },
      { title: null, items: [] },
    ]);
    assert.deepEqual(addSection(groups, { groupIndex: 1, itemIndex: 1 }), [
      { title: "Wet", items: ["water", "oil"] },
      { title: "Dry", items: ["flour"] },
      { title: null, items: ["salt"] },
    ]);
  });

  it("removes a section by moving its items to the previous or next section", () => {
    assert.deepEqual(removeSection(groups, 1), [
      { title: "Wet", items: ["water", "oil", "flour", "salt"] },
    ]);
    assert.deepEqual(removeSection(groups, 0), [
      { title: "Dry", items: ["water", "oil", "flour", "salt"] },
    ]);
    assert.deepEqual(removeSection([{ title: "Only", items: ["x"] }], 0), [
      { title: null, items: ["x"] },
    ]);
  });

  it("renames and reorders whole sections", () => {
    assert.deepEqual(renameSection(groups, 1, "Dry mix")[1], {
      title: "Dry mix",
      items: ["flour", "salt"],
    });
    assert.deepEqual(moveSection(groups, 1, -1), [groups[1], groups[0]]);
    assert.deepEqual(moveSection(groups, 0, -1), groups);
  });

  it("removes a row without dropping a neighbouring section heading", () => {
    const single = [
      { title: "Dry", items: ["flour"] },
      { title: "Wet", items: ["milk", "oil"] },
    ];
    assert.deepEqual(removeItem(single, 0, 0), [{ title: "Wet", items: ["milk", "oil"] }]);
    const firstRow = [
      { title: "Wet", items: ["water", "oil"] },
      { title: "Dry", items: ["flour", "salt"] },
    ];
    assert.deepEqual(removeItem(firstRow, 0, 0), [
      { title: "Wet", items: ["oil"] },
      { title: "Dry", items: ["flour", "salt"] },
    ]);
    assert.deepEqual(removeItem(firstRow, 1, 1)[1], { title: "Dry", items: ["flour"] });
  });

  it("finds the heading that applies to each row", () => {
    const sections: RecipeSection[] = [
      { kind: "ingredients", at: 0, title: "Wet" },
      { kind: "ingredients", at: 2, title: "Dry" },
      { kind: "steps", at: 1, title: "Bake" },
    ];
    assert.equal(sectionTitleAt(sections, "ingredients", 0), "Wet");
    assert.equal(sectionTitleAt(sections, "ingredients", 1), "Wet");
    assert.equal(sectionTitleAt(sections, "ingredients", 3), "Dry");
    assert.equal(sectionTitleAt(sections, "steps", 0), null);
    assert.equal(sectionTitleAt(sections, "steps", 1), "Bake");
  });

  it("moves items across a section boundary and to another section", () => {
    const up = moveItem(groups, 1, 0, -1);
    assert.deepEqual(up, [
      { title: "Wet", items: ["water", "oil", "flour"] },
      { title: "Dry", items: ["salt"] },
    ]);
    const down = moveItem(groups, 0, 1, 1);
    assert.deepEqual(down, [
      { title: "Wet", items: ["water"] },
      { title: "Dry", items: ["oil", "flour", "salt"] },
    ]);
    const within = moveItem(groups, 0, 0, 1);
    assert.deepEqual(within[0], { title: "Wet", items: ["oil", "water"] });
    const moved = moveItemToSection(groups, 0, 0, 1);
    assert.deepEqual(moved, [
      { title: "Wet", items: ["oil"] },
      { title: "Dry", items: ["flour", "salt", "water"] },
    ]);
  });
});

describe("withStepGroupStarts", () => {
  it("uses declared starts and continues unnumbered sections", () => {
    assert.deepEqual(
      withStepGroupStarts([
        { title: "One", items: ["a", "b"], start: 1 },
        { title: "Two", items: ["c"], start: 1 },
        { title: "Three", items: ["d", "e"] },
        { title: "Four", items: ["f"], start: 12 },
      ]).map((group) => group.start),
      [1, 1, 2, 12]
    );
  });
});
