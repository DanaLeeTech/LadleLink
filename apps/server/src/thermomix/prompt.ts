import type {
  MeasurementPrefs,
  Recipe,
  ThermomixAccessoriesOwned,
  ThermomixModel,
} from "@ladlelink/types";
import { THERMOMIX_ACCESSORIES, defaultThermomixAccessories } from "@ladlelink/types";
import { sectionTitleAt } from "@ladlelink/types";
import { displayRegionFor } from "@ladlelink/units";
import { techniquesForModel, libraryVersion, type TechniqueLibrary } from "./library.js";
import { getProfile, profileVersion } from "./profiles.js";
import {
  normaliseThermomixPrefs,
  preferredIngredientLineForPrompt,
  thermomixSourceRegion,
} from "./ingredients.js";

export { formatIngredientForThermomix } from "./ingredients.js";

/** Bump whenever the prompt text, schema or few-shot examples change. */
export const PROMPT_VERSION = "2027-01-02.1";

/** Manual-backed per-model limits and modes shared by the conversion and reviewer prompts. */
export function modelLimitsRulesForPrompt(model: ThermomixModel): string[] {
  const common = [
    "Manual steps stay at or below 120 °C (TM31 100 °C or Varoma) unless a mode listed below allows more.",
    "Turbo is never allowed above 60 °C on any model or right after a step heated the bowl above 60 °C; use 1–2 s Turbo pulses.",
    "Butterfly whisk: speed 4 or below on all models; on TM7 also 100 °C or below and at most 2 hours. Bowl capacity: 2.0 L TM31, 2.2 L TM5/TM6/TM7.",
    "Time caps per manual step: TM31 60 min; TM5, TM6 and TM7 99 min. Longer cooking must use Slow Cook (TM6/TM7, 1–8 h, 37–98 °C), Sous-vide (TM6/TM7, up to 12 h, 40–85 °C), Fermentation (TM6/TM7, up to 12 h, 37–70 °C) or TM7 Open Cooking (up to 5 h, 37–100 °C, no speed). Slow Cook and Sous-vide have no speed or reverse fields. On TM31/TM5 split long steps or flag them.",
    "Modes not on the selected model must be rewritten: Slow Cook → simmer 90–100 °C, reverse, speed 1; Sous-vide → manual; Fermentation on TM31/TM5 → manual 'leave in a warm place'; Thicken → manual (about 7 min/80 °C/speed 3 for egg or 6 min/90 °C/speed 4 for starch); Rice Cooker → simmering basket rice 18–22 min/100 °C/speed 4; Blend → gradual manual blend speed 5 → 9; Kettle → heat water/100 °C/speed 1; Warm Up → reheat to target temperature, speed 1–2; TM7 Open Cooking or Steaming on older models → normal lidded cooking or Varoma temperature.",
    "Technique defaults: chop onion 3–5 sec/speed 5; garlic 3 sec/speed 7; knead bread up to 6–10 min in Dough mode; Turbo 1–2 s pulses; whipped cream at speed 4 or below (official example 10–20 s/speed 4).",
    "When a mode is used, write the note in official phrasing: 'knead Dough mode/X min', 'start Thicken mode/80°C', 'Steaming mode X min/speed 5', 'start Rice Cooker mode', 'Slow Cook X h/Y °C', 'Fermentation mode/X h/Y °C', 'start Open Cooking/X min/Y °C'.",
  ];
  if (model === "TM31") {
    return [
      ...common,
      "TM31: use only fixed temperatures 37, 50, 60, 70, 80, 90, 100 °C or Varoma; sauté = Varoma. Varoma temperature uses only gentle stir to speed 2. Only Dough and Turbo modes exist.",
    ];
  }
  if (model === "TM5") {
    return [
      ...common,
      "TM5: manual 37–120 °C or Varoma; sauté 120 °C; no 160 °C. At high temperatures (above 60 °C or Varoma) use only gentle stir to speed 6; heating switches off above speed 6. Only Dough and Turbo modes exist.",
    ];
  }
  if (model === "TM6") {
    return [
      ...common,
      "TM6: manual 37–120 °C or Varoma (5 °C steps plus 98 °C). 160 °C is Guided Cooking High Temp only ('start High Temp', needs a Cookidoo guided recipe); never output a manual 130–160 °C step — fall back to 120 °C/reverse/speed 1 (or Varoma) or a pan step. Steaming uses the Varoma temperature, not a steaming mode. Heating switches off above speed 6; steaming/Varoma speed up to 6. Slow Cook, Sous-vide, Fermentation, Thicken, Rice Cooker, Egg Boiler, Kettle, Blend, Warm Up, Peeler and Pre-clean are available; Thicken temp 80 °C (egg) or 100 °C (starch), no time.",
    ];
  }
  return [
    ...common,
    "TM7: manual 37–120 °C; above 120 °C only as Browning mode (Intense or Gentle, up to 160 °C, a time set, oil 100 ml maximum; 4–8 min for meat, 100–250 g per batch). TM7 has no Varoma temperature setting: write steaming as 'Steaming mode X min/speed 5' (speed 5 default, warn at speed 6; lid cap off; at least 0.5 L water per 30 min) and keep Varoma only as the accessory name. Soups, casseroles and jams: 100 °C or below and speed 2 or below. Heating off above speed 6 is a safe default (not officially confirmed for TM7 manual cooking). Simmering basket at most 1.4 L and 100 °C. Open Cooking (up to 5 h, 37–100 °C, no speed), Slow Cook, Sous-vide, Fermentation, Thicken, Rice Cooker, Egg Boiler, Kettle, Blend, Warm Up, Peeler and Pre-clean are available.",
  ];
}

