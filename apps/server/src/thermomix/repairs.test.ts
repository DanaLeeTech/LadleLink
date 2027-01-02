import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Ingredient, ThermomixModel, ThermomixStepSetting } from "@ladlelink/types";
import { defaultThermomixAccessories, thermomixSourceStepIndexes } from "@ladlelink/types";
import {
  applyDeterministicRepairs,
  findSameBowlSetAsideRepair,
  repairDoughFermentationOutside,
  repairSameBowlSetAside,
  rewriteTargetWithoutChoppedIngredients,
  splitDeferredAromaticPrepSteps,
  stripSetAsideWording,
  toManualDoughProof,
  tidyStartPrepText,
  restoreManualPrepSteps,
  isCleanRewrittenTargetText,
  splitActionAndRestSteps,
  auditPhysicalPlausibility,
  detectNonThermomixText,
  modelBowlStates,
  repairAccessories,
  repairOccupiedBowlDryPrep,
  repairProofingSteps,
  repairThermomixNativeText,
  trimMachineCuttingFromManualSteps,
} from "./repairs.js";

interface TestRecipe {
  title: string;
  servings: number;
  ingredients: Ingredient[];
  steps: string[];
}

function ing(quantity: number, unit: string, name: string): Ingredient {
  return { quantity, unit, name };
}

function step(
  index: number,
  text: string,
  overrides: Partial<ThermomixStepSetting> = {}
): ThermomixStepSetting {
  return {
    stepIndex: index,
    text,
    techniqueId: "simmer",
    ingredientRefs: [],
    flags: [],
    ...overrides,
  };
}

const soupRecipe: TestRecipe = {
  title: "Broccoli cheese soup",
  servings: 6,
  ingredients: [
    ing(3, "tbsp", "butter"),
    ing(2, "", "onions"),
    ing(1.5, "l", "water"),
    ing(2, "lb", "broccoli"),
    ing(100, "g", "cheddar cheese"),
    ing(0, "garnish", "chives"),
  ],
  steps: [
    "Sauté the onion in butter.",
    "Add water and simmer 20 minutes.",
    "Chop the reserved broccoli florets into small pieces.",
    "Add half the broccoli, cook 5 minutes and blend smooth.",
    "Add remaining broccoli and cheese until melted.",
    "Serve with chives.",
  ],
};

const soupSteps: ThermomixStepSetting[] = [
  step(0, "Sauté 2 onions in butter for 5 min.", {
    techniqueId: "saute",
    timeSec: 300,
    temperature: 120,
    speed: "1",
    reverse: true,
    ingredientRefs: [0, 1],
  }),
  step(1, "Add 1.5 L water and simmer 20 min.", {
    techniqueId: "simmer",
    timeSec: 1200,
    temperature: 100,
    speed: "1",
    reverse: true,
    ingredientRefs: [2],
  }),
  step(2, "Chop the reserved broccoli florets into small pieces.", {
    techniqueId: "chop_coarse",
    timeSec: 5,
    speed: "5",
    ingredientRefs: [3],
  }),
  step(3, "Add half the chopped broccoli and cook 5 min.", {
    techniqueId: "simmer",
    timeSec: 300,
    temperature: 100,
    speed: "1",
    reverse: true,
    ingredientRefs: [3],
  }),
  step(4, "Add 100 g grated cheddar cheese and stir until melted.", {
    techniqueId: "mix_combine",
    timeSec: 20,
    speed: "3",
    ingredientRefs: [4],
  }),
  step(5, "Serve with chives.", {
    techniqueId: "manual_offmachine",
    ingredientRefs: [5],
  }),
];

describe("Item 1 bowl-state model and repair", () => {
  it("moves occupied-bowl broccoli prep to the start with set-aside link and intact structure", () => {
    const before = modelBowlStates(soupRecipe, soupSteps);
    assert.equal(before[2]!.stateBefore, "occupied");
    assert.equal(before[2]!.violation, true);
    const { steps } = repairOccupiedBowlDryPrep(soupRecipe, soupSteps);
    const after = modelBowlStates(soupRecipe, steps);
    assert.equal(
      after.some((info) => info.violation),
      false
    );
    assert.equal(steps.length, soupSteps.length);
    assert.equal(steps[0]!.reordered, true);
    assert.match(steps[0]!.text ?? "", /set aside/i);
    assert.deepEqual(steps[0]!.sourceStepIndexes, [2]);
    const sources = steps.flatMap((item) => thermomixSourceStepIndexes(item)).sort((a, b) => a - b);
    assert.deepEqual(sources, [0, 1, 2, 3, 4, 5]);
    assert.deepEqual(
      steps.map((item) => item.stepIndex),
      steps.map((_, index) => index)
    );
    // The later step still references the set-aside broccoli and links by shared token.
    const later = steps.find((item) => /chopped broccoli/i.test(item.text ?? ""));
    assert.ok(later);
    assert.match(steps[0]!.text ?? "", /broccoli/i);
  });

  const cases: Array<{
    name: string;
    recipe: TestRecipe;
    steps: ThermomixStepSetting[];
    violation: boolean;
  }> = [
    {
      name: "nuts for a topping",
      recipe: {
        title: "Carrot cake",
        servings: 8,
        ingredients: [ing(200, "g", "flour"), ing(2, "", "eggs"), ing(80, "g", "walnuts")],
        steps: ["Mix flour and eggs.", "Bake the cake.", "Chop the walnuts for the topping."],
      },
      steps: [
        step(0, "Mix 200 g flour and 2 eggs.", {
          techniqueId: "mix_batter",
          timeSec: 20,
          speed: "3",
          ingredientRefs: [0, 1],
        }),
        step(1, "Bake 30 min at 180°C.", { techniqueId: "manual_offmachine" }),
        step(2, "Chop 80 g walnuts for the topping.", {
          techniqueId: "chop_coarse",
          timeSec: 5,
          speed: "5",
          ingredientRefs: [2],
        }),
      ],
      violation: true,
    },
    {
      name: "cheese grated to finish",
      recipe: {
        title: "Pasta",
        servings: 4,
        ingredients: [ing(300, "g", "pasta"), ing(1, "l", "water"), ing(80, "g", "parmesan")],
        steps: ["Cook pasta in water.", "Grate the parmesan to finish."],
      },
      steps: [
        step(0, "Cook 300 g pasta in water.", {
          techniqueId: "simmer",
          timeSec: 600,
          temperature: 100,
          speed: "1",
          ingredientRefs: [0, 1],
        }),
        step(1, "Grate 80 g parmesan to finish.", {
          techniqueId: "grate",
          timeSec: 10,
          speed: "9",
          ingredientRefs: [2],
        }),
      ],
      violation: true,
    },
    {
      name: "fresh herbs garnish",
      recipe: {
        title: "Curry",
        servings: 4,
        ingredients: [
          ing(400, "g", "chickpeas"),
          ing(400, "ml", "coconut milk"),
          ing(10, "g", "coriander"),
        ],
        steps: ["Simmer chickpeas and coconut milk.", "Chop the coriander for garnish."],
      },
      steps: [
        step(0, "Simmer chickpeas and coconut milk 15 min.", {
          techniqueId: "simmer",
          timeSec: 900,
          temperature: 100,
          speed: "1",
          ingredientRefs: [0, 1],
        }),
        step(1, "Chop the coriander for garnish.", {
          techniqueId: "chop_fine",
          timeSec: 5,
          speed: "7",
          ingredientRefs: [2],
        }),
      ],
      violation: true,
    },
    {
      name: "breadcrumbs",
      recipe: {
        title: "Crumbed fish",
        servings: 4,
        ingredients: [
          ing(500, "g", "fish"),
          ing(2, "", "bread slices"),
          ing(100, "g", "flour"),
          ing(150, "ml", "water"),
        ],
        steps: [
          "Whisk flour and water into batter.",
          "Blitz bread into breadcrumbs.",
          "Coat fish.",
        ],
      },
      steps: [
        step(0, "Whisk 100 g flour and 150 ml water into a batter.", {
          techniqueId: "mix_batter",
          timeSec: 20,
          speed: "3",
          ingredientRefs: [2, 3],
        }),
        step(1, "Mill 2 bread slices into breadcrumbs.", {
          techniqueId: "mill_grind",
          timeSec: 20,
          speed: "10",
          ingredientRefs: [1],
        }),
      ],
      violation: true,
    },
    {
      name: "second vegetable added later",
      recipe: {
        title: "Vegetable bake",
        servings: 4,
        ingredients: [ing(400, "g", "potatoes"), ing(500, "ml", "stock"), ing(200, "g", "carrots")],
        steps: ["Simmer potatoes in stock.", "Chop carrots.", "Add carrots."],
      },
      steps: [
        step(0, "Simmer 400 g potatoes in stock.", {
          techniqueId: "simmer",
          timeSec: 900,
          temperature: 100,
          speed: "1",
          ingredientRefs: [0, 1],
        }),
        step(1, "Chop 200 g carrots.", {
          techniqueId: "chop_coarse",
          timeSec: 5,
          speed: "5",
          ingredientRefs: [2],
        }),
        step(2, "Add chopped carrots.", {
          techniqueId: "simmer",
          timeSec: 300,
          temperature: 100,
          speed: "1",
          ingredientRefs: [2],
        }),
      ],
      violation: true,
    },
  ];
  for (const item of cases) {
    it(`flags and repairs ${item.name}`, () => {
      const before = modelBowlStates(item.recipe, item.steps);
      assert.equal(
        before.some((info) => info.violation),
        item.violation
      );
      if (!item.violation) return;
      const { steps } = repairOccupiedBowlDryPrep(item.recipe, item.steps);
      assert.equal(
        modelBowlStates(item.recipe, steps).some((info) => info.violation),
        false
      );
      assert.equal(steps[0]!.reordered, true);
      assert.equal(steps.length, item.steps.length);
    });
  }

  const negativeCases: Array<{ name: string; recipe: TestRecipe; steps: ThermomixStepSetting[] }> =
    [
      {
        name: "blending the soup itself",
        recipe: {
          title: "Soup",
          servings: 4,
          ingredients: [ing(500, "g", "pumpkin"), ing(500, "ml", "stock")],
          steps: ["Simmer.", "Blend until smooth."],
        },
        steps: [
          step(0, "Simmer pumpkin and stock 15 min.", {
            techniqueId: "simmer",
            timeSec: 900,
            temperature: 100,
            speed: "1",
            ingredientRefs: [0, 1],
          }),
          step(1, "Blend until smooth.", {
            techniqueId: "blend_smooth",
            timeSec: 30,
            speed: "8",
            mode: "blend",
            ingredientRefs: [0, 1],
          }),
        ],
      },
      {
        name: "emulsifying mayonnaise",
        recipe: {
          title: "Mayonnaise",
          servings: 4,
          ingredients: [ing(1, "", "egg yolk"), ing(200, "ml", "olive oil")],
          steps: ["Whisk yolk.", "Emulsify with oil."],
        },
        steps: [
          step(0, "Whisk the egg yolk.", {
            techniqueId: "mix_combine",
            timeSec: 10,
            speed: "3",
            ingredientRefs: [0],
          }),
          step(1, "Slowly add 200 ml olive oil while blending.", {
            techniqueId: "emulsify",
            timeSec: 60,
            speed: "4",
            ingredientRefs: [1],
          }),
        ],
      },
      {
        name: "kneading dough already in the bowl",
        recipe: {
          title: "Bread",
          servings: 8,
          ingredients: [ing(500, "g", "flour"), ing(300, "ml", "water"), ing(7, "g", "yeast")],
          steps: ["Mix dough.", "Knead dough."],
        },
        steps: [
          step(0, "Mix 500 g flour, water and yeast.", {
            techniqueId: "mix_combine",
            timeSec: 20,
            speed: "3",
            ingredientRefs: [0, 1, 2],
          }),
          step(1, "Knead the dough until smooth.", {
            techniqueId: "knead_dough",
            timeSec: 120,
            speed: "dough",
            mode: "dough",
            ingredientRefs: [0, 1],
          }),
        ],
      },
      {
        name: "chopping a salsa together",
        recipe: {
          title: "Salsa",
          servings: 4,
          ingredients: [ing(3, "", "tomatoes"), ing(1, "", "red onion"), ing(10, "g", "coriander")],
          steps: ["Pulse all salsa ingredients together until finely chopped."],
        },
        steps: [
          step(0, "Pulse tomatoes, red onion and coriander together until finely chopped.", {
            techniqueId: "chop_fine",
            timeSec: 5,
            speed: "7",
            ingredientRefs: [0, 1, 2],
          }),
        ],
      },
      {
        name: "pesto blitz together",
        recipe: {
          title: "Pesto",
          servings: 4,
          ingredients: [
            ing(60, "g", "basil"),
            ing(40, "g", "pine nuts"),
            ing(1, "", "garlic clove"),
          ],
          steps: ["Blitz the pesto ingredients until finely chopped."],
        },
        steps: [
          step(0, "Blitz the basil, pine nuts and garlic until finely chopped.", {
            techniqueId: "chop_fine",
            timeSec: 10,
            speed: "7",
            ingredientRefs: [0, 1, 2],
          }),
        ],
      },
      {
        name: "dry prep at the start while empty",
        recipe: soupRecipe,
        steps: [
          step(0, "Chop 2 lb broccoli and set aside.", {
            techniqueId: "chop_coarse",
            timeSec: 5,
            speed: "5",
            reordered: true,
            ingredientRefs: [3],
          }),
          ...soupSteps.slice(0, 2),
        ],
      },
      {
        name: "prep straight after emptying the bowl",
        recipe: {
          title: "Stuffed veg",
          servings: 4,
          ingredients: [ing(300, "g", "rice"), ing(1, "l", "water"), ing(80, "g", "nuts")],
          steps: [
            "Cook rice.",
            "Empty the bowl into a serving bowl.",
            "Chop nuts for the topping.",
          ],
        },
        steps: [
          step(0, "Cook 300 g rice in water.", {
            techniqueId: "cook_rice_basket",
            timeSec: 900,
            temperature: 100,
            speed: "4",
            ingredientRefs: [0, 1],
          }),
          step(1, "Empty the bowl into a serving bowl.", { techniqueId: "manual_offmachine" }),
          step(2, "Chop 80 g nuts for the topping.", {
            techniqueId: "chop_coarse",
            timeSec: 5,
            speed: "5",
            ingredientRefs: [2],
          }),
        ],
      },
    ];
  for (const item of negativeCases) {
    it(`does not flag legitimate in-bowl action: ${item.name}`, () => {
      const info = modelBowlStates(item.recipe, item.steps);
      assert.equal(
        info.some((entry) => entry.violation),
        false
      );
    });
  }

  it("inserts a clean-bowl step when the prep ingredient depends on an earlier cooked output", () => {
    const recipe: TestRecipe = {
      title: "Roast almond tart",
      servings: 8,
      ingredients: [ing(150, "g", "flour"), ing(100, "g", "butter"), ing(100, "g", "almonds")],
      steps: ["Mix pastry.", "Roast the almonds.", "Grind the roasted almonds.", "Add topping."],
    };
    const steps: ThermomixStepSetting[] = [
      step(0, "Mix pastry.", {
        techniqueId: "mix_combine",
        timeSec: 20,
        speed: "3",
        ingredientRefs: [0, 1],
      }),
      step(1, "Roast 100 g almonds.", { techniqueId: "manual_offmachine", ingredientRefs: [2] }),
      step(2, "Grind the roasted almonds.", {
        techniqueId: "mill_grind",
        timeSec: 20,
        speed: "10",
        ingredientRefs: [2],
      }),
      step(3, "Add ground almonds to the topping.", {
        techniqueId: "mix_combine",
        timeSec: 20,
        speed: "3",
        ingredientRefs: [2],
      }),
    ];
    const { steps: repaired } = repairOccupiedBowlDryPrep(recipe, steps);
    assert.match(repaired[2]!.text ?? "", /empty the bowl/i);
    assert.match(repaired[2]!.cleaningNote ?? "", /rinse/i);
    assert.equal(repaired.length, 4);
    assert.equal(repaired[2]!.sourceStepIndexes?.[0] ?? 2, 2);
  });

  it("moves an occupied-bowl dry prep sub-step into the prep step without losing it", () => {
    const recipe: TestRecipe = {
      title: "Soup with floret prep",
      servings: 4,
      ingredients: [ing(500, "ml", "stock"), ing(300, "g", "broccoli")],
      steps: ["Chop the broccoli and set aside.", "Simmer stock.", "Add broccoli."],
    };
    const steps = [
      step(0, "Chop the broccoli and set aside.", {
        techniqueId: "chop_coarse",
        timeSec: 5,
        speed: "5",
        reordered: true,
        ingredientRefs: [1],
      }),
      step(1, "Simmer stock 20 min.", {
        techniqueId: "simmer",
        timeSec: 1200,
        temperature: 100,
        speed: "1",
        ingredientRefs: [0],
        subSteps: [
          {
            techniqueId: "chop_fine",
            timeSec: 5,
            speed: "7",
            text: "Chop the reserved broccoli florets while the soup simmers.",
            flags: [],
          },
        ],
      }),
    ];
    const result = applyDeterministicRepairs("TM7", recipe, steps);
    const prepared = result.steps[0]!;
    const simmer = result.steps[1]!;
    assert.equal(simmer.subSteps?.some((sub: any) => /chop/i.test(sub.text ?? "")) ?? false, false);
    assert.match(prepared.text ?? "", /broccoli/i);
    assert.equal(result.steps.length, 2);
  });

  it("keeps step numbering, sub-steps and source indexes when moving a prep step with a sub-step", () => {
    const recipe: TestRecipe = {
      title: "Topped soup",
      servings: 4,
      ingredients: [ing(500, "ml", "stock"), ing(50, "g", "pumpkin seeds")],
      steps: ["Simmer stock.", "Chop pumpkin seeds for topping."],
    };
    const steps: ThermomixStepSetting[] = [
      step(0, "Simmer stock 10 min.", {
        techniqueId: "simmer",
        timeSec: 600,
        temperature: 100,
        speed: "1",
        ingredientRefs: [0],
      }),
      step(1, "Chop pumpkin seeds.", {
        techniqueId: "chop_coarse",
        timeSec: 5,
        speed: "5",
        ingredientRefs: [1],
        subSteps: [{ techniqueId: "chop_fine", timeSec: 2, speed: "7", flags: [] }],
      }),
    ];
    const { steps: repaired } = repairOccupiedBowlDryPrep(recipe, steps);
    assert.equal(repaired[0]!.subSteps?.length, 1);
    assert.equal(repaired[1]!.sourceStepIndexes?.[0] ?? 1, 0);
    assert.deepEqual(
      repaired.map((item) => item.stepIndex),
      [0, 1]
    );
  });
});

describe("Item 7 Thermomix-native step text", () => {
  it("detects and rewrites stovetop wording, range times and hot-blend wording", () => {
    const recipe: TestRecipe = {
      title: "Broccoli cheese soup",
      servings: 4,
      ingredients: [ing(300, "g", "broccoli"), ing(500, "ml", "water"), ing(40, "g", "butter")],
      steps: ["Melt butter.", "Cook broccoli and blend."],
    };
    const steps: ThermomixStepSetting[] = [
      step(0, "Melt the butter in a large Dutch oven or soup pot over medium-low heat.", {
        techniqueId: "saute",
        timeSec: 540,
        temperature: 120,
        speed: "1",
        reverse: true,
        ingredientRefs: [0],
      }),
      step(
        1,
        "Add the broccoli to the pot, stir, cover, and cook for 3-5 minutes until bright green. Remove from heat. Blend the cooked mixture in batches until completely smooth, transferring each batch to a heat-proof vessel temporarily, then return the purée to the pot.",
        {
          techniqueId: "simmer",
          timeSec: 300,
          temperature: 100,
          speed: "1",
          reverse: true,
          ingredientRefs: [3],
          subSteps: [
            {
              techniqueId: "blend_smooth",
              timeSec: 30,
              speed: "8",
              mode: "blend",
              text: "Blend until completely smooth.",
              flags: [],
            },
          ],
        }
      ),
    ];
    const issues = detectNonThermomixText(recipe, "TM7", steps);
    assert.ok(issues.some((issue) => issue.code === "equipment_wording"));
    assert.ok(issues.some((issue) => issue.code === "time_mismatch"));
    const { steps: repaired } = repairThermomixNativeText(recipe, "TM7", steps);
    const first = repaired[0]!.text ?? "";
    assert.doesNotMatch(first, /\b(?:pot|pan|saucepan|stovetop|hob)\b/i);
    assert.match(first, /bowl/i);
    const text = repaired[1]!.text ?? "";
    assert.doesNotMatch(text, /\b(?:pot|pan|saucepan|stovetop|hob)\b/i);
    assert.doesNotMatch(text, /\b(?:blender|in batches|vessel|remove from heat)\b/i);
    assert.match(text, /bowl/i);
    assert.match(text, /5 min/);
    assert.doesNotMatch(text, /3-5/);
    const blend = repaired[1]!.subSteps![0]!;
    assert.match(blend.text ?? "", /gradually/i);
    assert.match(blend.text ?? "", /measuring cup/i);
    assert.equal(detectNonThermomixText(recipe, "TM7", repaired).length, 0);
  });

  it("keeps legitimate oven, separate frying pan and serving bowl wording", () => {
    const recipe: TestRecipe = {
      title: "Dinner",
      servings: 4,
      ingredients: [ing(500, "g", "potatoes"), ing(1, "tsp", "cumin"), ing(400, "g", "fish")],
      steps: [
        "Bake the potatoes in the oven.",
        "Fry cumin in a separate small frying pan.",
        "Serve in a serving bowl.",
      ],
    };
    const steps: ThermomixStepSetting[] = [
      step(0, "Bake the potatoes in the oven for 25 minutes.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [0],
      }),
      step(1, "Temper cumin seeds in a separate frying pan for 30 sec.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [1],
      }),
      step(2, "Serve in a serving bowl.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [2],
      }),
    ];
    assert.equal(detectNonThermomixText(recipe, "TM7", steps).length, 0);
    assert.deepEqual(
      repairThermomixNativeText(recipe, "TM7", steps).steps.map((item) => item.text),
      steps.map((item) => item.text)
    );
  });

  it("adds Thermomix batch wording only when the bowl capacity truly requires it", () => {
    const bigRecipe: TestRecipe = {
      title: "Big soup",
      servings: 12,
      ingredients: [ing(2, "kg", "pumpkin"), ing(3, "l", "stock")],
      steps: ["Simmer everything.", "Blend in batches."],
    };
    const steps: ThermomixStepSetting[] = [
      step(0, "Simmer in the pot for 20 minutes.", {
        techniqueId: "simmer",
        timeSec: 1200,
        temperature: 100,
        speed: "1",
        ingredientRefs: [0, 1],
      }),
      step(1, "Blend in batches with a stick blender until smooth.", {
        techniqueId: "blend_smooth",
        timeSec: 30,
        speed: "8",
        mode: "blend",
        ingredientRefs: [0, 1],
      }),
    ];
    const { steps: repaired } = repairThermomixNativeText(bigRecipe, "TM7", steps);
    assert.doesNotMatch(repaired[1]!.text ?? "", /stick blender/i);
    assert.match(repaired[1]!.text ?? "", /bowl|batch/i);
  });

  it("does not touch temperatures or times when checking mismatch codes", () => {
    const recipe: TestRecipe = {
      title: "Tea",
      servings: 2,
      ingredients: [ing(500, "ml", "water")],
      steps: ["Heat water to 80°C for 3 min."],
    };
    const steps = [
      step(0, "Heat 500 ml water to 80°C for 3 min.", {
        techniqueId: "warm_milk",
        timeSec: 180,
        temperature: 80,
        speed: "2",
        ingredientRefs: [0],
      }),
    ];
    assert.equal(detectNonThermomixText(recipe, "TM7", steps).length, 0);
  });
});

describe("Item 8 addition proofing and fermentation", () => {
  const doughRecipe: TestRecipe = {
    title: "Bread dough",
    servings: 8,
    ingredients: [ing(500, "g", "flour"), ing(300, "ml", "water"), ing(7, "g", "yeast")],
    steps: ["Knead dough.", "Cover and let rise until doubled, about 1 hour.", "Bake."],
  };
  it("moves dough proving outside the Thermomix instead of Fermentation mode on TM6/TM7", () => {
    const steps = [
      step(
        0,
        "Cover the bowl and let the dough rise in a warm place until doubled, about 1 hour.",
        { techniqueId: "manual_offmachine", ingredientRefs: [0, 1, 2] }
      ),
    ];
    for (const model of ["TM6", "TM7"] as const) {
      const [repaired] = repairProofingSteps(doughRecipe, model, steps);
      assert.equal(repaired!.techniqueId, "manual_offmachine");
      assert.equal(repaired!.mode, undefined);
      assert.equal(repaired!.temperature, undefined);
      assert.equal(repaired!.timeSec, undefined);
      assert.equal(
        repaired!.text,
        "Transfer the dough to a lightly oiled bowl, cover and leave in a warm spot until doubled, about 1 hour."
      );
    }
  });
  it("moves dough proving outside the Thermomix on TM31/TM5 too, with no warm 37 °C bowl rest", () => {
    const longRise = [
      step(0, "Let the dough rise for 3 hours.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [0, 1, 2],
      }),
    ];
    for (const model of ["TM31", "TM5"] as const) {
      const out = repairProofingSteps(doughRecipe, model, longRise)[0]!;
      assert.equal(out.techniqueId, "manual_offmachine");
      assert.equal(out.subSteps, undefined);
      assert.doesNotMatch(`${out.text ?? ""} ${out.note ?? ""}`, /37 °C|closed bowl/);
      assert.match(out.text ?? "", /warm spot.*about 3 hours/);
    }
  });
  it("transfers oversized dough to a large greased bowl with no machine settings", () => {
    const huge: TestRecipe = {
      ...doughRecipe,
      ingredients: [ing(3, "kg", "flour"), ing(2, "l", "water"), ing(20, "g", "yeast")],
    };
    const steps = [
      step(0, "Let the dough rise until doubled.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [0, 1, 2],
      }),
    ];
    const [repaired] = repairProofingSteps(huge, "TM7", steps);
    assert.equal(repaired!.techniqueId, "manual_offmachine");
    assert.match(repaired!.text ?? "", /large greased bowl/i);
    assert.equal(repaired!.timeSec, undefined);
  });
  it("leaves stretch-and-fold by hand without the dough blade", () => {
    const steps = [
      step(0, "Give the dough a stretch and fold, then rest 30 min.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [0, 1, 2],
      }),
    ];
    const result = repairAccessories(doughRecipe, "TM6", steps, defaultThermomixAccessories("TM6"));
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
  });
  it("turns stretch-and-fold into dough-blade reverse bursts when enabled", () => {
    const steps = [
      step(0, "Give the dough a stretch and fold, then rest 30 min.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [0, 1, 2],
      }),
    ];
    const owned = { ...defaultThermomixAccessories("TM6"), dough_blade: true };
    const result = repairAccessories(doughRecipe, "TM6", steps, owned);
    assert.equal(result.steps[0]!.techniqueId, "fold_reverse");
    assert.equal(result.steps[0]!.accessory, "dough_blade");
    assert.equal(result.steps[0]!.reverse, true);
  });
  it("uses a yoghurt-safe fermentation temperature below 45 °C", () => {
    const yoghurt: TestRecipe = {
      title: "Yogurt",
      servings: 4,
      ingredients: [ing(1, "l", "milk"), ing(100, "g", "yoghurt")],
      steps: ["Heat milk.", "Whisk yoghurt in.", "Ferment the yoghurt for 8 hours."],
    };
    const steps = [
      step(0, "Ferment the yoghurt for 8 hours.", {
        techniqueId: "ferment",
        ingredientRefs: [0, 1],
      }),
    ];
    const [repaired] = repairProofingSteps(yoghurt, "TM6", steps);
    assert.equal(repaired!.mode, "fermentation");
    assert.ok(typeof repaired!.temperature === "number" && repaired!.temperature <= 45);
  });
});

describe("Item 10 accessories and fallbacks", () => {
  const recipe: TestRecipe = {
    title: "Whipped cream and steamed fish",
    servings: 4,
    ingredients: [
      ing(300, "ml", "cream"),
      ing(400, "g", "fish"),
      ing(500, "ml", "water"),
      ing(100, "g", "rice"),
    ],
    steps: ["Whip cream.", "Steam fish.", "Cook rice in basket."],
  };
  it("defaults standards on and optional extras off per model", () => {
    const tm7 = defaultThermomixAccessories("TM7");
    assert.equal(tm7.butterfly, true);
    assert.equal(tm7.dough_blade, false);
    assert.equal(tm7.cutter_tm6, false);
    const tm31 = defaultThermomixAccessories("TM31");
    assert.equal(tm31.dough_blade, false);
    assert.equal(tm31.varoma, true);
  });
  it("gives safe fallbacks for each missing standard accessory", () => {
    const base: ThermomixStepSetting[] = [
      step(0, "Whip the cream.", {
        techniqueId: "whip_cream",
        timeSec: 30,
        speed: "3.5",
        accessory: "butterfly",
        ingredientRefs: [0],
      }),
      step(1, "Steam the fish.", {
        techniqueId: "steam_varoma",
        timeSec: 600,
        mode: "steaming",
        accessory: "varoma",
        ingredientRefs: [1, 2],
      }),
      step(2, "Cook rice in the basket.", {
        techniqueId: "cook_rice_basket",
        timeSec: 900,
        temperature: 100,
        speed: "4",
        accessory: "simmering_basket",
        ingredientRefs: [3],
      }),
    ];
    const noButterfly = repairAccessories(recipe, "TM6", base, {
      ...defaultThermomixAccessories("TM6"),
      butterfly: false,
    });
    assert.equal(noButterfly.steps[0]!.techniqueId, "manual_offmachine");
    assert.match(noButterfly.steps[0]!.note ?? "", /whisk by hand/i);
    const noVaroma = repairAccessories(recipe, "TM6", base, {
      ...defaultThermomixAccessories("TM6"),
      varoma: false,
    });
    assert.equal(noVaroma.steps[1]!.techniqueId, "manual_offmachine");
    assert.match(noVaroma.steps[1]!.note ?? "", /stovetop/i);
    const noBasket = repairAccessories(recipe, "TM6", base, {
      ...defaultThermomixAccessories("TM6"),
      simmering_basket: false,
    });
    assert.equal(noBasket.steps[2]!.techniqueId, "manual_offmachine");
    assert.match(noBasket.steps[2]!.note ?? "", /stovetop|by hand/i);
    const noCup = repairAccessories(recipe, "TM6", base, {
      ...defaultThermomixAccessories("TM6"),
      measuring_cup: false,
    });
    assert.match(noCup.steps[0]!.cleaningNote ?? "", /simmering basket on the lid/i);
    const noMixBowl = repairAccessories(recipe, "TM6", base, {
      ...defaultThermomixAccessories("TM6"),
      mixing_bowl: false,
    });
    assert.equal(noMixBowl.steps[0]!.techniqueId, "manual_offmachine");
    assert.match(noMixBowl.steps[0]!.note ?? "", /mixing bowl/i);
  });
  it("uses and reminds about the dough blade only when enabled", () => {
    const bread: TestRecipe = {
      title: "Bread",
      servings: 8,
      ingredients: [ing(500, "g", "flour"), ing(300, "ml", "water"), ing(7, "g", "yeast")],
      steps: ["Knead the dough.", "Let rise."],
    };
    const steps = [
      step(0, "Knead the dough until smooth.", {
        techniqueId: "knead_dough",
        timeSec: 120,
        speed: "dough",
        mode: "dough",
        ingredientRefs: [0, 1, 2],
      }),
      step(1, "Shape and bake.", { techniqueId: "manual_offmachine" }),
    ];
    const off = applyDeterministicRepairs("TM6", bread, steps, {
      accessories: defaultThermomixAccessories("TM6"),
    });
    assert.equal(off.steps[0]!.accessory, undefined);
    const on = applyDeterministicRepairs("TM6", bread, steps, {
      accessories: { ...defaultThermomixAccessories("TM6"), dough_blade: true },
    });
    assert.equal(on.steps[0]!.accessory, "dough_blade");
    assert.match(on.steps[0]!.note ?? "", /swap back to the mixing knife/i);
  });
  it("keeps very high-hydration sourdough stretch-and-fold by hand", () => {
    const wet: TestRecipe = {
      title: "Sourdough",
      servings: 8,
      ingredients: [
        ing(500, "g", "flour"),
        ing(450, "ml", "water"),
        ing(100, "g", "sourdough starter"),
      ],
      steps: ["Stretch and fold the dough."],
    };
    const steps = [
      step(0, "Stretch and fold the dough.", {
        techniqueId: "manual_offmachine",
        ingredientRefs: [0, 1, 2],
      }),
    ];
    const owned = { ...defaultThermomixAccessories("TM6"), dough_blade: true };
    const result = repairAccessories(wet, "TM6", steps, owned);
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
    assert.match(result.steps[0]!.note ?? "", /high-hydration/i);
  });
});

describe("Item 8 physical plausibility audit", () => {
  const recipe: TestRecipe = {
    title: "Risotto",
    servings: 4,
    ingredients: [ing(300, "g", "arborio rice"), ing(40, "g", "butter"), ing(40, "g", "parmesan")],
    steps: ["Sauté.", "Simmer risotto.", "Serve."],
  };
  it("finds butterfly at high speed, risotto without reverse, Varoma without water and serving settings", () => {
    const steps: ThermomixStepSetting[] = [
      step(0, "Chop and blend with butterfly speed 8.", {
        techniqueId: "blend_smooth",
        timeSec: 30,
        speed: "8",
        accessory: "butterfly",
        ingredientRefs: [0],
      }),
      step(1, "Simmer the risotto 18 min.", {
        techniqueId: "risotto",
        timeSec: 1080,
        temperature: 100,
        speed: "spoon",
        reverse: false,
        ingredientRefs: [0, 1],
      }),
      step(2, "Steam in Varoma.", {
        techniqueId: "steam_varoma",
        timeSec: 600,
        mode: "steaming",
        accessory: "varoma",
      }),
      step(3, "Serve and garnish.", { techniqueId: "mix_combine", timeSec: 20, speed: "3" }),
    ];
    const issues = auditPhysicalPlausibility(recipe, "TM7", steps);
    const codes = new Set(issues.map((issue) => issue.code));
    assert.ok(codes.has("butterfly_risky"));
    assert.ok(codes.has("reverse_missing"));
    assert.ok(codes.has("varoma_no_water"));
    assert.ok(codes.has("serving_settings"));
  });
  it("repairs risotto reverse and serving settings while keeping content", () => {
    const steps: ThermomixStepSetting[] = [
      step(0, "Simmer the risotto 18 min.", {
        techniqueId: "risotto",
        timeSec: 1080,
        temperature: 100,
        speed: "spoon",
        reverse: false,
        ingredientRefs: [0, 1],
      }),
      step(1, "Serve and garnish.", { techniqueId: "mix_combine", timeSec: 20, speed: "3" }),
    ];
    const repaired = applyDeterministicRepairs("TM7", recipe, steps).steps;
    assert.equal(repaired[0]!.reverse, true);
    assert.equal(repaired[1]!.techniqueId, "manual_offmachine");
    assert.equal(repaired[1]!.timeSec, undefined);
  });
});