export const CONVERSION_SCHEMA: Record<string, unknown> = {
  type: "object",
  additionalProperties: false,
  required: ["steps"],
  properties: {
    steps: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "stepIndex",
          "text",
          "sourceStepIndexes",
          "reordered",
          "techniqueId",
          "timeSec",
          "ingredientRefs",
          "note",
          "varomaSuggestion",
          "cleaningNote",
          "subSteps",
        ],
        properties: {
          stepIndex: { type: "integer", minimum: 0 },
          text: { type: "string" },
          sourceStepIndexes: {
            type: "array",
            items: { type: "integer", minimum: 0 },
          },
          reordered: { type: "boolean" },
          techniqueId: { type: ["string", "null"] },
          timeSec: { type: ["integer", "null"], minimum: 0 },
          ingredientRefs: {
            type: "array",
            items: { type: "integer", minimum: 0 },
          },
          note: { type: "string" },
          varomaSuggestion: { type: ["string", "null"] },
          cleaningNote: { type: ["string", "null"] },
          subSteps: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["techniqueId", "text", "timeSec", "note"],
              properties: {
                techniqueId: { type: "string" },
                text: { type: "string" },
                timeSec: { type: ["integer", "null"], minimum: 0 },
                note: { type: "string" },
              },
            },
          },
        },
      },
    },
  },
};