describe("start prep wording and blend settings", () => {
  it("turns a garbled meanwhile prep step into one clean set-aside prep step", () => {
    const tidied = tidyStartPrepText(
      "Slice 907 g broccoli with stalks florets into small pieces and set aside. Meanwhile, chop the reserved broccoli florets."
    );
    assert.equal(
      tidied,
      "Chop 907 g broccoli stalks into chunks and the florets into small pieces and set both aside separately."
    );
    assert.doesNotMatch(tidied, /meanwhile/i);
    assert.doesNotMatch(tidied, /stalks florets/i);
  });

  it("drops a meanwhile connector on a set-aside prep step without inventing parts", () => {
    const tidied = tidyStartPrepText(
      "Grate 100 g cheese and set aside. Meanwhile, chop the parsley."
    );
    assert.doesNotMatch(tidied, /meanwhile/i);
    assert.match(tidied, /cheese/i);
    assert.match(tidied, /parsley/i);
  });

  it("carries blend time and gradual speed into a cooking step that blends afterwards", () => {
    const recipe = {
      title: "Soup",
      servings: 4,
      ingredients: [{ quantity: 500, unit: "g", name: "broccoli" }],
      steps: ["Cook and blend the soup."],
    };
    const steps: ThermomixStepSetting[] = [
      {
        stepIndex: 0,
        techniqueId: "simmer",
        text: "Add half of the chopped broccoli florets, stir, cover and cook for 5 minutes until bright green, then blend the soup until completely smooth.",
        timeSec: 300,
        temperature: 100,
        speed: "1",
        flags: [],
        subSteps: [
          {
            techniqueId: "blend_smooth",
            timeSec: 30,
            speed: "8",
            text: "Blend until completely smooth. Increase the speed gradually to speed 8.",
            flags: [],
          },
        ],
      },
    ];
    const text = applyDeterministicRepairs("TM7", recipe, steps).steps[0]!.text ?? "";
    assert.match(
      text,
      /blend the soup 30 sec, gradually increasing to speed 8, until completely smooth/i
    );
    assert.doesNotMatch(text, /cover/i);
    assert.match(text, /measuring cup/i);
  });
});

describe("manual-only prep and rest duration", () => {
  const broccoli = {
    title: "Broccoli Cheese Soup",
    servings: 4,
    ingredients: [{ quantity: 907, unit: "g", name: "broccoli" }],
    steps: [
      "Melt the butter.",
      "Cook the onions.",
      "Meanwhile, slice off and discard the rough bottom ends of broccoli stalks. Use a vegetable peeler to peel off the tough outer skin on the stalks, then discard those bits. Slice the stalks off and cut them into pieces.",
      "Working with the broccoli tops now, cut as closely to the base of the florets as you can.",
    ],
  };
  it("adds a by-hand step before the bowl chop when peeling and trimming were dropped", () => {
    const steps: ThermomixStepSetting[] = [
      {
        stepIndex: 0,
        techniqueId: "chop_coarse",
        text: "Chop 907 g broccoli with stalks into florets and stalk chunks and set aside.",
        timeSec: 5,
        speed: "5",
        sourceStepIndexes: [2, 3],
        flags: [],
      },
    ];
    const repaired = restoreManualPrepSteps(broccoli, steps);
    assert.equal(repaired[0]!.techniqueId, "manual_offmachine");
    assert.match(repaired[0]!.text ?? "", /^By hand:/);
    assert.match(repaired[0]!.text ?? "", /peel/i);
    assert.match(repaired[0]!.text ?? "", /discard/i);
    assert.equal(repaired[0]!.timeSec, undefined);
    assert.equal(repaired[0]!.speed, undefined);
    assert.equal(repaired[1]!.techniqueId, "chop_coarse");
    assert.equal(repaired[1]!.timeSec, 5);
  });

  it("does not add a by-hand step when the converted text already keeps the manual prep", () => {
    const recipe = {
      title: "Stroganoff",
      servings: 2,
      ingredients: [{ quantity: 600, unit: "g", name: "beef" }],
      steps: ["Slice into strips, discarding excess fat."],
    };
    const steps: ThermomixStepSetting[] = [
      {
        stepIndex: 0,
        techniqueId: "manual_offmachine",
        text: "Slice the beef into strips, discarding excess fat.",
        sourceStepIndexes: [0],
        flags: [],
      },
    ];
    assert.equal(restoreManualPrepSteps(recipe, steps).length, 1);
  });

  const focaccia = {
    title: "Focaccia",
    servings: 4,
    ingredients: [{ quantity: 2, unit: "g", name: "yeast" }],
    steps: [
      "In a small bowl, mix warm water, honey and yeast.",
      "Let it sit for about 10 minutes, until foamy.",
    ],
  };
  const bloom: ThermomixStepSetting[] = [
    {
      stepIndex: 0,
      techniqueId: "mix_combine",
      text: "Mix 125 g warm water, 5 ml honey and 2 g active dry yeast in the bowl and let sit for about 20 sec until foamy.",
      timeSec: 20,
      speed: "3",
      sourceStepIndexes: [0, 1],
      flags: [],
    },
  ];
  it("splits a yeast bloom so the mix keeps mix settings and the rest keeps 10 minutes", () => {
    const repaired = splitActionAndRestSteps(focaccia, "TM7", bloom);
    assert.equal(repaired.length, 2);
    assert.equal(repaired[0]!.timeSec, 20);
    assert.equal(repaired[0]!.speed, "3");
    assert.equal(repaired[0]!.temperature, 37);
    assert.doesNotMatch(repaired[0]!.text ?? "", /sit/i);
    assert.equal(repaired[1]!.techniqueId, "ferment");
    assert.equal(repaired[1]!.mode, "fermentation");
    assert.equal(repaired[1]!.temperature, 37);
    assert.equal(repaired[1]!.timeSec, 600);
    assert.match(repaired[1]!.text ?? "", /10 minutes/);
    assert.doesNotMatch(repaired[1]!.text ?? "", /20 sec/);
  });

  it("keeps the bloom rest as a no-settings step on TM5", () => {
    const repaired = splitActionAndRestSteps(focaccia, "TM5", bloom);
    assert.equal(repaired[1]!.techniqueId, "manual_offmachine");
    assert.equal(repaired[1]!.timeSec, 600);
    assert.equal(repaired[1]!.temperature, undefined);
    assert.match(repaired[1]!.text ?? "", /10 minutes/);
  });

  it("does not split a rice cook that already states its own rest", () => {
    const recipe = {
      title: "Rice",
      servings: 4,
      ingredients: [{ quantity: 193, unit: "g", name: "rice" }],
      steps: [
        "Cook for 13 minutes.",
        "Rest - Remove from stove, still with lid, and leave for 10 minutes.",
      ],
    };
    const steps: ThermomixStepSetting[] = [
      {
        stepIndex: 0,
        techniqueId: "cook_rice_basket",
        text: "Cook the rice 18 minutes, then let the rice rest in the closed bowl for 10 minutes after cooking.",
        timeSec: 1080,
        speed: "4",
        temperature: 100,
        sourceStepIndexes: [0, 1],
        flags: [],
      },
    ];
    const repaired = splitActionAndRestSteps(recipe, "TM7", steps);
    assert.equal(repaired.length, 1);
    assert.equal(repaired[0]!.timeSec, 1080);
  });

  it("does not split an action and rest a second time on a later repair pass", () => {
    const recipe = {
      title: "Bloom",
      servings: 4,
      ingredients: [{ quantity: 2, unit: "g", name: "yeast" }],
      steps: ["Mix the yeast into warm water and let it sit for 10 minutes until foamy."],
    };
    const steps: ThermomixStepSetting[] = [
      {
        stepIndex: 0,
        techniqueId: "mix_combine",
        text: "Mix the yeast into the warm water and let it sit for 10 minutes until foamy.",
        timeSec: 20,
        speed: "3",
        sourceStepIndexes: [0],
        flags: [],
      },
    ];
    const once = splitActionAndRestSteps(recipe, "TM7", steps);
    assert.equal(once.length, 2);
    const twice = splitActionAndRestSteps(recipe, "TM7", once);
    assert.equal(twice.length, 2);
    assert.deepEqual(
      twice.map((item) => item.text),
      once.map((item) => item.text)
    );
  });
});

describe("WAN-43 stretch-and-fold sets", () => {
  const focaccia: TestRecipe = {
    title: "No Knead Air Fryer Foccacia",
    servings: 4,
    ingredients: [
      ing(125, "g", "warm water"),
      ing(1, "cup", "all-purpose flour"),
      ing(0.5, "tsp", "active dry yeast"),
    ],
    steps: [
      "In a large bowl, combine the proofed yeast mixture with flour, salt and olive oil.",
      "Cover the bowl and place it somewhere warm. Let the dough rise until roughly doubled in size.",
      "Once risen, do 3 sets of stretch-and-folds, about 40-50 minutes apart. Wet your hands, lift one side of the dough, stretch it gently and fold it over itself.",
      "Transfer the bubbly dough into a well-oiled baking dish and let it rise again.",
      "Using oiled fingers, gently dimple the dough.",
    ],
  };
  const stored = (): ThermomixStepSetting[] => [
    step(0, "Mix the flour into a shaggy dough.", {
      techniqueId: "knead_dough",
      timeSec: 20,
      speed: "3",
      sourceStepIndexes: [0],
    }),
    step(1, "Let the dough rise until roughly doubled in size.", {
      techniqueId: "ferment",
      sourceStepIndexes: [1],
    }),
    step(
      2,
      "Do 3 sets of stretch-and-folds about 40-50 minutes apart by hand to develop the dough.",
      {
        techniqueId: "manual_offmachine",
        timeSec: undefined,
        sourceStepIndexes: [2],
      }
    ),
    step(3, "Transfer the bubbly dough into a well-oiled baking dish.", {
      techniqueId: "manual_offmachine",
      sourceStepIndexes: [3],
    }),
    step(4, "Gently dimple the dough.", {
      techniqueId: "manual_offmachine",
      sourceStepIndexes: [4],
    }),
  ];
  it("turns 3 by-hand sets into 30 s Dough mode bursts with closed-bowl rests on TM7", () => {
    const steps = applyDeterministicRepairs("TM7", focaccia, stored()).steps;
    const bursts = steps.filter((s) => /stretch-and-fold set/.test(s.text ?? ""));
    const rests = steps.filter((s) => /warm spot to rest/.test(s.text ?? ""));
    assert.equal(bursts.length, 3);
    assert.equal(rests.length, 2);
    for (const b of bursts) {
      assert.equal(b.techniqueId, "knead_dough");
      assert.equal(b.timeSec, 30);
      assert.equal(b.mode, "dough");
      assert.equal(b.accessory, undefined);
    }
    for (const r of rests) {
      assert.equal(r.techniqueId, "manual_offmachine");
      assert.equal(r.mode, undefined);
      assert.equal(r.temperature, undefined);
      assert.match(r.text ?? "", /40–50 min/);
    }
    assert.ok(steps.every((s) => s.mode !== "fermentation" && s.techniqueId !== "ferment"));
    const transfer = steps.find((s) => /^Transfer/.test(s.text ?? ""))!;
    assert.equal(transfer.techniqueId, "manual_offmachine");
    const dimple = steps.find((s) => /dimple/i.test(s.text ?? ""))!;
    assert.equal(dimple.techniqueId, "manual_offmachine");
  });
  it("uses the dough blade only when enabled and swaps back once after the last set", () => {
    const steps = applyDeterministicRepairs("TM7", focaccia, stored(), {
      accessories: { ...defaultThermomixAccessories("TM7"), dough_blade: true },
    }).steps;
    const bursts = steps.filter((s) => /stretch-and-fold set/.test(s.text ?? ""));
    assert.ok(bursts.every((s) => s.accessory === "dough_blade"));
    const swapNotes = steps.filter((s) =>
      /swap the dough blade back/i.test(`${s.cleaningNote ?? ""}`)
    );
    const between = steps.filter(
      (s) =>
        /^Rest the dough in the bowl/.test(s.text ?? "") &&
        /swap the dough blade back/i.test(s.cleaningNote ?? "")
    );
    assert.equal(between.length, 0);
    assert.ok(swapNotes.length >= 1);
  });
  it("keeps Dough mode on TM5 and TM31 because the catalogue lists it, and rests in the closed bowl", () => {
    for (const model of ["TM5", "TM31"] as const) {
      const steps = applyDeterministicRepairs(model, focaccia, stored()).steps;
      const burst = steps.find((s) => /stretch-and-fold set 1/.test(s.text ?? ""))!;
      assert.equal(burst.mode, "dough");
      assert.equal(burst.timeSec, 30);
      const rest = steps.find((s) => /warm spot to rest/.test(s.text ?? ""))!;
      assert.equal(rest.techniqueId, "manual_offmachine");
      assert.equal(rest.mode, undefined);
    }
    const tm31Blade = applyDeterministicRepairs("TM31", focaccia, stored(), {
      accessories: { ...defaultThermomixAccessories("TM31"), dough_blade: true },
    }).steps;
    assert.ok(tm31Blade.every((s) => s.accessory !== "dough_blade"));
  });
  it("keeps the set count for N15-style three stretch and folds", () => {
    const recipe: TestRecipe = {
      title: "Rosemary Focaccia",
      servings: 8,
      ingredients: [
        ing(500, "g", "plain flour"),
        ing(350, "ml", "warm water"),
        ing(7, "g", "dry yeast"),
      ],
      steps: [
        "Mix flour, yeast, salt, warm water and half the olive oil into a sticky dough.",
        "Stretch and fold the dough three times, resting 20 minutes between folds.",
        "Dimple into an oiled tin.",
      ],
    };
    const steps = applyDeterministicRepairs("TM7", recipe, [
      step(0, "Mix into a sticky dough.", { techniqueId: "knead_dough", sourceStepIndexes: [0] }),
      step(
        1,
        "Stretch and fold the dough three times by hand, resting 20 minutes between each fold.",
        {
          techniqueId: "fold_reverse",
          timeSec: 20,
          speed: "2",
          sourceStepIndexes: [1],
        }
      ),
      step(2, "Dimple into an oiled tin.", {
        techniqueId: "manual_offmachine",
        sourceStepIndexes: [2],
      }),
    ]).steps;
    assert.equal(steps.filter((s) => /stretch-and-fold set/.test(s.text ?? "")).length, 3);
    const rests = steps.filter((s) => /warm spot to rest/.test(s.text ?? ""));
    assert.equal(rests.length, 2);
    assert.match(rests[0]!.text ?? "", /about 20 minutes/);
    assert.equal(rests[0]!.mode, undefined);
    assert.equal(steps.find((s) => /Dimple/.test(s.text ?? ""))!.techniqueId, "manual_offmachine");
  });

  it("does not duplicate sets when repairs run again, and does not add per-set blade swaps", () => {
    const accessories = { ...defaultThermomixAccessories("TM7"), dough_blade: true };
    const once = applyDeterministicRepairs("TM7", focaccia, stored(), { accessories }).steps;
    const twice = applyDeterministicRepairs("TM7", focaccia, once, { accessories }).steps;
    assert.equal(twice.filter((s) => /stretch-and-fold set/.test(s.text ?? "")).length, 3);
    assert.equal(twice.filter((s) => /warm spot to rest/.test(s.text ?? "")).length, 2);
    assert.equal(twice.length, once.length);
    assert.equal(
      twice.filter(
        (s) =>
          /stretch-and-fold set/.test(s.text ?? "") &&
          /Fit the dough blade before kneading and swap back/i.test(s.note ?? "")
      ).length,
      0
    );
    const transfer = twice.find((s) => /^Transfer the bubbly dough/.test(s.text ?? ""))!;
    assert.match(
      transfer.cleaningNote ?? "",
      /Swap the dough blade back to the mixing knife before this step/
    );
  });

  it("keeps the dough blade fitted from an earlier blade mix through the last fold set", () => {
    const recipe: TestRecipe = {
      ...focaccia,
      steps: [
        "Add flour, salt and olive oil and mix into a shaggy dough.",
        "Let the dough rise until roughly doubled in size.",
        "Once risen, do 3 sets of stretch-and-folds, about 40-50 minutes apart.",
        "Transfer the bubbly dough into a well-oiled baking dish and let it rise again.",
      ],
    };
    const input = [
      step(0, "Mix into a shaggy dough.", {
        techniqueId: "knead_dough",
        timeSec: 20,
        speed: "3",
        accessory: "dough_blade",
        note: "Fit the dough blade before kneading and swap back to the mixing knife afterwards.",
        sourceStepIndexes: [0],
      }),
      step(1, "Let the dough rise until roughly doubled in size.", {
        techniqueId: "ferment",
        mode: "fermentation",
        temperature: 37,
        timeSec: 3600,
        cleaningNote: "Swap the dough blade back to the mixing knife before this step.",
        sourceStepIndexes: [1],
      }),
      step(2, "Do 3 sets of stretch-and-folds about 40-50 minutes apart by hand.", {
        techniqueId: "manual_offmachine",
        sourceStepIndexes: [2],
      }),
      step(3, "Transfer the bubbly dough into a well-oiled baking dish.", {
        techniqueId: "manual_offmachine",
        sourceStepIndexes: [3],
      }),
    ];
    const steps = applyDeterministicRepairs("TM7", recipe, input, {
      accessories: { ...defaultThermomixAccessories("TM7"), dough_blade: true },
    }).steps;
    const rise = steps.find((s) => /roughly doubled/.test(s.text ?? ""))!;
    assert.doesNotMatch(
      `${rise.note ?? ""} ${rise.cleaningNote ?? ""}`,
      /swap the dough blade back|swap back to the mixing knife/i
    );
    const mix = steps.find((s) => /shaggy dough/.test(s.text ?? ""))!;
    assert.doesNotMatch(mix.note ?? "", /swap back to the mixing knife afterwards/i);
    const swaps = steps.filter((s) =>
      /swap the dough blade back/i.test(`${s.note ?? ""} ${s.cleaningNote ?? ""}`)
    );
    assert.equal(swaps.length, 1);
    assert.match(swaps[0]!.text ?? "", /^Transfer/);

    const tm5 = applyDeterministicRepairs(
      "TM5",
      recipe,
      input.map((s) =>
        s.techniqueId === "ferment"
          ? {
              ...s,
              techniqueId: "manual_offmachine",
              mode: undefined,
              text: "Let the dough rise until roughly doubled in size. Rest in the closed bowl.",
            }
          : s
      ),
      {
        accessories: { ...defaultThermomixAccessories("TM5"), dough_blade: true },
      }
    ).steps;
    const tm5Swaps = tm5.filter((s) =>
      /swap the dough blade back/i.test(`${s.note ?? ""} ${s.cleaningNote ?? ""}`)
    );
    assert.equal(tm5Swaps.length, 1);
    assert.match(tm5Swaps[0]!.text ?? "", /^Transfer/);

    const tm31 = applyDeterministicRepairs("TM31", recipe, input, {
      accessories: { ...defaultThermomixAccessories("TM31"), dough_blade: true },
    }).steps;
    assert.equal(
      tm31.filter((s) => /stretch-and-fold set/.test(s.text ?? "") && s.accessory === "dough_blade")
        .length,
      0
    );
    assert.equal(
      tm31.filter(
        (s) =>
          /stretch-and-fold set/.test(s.text ?? "") &&
          /swap the dough blade back/i.test(`${s.note ?? ""} ${s.cleaningNote ?? ""}`)
      ).length,
      0
    );
  });
});

describe("by-hand prep leaves chopping to the Thermomix (WAN-50)", () => {
  it("keeps only peeling when a later Thermomix step chops the same source step", () => {
    const recipe = {
      steps: ["Prepare the vegetables. Peel and finely chop the garlic, and dice the onions."],
    };
    const steps = restoreManualPrepSteps(recipe, [
      {
        stepIndex: 0,
        techniqueId: "chop_fine",
        text: "Chop 50 g garlic and 300 g onions finely and set aside.",
        sourceStepIndexes: [0],
        flags: [],
      },
    ]);
    assert.equal(steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(steps[0]!.text, "By hand: Peel the garlic and the onions.");
    assert.equal(steps[1]!.techniqueId, "chop_fine");
  });

  it("drops cutting words from ingredient notes used in the Thermomix prompt", () => {
    assert.equal(
      stripMachineCuttingNotes("about 1-2 bulbs; adjust to taste, peeled and finely chopped"),
      "about 1-2 bulbs; adjust to taste, peeled"
    );
    assert.equal(stripMachineCuttingNotes("peeled and diced"), "peeled");
    assert.equal(stripMachineCuttingNotes("finely grated"), "finely grated");
  });
});
import { stripMachineCuttingNotes } from "./ingredients.js";

it("a by-hand step the converter wrote itself drops chopping the Thermomix does (WAN-50)", () => {
  const recipe = {
    steps: [
      "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
      "Dice the tomatoes.",
    ],
  };
  const steps = [
    {
      stepIndex: 0,
      sourceStepIndexes: [0],
      techniqueId: "manual_offmachine",
      text: "By hand: Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
    },
    {
      stepIndex: 1,
      sourceStepIndexes: [0],
      techniqueId: "chop_fine",
      text: "Chop 50 g garlic and 300 g onions finely and set aside.",
    },
    {
      stepIndex: 2,
      sourceStepIndexes: [1],
      techniqueId: "manual_offmachine",
      text: "By hand: Dice the tomatoes.",
    },
  ] as unknown as Parameters<typeof trimMachineCuttingFromManualSteps>[1];
  const out = trimMachineCuttingFromManualSteps(recipe, steps);
  assert.equal(out[0]!.text, "By hand: Prepare the vegetables. Peel the garlic and the onions.");
  assert.equal(out[2]!.text, "By hand: Dice the tomatoes.");
});

describe("WAN-51 dough proofing outside the Thermomix", () => {
  const bread: TestRecipe = {
    title: "Bread",
    servings: 8,
    ingredients: [ing(500, "g", "flour"), ing(320, "ml", "water"), ing(7, "g", "yeast")],
    steps: [
      "Knead the dough for 5 minutes.",
      "Leave to rise until doubled, about 1 hour.",
      "Bake.",
    ],
  };
  it("turns a Fermentation step straight after kneading into a manual warm-spot proof", () => {
    const steps = applyDeterministicRepairs("TM7", bread, [
      step(0, "Knead the dough for 5 min in Dough mode.", {
        techniqueId: "knead_dough",
        mode: "dough",
        timeSec: 300,
        sourceStepIndexes: [0],
      }),
      step(1, "Fermentation mode 1 h/37 °C.", {
        techniqueId: "ferment",
        mode: "fermentation",
        temperature: 37,
        timeSec: 3600,
        sourceStepIndexes: [1],
      }),
      step(2, "Bake.", { techniqueId: "manual_offmachine", sourceStepIndexes: [2] }),
    ]).steps;
    const proof = steps[1]!;
    assert.equal(proof.techniqueId, "manual_offmachine");
    assert.equal(proof.mode, undefined);
    assert.equal(proof.temperature, undefined);
    assert.equal(proof.speed, undefined);
    assert.equal(proof.timeSec, undefined);
    assert.match(
      proof.text ?? "",
      /^Transfer the dough to a lightly oiled bowl, cover and leave in a warm spot/
    );
    assert.doesNotMatch(proof.text ?? "", /fermentation/i);
    assert.equal(steps[0]!.mode, "dough");
  });
  it("turns a Fermentation step on a dough bowl into a manual warm-spot proof even when the text is vague", () => {
    const out = repairDoughFermentationOutside(bread, [
      step(0, "Knead for 5 minutes.", { techniqueId: "knead_dough", mode: "dough" }),
      step(1, "Leave for 1 hour.", {
        techniqueId: "ferment",
        mode: "fermentation",
        temperature: 37,
      }),
    ]);
    assert.equal(out[1]!.techniqueId, "manual_offmachine");
    assert.equal(out[1]!.mode, undefined);
    assert.match(out[1]!.text ?? "", /warm spot/);
  });
  it("keeps Fermentation mode for yoghurt", () => {
    const yoghurt: TestRecipe = {
      title: "Yoghurt",
      servings: 4,
      ingredients: [ing(1, "l", "milk"), ing(100, "g", "yoghurt")],
      steps: ["Heat milk.", "Stir in yoghurt.", "Ferment the yoghurt for 8 hours."],
    };
    const steps = applyDeterministicRepairs("TM7", yoghurt, [
      step(0, "Heat the milk.", { techniqueId: "warm_milk", sourceStepIndexes: [0] }),
      step(1, "Stir in the yoghurt.", { techniqueId: "mix_combine", sourceStepIndexes: [1] }),
      step(2, "Ferment the yoghurt for 8 hours.", {
        techniqueId: "ferment",
        mode: "fermentation",
        temperature: 42,
        timeSec: 28800,
        sourceStepIndexes: [2],
      }),
    ]).steps;
    const ferment = steps.find((s) => /yoghurt for 8 hours/.test(s.text ?? ""))!;
    assert.equal(ferment.mode, "fermentation");
    assert.equal(ferment.techniqueId, "ferment");
  });
  it("keeps a recipe's own transfer-to-dish rise and adds cover and warm spot", () => {
    const out = toManualDoughProof(
      step(0, "Transfer the bubbly dough into a well-oiled baking dish and let it rise again.", {
        techniqueId: "ferment",
        mode: "fermentation",
        temperature: 37,
      })
    );
    assert.match(out.text ?? "", /^Transfer the bubbly dough into a well-oiled baking dish/);
    assert.match(out.text ?? "", /cover/);
    assert.match(out.text ?? "", /warm spot/);
    assert.equal(out.mode, undefined);
  });
  it("is stable when repairs run twice", () => {
    const once = applyDeterministicRepairs("TM7", bread, [
      step(0, "Knead the dough.", {
        techniqueId: "knead_dough",
        mode: "dough",
        sourceStepIndexes: [0],
      }),
      step(1, "Leave to rise until doubled, about 1 hour.", {
        techniqueId: "ferment",
        mode: "fermentation",
        sourceStepIndexes: [1],
      }),
    ]).steps;
    const twice = applyDeterministicRepairs("TM7", bread, once).steps;
    assert.deepEqual(
      twice.map((s) => [s.text, s.techniqueId, s.mode]),
      once.map((s) => [s.text, s.techniqueId, s.mode])
    );
  });
});

describe("keep chopped food in the bowl for the next bowl step", () => {
  const recipe: TestRecipe = {
    title: "Tomato soup",
    servings: 4,
    ingredients: [
      ing(50, "g", "garlic"),
      ing(300, "g", "onions"),
      ing(1, "tbsp", "oil"),
      ing(50, "g", "tomato paste"),
    ],
    steps: [
      "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
      "Soften the onion and garlic. Heat the oil and add the onions and garlic.",
      "Add the tomato paste and stir.",
    ],
  };
  const prepStep = (text: string, extra: Partial<ThermomixStepSetting> = {}) =>
    step(0, text, {
      techniqueId: "chop_fine",
      timeSec: 3,
      speed: "7",
      reverse: false,
      sourceStepIndexes: [0],
      ingredientRefs: [0, 1],
      ...extra,
    });
  const sauteStep = (text: string, extra: Partial<ThermomixStepSetting> = {}) =>
    step(1, text, {
      techniqueId: "saute",
      timeSec: 120,
      temperature: 120,
      speed: "1",
      reverse: true,
      sourceStepIndexes: [1],
      ingredientRefs: [2, 0, 1, 3],
      ...extra,
    });

  it("removes set aside, clears the false reordered flag and adds oil without re-adding the onions", () => {
    const steps = [
      prepStep("Peel and finely chop 50 g garlic, and dice 300 g onions, then set aside.", {
        reordered: true,
      }),
      sauteStep("Heat 15–30 ml oil, add the chopped onions and 50 g garlic, and sauté for 2 min.", {
        subSteps: [
          {
            techniqueId: "mix_combine",
            timeSec: 120,
            speed: "1",
            reverse: true,
            text: "Add 52 ml tomato paste and stir in during the last 2 minutes of sautéing.",
            flags: [],
          },
        ],
      }),
    ];
    assert.deepEqual(findSameBowlSetAsideRepair(recipe, steps), {
      prepIndex: 0,
      nextIndex: 1,
      sharedRefs: [0, 1],
    });
    const { steps: out } = repairSameBowlSetAside(recipe, steps);
    assert.equal(out[0]!.text, "Peel and finely chop 50 g garlic, and dice 300 g onions.");
    assert.equal(out[0]!.reordered, undefined);
    assert.equal(out[1]!.text, "Add 15–30 ml oil and sauté for 2 min.");
    assert.equal(out[1]!.timeSec, 120);
    assert.equal(out[1]!.temperature, 120);
    assert.equal(out[1]!.speed, "1");
    assert.equal(out[1]!.reverse, true);
    assert.deepEqual(out[1]!.sourceStepIndexes, [1]);
    assert.equal(out[1]!.subSteps?.length, 1);
    assert.match(out[1]!.subSteps![0]!.text ?? "", /tomato paste/);
  });

  it("handles reserve, transfer-to-a-bowl, dice/mince wording and sub-step use", () => {
    for (const wording of [
      "Dice 300 g onions and reserve.",
      "Mince 50 g garlic and transfer to a bowl.",
      "Chop 50 g garlic and 300 g onions. Set aside.",
    ]) {
      const steps = [
        prepStep(wording, { reordered: true }),
        sauteStep("Heat 15–30 ml oil, add the chopped onions and garlic, and sauté 2 min."),
      ];
      const { steps: out } = repairSameBowlSetAside(recipe, steps);
      assert.doesNotMatch(out[0]!.text ?? "", /set aside|reserve|transfer/i);
      assert.equal(out[0]!.reordered, undefined);
      assert.doesNotMatch(out[1]!.text ?? "", /chopped onions|chopped garlic|300 g|50 g/i);
      assert.match(out[1]!.text ?? "", /oil/);
    }
    const subUse = [
      prepStep("Chop the onions and set aside."),
      sauteStep("Heat the oil.", {
        subSteps: [
          {
            techniqueId: "saute",
            timeSec: 60,
            speed: "1",
            text: "Add the chopped onions and stir for 1 minute.",
            flags: [],
          },
        ],
      }),
    ];
    const repaired = repairSameBowlSetAside(recipe, subUse).steps;
    assert.doesNotMatch(repaired[0]!.text ?? "", /set aside/i);
    assert.doesNotMatch(repaired[1]!.subSteps![0]!.text ?? "", /onions/i);
    assert.match(repaired[1]!.subSteps![0]!.text ?? "", /stir for 1 minute/i);
  });

  it("keeps set aside for genuine reasons, manual prep, later use and an occupied bowl in between", () => {
    const manual = [
      prepStep("Chop the onions and set aside.", { techniqueId: "manual_offmachine" }),
      sauteStep("Heat 15–30 ml oil and sauté the onions for 2 min."),
    ];
    assert.equal(findSameBowlSetAsideRepair(recipe, manual), null);

    const garnish = [
      prepStep("Chop the onions and set aside for garnish.", { ingredientRefs: [1] }),
      sauteStep("Heat 15–30 ml oil and sauté the garlic for 2 min.", { ingredientRefs: [2, 0] }),
    ];
    assert.equal(findSameBowlSetAsideRepair(recipe, garnish), null);

    const cooled = [
      prepStep("Chop the onions and set aside to cool.", { ingredientRefs: [1] }),
      sauteStep("Heat 15–30 ml oil and sauté the onions for 2 min."),
    ];
    assert.equal(findSameBowlSetAsideRepair(recipe, cooled), null);

    const later = [
      prepStep("Chop the onions and set aside.", { ingredientRefs: [1] }),
      sauteStep("Heat 15–30 ml oil and sauté the garlic for 2 min.", { ingredientRefs: [2, 0] }),
      step(2, "Add the chopped onions and simmer for 5 min.", {
        techniqueId: "simmer",
        ingredientRefs: [1],
      }),
    ];
    assert.equal(findSameBowlSetAsideRepair(recipe, later), null);
    const repairedLater = repairSameBowlSetAside(recipe, later).steps;
    assert.match(repairedLater[0]!.text ?? "", /set aside/i);

    const bowlBetween = [
      prepStep("Chop the onions and set aside.", { reordered: true, sourceStepIndexes: [2] }),
      step(1, "Simmer 500 ml stock for 10 min.", {
        techniqueId: "simmer",
        sourceStepIndexes: [1],
        ingredientRefs: [],
      }),
      sauteStep("Heat 15–30 ml oil and sauté the onions for 2 min.", {
        sourceStepIndexes: [2],
      }),
    ];
    assert.equal(findSameBowlSetAsideRepair(recipe, bowlBetween), null);
    const repairedBetween = repairSameBowlSetAside(recipe, bowlBetween).steps;
    assert.match(repairedBetween[0]!.text ?? "", /set aside/i);
    assert.equal(repairedBetween[0]!.reordered, true);
  });

  it("strips reviewer set-aside notes and ignores transferred or cooled prep", () => {
    const reviewed = [
      prepStep("Peel and finely chop 50 g garlic, and dice 300 g onions.", {
        note: "Chop briefly and set aside.",
      }),
      sauteStep("Heat 15–30 ml oil, add the chopped onions and garlic, and sauté for 2 min."),
    ];
    const out = repairSameBowlSetAside(recipe, reviewed).steps;
    assert.doesNotMatch(out[0]!.note ?? "", /set aside/i);
    assert.doesNotMatch(out[1]!.text ?? "", /chopped onions/i);
    assert.equal(stripSetAsideWording("Chop the onions, then set aside."), "Chop the onions.");
    assert.equal(stripSetAsideWording("Chop the onions. Transfer to a bowl."), "Chop the onions.");
    assert.equal(
      rewriteTargetWithoutChoppedIngredients("Add 50 g garlic and 300 g onions and stir.", [
        ing(50, "g", "garlic"),
        ing(300, "g", "onions"),
      ]),
      "Stir."
    );
  });

  it("keeps non-chopped ingredients and quantities when removing chopped food from the next step", () => {
    const chopped = [ing(50, "g", "garlic"), ing(300, "g", "onions")];
    const cases: [string, string][] = [
      [
        "Add 20 ml olive oil and the chopped onions and garlic, and sauté for 2 min until soft and translucent.",
        "Add 20 ml olive oil and sauté for 2 min until soft and translucent.",
      ],
      [
        "Add 20 ml olive oil and sauté the chopped onions and garlic for 2 min.",
        "Add 20 ml olive oil and sauté for 2 min.",
      ],
      [
        "Add 20 ml olive oil to the chopped onions and garlic and sauté for 2 min.",
        "Add 20 ml olive oil and sauté for 2 min.",
      ],
      [
        "Add 50 g tomato paste and the chopped garlic and cook for 2 minutes.",
        "Add 50 g tomato paste and cook for 2 minutes.",
      ],
      [
        "Add the chopped garlic and 50 g tomato paste and cook for 2 minutes.",
        "Add 50 g tomato paste and cook for 2 minutes.",
      ],
      [
        "Add 50 g tomato paste to the chopped garlic and cook for 2 min.",
        "Add 50 g tomato paste and cook for 2 min.",
      ],
      ["Stir in the chopped garlic and 50 g tomato paste.", "Stir in 50 g tomato paste."],
      [
        "Add 20 ml olive oil, the chopped onions, the garlic and 50 g tomato paste, and sauté.",
        "Add 20 ml olive oil, 50 g tomato paste and sauté.",
      ],
    ];
    for (const [input, want] of cases) {
      assert.equal(rewriteTargetWithoutChoppedIngredients(input, chopped), want, input);
    }
    const withPasteSubStep = repairSameBowlSetAside(recipe, [
      prepStep("Peel and finely chop 50 g garlic, and dice 300 g onions, then set aside.", {
        reordered: true,
      }),
      sauteStep("Add 20 ml olive oil and sauté for 2 min until soft and translucent.", {
        subSteps: [
          {
            techniqueId: "mix_combine",
            timeSec: 120,
            text: "Add 50 g tomato paste and stir in during the last 2 minutes of sautéing.",
            flags: [],
          },
        ],
      }),
    ]).steps;
    assert.equal(withPasteSubStep[1]!.subSteps?.length, 1);
    assert.match(withPasteSubStep[1]!.subSteps![0]!.text ?? "", /50 g tomato paste/);
  });

  it("keeps reordered on prep that really moved to the start", () => {
    const steps = [
      step(0, "Chop the onions and set aside.", {
        techniqueId: "chop_fine",
        sourceStepIndexes: [1],
        reordered: true,
        ingredientRefs: [1],
      }),
      step(1, "Simmer the stock for 10 min.", {
        techniqueId: "simmer",
        sourceStepIndexes: [0],
        ingredientRefs: [],
      }),
    ];
    const out = repairSameBowlSetAside(recipe, steps).steps;
    assert.equal(out[0]!.reordered, true);
    assert.match(out[0]!.text ?? "", /set aside/i);
  });

  it("keeps garlic in a mixing step when the next bowl step mixes it with butter", () => {
    const garlicButter: TestRecipe = {
      title: "Garlic butter",
      servings: 2,
      steps: ["Chop garlic finely.", "Mix garlic into softened butter until combined."],
      ingredients: [ing(2, "clove", "garlic"), ing(100, "g", "butter")],
    };
    const steps = [
      step(0, "Chop 2 cloves garlic finely and set aside.", {
        techniqueId: "chop_fine",
        reordered: true,
        sourceStepIndexes: [0],
        ingredientRefs: [0],
        timeSec: 3,
        speed: "7",
        note: "The garlic is chopped first in the empty bowl for later use.",
      }),
      step(1, "Mix the chopped garlic into 100 g softened butter until combined.", {
        techniqueId: "mix_combine",
        sourceStepIndexes: [1],
        ingredientRefs: [0, 1],
        timeSec: 20,
        speed: "3",
        cleaningNote: "No need to clean the bowl",
      }),
    ];
    assert.deepEqual(findSameBowlSetAsideRepair(garlicButter, steps), {
      prepIndex: 0,
      nextIndex: 1,
      sharedRefs: [0],
    });
    const out = repairSameBowlSetAside(garlicButter, steps).steps;
    assert.equal(out[0]!.text, "Chop 2 cloves garlic finely.");
    assert.equal(out[0]!.note, undefined);
    assert.equal(out[0]!.reordered, undefined);
    assert.equal(out[1]!.text, "Mix the chopped garlic into 100 g softened butter until combined.");
    assert.equal(out[1]!.cleaningNote, undefined);
    assert.deepEqual(out[1]!.sourceStepIndexes, [1]);
  });

  it("handles mixing targets with reserve, transfer and set-aside in a sub-step", () => {
    const target = step(1, "Mix the chopped garlic into 100 g softened butter until combined.", {
      techniqueId: "mix_combine",
      ingredientRefs: [0, 1],
      cleaningNote: "No need to clean the bowl",
    });
    for (const wording of [
      "Mince 50 g garlic and reserve.",
      "Chop 50 g garlic and transfer to a bowl.",
      "Set aside 50 g garlic.",
    ]) {
      const steps = [
        step(0, wording, {
          techniqueId: "chop_fine",
          reordered: true,
          sourceStepIndexes: [0],
          ingredientRefs: [0],
        }),
        target,
      ];
      const out = repairSameBowlSetAside(recipe, steps).steps;
      if (wording.startsWith("Set aside")) {
        assert.equal(out[0]!.text, wording);
        assert.equal(out[0]!.reordered, true);
        assert.equal(out[0]!.sourceStepIndexes?.[0], 0);
        assert.equal(out[1]!.cleaningNote, "No need to clean the bowl");
      } else {
        assert.doesNotMatch(out[0]!.text ?? "", /reserve|transfer|set aside/i);
        assert.match(out[0]!.text ?? "", /garlic/i);
        assert.equal(out[0]!.reordered, undefined);
        assert.equal(out[1]!.cleaningNote, undefined);
      }
      assert.equal(out[1]!.text, target.text);
    }
    const subStep = [
      step(0, "Chop 2 cloves garlic.", {
        techniqueId: "chop_fine",
        ingredientRefs: [0],
        subSteps: [
          {
            techniqueId: "chop_fine",
            timeSec: 3,
            speed: "7",
            text: "Chop the garlic finely and set aside.",
            flags: [],
          },
        ],
      }),
      step(1, "Mix the chopped garlic into 100 g softened butter until combined.", {
        techniqueId: "mix_combine",
        ingredientRefs: [0, 1],
      }),
    ];
    const out = repairSameBowlSetAside(recipe, subStep).steps;
    assert.equal(out[0]!.subSteps?.[0]!.text, "Chop the garlic finely.");
    assert.equal(out[1]!.text, "Mix the chopped garlic into 100 g softened butter until combined.");
  });

  it("keeps genuine set-aside, rinse notes and the tomato soup sauté result", () => {
    const laterRecipe: TestRecipe = {
      title: "Onion soup",
      servings: 2,
      steps: [
        "Chop the onions and set aside.",
        "Heat the stock.",
        "Add the chopped onions and simmer.",
      ],
      ingredients: [ing(2, "", "onions"), ing(1, "l", "stock")],
    };
    const genuine = [
      step(0, "Chop the onions and set aside.", {
        techniqueId: "chop_fine",
        reordered: true,
        ingredientRefs: [0],
      }),
      step(1, "Heat 1 l stock and simmer for 10 min.", {
        techniqueId: "simmer",
        ingredientRefs: [1],
      }),
      step(2, "Add the chopped onions and simmer for 5 min.", {
        techniqueId: "simmer",
        ingredientRefs: [0],
      }),
    ];
    const genuineOut = repairSameBowlSetAside(laterRecipe, genuine).steps;
    assert.equal(genuineOut[0]!.text, "Chop the onions and set aside.");
    assert.equal(genuineOut[0]!.reordered, true);

    const tomatoRecipe: TestRecipe = {
      title: "Tomato soup",
      servings: 4,
      steps: ["Chop onions and garlic.", "Heat oil and sauté."],
      ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
    };
    const tomato = [
      step(0, "Peel and finely chop 50 g garlic, and dice 300 g onions, then set aside.", {
        techniqueId: "chop_fine",
        reordered: true,
        ingredientRefs: [0, 1],
      }),
      step(1, "Heat 15–30 ml oil, add the chopped onions and 50 g garlic, and sauté for 2 min.", {
        techniqueId: "saute",
        timeSec: 120,
        temperature: 120,
        speed: "1",
        reverse: true,
        ingredientRefs: [2, 0, 1],
        cleaningNote: "No need to clean the bowl. Rinse and dry the bowl thoroughly.",
      }),
    ];
    const tomatoOut = repairSameBowlSetAside(tomatoRecipe, tomato).steps;
    assert.equal(tomatoOut[0]!.text, "Peel and finely chop 50 g garlic, and dice 300 g onions.");
    assert.equal(tomatoOut[0]!.reordered, undefined);
    assert.equal(tomatoOut[1]!.text, "Add 15–30 ml oil and sauté for 2 min.");
    assert.equal(tomatoOut[1]!.cleaningNote, "Rinse and dry the bowl thoroughly.");
  });

  it("keeps a genuine garlic set-aside when the garlic is added after the onions are sautéed", () => {
    const soup: TestRecipe = {
      title: "Tomato soup",
      servings: 4,
      ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
      steps: [
        "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
        "Soften the onion and garlic. Heat the oil, add the onions and cook until soft, then add the garlic and cook briefly.",
      ],
    };
    const prepText = "Peel and finely chop 50 g garlic, then dice 300 g onions and set aside.";
    const targetText =
      "Add 15–30 ml oil and sauté the onions for 8 min, then add the garlic and cook for 1 minute without browning.";
    const chopped = [soup.ingredients[0]!, soup.ingredients[1]!];
    for (const target of [
      targetText,
      "Add 15–30 ml oil and sauté the onions for 8 min and add the garlic and cook for 1 minute without browning.",
      "Add 15–30 ml oil and sauté the onions for 8 min. Add the garlic and cook for 1 minute without browning.",
    ]) {
      assert.equal(rewriteTargetWithoutChoppedIngredients(target, chopped), target, target);
    }
    const steps = [
      step(0, prepText, {
        techniqueId: "chop_fine",
        reordered: true,
        sourceStepIndexes: [0],
        ingredientRefs: [0, 1],
        timeSec: 3,
        speed: "7",
      }),
      step(1, targetText, {
        techniqueId: "saute",
        timeSec: 480,
        temperature: 120,
        speed: "1",
        reverse: true,
        sourceStepIndexes: [1],
        ingredientRefs: [0, 1, 2],
        note: "Sauté onions for 8 min, then add garlic and cook for 1 min without browning; split times for clarity.",
      }),
    ];
    assert.equal(findSameBowlSetAsideRepair(soup, steps), null);
    const out = repairSameBowlSetAside(soup, steps).steps;
    assert.equal(out[0]!.text, prepText);
    assert.equal(out[0]!.reordered, true);
    assert.equal(out[1]!.text, targetText);
    assert.match(out[1]!.text ?? "", /onions/);
    assert.match(out[1]!.text ?? "", /garlic/);
    assert.doesNotMatch(out[1]!.text ?? "", /and add and/i);
  });

  it("keeps a genuine set-aside when the garlic is added in a later step", () => {
    const soup: TestRecipe = {
      title: "Tomato soup",
      servings: 4,
      ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
      steps: [
        "Chop the garlic and onions and set aside.",
        "Sauté the onions.",
        "Add the garlic and cook for 1 minute.",
      ],
    };
    const steps = [
      step(0, "Peel and finely chop 50 g garlic, then dice 300 g onions and set aside.", {
        techniqueId: "chop_fine",
        reordered: true,
        ingredientRefs: [0, 1],
      }),
      step(1, "Add 15–30 ml oil and sauté the onions for 8 min.", {
        techniqueId: "saute",
        ingredientRefs: [1, 2],
      }),
      step(2, "Add the reserved garlic and cook for 1 minute without browning.", {
        techniqueId: "saute",
        ingredientRefs: [0],
      }),
    ];
    assert.equal(findSameBowlSetAsideRepair(soup, steps), null);
    const out = repairSameBowlSetAside(soup, steps).steps;
    assert.match(out[0]!.text ?? "", /set aside/i);
    assert.equal(out[1]!.text, "Add 15–30 ml oil and sauté the onions for 8 min.");
  });

  it("rejects garbled joins and dropped deferred ingredients in the safety check", () => {
    const chopped = [ing(50, "g", "garlic"), ing(300, "g", "onions")];
    const original =
      "Add 15–30 ml oil and sauté the onions for 8 min, then add the garlic and cook for 1 minute without browning.";
    for (const broken of [
      "Add 15–30 ml oil and sauté for 8 min and add and cook for 1 minute without browning.",
      "Add 15–30 ml oil and sauté for 8 min and cook for 1 minute without browning.",
      "Add 15–30 ml oil and sauté for 8 min, then add and cook for 1 minute without browning.",
      "Add 15–30 ml oil and sauté for 8 min and and cook for 1 minute without browning.",
      "Add 15–30 ml oil and sauté for 8 min, then add .",
    ]) {
      assert.equal(isCleanRewrittenTargetText(original, broken, chopped), false, broken);
    }
    const addOriginal =
      "Add 20 ml olive oil and the chopped onions and garlic, and sauté for 2 min.";
    for (const broken of [
      "Add 20 ml olive oil and add and sauté for 2 min.",
      "Add 20 ml olive oil and sauté the for 2 min.",
      "Add 20 ml olive oil and stir in the and cook for 2 min.",
      "Add 20 ml olive oil and sauté for 2 min and add.",
    ]) {
      assert.equal(isCleanRewrittenTargetText(addOriginal, broken, chopped), false, broken);
    }
    assert.equal(
      isCleanRewrittenTargetText(addOriginal, "Add 20 ml olive oil and sauté for 2 min.", chopped),
      true
    );
  });
});

describe("set-aside regressions from stored battery30 conversions", () => {
  const fixturePath = join(
    dirname(fileURLToPath(import.meta.url)),
    "data",
    "repairs-set-aside-r6.json"
  );
  const fixtures = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    schemaVersion: number;
    cases: Array<{
      label: string;
      model: ThermomixModel;
      recipe: TestRecipe;
      convertedSteps: ThermomixStepSetting[];
      expected: {
        step0: { text: string; note: string | null; reordered: boolean | null };
        step1: { text: string; subSteps: string[] | null };
      };
    }>;
  };

  it("strips needless set-asides exactly as f5b0e16 did on every regressed battery30 case", () => {
    for (const fixture of fixtures.cases) {
      const result = applyDeterministicRepairs(
        fixture.model,
        fixture.recipe,
        fixture.convertedSteps
      ).steps;
      const prep = result[0]!;
      const next = result[1]!;
      assert.equal(prep.text, fixture.expected.step0.text, fixture.label);
      assert.equal(prep.note ?? null, fixture.expected.step0.note, fixture.label);
      assert.equal(prep.reordered ?? null, fixture.expected.step0.reordered, fixture.label);
      assert.doesNotMatch(prep.text ?? "", /set aside|reserve/i, fixture.label);
      assert.equal(next.text, fixture.expected.step1.text, fixture.label);
      assert.deepEqual(
        next.subSteps?.map((sub) => sub.text) ?? null,
        fixture.expected.step1.subSteps,
        fixture.label
      );
      assert.doesNotMatch(next.text ?? "", /and add and|and and/i, fixture.label);
    }
  });

  it("keeps a genuine deferred set-aside when the garlic is added after the onions soften", () => {
    const recipe: TestRecipe = {
      title: "Tomato soup",
      servings: 4,
      ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
      steps: [
        "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
        "Soften the onion and garlic. Heat the oil, add the onions and cook until soft, then add the garlic and cook briefly.",
      ],
    };
    const steps = [
      step(0, "Peel and finely chop 50 g garlic, then dice 300 g onions and set aside.", {
        techniqueId: "chop_fine",
        reordered: true,
        sourceStepIndexes: [0],
        ingredientRefs: [0, 1],
        timeSec: 3,
        speed: "7",
      }),
      step(
        1,
        "Add 15–30 ml oil and sauté the onions for 8 min, then add the garlic and cook for 1 minute without browning.",
        {
          techniqueId: "saute",
          timeSec: 480,
          temperature: 120,
          speed: "1",
          reverse: true,
          sourceStepIndexes: [1],
          ingredientRefs: [0, 1, 2],
        }
      ),
    ];
    const out = repairSameBowlSetAside(recipe, steps).steps;
    assert.match(out[0]!.text ?? "", /set aside/i);
    assert.equal(out[0]!.reordered, true);
    assert.match(out[1]!.text ?? "", /onions/);
    assert.match(out[1]!.text ?? "", /garlic/);
  });
});