const FEW_SHOT_EXAMPLES = [
  {
    input: {
      title: "Simple soup",
      servings: 4,
      ingredients: [
        "1 onion, peeled and quartered",
        "2 carrots, chopped",
        "500 ml vegetable stock",
      ],
      steps: ["Chop the onion and carrots.", "Add the stock and simmer for 10 minutes."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Chop the onion and carrots.",
          techniqueId: "chop_coarse",
          timeSec: null,
          ingredientRefs: [0, 1],
          note: "",
          subSteps: [],
        },
        {
          stepIndex: 1,
          text: "Add the stock and simmer for 10 minutes.",
          techniqueId: "simmer",
          timeSec: 600,
          ingredientRefs: [2],
          note: "The recipe gives 10 minutes; the library temperature and reverse speed apply.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Quick sauté",
      servings: 2,
      ingredients: ["20 g olive oil", "1 garlic clove, crushed"],
      steps: ["Heat the oil and sauté the garlic for 2 minutes."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Heat the oil and sauté the garlic for 2 minutes.",
          techniqueId: "saute",
          timeSec: 120,
          ingredientRefs: [0, 1],
          note: "",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Chop then sauté",
      servings: 4,
      ingredients: ["1 onion, quartered", "20 g butter"],
      steps: ["Chop the onion, then sauté it in the butter for 3 minutes."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Chop the onion, then sauté it in the butter for 3 minutes.",
          techniqueId: "saute",
          timeSec: 180,
          ingredientRefs: [0, 1],
          note: "The recipe gives 3 minutes for the sauté.",
          subSteps: [
            {
              techniqueId: "chop_coarse",
              text: "Chop the onion first.",
              timeSec: null,
              note: "",
            },
          ],
        },
      ],
    },
  },
  {
    input: {
      title: "Oven bake",
      servings: 8,
      ingredients: ["500 g plain flour", "300 ml milk"],
      steps: ["Bake the cake for 25 minutes at 190 °C."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Bake the cake for 25 minutes at 190 °C.",
          techniqueId: "manual_offmachine",
          timeSec: null,
          ingredientRefs: [],
          note: "Bake in the oven; the Thermomix does not bake.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Other equipment",
      servings: 4,
      ingredients: ["20 g butter", "4 egg whites", "300 ml vegetable stock"],
      steps: [
        "Melt the butter in a saucepan.",
        "Beat the egg whites with an electric mixer until soft peaks form.",
        "Blend the soup with a stick blender until smooth.",
      ],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Melt the butter in a saucepan.",
          techniqueId: "melt_butter",
          timeSec: null,
          ingredientRefs: [0],
          note: "Use the Thermomix instead of the saucepan.",
          subSteps: [],
        },
        {
          stepIndex: 1,
          text: "Beat the egg whites with an electric mixer until soft peaks form.",
          techniqueId: "whip_egg_whites",
          timeSec: null,
          ingredientRefs: [1],
          note: "",
          subSteps: [],
        },
        {
          stepIndex: 2,
          text: "Blend the soup with a stick blender until smooth.",
          techniqueId: "blend_smooth",
          timeSec: null,
          ingredientRefs: [2],
          note: "",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Steamed fish",
      servings: 2,
      ingredients: ["2 sea bass fillets", "1 tbsp soy sauce"],
      steps: ["Steam the fish in the oven for 15 minutes, then serve with soy sauce."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Steam the fish in the oven for 15 minutes, then serve with soy sauce.",
          techniqueId: "steam_varoma",
          timeSec: 900,
          ingredientRefs: [0, 1],
          note: "Steam in the Varoma instead of the oven; serve by hand.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Batter",
      servings: 4,
      ingredients: ["150 g plain flour", "200 ml beer", "1 egg white"],
      steps: ["Whisk the flour, beer and egg white into a smooth batter."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Whisk the flour, beer and egg white into a smooth batter.",
          techniqueId: "mix_combine",
          timeSec: null,
          ingredientRefs: [0, 1, 2],
          note: "",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Herb garnish",
      servings: 2,
      ingredients: ["1 tbsp basil leaves"],
      steps: ["Scatter the basil over the finished dish."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Scatter the basil over the finished dish.",
          techniqueId: "manual_offmachine",
          timeSec: null,
          ingredientRefs: [0],
          note: "Garnish and serve by hand.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Mashed potatoes",
      servings: 4,
      ingredients: ["800 g potatoes", "50 g butter", "100 ml milk"],
      steps: ["Add the butter and milk, then mash well until smooth; do not use a blender."],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Add the butter and milk, then mash well until smooth; do not use a blender.",
          techniqueId: "mash",
          timeSec: null,
          ingredientRefs: [0, 1, 2],
          note: "Mash 20 s/speed 3; never blend smooth.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Pesto",
      servings: 4,
      ingredients: [
        "60 g basil leaves",
        "40 g pine nuts",
        "1 garlic clove",
        "40 g parmesan",
        "100 ml olive oil",
      ],
      steps: [
        "Blitz the basil, pine nuts, garlic and parmesan until finely chopped.",
        "With the motor running, slowly pour in the olive oil and blitz until smooth.",
      ],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Blitz the basil, pine nuts, garlic and parmesan until finely chopped.",
          techniqueId: "chop_fine",
          timeSec: null,
          ingredientRefs: [0, 1, 2, 3],
          note: "Chop about 10 s at speed 7.",
          subSteps: [],
        },
        {
          stepIndex: 1,
          text: "With the motor running, slowly pour in the olive oil and blitz until smooth.",
          techniqueId: "emulsify",
          timeSec: null,
          ingredientRefs: [4],
          note: "Pour the oil slowly through the lid hole at speed 5–7, not cold mix_combine.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Onion sauce base",
      servings: 4,
      ingredients: ["1 kg sliced onions", "50 g butter", "50 g plain flour"],
      steps: [
        "Cook the sliced onions over medium-low heat for 30 minutes until soft, then 20–30 minutes until deep golden.",
        "Melt the butter, add the flour and cook for 1 minute.",
      ],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Cook the sliced onions over medium-low heat for 30 minutes until soft, then 20–30 minutes until deep golden.",
          techniqueId: "caramelise_onions",
          timeSec: null,
          ingredientRefs: [0],
          note: "Chop onion 3–5 sec/speed 5 first; caramelise at 120 °C (TM31 Varoma), reverse, speed 1 for 30–50 minutes.",
          subSteps: [],
        },
        {
          stepIndex: 1,
          text: "Melt the butter, add the flour and cook for 1 minute.",
          techniqueId: "cook_roux",
          timeSec: 60,
          ingredientRefs: [1, 2],
          note: "Melt butter 50–70 °C/speed 1–2 first; cook the flour 1 min/100 °C/speed 1.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Dough, custard and steamed fish",
      servings: 4,
      ingredients: ["500 g plain flour", "300 ml milk", "2 egg yolks", "2 sea bass fillets"],
      steps: [
        "Knead the dough until smooth.",
        "Cook the egg custard gently until it coats the spoon.",
        "Steam the fish for 20 minutes.",
      ],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Knead the dough until smooth.",
          techniqueId: "knead_dough",
          timeSec: null,
          ingredientRefs: [0],
          note: "knead Dough mode/2 min (up to 6–10 min for bread).",
          subSteps: [],
        },
        {
          stepIndex: 1,
          text: "Cook the egg custard gently until it coats the spoon.",
          techniqueId: "custard_egg_sauce",
          timeSec: null,
          ingredientRefs: [1, 2],
          note: "start Thicken mode/80°C on TM6/TM7, or cook about 5 min/80 °C/speed 4.",
          subSteps: [],
        },
        {
          stepIndex: 2,
          text: "Steam the fish for 20 minutes.",
          techniqueId: "steam_varoma",
          timeSec: 1200,
          ingredientRefs: [3],
          note: "Steaming mode 20 min/speed 5 on TM7; Varoma on older models.",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Broccoli cheese soup",
      servings: 4,
      ingredients: [
        "300 g broccoli florets",
        "40 g unsalted butter",
        "1 onion, chopped",
        "2 garlic cloves, crushed",
        "1 l vegetable stock",
        "200 ml cream",
        "150 g cheddar cheese, grated",
      ],
      steps: [
        "Melt the butter in a saucepan, add the onion and garlic, and cook for 5 minutes.",
        "Add the stock, bring to the boil and simmer for 10 minutes.",
        "Chop the broccoli into florets.",
        "Add the broccoli and cook for 5 minutes, then stir in the cream and cheese until melted.",
      ],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Chop 300 g broccoli florets and set aside.",
          sourceStepIndexes: [2],
          reordered: true,
          techniqueId: "chop_coarse",
          timeSec: null,
          ingredientRefs: [0],
          note: "The recipe lists chopped broccoli; prepare it first in the bowl.",
          subSteps: [],
        },
        {
          stepIndex: 1,
          text: "Melt 40 g unsalted butter, add 1 onion and 2 garlic cloves, and sauté for 5 minutes.",
          sourceStepIndexes: [0],
          reordered: false,
          techniqueId: "saute",
          timeSec: 300,
          ingredientRefs: [1, 2, 3],
          note: "",
          subSteps: [],
        },
        {
          stepIndex: 2,
          text: "Add 1 L vegetable stock, bring to the boil and simmer for 10 minutes.",
          sourceStepIndexes: [1],
          reordered: false,
          techniqueId: "simmer",
          timeSec: 600,
          ingredientRefs: [4],
          note: "",
          subSteps: [],
        },
        {
          stepIndex: 3,
          text: "Add the chopped broccoli and cook for 5 minutes, then stir in 200 ml cream and 150 g cheddar cheese until melted.",
          sourceStepIndexes: [3],
          reordered: false,
          techniqueId: "mix_combine",
          timeSec: 300,
          ingredientRefs: [0, 5, 6],
          note: "",
          subSteps: [],
        },
      ],
    },
  },
  {
    input: {
      title: "Onion soup base",
      servings: 4,
      ingredients: [
        "40 g butter",
        "1 onion, sliced",
        "2 garlic cloves, crushed",
        "1 l vegetable stock",
      ],
      steps: [
        "Melt the butter, add the onion and garlic and cook for 5 minutes.",
        "Stir to combine and cook for 8-10 minutes until golden.",
        "Add the stock and seasoning, bring to the boil.",
        "Simmer for 20 minutes.",
      ],
    },
    output: {
      steps: [
        {
          stepIndex: 0,
          text: "Melt 40 g butter, add 1 sliced onion and 2 garlic cloves, and sauté for 8-10 minutes until golden.",
          sourceStepIndexes: [0, 1],
          reordered: false,
          techniqueId: "saute",
          timeSec: 600,
          ingredientRefs: [0, 1, 2],
          note: "Combined the two consecutive sauté steps; the upper stated time is used.",
          subSteps: [],
        },
        {
          stepIndex: 1,
          text: "Add 1 L vegetable stock and seasoning, bring to the boil and simmer for 20 minutes.",
          sourceStepIndexes: [2, 3],
          reordered: false,
          techniqueId: "simmer",
          timeSec: 1200,
          ingredientRefs: [3],
          note: "Combined bringing to the boil and simmering into one step.",
          subSteps: [],
        },
      ],
    },
  },
];

function promptExamples(): unknown[] {
  return FEW_SHOT_EXAMPLES.map((example) => ({
    ...example,
    output: {
      steps: example.output.steps.map((step) => {
        const extra = step as { sourceStepIndexes?: number[]; reordered?: boolean };
        return {
          stepIndex: step.stepIndex,
          text: step.text,
          sourceStepIndexes: extra.sourceStepIndexes ?? [step.stepIndex],
          reordered: extra.reordered ?? false,
          techniqueId: step.techniqueId,
          timeSec: step.timeSec,
          ingredientRefs: step.ingredientRefs,
          note: step.note,
          subSteps: step.subSteps,
        };
      }),
    },
  }));
}

export interface ConversionPrompt {
  system: string;
  user: string;
}

export type ConversionPromptRecipe = Pick<
  Recipe,
  "title" | "servings" | "ingredients" | "steps"
> & {
  sections?: Recipe["sections"];
  measurementRegion?: Recipe["measurementRegion"];
};

export function techniqueListForPrompt(
  model: ThermomixModel,
  library?: TechniqueLibrary
): Array<Record<string, unknown>> {
  return techniquesForModel(model, library).map((technique) => ({
    id: technique.id,
    label: technique.label,
    description: technique.description,
    ...(technique.notes ? { notes: technique.notes } : {}),
    settings: technique.settings[model] ?? {},
    status: technique.status,
  }));
}

/** Recipe block sent to the AI, with ingredient indexes, preferred-unit amounts and step headings. */
export function formatRecipeForPrompt(
  recipe: ConversionPromptRecipe,
  measurementPrefs?: Partial<MeasurementPrefs> | null
): {
  title: string;
  servings: number;
  ingredients: Array<{ ingredientIndex: number; text: string }>;
  steps: Array<{ stepIndex: number; text: string }>;
} {
  const prefs = normaliseThermomixPrefs(measurementPrefs);
  const sourceRegion = thermomixSourceRegion(recipe, prefs);
  const ingredients = recipe.ingredients.map((ingredient, index) => {
    const title = sectionTitleAt(recipe.sections, "ingredients", index);
    const line = preferredIngredientLineForPrompt(ingredient, prefs, sourceRegion);
    return {
      ingredientIndex: index,
      text: title ? `[Section: ${title}] ${line}` : line,
    };
  });
  const steps = recipe.steps.map((text, index) => {
    const title = sectionTitleAt(recipe.sections, "steps", index);
    return { stepIndex: index, text: title ? `[Section: ${title}] ${text}` : text };
  });
  return { title: recipe.title, servings: recipe.servings, ingredients, steps };
}

export function accessoryContextForPrompt(
  model: ThermomixModel,
  ownedInput?: ThermomixAccessoriesOwned
): Array<{ id: string; label: string; owned: boolean; kind: string; fallback?: string }> {
  const owned = ownedInput ?? defaultThermomixAccessories(model);
  return THERMOMIX_ACCESSORIES.filter((accessory) => accessory.models.includes(model)).map(
    (accessory) => ({
      id: accessory.id,
      label: accessory.label,
      owned: owned[accessory.id] === true,
      kind: accessory.kind,
      ...(accessory.fallback ? { fallback: accessory.fallback } : {}),
    })
  );
}

export function buildConversionPrompt(
  recipe: ConversionPromptRecipe,
  model: ThermomixModel,
  library?: TechniqueLibrary,
  measurementPrefs?: Partial<MeasurementPrefs> | null,
  accessories?: ThermomixAccessoriesOwned
): ConversionPrompt {
  const profile = getProfile(model);
  const techniques = techniqueListForPrompt(model, library);
  const prefs = normaliseThermomixPrefs(measurementPrefs);
  const sourceRegion = thermomixSourceRegion(recipe, prefs);
  const profileBlock = {
    model,
    profileVersion,
    libraryVersion: library?.libraryVersion ?? libraryVersion,
    profile,
  };
  const measurementBlock = {
    displayRegion: displayRegionFor(prefs),
    recipeRegion: sourceRegion,
    massSystem: prefs.massSystem,
    volumeSystem: prefs.volumeSystem,
    dryPreferredUnit: prefs.dryPreferredUnit,
    wetPreferredUnit: prefs.wetPreferredUnit,
    metricAmounts: prefs.massSystem === "metric" && prefs.volumeSystem === "metric",
  };

  const system = [
    "You convert recipe steps into settings for the selected Thermomix model only.",
    "Return a converted sequence of Thermomix steps numbered stepIndex 0, 1, 2 … in the order the cook follows them. The converted sequence may have fewer steps than the recipe when consecutive recipe steps are combined.",
    "Every converted step must list in sourceStepIndexes the zero-based recipe step indexes it covers (one index for a 1:1 or moved prep step; two or more consecutive indexes for a combined step). Every original recipe step 0..N-1 must appear in at least one step's sourceStepIndexes; never silently drop a recipe step.",
    "You may move a PREP-only step (chopping, grating, grinding or milling, for example chopping broccoli florets or grating cheese) to the start of the converted sequence as a Thermomix prep step ending with 'set aside' and set reordered: true on that moved step; later steps then refer to the prepped item ('add the chopped broccoli'). Only prep steps may be moved and marked reordered: true. NEVER reorder cooking steps: all non-reordered steps must stay in the original recipe cooking order. NEVER move a post-cooking processing step (for example grinding roasted almonds or nuts, milling toasted spices, or chopping cooked meat) before an earlier step that cooks, roasts, toasts, bakes, boils, steams, fries or browns the same ingredient. NEVER chop, grate, mince or dry-pulse anything for later use while the bowl is occupied by soup or cooked food; move it to the empty bowl at the start, or empty and rinse the bowl immediately before it if the ingredient must be cooked first.",
    "You may combine consecutive recipe steps into one Cookidoo-style Thermomix step only when sensible: 2–3 closely related consecutive steps from the same cooking phase (for example 'Melt butter, add onion and garlic' plus 'Stir to combine and cook 8-10 minutes' into one sauté step; or 'Add stock and seasoning, bring to the boil' plus 'Simmer 20 minutes' into one simmer step). Combined steps must list all combined original indexes in sourceStepIndexes (for example [0, 1]) and write clear combined instruction text. Never combine distinct cooking phases (such as sauté plus slow cook), an entire alternative method section (such as a hand-mixing 'Method 1') into one skipped manual step, or kneading with proving/rising: keep a distinct prove or rise step as its own ferment step (TM6/TM7) or manual step. Do NOT combine incompatible steps (for example oven/baking or a manual garnish with a Thermomix cooking step).",
    "Write each converted step's text as a clear Cookidoo-style instruction, and give concrete ingredient amounts in the user's preferred units directly inside the step text (for example 'Add 300 g broccoli florets', 'Pour in 1.5 L water and 5 g salt', 'Add 40 g unsalted butter'), using the recipe ingredient entries supplied with indexes and converted preferred-unit amounts. Avoid vague references without quantities, and do not repeat or duplicate amounts already present.",
    "Bowl state: never chop, grate, mince, grind, mill, crush or pulse a dry ingredient for later use while the bowl already holds wet or cooked food. Move that prep step to the START while the bowl is empty or clean, mark it reordered: true, end it 'and set aside', and have the later step refer to the chopped/grated item. If the ingredient must be cooked before prep, empty the bowl into a clean bowl and rinse the mixing bowl immediately before the prep step instead. Legitimate in-bowl blending/puréeing the soup itself, emulsifying, kneading, mixing/whisking and chopping a salsa/pesto mixture together must stay in place.",
    "Same-bowl chop then cook: when the next bowl step uses the chopped food straight away and no step in between needs the empty bowl, chop/prep in the bowl and leave the food in the bowl: do NOT say 'set aside', 'reserve' or 'transfer to a bowl', and do NOT set reordered: true on it unless it was actually moved to the start. This also applies when the next bowl step mixes, stirs or combines the prepped food with other ingredients (for example 'Mix the chopped garlic into softened butter'): leave the food in the bowl, keep the ingredient named in that mixing step, and do not add a note saying the prep is 'for later use'. For a sauté-style next step, it adds the oil or fat and continues (for example 'Add 15–30 ml oil and sauté for 2 min.') without re-adding or re-quantifying the chopped ingredients. Use 'set aside' and reordered: true only for prep that really moves to the start for use later, or when the bowl is needed for something else first, or for a genuine reason such as garnish, serving, marinating or cooling.",
    "Separate aromatic stages: when the recipe adds garlic (or another aromatic) only after the onions have softened, the garlic is a genuine set-aside and MUST be its own prep step: the garlic is chopped first in the empty bowl (about 3 s/speed 7) and set aside with reordered: true; the onions are chopped in a separate step with no set aside; a later step adds oil and sauté the onions (about 6–8 min); the reserved garlic is added only after the onions are soft and cooked briefly without browning (about 1 min). Do not chop the garlic and onions in the same converted step and do not cook them together in that case.",
    "Track bowl contents across converted steps: add or place each ingredient exactly once; chop or prep each ingredient once; never repeat an ingredient's chop or placement in a later step, and never cook, chop or otherwise act on an ingredient that has not been added or placed into the bowl yet. A genuinely set-aside or reserved item may be re-added once only as the reserved item (for example 'Add the reserved chopped garlic'), never placed again as if new. Adding an ingredient in batches is allowed only when the text says half, some, remaining or rest of it. If an ingredient is already chopped in the bowl, the next step continues with it instead of placing or chopping it again.",
    "Each step's settings must match the action its text describes: chopping uses chop_coarse or chop_fine with its chop time and speed (for example 3–5 s at speed 5, or speed 7 with garlic or herbs — never a 5 s chop at speed 1), sauté uses sauté settings at speed 1, and a multi-action step lists every extra action in subSteps in the order it happens with matching technique, time and settings. Fix the technique or subSteps when the drafted settings do not fit the action.",
    "Thermomix-native wording: converted machine step text must not mention a pot, pan, saucepan, stovetop, hob, 'remove from heat', 'cover the pot', a blender, stick blender, food processor, 'in batches' or transferring to a vessel. Write Thermomix actions such as 'Add ... to the bowl and cook 5 min/100°C/reverse/speed 1. Blend 30 sec, gradually increasing to speed 8, until smooth.' The time, temperature and speed in the text must match the step settings (not the original time range). Hot blending must say to increase speed gradually and keep the measuring cup on. Only genuine oven, separate-component frying-pan or serving-bowl steps may mention that equipment; batches only when the bowl capacity check requires them.",
    "Proofing and rising: Fermentation mode turns the blade, which does not work for thick mixtures such as bread dough, so dough proving, rising and resting is always a manual step outside the Thermomix on every model: techniqueId manual_offmachine with no mode, time, temperature or speed, written as 'Transfer the dough to a lightly oiled bowl, cover and leave in a warm spot until doubled, about X min' (keep the stated rise time or about 1 h; if the recipe rises the dough in a dish or tin, keep that container). Never use Fermentation mode, a warm 37 °C bowl or a closed-bowl rest for dough. Use Fermentation mode only for liquid ferments such as yoghurt (TM6/TM7, 37–70 °C, up to 12 h; yoghurt not above 45 °C); on TM31/TM5 liquid ferments become manual 'leave in a warm place'. By-hand stretch-and-fold and coil-fold sets on dough become short 30 sec Dough mode bursts, one per set, with the source rest between sets kept as a manual rest (lid on, no Fermentation mode, no machine settings). Use the dough blade only when it is owned, leave it fitted through the sets and rests, and swap back to the mixing knife once after the last set. Shaping, dimpling and transferring to a dish stay by hand. Yoghurt uses the same fermentation logic at a culture-safe temperature (not above 45 °C). Never give serving/garnish steps machine settings.",
    "Use only the accessories the user owns; a missing standard accessory needs a safe fallback (no measuring cup: place the simmering basket on the lid as a splash guard; no butterfly: whisk by hand; no simmering basket: stovetop/steamer alternative or by-hand note; no Varoma: stovetop steamer note; no spatula: regular spatula). If the dough blade is enabled, use it for kneading and remove/replace reminders; if disabled, do not mention it. Never fit the butterfly for chopping, blending or above speed 4.",
    "Always choose a techniqueId from the technique library for the selected model, or manual_offmachine when the action truly cannot be done in the Thermomix. Do not return null or default to manual when a Thermomix technique fits; use techniqueId: null only when no listed technique fits and the step genuinely needs settings.",
    "Program techniques: when the recipe or the model rules call for a built-in program, use its technique: browning_mode (TM7 Browning mode above 120 °C; say Intense or Gentle in the note), thicken_mode (Thicken mode for egg or starch sauces), rice_cooker (Rice Cooker mode), open_cooking (TM7 Open Cooking, lid off), sous_vide (Sous-vide mode), warm_up_mode (Warm Up mode to reheat cooked food), kettle (Kettle mode, water only) and egg_boiler (Egg Boiler mode). Use them only when that program is available on the selected model and the step really uses it; ordinary simmering, sauce cooking, reheating milk or boiling eggs in the basket stay with their usual techniques. Turbo is a speed (pulse_chop), never a mode.",
    "Equipment named in the original recipe does not make a step manual. A saucepan, pot, pan, electric mixer, food processor, blender, stick blender, bread machine, or an oven used for steaming does not by itself make a step manual_offmachine. Convert the action to the Thermomix equivalent whenever the Thermomix can do it, for example: cook onions in a saucepan → saute; beat egg whites with an electric mixer → whip_egg_whites; blend soup with a stick blender → blend_smooth; knead in a bread machine → knead_dough; steam fish in the oven or a steamer → steam_varoma; cook rice in a saucepan → cook_rice_basket; melt butter in a pot → melt_butter.",
    "Use manual_offmachine (not null) only for actions the Thermomix cannot do: oven baking or roasting, grilling or broiling, deep-frying, microwave, bread-machine baking and cycles, chilling, refrigerating or freezing, marinating, resting or standing, shaping, rolling, pressing into pans, assembling or layering, garnishing, serving, ladling into bowls, sprinkling or scattering as a garnish, seasoning to taste before serving, dusting fish or food in flour and shaking off excess, storage, and informational steps.",
    "Technique selection guidance:",
    "- Sauté, fry, sweat, soften or cook onions and vegetables in oil or butter → saute. Frying in a saucepan or frying pan is saute, not manual_offmachine. Softening onions or aromatics until soft is saute at 120 °C (reverse, speed 1), not simmer. Brown or sear meat → brown_meat. Caramelise onions → caramelise_onions.",
    "- Simmer, stew, braise or boil gently → simmer. Reduce liquids → reduce. Blend, purée, blitz or process until smooth → blend_smooth (soups and sauces) or puree. A blender, stick blender or food processor step that blends or purées is blend_smooth.",
    "- Risotto → risotto. Cook rice → cook_rice_basket. Steaming fish, vegetables or dumplings in a steamer, saucepan or oven → steam_varoma; potatoes or vegetables in the simmering basket → steam_basket.",
    "- Knead dough, including in a bread machine → knead_dough. Prove, rise or rest dough → manual_offmachine outside the Thermomix in a warm spot (never Fermentation mode). Liquid ferments such as yoghurt → ferment on TM6/TM7.",
    "- Whip cream → whip_cream. Whip or beat egg whites, including with an electric mixer → whip_egg_whites. Mayonnaise, including recipes made with a bowl, whisk, blender, stick blender or food processor → emulsify (cold; gradually add the oil, butterfly optional). Hollandaise or a warm butter-and-egg-yolk sauce, including stick blender or blender methods → hollandaise (butterfly, about 80 °C; pouring warm butter while blending is hollandaise at 80 °C, never cold emulsify or manual_offmachine; the final short blitz is hollandaise with the butterfly at speed 3–4; the yolk-and-seasoning blitz stays mix_combine with the butterfly). Custard or egg-thickened sauce → warm_milk followed by custard_egg_sauce (crème anglaise or custard sauce too; use subSteps when the milk is heated first); whisking yolks with sugar → mix_combine, heating milk or cream → warm_milk, tempering milk into yolks while whisking → emulsify or manual, then cook with custard_egg_sauce. Béchamel or flour-thickened white sauce → bechamel_white_sauce; adding milk to a roux → bechamel_white_sauce or mix_combine.",
    "- Melt chocolate → melt_chocolate even if the recipe says microwave or a heatproof bowl; melting chocolate is not manual_offmachine. Melt butter → melt_butter. Heat milk or cream → warm_milk. Buttercream, frosting or creaming butter and sugar → mix_combine (about 20–30 s, speed 3–4, butterfly optional) in the bowl, not manual_offmachine.",
    "- Cook flour in fat (roux): adding flour to melted butter or fat and cooking or stirring it for about 1 minute → cook_roux (about 100 °C, speed 1–2), not cold mix_combine. Caramel made with butter, sugar and condensed milk (caramel sauce or caramel slice) → cook_caramel (about 100–110 °C, speed 2–3 while stirring), not cold mix_combine; dry caramel, toffee and sugar work remain manual_offmachine unless a guided Sugar Stages mode is used.",
    "- Soup blending: if a soup is blended, puréed or described as creamy or smooth after simmering, keep a blend_smooth sub-step (about 30 s) even when the recipe uses a stick blender or countertop blender; does not make the step manual_offmachine, and do not drop the sub-step.",
    "- An optional blend or blitz of a marinade or sauce in a food processor or blender → blend_smooth or mix_combine (about 10–20 s, speed 6–8), not manual_offmachine.",
    "- Cake or muffin batter → mix_batter. Simple mixing, stirring, combining, folding in or a plain batter such as fish batter or pancake batter → mix_combine. Mash potatoes or soft vegetables → mash.",
    "- Adding ingredients, pouring liquid into a mixture, stirring in cheese, salt or pepper during cooking and combining ingredients → mix_combine (or bechamel_white_sauce for milk into a roux), except loading or adding ingredients to a bread-machine pan, which stays manual_offmachine. Do not leave these steps null, but serving, seasoning to taste, ladling, garnishing, dusting and sprinkling at the table stay manual_offmachine. Mix_combine and mix_batter use about 20 s; only whisking or beating eggs, yolks or cream/emulsions keeps a stated whisk time (for example whisking yolks and sugar for 2 minutes = 120 s). Cake and batter mixing, including stand-mixer or electric-mixer times, uses about 20 s, and waiting, resting, standing or 'set aside' times are never mixing times.",
    "- Mash: a step that says mash potatoes or vegetables (and not 'do not mash') → mash (about 20 s, speed 3), or keeps a mash sub-step when adding flavourings; never blend_smooth. Keep-warm, rest, storage and serving steps stay manual_offmachine even when they mention mash as the food.",
    "- Pesto or herb chop: blitz or process until finely chopped → chop_fine (about 10 s, speed 7); slowly pouring oil while blitzing or processing → emulsify (or blend at speed 5–7), never mix_combine.",
    "- Long onion cooking: 20 minutes or more until soft, golden or caramelised → caramelise_onions (120 °C, TM31 Varoma, reverse, speed 1), not simmer at 100 °C.",
    "- Melt butter, add flour and cook → cook_roux (100 °C, speed 1, about 1 minute), or melt_butter with a cook_roux sub-step.",
    "- A rice cooking step that continues from a simmering-basket step (for example 'cook 13 minutes, do not stir') → cook_rice_basket, not manual_offmachine. Stovetop rice cooked in a saucepan or pot (bring to simmer, cook N minutes, water absorbed) → cook_rice_basket at 100 °C, speed 4, keeping the recipe's stated time; oven and microwave rice methods and rest or fluff stay manual_offmachine.",
    "- Whisking egg yolks and sugar → mix_combine, never whip_egg_whites or whip_cream. Combining egg yolks, lemon juice and salt before any oil is added → mix_combine, not emulsify; use emulsify when oil is added slowly while whisking or blending, or when warm milk is poured slowly into eggs while whisking.",
    "- Official phrasing: 'knead Dough mode/2 min', 'start Thicken mode/80°C', 'Steaming mode 20 min/speed 5', chop onion 3–5 sec/speed 5 (3 sec/speed 7 with garlic or herbs), garlic 3 sec/speed 7, sauté 3 min/120 °C/speed 1, egg whites butterfly speed 3.5–4, cream butterfly speed 4 or below (about 10–20 s), melt chocolate 2–3 min/50 °C/speed 2, melt butter 50–70 °C/speed 1–2.",
    "- Fold vanilla, vinegar, cornflour or similar through whipped egg whites or meringue → whip_egg_whites with a fold_reverse sub-step (about 10–20 s, reverse, speed 2).",
    "- A small sauce heated in a saucepan until boiling or bubbling → about 100 °C for 3–5 minutes at speed 1–2 (not a 90 °C milk warm); pouring over or plating stays manual_offmachine.",
    "- Stovetop potatoes boiled in water until soft → simmer at 100 °C, reverse, speed 1, keeping the stated time (or simmering basket/steaming); draining, keep-warm and serving stay manual_offmachine.",
    "- A step longer than the model's manual time cap (for example a 1.5–2 hour covered simmer) uses Slow Cook on TM6/TM7 (mode slow_cook, 1–8 h at or below 98 °C, no speed or reverse) or Open Cooking on TM7, and never shortens the recipe's stated time; otherwise split or flag it.",
    "- Cornstarch or cornflour slurry stirred into a stew before simmering → add a stir_gentle sub-step (reverse, speed 1–2) before the simmer continues.",
    "- Bread-machine recipes: loading or adding ingredients to the bread pan or machine (liquids, flour, sugar, salt, yeast, making a well) → manual_offmachine; kneading and selecting the kneading cycle → knead_dough (Dough mode about 2 min); proving or letting the machine complete the cycle → manual_offmachine (outside the Thermomix, warm spot; never Fermentation mode); baking stays manual_offmachine. Do not make real Thermomix mixing or kneading steps manual.",
    "- Manual caramel or condensed-milk caramel cooked in a saucepan (simmering, bubbles, whisking constantly) → cook_caramel; pouring or spreading caramel onto a base, baking and cooling stay manual_offmachine. Chocolate melted in a microwave or bowl (melted, melting, melts) → melt_chocolate; adding chocolate chips to batter is mixing, not melting.",
    "- Tomatoes cooked with cumin until they break down and thicken to a paste → saute at 120 °C (TM31 Varoma), reverse, speed 1, keeping the stated time, unless the step says simmer or adds liquid. Never use an id that is not in the technique library: thickening a flour, milk or cheese sauce is bechamel_white_sauce (6–8 min, 90 °C, speed 4), custard or egg-thickened sauce is custard_egg_sauce, and other thickening is simmer.",
    "- Cream stirred in and gently reheated → about 2–3 minutes at 90 °C, speed 2, reverse unless the recipe states a time. A step whose main action is melting chocolate is melt_chocolate (2–3 min, 50 °C, speed 2) even if mixing follows; put the mixing in subSteps.",
    "- Blend mode (blend_smooth on TM6/TM7) uses speed 8–10 or the Blend mode default (speed 8), never speed 2; the TM7 soup speed ≤ 2 rule is for manual simmer cooking, not Blend mode. A pot step that cooks florets or vegetables for a stated time and then blends until smooth is simmer at 100 °C, reverse, speed 1 for the stated time with a blend_smooth sub-step (about 30 s, Blend mode, speed 8).",
    "- Ingredients already listed as chopped, grated or sliced do not need a chopping step unless the step says to chop.",
    "- Bowl capacity: never plan a step whose ingredients exceed the selected model bowl (TM31 2.0 L; TM5/TM6/TM7 2.2 L). If a recipe is larger than the bowl, still convert it and say in note that it needs batches or fewer servings.",
    "- Manual timer limits: never set timeSec above the selected model manual cap (TM31 60 min = 3600 s; TM5/TM6/TM7 99 min = 5940 s) unless a long-duration guided mode such as Slow Cook, Sous-vide, Fermentation or Open Cooking is used. If the recipe states a longer time and no long mode applies, keep the cap and note the split-timer remaining time.",
    "- varomaSuggestion: when a recipe has a separate steaming, boiling or warming component (for example vegetables, fish, dumplings, rice or chicken) alongside a bowl step cooking at 100 °C or above, Varoma or steaming, and the bowl has capacity to spare, set one concise suggestion such as 'Steam the broccoli in the Varoma on top while the bowl cooks' or 'Cook the rice in the simmering basket while the bowl cooks'. Never suggest it during high-speed blending, kneading, or when the bowl is over capacity; otherwise use null or an empty string.",
    "- cleaningNote: between consecutive Thermomix bowl steps where bowl state matters, set a short cleaning note. When wet, savoury, oily, herb, onion or garlic residue precedes dry grinding, milling sugar or spices, whipping egg whites or cream, or a sweet batter, use 'Rinse and dry the bowl thoroughly before this step'. For a continuing savoury base (soup, stew, curry or sauce), use 'No need to clean the bowl' where helpful. Never add cleaning notes to manual, oven or first steps; otherwise use null or an empty string.",
    "Multi-action steps: when one recipe step clearly combines more than one Thermomix action (for example chop then sauté, simmer then blend, or warm milk then cook custard), set the main techniqueId for the step and list the extra actions in subSteps in the order they happen, each with its own techniqueId, short text and optional recipe timeSec. Keep every sub-step; return an empty subSteps array only when a single action is needed.",
    "A separate tempering or tadka pan (for example Tadka in its own section while the dal stays in the bowl) is manual_offmachine; do not sauté the tempering in the bowl holding the main dish.",
    "Recipe ingredient and step text may start with a section heading such as [Section: Tadka]; use each heading to keep separate parts of the recipe straight.",
    "Keep the recipe's own times where the recipe gives them: put that time in timeSec (in seconds) and otherwise use timeSec: null.",
    "Use the recipe's own quantities and ingredient amounts where given; do not invent amounts or ingredients.",
    "Set ingredientRefs to the zero-based indexes of the recipe ingredients used in that step, or [] when none apply.",
    "Do not invent time, temperature, speed, mode or accessory values. The library settings are applied by LadleLink from the chosen technique; anything else you write is ignored.",
    "Only use techniques listed for the selected model, and respect its profile limits.",
    "Use text for a short instruction for the step, and note for a short explanation when needed (empty string otherwise).",
    "Model limits and modes (manual-backed; follow these):",
    ...modelLimitsRulesForPrompt(model).map((rule) => `- ${rule}`),
    "Output only JSON matching the required schema. Do not include prose or Markdown.",
  ].join("\n");

  const user = [
    "## Selected model profile (use only this profile)",
    JSON.stringify(profileBlock, null, 2),
    "",
    "## User measurement units (preferred amounts)",
    JSON.stringify(measurementBlock, null, 2),
    "",
    "## Accessories owned (use only those with owned: true)",
    JSON.stringify(accessoryContextForPrompt(model, accessories), null, 2),
    "",
    "## Technique library for this model",
    JSON.stringify(techniques, null, 2),
    "",
    "## Examples",
    JSON.stringify(promptExamples(), null, 2),
    "",
    "## Recipe",
    JSON.stringify(formatRecipeForPrompt(recipe, prefs), null, 2),
    "",
    "## Required JSON schema",
    JSON.stringify(CONVERSION_SCHEMA, null, 2),
    "",
    "Convert the recipe into a converted Thermomix step sequence and return only the JSON object.",
  ].join("\n");

  return { system, user };
}