describe("split a combined chop when an aromatic is added later", () => {
  const tomatoRecipe: TestRecipe = {
    title: "Tomato soup",
    servings: 4,
    ingredients: [
      ing(50, "g", "garlic"),
      ing(300, "g", "onions"),
      ing(1, "tbsp", "oil"),
      ing(50, "g", "tomato paste"),
    ],
    steps: [
      "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
      "Soften the onion and garlic. Heat the oil, add the onions and cook until soft, then add the garlic and cook briefly.",
      "Stir in the tomato paste and cook.",
    ],
  };
  const tomatoSteps = (): ThermomixStepSetting[] => [
    step(0, "Peel and finely chop 50 g garlic, then dice 300 g onions and set aside.", {
      techniqueId: "chop_fine",
      reordered: true,
      sourceStepIndexes: [0],
      ingredientRefs: [0, 1],
      timeSec: 3,
      speed: "7",
      reverse: false,
      note: "Prepare the garlic and onions first in the empty bowl.",
      flags: [],
    }),
    step(
      1,
      "Heat 20–40 ml oil, add the diced onions (300 g) and sauté for 8 min until soft and translucent, then add the chopped garlic and cook for 1 minute without browning.",
      {
        techniqueId: "saute",
        timeSec: 480,
        temperature: 120,
        speed: "1",
        reverse: true,
        sourceStepIndexes: [1],
        ingredientRefs: [1, 2, 0],
        flags: [],
      }
    ),
    step(2, "Stir in 50 g tomato paste and cook for 2 min.", {
      techniqueId: "saute",
      timeSec: 120,
      temperature: 120,
      speed: "1",
      reverse: true,
      sourceStepIndexes: [2],
      ingredientRefs: [3],
      flags: [],
    }),
  ];

  it("chops and sets aside the garlic first, then chops the onions with no set-aside", () => {
    const input = tomatoSteps();
    const out = applyDeterministicRepairs("TM7", tomatoRecipe, input).steps;
    assert.equal(out.length, 4);
    assert.equal(out[0]!.text, "Peel and finely chop 50 g garlic and set aside.");
    assert.equal(out[0]!.techniqueId, "chop_fine");
    assert.equal(out[0]!.timeSec, 3);
    assert.equal(out[0]!.speed, "7");
    assert.equal(out[0]!.reverse, false);
    assert.equal(out[0]!.reordered, true);
    assert.deepEqual(out[0]!.sourceStepIndexes, [0]);
    assert.deepEqual(out[0]!.ingredientRefs, [0]);
    assert.equal(out[0]!.note, undefined);
    assert.equal(out[1]!.text, "Dice 300 g onions.");
    assert.equal(out[1]!.techniqueId, "chop_fine");
    assert.equal(out[1]!.timeSec, 3);
    assert.equal(out[1]!.speed, "5");
    assert.equal(out[1]!.reverse, false);
    assert.equal(out[1]!.reordered, undefined);
    assert.deepEqual(out[1]!.sourceStepIndexes, [0]);
    assert.deepEqual(out[1]!.ingredientRefs, [1]);
    assert.doesNotMatch(out[1]!.text ?? "", /set aside/i);
    assert.equal(
      out[2]!.text,
      "Heat 20–40 ml oil, add the diced onions (300 g) and sauté for 8 min until soft and translucent, then add the chopped garlic and cook for 1 minute without browning."
    );
    assert.deepEqual(out[2]!.sourceStepIndexes, [1]);
    assert.match(out[2]!.text ?? "", /onions/);
    assert.match(out[2]!.text ?? "", /garlic/);
    assert.doesNotMatch(out[2]!.text ?? "", /and add and|and and/i);
    assert.deepEqual(
      out.map((s) => s.stepIndex),
      [0, 1, 2, 3]
    );
    assert.deepEqual(out[3]!.sourceStepIndexes, [2]);
  });

  it("is idempotent when run again on the split steps", () => {
    const once = applyDeterministicRepairs("TM7", tomatoRecipe, tomatoSteps()).steps;
    const twice = applyDeterministicRepairs("TM7", tomatoRecipe, once).steps;
    assert.equal(twice.length, once.length);
    assert.deepEqual(
      twice.map((s) => s.text),
      once.map((s) => s.text)
    );
  });

  it("leaves combined chops that are not safely splittable unchanged", () => {
    const unchangedCases: Array<{
      name: string;
      recipe: TestRecipe;
      steps: ThermomixStepSetting[];
    }> = [
      {
        name: "garlic butter (mixing target, one ingredient)",
        recipe: {
          title: "Garlic butter",
          servings: 2,
          ingredients: [ing(2, "clove", "garlic"), ing(100, "g", "butter")],
          steps: ["Chop garlic finely.", "Mix garlic into softened butter until combined."],
        },
        steps: [
          step(0, "Chop 2 cloves garlic finely and set aside.", {
            techniqueId: "chop_fine",
            reordered: true,
            sourceStepIndexes: [0],
            ingredientRefs: [0],
            timeSec: 3,
            speed: "7",
          }),
          step(1, "Mix the chopped garlic into 100 g softened butter until combined.", {
            techniqueId: "mix_combine",
            sourceStepIndexes: [1],
            ingredientRefs: [0, 1],
            timeSec: 20,
            speed: "3",
          }),
        ],
      },
      {
        name: "cream of onion soup (aromatics cooked together straight away)",
        recipe: {
          title: "Cream of onion soup",
          servings: 4,
          ingredients: [
            ing(4, "", "yellow onions"),
            ing(4, "clove", "garlic"),
            ing(2, "", "jalapeños"),
          ],
          steps: ["Chop onions, garlic and jalapeños.", "Sauté them in butter."],
        },
        steps: [
          step(0, "Chop 4 yellow onions, 4 cloves garlic, and 2 sliced jalapeños and set aside.", {
            techniqueId: "chop_fine",
            sourceStepIndexes: [0],
            ingredientRefs: [0, 1, 2],
            timeSec: 3,
            speed: "7",
          }),
          step(
            1,
            "Melt butter, add the chopped onions, garlic and jalapeños, and sauté for 15 minutes.",
            {
              techniqueId: "saute",
              timeSec: 900,
              temperature: 120,
              speed: "1",
              reverse: true,
              sourceStepIndexes: [1],
              ingredientRefs: [0, 1, 2],
            }
          ),
        ],
      },
      {
        name: "shared chop wording without a prep verb cannot be split cleanly",
        recipe: {
          title: "Tomato soup",
          servings: 4,
          ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
          steps: ["Prepare garlic and onions.", "Sauté onions then add garlic."],
        },
        steps: [
          step(0, "Prepare 50 g garlic and 300 g onions and set aside.", {
            techniqueId: "chop_fine",
            sourceStepIndexes: [0],
            ingredientRefs: [0, 1],
            timeSec: 3,
            speed: "7",
          }),
          step(
            1,
            "Add 15–30 ml oil and sauté the onions for 8 min, then add the garlic and cook for 1 minute.",
            {
              techniqueId: "saute",
              sourceStepIndexes: [1],
              ingredientRefs: [0, 1, 2],
            }
          ),
        ],
      },
      {
        name: "shared chop verb with 'together' cannot be split cleanly",
        recipe: {
          title: "Tomato soup",
          servings: 4,
          ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
          steps: ["Chop garlic and onions together.", "Sauté onions then add garlic."],
        },
        steps: [
          step(0, "Chop 50 g garlic and 300 g onions together and set aside.", {
            techniqueId: "chop_fine",
            sourceStepIndexes: [0],
            ingredientRefs: [0, 1],
            timeSec: 3,
            speed: "7",
          }),
          step(
            1,
            "Add 15–30 ml oil and sauté the onions for 8 min, then add the garlic and cook for 1 minute.",
            {
              techniqueId: "saute",
              sourceStepIndexes: [1],
              ingredientRefs: [0, 1, 2],
            }
          ),
        ],
      },
      {
        name: "deferred ingredient is not an aromatic",
        recipe: {
          title: "Onion and celery soup",
          servings: 4,
          ingredients: [ing(300, "g", "onions"), ing(100, "g", "celery"), ing(1, "tbsp", "oil")],
          steps: ["Chop onion and celery.", "Sauté onion then add celery."],
        },
        steps: [
          step(0, "Chop 300 g onions and 100 g celery and set aside.", {
            techniqueId: "chop_fine",
            sourceStepIndexes: [0],
            ingredientRefs: [0, 1],
            timeSec: 3,
            speed: "7",
          }),
          step(
            1,
            "Add 15–30 ml oil and sauté the onions for 8 min, then add the celery and cook for 2 minutes.",
            {
              techniqueId: "saute",
              sourceStepIndexes: [1],
              ingredientRefs: [0, 1, 2],
            }
          ),
        ],
      },
    ];
    for (const item of unchangedCases) {
      const out = splitDeferredAromaticPrepSteps(item.recipe, item.steps);
      assert.equal(out.length, item.steps.length, item.name);
      assert.deepEqual(
        out.map((s) => s.text),
        item.steps.map((s) => s.text),
        item.name
      );
      assert.deepEqual(
        out.map((s) => s.stepIndex),
        item.steps.map((s) => s.stepIndex),
        item.name
      );
    }
  });
});

describe("set-aside round 7 shared-verb splits and truncated step repair", () => {
  const fixturePath = join(
    dirname(fileURLToPath(import.meta.url)),
    "data",
    "repairs-set-aside-r7.json"
  );
  const fixtures = JSON.parse(readFileSync(fixturePath, "utf8")) as {
    tomatoRecipe: TestRecipe;
    tomatoRuns: Record<string, { model: ThermomixModel; steps: ThermomixStepSetting[] }>;
    garlicRecipe: TestRecipe;
    garlicRuns: Record<string, { model: ThermomixModel; steps: ThermomixStepSetting[] }>;
    n24Recipe: TestRecipe;
    n24Battery31: {
      model: ThermomixModel;
      steps: ThermomixStepSetting[];
      fullInputSteps: ThermomixStepSetting[];
    };
    n24Rerun1: {
      model: ThermomixModel;
      steps: ThermomixStepSetting[];
      fullInputSteps: ThermomixStepSetting[];
    };
  };

  for (const run of ["run2", "run3"] as const) {
    it(`splits the shared-verb combined garlic/onion chop from saved Tomato Soup ${run}`, () => {
      const saved = fixtures.tomatoRuns[run]!;
      const out = applyDeterministicRepairs(saved.model, fixtures.tomatoRecipe, saved.steps).steps;
      assert.equal(out.length, saved.steps.length + 1);
      assert.equal(out[0]!.text, "By hand: Peel the garlic and the onions.");
      const garlic = out[1]!;
      assert.equal(garlic.text, "Chop 50 g garlic finely and set aside.");
      assert.equal(garlic.techniqueId, "chop_fine");
      assert.equal(garlic.timeSec, 3);
      assert.equal(garlic.speed, "7");
      assert.equal(garlic.reverse, false);
      assert.equal(garlic.reordered, true);
      assert.deepEqual(garlic.ingredientRefs, [0]);
      assert.deepEqual(garlic.sourceStepIndexes, [0]);
      assert.equal(
        garlic.cleaningNote,
        "Place the simmering basket on the lid instead of the measuring cup as a splash guard."
      );
      assert.ok(
        garlic.flags?.some((flag) =>
          flag.message.includes("Split the combined chop so garlic is chopped first")
        )
      );
      const onion = out[2]!;
      assert.equal(onion.text, "Chop 300 g onions into dice.");
      assert.equal(
        onion.techniqueId,
        saved.steps[1]!.techniqueId === "chop_coarse" ? "chop_coarse" : "chop_fine"
      );
      assert.equal(onion.timeSec, 3);
      assert.equal(onion.speed, "5");
      assert.equal(onion.reverse, false);
      assert.equal(onion.reordered, undefined);
      assert.doesNotMatch(onion.text ?? "", /set aside|reserve/i);
      assert.deepEqual(onion.ingredientRefs, [1]);
      assert.deepEqual(onion.sourceStepIndexes, [0]);
      const saute = out[3]!;
      assert.equal(saute.techniqueId, "saute");
      assert.equal(saute.text, saved.steps[2]!.text);
      assert.match(saute.text ?? "", /add the diced onions \(300 g\) and sauté for 8 minutes/);
      assert.match(saute.text ?? "", /then add the finely chopped garlic and cook for 1 minute/);
      assert.deepEqual(saute.sourceStepIndexes, [1]);
      assert.doesNotMatch(saute.text ?? "", /and add and|and and/i);
    });
  }

  it("keeps the already-split Tomato Soup run 1 output unchanged", () => {
    const saved = fixtures.tomatoRuns.run1!;
    const out = applyDeterministicRepairs(saved.model, fixtures.tomatoRecipe, saved.steps).steps;
    assert.deepEqual(out, saved.steps);
  });

  it("splits reversed shared-verb order with the deferred garlic first", () => {
    const recipe: TestRecipe = {
      title: "Tomato soup",
      servings: 4,
      ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
      steps: ["Chop onions and garlic.", "Sauté onions then add garlic."],
    };
    const input = [
      step(0, "Chop 300 g onions into dice and 50 g garlic finely and set aside.", {
        techniqueId: "chop_coarse",
        reordered: true,
        sourceStepIndexes: [0],
        ingredientRefs: [0, 1],
        timeSec: 3,
        speed: "7",
      }),
      step(
        1,
        "Heat 15–30 ml oil, add the onions and sauté for 8 min until soft, then add the garlic and cook for 1 minute.",
        {
          techniqueId: "saute",
          timeSec: 480,
          temperature: 120,
          speed: "1",
          reverse: true,
          sourceStepIndexes: [1],
          ingredientRefs: [0, 1, 2],
        }
      ),
    ];
    const out = splitDeferredAromaticPrepSteps(recipe, input);
    assert.equal(out.length, 3);
    assert.equal(out[0]!.text, "Chop 50 g garlic finely and set aside.");
    assert.equal(out[0]!.techniqueId, "chop_fine");
    assert.equal(out[0]!.timeSec, 3);
    assert.equal(out[0]!.speed, "7");
    assert.equal(out[0]!.reordered, true);
    assert.deepEqual(out[0]!.ingredientRefs, [0]);
    assert.equal(out[1]!.text, "Chop 300 g onions into dice.");
    assert.equal(out[1]!.techniqueId, "chop_coarse");
    assert.equal(out[1]!.reordered, undefined);
    assert.doesNotMatch(out[1]!.text ?? "", /set aside/i);
    assert.deepEqual(out[1]!.ingredientRefs, [1]);
    assert.equal(out[2]!.text, input[1]!.text);
  });

  it("keeps garlic butter unchanged through full deterministic repairs", () => {
    for (const run of ["run1", "run2"] as const) {
      const saved = fixtures.garlicRuns[run]!;
      const out = applyDeterministicRepairs(saved.model, fixtures.garlicRecipe, saved.steps).steps;
      assert.deepEqual(out, saved.steps, run);
      assert.equal(out[0]!.text, "Chop 2 cloves garlic finely.");
      assert.equal(
        out[1]!.text,
        "Mix the chopped garlic into 100 g softened butter until combined."
      );
      assert.doesNotMatch(out[0]!.text ?? "", /set aside/i);
    }
  });

  it("preserves the full Spoon mince assembly and baking step from saved N24 battery31 input", () => {
    const saved = fixtures.n24Battery31;
    const full = applyDeterministicRepairs(
      saved.model,
      fixtures.n24Recipe,
      saved.fullInputSteps
    ).steps;
    const assembly = full.find((item) => /Spoon/i.test(item.text ?? ""));
    assert.equal(
      assembly?.text,
      "Spoon the cooked mince into a dish, top with the mash and grated cheese, bake at 200°C for 25 minutes."
    );
    assert.doesNotMatch(assembly?.text ?? "", /^Spoon the cooked\.?$/);
    assert.match(assembly?.text ?? "", /mince into a dish/i);
    assert.match(assembly?.text ?? "", /mash and grated cheese/i);
    assert.match(assembly?.text ?? "", /bake at 200°C for 25 minutes/i);
    const restored = applyDeterministicRepairs(saved.model, fixtures.n24Recipe, saved.steps).steps;
    const restoredAssembly = restored.find((item) => /Spoon/i.test(item.text ?? ""));
    assert.equal(
      restoredAssembly?.text,
      "Spoon mince into a dish, top with mash and grated cheese, bake at 200°C for 25 minutes."
    );
    assert.ok(
      restoredAssembly?.flags?.some((flag) =>
        flag.message.includes("Restored the complete original step text")
      )
    );
  });

  it("keeps the full onion and carrot prep step from saved N24 rerun 1 input", () => {
    const saved = fixtures.n24Rerun1;
    const full = applyDeterministicRepairs(
      saved.model,
      fixtures.n24Recipe,
      saved.fullInputSteps
    ).steps;
    const prep = full.find((item) => /Peel and chop 1 onion/i.test(item.text ?? ""));
    assert.equal(
      prep?.text,
      "Empty the bowl into a clean bowl and rinse the mixing bowl. Peel and chop 1 onion and 2 carrots for the topping."
    );
    assert.doesNotMatch(prep?.text ?? "", /Peel and\.$/);
    const assembly = full.find((item) => /bake at 200°C/i.test(item.text ?? ""));
    assert.match(assembly?.text ?? "", /spoon 500 g mince into a dish/i);
    assert.match(assembly?.text ?? "", /top with the mash and grated cheese/i);
    assert.match(assembly?.text ?? "", /bake at 200°C for 25 minutes/i);
  });

  it("does not split aromatic and other ingredients cooked together straight away", () => {
    const recipe: TestRecipe = {
      title: "Pumpkin soup",
      servings: 4,
      ingredients: [ing(1, "", "onion"), ing(1, "", "leek"), ing(1, "tbsp", "oil")],
      steps: ["Chop onion and leek.", "Sauté onion and leek in oil."],
    };
    const input = [
      step(0, "Chop 1 onion and 1 leek and set aside.", {
        techniqueId: "chop_coarse",
        reordered: true,
        sourceStepIndexes: [0],
        ingredientRefs: [0, 1],
        timeSec: 5,
        speed: "5",
      }),
      step(1, "Heat 20 ml oil, add the chopped onion and leek and sauté for 5 minutes.", {
        techniqueId: "saute",
        sourceStepIndexes: [1],
        ingredientRefs: [0, 1, 2],
      }),
    ];
    const out = splitDeferredAromaticPrepSteps(recipe, input);
    assert.deepEqual(
      out.map((item) => item.text),
      input.map((item) => item.text)
    );
  });
});

describe("same-bowl rewrite safety for battery27 regressions", () => {
  const cases: Array<{
    name: string;
    baseline: string;
    broken: string;
    chopped: Ingredient[];
    expected?: string;
  }> = [
    {
      name: "B25 Cream of Onion Soup",
      baseline:
        "Melt 73 g butter, add 4 quartered and thinly sliced yellow onions, 1–2 sliced jalapeños and 4 diced garlic cloves, and sauté for 15 minutes until the onions are very soft and fragrant.",
      broken:
        "Melt 73 g butter and Add ños and garlic and sauté for 15 minutes until very soft and fragrant.",
      chopped: [
        ing(4, "", "yellow onions (quartered and thinly sliced)"),
        ing(4, "clove", "garlic, diced"),
        ing(1, "", "jalapeno sliced"),
      ],
    },
    {
      name: "B10 Lasagna",
      baseline:
        "Heat 20 ml olive oil, add the chopped onion, carrot, celery and garlic, and sauté for 10 minutes until softened and sweet without browning.",
      broken:
        "Add 20 ml olive oil and Add celery and sauté for 10 minutes until softened and sweet without browning.",
      chopped: [
        ing(1, "", "onion"),
        ing(1, "", "carrot"),
        ing(1, "", "celery stick"),
        ing(2, "clove", "garlic"),
      ],
      expected:
        "Add 20 ml olive oil and sauté for 10 minutes until softened and sweet without browning.",
    },
    {
      name: "B16 French Onion Soup",
      baseline:
        "Melt 100 g unsalted butter, add the chopped onions, and sauté for 50 minutes, stirring occasionally until the onions are deep golden and sweet.",
      broken:
        "Melt 100 g unsalted butter and Add caramelise at 120 °C, reverse, speed 1 for 50 minutes until deep golden and sweet.",
      chopped: [ing(1.25, "kg", "brown yellow onions")],
    },
    {
      name: "battery23 B19 Classic chicken soup",
      baseline:
        "Add the chopped onions, parsley and garlic, 40 ml soy sauce, and 60 ml fresh lemon juice, and sauté for 8 minutes. Then add the chicken, 5 celery sticks cut into 1 cm pieces.",
      broken:
        "Add parsley, 60 ml fresh lemon juice, 40 ml soy sauce and sauté for 8 min until are soft.",
      chopped: [
        ing(2, "", "brown onions"),
        ing(2, "cup", "loosely packed fresh continental parsley leaves"),
        ing(4, "clove", "garlic"),
      ],
    },
    {
      name: "battery23 B16 French Onion Soup salt stage",
      baseline:
        "Salt, 20 min: Add salt, and cook for a further 20 min, stirring more regularly, until onions are deep golden and sweet.",
      broken:
        "Salt, 20 min: Add salt and cook for a further 20 min and stirring more regularly, until are deep golden and sweet.",
      chopped: [ing(1.25, "kg", "brown yellow onions")],
    },
    {
      name: "battery19 B26 Broccoli Cheese Soup step 5",
      baseline:
        "Add half of the chopped broccoli florets to the bowl, stir, cook for 5 min until bright green, then blend the soup gradually at speed 1 for 30 seconds until completely smooth.",
      broken:
        "Add half of the chopped broccoli florets to the bowl, stir and and cook for 5 minutes until bright green.",
      chopped: [ing(2, "lb", "broccoli with stalks (3 large or 4 medium)")],
    },
  ];

  it("rejects broken battery27 rewrites and falls back to unchanged or clean text", () => {
    for (const item of cases) {
      const out = rewriteTargetWithoutChoppedIngredients(item.baseline, item.chopped);
      assert.notEqual(out, item.broken, item.name);
      assert.doesNotMatch(
        out,
        / ños| and Add |until are|and and| , |\s{2,}|Until are|\bAdd\b.*\bAdd\b/,
        item.name
      );
      assert.ok(
        out === item.baseline || isCleanRewrittenTargetText(item.baseline, out, item.chopped),
        `${item.name}: ${out}`
      );
      if (item.expected) assert.equal(out, item.expected, item.name);
    }
    assert.equal(
      rewriteTargetWithoutChoppedIngredients(cases[0]!.baseline, cases[0]!.chopped),
      cases[0]!.baseline
    );
    assert.equal(
      rewriteTargetWithoutChoppedIngredients(cases[2]!.baseline, cases[2]!.chopped),
      cases[2]!.baseline
    );
  });

  it("handles accented names, descriptors before ingredients, lists and doneness phrases without broken text", () => {
    const variants: Array<[string, Ingredient[]]> = [
      [
        "Add the chopped jalapeños and 30 ml purée, and sauté for 2 min.",
        [ing(1, "", "sliced jalapeños"), ing(30, "ml", "purée")],
      ],
      [
        "Heat the oil, add 2 thinly sliced yellow onions and 4 diced garlic cloves, and sauté for 5 minutes until the onions are soft.",
        [ing(2, "", "yellow onions"), ing(4, "clove", "garlic, diced")],
      ],
      [
        "Add the chopped onion, carrot, celery and garlic and sauté for 10 minutes.",
        [
          ing(1, "", "onion"),
          ing(1, "", "carrot"),
          ing(1, "", "celery"),
          ing(2, "clove", "garlic"),
        ],
      ],
      [
        "Melt 50 g butter, add the finely chopped onions, leeks, celery and carrots, and cook for 15 minutes until the onions are translucent.",
        [ing(1, "", "onions"), ing(1, "", "leeks"), ing(2, "", "celery"), ing(2, "", "carrots")],
      ],
      [
        "Add the chopped broccoli florets to the bowl, stir and cook for 5 minutes until bright green.",
        [ing(2, "lb", "broccoli with stalks")],
      ],
    ];
    for (const [text, chopped] of variants) {
      const out = rewriteTargetWithoutChoppedIngredients(text, chopped);
      assert.ok(
        out === text || isCleanRewrittenTargetText(text, out, chopped),
        `${text} -> ${out}`
      );
      assert.doesNotMatch(
        out,
        / ños| and Add |until are|and and| , |\s{2,}|^\s*[,.;]|[,;]\s*$/,
        `${text} -> ${out}`
      );
    }
  });

  it("leaves a sub-step unchanged when its rewrite is not clean", () => {
    const recipe: TestRecipe = {
      title: "Onion soup",
      servings: 4,
      ingredients: [ing(300, "g", "onions"), ing(1, "tbsp", "oil")],
      steps: ["Chop the onions and set aside.", "Heat the oil and sauté the onions."],
    };
    const steps = [
      step(0, "Chop 300 g onions and set aside.", {
        techniqueId: "chop_fine",
        ingredientRefs: [0],
        reordered: true,
      }),
      step(1, "Heat the oil.", {
        techniqueId: "saute",
        ingredientRefs: [1],
        subSteps: [
          {
            techniqueId: "saute",
            timeSec: 120,
            text: "Add the chopped onions and sauté for 2 minutes until the onions are soft.",
            flags: [],
          },
        ],
      }),
    ];
    const out = repairSameBowlSetAside(recipe, steps).steps;
    assert.doesNotMatch(out[0]!.text ?? "", /set aside/i);
    assert.equal(
      out[1]!.subSteps![0]!.text,
      "Add the chopped onions and sauté for 2 minutes until the onions are soft."
    );
  });
});

describe("set_aside_unused warnings and missing source ingredients", () => {
  it("does not warn for reordered pesto prep that never set food aside", () => {
    const recipe: TestRecipe = {
      title: "Basil pesto",
      servings: 4,
      ingredients: [
        ing(60, "g", "basil leaves"),
        ing(40, "g", "pine nuts"),
        ing(1, "clove", "garlic"),
        ing(40, "g", "parmesan"),
        ing(80, "ml", "olive oil"),
      ],
      steps: [
        "Blitz the basil, pine nuts, garlic and parmesan until finely chopped.",
        "Add the olive oil and blend.",
      ],
    };
    const steps = [
      step(
        0,
        "Blitz 60 g basil leaves, 40 g pine nuts, 1 clove garlic and 40 g parmesan together until finely chopped.",
        {
          techniqueId: "chop_fine",
          reordered: true,
          ingredientRefs: [0, 1, 2, 3],
        }
      ),
      step(1, "Add 80 ml olive oil and blend to a smooth paste.", {
        techniqueId: "blend_smooth",
        ingredientRefs: [0, 1, 2, 3, 4],
      }),
    ];
    const issues = auditPhysicalPlausibility(recipe, "TM7", steps);
    assert.equal(issues.filter((issue) => issue.code === "set_aside_unused").length, 0);
  });

  it("still warns when a genuine set-aside ingredient is never used, and tolerates later sub-steps", () => {
    const recipe: TestRecipe = {
      title: "Onion soup",
      servings: 4,
      ingredients: [ing(300, "g", "onions"), ing(1, "tbsp", "oil"), ing(500, "ml", "stock")],
      steps: ["Chop the onions and set aside.", "Heat the oil and simmer the stock."],
    };
    const unused = [
      step(0, "Chop 300 g onions and set aside.", {
        techniqueId: "chop_fine",
        reordered: true,
        ingredientRefs: [0],
      }),
      step(1, "Simmer 500 ml stock for 10 min.", {
        techniqueId: "simmer",
        ingredientRefs: [1, 2],
      }),
    ];
    const unusedIssues = auditPhysicalPlausibility(recipe, "TM7", unused);
    assert.equal(
      unusedIssues.filter(
        (issue) => issue.code === "set_aside_unused" && /onions/.test(issue.message)
      ).length,
      1
    );

    const viaSubStep = [
      step(0, "Chop 300 g onions and set aside.", {
        techniqueId: "chop_fine",
        reordered: true,
        ingredientRefs: [0],
      }),
      step(1, "Heat the oil.", {
        techniqueId: "saute",
        ingredientRefs: [1],
        subSteps: [
          {
            techniqueId: "saute",
            timeSec: 120,
            text: "Add the chopped onions and stir for 1 minute.",
            flags: [],
          },
        ],
      }),
    ];
    assert.equal(
      auditPhysicalPlausibility(recipe, "TM7", viaSubStep).filter(
        (issue) => issue.code === "set_aside_unused"
      ).length,
      0
    );
  });

  it("warns when an original step ingredient is missing from every converted step", () => {
    const recipe: TestRecipe = {
      title: "Tomato Soup",
      servings: 4,
      ingredients: [
        ing(50, "g", "garlic"),
        ing(300, "g", "onions"),
        ing(1, "tbsp", "oil"),
        ing(50, "g", "tomato paste"),
        ing(2, "can", "tinned tomatoes"),
        ing(2, "cup", "chicken stock"),
        ing(1, "tbsp", "sugar"),
        ing(0, "to_taste", "salt"),
        ing(0.5, "cup", "thickened cream"),
        ing(0.333, "cup", "finely grated Parmesan"),
        ing(1, "", "parsley or chives"),
        ing(1, "", "croutons (optional)"),
      ],
      steps: [
        "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
        "Soften the onion and garlic. Heat the oil in a large saucepan over medium heat. Add the onions and cook until soft. Add the garlic and cook for about 1 minute.",
        "Cook the tomato paste. Stir in the tomato paste and cook for 1–2 minutes.",
        "Add the tomatoes and stock. Pour in the tinned tomatoes and chicken stock. Stir in the sugar and a little salt.",
        "Simmer. Bring the soup to a gentle boil, then reduce the heat and simmer uncovered for 20–25 minutes.",
        "Blend until smooth. Take the saucepan off the heat and blend with a stick blender until smooth.",
        "Finish with cream and Parmesan. Return the soup to low heat. Stir in the thickened cream and Parmesan until combined and warmed through.",
        "Serve. Ladle into bowls and add extra Parmesan or a swirl of cream, if you like, with parsley or chives and croutons (optional).",
      ],
    };
    const steps = [
      step(0, "Peel and finely chop 50 g garlic, and dice 300 g onions.", {
        techniqueId: "chop_fine",
        sourceStepIndexes: [0],
        ingredientRefs: [0, 1],
      }),
      step(1, "Add 20 ml olive oil and sauté for 2 min until soft and translucent.", {
        techniqueId: "saute",
        sourceStepIndexes: [1, 2],
        ingredientRefs: [1, 0, 2],
      }),
      step(
        2,
        "Pour in the tinned tomatoes and chicken stock, and stir in the sugar and a little salt.",
        {
          techniqueId: "mix_combine",
          sourceStepIndexes: [3],
          ingredientRefs: [4, 5, 6, 7],
        }
      ),
      step(3, "Simmer uncovered for 25 min.", {
        techniqueId: "simmer",
        sourceStepIndexes: [4],
        ingredientRefs: [4, 5],
      }),
      step(4, "Blend until smooth.", {
        techniqueId: "blend_smooth",
        sourceStepIndexes: [5],
        ingredientRefs: [4, 5, 6],
      }),
      step(5, "Stir in the thickened cream and Parmesan until warmed through.", {
        techniqueId: "mix_combine",
        sourceStepIndexes: [6],
        ingredientRefs: [8, 9],
      }),
      step(6, "Ladle into bowls and add extra Parmesan or a swirl of cream.", {
        techniqueId: "manual_offmachine",
        sourceStepIndexes: [7],
        ingredientRefs: [9, 8],
      }),
    ];
    const issues = auditPhysicalPlausibility(recipe, "TM7", steps);
    const missing = issues.filter((issue) => issue.code === "ingredient_missing");
    assert.equal(missing.filter((issue) => /tomato paste/.test(issue.message)).length, 1);
    assert.equal(missing.find((issue) => /tomato paste/.test(issue.message))?.stepIndex, 1);
    assert.equal(
      missing.filter((issue) => /parsley or chives|croutons/.test(issue.message)).length,
      0
    );
  });

  it("flags tomato paste kept only in ingredientRefs and a note on the mapped sauté step", () => {
    const recipe: TestRecipe = {
      title: "Tomato Soup",
      servings: 4,
      ingredients: [
        ing(50, "g", "garlic"),
        ing(300, "g", "onions"),
        ing(1, "tbsp", "olive oil"),
        ing(50, "g", "tomato paste"),
        ing(2, "can", "tinned tomatoes"),
        ing(2, "cup", "chicken stock"),
        ing(1, "tbsp", "sugar"),
        ing(0, "to_taste", "salt"),
        ing(0.5, "cup", "thickened cream"),
        ing(0.333, "cup", "finely grated Parmesan"),
      ],
      steps: [
        "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
        "Soften the onion and garlic. Heat the oil in a large saucepan over medium heat. Add the onions and cook for 6–8 minutes. Add the garlic and cook for about 1 minute.",
        "Cook the tomato paste. Stir in the tomato paste and cook for 1–2 minutes.",
        "Add the tomatoes and stock. Pour in the tinned tomatoes and chicken stock. Stir in the sugar and a little salt.",
        "Simmer. Bring the soup to a gentle boil, then reduce the heat and simmer uncovered for 20–25 minutes.",
        "Blend until smooth. Take the saucepan off the heat and blend with a stick blender until smooth.",
        "Finish with cream and Parmesan. Return the soup to low heat. Stir in the thickened cream and Parmesan until warmed through.",
        "Serve. Ladle into bowls and add extra Parmesan or a swirl of cream, if you like.",
      ],
    };
    const steps = [
      step(0, "Peel and finely chop 50 g garlic, and dice 300 g onions.", {
        techniqueId: "chop_fine",
        sourceStepIndexes: [0],
        ingredientRefs: [0, 1],
      }),
      step(1, "Add 20 ml olive oil and sauté for 2 min.", {
        techniqueId: "saute",
        sourceStepIndexes: [1, 2],
        ingredientRefs: [1, 0, 2, 3],
        note: "Sauté onions and garlic, then add tomato paste and cook for 1–2 minutes.",
      }),
      step(2, "Add 2 cans tinned tomatoes, 500 ml chicken stock, 17 g sugar and a little salt.", {
        techniqueId: "simmer",
        sourceStepIndexes: [3, 4],
        ingredientRefs: [4, 5, 6, 7],
      }),
      step(3, "Blend the soup until smooth.", {
        techniqueId: "blend_smooth",
        sourceStepIndexes: [5],
      }),
      step(4, "Stir in 125 ml thickened cream and 53 g finely grated Parmesan.", {
        techniqueId: "mix_combine",
        sourceStepIndexes: [6],
        ingredientRefs: [8, 9],
      }),
      step(5, "Ladle into bowls and add extra Parmesan or a swirl of cream.", {
        techniqueId: "manual_offmachine",
        sourceStepIndexes: [7],
      }),
    ];
    const missing = auditPhysicalPlausibility(recipe, "TM7", steps).filter(
      (issue) => issue.code === "ingredient_missing"
    );
    const paste = missing.find((issue) => /tomato paste/.test(issue.message));
    assert.ok(paste);
    assert.equal(paste.stepIndex, 1);
    assert.equal(
      paste.message,
      "Ingredient “tomato paste” from original step 3 is missing from the converted steps."
    );

    const withSubStep = steps.map((item) =>
      item.stepIndex === 2
        ? {
            ...item,
            subSteps: [
              {
                techniqueId: "simmer" as const,
                timeSec: 60,
                text: "Stir in 50 g tomato paste and cook for 1 minute.",
                flags: [],
              },
            ],
          }
        : item
    );
    assert.equal(
      auditPhysicalPlausibility(recipe, "TM7", withSubStep).filter(
        (issue) => issue.code === "ingredient_missing" && /tomato paste/.test(issue.message)
      ).length,
      0
    );
  });

  it("matches missing-ingredient names by Unicode-aware head noun and plural forms", () => {
    const recipe: TestRecipe = {
      title: "Salsa",
      servings: 2,
      ingredients: [
        ing(2, "", "jalapeños"),
        ing(3, "", "tomatoes"),
        ing(2, "", "onions"),
        ing(1, "cup", "basil leaves"),
        ing(2, "tbsp", "purée"),
      ],
      steps: ["Combine the jalapeños, tomatoes, onions, basil leaves and purée."],
    };
    const steps = [
      step(0, "Combine 2 jalapeno, 3 tomato, 2 onion and basil leaf with 2 tbsp puree.", {
        techniqueId: "mix_combine",
        sourceStepIndexes: [0],
      }),
    ];
    const missing = auditPhysicalPlausibility(recipe, "TM7", steps).filter(
      (issue) => issue.code === "ingredient_missing"
    );
    assert.equal(missing.length, 0);
  });

  it("ignores optional, serving and alternative ingredients when reporting missing ingredients", () => {
    const recipe: TestRecipe = {
      title: "Toast",
      servings: 2,
      ingredients: [
        ing(2, "", "bread"),
        ing(1, "", "parsley to serve"),
        ing(1, "garnish", "chives"),
        ing(1, "", "butter or oil"),
        ing(1, "", "sesame seeds (optional)"),
      ],
      steps: [
        "Toast the bread.",
        "Brush with butter or oil and scatter with sesame seeds (optional).",
        "Serve with parsley to serve and chives.",
      ],
    };
    const steps = [
      step(0, "Toast 2 slices bread.", {
        techniqueId: "manual_offmachine",
        sourceStepIndexes: [0],
      }),
    ];
    const missing = auditPhysicalPlausibility(recipe, "TM7", steps).filter(
      (issue) => issue.code === "ingredient_missing"
    );
    assert.equal(missing.length, 0);
  });

  it("treats ingredients carried through a referred intermediate as present", () => {
    const cases: Array<{
      name: string;
      ingredient: Ingredient;
      sourceSteps: string[];
      convertedTexts: string[];
    }> = [
      {
        name: "marinated chicken",
        ingredient: ing(125, "ml", "plain yoghurt"),
        sourceSteps: ["Combine the yoghurt and chicken.", "Brown the chicken."],
        convertedTexts: ["Heat the ghee, add the marinated chicken and brown for 3 minutes."],
      },
      {
        name: "the sauce",
        ingredient: ing(1, "tbsp", "mustard"),
        sourceSteps: ["Whisk the mustard into the pan.", "Simmer until thick."],
        convertedTexts: ["Whisk the pan juices.", "Simmer the sauce until thick."],
      },
      {
        name: "the dough",
        ingredient: ing(7, "g", "yeast"),
        sourceSteps: ["Mix the yeast with the water.", "Knead to form a dough."],
        convertedTexts: ["Mix the water.", "Knead the dough for 5 minutes."],
      },
      {
        name: "the stuffing",
        ingredient: ing(1, "tsp", "sage"),
        sourceSteps: ["Stir the sage through the breadcrumbs.", "Spoon into the tray."],
        convertedTexts: ["Stir the breadcrumbs.", "Spoon the stuffing into the tray."],
      },
    ];
    for (const item of cases) {
      const recipe: TestRecipe = {
        title: "Test",
        servings: 2,
        ingredients: [item.ingredient],
        steps: item.sourceSteps,
      };
      const steps = item.convertedTexts.map((text, index) =>
        step(index, text, {
          techniqueId: "mix_combine",
          sourceStepIndexes: [index],
        })
      );
      const missing = auditPhysicalPlausibility(recipe, "TM7", steps).filter(
        (issue) => issue.code === "ingredient_missing"
      );
      assert.equal(missing.length, 0, item.name);
    }
  });
});

const dupRegress4Fixtures = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dup-regress4.fixtures.json"), "utf8")
) as Record<string, { recipe: TestRecipe; steps: ThermomixStepSetting[] }>;

describe("battery5 regression checks (dup-regress4)", () => {
  it("matches the coriander head noun in the real battery19/B21 output", () => {
    const fixture = dupRegress4Fixtures["battery19-B21"]!;
    const issues = auditPhysicalPlausibility(
      fixture.recipe,
      "TM7",
      fixture.steps,
      defaultThermomixAccessories("TM7")
    );
    assert.equal(issues.filter((issue) => issue.code === "ingredient_missing").length, 0);
    const missingSteps = fixture.steps.map((item) => ({
      ...item,
      text: (item.text ?? "").replace(/coriander/gi, "herbs"),
    }));
    assert.equal(
      auditPhysicalPlausibility(fixture.recipe, "TM7", missingSteps).filter(
        (issue) => issue.code === "ingredient_missing"
      ).length,
      1
    );
  });

  it("does not flag sauté as too wet when a simmer sub-step handles the liquid (battery19/B02)", () => {
    const fixture = dupRegress4Fixtures["battery19-B02"]!;
    const issues = auditPhysicalPlausibility(
      fixture.recipe,
      "TM7",
      fixture.steps,
      defaultThermomixAccessories("TM7")
    );
    assert.equal(
      issues.some((issue) => issue.code === "saute_too_wet"),
      false
    );
    const classicChicken = dupRegress4Fixtures["battery19-B19"]!;
    const chickenIssues = auditPhysicalPlausibility(
      classicChicken.recipe,
      "TM7",
      classicChicken.steps,
      defaultThermomixAccessories("TM7")
    );
    assert.equal(chickenIssues.filter((issue) => issue.code === "saute_too_wet").length, 1);
  });

  it("ignores negated set-aside wording in the real battery26/N21 note", () => {
    const fixture = dupRegress4Fixtures["battery26-N21"]!;
    const issues = auditPhysicalPlausibility(
      fixture.recipe,
      "TM7",
      fixture.steps,
      defaultThermomixAccessories("TM7")
    );
    assert.equal(issues.filter((issue) => issue.code === "set_aside_unused").length, 0);
    const noteOnly: TestRecipe = {
      title: "Garlic",
      servings: 2,
      ingredients: [ing(2, "clove", "garlic")],
      steps: ["Chop the garlic."],
    };
    const genuine = [
      step(0, "Chop 2 cloves garlic.", {
        techniqueId: "chop_fine",
        ingredientRefs: [0],
        note: "Set aside for later use.",
      }),
    ];
    assert.equal(
      auditPhysicalPlausibility(noteOnly, "TM7", genuine).filter(
        (issue) => issue.code === "set_aside_unused"
      ).length,
      1
    );
  });

  it("treats transferred herb oil used later as returned (stress-set/S50)", () => {
    const fixture = dupRegress4Fixtures["stress-set-S50"]!;
    const issues = auditPhysicalPlausibility(
      fixture.recipe,
      "TM7",
      fixture.steps,
      defaultThermomixAccessories("TM7")
    );
    assert.equal(issues.filter((issue) => issue.code === "set_aside_unused").length, 0);
    const recipe: TestRecipe = {
      title: "Transfer test",
      servings: 2,
      ingredients: [ing(1, "", "onion"), ing(500, "ml", "stock")],
      steps: ["Fry the onion and transfer to a jug.", "Simmer the stock."],
    };
    const steps = [
      step(0, "Fry 1 onion and transfer to a jug.", {
        techniqueId: "saute",
        ingredientRefs: [0],
      }),
      step(1, "Simmer 500 ml stock for 10 min.", {
        techniqueId: "simmer",
        ingredientRefs: [1],
      }),
    ];
    assert.equal(
      auditPhysicalPlausibility(recipe, "TM7", steps).filter(
        (issue) => issue.code === "set_aside_unused"
      ).length,
      1
    );
  });

  it("counts scatter over pasta to finish as serving parmesan in the same step (battery26/N03)", () => {
    const fixture = dupRegress4Fixtures["battery26-N03"]!;
    const steps = fixture.steps.map((item, index) =>
      index === 0 ? { ...item, note: "Grate the parmesan cheese finely and set aside." } : item
    );
    assert.equal(
      auditPhysicalPlausibility(fixture.recipe, "TM7", steps).filter(
        (issue) => issue.code === "set_aside_unused"
      ).length,
      0
    );
  });
});

describe("duplicate ingredient adds and chops (dup-adds)", () => {
  it("flags ambiguous duplicate additions for the reviewer instead of rewriting a shared sentence", () => {
    const recipe: TestRecipe = {
      title: "Onion garlic base",
      servings: 2,
      ingredients: [ing(1, "", "onion"), ing(2, "clove", "garlic")],
      steps: ["Place the onion and garlic in the bowl.", "Add the onion and garlic and sauté."],
    };
    const steps = [
      step(0, "Place the onion and garlic in the mixing bowl and chop 5 sec/speed 5.", {
        techniqueId: "chop_coarse",
        timeSec: 5,
        speed: "5",
        reverse: false,
        ingredientRefs: [0, 1],
      }),
      step(1, "Add the onion and garlic and sauté for 5 min/120 °C/reverse/speed 1.", {
        techniqueId: "saute",
        timeSec: 300,
        temperature: 120,
        speed: "1",
        reverse: true,
        ingredientRefs: [0, 1],
      }),
    ];
    const result = applyDeterministicRepairs("TM6", recipe, steps);
    assert.match(result.steps[1]!.text ?? "", /^Add the onion and garlic/);
    assert.equal(
      result.issues.some(
        (issue) =>
          issue.code === "reviewer_check" &&
          /Check duplicate addition of “onion”/.test(issue.message)
      ),
      true
    );
  });

  it("repairs a duplicate chop and a missing place in the garlic/onion setup", () => {
    const recipe: TestRecipe = {
      title: "Tomato soup",
      servings: 2,
      ingredients: [ing(50, "g", "garlic"), ing(300, "g", "onions")],
      steps: ["Chop the garlic and dice the onions."],
    };
    const steps = [
      step(
        0,
        "Place 50 g peeled garlic in the mixing bowl and chop 3 sec/speed 7, then set aside. Chop the onions 5 sec/speed 7.",
        {
          techniqueId: "chop_fine",
          timeSec: 3,
          speed: "7",
          reverse: false,
          reordered: true,
          ingredientRefs: [0, 1],
        }
      ),
      step(1, "Place 300 g peeled onions in the mixing bowl and chop 5 sec/speed 5.", {
        techniqueId: "chop_coarse",
        timeSec: 5,
        speed: "5",
        reverse: false,
        ingredientRefs: [1],
      }),
    ];
    const repaired = applyDeterministicRepairs("TM6", recipe, steps);
    assert.doesNotMatch(repaired.steps[0]!.text ?? "", /onion/i);
    assert.match(repaired.steps[0]!.text ?? "", /set aside/i);
    assert.match(
      repaired.steps[1]!.text ?? "",
      /Place 300 g peeled onions in the mixing bowl and chop 5 sec\/speed 5/
    );

    const missing = applyDeterministicRepairs("TM6", recipe, [
      step(
        0,
        "Place 50 g garlic in the mixing bowl and chop 3 sec/speed 7, then set aside. Chop the onions 5 sec/speed 7.",
        {
          techniqueId: "chop_fine",
          timeSec: 3,
          speed: "7",
          reverse: false,
          reordered: true,
          ingredientRefs: [0, 1],
        }
      ),
    ]);
    assert.match(
      missing.steps[0]!.text ?? "",
      /Place the onions in the mixing bowl, then chop the onions/i
    );
  });
});

describe("duration text sync (dup-regress)", () => {
  it("writes an aligned hour and minute duration once across repeated repair passes", () => {
    const recipe: TestRecipe = {
      title: "Lasagna",
      servings: 10,
      ingredients: [ing(500, "g", "beef mince")],
      steps: [
        "Simmer gently with the lid on for 1.5 - 2 hours, stirring occasionally, then remove the lid and simmer for 30 minutes.",
      ],
    };
    const initial = [
      step(
        0,
        "Simmer gently with the lid on for 1.5 - 2 hours, stirring occasionally, then remove the lid and simmer for 30 minutes to thicken the sauce.",
        {
          techniqueId: "bechamel_white_sauce",
          timeSec: 5999,
          temperature: 100,
          speed: "1",
          reverse: true,
          ingredientRefs: [0],
        }
      ),
    ];
    const once = repairThermomixNativeText(recipe, "TM7", initial).steps;
    const twice = repairThermomixNativeText(recipe, "TM7", once).steps;
    assert.match(once[0]!.text ?? "", /for 1 h 40 min, stirring occasionally/);
    assert.match(once[0]!.text ?? "", /simmer for 30 minutes to thicken the sauce/);
    assert.equal((once[0]!.text ?? "").match(/\b1 h 40 min\b/g)?.length, 1);
    assert.equal(twice[0]!.text, once[0]!.text);
  });
});

const dupRegress5Fixtures = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dup-regress5.fixtures.json"), "utf8")
) as Record<string, { recipe: TestRecipe; steps: ThermomixStepSetting[] }>;

describe("battery6 regression checks (dup-regress5)", () => {
  for (const name of ["battery19-B01", "battery22-B01"] as const) {
    it(`aligns the old Browning mode duration with the 3 minute chicken step (${name})`, () => {
      const fixture = dupRegress5Fixtures[name]!;
      assert.equal(
        detectNonThermomixText(fixture.recipe, "TM7", fixture.steps).some(
          (issue) => issue.code === "time_mismatch"
        ),
        true
      );
      const repaired = repairThermomixNativeText(fixture.recipe, "TM7", fixture.steps).steps;
      assert.equal(
        detectNonThermomixText(fixture.recipe, "TM7", repaired).some((issue) =>
          ["time_mismatch", "temperature_mismatch", "speed_mismatch", "hot_blend_wording"].includes(
            issue.code
          )
        ),
        false
      );
      const chicken = repaired.find(
        (item) => item.techniqueId === "brown_meat" && item.sourceStepIndexes?.includes(2)
      )!;
      assert.equal(chicken.timeSec, 180);
      assert.match(chicken.text ?? "", /3 min/i);
      assert.doesNotMatch(chicken.text ?? "", /\b8 min\b/i);
    });
  }

  it("aligns the creamed butter and sugar time in the real battery S18 output", () => {
    const fixture = dupRegress5Fixtures["stress-set-S18"]!;
    assert.equal(
      detectNonThermomixText(fixture.recipe, "TM7", fixture.steps).some(
        (issue) => issue.code === "time_mismatch"
      ),
      true
    );
    const repaired = repairThermomixNativeText(fixture.recipe, "TM7", fixture.steps).steps;
    assert.equal(
      detectNonThermomixText(fixture.recipe, "TM7", repaired).some((issue) =>
        ["time_mismatch", "temperature_mismatch", "speed_mismatch", "hot_blend_wording"].includes(
          issue.code
        )
      ),
      false
    );
    const creamed = repaired.find(
      (item) => item.techniqueId === "mix_combine" && item.sourceStepIndexes?.includes(1)
    )!;
    assert.equal(creamed.timeSec, 20);
    assert.match(creamed.text ?? "", /for 20 sec/i);
    assert.doesNotMatch(creamed.text ?? "", /for 2 minutes/i);
  });

  it("accepts the blend sub-step speed inside the real battery26/N18 simmer step", () => {
    const fixture = dupRegress5Fixtures["battery26-N18"]!;
    const issues = detectNonThermomixText(fixture.recipe, "TM7", fixture.steps);
    assert.equal(
      issues.some((issue) => issue.code === "speed_mismatch"),
      false
    );
    const simmer = fixture.steps.find((item) => item.techniqueId === "simmer")!;
    assert.equal(simmer.speed, "1");
    assert.match(simmer.text ?? "", /speed 8/i);
  });

  it("drops the reserved modifier and false set-aside warning in the real stress-set/S36 output", () => {
    const fixture = dupRegress5Fixtures["stress-set-S36"]!;
    const steps = fixture.steps.map((item) => ({
      ...item,
      flags: [...(item.flags ?? [])],
      ...(item.subSteps
        ? { subSteps: item.subSteps.map((sub) => ({ ...sub, flags: [...(sub.flags ?? [])] })) }
        : {}),
    }));
    steps[0] = {
      ...steps[0]!,
      text: "Grate 150 g mozzarella and chop 1 onion and 2 cloves garlic and set aside.",
    };
    steps[1] = {
      ...steps[1]!,
      text: "Add 1 tbsp olive oil and sauté the reserved onion and garlic for 4 minutes.",
    };
    const repaired = applyDeterministicRepairs("TM7", fixture.recipe, steps, {
      accessories: defaultThermomixAccessories("TM7"),
    });
    assert.match(
      repaired.steps[0]!.text ?? "",
      /^Grate 150 g mozzarella and chop 1 onion and 2 cloves garlic\.$/
    );
    assert.equal(repaired.steps[1]!.text, "Add 1 tbsp olive oil and sauté for 4 minutes.");
    const issues = auditPhysicalPlausibility(
      fixture.recipe,
      "TM7",
      repaired.steps,
      defaultThermomixAccessories("TM7")
    );
    assert.equal(issues.filter((issue) => issue.code === "set_aside_unused").length, 0);
    assert.equal(
      rewriteTargetWithoutChoppedIngredients(
        "Add 1 tbsp olive oil and sauté the reserved onion and garlic for 4 minutes.",
        [fixture.recipe.ingredients[2]!, fixture.recipe.ingredients[3]!]
      ),
      "Add 1 tbsp olive oil and sauté for 4 minutes."
    );
  });
});
