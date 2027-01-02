import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ThermomixSettings, ThermomixStepSetting } from "@ladlelink/types";
import {
  DEFAULT_MEASUREMENT_PREFS,
  DEFAULT_THERMOMIX_SETTINGS,
  thermomixSourceStepIndexes,
} from "@ladlelink/types";
import {
  applyPostValidationAutoFixes,
  convertRecipe,
  estimateRecipeVolumeMl,
  parseAiJson,
  validateAiOutput,
} from "./convert.js";
import type { AiStepOutput, ConvertibleRecipe } from "./convert.js";
import { buildTechniqueLibrary, libraryVersion } from "./library.js";
import { profileVersion } from "./profiles.js";
import { buildConversionPrompt, PROMPT_VERSION } from "./prompt.js";
import {
  applyIngredientAmountsToStepText,
  preferredIngredientAmount,
  preferredIngredientLineForPrompt,
} from "./ingredients.js";
import { detectNonThermomixText } from "./repairs.js";

interface CapturedCall {
  url: string;
  method: string;
  headers: Headers;
  body: Record<string, unknown>;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function completion(content: string): Response {
  return jsonResponse({ choices: [{ message: { content } }] });
}

function captureFetch(handler: (call: CapturedCall) => Response | Promise<Response>): {
  fetchImpl: typeof fetch;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    let body: Record<string, unknown> = {};
    if (typeof init?.body === "string") {
      body = JSON.parse(init.body) as Record<string, unknown>;
    }
    const call: CapturedCall = {
      url,
      method: init?.method ?? "GET",
      headers,
      body,
    };
    calls.push(call);
    return handler(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function sequenceFetch(responses: Response[]): {
  fetchImpl: typeof fetch;
  calls: CapturedCall[];
} {
  const queue = [...responses];
  return captureFetch(() => {
    const next = queue.shift();
    if (!next) throw new Error("Unexpected extra AI request");
    return next;
  });
}

const recipe: ConvertibleRecipe = {
  title: "Test soup",
  servings: 4,
  ingredients: [
    { quantity: 1, unit: "cup", name: "onion" },
    { quantity: 0.5, unit: "cup", name: "milk" },
    { quantity: 100, unit: "g", name: "butter" },
  ],
  steps: ["Chop the onion.", "Melt the butter for 2 minutes."],
};

const settings: ThermomixSettings = {
  ...DEFAULT_THERMOMIX_SETTINGS,
  enabled: true,
  aiProvider: "openai",
  aiModel: "gpt-4o-mini",
};

const step = (overrides: Partial<AiStepOutput> & { stepIndex: number }): AiStepOutput => ({
  text: "Step",
  techniqueId: "chop_coarse",
  timeSec: null,
  ingredientRefs: [],
  note: "",
  ...overrides,
});

describe("Thermomix conversion prompt", () => {
  it("includes only the selected model profile and its technique library entries", () => {
    const tm6 = buildConversionPrompt(recipe, "TM6");
    assert.match(tm6.system, /selected Thermomix model only/);
    assert.match(tm6.system, /Do not invent time, temperature, speed, mode or accessory values/);
    assert.match(tm6.user, /"name": "Thermomix TM6"/);
    assert.equal(tm6.user.includes('"name": "Thermomix TM31"'), false);
    assert.equal(tm6.user.includes('"name": "Thermomix TM5"'), false);
    assert.equal(tm6.user.includes('"name": "Thermomix TM7"'), false);
    assert.equal(tm6.user.includes('"TM31":'), false);
    assert.equal(tm6.user.includes('"TM7":'), false);
    assert.match(tm6.user, /"id": "chop_coarse"/);
    assert.match(tm6.user, /"id": "manual_offmachine"/);
    assert.match(tm6.user, /"id": "slow_cook"/);
    assert.match(tm6.user, /"description": "Roughly chop vegetables/);
    assert.match(tm6.user, /"notes": "/);
    assert.match(tm6.system, /Equipment named in the original recipe does not make a step manual/);
    assert.match(
      tm6.system,
      /Use manual_offmachine \(not null\) only for actions the Thermomix cannot do/
    );
    assert.match(
      tm6.system,
      /Do not return null or default to manual when a Thermomix technique fits/
    );
    assert.match(tm6.system, /Whip cream → whip_cream/);
    assert.match(tm6.system, /beat egg whites with an electric mixer → whip_egg_whites/);
    assert.match(tm6.system, /Caramelise onions → caramelise_onions/);
    assert.match(tm6.system, /Risotto → risotto/);
    assert.match(tm6.system, /Mayonnaise.*→ emulsify/i);
    assert.match(tm6.system, /Hollandaise.*→ hollandaise/);
    assert.match(tm6.system, /butterfly.*80 °C/);
    assert.match(tm6.system, /Melt chocolate → melt_chocolate even if the recipe says microwave/);
    assert.match(tm6.system, /Cook flour in fat \(roux\)/);
    assert.match(tm6.system, /cook_roux/);
    assert.match(tm6.system, /cook_caramel/);
    assert.match(tm6.system, /Buttercream, frosting/);
    assert.match(tm6.system, /Soup blending: if a soup is blended/);
    assert.match(tm6.system, /separate tempering or tadka pan/);
    assert.match(
      tm6.system,
      /Custard or egg-thickened sauce → warm_milk followed by custard_egg_sauce/
    );
    assert.match(tm6.system, /Cake or muffin batter → mix_batter/);
    assert.match(tm6.system, /fish batter or pancake batter → mix_combine/);
    assert.match(tm6.system, /Keep every sub-step/);
    assert.match(tm6.system, /Mash: a step that says mash potatoes/);
    assert.match(tm6.system, /Pesto or herb chop/);
    assert.match(tm6.system, /Long onion cooking/);
    assert.match(tm6.system, /Melt butter, add flour and cook → cook_roux/);
    assert.match(tm6.system, /rice cooking step that continues from a simmering-basket step/);
    assert.match(tm6.system, /Whisking egg yolks and sugar → mix_combine/);
    assert.match(tm6.user, /knead Dough mode\/2 min/);
    assert.match(tm6.user, /start Thicken mode\/80°C/);
    assert.match(tm6.user, /Steaming mode 20 min\/speed 5/);
    assert.match(tm6.user, /Chop onion 3–5 sec\/speed 5/);
    assert.match(tm6.user, /Mash 20 s\/speed 3/);
    assert.match(tm6.user, /Pesto/);
    assert.equal(PROMPT_VERSION, "2027-01-02.1");
    assert.match(
      tm6.system,
      /Separate aromatic stages: when the recipe adds garlic .* only after the onions have softened/
    );
    assert.match(tm6.system, /Track bowl contents across converted steps/);
    assert.match(tm6.system, /Each step's settings must match the action its text describes/);
    assert.match(tm6.system, /subSteps/);
    assert.match(tm6.user, /"subSteps"/);
    assert.match(tm6.user, /## Examples/);
    assert.match(tm6.user, /## User measurement units/);
    assert.match(tm6.system, /sourceStepIndexes/);
    assert.match(tm6.user, /## Required JSON schema/);

    const tm31 = buildConversionPrompt(recipe, "TM31");
    assert.equal(tm31.user.includes('"id": "slow_cook"'), false);
    assert.equal(tm31.user.includes('"id": "ferment"'), false);
    assert.match(tm31.user, /"id": "chop_coarse"/);
    assert.match(tm31.user, /"temperature": "varoma"/);
  });

  it("prefixes ingredients and steps with their section headings", () => {
    const multi: ConvertibleRecipe = {
      ...recipe,
      ingredients: [
        { quantity: 1, unit: "cup", name: "red lentils" },
        { quantity: 1, unit: "tsp", name: "cumin seeds" },
      ],
      steps: ["Simmer the lentils.", "Fry the cumin seeds."],
      sections: [
        { kind: "ingredients", title: "Dal", at: 0 },
        { kind: "ingredients", title: "Tadka", at: 1 },
        { kind: "steps", title: "Dal", at: 0 },
        { kind: "steps", title: "Tadka", at: 1 },
      ],
    };
    const prompt = buildConversionPrompt(multi, "TM6");
    assert.match(prompt.user, /\[Section: Dal\] 191 g red lentils/);
    assert.match(prompt.user, /\[Section: Tadka\] 2 g cumin seeds/);
    assert.match(prompt.user, /\[Section: Dal\] Simmer the lentils\./);
    assert.match(prompt.user, /\[Section: Tadka\] Fry the cumin seeds\./);
    assert.match(prompt.user, /"ingredientIndex": 0/);
    assert.match(prompt.system, /\[Section: Tadka\]/);
  });
});

describe("Thermomix AI output validation", () => {
  it("accepts valid output in any order, orders it by stepIndex and ignores extra fields", () => {
    const raw = {
      steps: [
        {
          stepIndex: 1,
          text: "Second",
          techniqueId: "chop_coarse",
          timeSec: 30,
          ingredientRefs: [0],
          note: "",
          temperature: 999,
          speed: "10",
        },
        {
          stepIndex: 0,
          text: "First",
          techniqueId: null,
          timeSec: null,
          ingredientRefs: [],
          note: "By hand",
        },
      ],
    };
    const output = validateAiOutput(raw, 2);
    assert.equal(output.steps[0]!.stepIndex, 0);
    assert.equal(output.steps[1]!.stepIndex, 1);
    assert.deepEqual(Object.keys(output.steps[1]!).sort(), [
      "ingredientRefs",
      "note",
      "sourceStepIndexes",
      "stepIndex",
      "techniqueId",
      "text",
      "timeSec",
    ]);
  });

  it("repairs step-count drift by dropping extras and duplicates and filling missing steps", () => {
    const extra = validateAiOutput(
      { steps: [step({ stepIndex: 0 }), step({ stepIndex: 1 }), step({ stepIndex: 2 })] },
      2
    );
    assert.equal(extra.steps.length, 2);
    assert.deepEqual(
      extra.steps.map((item) => item.stepIndex),
      [0, 1]
    );
    assert.match(extra.repairs?.[0]?.message ?? "", /Dropped 1 out-of-range/);

    const missing = validateAiOutput(
      { steps: [step({ stepIndex: 0 }), step({ stepIndex: 1 })] },
      3,
      { fallbackText: (index) => `Recipe step ${index}` }
    );
    assert.equal(missing.steps.length, 3);
    assert.equal(missing.steps[2]!.techniqueId, "manual_offmachine");
    assert.equal(missing.steps[2]!.text, "Recipe step 2");
    assert.match(missing.repairs?.[0]?.message ?? "", /missing step 3/);

    const duplicate = validateAiOutput(
      {
        steps: [
          step({ stepIndex: 0, text: "First" }),
          step({ stepIndex: 0, text: "Again" }),
          step({ stepIndex: 1 }),
        ],
      },
      2
    );
    assert.equal(duplicate.steps.length, 2);
    assert.equal(duplicate.steps[0]!.text, "First");
    assert.match(duplicate.repairs?.[0]?.message ?? "", /repeated step 1/);
  });

  it("rejects malformed shapes and invalid step fields", () => {
    assert.throws(() => validateAiOutput(null, 1), /JSON object/);
    assert.throws(() => validateAiOutput({}, 1), /steps list/);
    assert.throws(
      () =>
        validateAiOutput(
          { steps: [step({ stepIndex: 0 }), step({ stepIndex: 1, techniqueId: "" })] },
          2
        ),
      /techniqueId/
    );
    assert.throws(
      () =>
        validateAiOutput(
          {
            steps: [step({ stepIndex: 0 }), { ...step({ stepIndex: 1 }), timeSec: "10" }],
          },
          2
        ),
      /timeSec/
    );
    assert.throws(
      () =>
        validateAiOutput(
          {
            steps: [step({ stepIndex: 0 }), { ...step({ stepIndex: 1 }), ingredientRefs: ["0"] }],
          },
          2
        ),
      /ingredientRefs/
    );
    assert.throws(
      () =>
        validateAiOutput(
          { steps: [step({ stepIndex: 0 }), step({ stepIndex: 1, note: 3 as unknown as string })] },
          2
        ),
      /note/
    );
  });

  it("parses plain, fenced and prose-wrapped JSON and rejects invalid text", () => {
    assert.deepEqual(parseAiJson('{"steps":[]}'), { steps: [] });
    assert.deepEqual(parseAiJson('```json\n{"steps":[]}\n```'), { steps: [] });
    assert.deepEqual(parseAiJson('Here is the result: {"steps":[]} thanks'), { steps: [] });
    assert.throws(() => parseAiJson("not json at all"), /not valid JSON/);
  });
});

describe("Thermomix conversion post-processing", () => {
  it("applies library settings, keeps recipe times and ignores AI-invented settings", async () => {
    const aiSteps = [
      step({ stepIndex: 0, text: "Chop the onion.", techniqueId: "chop_coarse" }),
      {
        ...step({
          stepIndex: 1,
          text: "Melt the butter for 2 minutes.",
          techniqueId: "melt_butter",
          timeSec: 120,
          ingredientRefs: [2],
          note: "Recipe time kept.",
        }),
        temperature: 999,
        speed: "10",
        mode: "bogus",
        accessory: "butterfly",
      },
    ];
    const { fetchImpl, calls } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe,
      model: "TM6",
      settings,
      apiKey: "secret-ai-key-1234",
      fetchImpl,
    });

    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.url, "https://api.openai.com/v1/chat/completions");
    assert.equal(calls[0]!.headers.get("authorization"), "Bearer secret-ai-key-1234");
    assert.equal(calls[0]!.body.model, "gpt-4o-mini");
    assert.equal(calls[0]!.body.temperature, 0);
    const responseFormat = calls[0]!.body.response_format as {
      type: string;
      json_schema: { strict: boolean; name: string };
    };
    assert.equal(responseFormat.type, "json_schema");
    assert.equal(responseFormat.json_schema.strict, true);
    assert.equal(responseFormat.json_schema.name, "thermomix_conversion");
    const messages = calls[0]!.body.messages as Array<{ role: string; content: string }>;
    assert.match(messages[0]!.content, /Do not invent/);
    assert.match(messages[1]!.content, /## Examples/);
    assert.equal(messages[1]!.content.includes('"name": "Thermomix TM31"'), false);

    assert.equal(result.model, "TM6");
    assert.equal(result.promptVersion, PROMPT_VERSION);
    assert.equal(result.profileVersion, profileVersion);
    assert.equal(result.libraryVersion, libraryVersion);
    assert.equal(result.aiProvider, "openai");
    assert.equal(result.aiModel, "gpt-4o-mini");

    const [first, second] = result.steps;
    assert.equal(first!.techniqueId, "chop_coarse");
    assert.equal(first!.timeSec, 5);
    assert.equal(first!.speed, "5");
    assert.equal(first!.reverse, false);
    assert.equal(first!.temperature, undefined);
    assert.equal(first!.mode, undefined);
    assert.equal(first!.note, undefined);
    assert.deepEqual(first!.flags, []);

    assert.equal(second!.techniqueId, "melt_butter");
    assert.equal(second!.timeSec, 120);
    assert.equal(second!.temperature, 60);
    assert.equal(second!.speed, "2");
    assert.equal(second!.reverse, false);
    assert.equal(second!.mode, undefined);
    assert.equal(second!.accessory, undefined);
    assert.equal(second!.note, "Recipe time kept.");
    assert.deepEqual(second!.ingredientRefs, [2]);
    assert.deepEqual(second!.flags, []);
    assert.deepEqual(result.flags, []);
  });

  it("ignores an AI-invented time when the recipe step gives no time", async () => {
    const aiSteps = [
      step({ stepIndex: 0, techniqueId: "chop_coarse", timeSec: 999 }),
      step({ stepIndex: 1, techniqueId: "melt_butter", timeSec: 300 }),
    ];
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.timeSec, 5);
    assert.equal(result.steps[1]!.timeSec, 300);
  });

  it("leaves settings empty and flags Needs settings when techniqueId is null and nothing fits", async () => {
    const aiSteps = [
      step({
        stepIndex: 0,
        techniqueId: null,
        timeSec: 600,
        ingredientRefs: [0],
        note: "Depends on the texture you want.",
      }),
      step({ stepIndex: 1, techniqueId: "chop_coarse" }),
    ];
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    const [first] = result.steps;
    assert.equal(first!.techniqueId, null);
    assert.equal(first!.timeSec, undefined);
    assert.equal(first!.speed, undefined);
    assert.equal(first!.temperature, undefined);
    assert.equal(first!.ingredientRefs, undefined);
    assert.equal(first!.note, "Depends on the texture you want.");
    assert.deepEqual(first!.flags, [
      { code: "needs_settings", severity: "warning", message: "Needs settings" },
    ]);
    assert.deepEqual(result.flags, first!.flags);
  });

  it("resolves accented and alias technique names before applying defaults", async () => {
    const recipeWithTime: ConvertibleRecipe = {
      ...recipe,
      steps: ["Sauté the onion.", "Fry gently for 2 minutes."],
    };
    const aiSteps = [
      step({ stepIndex: 0, text: "Sauté the onion.", techniqueId: "sauté" }),
      step({
        stepIndex: 1,
        text: "Fry gently for 2 minutes.",
        techniqueId: "fry gently",
        timeSec: 120,
      }),
    ];
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe: recipeWithTime,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    for (const [index, expectedTime] of [
      [0, 180],
      [1, 120],
    ] as const) {
      const stepResult = result.steps[index]!;
      assert.equal(stepResult.techniqueId, "saute");
      assert.equal(stepResult.timeSec, expectedTime);
      assert.equal(stepResult.temperature, 120);
      assert.equal(stepResult.speed, "1");
      assert.equal(stepResult.reverse, true);
      assert.equal(
        stepResult.flags.some((flag) => flag.code === "unknown_technique"),
        false
      );
      assert.deepEqual(stepResult.flags, []);
    }
  });

  it("normalises unknown techniques and rewrites model-unavailable ones, leaving no unknown id", async () => {
    const aiSteps = [
      step({ stepIndex: 0, techniqueId: "not_real", timeSec: 30, ingredientRefs: [0] }),
      step({ stepIndex: 1, techniqueId: "slow_cook", timeSec: 300 }),
    ];
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe,
      model: "TM31",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "chop_coarse");
    assert.equal(result.steps[0]!.timeSec, 5);
    assert.equal(result.steps[0]!.speed, "5");
    assert.equal(
      result.steps[0]!.flags.some((flag) => flag.code === "unknown_technique"),
      false
    );
    assert.equal(
      result.steps[0]!.flags.some(
        (flag) =>
          flag.code === "post_process_fix" &&
          /Normalised unknown technique “not_real” to Chop coarsely/.test(flag.message)
      ),
      true
    );
    assert.equal(result.steps[1]!.techniqueId, "simmer");
    assert.equal(result.steps[1]!.mode, undefined);
    assert.equal(
      result.steps[1]!.flags.some(
        (flag) => flag.code === "post_process_fix" && /Slow Cook/.test(flag.message)
      ),
      true
    );
    assert.equal(result.flags.length, 2);
  });

  it("retries once on invalid JSON or schema mismatch and then returns a readable error", async () => {
    const valid = JSON.stringify({
      steps: [
        step({ stepIndex: 0 }),
        step({ stepIndex: 1, techniqueId: "melt_butter", timeSec: 120 }),
      ],
    });
    const firstInvalid = sequenceFetch([completion("not json"), completion(valid)]);
    const recovered = await convertRecipe({
      recipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl: firstInvalid.fetchImpl,
    });
    assert.equal(firstInvalid.calls.length, 2);
    assert.equal(recovered.steps.length, 2);

    const malformed = JSON.stringify({
      steps: [
        {
          stepIndex: 0,
          text: "Bad technique",
          techniqueId: "",
          timeSec: null,
          ingredientRefs: [],
          note: "",
        },
      ],
    });
    const schemaRetry = sequenceFetch([completion(malformed), completion(valid)]);
    const recoveredSchema = await convertRecipe({
      recipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl: schemaRetry.fetchImpl,
    });
    assert.equal(schemaRetry.calls.length, 2);
    assert.equal(recoveredSchema.steps.length, 2);

    const twiceInvalid = sequenceFetch([completion("not json"), completion('{"wrong":true}')]);
    await assert.rejects(
      convertRecipe({
        recipe,
        model: "TM6",
        settings,
        apiKey: "key",
        fetchImpl: twiceInvalid.fetchImpl,
      }),
      /after two attempts/
    );
    assert.equal(twiceInvalid.calls.length, 2);
  });

  it("repairs extra or missing steps without a retry and flags the repair", async () => {
    const withExtra = JSON.stringify({
      steps: [
        step({ stepIndex: 0 }),
        step({ stepIndex: 1, techniqueId: "melt_butter", timeSec: 120 }),
        step({ stepIndex: 2, techniqueId: "manual_offmachine" }),
      ],
    });
    const extraFetch = sequenceFetch([completion(withExtra)]);
    const extra = await convertRecipe({
      recipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl: extraFetch.fetchImpl,
    });
    assert.equal(extraFetch.calls.length, 1);
    assert.equal(extra.steps.length, 2);
    assert.equal(
      extra.steps[1]!.flags.some(
        (flag) => flag.code === "post_process_fix" && /out-of-range|Dropped/.test(flag.message)
      ),
      true
    );

    const withMissing = JSON.stringify({ steps: [step({ stepIndex: 0 })] });
    const missingFetch = sequenceFetch([completion(withMissing)]);
    const missing = await convertRecipe({
      recipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl: missingFetch.fetchImpl,
    });
    assert.equal(missingFetch.calls.length, 1);
    assert.equal(missing.steps.length, 2);
    assert.equal(missing.steps[1]!.techniqueId, "manual_offmachine");
    assert.ok(missing.steps[1]!.note);
    assert.equal(
      missing.steps[1]!.flags.some(
        (flag) => flag.code === "post_process_fix" && /missing step 2/.test(flag.message)
      ),
      true
    );
  });

  it("falls back to JSON in the prompt after a schema failure and remembers it", async () => {
    const abacusSettings: ThermomixSettings = {
      ...settings,
      aiProvider: "abacus",
      aiModel: "gpt-4o-mini",
      aiBaseUrl: "",
    };
    const valid = JSON.stringify({
      steps: [
        step({ stepIndex: 0 }),
        step({ stepIndex: 1, techniqueId: "melt_butter", timeSec: 120 }),
      ],
    });
    const malformed = JSON.stringify({
      steps: [
        {
          stepIndex: 0,
          text: "Bad technique",
          techniqueId: "",
          timeSec: null,
          ingredientRefs: [],
          note: "",
        },
      ],
    });
    const queue = [completion(malformed), completion(valid)];
    const { fetchImpl, calls } = captureFetch(() => queue.shift() ?? completion(valid));
    const fallbackState = new Set<string>();
    await convertRecipe({
      recipe,
      model: "TM6",
      settings: abacusSettings,
      apiKey: "abacus-key",
      fetchImpl,
      fallbackState,
    });
    assert.equal(calls.length, 2);
    assert.ok(calls[0]!.body.response_format);
    assert.equal(calls[1]!.body.response_format, undefined);
    const messages = calls[1]!.body.messages as Array<{ role: string; content: string }>;
    assert.match(messages[0]!.content, /Return only JSON/i);
    assert.match(messages[0]!.content, /"required":\["steps"\]/);
    assert.equal(fallbackState.size, 1);

    const before = calls.length;
    await convertRecipe({
      recipe,
      model: "TM6",
      settings: abacusSettings,
      apiKey: "abacus-key",
      fetchImpl,
      fallbackState,
    });
    assert.equal(calls.length, before + 1);
    assert.equal(calls[calls.length - 1]!.body.response_format, undefined);
  });

  it("locks Abacus.AI calls to the preset URL and explicit pinned model", async () => {
    const abacusSettings: ThermomixSettings = {
      ...settings,
      aiProvider: "abacus",
      aiModel: "gpt-4o-mini",
      aiBaseUrl: "",
    };
    const valid = JSON.stringify({
      steps: [
        step({ stepIndex: 0 }),
        step({ stepIndex: 1, techniqueId: "melt_butter", timeSec: 120 }),
      ],
    });
    const { fetchImpl, calls } = captureFetch(() => completion(valid));
    const result = await convertRecipe({
      recipe,
      model: "TM6",
      settings: abacusSettings,
      apiKey: "abacus-key",
      fetchImpl,
    });
    assert.equal(calls[0]!.url, "https://routellm.abacus.ai/v1/chat/completions");
    assert.equal(calls[0]!.body.model, "gpt-4o-mini");
    assert.equal(calls[0]!.body.temperature, 0);
    assert.equal(result.aiProvider, "abacus");
  });

  it("maps a null technique to manual_offmachine only when the step is clearly manual", async () => {
    const manualRecipe: ConvertibleRecipe = {
      ...recipe,
      steps: ["Bake the cake in the oven for 30 minutes.", "Season to taste."],
    };
    const aiSteps = [
      step({
        stepIndex: 0,
        text: "Bake the cake in the oven for 30 minutes.",
        techniqueId: null,
        note: "",
      }),
      step({
        stepIndex: 1,
        text: "Season to taste.",
        techniqueId: null,
        note: "Depends on taste.",
      }),
    ];
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe: manualRecipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
    assert.deepEqual(result.steps[0]!.flags, []);
    assert.equal(result.steps[1]!.techniqueId, "manual_offmachine");
    assert.deepEqual(result.steps[1]!.flags, []);
    const deepFry = await convertRecipe({
      recipe: { ...recipe, steps: ["Deep-fry the chips until golden."] },
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() =>
        completion(
          JSON.stringify({
            steps: [
              step({
                stepIndex: 0,
                text: "Deep-fry the chips until golden.",
                techniqueId: null,
                note: "",
              }),
            ],
          })
        )
      ).fetchImpl,
    });
    assert.equal(deepFry.steps[0]!.techniqueId, "manual_offmachine");
  });

  it("suggests a technique for manual steps that clearly describe a convertible action", async () => {
    const suggestionRecipe: ConvertibleRecipe = {
      ...recipe,
      steps: [
        "Beat the egg whites in a bowl until stiff peaks form.",
        "Bake in the oven for 20 minutes.",
        "Melt the butter in a saucepan.",
        "Blend the soup with a stick blender until smooth.",
        "Knead the dough for 5 minutes.",
      ],
    };
    const aiSteps = suggestionRecipe.steps.map((text, stepIndex) =>
      step({ stepIndex, text, techniqueId: "manual_offmachine", note: "" })
    );
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe: suggestionRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    const suggestion = (index: number) =>
      result.steps[index]!.flags.find((flag) => flag.code === "technique_suggestion");
    for (const [index, techniqueId] of [
      [0, "whip_egg_whites"],
      [2, "melt_butter"],
      [3, "blend_smooth"],
      [4, "knead_dough"],
    ] as const) {
      assert.equal(result.steps[index]!.techniqueId, "manual_offmachine");
      const flag = suggestion(index);
      assert.ok(flag, `expected a suggestion for step ${index}`);
      assert.equal(flag.severity, "info");
      assert.match(flag.message, new RegExp(techniqueId));
    }
    assert.equal(suggestion(1), undefined);
  });

  it("maps null adding and mixing steps to mix_combine but keeps unclear null steps flagged", async () => {
    const mixRecipe: ConvertibleRecipe = {
      ...recipe,
      steps: [
        "Add the remaining ragu ingredients.",
        "Pour the milk in, mixing as you go.",
        "Remove from heat, add cheese and mix until melted.",
        "Chop the onion.",
      ],
    };
    const aiSteps = mixRecipe.steps.map((text, stepIndex) =>
      step({ stepIndex, text, techniqueId: null, note: "Unsure." })
    );
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe: mixRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    for (const index of [0, 1, 2]) {
      assert.equal(result.steps[index]!.techniqueId, "mix_combine");
      assert.equal(result.steps[index]!.timeSec, 20);
    }
    assert.equal(result.steps[3]!.techniqueId, null);
    assert.equal(
      result.steps[3]!.flags.some((flag) => flag.code === "needs_settings"),
      true
    );
  });

  it("carries multi-action steps in subSteps and validates them like normal steps", async () => {
    const multiRecipe: ConvertibleRecipe = {
      ...recipe,
      steps: ["Chop the onion, then sauté it in the butter for 3 minutes."],
    };
    const aiSteps = [
      {
        ...step({
          stepIndex: 0,
          text: multiRecipe.steps[0]!,
          techniqueId: "sauté",
          timeSec: 180,
          ingredientRefs: [0, 2],
        }),
        subSteps: [
          { techniqueId: "chop_coarse", text: "Chop the onion first.", timeSec: null, note: "" },
          { techniqueId: "mystery_move", text: "Mystery action.", timeSec: 5, note: "" },
        ],
      },
    ];
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe: multiRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    const main = result.steps[0]!;
    assert.equal(main.techniqueId, "saute");
    assert.equal(main.timeSec, 180);
    assert.equal(main.temperature, 120);
    assert.equal(main.subSteps?.length, 2);
    assert.equal(main.subSteps?.[0]!.techniqueId, "chop_coarse");
    assert.equal(main.subSteps?.[0]!.timeSec, 5);
    assert.equal(main.subSteps?.[0]!.speed, "5");
    assert.equal(main.subSteps?.[1]!.techniqueId, "manual_offmachine");
    assert.equal(
      main.subSteps?.[1]!.flags.some((flag) => flag.code === "unknown_technique"),
      false
    );
    assert.equal(
      main.flags.some((flag) => flag.code === "unknown_technique"),
      false
    );
    assert.equal(
      main.flags.some(
        (flag) =>
          flag.code === "post_process_fix" &&
          /Normalised unknown sub-step technique “mystery_move” to manual_offmachine/.test(
            flag.message
          )
      ),
      true
    );
  });

  it("uses step and ingredient wording for risky aliases", async () => {
    const aliasRecipe: ConvertibleRecipe = {
      ...recipe,
      ingredients: [
        { quantity: 200, unit: "g", name: "dark chocolate" },
        { quantity: 1, unit: "", name: "onion" },
        { quantity: 2, unit: "", name: "potatoes" },
        { quantity: 1, unit: "cup", name: "broccoli" },
      ],
      steps: [
        "Melt the chocolate.",
        "Brown the onions.",
        "Deep-fry the chips.",
        "Steam the broccoli in the simmering basket.",
        "Warm the milk.",
        "Heat the oil in a pan.",
      ],
    };
    const aiSteps = [
      step({ stepIndex: 0, text: aliasRecipe.steps[0]!, techniqueId: "melt" }),
      step({ stepIndex: 1, text: aliasRecipe.steps[1]!, techniqueId: "brown" }),
      step({ stepIndex: 2, text: aliasRecipe.steps[2]!, techniqueId: "fry" }),
      step({ stepIndex: 3, text: aliasRecipe.steps[3]!, techniqueId: "steam" }),
      step({ stepIndex: 4, text: aliasRecipe.steps[4]!, techniqueId: "warm" }),
      step({ stepIndex: 5, text: aliasRecipe.steps[5]!, techniqueId: "heat" }),
    ];
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe: aliasRecipe,
      model: "TM6",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "melt_chocolate");
    assert.equal(result.steps[0]!.temperature, 50);
    assert.equal(result.steps[1]!.techniqueId, "saute");
    assert.equal(result.steps[2]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[3]!.techniqueId, "steam_basket");
    assert.equal(result.steps[4]!.techniqueId, "warm_milk");
    assert.equal(result.steps[5]!.techniqueId, "manual_offmachine");
    assert.equal(
      result.steps[5]!.flags.some((flag) => flag.code === "unknown_technique"),
      false
    );
    assert.equal(
      result.steps[5]!.flags.some(
        (flag) =>
          flag.code === "post_process_fix" &&
          /Normalised unknown technique “heat” to manual_offmachine/.test(flag.message)
      ),
      true
    );
  });

  it("estimates bowl capacity without false positives and still warns on large batches", () => {
    const ing = (items: Array<[number, string, string]>): ConvertibleRecipe["ingredients"] =>
      items.map(([quantity, unit, name]) => ({ quantity, unit, name }));
    const pumpkinSoup = estimateRecipeVolumeMl(
      ing([
        [2, "tbsp", "olive oil"],
        [1, "", "brown onion"],
        [1, "kg", "pumpkin"],
        [1, "", "potato"],
        [1, "l", "vegetable stock"],
        [125, "ml", "cream"],
      ])
    );
    assert.equal(pumpkinSoup < 2200, true, `pumpkin soup ${pumpkinSoup}`);
    const cake = estimateRecipeVolumeMl(
      ing([
        [565, "g", "self-raising flour"],
        [440, "g", "caster sugar"],
        [80, "g", "cocoa powder"],
        [435, "ml", "milk"],
        [6, "", "egg"],
        [250, "g", "butter"],
      ])
    );
    assert.equal(cake < 2200, true, `cake ${cake}`);
    const rice = estimateRecipeVolumeMl(
      ing([
        [1, "cup", "white rice"],
        [1.5, "cup", "water"],
        [2, "cup", "white rice"],
        [3, "cup", "water"],
        [1, "cup", "white rice"],
        [2, "cup", "water"],
      ])
    );
    assert.equal(rice < 2200, true, `rice ${rice}`);
    const bigLasagna = estimateRecipeVolumeMl(
      ing([
        [1, "kg", "beef mince"],
        [800, "g", "canned crushed tomato"],
        [1, "cup", "red wine"],
        [4, "cup", "milk"],
        [60, "g", "butter"],
        [0.5, "cup", "flour"],
        [2, "cup", "cheese"],
      ])
    );
    assert.equal(bigLasagna > 2200, true, `lasagna ${bigLasagna}`);
    const frenchOnion = estimateRecipeVolumeMl(
      ing([
        [1.25, "kg", "brown onions"],
        [1.5, "l", "beef stock"],
        [0.75, "cup", "white wine"],
        [100, "g", "butter"],
      ])
    );
    assert.equal(frenchOnion > 2200, true, `onion soup ${frenchOnion}`);
    const wholeChickenSoup = estimateRecipeVolumeMl([
      { quantity: 1, unit: "whole", name: "chicken" },
      { quantity: 1.5, unit: "l", name: "water" },
      { quantity: 1, unit: "", name: "onion" },
    ]);
    assert.equal(wholeChickenSoup > 2200, true, `chicken soup ${wholeChickenSoup}`);
    const mysteryWeight = estimateRecipeVolumeMl(
      ing([
        [2.5, "kg", "mystery solid"],
        [100, "ml", "water"],
      ])
    );
    assert.equal(mysteryWeight > 2200, true, `unknown weight ${mysteryWeight}`);
    const notedWholeChicken = estimateRecipeVolumeMl([
      {
        quantity: 1,
        unit: "",
        name: "chicken",
        notes: "1.4 kg each",
      },
      { quantity: 1.5, unit: "l", name: "water" },
    ]);
    assert.equal(notedWholeChicken > 2200, true, `noted chicken ${notedWholeChicken}`);
  });

  it("converts mayonnaise, hollandaise and custard equipment steps in the draft", async () => {
    const equipmentRecipe: ConvertibleRecipe = {
      title: "Basic mayonnaise",
      servings: 4,
      ingredients: [
        { quantity: 3, unit: "", name: "egg yolks" },
        { quantity: 1, unit: "tbsp", name: "lemon juice" },
        { quantity: 1, unit: "pinch", name: "salt" },
        { quantity: 250, unit: "ml", name: "olive oil" },
      ],
      steps: [
        "Place the egg yolks, lemon juice and salt in a food processor and blend briefly.",
        "With the motor running, slowly pour the oil in a thin stream until emulsified.",
      ],
    };
    const { fetchImpl } = captureFetch(() =>
      completion(
        JSON.stringify({
          steps: equipmentRecipe.steps.map((text, stepIndex) =>
            step({ stepIndex, text, techniqueId: "manual_offmachine" })
          ),
        })
      )
    );
    const mayo = await convertRecipe({
      recipe: equipmentRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(mayo.steps[0]!.techniqueId, "mix_combine");
    assert.equal(mayo.steps[1]!.techniqueId, "emulsify");
    assert.equal(
      mayo.steps[1]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );

    const hollandaiseRecipe: ConvertibleRecipe = {
      ...equipmentRecipe,
      title: "Hollandaise sauce",
      steps: [
        "Whisk the egg yolks, lemon juice and salt in a bowl.",
        "Melt the butter until hot.",
        "With a stick blender running, slowly pour the butter into the yolks.",
        "Blitz for a further 10 seconds.",
      ],
    };
    const hollandaise = await convertRecipe({
      recipe: hollandaiseRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() =>
        completion(
          JSON.stringify({
            steps: hollandaiseRecipe.steps.map((text, stepIndex) =>
              step({ stepIndex, text, techniqueId: "manual_offmachine" })
            ),
          })
        )
      ).fetchImpl,
    });
    assert.equal(hollandaise.steps[0]!.techniqueId, "mix_combine");
    assert.equal(hollandaise.steps[1]!.techniqueId, "melt_butter");
    assert.equal(hollandaise.steps[2]!.techniqueId, "hollandaise");
    assert.equal(hollandaise.steps[2]!.accessory, "butterfly");
    assert.equal(hollandaise.steps[2]!.temperature, 80);
    assert.equal(hollandaise.steps[3]!.techniqueId, "hollandaise");
    assert.equal(hollandaise.steps[3]!.timeSec, 10);

    const custardRecipe: ConvertibleRecipe = {
      ...equipmentRecipe,
      title: "Custard (creme anglaise)",
      steps: [
        "Heat the milk and cream in a saucepan until simmering.",
        "Whisk the yolks and sugar in a bowl.",
        "Slowly pour the warm milk into the yolks while whisking.",
        "Cook the custard gently for 5 minutes, stirring constantly.",
      ],
    };
    const custard = await convertRecipe({
      recipe: custardRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() =>
        completion(
          JSON.stringify({
            steps: custardRecipe.steps.map((text, stepIndex) =>
              step({ stepIndex, text, techniqueId: "manual_offmachine" })
            ),
          })
        )
      ).fetchImpl,
    });
    assert.deepEqual(
      custard.steps.map((item) => item.techniqueId),
      ["warm_milk", "mix_combine", "emulsify", "custard_egg_sauce"]
    );
    assert.equal(custard.steps[0]!.temperature, 90);
    assert.equal(custard.steps[2]!.speed, "4");
    assert.equal(custard.steps[2]!.timeSec, 60);
    assert.equal(custard.steps[3]!.temperature, 80);
  });

  it("adds heat to flour roux, caramel, chocolate and buttercream steps and records a flag", async () => {
    const fixRecipe: ConvertibleRecipe = {
      title: "Caramel slice",
      servings: 6,
      ingredients: [
        { quantity: 20, unit: "g", name: "plain flour" },
        { quantity: 125, unit: "g", name: "butter" },
        { quantity: 400, unit: "g", name: "condensed milk" },
        { quantity: 200, unit: "g", name: "dark chocolate" },
        { quantity: 200, unit: "g", name: "icing sugar" },
      ],
      steps: [
        "Add the flour and cook, stirring, for 1 minute.",
        "Add the condensed milk and whisk constantly for 5 minutes until bubbling.",
        "Melt the chocolate in the microwave.",
        "Beat the butter and icing sugar, then mix in the melted chocolate.",
      ],
    };
    const aiSteps = [
      step({
        stepIndex: 0,
        text: fixRecipe.steps[0]!,
        techniqueId: "mix_combine",
        timeSec: 60,
      }),
      step({
        stepIndex: 1,
        text: fixRecipe.steps[1]!,
        techniqueId: "mix_combine",
        timeSec: 300,
      }),
      step({ stepIndex: 2, text: fixRecipe.steps[2]!, techniqueId: "manual_offmachine" }),
      step({ stepIndex: 3, text: fixRecipe.steps[3]!, techniqueId: "manual_offmachine" }),
    ];
    const result = await convertRecipe({
      recipe: fixRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() => completion(JSON.stringify({ steps: aiSteps }))).fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "cook_roux");
    assert.equal(result.steps[0]!.temperature, 100);
    assert.equal(result.steps[0]!.timeSec, 60);
    assert.equal(
      result.steps[0]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
    assert.equal(result.steps[1]!.techniqueId, "cook_caramel");
    assert.equal(result.steps[1]!.temperature, 110);
    assert.equal(result.steps[1]!.timeSec, 300);
    assert.equal(
      result.steps[1]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
    assert.equal(result.steps[2]!.techniqueId, "melt_chocolate");
    assert.equal(result.steps[2]!.temperature, 50);
    assert.equal(result.steps[3]!.techniqueId, "mix_combine");
    assert.equal(result.steps[3]!.speed, "3");

    const combinedRecipe: ConvertibleRecipe = {
      ...fixRecipe,
      steps: [
        "To make the buttercream, melt the chocolate in the microwave, then leave the melted chocolate to cool. Beat the spread and icing sugar together, then add the chocolate.",
      ],
    };
    const combined = await convertRecipe({
      recipe: combinedRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() =>
        completion(
          JSON.stringify({
            steps: [
              step({
                stepIndex: 0,
                text: combinedRecipe.steps[0]!,
                techniqueId: "manual_offmachine",
              }),
            ],
          })
        )
      ).fetchImpl,
    });
    assert.equal(combined.steps[0]!.techniqueId, "melt_chocolate");
    assert.equal(combined.steps[0]!.subSteps?.[0]!.techniqueId, "mix_combine");
  });

  it("adds a blend sub-step to a simmered soup and keeps it through review", async () => {
    const soupRecipe: ConvertibleRecipe = {
      title: "Easy pumpkin soup",
      servings: 4,
      ingredients: [
        { quantity: 1, unit: "", name: "onion" },
        { quantity: 1, unit: "kg", name: "pumpkin" },
        { quantity: 1, unit: "l", name: "vegetable stock" },
      ],
      steps: [
        "Chop the onion.",
        "Simmer the onion, pumpkin and stock for 20 minutes, then blend until smooth.",
      ],
    };
    const aiSteps = [
      step({ stepIndex: 0, text: soupRecipe.steps[0]!, techniqueId: "chop_coarse" }),
      step({
        stepIndex: 1,
        text: soupRecipe.steps[1]!,
        techniqueId: "simmer",
        timeSec: 1200,
      }),
    ];
    const reviewerSettings: ThermomixSettings = {
      ...settings,
      reviewer: {
        enabled: true,
        provider: "openai",
        model: "review-model",
        baseUrl: "",
      },
    };
    const { fetchImpl } = sequenceFetch([
      completion(JSON.stringify({ steps: aiSteps })),
      completion(JSON.stringify({ corrections: [] })),
    ]);
    const result = await convertRecipe({
      recipe: soupRecipe,
      model: "TM7",
      settings: reviewerSettings,
      apiKey: "key",
      fetchImpl,
    });
    const soupStep = result.steps[1]!;
    assert.equal(soupStep.techniqueId, "simmer");
    assert.equal(soupStep.subSteps?.length, 1);
    assert.equal(soupStep.subSteps?.[0]!.techniqueId, "blend_smooth");
    assert.equal(soupStep.subSteps?.[0]!.timeSec, 30);
    assert.equal(soupStep.subSteps?.[0]!.mode, "blend");
    assert.equal(
      soupStep.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
    assert.equal(result.reviewer.status, "applied");
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("does not suggest techniques for negative, informational or seasoning manual steps", async () => {
    const negativeRecipe: ConvertibleRecipe = {
      ...recipe,
      steps: [
        "DO NOT use a blender for mashed potatoes.",
        "Check rice type: white rice varieties for this recipe.",
        "Taste and adjust the seasoning with lemon juice and salt.",
        "Serve the soup with cream.",
      ],
    };
    const aiSteps = negativeRecipe.steps.map((text, stepIndex) =>
      step({ stepIndex, text, techniqueId: "manual_offmachine" })
    );
    const result = await convertRecipe({
      recipe: negativeRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() => completion(JSON.stringify({ steps: aiSteps }))).fetchImpl,
    });
    for (const item of result.steps) {
      assert.equal(
        item.flags.some((flag) => flag.code === "technique_suggestion"),
        false,
        `unexpected suggestion for "${negativeRecipe.steps[item.stepIndex]}"`
      );
    }
  });

  it("converts an optional marinade blitz to a cold blend", async () => {
    const marinadeRecipe: ConvertibleRecipe = {
      ...recipe,
      title: "Butter chicken",
      steps: [
        "Optional blitz: combine the marinade ingredients in a food processor and blend until smooth.",
      ],
    };
    const result = await convertRecipe({
      recipe: marinadeRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() =>
        completion(
          JSON.stringify({
            steps: [
              step({
                stepIndex: 0,
                text: marinadeRecipe.steps[0]!,
                techniqueId: "manual_offmachine",
              }),
            ],
          })
        )
      ).fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "blend_smooth");
    assert.equal(result.steps[0]!.temperature, undefined);
  });

  it("converts manual caramel cooking steps and microwave chocolate melt, leaving finishing steps manual", async () => {
    const caramelRecipe: ConvertibleRecipe = {
      title: "Caramel slice",
      servings: 12,
      ingredients: [
        { quantity: 125, unit: "g", name: "butter" },
        { quantity: 100, unit: "g", name: "brown sugar" },
        { quantity: 1, unit: "tsp", name: "vanilla extract" },
        { quantity: 400, unit: "g", name: "condensed milk" },
        { quantity: 200, unit: "g", name: "dark chocolate" },
        { quantity: 1, unit: "tbsp", name: "vegetable oil" },
      ],
      steps: [
        "Mix together the base ingredients and press into a pan.",
        "Place butter, sugar and vanilla in a saucepan over medium low heat. When the butter is melted, whisk to combine with sugar, then just leave it until it comes to a simmer.",
        "When bubbles appear, add condensed milk. Whisk constantly for 5 minutes until you start getting some big slow bubbles on the base.",
        "Once bubbles start appearing, whisk for 1 minute, then pour onto Base. Tilt pan to spread evenly.",
        "Bake for 12 minutes.",
        "Cool on counter for 20 minutes then refrigerate 30 minutes.",
        "Place chocolate and oil in a microwave proof bowl. Microwave in 30 second bursts, stirring in between, until chocolate is fully melted.",
        "Pour over caramel, spread with spatula.",
      ],
    };
    const aiSteps = caramelRecipe.steps.map((text, stepIndex) =>
      step({
        stepIndex,
        text,
        techniqueId: stepIndex === 0 ? "mix_combine" : "manual_offmachine",
      })
    );
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe: caramelRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl,
    });
    for (const index of [1, 2]) {
      const stepResult = result.steps[index]!;
      assert.equal(stepResult.techniqueId, "cook_caramel");
      assert.equal(stepResult.timeSec, 300);
      assert.equal(stepResult.temperature, 110);
      assert.equal(stepResult.speed, "2");
      assert.equal(stepResult.reverse, true);
      assert.equal(
        stepResult.flags.some((flag) => flag.code === "post_process_fix"),
        true
      );
    }
    assert.equal(result.steps[6]!.techniqueId, "melt_chocolate");
    assert.equal(result.steps[6]!.timeSec, 180);
    assert.equal(result.steps[6]!.temperature, 50);
    assert.equal(result.steps[6]!.speed, "2");
    for (const index of [3, 4, 5, 7]) {
      assert.equal(result.steps[index]!.techniqueId, "manual_offmachine");
      assert.equal(
        result.steps[index]!.flags.some((flag) => flag.code === "technique_suggestion"),
        false,
        `unexpected suggestion for step ${index}`
      );
    }

    const dryCaramelRecipe: ConvertibleRecipe = {
      title: "Toffee shards",
      servings: 4,
      ingredients: [{ quantity: 200, unit: "g", name: "sugar" }],
      steps: ["Heat the sugar in a saucepan until it melts into a dry caramel."],
    };
    const dry = await convertRecipe({
      recipe: dryCaramelRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() =>
        completion(
          JSON.stringify({
            steps: [
              step({
                stepIndex: 0,
                text: dryCaramelRecipe.steps[0]!,
                techniqueId: "manual_offmachine",
              }),
            ],
          })
        )
      ).fetchImpl,
    });
    assert.equal(dry.steps[0]!.techniqueId, "manual_offmachine");

    const chipsRecipe: ConvertibleRecipe = {
      title: "Chocolate chip muffins",
      servings: 6,
      ingredients: [
        { quantity: 200, unit: "g", name: "flour" },
        { quantity: 150, unit: "g", name: "chocolate chips" },
      ],
      steps: [
        "Fold the chocolate chips into the batter.",
        "Mix in the melted chocolate and cocoa.",
      ],
    };
    const chips = await convertRecipe({
      recipe: chipsRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() =>
        completion(
          JSON.stringify({
            steps: chipsRecipe.steps.map((text, stepIndex) =>
              step({ stepIndex, text, techniqueId: "mix_combine" })
            ),
          })
        )
      ).fetchImpl,
    });
    assert.notEqual(chips.steps[0]!.techniqueId, "melt_chocolate");
    assert.equal(chips.steps[0]!.techniqueId, "mix_combine");
    assert.notEqual(chips.steps[1]!.techniqueId, "melt_chocolate");
  });

  it("adds a fold sub-step to meringue steps and keeps shaping and baking manual", async () => {
    const pavlovaRecipe: ConvertibleRecipe = {
      title: "Classic pavlova",
      servings: 4,
      ingredients: [
        { quantity: 4, unit: "", name: "eggwhites" },
        { quantity: 1, unit: "cup", name: "caster sugar" },
        { quantity: 1, unit: "tsp", name: "white vinegar" },
        { quantity: 1, unit: "tsp", name: "vanilla extract" },
      ],
      steps: [
        "Preheat oven to 200°C and line a baking tray.",
        "Using an electric mixer, beat eggwhites and cream of tartar in a large bowl until soft peaks form. Add sugar, 1 tablespoon at a time, beating constantly until thick and glossy. Fold through vanilla and vinegar.",
        "Spoon meringue onto baking paper. Shape into a circle, then reduce oven to 100°C and bake for 1 1/4 hours.",
        "Spread with cream and top with raspberries. Serve.",
      ],
    };
    const aiSteps = [
      step({ stepIndex: 0, text: pavlovaRecipe.steps[0]!, techniqueId: "manual_offmachine" }),
      step({ stepIndex: 1, text: pavlovaRecipe.steps[1]!, techniqueId: "whip_egg_whites" }),
      step({ stepIndex: 2, text: pavlovaRecipe.steps[2]!, techniqueId: "manual_offmachine" }),
      step({ stepIndex: 3, text: pavlovaRecipe.steps[3]!, techniqueId: "manual_offmachine" }),
    ];
    const result = await convertRecipe({
      recipe: pavlovaRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() => completion(JSON.stringify({ steps: aiSteps }))).fetchImpl,
    });
    assert.equal(result.steps[1]!.techniqueId, "whip_egg_whites");
    const fold = result.steps[1]!.subSteps?.find((sub) => sub.techniqueId === "fold_reverse");
    assert.ok(fold);
    assert.equal(fold.timeSec, 15);
    assert.equal(fold.speed, "2");
    assert.equal(fold.reverse, true);
    assert.equal(
      result.steps[1]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
    assert.equal(result.steps[2]!.techniqueId, "manual_offmachine");
    assert.equal(
      result.steps[2]!.flags.some((flag) => flag.code === "technique_suggestion"),
      false
    );
  });

  it("boils a small sauce sub-step at 100 °C and keeps plating manual", async () => {
    const fishRecipe: ConvertibleRecipe = {
      title: "Steamed sea bass",
      servings: 4,
      ingredients: [
        { quantity: 1, unit: "", name: "sea bass" },
        { quantity: 1, unit: "tbsp", name: "light soy sauce" },
        { quantity: 1, unit: "tbsp", name: "vegetable oil" },
        { quantity: 1, unit: "tsp", name: "palm sugar" },
      ],
      steps: [
        "Steam the fish in a bamboo steamer for 15 minutes.",
        "Heat the soy sauces, oil and palm sugar in a saucepan with 1 tbsp water until boiling and bubbling, then top the fish and pour the hot liquid over.",
        "Transfer to a serving platter and top with spring onion. Pour the hot liquid over the fish to serve.",
      ],
    };
    const aiSteps = [
      step({ stepIndex: 0, text: fishRecipe.steps[0]!, techniqueId: "steam_varoma" }),
      {
        ...step({ stepIndex: 1, text: fishRecipe.steps[1]!, techniqueId: "mix_combine" }),
        subSteps: [
          {
            techniqueId: "warm_milk",
            text: "Heat the soy sauces, oil and palm sugar with 1 tbsp water until boiling.",
            timeSec: null,
            note: "",
          },
        ],
      },
      step({ stepIndex: 2, text: fishRecipe.steps[2]!, techniqueId: "manual_offmachine" }),
    ];
    const result = await convertRecipe({
      recipe: fishRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() => completion(JSON.stringify({ steps: aiSteps }))).fetchImpl,
    });
    const sauce = result.steps[1]!.subSteps?.[0];
    assert.ok(sauce);
    assert.equal(sauce.techniqueId, "warm_milk");
    assert.equal(sauce.temperature, 100);
    assert.equal(sauce.timeSec, 240);
    assert.equal(sauce.speed, "2");
    assert.equal(result.steps[2]!.techniqueId, "manual_offmachine");
    assert.equal(
      result.steps[2]!.flags.some((flag) => flag.code === "technique_suggestion"),
      false
    );
  });

  it("adds a gentle stir sub-step before a cornstarch slurry simmers", async () => {
    const stewRecipe: ConvertibleRecipe = {
      title: "Homemade beef stew",
      servings: 10,
      ingredients: [
        { quantity: 1, unit: "kg", name: "beef" },
        { quantity: 1, unit: "l", name: "water" },
        { quantity: 2, unit: "tbsp", name: "cornstarch" },
      ],
      steps: [
        "Brown the beef in oil.",
        "Add the water and simmer for 1 hour.",
        "Dissolve cornstarch in 2 teaspoons of cold water; stir into stew. Cover and simmer until beef is tender, about 1 hour.",
      ],
    };
    const aiSteps = [
      step({ stepIndex: 0, text: stewRecipe.steps[0]!, techniqueId: "brown_meat" }),
      step({ stepIndex: 1, text: stewRecipe.steps[1]!, techniqueId: "simmer", timeSec: 3600 }),
      step({ stepIndex: 2, text: stewRecipe.steps[2]!, techniqueId: "simmer", timeSec: 3600 }),
    ];
    const result = await convertRecipe({
      recipe: stewRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() => completion(JSON.stringify({ steps: aiSteps }))).fetchImpl,
    });
    const stir = result.steps[2]!.subSteps?.[0];
    assert.ok(stir);
    assert.equal(stir.techniqueId, "stir_gentle");
    assert.equal(stir.speed, "1");
    assert.equal(stir.reverse, true);
    assert.equal(result.steps[2]!.techniqueId, "simmer");
    assert.equal(
      result.steps[2]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
  });

  it("handles bread-machine kneading and proving while baking stays manual", async () => {
    const breadRecipe: ConvertibleRecipe = {
      title: "Bread Machine White Bread",
      servings: 10,
      ingredients: [
        { quantity: 375, unit: "ml", name: "lukewarm water" },
        { quantity: 500, unit: "g", name: "plain flour" },
        { quantity: 7, unit: "g", name: "instant yeast" },
      ],
      steps: [
        "Add the liquids to the bread pan first.",
        "Add the flour on top.",
        "Select the Basic White cycle and medium crust setting. Press start.",
        "Watch the first 2 to 3 minutes of kneading. The dough should form a smooth ball.",
        "Let the machine complete the cycle without opening the lid.",
        "Remove the loaf onto a wire rack as soon as the bake finishes.",
        "Cool completely before slicing.",
      ],
    };
    const aiSteps = breadRecipe.steps.map((text, stepIndex) =>
      step({
        stepIndex,
        text,
        techniqueId: stepIndex <= 1 ? "mix_combine" : "manual_offmachine",
      })
    );
    const result = await convertRecipe({
      recipe: breadRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() => completion(JSON.stringify({ steps: aiSteps }))).fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[1]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[3]!.techniqueId, "knead_dough");
    assert.equal(result.steps[3]!.timeSec, 120);
    assert.equal(result.steps[3]!.speed, "dough");
    assert.equal(result.steps[3]!.mode, "dough");
    assert.equal(result.steps[4]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[4]!.mode, undefined);
    assert.doesNotMatch(result.steps[4]!.note ?? "", /Fermentation mode \(/);
    assert.equal(result.steps[2]!.techniqueId, "knead_dough");
    assert.equal(result.steps[2]!.timeSec, 120);
    assert.equal(result.steps[2]!.mode, "dough");
    assert.equal(result.steps[5]!.techniqueId, "manual_offmachine");

    const tm31 = await convertRecipe({
      recipe: breadRecipe,
      model: "TM31",
      settings,
      apiKey: "key",
      fetchImpl: captureFetch(() => completion(JSON.stringify({ steps: aiSteps }))).fetchImpl,
    });
    assert.equal(tm31.steps[3]!.techniqueId, "knead_dough");
    assert.equal(tm31.steps[4]!.techniqueId, "manual_offmachine");
    assert.equal(tm31.steps[5]!.techniqueId, "manual_offmachine");
  });
});

describe("Thermomix battery 5 post-processing fixes", () => {
  const simpleRecipe = (title: string, steps: string[]): ConvertibleRecipe => ({
    title,
    servings: 4,
    ingredients: [
      { quantity: 1, unit: "tbsp", name: "olive oil" },
      { quantity: 1, unit: "cup", name: "cream" },
      { quantity: 100, unit: "g", name: "butter" },
      { quantity: 100, unit: "g", name: "sugar" },
    ],
    steps,
  });

  async function runFix(
    recipe: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    model: "TM31" | "TM5" | "TM6" | "TM7" = "TM7"
  ) {
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    return convertRecipe({ recipe, model, settings, apiKey: "key", fetchImpl });
  }

  it("keeps an overnight marinade manual, fries chillies with sauté, and keeps tadka manual", async () => {
    const recipe = simpleRecipe("Butter chicken dal", [
      "Marinade: Combine the Marinade ingredients with the chicken in a bowl. Cover and refrigerate overnight, or up to 24 hours (minimum 3 hrs).",
      "Heat ghee/oil in a heavy based saucepan over high heat. Add green chillies and fry for a minute until starting to blister.",
      "Add lentils and simmer for 30 minutes.",
      "Heat ghee in a small pan over medium heat until hot but not smoking.",
      "Add cumin and mustard seeds, stir until cumin is slightly golden.",
      "Then add chillies and cook for 20 seconds, then add eschallots and cook until tinged with gold. Don't let the spices burn!",
      "Immediately pour into Dahl.",
    ]);
    const aiSteps: AiStepOutput[] = [
      step({ stepIndex: 0, techniqueId: "mix_combine" }),
      step({ stepIndex: 1, techniqueId: "melt_butter" }),
      step({ stepIndex: 2, techniqueId: "simmer" }),
      step({ stepIndex: 3, techniqueId: "melt_butter" }),
      step({ stepIndex: 4, techniqueId: "saute" }),
      step({ stepIndex: 5, techniqueId: "saute" }),
      step({ stepIndex: 6, techniqueId: "mix_combine" }),
    ];
    const result = await runFix(recipe, aiSteps);
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[1]!.techniqueId, "saute");
    assert.equal(result.steps[1]!.temperature, 120);
    assert.equal(result.steps[2]!.techniqueId, "simmer");
    assert.equal(result.steps[3]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[4]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[5]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[6]!.techniqueId, "manual_offmachine");
    assert.equal(
      result.steps[3]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
  });

  it("keeps the buttercream mix sub-step with melting chocolate", async () => {
    const recipe = simpleRecipe("Vegan chocolate cake", [
      "To make the buttercream, put the chocolate into a heatproof bowl and melt in the microwave, stirring every 30 seconds. Leave the melted chocolate to cool for 5 mins. Beat the dairy-free spread and icing sugar together, then add cocoa.",
    ]);
    const result = await runFix(recipe, [step({ stepIndex: 0, techniqueId: "melt_chocolate" })]);
    assert.equal(result.steps[0]!.techniqueId, "melt_chocolate");
    assert.equal(
      result.steps[0]!.subSteps?.some((sub) => sub.techniqueId === "mix_combine"),
      true
    );
  });

  it("boils a small sauce for about 4 minutes at 100 °C on both simmer and reduce AI drafts", async () => {
    const recipe = simpleRecipe("Steamed sea bass", [
      "Heat the soy sauces, oil and palm sugar in a saucepan with 1 tbsp water until boiling and bubbling. Top the fish.",
    ]);
    for (const techniqueId of ["simmer", "reduce"]) {
      const result = await runFix(recipe, [
        step({
          stepIndex: 0,
          techniqueId,
          ...(techniqueId === "simmer" ? { timeSec: 1200 } : {}),
        }),
      ]);
      assert.equal(result.steps[0]!.techniqueId, "simmer");
      assert.equal(result.steps[0]!.timeSec, 240);
      assert.equal(result.steps[0]!.temperature, 100);
      assert.equal(result.steps[0]!.speed, "2");
      assert.equal(
        result.steps[0]!.flags.some((flag) => flag.code === "heat_needs_time"),
        false
      );
    }
  });

  it("reheats a cream step at about 90 °C and removes a spurious mix sub-step on simmer", async () => {
    const recipe = simpleRecipe("Easy pumpkin soup", [
      "Add garlic, coriander, cumin and nutmeg and cook, stirring, for 30 seconds.",
      "Return soup to pan, stir through cream 1/2 cup thin cream and reheat gently. Season and add nutmeg.",
    ]);
    const result = await runFix(recipe, [
      step({
        stepIndex: 0,
        techniqueId: "simmer",
        timeSec: 1800,
        subSteps: [
          {
            techniqueId: "mix_combine",
            text: "Add garlic, coriander, cumin, and nutmeg, then cook for 30 seconds.",
            timeSec: null,
            note: "",
          },
          {
            techniqueId: "blend_smooth",
            text: "Blend the soup until smooth.",
            timeSec: 30,
            note: "",
          },
        ],
      }),
      step({ stepIndex: 1, techniqueId: "mix_combine" }),
    ]);
    assert.deepEqual(
      result.steps[0]!.subSteps?.map((sub) => sub.techniqueId),
      ["blend_smooth"]
    );
    assert.equal(result.steps[1]!.techniqueId, "simmer");
    assert.equal(result.steps[1]!.timeSec, 150);
    assert.equal(result.steps[1]!.temperature, 90);
    assert.equal(result.steps[1]!.speed, "2");
    assert.equal(result.steps[1]!.reverse, true);
  });

  it("cooks the first caramel simmer step as cook_caramel", async () => {
    const recipe = simpleRecipe("Caramel Slice", [
      "Place butter, sugar and vanilla in a saucepan over medium low heat. When the butter is melted, whisk to combine with sugar, then just leave it until it comes to a simmer.",
    ]);
    const result = await runFix(recipe, [step({ stepIndex: 0, techniqueId: "melt_butter" })]);
    assert.equal(result.steps[0]!.techniqueId, "cook_caramel");
    assert.equal(result.steps[0]!.temperature, 110);
  });

  it("rescues manual drafts for dal frying, fry-pan chicken and custard cooking", async () => {
    const dalRecipe = simpleRecipe("Dal (Indian Lentil Curry)", [
      "Heat ghee/oil in a heavy based saucepan over high heat. Add green chillies and fry for a minute until starting to blister.",
      "Add onions and fry until softened.",
      "Heat ghee in a small pan over medium heat until hot but not smoking.",
      "Immediately pour into Dahl.",
    ]);
    const dal = await runFix(dalRecipe, [
      step({ stepIndex: 0, techniqueId: "manual_offmachine" }),
      step({ stepIndex: 1, techniqueId: "manual_offmachine" }),
      step({ stepIndex: 2, techniqueId: "manual_offmachine" }),
      step({ stepIndex: 3, techniqueId: "manual_offmachine" }),
    ]);
    assert.equal(dal.steps[0]!.techniqueId, "saute");
    assert.equal(dal.steps[1]!.techniqueId, "saute");
    assert.equal(dal.steps[2]!.techniqueId, "manual_offmachine");
    assert.equal(dal.steps[3]!.techniqueId, "manual_offmachine");

    const chicken = await runFix(
      simpleRecipe("Butter Chicken", [
        "Place chicken in the fry pan and cook for around 3 minutes, or until the chicken is white all over.",
      ]),
      [step({ stepIndex: 0, techniqueId: "manual_offmachine" })]
    );
    assert.equal(chicken.steps[0]!.techniqueId, "saute");

    const custard = await runFix(
      simpleRecipe("Custard (aka Creme Anglaise)", [
        "Return to low heat. Whisk regularly for 3 minutes, then constantly for 5 minutes, or until the custard coats the back of a spoon.",
      ]),
      [step({ stepIndex: 0, techniqueId: "manual_offmachine" })]
    );
    assert.equal(custard.steps[0]!.techniqueId, "custard_egg_sauce");
  });

  it("rewrites Slow Cook and Fermentation for TM31/TM5 and sets TM7 Steaming defaults", async () => {
    const recipe = simpleRecipe("Bread and stew", [
      "Simmer the stew slowly for 2 hours.",
      "Let the dough prove until doubled.",
    ]);
    const tm31 = await runFix(
      recipe,
      [
        step({ stepIndex: 0, techniqueId: "slow_cook", timeSec: 7200 }),
        step({ stepIndex: 1, techniqueId: "ferment" }),
      ],
      "TM31"
    );
    assert.equal(tm31.steps[0]!.techniqueId, "simmer");
    assert.equal(tm31.steps[0]!.temperature, 100);
    assert.equal(tm31.steps[0]!.reverse, true);
    assert.equal(tm31.steps[0]!.speed, "1");
    const tm31Prove = tm31.steps.find((item) => (item.sourceStepIndexes ?? []).includes(1));
    assert.equal(tm31Prove?.techniqueId, "manual_offmachine");
    assert.match(tm31Prove?.note ?? "", /warm place/i);

    const tm7 = await runFix(
      simpleRecipe("Steamed fish", ["Steam the fish in the oven for 15 minutes."]),
      [step({ stepIndex: 0, techniqueId: "steam_varoma", timeSec: 900 })],
      "TM7"
    );
    assert.equal(tm7.steps[0]!.mode, "steaming");
    assert.equal(tm7.steps[0]!.speed, "5");
    assert.equal(tm7.steps[0]!.temperature, undefined);
    assert.equal(
      tm7.steps[0]!.flags.some((flag) => flag.severity === "error"),
      false
    );
  });
});

describe("Thermomix battery 6 deterministic fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const aiStep = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    overrides: Partial<AiStepOutput> = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: null,
    ingredientRefs: [],
    note: "",
    ...overrides,
  });
  async function run(
    recipe: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    model: "TM31" | "TM5" | "TM6" | "TM7" = "TM7",
    overrideLibrary?: ReturnType<typeof buildTechniqueLibrary>
  ) {
    const { fetchImpl, calls } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    const result = await convertRecipe({
      recipe,
      model,
      settings,
      apiKey: "key",
      fetchImpl,
      ...(overrideLibrary ? { library: overrideLibrary } : {}),
    });
    return { result, calls };
  }

  it("turns mash steps into mash and never blend_smooth", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Creamy mashed potato",
      servings: 4,
      ingredients: [ingredient("potatoes", 800, "g"), ingredient("milk", 100, "ml")],
      steps: ["Add the flavourings then mash well, using milk to make it looser if desired."],
    };
    for (const techniqueId of ["mix_combine", "blend_smooth"]) {
      const { result } = await run(recipe, [aiStep(0, recipe.steps[0]!, techniqueId)]);
      assert.equal(result.steps[0]!.techniqueId, "mash");
      assert.equal(result.steps[0]!.timeSec, 20);
      assert.equal(result.steps[0]!.speed, "3");
      assert.equal(result.steps[0]!.reverse, true);
      assert.notEqual(result.steps[0]!.techniqueId, "blend_smooth");
      assert.equal(
        result.steps[0]!.flags.some((flag) => flag.code === "post_process_fix"),
        true
      );
    }

    const negated: ConvertibleRecipe = {
      ...recipe,
      steps: ["Drain the potatoes; do not mash them yet."],
    };
    const keep = await run(negated, [aiStep(0, negated.steps[0]!, "mix_combine")]);
    assert.equal(keep.result.steps[0]!.techniqueId, "mix_combine");

    const withSub = {
      ...aiStep(0, recipe.steps[0]!, "mix_combine"),
      subSteps: [{ techniqueId: "mash", text: "Mash the potatoes well.", timeSec: null, note: "" }],
    };
    const kept = await run(recipe, [withSub]);
    assert.equal(kept.result.steps[0]!.techniqueId, "mix_combine");
    assert.equal(kept.result.steps[0]!.subSteps?.[0]!.techniqueId, "mash");
  });

  it("converts pesto blitz to chop_fine and oil while blitzing to emulsify at speed 5–7", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Pesto",
      servings: 4,
      ingredients: [
        ingredient("basil leaves", 60, "g"),
        ingredient("pine nuts", 40, "g"),
        ingredient("olive oil", 100, "ml"),
      ],
      steps: [
        "Blitz pesto - Place all ingredients except olive oil in a food processor or blender. Blitz until finely chopped.",
        "Add oil while blitzing - With the motor running, slowly pour the oil in through the feeder tube. Blitz until smooth.",
      ],
    };
    const { result } = await run(recipe, [
      aiStep(0, recipe.steps[0]!, "mix_combine"),
      aiStep(1, recipe.steps[1]!, "mix_combine"),
    ]);
    assert.equal(result.steps[0]!.techniqueId, "chop_fine");
    assert.equal(result.steps[0]!.timeSec, 10);
    assert.equal(result.steps[0]!.speed, "7");
    assert.equal(result.steps[1]!.techniqueId, "emulsify");
    assert.equal(result.steps[1]!.timeSec, 60);
    assert.equal(result.steps[1]!.speed, "5");
    assert.notEqual(result.steps[1]!.techniqueId, "mix_combine");
  });

  it("caramelises long-cooked onions at 120 °C or Varoma and keeps TM31 right", async () => {
    const recipe: ConvertibleRecipe = {
      title: "French onion soup",
      servings: 4,
      ingredients: [ingredient("onions", 1.25, "kg"), ingredient("butter", 50, "g")],
      steps: [
        "Cook the sliced onions over medium-low heat for 30 minutes until soft, then 20-30 minutes until deep golden.",
      ],
    };
    const tm7 = await run(recipe, [aiStep(0, recipe.steps[0]!, "simmer")]);
    assert.equal(tm7.result.steps[0]!.techniqueId, "caramelise_onions");
    assert.equal(tm7.result.steps[0]!.temperature, 120);
    assert.equal(tm7.result.steps[0]!.speed, "1");
    assert.equal(tm7.result.steps[0]!.reverse, true);
    assert.equal(tm7.result.steps[0]!.timeSec, 1800);
    const tm31 = await run(recipe, [aiStep(0, recipe.steps[0]!, "simmer")], "TM31");
    assert.equal(tm31.result.steps[0]!.techniqueId, "caramelise_onions");
    assert.equal(tm31.result.steps[0]!.temperature, "varoma");
    assert.equal(tm31.result.steps[0]!.timeSec, 1800);
  });

  it("cooks a melted butter and flour step as a roux", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Cheese sauce",
      servings: 4,
      ingredients: [ingredient("butter", 50, "g"), ingredient("plain flour", 50, "g")],
      steps: [
        "Melt the butter in a saucepan, add the flour and cook, mixing constantly, for 1 minute.",
      ],
    };
    const { result } = await run(recipe, [
      aiStep(0, recipe.steps[0]!, "melt_butter", { timeSec: 180 }),
    ]);
    assert.equal(result.steps[0]!.techniqueId, "cook_roux");
    assert.equal(result.steps[0]!.timeSec, 60);
    assert.equal(result.steps[0]!.temperature, 100);
    assert.equal(result.steps[0]!.speed, "1");
  });

  it("continues rice cooking in the basket after a basket step", async () => {
    const recipe: ConvertibleRecipe = {
      title: "How to cook rice",
      servings: 4,
      ingredients: [ingredient("white rice", 300, "g"), ingredient("water", 600, "ml")],
      steps: [
        "Bring the water and rice to a simmer in a saucepan.",
        "Cook 13 minutes - Cook for 13 minutes. Do not stir, do not remove lid. Water should now all be absorbed.",
      ],
    };
    const { result } = await run(recipe, [
      aiStep(0, recipe.steps[0]!, "cook_rice_basket"),
      aiStep(1, recipe.steps[1]!, "manual_offmachine", { note: "This step is manual." }),
    ]);
    assert.equal(result.steps[1]!.techniqueId, "cook_rice_basket");
    assert.equal(result.steps[1]!.timeSec, 780);
    assert.equal(result.steps[1]!.temperature, 100);
    assert.equal(result.steps[1]!.speed, "4");
    assert.equal(result.steps[1]!.accessory, "simmering_basket");
    assert.equal(
      result.steps[1]!.flags.some(
        (flag) => flag.code === "post_process_fix" && /simmering basket/i.test(flag.message)
      ),
      true
    );
  });

  it("keeps whisked yolks and yolk/lemon/salt steps as mix_combine", async () => {
    const yolks: ConvertibleRecipe = {
      title: "Custard",
      servings: 4,
      ingredients: [ingredient("egg yolks", 3), ingredient("sugar", 75, "g")],
      steps: [
        "Meanwhile, place yolks and sugar in a bowl. Whisk for 2 minutes until it becomes a bit pale.",
      ],
    };
    for (const techniqueId of ["whip_egg_whites", "whip_cream"]) {
      const { result } = await run(yolks, [aiStep(0, yolks.steps[0]!, techniqueId)]);
      assert.equal(result.steps[0]!.techniqueId, "mix_combine");
      assert.equal(result.steps[0]!.timeSec, 120);
      assert.equal(result.steps[0]!.speed, "3");
    }
    const mayo: ConvertibleRecipe = {
      title: "Basic mayonnaise",
      servings: 4,
      ingredients: [
        ingredient("egg yolks", 3),
        ingredient("lemon juice", 2, "tsp"),
        ingredient("salt", 1, "pinch"),
      ],
      steps: ["Place the egg yolks, lemon juice and salt in a large bowl."],
    };
    const { result } = await run(mayo, [aiStep(0, mayo.steps[0]!, "emulsify")]);
    assert.equal(result.steps[0]!.techniqueId, "mix_combine");
    assert.equal(result.steps[0]!.timeSec, 20);
    assert.equal(result.steps[0]!.speed, "3");
  });

  it("post-validation auto-fixes temperatures, time caps and section 9.6 defaults without touching manual steps", () => {
    const recipe: ConvertibleRecipe = {
      title: "Auto fixes",
      servings: 4,
      ingredients: [ingredient("onion"), ingredient("garlic"), ingredient("cream", 200, "ml")],
      steps: [
        "Sauté the onion over high heat.",
        "Sauté the onion gently over low heat.",
        "Chop the onion and garlic.",
        "Chop the onion.",
        "Whip the cream until soft peaks form.",
        "Whip the egg whites until soft peaks form.",
        "Melt the chocolate gently.",
        "Melt the butter.",
        "Simmer the sauce for a very long time.",
        "Cook the caramel sauce.",
      ],
    };
    const fixed = applyPostValidationAutoFixes(
      "TM7",
      recipe,
      [
        {
          stepIndex: 0,
          techniqueId: "saute",
          timeSec: 180,
          temperature: 100,
          speed: "2",
          flags: [],
        },
        {
          stepIndex: 1,
          techniqueId: "saute",
          timeSec: 180,
          temperature: 100,
          speed: "2",
          flags: [],
        },
        { stepIndex: 2, techniqueId: "chop_coarse", timeSec: 5, speed: "5", flags: [] },
        { stepIndex: 3, techniqueId: "chop_fine", timeSec: 10, speed: "7", flags: [] },
        { stepIndex: 4, techniqueId: "whip_cream", speed: "3.5", flags: [] },
        { stepIndex: 5, techniqueId: "whip_egg_whites", speed: "5", flags: [] },
        {
          stepIndex: 6,
          techniqueId: "melt_chocolate",
          timeSec: 600,
          temperature: 55,
          speed: "3",
          flags: [],
        },
        {
          stepIndex: 7,
          techniqueId: "melt_butter",
          timeSec: 180,
          temperature: 80,
          speed: "3",
          flags: [],
        },
        {
          stepIndex: 8,
          techniqueId: "simmer",
          timeSec: 9000,
          temperature: 100,
          speed: "1",
          flags: [{ code: "time_over_max", severity: "warning", message: "old" }],
        },
        {
          stepIndex: 9,
          techniqueId: "cook_caramel",
          timeSec: 300,
          temperature: 100,
          speed: "2",
          flags: [],
        },
      ],
      buildTechniqueLibrary()
    );
    assert.equal(fixed[0]!.temperature, 120);
    assert.equal(fixed[0]!.speed, "1");
    assert.equal(fixed[1]!.temperature, 100);
    assert.equal(fixed[1]!.speed, "1");
    assert.equal(fixed[2]!.timeSec, 3);
    assert.equal(fixed[2]!.speed, "7");
    assert.equal(fixed[3]!.timeSec, 5);
    assert.equal(fixed[3]!.speed, "5");
    assert.equal(fixed[4]!.speed, "4");
    assert.equal(fixed[4]!.timeSec, 15);
    assert.equal(fixed[4]!.accessory, "butterfly");
    assert.equal(fixed[5]!.speed, "3.5");
    assert.equal(fixed[5]!.accessory, "butterfly");
    assert.equal(fixed[6]!.temperature, 50);
    assert.equal(fixed[6]!.speed, "2");
    assert.equal(fixed[6]!.timeSec, 180);
    assert.equal(fixed[7]!.temperature, 60);
    assert.equal(fixed[7]!.speed, "2");
    assert.equal(fixed[8]!.timeSec, 9000);
    assert.equal(fixed[8]!.techniqueId, "slow_cook");
    assert.equal(fixed[8]!.mode, "slow_cook");
    assert.equal(fixed[8]!.temperature, 98);
    assert.equal(fixed[8]!.speed, undefined);
    assert.equal(fixed[8]!.reverse, undefined);
    assert.equal(
      fixed[8]!.flags.some((flag) => flag.code === "time_over_max"),
      false
    );
    assert.equal(
      fixed[8]!.flags.some(
        (flag) => flag.code === "post_process_fix" && /Slow Cook/.test(flag.message)
      ),
      true
    );
    assert.equal(fixed[9]!.temperature, 110);
    assert.equal(
      fixed.every((step) => step.flags.some((flag) => flag.code === "post_process_fix")),
      true
    );
    assert.equal(
      applyPostValidationAutoFixes(
        "TM31",
        { ...recipe, steps: ["Cook the caramel sauce."] },
        [
          {
            stepIndex: 0,
            techniqueId: "cook_caramel",
            timeSec: 300,
            temperature: 100,
            speed: "2",
            flags: [],
          },
        ],
        buildTechniqueLibrary()
      )[0]!.temperature,
      100
    );

    const manual = [
      {
        stepIndex: 0,
        techniqueId: "manual_offmachine" as const,
        timeSec: 9000,
        temperature: 100 as const,
        speed: "2",
        flags: [],
      },
      { stepIndex: 1, techniqueId: null, temperature: 100 as const, speed: "2", flags: [] },
    ];
    assert.deepEqual(
      applyPostValidationAutoFixes("TM7", recipe, manual, buildTechniqueLibrary()),
      manual
    );
  });

  it("makes one validator-error repair call and keeps the better result", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Repair test",
      servings: 2,
      ingredients: [ingredient("sauce", 1, "cup")],
      steps: ["Stir the sauce for 1 minute."],
    };
    const badLibrary = buildTechniqueLibrary([
      {
        techniqueId: "mash",
        model: "TM7",
        settings: { timeSec: 20, speed: "12", reverse: true },
        createdAt: "2026-12-21T00:00:00.000Z",
        updatedAt: "2026-12-21T00:00:00.000Z",
      },
    ]);
    const first = [aiStep(0, recipe.steps[0]!, "mash")];
    const repaired = [aiStep(0, recipe.steps[0]!, "mix_combine")];
    const queueFetchOk = (replies: Array<{ content?: string; status?: number }>) => {
      const queue = [...replies];
      const calls: CapturedCall[] = [];
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        const body =
          typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
        calls.push({
          url: String(input),
          method: init?.method ?? "GET",
          headers: new Headers(init?.headers),
          body,
        });
        const next = queue.shift();
        if (!next) throw new Error("Unexpected extra AI request");
        if (next.status && next.status >= 400) {
          return jsonResponse({ error: { message: "provider failed" } }, next.status);
        }
        return completion(next.content ?? "");
      }) as typeof fetch;
      return { fetchImpl, calls };
    };

    const ok = queueFetchOk([
      { content: JSON.stringify({ steps: first }) },
      { content: JSON.stringify({ steps: repaired }) },
    ]);
    const fixed = await convertRecipe({
      recipe,
      model: "TM7",
      settings,
      apiKey: "repair-secret-key",
      library: badLibrary,
      fetchImpl: ok.fetchImpl,
    });
    assert.equal(ok.calls.length, 2);
    const repairMessages = ok.calls[1]!.body.messages as Array<{ role: string; content: string }>;
    assert.match(repairMessages[1]!.content, /## Validator errors to correct/);
    assert.match(repairMessages[1]!.content, /step 0/);
    assert.match(repairMessages[1]!.content, /Speed 12 is outside the TM7 range/);
    assert.match(repairMessages[1]!.content, /Correct only the steps listed above/);
    assert.equal(fixed.steps[0]!.techniqueId, "mix_combine");
    assert.equal(
      fixed.steps[0]!.flags.some((flag) => flag.severity === "error"),
      false
    );
    assert.equal(JSON.stringify(fixed).includes("repair-secret-key"), false);

    const failed = queueFetchOk([{ content: JSON.stringify({ steps: first }) }, { status: 500 }]);
    const originalWarn = console.warn;
    console.warn = () => {};
    try {
      const kept = await convertRecipe({
        recipe,
        model: "TM7",
        settings,
        apiKey: "key",
        library: badLibrary,
        fetchImpl: failed.fetchImpl,
      });
      assert.equal(failed.calls.length, 2);
      assert.equal(kept.steps[0]!.techniqueId, "mash");
      assert.equal(
        kept.steps[0]!.flags.some((flag) => flag.code === "speed_out_of_range"),
        true
      );

      const noBetter = queueFetchOk([
        { content: JSON.stringify({ steps: first }) },
        { content: JSON.stringify({ steps: first }) },
      ]);
      const same = await convertRecipe({
        recipe,
        model: "TM7",
        settings,
        apiKey: "key",
        library: badLibrary,
        fetchImpl: noBetter.fetchImpl,
      });
      assert.equal(noBetter.calls.length, 2);
      assert.equal(same.steps[0]!.techniqueId, "mash");
    } finally {
      console.warn = originalWarn;
    }

    const noErrors = queueFetchOk([
      { content: JSON.stringify({ steps: [aiStep(0, recipe.steps[0]!, "mix_combine")] }) },
    ]);
    await convertRecipe({
      recipe,
      model: "TM7",
      settings,
      apiKey: "key",
      library: badLibrary,
      fetchImpl: noErrors.fetchImpl,
    });
    assert.equal(noErrors.calls.length, 1);
  });
});

describe("Thermomix battery 7 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  async function run(
    recipe: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    model: "TM31" | "TM5" | "TM6" | "TM7" = "TM7"
  ) {
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    return convertRecipe({ recipe, model, settings, apiKey: "key", fetchImpl });
  }
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    overrides: Partial<AiStepOutput> = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: null,
    ingredientRefs: [],
    note: "",
    ...overrides,
  });

  it("makes a broccoli soup boil-and-simmer step a simmer at 100 °C and keeps the pot step heating", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Broccoli Cheese Soup",
      servings: 6,
      ingredients: [
        ingredient("broccoli", 1, "head"),
        ingredient("potato", 1),
        ingredient("water", 1500, "ml"),
        ingredient("cheese", 200, "g"),
      ],
      steps: [
        "Add the chunks of broccoli stalk and potato to the pot. Pour in 6 cups water and bring the mixture to a boil, then reduce the heat and cover.",
        "Simmer for 10 minutes, until the potato is tender.",
        "Return the pot to medium heat and add the remaining florets. Cook 4-7 minutes until tender, then stir in the cheese.",
        "Serve hot.",
      ],
    };
    const aiSteps = [
      ai(0, recipe.steps[0]!, "mix_combine", { timeSec: 20 }),
      ai(1, recipe.steps[1]!, "simmer", { timeSec: 600 }),
      ai(2, recipe.steps[2]!, "manual_offmachine"),
      ai(3, recipe.steps[3]!, "manual_offmachine"),
    ];
    const result = await run(recipe, aiSteps);
    assert.equal(result.steps[0]!.techniqueId, "simmer");
    assert.equal(result.steps[0]!.timeSec, 600);
    assert.equal(result.steps[0]!.temperature, 100);
    assert.equal(result.steps[0]!.speed, "1");
    assert.equal(result.steps[0]!.reverse, true);
    assert.equal(
      result.steps[0]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
    assert.equal(result.steps[1]!.techniqueId, "simmer");
    assert.equal(result.steps[1]!.temperature, 100);
    assert.equal(result.steps[2]!.techniqueId, "simmer");
    assert.equal(result.steps[2]!.timeSec, 420);
    assert.equal(result.steps[2]!.temperature, 100);
    assert.equal(result.steps[2]!.speed, "1");
    assert.equal(result.steps[2]!.reverse, true);
    assert.equal(result.steps[3]!.techniqueId, "manual_offmachine");

    const reviewRecipe: ConvertibleRecipe = {
      title: "Broccoli Cheese Soup",
      servings: 6,
      ingredients: recipe.ingredients,
      steps: [recipe.steps[0]!, recipe.steps[2]!],
    };
    const reviewerSettings: ThermomixSettings = {
      ...settings,
      reviewer: {
        enabled: true,
        provider: "openai",
        model: "review-model",
        baseUrl: "",
      },
    };
    const { fetchImpl } = sequenceFetch([
      completion(
        JSON.stringify({
          steps: [
            ai(0, reviewRecipe.steps[0]!, "mix_combine", { timeSec: 20 }),
            ai(1, reviewRecipe.steps[1]!, "manual_offmachine"),
          ],
        })
      ),
      completion(JSON.stringify({ corrections: [] })),
    ]);
    const reviewed = await convertRecipe({
      recipe: reviewRecipe,
      model: "TM7",
      settings: reviewerSettings,
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(reviewed.steps[0]!.techniqueId, "simmer");
    assert.equal(reviewed.steps[0]!.timeSec, 600);
    assert.equal(reviewed.steps[1]!.techniqueId, "simmer");
    assert.equal(reviewed.steps[1]!.timeSec, 420);
    assert.equal(reviewed.reviewer.status, "applied");
  });

  it("keeps stovetop boil-and-transfer steps manual instead of simmering them", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Buttered potatoes",
      servings: 4,
      ingredients: [ingredient("potatoes", 600, "g"), ingredient("water", 1000, "ml")],
      steps: [
        "Bring the water and potatoes to a boil in a pot and cook for 8 minutes, then drain and transfer to a serving bowl.",
      ],
    };
    const result = await run(recipe, [ai(0, recipe.steps[0]!, "manual_offmachine")]);
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
  });

  it("turns emulsified hollandaise pour and blitzes into hollandaise at 80 °C with the butterfly", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Hollandaise sauce",
      servings: 4,
      ingredients: [
        ingredient("egg yolks", 3),
        ingredient("butter", 150, "g"),
        ingredient("lemon juice", 1, "tbsp"),
      ],
      steps: [
        "Add water, lemon juice, cayenne pepper and salt. Blitz briefly to combine.",
        "With the blender stick going on high, slowly pour the butter in a thin stream into the eggs over around 45 seconds.",
        "Now blitz for a further 10 seconds, moving the stick up and down.",
        "Slowly pour the butter in a thin stream into the yolks.",
      ],
    };
    for (const model of ["TM6", "TM7"] as const) {
      const result = await run(
        recipe,
        recipe.steps.map((text, stepIndex) => ai(stepIndex, text, "emulsify")),
        model
      );
      assert.equal(result.steps[0]!.techniqueId, "mix_combine");
      assert.equal(result.steps[0]!.accessory, "butterfly");
      assert.equal(result.steps[1]!.techniqueId, "hollandaise");
      assert.equal(result.steps[1]!.timeSec, 420);
      assert.equal(result.steps[1]!.temperature, 80);
      assert.equal(result.steps[1]!.speed, "3");
      assert.equal(result.steps[1]!.accessory, "butterfly");
      assert.equal(result.steps[2]!.techniqueId, "hollandaise");
      assert.equal(result.steps[2]!.timeSec, 10);
      assert.equal(result.steps[2]!.temperature, 80);
      assert.equal(result.steps[2]!.speed, "3");
      assert.equal(result.steps[2]!.accessory, "butterfly");
      assert.equal(result.steps[3]!.techniqueId, "hollandaise");
      assert.equal(result.steps[3]!.temperature, 80);
      assert.equal(result.steps[3]!.accessory, "butterfly");
    }

    const untitled: ConvertibleRecipe = {
      title: "Butter sauce",
      servings: 2,
      ingredients: [ingredient("egg yolks", 2), ingredient("butter", 100, "g")],
      steps: [
        "With the whisk running, slowly pour the butter in a thin stream into the egg yolks.",
      ],
    };
    const untitledResult = await run(untitled, [
      ai(0, untitled.steps[0]!, "emulsify", { timeSec: 60 }),
    ]);
    assert.equal(untitledResult.steps[0]!.techniqueId, "hollandaise");
    assert.equal(untitledResult.steps[0]!.temperature, 80);
    assert.equal(untitledResult.steps[0]!.speed, "3");
    assert.equal(untitledResult.steps[0]!.accessory, "butterfly");

    const scrambled: ConvertibleRecipe = {
      title: "Butter eggs",
      servings: 2,
      ingredients: [ingredient("eggs", 2), ingredient("butter", 20, "g")],
      steps: ["Pour the melted butter over the eggs and serve."],
    };
    const scrambledResult = await run(scrambled, [ai(0, scrambled.steps[0]!, "manual_offmachine")]);
    assert.equal(scrambledResult.steps[0]!.techniqueId, "manual_offmachine");
  });

  it("boils stovetop potatoes as simmer and keeps keep-warm or food-only mash text manual", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Creamy mashed potato",
      servings: 4,
      ingredients: [ingredient("potatoes", 800, "g"), ingredient("milk", 100, "ml")],
      steps: [
        "Bring to a boil over high heat then reduce heat so it's simmering rapidly. Cook 15 minutes or until potatoes are very soft (jab with fork to test, they should fall apart).",
        "Add Flavourings then mash well, using milk to make it looser if desired.",
        "Mash the potatoes well — do not use a blender.",
        "Up to 2 hours, over hot water - place bowl with mash over a pot of boiling hot water (turn stove on every now and then to keep water hot) or keep about 3 cm water gently simmering.",
        "Serve the mash in a warm bowl.",
        "Reheat the mash gently until warm.",
        "Day before - use this recipe for Make Ahead Mashed Potatoes (uses a restaurant trick!).",
      ],
    };
    const result = await run(
      recipe,
      [
        ai(0, recipe.steps[0]!, "manual_offmachine"),
        ai(1, recipe.steps[1]!, "mix_combine"),
        ai(2, recipe.steps[2]!, "blend_smooth"),
        ai(3, recipe.steps[3]!, "manual_offmachine"),
        ai(4, recipe.steps[4]!, "manual_offmachine"),
        ai(5, recipe.steps[5]!, "manual_offmachine"),
        ai(6, recipe.steps[6]!, "manual_offmachine"),
      ],
      "TM7"
    );
    assert.equal(result.steps[0]!.techniqueId, "simmer");
    assert.equal(result.steps[0]!.timeSec, 900);
    assert.equal(result.steps[0]!.temperature, 100);
    assert.equal(result.steps[0]!.speed, "1");
    assert.equal(result.steps[0]!.reverse, true);
    assert.equal(result.steps[1]!.techniqueId, "mash");
    assert.equal(result.steps[2]!.techniqueId, "mash");
    for (const index of [3, 4, 5, 6]) {
      assert.equal(result.steps[index]!.techniqueId, "manual_offmachine", `step ${index}`);
    }
  });

  it("converts stovetop rice to cook_rice_basket while oven, microwave, rest and fluff stay manual", async () => {
    const recipe: ConvertibleRecipe = {
      title: "How to cook rice",
      servings: 4,
      ingredients: [ingredient("white rice", 300, "g"), ingredient("water", 600, "ml")],
      steps: [
        "Bring to simmer - Place water and rice in a large saucepan over medium high heat. Once the surface of the water is bubbling gently, reduce heat.",
        "Cook 13 minutes - Cook for 13 minutes. Do not stir, do not remove lid. Water should now all be absorbed - tilt to check.",
        "Rest - Remove from stove, still with lid, and leave for 10 minutes.",
        "Fluff - Remove lid, fluff with rice paddle or fork, and serve!",
        "Bake 35 minutes - Place boiling water and rice in pot, cover with lid and bake for 35 minutes.",
        "Microwave on high for 12 minutes with NO LID (1100 - 1200W microwaves).",
      ],
    };
    const result = await run(
      recipe,
      recipe.steps.map((text, stepIndex) =>
        ai(stepIndex, text, "manual_offmachine", {
          note: "Thermomix equivalent is cook_rice_basket but recipe uses a large saucepan, so manual_offmachine.",
        })
      ),
      "TM7"
    );
    assert.equal(result.steps[0]!.techniqueId, "cook_rice_basket");
    assert.equal(result.steps[0]!.timeSec, 1200);
    assert.equal(result.steps[0]!.temperature, 100);
    assert.equal(result.steps[0]!.speed, "4");
    assert.equal(result.steps[0]!.accessory, "simmering_basket");
    assert.equal(result.steps[1]!.techniqueId, "cook_rice_basket");
    assert.equal(result.steps[1]!.timeSec, 780);
    for (const index of [2, 3, 4, 5]) {
      assert.equal(result.steps[index]!.techniqueId, "manual_offmachine", `step ${index}`);
    }
  });

  it("restores onion and aromatic softening to sauté at 120 °C and leaves other simmers alone", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Classic chicken soup",
      servings: 6,
      ingredients: [ingredient("onions", 2), ingredient("garlic", 4)],
      steps: [
        "Combine the onions, parsley, garlic and lemon juice in a bowl. Cook for 5-8 minutes until soft.",
        "Simmer the soup for 10 minutes.",
      ],
    };
    const result = await run(recipe, [
      ai(0, recipe.steps[0]!, "simmer", { timeSec: 480 }),
      ai(1, recipe.steps[1]!, "simmer", { timeSec: 600 }),
    ]);
    assert.equal(result.steps[0]!.techniqueId, "saute");
    assert.equal(result.steps[0]!.timeSec, 480);
    assert.equal(result.steps[0]!.temperature, 120);
    assert.equal(result.steps[0]!.speed, "1");
    assert.equal(result.steps[0]!.reverse, true);
    assert.equal(result.steps[1]!.techniqueId, "simmer");
    assert.equal(result.steps[1]!.temperature, 100);
  });

  it("uses Slow Cook for long steps over the manual cap without shortening the stated time", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Lasagna ragu",
      servings: 8,
      ingredients: [ingredient("beef mince", 500, "g"), ingredient("tomatoes", 800, "g")],
      steps: [
        "Place the lid on and cook for 1.5 - 2 hours, stirring every now and then.",
        "Simmer the sauce for 10 hours.",
        "Simmer manually for 3 hours.",
      ],
    };
    const aiSteps = [
      ai(0, recipe.steps[0]!, "simmer", { timeSec: 7200 }),
      ai(1, recipe.steps[1]!, "simmer", { timeSec: 36000 }),
      ai(2, recipe.steps[2]!, "manual_offmachine", { timeSec: 10800 }),
    ];
    for (const model of ["TM6", "TM7"] as const) {
      const result = await run(recipe, aiSteps, model);
      assert.equal(result.steps[0]!.techniqueId, "slow_cook");
      assert.equal(result.steps[0]!.mode, "slow_cook");
      assert.equal(result.steps[0]!.timeSec, 7200);
      assert.equal(result.steps[0]!.temperature, 98);
      assert.equal(result.steps[0]!.speed, undefined);
      assert.equal(result.steps[0]!.reverse, undefined);
      assert.equal(
        result.steps[0]!.flags.some((flag) => flag.code === "time_over_max"),
        false
      );
      const longIndex = result.steps.findIndex((item) =>
        (item.sourceStepIndexes ?? []).includes(1)
      );
      const longStep = result.steps[longIndex]!;
      assert.equal(longStep.techniqueId, "simmer");
      assert.equal(longStep.timeSec, model === "TM7" ? 5999 : 5940);
      assert.equal(longStep.mode, undefined);
      assert.equal(
        longStep.flags.some((flag) => flag.code === "time_over_max"),
        false
      );
      assert.equal(
        longStep.flags.some(
          (flag) => flag.code === "post_process_fix" && /manual timer maxes out/.test(flag.message)
        ),
        true
      );
      assert.match(result.steps[longIndex + 1]!.text ?? "", /Repeat for/);
      const manualStep = result.steps.find((item) => (item.sourceStepIndexes ?? []).includes(2));
      assert.equal(manualStep?.techniqueId, "manual_offmachine");
      assert.equal(manualStep?.mode, undefined);
    }
    for (const model of ["TM31", "TM5"] as const) {
      const result = await run(recipe, aiSteps, model);
      const cap = model === "TM31" ? 3600 : 5940;
      assert.equal(result.steps[0]!.techniqueId, "simmer");
      assert.equal(result.steps[0]!.timeSec, cap);
      assert.equal(
        result.steps[0]!.flags.some((flag) => flag.code === "time_over_max"),
        false
      );
      assert.equal(
        result.steps[0]!.flags.some((flag) => flag.code === "post_process_fix"),
        true
      );
      assert.equal(
        result.steps[0]!.flags.some(
          (flag) => flag.code === "post_process_fix" && /manual timer maxes out/.test(flag.message)
        ),
        true
      );
      assert.match(result.steps[1]!.text ?? "", /Repeat for/);
    }
  });
});

describe("Thermomix battery 8 deterministic fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    overrides: Partial<AiStepOutput> = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: null,
    ingredientRefs: [],
    note: "",
    ...overrides,
  });
  async function run(
    recipe: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    model: "TM31" | "TM5" | "TM6" | "TM7" = "TM7"
  ) {
    const { fetchImpl } = captureFetch(() => completion(JSON.stringify({ steps: aiSteps })));
    return convertRecipe({ recipe, model, settings, apiKey: "key", fetchImpl });
  }

  it("B09 cooks tomatoes down to a paste with sauté at 120 °C unless the step simmers or adds liquid", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Dal",
      servings: 4,
      ingredients: [ingredient("tomatoes", 2), ingredient("cumin", 1, "tsp")],
      steps: [
        "Add tomatoes and cumin, cook until tomatoes start to break down and thicken to a paste - about 2 minutes.",
        "Add tomatoes and cumin, then simmer for 10 minutes.",
        "Add chopped tomatoes and 1 cup water, cook until tomatoes break down.",
      ],
    };
    const aiSteps = [
      ai(0, recipe.steps[0]!, "simmer", { timeSec: 120 }),
      ai(1, recipe.steps[1]!, "simmer", { timeSec: 600 }),
      ai(2, recipe.steps[2]!, "simmer", { timeSec: 300 }),
    ];
    const tm7 = await run(recipe, aiSteps);
    assert.equal(tm7.steps[0]!.techniqueId, "saute");
    assert.equal(tm7.steps[0]!.timeSec, 120);
    assert.equal(tm7.steps[0]!.temperature, 120);
    assert.equal(tm7.steps[0]!.speed, "1");
    assert.equal(tm7.steps[0]!.reverse, true);
    assert.equal(
      tm7.steps[0]!.flags.some((flag) => flag.code === "post_process_fix"),
      true
    );
    assert.equal(tm7.steps[1]!.techniqueId, "simmer");
    assert.equal(tm7.steps[2]!.techniqueId, "simmer");

    const tm31 = await run(recipe, aiSteps, "TM31");
    assert.equal(tm31.steps[0]!.techniqueId, "saute");
    assert.equal(tm31.steps[0]!.temperature, "varoma");
    assert.equal(tm31.steps[0]!.timeSec, 120);
  });

  it("B10 maps an unknown thicken id to bechamel_white_sauce and leaves no unknown technique id", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 8,
      ingredients: [ingredient("milk", 500, "ml"), ingredient("flour", 50, "g")],
      steps: [
        "Turn heat up to medium high. Stir occasionally at first then regularly after a few minutes until sauce thickens - about 5 - 8 minutes. It should coat the back of the wooden spoon.",
        "Heat the stock in a saucepan until almost boiling, cover and keep stock warm.",
      ],
    };
    const result = await run(recipe, [
      ai(0, recipe.steps[0]!, "thicken"),
      ai(1, recipe.steps[1]!, "warm_up"),
    ]);
    const sauce = result.steps[0]!;
    assert.equal(sauce.techniqueId, "bechamel_white_sauce");
    assert.equal(sauce.timeSec, 480);
    assert.equal(sauce.temperature, 90);
    assert.equal(sauce.speed, "4");
    assert.equal(
      sauce.flags.some((flag) => flag.code === "unknown_technique"),
      false
    );
    assert.equal(result.steps[1]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[1]!.timeSec, undefined);
    for (const stepResult of result.steps) {
      assert.equal(
        stepResult.flags.some((flag) => flag.code === "unknown_technique"),
        false
      );
    }
  });

  it("keeps genuine manual steps manual when normalising unknown techniques", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Serving suggestion",
      servings: 2,
      ingredients: [ingredient("cream", 200, "ml")],
      steps: [
        "Spread the whipped cream over the pavlova and serve.",
        "Turn heat up to medium high until gravy thickens.",
      ],
    };
    const result = await run(recipe, [
      ai(0, recipe.steps[0]!, "thicken", { timeSec: 20 }),
      ai(1, recipe.steps[1]!, "thicken_mode"),
    ]);
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[0]!.timeSec, undefined);
    assert.equal(result.steps[1]!.techniqueId, "simmer");
  });

  it("B02 normalises a warm_milk cream reheat draft to 2–3 minutes at 90 °C, reverse, speed 2 and keeps a stated time", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Easy pumpkin soup",
      servings: 4,
      ingredients: [ingredient("thin cream", 125, "ml")],
      steps: [
        "Return soup to pan, stir through cream 1/2 cup (125ml) thin cream and reheat gently. Season and add a little more nutmeg if desired.",
        "Stir in the cream and reheat gently for 4 minutes.",
        "Reheat the cream in a saucepan by hand.",
      ],
    };
    const result = await run(recipe, [
      ai(0, recipe.steps[0]!, "warm_milk", {
        timeSec: 300,
        note: "Stir in cream and reheat gently at 90 °C, speed 2.",
      }),
      ai(1, recipe.steps[1]!, "warm_milk", { timeSec: 300 }),
      ai(2, recipe.steps[2]!, "manual_offmachine"),
    ]);
    assert.equal(result.steps[0]!.techniqueId, "simmer");
    assert.equal(result.steps[0]!.timeSec, 150);
    assert.equal(result.steps[0]!.temperature, 90);
    assert.equal(result.steps[0]!.speed, "2");
    assert.equal(result.steps[0]!.reverse, true);
    assert.equal(result.steps[1]!.techniqueId, "simmer");
    assert.equal(result.steps[1]!.timeSec, 240);
    assert.equal(result.steps[1]!.temperature, 90);
    assert.equal(result.steps[1]!.reverse, true);
    assert.equal(result.steps[2]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[2]!.timeSec, undefined);
  });

  it("B22 makes melting chocolate the main melt_chocolate action when a mixing draft has melt in sub-steps", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Vegan chocolate cake",
      servings: 8,
      ingredients: [
        ingredient("vegan dark chocolate", 150, "g"),
        ingredient("dairy-free spread", 100, "g"),
      ],
      steps: [
        "To make the buttercream, put the chocolate into a heatproof bowl and melt in the microwave, stirring every 30 seconds. Beat the dairy-free spread and icing sugar together.",
      ],
    };
    const result = await run(recipe, [
      ai(0, recipe.steps[0]!, "mix_combine", {
        timeSec: 20,
        subSteps: [
          { techniqueId: "melt_chocolate", text: "Melt the chocolate.", timeSec: 180, note: "" },
          {
            techniqueId: "mix_combine",
            text: "Beat the spread and icing sugar.",
            timeSec: 20,
            note: "",
          },
        ],
      }),
    ]);
    const stepResult = result.steps[0]!;
    assert.equal(stepResult.techniqueId, "melt_chocolate");
    assert.equal(stepResult.timeSec, 180);
    assert.equal(stepResult.temperature, 50);
    assert.equal(stepResult.speed, "2");
    assert.deepEqual(
      stepResult.subSteps?.map((sub) => sub.techniqueId),
      ["mix_combine"]
    );
  });

  it("B10 fills a missing Slow Cook time from the stated recipe time and keeps caramel finishing manual", async () => {
    const ragu: ConvertibleRecipe = {
      title: "Lasagna ragu",
      servings: 8,
      ingredients: [ingredient("beef mince", 500, "g")],
      steps: [
        "Stir then adjust the heat so it is bubbling very gently. Place the lid on and cook for 1.5 - 2 hours, stirring every now and then, then remove the lid and simmer for 30 minutes.",
      ],
    };
    const raguResult = await run(ragu, [ai(0, ragu.steps[0]!, "slow_cook")]);
    assert.equal(raguResult.steps[0]!.techniqueId, "slow_cook");
    assert.equal(raguResult.steps[0]!.mode, "slow_cook");
    assert.equal(raguResult.steps[0]!.timeSec, 7200);

    const caramel: ConvertibleRecipe = {
      title: "Caramel Slice",
      servings: 12,
      ingredients: [ingredient("caramel", 1, "cup")],
      steps: [
        "Once bubbles start appearing, whisk for 1 minute, then pour onto Base. Tilt pan to spread evenly.",
        "Pour over caramel, spread with spatula. Then gently shake pan to make the surface completely flat.",
      ],
    };
    const caramelResult = await run(caramel, [
      ai(0, caramel.steps[0]!, "mix_combine", { timeSec: 20 }),
      ai(1, caramel.steps[1]!, "mix_combine", { timeSec: 20 }),
    ]);
    assert.equal(caramelResult.steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(caramelResult.steps[0]!.timeSec, undefined);
    assert.equal(caramelResult.steps[1]!.techniqueId, "manual_offmachine");
  });
});

describe("Thermomix battery 12 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; subSteps?: AiStepOutput["subSteps"] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: [],
    note: options.note ?? "",
    ...(options.subSteps
      ? {
          subSteps: options.subSteps.map((sub) => ({
            techniqueId: sub.techniqueId,
            text: sub.text,
            timeSec: sub.timeSec ?? null,
            note: sub.note ?? "",
          })),
        }
      : {}),
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("keeps fish dusting and serving/seasoning/ladling manual_offmachine even when drafted as mix_combine", async () => {
    const dustText = "Meanwhile, lightly dust fish in flour and shake off any excess.";
    const dust = await run(
      {
        title: "Basic fish and chips",
        servings: 4,
        ingredients: [ingredient("flour", 200, "g"), ingredient("fish fillets", 4, "")],
        steps: [dustText],
      },
      [ai(0, dustText, "mix_combine", { timeSec: 20 })]
    );
    assert.equal(dust.steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(dust.steps[0]!.timeSec, undefined);
    assert.equal(dust.steps[0]!.speed, undefined);

    const serveText =
      "Serve: Season to taste with salt and pepper. Ladle into bowls. Top with 1 or 2 slices of cheesy toast.";
    const serve = await run(
      {
        title: "French Onion Soup",
        servings: 4,
        ingredients: [ingredient("onion", 1, ""), ingredient("cheesy toast", 2, "slice")],
        steps: [serveText],
      },
      [ai(0, serveText, "mix_combine", { timeSec: 20 })]
    );
    assert.equal(serve.steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(serve.steps[0]!.timeSec, undefined);

    const reviewed = await run(
      {
        title: "French Onion Soup",
        servings: 4,
        ingredients: [ingredient("onion", 1, "")],
        steps: [serveText],
      },
      [ai(0, serveText, "mix_combine", { timeSec: 20 })],
      true,
      []
    );
    assert.equal(reviewed.steps[0]!.techniqueId, "manual_offmachine");
  });

  it("keeps garnish, grill and deep-fry manual while a sprinkle-and-cook step stays a machine roux", async () => {
    const samples: Array<[string, string]> = [
      ["Sprinkle with chopped parsley and garnish with lemon wedges.", "manual_offmachine"],
      ["Grill until melted and golden.", "manual_offmachine"],
      ["Deep-fry the chips until golden.", "manual_offmachine"],
      ["Sprinkle flour over the onion and cook for 1 minute.", "cook_roux"],
      ["Simmer the soup for 10 minutes, then serve hot.", "simmer"],
    ];
    for (const [text, expected] of samples) {
      const result = await run(
        {
          title: "Test recipe",
          servings: 4,
          ingredients: [ingredient("onion", 1, "")],
          steps: [text],
        },
        [
          ai(0, text, expected === "cook_roux" ? "cook_roux" : expected, {
            timeSec: expected === "simmer" ? 600 : null,
          }),
        ]
      );
      assert.equal(result.steps[0]!.techniqueId, expected, text);
      if (expected === "manual_offmachine") assert.equal(result.steps[0]!.timeSec, undefined, text);
    }
  });

  it("B07 bread machine loading is manual_offmachine, cycle selection is knead_dough, and a real mix uses 20 s not the yeast wait", async () => {
    const steps = [
      "Add the liquid ingredients to the bread pan first: water, milk, butter. If you're using active dry yeast, dissolve it in the water and wait 10 minutes until foamy before adding the rest of the ingredients.",
      "Add the flour on top, covering the liquid completely.",
      "Make a small well in the flour. Place the sugar and salt around the edges and the instant yeast in the center; keep salt and yeast from touching directly.",
      "Select the Basic White cycle and medium crust setting. Press start.",
      "Watch the first 2 to 3 minutes of kneading. The dough should form a smooth ball that pulls away from the sides.",
    ];
    const recipeInput: ConvertibleRecipe = {
      title: "Bread Machine White Bread",
      servings: 10,
      ingredients: [ingredient("water", 375, "ml"), ingredient("flour", 500, "g")],
      steps,
    };
    const result = await run(
      recipeInput,
      [
        ai(0, steps[0]!, "mix_combine", { timeSec: 600 }),
        ai(1, steps[1]!, "mix_combine", { timeSec: 20 }),
        ai(2, steps[2]!, "mix_combine", { timeSec: 20 }),
        ai(3, steps[3]!, "manual_offmachine"),
        ai(4, steps[4]!, "manual_offmachine"),
      ],
      true,
      []
    );
    for (const index of [0, 1, 2]) {
      assert.equal(result.steps[index]!.techniqueId, "manual_offmachine", `step ${index}`);
      assert.equal(result.steps[index]!.timeSec, undefined);
    }
    assert.equal(result.steps[3]!.techniqueId, "knead_dough");
    assert.equal(result.steps[3]!.timeSec, 120);
    assert.equal(result.steps[3]!.mode, "dough");
    assert.equal(result.steps[4]!.techniqueId, "knead_dough");

    const realMixText =
      "Mix the flour, water and yeast in the mixing bowl for 2 minutes; if using dry yeast wait 10 minutes before mixing.";
    const realMix = await run(
      {
        title: "Bread Machine White Bread",
        servings: 10,
        ingredients: [ingredient("water", 375, "ml"), ingredient("flour", 500, "g")],
        steps: [realMixText],
      },
      [ai(0, realMixText, "mix_combine", { timeSec: 600 })]
    );
    assert.equal(realMix.steps[0]!.techniqueId, "mix_combine");
    assert.equal(realMix.steps[0]!.timeSec, 20);
  });

  it("resets cake batter mixer times to 20 s instead of keeping them", async () => {
    const text = "Use a stand mixer to beat the batter for 2 minutes.";
    const result = await run(
      {
        title: "Basic chocolate cake",
        servings: 8,
        ingredients: [ingredient("flour", 200, "g")],
        steps: [text],
      },
      [ai(0, text, "mix_batter", { timeSec: 120 })]
    );
    assert.equal(result.steps[0]!.techniqueId, "mix_batter");
    assert.equal(result.steps[0]!.timeSec, 20);
  });

  it("B26 broccoli florets cook as a heating simmer with a blend sub-step and no spurious blend sub-step on the boil step", async () => {
    const boilText =
      "Add the chunks of broccoli stalk and potato to the pot. Pour in 6 cups water and the remaining 1 teaspoon salt. Raise the heat to high and bring the mixture to a boil, then reduce the heat to medium-low and cover the pot.";
    const floretsText =
      "Once the potato and stalks are tender, add half of the florets to pot, stir, cover, and cook until they’re bright green, about 3 to 5 minutes. Remove the pot from the heat. Carefully transfer several cups of the mixture to your stand blender. Blend until completely smooth, then return the purée to the pot.";
    const recipeInput: ConvertibleRecipe = {
      title: "Broccoli Cheese Soup",
      servings: 6,
      ingredients: [
        ingredient("broccoli", 1, "head"),
        ingredient("potato", 1, ""),
        ingredient("water", 1500, "ml"),
      ],
      steps: [boilText, floretsText],
    };
    for (const draftTechnique of ["mix_combine", "blend_smooth"]) {
      const result = await run(recipeInput, [
        ai(0, boilText, "mix_combine", { timeSec: 20 }),
        ai(1, floretsText, draftTechnique, {
          timeSec: draftTechnique === "blend_smooth" ? 300 : 20,
        }),
      ]);
      assert.equal(result.steps[0]!.techniqueId, "simmer");
      assert.equal(
        (result.steps[0]!.subSteps ?? []).some((sub) => sub.techniqueId === "blend_smooth"),
        false
      );
      const florets = result.steps[1]!;
      assert.equal(florets.techniqueId, "simmer");
      assert.equal(florets.timeSec, 300);
      assert.equal(florets.temperature, 100);
      assert.equal(florets.speed, "1");
      assert.equal(florets.reverse, true);
      assert.equal(florets.subSteps?.length, 1);
      assert.equal(florets.subSteps?.[0]!.techniqueId, "blend_smooth");
      assert.equal(florets.subSteps?.[0]!.timeSec, 30);
      assert.equal(florets.subSteps?.[0]!.speed, "8");
      assert.equal(florets.subSteps?.[0]!.mode, "blend");
    }
  });
});

describe("Thermomix battery 13 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("B04 keeps a stock-and-water saucepan keep-warm step manual_offmachine after draft and review without breaking warm milk", async () => {
    const stockText =
      "Heat the stock and 1 cup of water in a medium saucepan over high heat until almost boiling. Remove from heat and cover to keep warm.";
    const stockRecipe: ConvertibleRecipe = {
      title: "Mushroom risotto",
      servings: 4,
      ingredients: [ingredient("stock", 1, "l"), ingredient("water", 250, "ml")],
      steps: [stockText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        stockRecipe,
        [ai(0, stockText, "warm_milk", { timeSec: 300, ingredientRefs: [0, 1] })],
        reviewer,
        []
      );
      const step = result.steps[0]!;
      assert.equal(step.techniqueId, "manual_offmachine", `reviewer ${reviewer}`);
      assert.equal(step.timeSec, undefined);
      assert.equal(step.temperature, undefined);
      assert.equal(step.speed, undefined);
      assert.equal(step.reverse, undefined);
    }

    const milkText = "Heat the milk and cream in a saucepan until almost simmering.";
    const custardRecipe: ConvertibleRecipe = {
      title: "Custard",
      servings: 4,
      ingredients: [ingredient("milk", 500, "ml"), ingredient("cream", 100, "ml")],
      steps: [milkText],
    };
    const milk = await run(custardRecipe, [ai(0, milkText, "warm_milk", { timeSec: 300 })]);
    assert.equal(milk.steps[0]!.techniqueId, "warm_milk");

    const reheatText = "Return soup to pan, stir through cream and reheat gently.";
    const reheat = await run(
      {
        title: "Easy pumpkin soup",
        servings: 4,
        ingredients: [ingredient("thin cream", 125, "ml")],
        steps: [reheatText],
      },
      [ai(0, reheatText, "warm_milk", { timeSec: 300 })]
    );
    assert.equal(reheat.steps[0]!.techniqueId, "simmer");
    assert.equal(reheat.steps[0]!.timeSec, 150);
    assert.equal(reheat.steps[0]!.temperature, 90);
    assert.equal(reheat.steps[0]!.reverse, true);
  });

  it("B15 melts chocolate for the stated burst time (4 x 30 sec = 2 min) and keeps genuine long stated times", async () => {
    const meltText =
      "Place chocolate and oil in a microwave proof bowl. Microwave in 30 second bursts, stirring in between, until chocolate is fully melted (takes me 4 x 30 sec).";
    const recipeInput: ConvertibleRecipe = {
      title: "Caramel Slice",
      servings: 12,
      ingredients: [ingredient("dark chocolate", 200, "g"), ingredient("vegetable oil", 1, "tbsp")],
      steps: [meltText],
    };
    for (const [draftTime, reviewer] of [
      [720, false],
      [540, false],
      [720, true],
    ] as const) {
      const result = await run(
        recipeInput,
        [ai(0, meltText, "melt_chocolate", { timeSec: draftTime, ingredientRefs: [0, 1] })],
        reviewer,
        []
      );
      const step = result.steps[0]!;
      assert.equal(step.techniqueId, "melt_chocolate");
      assert.equal(step.timeSec, 120, `draft ${draftTime} reviewer ${reviewer}`);
      assert.equal(step.temperature, 50);
      assert.equal(step.speed, "2");
    }

    const longText = "Melt the chocolate gently in the microwave for 10 minutes.";
    const long = await run(
      {
        title: "Chocolate sauce",
        servings: 4,
        ingredients: [ingredient("dark chocolate", 200, "g")],
        steps: [longText],
      },
      [ai(0, longText, "melt_chocolate", { timeSec: 600 })]
    );
    assert.equal(long.steps[0]!.timeSec, 600);

    const noTimeText =
      "Place chocolate in a microwave proof bowl. Microwave in 30 second bursts, stirring every 30 seconds, until melted. Cool on the counter for 1 hour.";
    const noTime = await run(
      {
        title: "Chocolate bark",
        servings: 4,
        ingredients: [ingredient("dark chocolate", 200, "g")],
        steps: [noTimeText],
      },
      [ai(0, noTimeText, "melt_chocolate", { timeSec: 3600 })]
    );
    assert.equal(noTime.steps[0]!.timeSec, 180);
  });

  it("B26 step 8 pot cooking stays a simmer with the stated time instead of a 20 s mix, after draft and review", async () => {
    const stepText =
      "Return the pot to medium heat and add the remaining florets. Cover the pot and cook until they’re bright green and easily pierced through by a fork, another 4 to 7 minutes. Add almost all of the remaining cheese (save a little for garnish if desired) and stir until the cheese is melted and smooth. Season with salt and pepper to taste.";
    const recipeInput: ConvertibleRecipe = {
      title: "Broccoli Cheese Soup",
      servings: 6,
      ingredients: [
        ingredient("broccoli", 1, "head"),
        ingredient("water", 1500, "ml"),
        ingredient("cheese", 200, "g"),
      ],
      steps: [stepText],
    };
    for (const [draftTime, reviewer] of [
      [420, false],
      [300, false],
      [420, true],
    ] as const) {
      const result = await run(
        recipeInput,
        [ai(0, stepText, "mix_combine", { timeSec: draftTime })],
        reviewer,
        []
      );
      const step = result.steps[0]!;
      assert.equal(step.techniqueId, "simmer", `draft ${draftTime} reviewer ${reviewer}`);
      assert.equal(step.timeSec, 420);
      assert.equal(step.temperature, 100);
      assert.equal(step.speed, "1");
      assert.equal(step.reverse, true);
      assert.equal(
        (step.flags ?? []).some(
          (flag) =>
            flag.code === "post_process_fix" && !/Adjusted the mixing time/.test(flag.message)
        ),
        true
      );
    }

    const stirText = "Stir the sauce over low heat for 8 minutes, then serve.";
    const stirred = await run(
      {
        title: "Sauce",
        servings: 4,
        ingredients: [ingredient("sauce", 500, "ml")],
        steps: [stirText],
      },
      [ai(0, stirText, "mix_combine", { timeSec: 480 })]
    );
    assert.equal(stirred.steps[0]!.timeSec, 480);
  });
});

describe("Thermomix battery 14 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("B07 bread-machine loading steps become manual_offmachine after draft and review while cycle and watch steps keep knead_dough", async () => {
    const steps = [
      "Add the liquid ingredients to the bread pan first: water, milk, butter. If you're using active dry yeast, dissolve it in the water and wait 10 minutes until foamy before adding the rest of the ingredients.",
      "Add the flour on top, covering the liquid completely.",
      "Make a small well in the flour. Place the sugar and salt around the edges and the instant yeast in the center; keep salt and yeast from touching directly.",
      "Select the Basic White cycle and medium crust setting. Press start.",
      "Watch the first 2 to 3 minutes of kneading. The dough should form a smooth ball that pulls away from the sides.",
    ];
    const recipeInput: ConvertibleRecipe = {
      title: "Bread Machine White Bread",
      servings: 10,
      ingredients: [ingredient("water", 375, "ml"), ingredient("flour", 500, "g")],
      steps,
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        recipeInput,
        [
          ai(0, steps[0]!, "mix_combine", { timeSec: 600 }),
          ai(1, steps[1]!, "mix_combine", { timeSec: 20 }),
          ai(2, steps[2]!, "mix_combine", { timeSec: 20 }),
          ai(3, steps[3]!, "manual_offmachine"),
          ai(4, steps[4]!, "manual_offmachine"),
        ],
        reviewer,
        reviewer
          ? [
              {
                stepIndex: 1,
                techniqueId: "mix_combine",
                timeSec: 20,
                note: "Mix the flour in.",
                reason: "Flour can be mixed.",
              },
            ]
          : []
      );
      for (const index of [0, 1, 2]) {
        assert.equal(
          result.steps[index]!.techniqueId,
          "manual_offmachine",
          `step ${index} reviewer=${reviewer}`
        );
        assert.equal(result.steps[index]!.timeSec, undefined);
        assert.equal(result.steps[index]!.speed, undefined);
      }
      assert.equal(result.steps[3]!.techniqueId, "knead_dough");
      assert.equal(result.steps[3]!.mode, "dough");
      assert.equal(result.steps[4]!.techniqueId, "knead_dough");
    }

    const mixText = "Mix the flour, water and yeast in the mixing bowl for 2 minutes.";
    const mixed = await run(
      {
        title: "Bread Machine White Bread",
        servings: 10,
        ingredients: [ingredient("water", 375, "ml"), ingredient("flour", 500, "g")],
        steps: [mixText],
      },
      [ai(0, mixText, "mix_combine", { timeSec: 600 })]
    );
    assert.equal(mixed.steps[0]!.techniqueId, "mix_combine");
    assert.equal(mixed.steps[0]!.timeSec, 20);

    const kneadText = "Knead the dough for 5 minutes.";
    const kneaded = await run(
      {
        title: "Bread Machine White Bread",
        servings: 10,
        ingredients: [ingredient("flour", 500, "g")],
        steps: [kneadText],
      },
      [ai(0, kneadText, "knead_dough", { timeSec: 300 })]
    );
    assert.equal(kneaded.steps[0]!.techniqueId, "knead_dough");
    assert.equal(kneaded.steps[0]!.timeSec, 300);
  });

  it("B16 caramelising onions uses the lower stated range time (20 min = 1200 s) and keeps the first 30 min stage at 1800 s", async () => {
    const first =
      "30 min on medium low: Turn heat down to medium low. Cook for 30 minutes stirring every few minutes, until the onions have softened and are semi transparent.";
    const second =
      "Salt, 20 min on medium high: Turn heat up to medium or medium high. Add salt, and cook for a further 20 - 30 minutes, stirring more regularly, until onions are deep golden.";
    const recipeInput: ConvertibleRecipe = {
      title: "French Onion Soup",
      servings: 4,
      ingredients: [ingredient("onion", 1), ingredient("butter", 50, "g")],
      steps: [first, second],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        recipeInput,
        [
          ai(0, first, "caramelise_onions", { timeSec: 1800 }),
          ai(1, second, "caramelise_onions", { timeSec: 1500 }),
        ],
        reviewer
      );
      assert.equal(result.steps[0]!.techniqueId, "caramelise_onions");
      assert.equal(result.steps[0]!.timeSec, 1800, `first stage reviewer=${reviewer}`);
      assert.equal(result.steps[1]!.techniqueId, "caramelise_onions");
      assert.equal(result.steps[1]!.timeSec, 1200, `second stage reviewer=${reviewer}`);
    }

    const combined =
      "Cook the sliced onions with the butter over medium-low heat for 30 minutes until soft, then 20–30 minutes until deep golden.";
    const combinedResult = await run(
      {
        title: "Onion sauce base",
        servings: 4,
        ingredients: [ingredient("onions", 1, "kg"), ingredient("butter", 50, "g")],
        steps: [combined],
      },
      [ai(0, combined, "caramelise_onions", { timeSec: 1800 })]
    );
    assert.equal(combinedResult.steps[0]!.timeSec, 1800);

    const longer = "Cook the onions for at least 20 - 30 minutes until golden and caramelised.";
    const longerResult = await run(
      {
        title: "Onion confit",
        servings: 4,
        ingredients: [ingredient("onions", 500, "g")],
        steps: [longer],
      },
      [ai(0, longer, "caramelise_onions", { timeSec: 1500 })]
    );
    assert.equal(longerResult.steps[0]!.timeSec, 1800);
  });

  it("B12 keeps a stated 2 minute whisk time (120 s) after draft and review without undoing the yeast-wait or B26 fixes", async () => {
    const whiskText =
      "Meanwhile, place yolks and sugar in a bowl. Whisk for 2 minutes until it becomes a bit pale.";
    const recipeInput: ConvertibleRecipe = {
      title: "Custard (aka Creme Anglaise)",
      servings: 4,
      ingredients: [ingredient("egg yolks", 4), ingredient("sugar", 75, "g")],
      steps: [whiskText],
    };
    for (const [draftTechnique, draftTime] of [
      ["manual_offmachine", null],
      ["mix_combine", 20],
      ["mix_combine", 120],
      ["whip_egg_whites", null],
    ] as const) {
      for (const reviewer of [false, true]) {
        const result = await run(
          recipeInput,
          [ai(0, whiskText, draftTechnique, { timeSec: draftTime })],
          reviewer,
          reviewer
            ? [
                {
                  stepIndex: 0,
                  timeSec: 20,
                  note: "Default mixing time.",
                  reason: "Use the 20 s default.",
                },
              ]
            : []
        );
        assert.equal(result.steps[0]!.techniqueId, "mix_combine");
        assert.equal(
          result.steps[0]!.timeSec,
          120,
          `draft ${draftTechnique}/${draftTime} reviewer=${reviewer}`
        );
      }
    }

    const yeastText =
      "Add the liquid ingredients to the bread pan first: water, milk, butter. If you're using active dry yeast, dissolve it in the water and wait 10 minutes until foamy before adding the rest of the ingredients.";
    const yeast = await run(
      {
        title: "Bread Machine White Bread",
        servings: 10,
        ingredients: [ingredient("water", 375, "ml"), ingredient("milk", 250, "ml")],
        steps: [yeastText],
      },
      [ai(0, yeastText, "mix_combine", { timeSec: 600 })]
    );
    assert.equal(yeast.steps[0]!.techniqueId, "manual_offmachine");

    const mixWaitText = "Mix the batter for 30 seconds, then wait 10 minutes to rest.";
    const mixWait = await run(
      {
        title: "Pancake batter",
        servings: 4,
        ingredients: [ingredient("flour", 200, "g")],
        steps: [mixWaitText],
      },
      [ai(0, mixWaitText, "mix_combine", { timeSec: 600 })]
    );
    assert.equal(mixWait.steps[0]!.techniqueId, "mix_combine");
    assert.equal(mixWait.steps[0]!.timeSec, 20);
  });

  it("B16 roux stays at 100 °C after draft and review and reviewer 120 °C changes are rejected", async () => {
    const rouxText = "Flour: Sprinkle flour over the onion and cook for 1 minute.";
    const recipeInput: ConvertibleRecipe = {
      title: "French Onion Soup",
      servings: 4,
      ingredients: [ingredient("onion", 1), ingredient("flour", 2, "tbsp")],
      steps: [rouxText],
    };
    const draftBad = await run(recipeInput, [ai(0, rouxText, "cook_roux", { timeSec: 60 })], false);
    assert.equal(draftBad.steps[0]!.techniqueId, "cook_roux");
    assert.equal(draftBad.steps[0]!.temperature, 100);
    assert.equal(draftBad.steps[0]!.timeSec, 60);

    const reviewed = await run(recipeInput, [ai(0, rouxText, "cook_roux", { timeSec: 60 })], true, [
      {
        stepIndex: 0,
        temperature: 120,
        reverse: true,
        note: "Cook flour with onions at 120 °C, speed 1 for 1 minute to form roux.",
        reason: "Increase temperature to 120 °C for cooking flour in fat.",
      },
    ]);
    assert.equal(reviewed.steps[0]!.techniqueId, "cook_roux");
    assert.equal(reviewed.steps[0]!.temperature, 100);
    assert.equal(reviewed.steps[0]!.speed, "1");
    assert.equal(reviewed.steps[0]!.timeSec, 60);
    assert.doesNotMatch(reviewed.steps[0]!.note ?? "", /120/);
  });

  it("B11/B14 prep-only placement steps become manual_offmachine after draft and review while the next cook step stays machine", async () => {
    const prepContainer =
      "Place egg yolks in a tall narrow container that the blender stick fits in all the way to the base.";
    const blitz = "Add water, lemon juice, cayanne pepper and salt. Blitz briefly to combine.";
    const hollandaise: ConvertibleRecipe = {
      title: "Hollandaise sauce",
      servings: 4,
      ingredients: [ingredient("egg yolks", 3), ingredient("butter", 125, "g")],
      steps: [prepContainer, blitz],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        hollandaise,
        [
          ai(0, prepContainer, "mix_combine", { timeSec: 20 }),
          ai(1, blitz, "mix_combine", { timeSec: 20 }),
        ],
        reviewer
      );
      assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
      assert.equal(result.steps[0]!.timeSec, undefined);
      assert.equal(result.steps[1]!.techniqueId, "mix_combine");
    }

    const prepPot =
      "Place in a large pot with 1 tbsp salt. Add water so it’s 10cm / 4” above potatoes.";
    const simmer =
      "Bring to a boil over high heat then reduce heat so it’s simmering rapidly. Cook 15 minutes or until potatoes are very soft.";
    const mash = "Add butter, milk and salt, then mash well until smooth.";
    const potatoes: ConvertibleRecipe = {
      title: "Creamy Mashed Potato",
      servings: 4,
      ingredients: [ingredient("potatoes", 1, "kg"), ingredient("salt", 1, "tbsp")],
      steps: [prepPot, simmer, mash],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        potatoes,
        [
          ai(0, prepPot, "simmer", { timeSec: 1200 }),
          ai(1, simmer, "simmer", { timeSec: 900 }),
          ai(2, mash, "mash", { timeSec: 20 }),
        ],
        reviewer
      );
      assert.equal(result.steps[0]!.techniqueId, "manual_offmachine", `B14 reviewer=${reviewer}`);
      assert.equal(result.steps[0]!.timeSec, undefined);
      assert.equal(result.steps[1]!.techniqueId, "simmer");
      assert.equal(result.steps[1]!.timeSec, 900);
      assert.equal(result.steps[2]!.techniqueId, "mash");
    }

    const mayoText = "Place the egg yolks, mustard and lemon juice in the bowl.";
    const mayo = await run(
      {
        title: "Basic mayonnaise",
        servings: 4,
        ingredients: [
          ingredient("egg yolks", 3),
          ingredient("mustard", 1, "tsp"),
          ingredient("lemon juice", 1, "tbsp"),
        ],
        steps: [mayoText],
      },
      [ai(0, mayoText, "mix_combine")]
    );
    assert.equal(mayo.steps[0]!.techniqueId, "mix_combine");
  });
});

describe("Thermomix battery 15 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) responses.push(completion(JSON.stringify({ corrections })));
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("B06 cake batter stays about 20 s after draft and review instead of keeping the stand-mixer 2 min", async () => {
    const batterText =
      "Use a stand mixer on low speed to beat flour, sugar, cocoa, milk and eggs until just combined. Increase speed to medium. Beat for 2 minutes. Add one-third of melted butter and mix until just combined. Repeat with remaining butter in 2 more batches.";
    const cake: ConvertibleRecipe = {
      title: "Basic chocolate cake",
      servings: 8,
      ingredients: [
        ingredient("flour", 200, "g"),
        ingredient("sugar", 200, "g"),
        ingredient("cocoa", 30, "g"),
        ingredient("milk", 125, "ml"),
        ingredient("eggs", 3),
        ingredient("butter", 125, "g"),
      ],
      steps: [batterText],
    };
    for (const reviewer of [false, true]) {
      for (const draftTechnique of ["mix_combine", "mix_batter"]) {
        for (const draftTime of [20, 120]) {
          const result = await run(
            cake,
            [ai(0, batterText, draftTechnique, { timeSec: draftTime })],
            reviewer,
            reviewer
              ? [
                  {
                    stepIndex: 0,
                    timeSec: 120,
                    note: "Keep the stated mixing time of 2 min.",
                    reason: "The stand mixer beats for 2 minutes.",
                  },
                ]
              : []
          );
          const stepResult = result.steps[0]!;
          assert.equal(
            stepResult.techniqueId,
            draftTechnique,
            `${draftTechnique}/${draftTime} reviewer=${reviewer}`
          );
          assert.equal(
            stepResult.timeSec,
            20,
            `${draftTechnique}/${draftTime} reviewer=${reviewer}`
          );
          assert.doesNotMatch(stepResult.note ?? "", /2 min/);
          assert.equal(
            (stepResult.flags ?? []).some((flag) =>
              /Kept the stated mixing time|Kept the stated whisking time/.test(flag.message)
            ),
            false
          );
        }
      }
    }
  });

  it("B04 and other resting or set-aside times are never kept as mixing times", async () => {
    const risottoText =
      "Stir the plain mushrooms and parmesan into the risotto. Set aside, covered, for 2 mins to melt. Divide among plates and top with reserved garlic mushrooms. Season with pepper.";
    const risotto: ConvertibleRecipe = {
      title: "Mushroom risotto",
      servings: 4,
      ingredients: [
        ingredient("risotto rice", 300, "g"),
        ingredient("mushrooms", 200, "g"),
        ingredient("parmesan", 50, "g"),
      ],
      steps: [risottoText],
    };
    for (const reviewer of [false, true]) {
      for (const draftTime of [20, 120]) {
        const result = await run(
          risotto,
          [ai(0, risottoText, "mix_combine", { timeSec: draftTime })],
          reviewer
        );
        assert.equal(result.steps[0]!.techniqueId, "mix_combine");
        assert.equal(result.steps[0]!.timeSec, 20, `draft ${draftTime} reviewer=${reviewer}`);
      }
    }

    const mixedWithRest =
      "Stir the mushrooms into the risotto for 20 seconds, then set aside for 2 minutes to melt.";
    const mixedResult = await run(
      {
        title: "Mushroom risotto",
        servings: 4,
        ingredients: [ingredient("mushrooms", 200, "g")],
        steps: [mixedWithRest],
      },
      [ai(0, mixedWithRest, "mix_combine", { timeSec: 120 })]
    );
    assert.equal(mixedResult.steps[0]!.timeSec, 20);
  });

  it("B12 whisking egg yolks keeps 120 s while resting, standing and batter mixer times do not", async () => {
    const whiskText = "Place the egg yolks and sugar in a bowl and whisk for 2 minutes until pale.";
    const whisk = await run(
      {
        title: "Custard",
        servings: 4,
        ingredients: [ingredient("egg yolks", 3), ingredient("sugar", 75, "g")],
        steps: [whiskText],
      },
      [ai(0, whiskText, "mix_combine", { timeSec: 20 })]
    );
    assert.equal(whisk.steps[0]!.timeSec, 120);

    const restAfterWhisk =
      "Whisk the egg yolks and sugar until pale, then set aside to rest for 2 minutes.";
    const rested = await run(
      {
        title: "Custard",
        servings: 4,
        ingredients: [ingredient("egg yolks", 3), ingredient("sugar", 75, "g")],
        steps: [restAfterWhisk],
      },
      [ai(0, restAfterWhisk, "mix_combine", { timeSec: 120 })]
    );
    assert.equal(rested.steps[0]!.timeSec, 20);

    const electricBatter =
      "Using an electric mixer, beat eggs, flour, sugar and cocoa for 3 minutes until smooth.";
    const batter = await run(
      {
        title: "Chocolate cake",
        servings: 8,
        ingredients: [
          ingredient("eggs", 3),
          ingredient("flour", 200, "g"),
          ingredient("sugar", 150, "g"),
          ingredient("cocoa", 30, "g"),
        ],
        steps: [electricBatter],
      },
      [ai(0, electricBatter, "mix_combine", { timeSec: 180 })]
    );
    assert.equal(batter.steps[0]!.timeSec, 20);
  });

  it("B10 ragu doneness and seasoning check stays manual_offmachine after draft and review", async () => {
    const raguText =
      "The ragu is ready when the meat is really tender and the sauce has thickened and is rich - see video for consistency (Note 6). Adjust salt and pepper to taste, and add sugar if required.";
    const lasagna: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 8,
      ingredients: [ingredient("beef mince", 1, "kg"), ingredient("tomato passata", 700, "ml")],
      steps: [raguText],
    };
    for (const reviewer of [false, true]) {
      const drafted = await run(
        lasagna,
        [ai(0, raguText, "mix_combine", { timeSec: 20 })],
        reviewer
      );
      assert.equal(drafted.steps[0]!.techniqueId, "manual_offmachine");
      assert.equal(drafted.steps[0]!.timeSec, undefined);
      assert.equal(drafted.steps[0]!.speed, undefined);

      const draftedManual = await run(
        lasagna,
        [ai(0, raguText, "manual_offmachine")],
        reviewer,
        reviewer
          ? [
              {
                stepIndex: 0,
                techniqueId: "mix_combine",
                timeSec: 20,
                note: "Mix the seasoning in.",
                reason: "Add sugar by mixing.",
              },
            ]
          : []
      );
      assert.equal(draftedManual.steps[0]!.techniqueId, "manual_offmachine");
    }
  });

  it("B12 tempering milk into eggs while whisking stays emulsify 60 s, not mix_combine 20 s", async () => {
    const temperText =
      "While whisking, SLOWLY pour milk into the eggs. Then pour it back into the saucepan.";
    const custard: ConvertibleRecipe = {
      title: "Custard (aka Creme Anglaise)",
      servings: 4,
      ingredients: [
        ingredient("milk", 300, "ml"),
        ingredient("egg yolks", 4),
        ingredient("sugar", 75, "g"),
      ],
      steps: [temperText],
    };
    for (const reviewer of [false, true]) {
      for (const draftTechnique of ["manual_offmachine", "mix_combine"]) {
        const result = await run(
          custard,
          [
            ai(
              0,
              temperText,
              draftTechnique,
              draftTechnique === "mix_combine" ? { timeSec: 20 } : {}
            ),
          ],
          reviewer,
          reviewer
            ? [
                {
                  stepIndex: 0,
                  techniqueId: "mix_combine",
                  timeSec: 20,
                  note: "Mix the milk into the eggs.",
                  reason: "Use the 20 s mix default.",
                },
              ]
            : []
        );
        assert.equal(result.steps[0]!.techniqueId, "emulsify", `draft=${draftTechnique}`);
        assert.equal(result.steps[0]!.timeSec, 60, `draft=${draftTechnique}`);
        assert.equal(result.steps[0]!.speed, "4", `draft=${draftTechnique}`);
      }
    }

    const alreadyEmulsify = await run(
      custard,
      [ai(0, temperText, "emulsify", { timeSec: 60 })],
      true,
      [
        {
          stepIndex: 0,
          techniqueId: "mix_combine",
          timeSec: 20,
          note: "Mix the milk into the eggs.",
          reason: "Use the 20 s mix default.",
        },
      ]
    );
    assert.equal(alreadyEmulsify.steps[0]!.techniqueId, "emulsify");
    assert.equal(alreadyEmulsify.steps[0]!.timeSec, 60);
  });
});

describe("Thermomix battery 16 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("B10 béchamel sauce step becomes bechamel_white_sauce after draft and review without changing soup simmers", async () => {
    const sauceText =
      "Turn heat up to medium high. Stir occasionally at first then regularly after a few minutes until sauce thickens - about 5 - 8 minutes. It should coat the back of the wooden spoon. Season with salt, pepper and a little nutmeg.";
    const lasagna: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 8,
      ingredients: [
        ingredient("butter", 60, "g"),
        ingredient("flour", 60, "g"),
        ingredient("milk", 600, "ml"),
        ingredient("cheddar cheese", 100, "g"),
      ],
      steps: [sauceText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        lasagna,
        [ai(0, sauceText, "simmer", { timeSec: 480 })],
        reviewer,
        reviewer
          ? [
              {
                stepIndex: 0,
                techniqueId: "simmer",
                temperature: 100,
                speed: "1",
                reason: "Simmer the sauce.",
              },
            ]
          : []
      );
      const step = result.steps[0]!;
      assert.equal(step.techniqueId, "bechamel_white_sauce", `reviewer ${reviewer}`);
      assert.equal(step.timeSec, 480);
      assert.equal(step.temperature, 90);
      assert.equal(step.speed, "4");
      assert.equal(step.reverse, false);
      assert.equal(
        step.flags.some(
          (flag) => flag.code === "post_process_fix" && /béchamel or white sauce/.test(flag.message)
        ),
        true
      );
    }

    const soupText = "Simmer the soup with water and stock for 20 to 25 minutes.";
    const soup: ConvertibleRecipe = {
      title: "Vegetable soup",
      servings: 4,
      ingredients: [ingredient("water", 1, "l"), ingredient("stock", 500, "ml")],
      steps: [soupText],
    };
    const soupResult = await run(soup, [ai(0, soupText, "simmer", { timeSec: 1500 })]);
    assert.equal(soupResult.steps[0]!.techniqueId, "simmer");
    assert.equal(soupResult.steps[0]!.temperature, 100);
  });

  it("B14 potatoes boiled in a pot stay simmer after draft and review while real steaming stays steam_basket", async () => {
    const potatoText =
      "Bring to a boil over high heat then reduce heat so it’s simmering rapidly. Cook 15 minutes or until potatoes are very soft (jab with fork to test, they should fall apart)";
    const potatoes: ConvertibleRecipe = {
      title: "Creamy Mashed Potato",
      servings: 6,
      ingredients: [ingredient("potatoes", 1.5, "kg"), ingredient("water", 2, "l")],
      steps: [potatoText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        potatoes,
        [ai(0, potatoText, "steam_basket", { timeSec: 900 })],
        reviewer,
        reviewer
          ? [{ stepIndex: 0, speed: "4", reason: "Speed should be 4 in the simmering basket." }]
          : []
      );
      const step = result.steps[0]!;
      assert.equal(step.techniqueId, "simmer", `reviewer ${reviewer}`);
      assert.equal(step.timeSec, 900);
      assert.equal(step.temperature, 100);
      assert.equal(step.speed, "1");
      assert.equal(step.reverse, true);
      assert.equal(step.accessory, undefined);
    }

    const steamText = "Steam the potatoes in the simmering basket for 15 minutes.";
    const steamed = await run(
      {
        title: "Steamed potatoes",
        servings: 4,
        ingredients: [ingredient("potatoes", 500, "g")],
        steps: [steamText],
      },
      [ai(0, steamText, "steam_basket", { timeSec: 900 })]
    );
    assert.equal(steamed.steps[0]!.techniqueId, "steam_basket");
  });

  it("B26 uses the upper time for a stated simmer range and keeps caramelised onions on the lower time", async () => {
    const floretsText =
      "Return the pot to medium heat and add the remaining florets. Cover the pot and cook until they’re bright green and easily pierced through by a fork, another 4 to 7 minutes.";
    const soup: ConvertibleRecipe = {
      title: "Broccoli Cheese Soup",
      servings: 6,
      ingredients: [ingredient("broccoli", 1, "head"), ingredient("water", 1500, "ml")],
      steps: [floretsText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        soup,
        [ai(0, floretsText, "simmer", { timeSec: 360, ingredientRefs: [0, 1] })],
        reviewer,
        []
      );
      assert.equal(result.steps[0]!.techniqueId, "simmer");
      assert.equal(result.steps[0]!.timeSec, 420, `reviewer ${reviewer}`);
    }

    const onionText = "Cook the onions for 20 to 30 minutes until soft and golden.";
    const onions = await run(
      {
        title: "Onion jam",
        servings: 4,
        ingredients: [ingredient("onions", 4)],
        steps: [onionText],
      },
      [ai(0, onionText, "caramelise_onions", { timeSec: 1800 })]
    );
    assert.equal(onions.steps[0]!.techniqueId, "caramelise_onions");
    assert.equal(onions.steps[0]!.timeSec, 1200);
  });
});

describe("Thermomix battery 17 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }
  const lasagna = (stepText: string): ConvertibleRecipe => ({
    title: "Lasagna",
    servings: 8,
    ingredients: [
      ingredient("beef mince", 1, "kg"),
      ingredient("tomato passata", 700, "ml"),
      ingredient("butter", 60, "g"),
      ingredient("flour", 60, "g"),
      ingredient("milk", 600, "ml"),
    ],
    steps: [stepText],
  });

  it("B10 ragu doneness stays manual with bechamel ingredients and warm milk stays warm_milk", async () => {
    const raguText =
      "The ragu is ready when the meat is really tender and the sauce has thickened and is rich - see video for consistency (Note 6). Adjust salt and pepper to taste, and add sugar if required.";
    for (const reviewer of [false, true]) {
      for (const draft of ["mix_combine", "manual_offmachine", "bechamel_white_sauce", "simmer"]) {
        const result = await run(
          lasagna(raguText),
          [ai(0, raguText, draft, { timeSec: 20, note: "Adjust seasoning by hand." })],
          reviewer
        );
        const stepResult = result.steps[0]!;
        assert.equal(
          stepResult.techniqueId,
          "manual_offmachine",
          `draft ${draft} reviewer ${reviewer}`
        );
        assert.equal(stepResult.timeSec, undefined);
        assert.equal(stepResult.temperature, undefined);
        assert.equal(stepResult.speed, undefined);
      }
    }

    const warmMilkText = "Warm milk up in a saucepan (optional - just makes sauce thicken faster).";
    for (const reviewer of [false, true]) {
      for (const draft of ["warm_milk", "bechamel_white_sauce", "simmer", "manual_offmachine"]) {
        const result = await run(
          lasagna(warmMilkText),
          [ai(0, warmMilkText, draft, { timeSec: 300 })],
          reviewer
        );
        const stepResult = result.steps[0]!;
        assert.equal(stepResult.techniqueId, "warm_milk", `draft ${draft} reviewer ${reviewer}`);
        assert.equal(stepResult.timeSec, 300);
        assert.equal(stepResult.temperature, 90);
        assert.equal(stepResult.speed, "2");
      }
    }

    const soupText = "Simmer the soup with stock for 20 to 25 minutes.";
    const soup = await run(lasagna(soupText), [ai(0, soupText, "simmer", { timeSec: 1500 })]);
    assert.equal(soup.steps[0]!.techniqueId, "simmer");
    assert.equal(soup.steps[0]!.temperature, 100);
  });

  it("B15 condensed-milk caramel drafted as custard becomes cook_caramel while real custard stays custard", async () => {
    const caramelText =
      "When bubbles appear, add condensed milk. Whisk constantly for 5 minutes (Note 4), until you start getting some big slow bubbles on the base.";
    const caramel: ConvertibleRecipe = {
      title: "Caramel Slice",
      servings: 12,
      ingredients: [
        ingredient("butter", 125, "g"),
        ingredient("sugar", 100, "g"),
        ingredient("vanilla extract", 1, "tsp"),
        ingredient("condensed milk", 400, "g"),
        ingredient("plain flour", 150, "g"),
        ingredient("dark chocolate", 200, "g"),
      ],
      steps: [caramelText],
    };
    for (const reviewer of [false, true]) {
      for (const draft of ["custard_egg_sauce", "simmer", "manual_offmachine"]) {
        const result = await run(caramel, [ai(0, caramelText, draft, { timeSec: 300 })], reviewer);
        const stepResult = result.steps[0]!;
        assert.equal(stepResult.techniqueId, "cook_caramel", `draft ${draft} reviewer ${reviewer}`);
        assert.equal(stepResult.timeSec, 300);
        assert.equal(stepResult.temperature, 110);
        assert.equal(stepResult.speed, "2");
        assert.equal(stepResult.reverse, true);
      }
    }

    const custardText =
      "Cook the custard gently for 8 minutes, whisking constantly until it coats the back of a spoon.";
    const custard: ConvertibleRecipe = {
      title: "Custard (aka Creme Anglaise)",
      servings: 4,
      ingredients: [
        ingredient("milk", 300, "ml"),
        ingredient("egg yolks", 4),
        ingredient("sugar", 75, "g"),
      ],
      steps: [custardText],
    };
    const custardResult = await run(custard, [
      ai(0, custardText, "custard_egg_sauce", { timeSec: 480 }),
    ]);
    assert.equal(custardResult.steps[0]!.techniqueId, "custard_egg_sauce");
    assert.equal(custardResult.steps[0]!.temperature, 80);
  });

  it("B13 mixing dry ingredients in a bowl becomes mix_combine instead of manual", async () => {
    const mixDryText =
      "Mix dry: Place flour, yeast, sugar and salt in a large bowl. Mix with a wooden spoon.";
    const dough: ConvertibleRecipe = {
      title: "Pizza Dough recipe",
      servings: 6,
      ingredients: [
        ingredient("plain flour", 600, "g"),
        ingredient("yeast", 7, "g"),
        ingredient("sugar", 1, "tsp"),
        ingredient("salt", 1, "tsp"),
      ],
      steps: [mixDryText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        dough,
        [
          ai(0, mixDryText, "manual_offmachine", {
            note: "Mix by hand; the Thermomix cannot mix dry ingredients in a bowl.",
          }),
        ],
        reviewer
      );
      const stepResult = result.steps[0]!;
      assert.equal(stepResult.techniqueId, "mix_combine", `reviewer ${reviewer}`);
      assert.equal(stepResult.timeSec, 20);
      assert.equal(stepResult.speed, "3");
    }

    const inspectText = "Check the dry ingredients in a bowl with a wooden spoon.";
    const inspected = await run({ ...dough, steps: [inspectText] }, [
      ai(0, inspectText, "manual_offmachine"),
    ]);
    assert.equal(inspected.steps[0]!.techniqueId, "manual_offmachine");
  });
});

describe("Thermomix battery 18 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  const risottoStep =
    "Heat 1 tablespoon of the oil in a large saucepan over medium-high heat. Cook the onion, stirring, for 5 mins or until tender. Stir in the rice until well coated. Stir in the wine and cook for 1 min or until evaporated. Add 1 ladleful of the stock mixture and stir until absorbed. Continue adding stock, a ladleful at a time, stirring frequently, until the rice is tender and creamy (about 15-20 minutes).";
  const panMushroomsStep =
    "Meanwhile, heat the remaining oil in a large frying pan over medium-high heat. Cook the garlic, stirring, for 3-4 mins or until golden and crisp. Use a slotted spoon to transfer the mushrooms to a plate.";
  const risotto: ConvertibleRecipe = {
    title: "Mushroom risotto",
    servings: 4,
    ingredients: [
      ingredient("olive oil", 2, "tbsp"),
      ingredient("onion", 1),
      ingredient("arborio rice", 300, "g"),
      ingredient("vegetable stock", 1, "l"),
      ingredient("mushrooms", 200, "g"),
    ],
    steps: [risottoStep, panMushroomsStep],
  };

  it("B04 risotto rice step drafted sauté becomes risotto and meanwhile pan-frying stays manual", async () => {
    for (const reviewer of [false, true]) {
      for (const model of ["TM31", "TM5", "TM6", "TM7"] as const) {
        const result = await convertRecipe({
          recipe: risotto,
          model,
          settings: reviewer
            ? {
                ...settings,
                reviewer: {
                  enabled: true,
                  provider: "openai",
                  model: "gpt-4o-mini",
                  baseUrl: "",
                },
              }
            : settings,
          apiKey: "key",
          fetchImpl: sequenceFetch([
            completion(
              JSON.stringify({
                steps: [
                  ai(0, risottoStep, "saute", {
                    timeSec: 300,
                    ingredientRefs: [0, 1, 2, 3],
                  }),
                  ai(1, panMushroomsStep, "saute", {
                    timeSec: 300,
                    ingredientRefs: [0, 4],
                  }),
                ],
              })
            ),
            ...(reviewer
              ? [
                  completion(
                    JSON.stringify({
                      corrections: [
                        {
                          stepIndex: 0,
                          techniqueId: "saute",
                          timeSec: 300,
                          temperature: 120,
                          speed: "1",
                          reason: "Sauté the onion for 5 minutes.",
                        },
                      ],
                    })
                  ),
                ]
              : []),
          ]).fetchImpl,
        });
        const rice = result.steps[0]!;
        assert.equal(rice.techniqueId, "risotto", `${model} reviewer ${reviewer}`);
        assert.equal(rice.timeSec, 960);
        assert.equal(rice.temperature, 100);
        assert.equal(rice.speed, "spoon");
        assert.equal(rice.reverse, true);
        const pan = result.steps[1]!;
        assert.equal(pan.techniqueId, "manual_offmachine", `${model} reviewer ${reviewer}`);
        assert.equal(pan.timeSec, undefined);
        assert.equal(pan.temperature, undefined);
        assert.equal(pan.speed, undefined);
      }
    }

    const sauteOnionText = "Sauté the onion in butter for 3 minutes.";
    const onionRisotto: ConvertibleRecipe = {
      ...risotto,
      steps: [sauteOnionText],
    };
    const onion = await run(onionRisotto, [ai(0, sauteOnionText, "saute", { timeSec: 180 })]);
    assert.equal(onion.steps[0]!.techniqueId, "saute");

    const stroganoffText =
      "Sauté the onion and mushrooms in a large pan for 5 minutes until softened.";
    const stroganoff: ConvertibleRecipe = {
      title: "Beef Stroganoff",
      servings: 4,
      ingredients: [ingredient("onion", 1), ingredient("mushrooms", 200, "g")],
      steps: [stroganoffText],
    };
    const other = await run(stroganoff, [
      ai(0, stroganoffText, "saute", { timeSec: 300, ingredientRefs: [0, 1] }),
    ]);
    assert.equal(other.steps[0]!.techniqueId, "saute");
  });

  it("B25 stirring cream into hot soup gets 90 °C reverse speed 2 while cold mixing stays cold", async () => {
    const creamText = "Return the blended soup to the pot and stir in the half-and-half or cream.";
    const soup: ConvertibleRecipe = {
      title: "Cream of Onion Soup with Jalapeño (Crema de Cebolla)",
      servings: 4,
      ingredients: [
        ingredient("onions", 3),
        ingredient("chicken broth", 1, "l"),
        ingredient("cream", 125, "ml"),
      ],
      steps: [creamText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        soup,
        [ai(0, creamText, "mix_combine", { timeSec: 20, ingredientRefs: [2] })],
        reviewer,
        reviewer
          ? [
              {
                stepIndex: 0,
                techniqueId: "mix_combine",
                speed: "3",
                reason: "Just stir the cream in.",
              },
            ]
          : []
      );
      const stepResult = result.steps[0]!;
      assert.equal(stepResult.techniqueId, "mix_combine", `reviewer ${reviewer}`);
      assert.equal(stepResult.timeSec, 20);
      assert.equal(stepResult.temperature, 90);
      assert.equal(stepResult.speed, "2");
      assert.equal(stepResult.reverse, true);
    }

    const coldText = "Stir in the cream and chocolate chips until smooth.";
    const mousse: ConvertibleRecipe = {
      title: "Chocolate mousse",
      servings: 4,
      ingredients: [ingredient("cream", 200, "ml"), ingredient("chocolate chips", 150, "g")],
      steps: [coldText],
    };
    const cold = await run(mousse, [
      ai(0, coldText, "mix_combine", { timeSec: 20, ingredientRefs: [0, 1] }),
    ]);
    assert.equal(cold.steps[0]!.techniqueId, "mix_combine");
    assert.equal(cold.steps[0]!.temperature, undefined);
    assert.equal(cold.steps[0]!.speed, "3");
    assert.equal(cold.steps[0]!.reverse, false);

    const coldSoupText = "Stir in the cream to finish the chilled cucumber soup.";
    const coldSoup: ConvertibleRecipe = {
      title: "Chilled cucumber soup",
      servings: 4,
      ingredients: [ingredient("cucumber", 2), ingredient("cream", 100, "ml")],
      steps: [coldSoupText],
    };
    const chilled = await run(coldSoup, [
      ai(0, coldSoupText, "mix_combine", { timeSec: 20, ingredientRefs: [1] }),
    ]);
    assert.equal(chilled.steps[0]!.techniqueId, "mix_combine");
    assert.equal(chilled.steps[0]!.temperature, undefined);
    assert.equal(chilled.steps[0]!.speed, "3");
    assert.equal(chilled.steps[0]!.reverse, false);
  });
});

describe("Thermomix battery 19 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("B25 stirring cream into hot soup stays a 20 s mix at 90 °C when drafted or reviewed as warm_milk", async () => {
    const creamText = "Return the blended soup to the pot and stir in the half-and-half or cream.";
    const soup: ConvertibleRecipe = {
      title: "Cream of Onion Soup with Jalapeño (Crema de Cebolla)",
      servings: 4,
      ingredients: [
        ingredient("onions", 3),
        ingredient("chicken broth", 1, "l"),
        ingredient("cream", 125, "ml"),
      ],
      steps: [creamText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        soup,
        [ai(0, creamText, "mix_combine", { timeSec: 20, ingredientRefs: [2] })],
        reviewer,
        reviewer
          ? [
              {
                stepIndex: 0,
                techniqueId: "warm_milk",
                timeSec: 300,
                temperature: 90,
                speed: "2",
                reverse: false,
                reason: "Warm the cream into the soup.",
              },
            ]
          : []
      );
      const stepResult = result.steps[0]!;
      assert.equal(stepResult.techniqueId, "mix_combine", `reviewer ${reviewer}`);
      assert.equal(stepResult.timeSec, 20);
      assert.equal(stepResult.temperature, 90);
      assert.equal(stepResult.speed, "2");
      assert.equal(stepResult.reverse, true);
    }

    for (const reviewer of [false, true]) {
      const direct = await run(
        soup,
        [ai(0, creamText, "warm_milk", { timeSec: 300, ingredientRefs: [2] })],
        reviewer
      );
      assert.equal(direct.steps[0]!.techniqueId, "mix_combine", `draft warm_milk ${reviewer}`);
      assert.equal(direct.steps[0]!.timeSec, 20);
      assert.equal(direct.steps[0]!.temperature, 90);
      assert.equal(direct.steps[0]!.speed, "2");
      assert.equal(direct.steps[0]!.reverse, true);
    }

    const stewText = "Stir the cream into the hot stew.";
    const stew = await run(
      {
        title: "Beef stew",
        servings: 4,
        ingredients: [ingredient("cream", 100, "ml"), ingredient("beef", 500, "g")],
        steps: [stewText],
      },
      [ai(0, stewText, "warm_milk", { timeSec: 300 })]
    );
    assert.equal(stew.steps[0]!.techniqueId, "mix_combine");
    assert.equal(stew.steps[0]!.timeSec, 20);
    assert.equal(stew.steps[0]!.temperature, 90);

    const warmMilkText = "Warm milk up in a saucepan (optional - just makes sauce thicken faster).";
    const warmMilk = await run(
      {
        title: "Lasagna",
        servings: 8,
        ingredients: [ingredient("milk", 600, "ml")],
        steps: [warmMilkText],
      },
      [ai(0, warmMilkText, "warm_milk", { timeSec: 300 })]
    );
    assert.equal(warmMilk.steps[0]!.techniqueId, "warm_milk");
    assert.equal(warmMilk.steps[0]!.timeSec, 300);
    assert.equal(warmMilk.steps[0]!.temperature, 90);

    const reheatText = "Return soup to pan, stir through cream and reheat gently.";
    const reheat = await run(
      {
        title: "Easy pumpkin soup",
        servings: 4,
        ingredients: [ingredient("thin cream", 125, "ml")],
        steps: [reheatText],
      },
      [ai(0, reheatText, "warm_milk", { timeSec: 300 })]
    );
    assert.equal(reheat.steps[0]!.techniqueId, "simmer");
    assert.equal(reheat.steps[0]!.timeSec, 150);
    assert.equal(reheat.steps[0]!.temperature, 90);
    assert.equal(reheat.steps[0]!.speed, "2");
    assert.equal(reheat.steps[0]!.reverse, true);
  });

  it("B15 condensed-milk caramel drafted as emulsify becomes cook_caramel even when another step mentions an egg flip", async () => {
    const caramelText =
      "When bubbles appear, add condensed milk. Whisk constantly for 5 minutes (Note 4), until you start getting some big slow bubbles on the base.";
    const slice: ConvertibleRecipe = {
      title: "Caramel Slice",
      servings: 12,
      ingredients: [
        ingredient("butter", 125, "g"),
        ingredient("sugar", 100, "g"),
        ingredient("vanilla extract", 1, "tsp"),
        ingredient("condensed milk", 400, "g"),
        ingredient("plain flour", 150, "g"),
        ingredient("dark chocolate", 200, "g"),
      ],
      steps: [
        "Mix together Base ingredients and press into a pan (I use an egg flip).",
        caramelText,
      ],
    };
    for (const reviewer of [false, true]) {
      for (const draft of ["emulsify", "mix_combine", "cook_caramel"]) {
        const result = await run(
          slice,
          [
            ai(0, slice.steps[0]!, "mix_combine", { timeSec: 20 }),
            ai(1, caramelText, draft, {
              timeSec: draft === "cook_caramel" ? 600 : 300,
            }),
          ],
          reviewer
        );
        const stepResult = result.steps[1]!;
        assert.equal(stepResult.techniqueId, "cook_caramel", `draft ${draft} reviewer ${reviewer}`);
        assert.equal(stepResult.timeSec, 300);
        assert.equal(stepResult.temperature, 110);
        assert.equal(stepResult.speed, "2");
        assert.equal(stepResult.reverse, true);
      }
    }

    const mayoText = "Slowly pour in the oil while whisking constantly until thick.";
    const mayo = await run(
      {
        title: "Mayonnaise",
        servings: 4,
        ingredients: [ingredient("egg yolks", 2), ingredient("oil", 200, "ml")],
        steps: [mayoText],
      },
      [ai(0, mayoText, "emulsify", { timeSec: 60 })]
    );
    assert.equal(mayo.steps[0]!.techniqueId, "emulsify");
    assert.equal(mayo.steps[0]!.temperature, undefined);
  });

  it("B01 cooking chicken in fat in a fry pan is sauté, not melt_butter", async () => {
    const chickenText =
      "Cook chicken: Heat the ghee (butter or oil) over high heat in a large fry pan. Take the chicken out of the Marinade but do not wipe or shake off the marinade from the chicken and cook for 3 minutes or until golden.";
    const butterChicken: ConvertibleRecipe = {
      title: "Butter Chicken",
      servings: 4,
      ingredients: [
        ingredient("chicken", 800, "g"),
        ingredient("ghee", 2, "tbsp"),
        ingredient("butter", 50, "g"),
      ],
      steps: [chickenText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        butterChicken,
        [ai(0, chickenText, "melt_butter", { timeSec: 180 })],
        reviewer
      );
      const stepResult = result.steps[0]!;
      assert.equal(stepResult.techniqueId, "saute", `reviewer ${reviewer}`);
      assert.equal(stepResult.timeSec, 180);
      assert.equal(stepResult.temperature, 120);
      assert.equal(stepResult.speed, "1");
      assert.equal(stepResult.reverse, true);
    }

    const meltText = "Melt the butter in a saucepan over low heat.";
    const melt = await run(
      {
        title: "Mashed potatoes",
        servings: 4,
        ingredients: [ingredient("butter", 50, "g")],
        steps: [meltText],
      },
      [ai(0, meltText, "melt_butter", { timeSec: 60 })]
    );
    assert.equal(melt.steps[0]!.techniqueId, "melt_butter");
    assert.equal(melt.steps[0]!.temperature, 60);
  });

  it("B26 a sauté with a stated 8 to 10 minute range keeps the stated time", async () => {
    const onionText =
      "Stir to combine, then cover the pot and cook, stirring occasionally, until the onions have softened and are just starting to turn golden, about 8 to 10 minutes.";
    const soup: ConvertibleRecipe = {
      title: "Broccoli Cheese Soup",
      servings: 6,
      ingredients: [ingredient("onions", 1), ingredient("broccoli", 1, "head")],
      steps: [onionText],
    };
    for (const reviewer of [false, true]) {
      for (const draftTime of [180, 300]) {
        const result = await run(
          soup,
          [
            ai(0, onionText, "saute", {
              timeSec: draftTime,
              note: "Combined with the previous sauté step.",
            }),
          ],
          reviewer
        );
        const stepResult = result.steps[0]!;
        assert.equal(stepResult.techniqueId, "saute", `reviewer ${reviewer}`);
        assert.equal(stepResult.timeSec, 600, `draft ${draftTime} reviewer ${reviewer}`);
        assert.equal(stepResult.temperature, 120);
        assert.equal(stepResult.speed, "1");
        assert.equal(stepResult.reverse, true);
      }
    }

    const okText = "Sauté the onion for 8 to 10 minutes until soft.";
    const onRange = await run(
      { title: "Onion base", servings: 4, ingredients: [ingredient("onion", 2)], steps: [okText] },
      [ai(0, okText, "saute", { timeSec: 540 })]
    );
    assert.equal(onRange.steps[0]!.timeSec, 540);
  });
});

describe("Thermomix battery 20 fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string; ingredientRefs?: number[] } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    reviewer = false,
    corrections: unknown[] = []
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (reviewer) {
      responses.push(completion(JSON.stringify({ corrections })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("B19 a stated simmer stays simmer at 100 °C reverse speed 1 instead of Slow Cook", async () => {
    const simmerText =
      "Reduce heat to low and simmer, covered, for 1 hour or until the chicken is tender and comes away from the bones easily.";
    const soup: ConvertibleRecipe = {
      title: "Classic chicken soup",
      servings: 8,
      ingredients: [ingredient("whole chicken", 1.4, "kg"), ingredient("water", 1.5, "l")],
      steps: [simmerText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        soup,
        [ai(0, simmerText, "slow_cook", { timeSec: 3600 })],
        reviewer,
        reviewer
          ? [
              {
                stepIndex: 0,
                techniqueId: "slow_cook",
                timeSec: 3600,
                temperature: 98,
                reason: "Long covered simmer suits Slow Cook.",
              },
            ]
          : []
      );
      const stepResult = result.steps[0]!;
      assert.equal(stepResult.techniqueId, "simmer", `reviewer ${reviewer}`);
      assert.equal(stepResult.timeSec, 3600);
      assert.equal(stepResult.temperature, 100);
      assert.equal(stepResult.speed, "1");
      assert.equal(stepResult.reverse, true);
      assert.equal(stepResult.mode, undefined);
      assert.equal(
        stepResult.flags?.some(
          (flag) => flag.code === "post_process_fix" && /stated simmer/i.test(flag.message)
        ),
        true
      );
    }

    const slowCookText = "Add the vegetables and stock, then slow cook for 6 hours.";
    const slowCook = await run(
      {
        title: "Slow-cooked beef stew",
        servings: 6,
        ingredients: [ingredient("beef", 800, "g"), ingredient("beef stock", 500, "ml")],
        steps: [slowCookText],
      },
      [ai(0, slowCookText, "slow_cook", { timeSec: 21600 })]
    );
    assert.equal(slowCook.steps[0]!.techniqueId, "slow_cook");
    assert.equal(slowCook.steps[0]!.timeSec, 21600);
    assert.equal(slowCook.steps[0]!.mode, "slow_cook");

    const slowCookerText = "Cover and cook in the slow cooker on the simmer setting for 1 hour.";
    const slowCooker = await run(
      {
        title: "Chicken soup",
        servings: 6,
        ingredients: [ingredient("chicken", 1.4, "kg"), ingredient("water", 1.5, "l")],
        steps: [slowCookerText],
      },
      [ai(0, slowCookerText, "slow_cook", { timeSec: 3600 })]
    );
    assert.equal(slowCooker.steps[0]!.techniqueId, "slow_cook");
    assert.equal(slowCooker.steps[0]!.mode, "slow_cook");

    const longSimmerText =
      "Stir then adjust the heat so it is bubbling very gently. Place the lid on and cook for 1.5 - 2 hours, stirring every now and then, then remove the lid and simmer for 30 minutes.";
    const longSimmer = await run(
      {
        title: "Lasagna ragu",
        servings: 8,
        ingredients: [ingredient("beef mince", 500, "g"), ingredient("tomatoes", 800, "g")],
        steps: [longSimmerText],
      },
      [ai(0, longSimmerText, "slow_cook", { timeSec: 7200 })]
    );
    assert.equal(longSimmer.steps[0]!.techniqueId, "slow_cook");
    assert.equal(longSimmer.steps[0]!.timeSec, 7200);
  });

  it("B13 combining wet ingredients into dry dough becomes mix_combine, never manual", async () => {
    const wetText =
      "Add wet: Make a well in the centre. Pour in oil and water. Mix to bring together so it comes away from the side of the bowl.";
    const dough: ConvertibleRecipe = {
      title: "Pizza Dough recipe",
      servings: 6,
      ingredients: [
        ingredient("plain flour", 600, "g"),
        ingredient("oil", 2, "tbsp"),
        ingredient("water", 375, "ml"),
      ],
      steps: [wetText],
    };
    for (const reviewer of [false, true]) {
      const result = await run(
        dough,
        [
          ai(0, wetText, "manual_offmachine", {
            note: "Mix by hand; the Thermomix cannot mix in a bowl.",
          }),
        ],
        reviewer,
        reviewer
          ? [
              {
                stepIndex: 0,
                techniqueId: "manual_offmachine",
                note: "Mix by hand; the Thermomix cannot mix in a bowl.",
                reason: "Mixing dough by hand.",
              },
            ]
          : []
      );
      const stepResult = result.steps[0]!;
      assert.equal(stepResult.techniqueId, "mix_combine", `reviewer ${reviewer}`);
      assert.equal(stepResult.timeSec, 20);
      assert.equal(stepResult.speed, "3");
      assert.equal(stepResult.temperature, undefined);
      assert.equal(
        stepResult.flags?.some(
          (flag) => flag.code === "post_process_fix" && /wet ingredients/i.test(flag.message)
        ),
        true
      );
    }

    const handsOn = [
      "Knead 5 minutes: Sprinkle work surface with 1/2 the Extra Flour. Scrape dough out of bowl. Bring together into a ball then knead for 5 minutes until pretty smooth.",
      "Shape into a ball, tuck the sides under, money-bag style, so you have a smooth surface.",
      "Cover with cling wrap, then put in a warm place for 1 - 2 hours until it doubles in size.",
      "Preheat oven to 275°C / 530°F, or as high as it will go.",
      "Drizzle large bowl with Extra Olive Oil (can use same bowl).",
    ];
    for (const text of handsOn) {
      const manual = await run({ ...dough, steps: [text] }, [
        ai(0, text, "manual_offmachine", { note: "Hands-on dough work." }),
      ]);
      if (/warm place/i.test(text)) {
        assert.equal(manual.steps[0]!.techniqueId, "manual_offmachine", text);
        assert.equal(manual.steps[0]!.mode, undefined);
        assert.match(manual.steps[0]!.text ?? "", /warm spot/i, text);
      } else {
        assert.equal(manual.steps[0]!.techniqueId, "manual_offmachine", text);
      }
    }

    const dryText =
      "Mix dry: Place flour, yeast, sugar and salt in a large bowl. Mix with a wooden spoon.";
    const dry = await run({ ...dough, steps: [dryText] }, [
      ai(0, dryText, "manual_offmachine", {
        note: "Mix by hand; the Thermomix cannot mix dry ingredients in a bowl.",
      }),
    ]);
    assert.equal(dry.steps[0]!.techniqueId, "mix_combine");
    assert.equal(dry.steps[0]!.timeSec, 20);
    assert.equal(dry.steps[0]!.speed, "3");
  });

  it("B21 wet-into-dry guard never catches risotto, rice, stock absorption or cooking steps", async () => {
    const risottoStep =
      "Heat 1 tablespoon of the oil in a large saucepan over medium-high heat. Cook the onion, stirring, for 5 mins or until tender. Stir in the rice until well coated. Stir in the wine and cook for 1 min or until evaporated. Add 1 ladleful of the stock mixture and stir until absorbed. Continue adding stock, a ladleful at a time, stirring frequently, until the rice is tender and creamy (about 15-20 minutes).";
    const risottoRecipe: ConvertibleRecipe = {
      title: "Mushroom risotto",
      servings: 4,
      ingredients: [
        ingredient("olive oil", 1, "tbsp"),
        ingredient("onion", 1),
        ingredient("arborio rice", 300, "g"),
        ingredient("vegetable stock", 1, "l"),
        ingredient("mushrooms", 200, "g"),
      ],
      steps: [risottoStep],
    };
    for (const reviewer of [false, true]) {
      for (const draft of [null, "manual_offmachine"] as const) {
        const result = await run(
          risottoRecipe,
          [
            ai(0, risottoStep, draft, {
              note: draft === "manual_offmachine" ? "Cook in a saucepan." : "",
            }),
          ],
          reviewer
        );
        const stepResult = result.steps[0]!;
        assert.equal(stepResult.techniqueId, "risotto", `${String(draft)} reviewer ${reviewer}`);
        assert.equal(stepResult.timeSec, 960);
        assert.equal(stepResult.temperature, 100);
        assert.equal(stepResult.speed, "spoon");
        assert.equal(stepResult.reverse, true);
        assert.equal(
          stepResult.flags?.some((flag) => /Combining wet ingredients/i.test(flag.message)),
          false,
          `${String(draft)} reviewer ${reviewer} wet-into-dry flag`
        );
      }
    }

    const baseRecipe: ConvertibleRecipe = {
      title: "Simple cake",
      servings: 8,
      ingredients: [
        ingredient("plain flour", 300, "g"),
        ingredient("sugar", 200, "g"),
        ingredient("butter", 150, "g"),
        ingredient("eggs", 3),
        ingredient("milk", 120, "ml"),
      ],
      steps: [""],
    };
    const decoys: Array<{
      title: string;
      ingredients: ConvertibleRecipe["ingredients"];
      text: string;
    }> = [
      {
        title: "Rice pudding",
        ingredients: [
          ingredient("arborio rice", 150, "g"),
          ingredient("milk", 750, "ml"),
          ingredient("sugar", 60, "g"),
        ],
        text: "Stir the rice into the milk in the bowl and cook gently for 20 minutes until creamy.",
      },
      {
        title: "Mushroom risotto",
        ingredients: [ingredient("arborio rice", 300, "g"), ingredient("vegetable stock", 1, "l")],
        text: "Add a ladleful of the stock to the rice and stir well until absorbed.",
      },
      {
        ...baseRecipe,
        text: "Heat the oil in a bowl, add the wet ingredients and stir well.",
      },
      {
        title: "Onion base",
        ingredients: [ingredient("onions", 2), ingredient("olive oil", 2, "tbsp")],
        text: "Stir the onions well in the bowl and cook for 5 minutes until softened.",
      },
      {
        title: "Granola",
        ingredients: [ingredient("oats", 300, "g"), ingredient("barley", 100, "g")],
        text: "Toast the grains in a dry pan, stirring well.",
      },
      {
        ...baseRecipe,
        text: "Combine the flour, eggs and milk in a bowl and bake for 25 minutes.",
      },
      {
        title: "Yorkshire pudding",
        ingredients: [ingredient("plain flour", 100, "g"), ingredient("milk", 300, "ml")],
        text: "Mix the dry ingredients with the wet ingredients in the bowl and boil for 3 minutes.",
      },
      {
        ...baseRecipe,
        text: "Pour the wet ingredients into the dry ingredients in the bowl and mix, then heat for 2 minutes.",
      },
      {
        title: "Broth",
        ingredients: [ingredient("stock", 1, "l"), ingredient("broth", 500, "ml")],
        text: "Simmer the stock and stir well in the bowl.",
      },
    ];
    for (const decoy of decoys) {
      const result = await run({ ...baseRecipe, ...decoy, steps: [decoy.text] }, [
        ai(0, decoy.text, "manual_offmachine", { note: "Cook in a bowl." }),
      ]);
      const stepResult = result.steps[0]!;
      assert.notEqual(stepResult.techniqueId, "mix_combine", decoy.text);
      assert.equal(
        stepResult.flags?.some((flag) => /Combining wet ingredients/i.test(flag.message)),
        false,
        decoy.text
      );
    }

    const plainText = "Combine the wet and dry ingredients in a bowl and mix well.";
    const plain = await run(
      {
        title: "Pancakes",
        servings: 4,
        ingredients: [
          ingredient("plain flour", 200, "g"),
          ingredient("milk", 300, "ml"),
          ingredient("eggs", 2),
          ingredient("butter", 30, "g"),
        ],
        steps: [plainText],
      },
      [ai(0, plainText, "manual_offmachine", { note: "Mix by hand." })]
    );
    assert.equal(plain.steps[0]!.techniqueId, "mix_combine");
    assert.equal(plain.steps[0]!.timeSec, 20);
    assert.equal(plain.steps[0]!.speed, "3");

    const wetText =
      "Add wet: Make a well in the centre. Pour in oil and water. Mix to bring together so it comes away from the side of the bowl.";
    const dough: ConvertibleRecipe = {
      title: "Pizza Dough recipe",
      servings: 6,
      ingredients: [
        ingredient("plain flour", 600, "g"),
        ingredient("oil", 2, "tbsp"),
        ingredient("water", 375, "ml"),
      ],
      steps: [wetText],
    };
    for (const draft of ["risotto", "saute", "simmer"]) {
      const kept = await run(dough, [ai(0, wetText, draft, { note: "Cooking step." })]);
      assert.equal(kept.steps[0]!.techniqueId, draft, draft);
      assert.equal(
        kept.steps[0]!.flags?.some((flag) => /Combining wet ingredients/i.test(flag.message)),
        false,
        draft
      );
    }
  });
});

describe("Thermomix flexible step alignment (B22)", () => {
  const originals = [
    "Melt the butter and cook the onion.",
    "Simmer the stock for 10 minutes.",
    "Chop the broccoli into florets.",
  ];

  it("accepts a moved prep step at the start with sourceStepIndexes and no repair", () => {
    const output = validateAiOutput(
      {
        steps: [
          {
            stepIndex: 0,
            text: "Chop the broccoli into florets and set aside.",
            sourceStepIndexes: [2],
            reordered: true,
            techniqueId: "chop_coarse",
            timeSec: null,
            ingredientRefs: [0],
            note: "",
          },
          {
            stepIndex: 1,
            text: "Melt the butter and cook the onion.",
            sourceStepIndexes: [0],
            reordered: false,
            techniqueId: "saute",
            timeSec: null,
            ingredientRefs: [0],
            note: "",
          },
          {
            stepIndex: 2,
            text: "Simmer the stock for 10 minutes.",
            sourceStepIndexes: [1],
            reordered: false,
            techniqueId: "simmer",
            timeSec: 600,
            ingredientRefs: [0],
            note: "",
          },
        ],
      },
      3,
      { fallbackText: (index) => originals[index] ?? "" }
    );
    assert.equal(output.steps.length, 3);
    assert.deepEqual(output.steps[0]!.sourceStepIndexes, [2]);
    assert.equal(output.steps[0]!.reordered, true);
    assert.deepEqual(output.steps[1]!.sourceStepIndexes, [0]);
    assert.deepEqual(output.steps[2]!.sourceStepIndexes, [1]);
    assert.equal(output.repairs, undefined);
  });

  it("repairs reordered cooking steps back into original cooking order", () => {
    const output = validateAiOutput(
      {
        steps: [
          {
            stepIndex: 0,
            text: "Simmer the stock for 10 minutes.",
            sourceStepIndexes: [1],
            reordered: false,
            techniqueId: "simmer",
            timeSec: 600,
            ingredientRefs: [],
            note: "",
          },
          {
            stepIndex: 1,
            text: "Melt the butter and cook the onion.",
            sourceStepIndexes: [0],
            reordered: false,
            techniqueId: "saute",
            timeSec: null,
            ingredientRefs: [],
            note: "",
          },
          {
            stepIndex: 2,
            text: "Chop the broccoli into florets.",
            sourceStepIndexes: [2],
            reordered: false,
            techniqueId: "chop_coarse",
            timeSec: null,
            ingredientRefs: [],
            note: "",
          },
        ],
      },
      3,
      { fallbackText: (index) => originals[index] ?? "" }
    );
    assert.deepEqual(
      output.steps.map((step) => step.sourceStepIndexes),
      [[0], [1], [2]]
    );
    assert.equal(output.steps[0]!.text, "Melt the butter and cook the onion.");
    assert.equal(
      output.repairs?.some((repair) => /Reordered converted steps/.test(repair.message)),
      true
    );
  });

  it("clears reordered from a cooking step and keeps it in cooking order", () => {
    const output = validateAiOutput(
      {
        steps: [
          {
            stepIndex: 0,
            text: "Simmer the stock for 10 minutes.",
            sourceStepIndexes: [1],
            reordered: true,
            techniqueId: "simmer",
            timeSec: 600,
            ingredientRefs: [],
            note: "",
          },
          {
            stepIndex: 1,
            text: "Melt the butter and cook the onion.",
            sourceStepIndexes: [0],
            reordered: false,
            techniqueId: "saute",
            timeSec: null,
            ingredientRefs: [],
            note: "",
          },
          {
            stepIndex: 2,
            text: "Chop the broccoli into florets.",
            sourceStepIndexes: [2],
            reordered: false,
            techniqueId: "chop_coarse",
            timeSec: null,
            ingredientRefs: [],
            note: "",
          },
        ],
      },
      3,
      { fallbackText: (index) => originals[index] ?? "" }
    );
    assert.deepEqual(
      output.steps.map((step) => step.sourceStepIndexes),
      [[0], [1], [2]]
    );
    assert.equal(output.steps[1]!.reordered, undefined);
    assert.equal(
      output.repairs?.some((repair) => /Only prep steps can be reordered/.test(repair.message)),
      true
    );
  });

  it("accepts consecutive combined steps and splits non-consecutive or omitted steps", () => {
    const combined = validateAiOutput(
      {
        steps: [
          {
            stepIndex: 0,
            text: "Melt the butter and simmer the stock for 10 minutes.",
            sourceStepIndexes: [0, 1],
            reordered: false,
            techniqueId: "simmer",
            timeSec: 600,
            ingredientRefs: [],
            note: "",
          },
          {
            stepIndex: 1,
            text: "Chop the broccoli into florets.",
            sourceStepIndexes: [2],
            reordered: false,
            techniqueId: "chop_coarse",
            timeSec: null,
            ingredientRefs: [],
            note: "",
          },
        ],
      },
      3,
      { fallbackText: (index) => originals[index] ?? "" }
    );
    assert.equal(combined.steps.length, 2);
    assert.deepEqual(combined.steps[0]!.sourceStepIndexes, [0, 1]);
    assert.deepEqual(combined.steps[1]!.sourceStepIndexes, [2]);
    assert.equal(combined.repairs, undefined);

    const broken = validateAiOutput(
      {
        steps: [
          {
            stepIndex: 0,
            text: "Melt the butter and chop the broccoli.",
            sourceStepIndexes: [0, 2],
            reordered: false,
            techniqueId: "saute",
            timeSec: null,
            ingredientRefs: [],
            note: "",
          },
        ],
      },
      3,
      { fallbackText: (index) => originals[index] ?? "" }
    );
    assert.equal(broken.steps.length, 3);
    assert.deepEqual(broken.steps[0]!.sourceStepIndexes, [0]);
    assert.deepEqual(broken.steps[1]!.sourceStepIndexes, [1]);
    assert.deepEqual(broken.steps[2]!.sourceStepIndexes, [2]);
    assert.equal(broken.steps[1]!.techniqueId, "manual_offmachine");
    assert.equal(
      broken.repairs?.some((repair) => /not consecutive/.test(repair.message)),
      true
    );
    assert.equal(
      broken.repairs?.some((repair) => /missing step 2/.test(repair.message)),
      true
    );
  });
});

describe("Thermomix metric ingredient amounts in steps (B22)", () => {
  const broccoli = { quantity: 300, unit: "g", name: "broccoli florets" };
  const cream = { quantity: 1, unit: "cup", name: "cream", kind: "wet" as const };
  const onion = { quantity: 2, unit: "", name: "onions" };

  it("formats ingredients and amounts in metric preferred units", () => {
    assert.equal(preferredIngredientAmount(broccoli)?.text, "300 g");
    assert.equal(preferredIngredientAmount(cream, {}, "us")?.text, "240 ml");
    assert.equal(preferredIngredientLineForPrompt(cream, {}, "us"), "240 ml cream");

    const grams = { ...DEFAULT_MEASUREMENT_PREFS, wetPreferredUnit: "g" as const };
    const millilitres = { ...DEFAULT_MEASUREMENT_PREFS, wetPreferredUnit: "ml" as const };
    const none = {
      ...DEFAULT_MEASUREMENT_PREFS,
      dryPreferredUnit: "none" as const,
      wetPreferredUnit: "none" as const,
    };
    assert.equal(preferredIngredientAmount(cream, grams, "us")?.text, "240 ml");
    assert.equal(preferredIngredientLineForPrompt(cream, grams, "us"), "240 ml cream");
    assert.deepEqual(
      buildConversionPrompt(recipe, "TM6", undefined, grams),
      buildConversionPrompt(recipe, "TM6", undefined, millilitres)
    );
    assert.deepEqual(
      buildConversionPrompt(recipe, "TM6", undefined, none),
      buildConversionPrompt(recipe, "TM6", undefined, millilitres)
    );
    assert.equal(
      preferredIngredientLineForPrompt(cream, none, "us"),
      preferredIngredientLineForPrompt(cream, millilitres, "us")
    );
    assert.equal(
      preferredIngredientAmount(broccoli, none)?.text,
      preferredIngredientAmount(broccoli, millilitres)?.text
    );
    assert.equal(
      applyIngredientAmountsToStepText("Stir in 1 cup cream and serve.", [0], [cream], none, "us"),
      "Stir in 240 ml cream and serve."
    );
  });

  it("inserts a missing metric amount, replaces imperial amounts and never duplicates", () => {
    assert.equal(
      applyIngredientAmountsToStepText("Add the broccoli and cook.", [0], [broccoli]),
      "Add 300 g broccoli and cook."
    );
    assert.equal(
      applyIngredientAmountsToStepText("Add 300 g broccoli and cook.", [0], [broccoli]),
      "Add 300 g broccoli and cook."
    );
    assert.equal(
      applyIngredientAmountsToStepText("Stir in 1 cup cream and serve.", [0], [cream], {}, "us"),
      "Stir in 240 ml cream and serve."
    );
    assert.equal(
      applyIngredientAmountsToStepText(
        "Stir in 1 cup cream and serve.",
        [0],
        [cream],
        { massSystem: "metric", volumeSystem: "customary" },
        "us"
      ),
      "Stir in 1 cup cream and serve."
    );
    assert.equal(
      applyIngredientAmountsToStepText("Add the onions and cook.", [0], [onion]),
      "Add the onions and cook."
    );
  });

  it("does not duplicate a metric amount followed by a parenthetical unit before the ingredient", () => {
    const flour = { quantity: 1, unit: "tbsp", name: "Extra Flour" };
    const text =
      "Sprinkle the work surface with 7.5 g (1/2 tbsp) flour and place one dough ball on top.";
    assert.equal(applyIngredientAmountsToStepText(text, [0], [flour]), text);
    assert.equal(
      applyIngredientAmountsToStepText(
        "Sprinkle the work surface with 0.5 tbsp (7.5 g) flour and place one dough ball on top.",
        [0],
        [flour]
      ),
      "Sprinkle the work surface with 5 g flour and place one dough ball on top."
    );
  });
});

describe("Thermomix B22b battery 20 regression fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: {
      timeSec?: number | null;
      note?: string;
      ingredientRefs?: number[];
      sourceStepIndexes?: number[];
      reordered?: boolean;
    } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
    ...(options.sourceStepIndexes !== undefined
      ? { sourceStepIndexes: options.sourceStepIndexes }
      : {}),
    ...(options.reordered !== undefined ? { reordered: options.reordered } : {}),
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    options: {
      model?: "TM31" | "TM5" | "TM6" | "TM7";
      reviewer?: boolean;
      corrections?: unknown[];
    } = {}
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (options.reviewer) {
      responses.push(completion(JSON.stringify({ corrections: options.corrections ?? [] })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: options.model ?? "TM7",
      settings: options.reviewer
        ? {
            ...settings,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : settings,
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }

  it("keeps a prep step alongside the cooking step that shares its sourceStepIndexes", async () => {
    const sauteRecipe: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 8,
      ingredients: [ingredient("onion", 1), ingredient("olive oil", 30, "ml")],
      steps: ["Chop the onion then heat the oil and sauté for 5 minutes."],
    };
    const saute = await run(sauteRecipe, [
      ai(0, "Chop the onion and set aside.", "chop_fine", {
        ingredientRefs: [0],
        sourceStepIndexes: [0],
        reordered: true,
      }),
      ai(1, "Heat the oil, add the chopped onion and sauté for 5 minutes.", "saute", {
        timeSec: 300,
        ingredientRefs: [1, 0],
        sourceStepIndexes: [0],
        reordered: false,
      }),
    ]);
    assert.equal(saute.steps.length, 2);
    assert.equal(saute.steps[0]!.techniqueId, "chop_fine");
    assert.equal(saute.steps[0]!.reordered, undefined);
    assert.doesNotMatch(saute.steps[0]!.text ?? "", /set aside/i);
    assert.deepEqual(saute.steps[0]!.sourceStepIndexes, [0]);
    assert.equal(saute.steps[1]!.techniqueId, "saute");
    assert.equal(saute.steps[1]!.timeSec, 300);
    assert.deepEqual(saute.steps[1]!.sourceStepIndexes, [0]);
    assert.doesNotMatch(saute.steps[1]!.text ?? "", /add the chopped onion/i);

    const fishRecipe: ConvertibleRecipe = {
      title: "Steamed fish",
      servings: 2,
      ingredients: [ingredient("ginger", 30, "g"), ingredient("sea bass", 800, "g")],
      steps: ["Chop the ginger, place the fish in the Varoma and steam for 15 minutes."],
    };
    const fish = await run(fishRecipe, [
      ai(0, "Chop 30 g ginger into matchsticks and set aside.", "chop_fine", {
        ingredientRefs: [0],
        sourceStepIndexes: [0],
        reordered: true,
      }),
      ai(
        1,
        "Place the sea bass in the Varoma dish with the ginger and steam for 15 minutes.",
        "steam_varoma",
        {
          timeSec: 900,
          ingredientRefs: [1, 0],
          sourceStepIndexes: [0],
          reordered: false,
        }
      ),
    ]);
    assert.equal(fish.steps.length, 2);
    assert.equal(fish.steps[0]!.techniqueId, "chop_fine");
    assert.equal(fish.steps[0]!.reordered, true);
    assert.equal(fish.steps[1]!.techniqueId, "steam_varoma");
    assert.equal(fish.steps[1]!.timeSec, 900);
  });

  it("never inherits a 15 minute cooking time into a chop prep step", async () => {
    const onionRecipe: ConvertibleRecipe = {
      title: "Cream of onion soup",
      servings: 6,
      ingredients: [
        ingredient("yellow onions", 4),
        ingredient("garlic", 4, "cloves"),
        ingredient("butter", 73, "g"),
      ],
      steps: [
        "Chop 4 yellow onions, 4 cloves garlic and set aside.",
        "Melt the butter, add the chopped onions and garlic and sauté for 15 minutes.",
      ],
    };
    const result = await run(onionRecipe, [
      ai(
        0,
        "Chop 4 yellow onions (quartered and thinly sliced) and 4 cloves garlic (diced) and set aside.",
        "chop_fine",
        {
          timeSec: 900,
          ingredientRefs: [0, 1],
          sourceStepIndexes: [0],
          reordered: true,
        }
      ),
      ai(
        1,
        "Melt 73 g butter, add the chopped onions and garlic and sauté for about 15 minutes.",
        "saute",
        {
          timeSec: 900,
          ingredientRefs: [2, 0, 1],
          sourceStepIndexes: [1],
          reordered: false,
        }
      ),
    ]);
    assert.equal(result.steps[0]!.techniqueId, "chop_fine");
    assert.equal(result.steps[0]!.reordered, undefined);
    assert.doesNotMatch(result.steps[0]!.text ?? "", /set aside/i);
    assert.ok((result.steps[0]!.timeSec ?? 999) <= 15, `prep time ${result.steps[0]!.timeSec}`);
    assert.equal(result.steps[1]!.techniqueId, "saute");
    assert.equal(result.steps[1]!.timeSec, 900);
    assert.doesNotMatch(result.steps[1]!.text ?? "", /add the chopped onions/i);
  });

  it("does not turn a marinated chicken browning step manual", async () => {
    const chickenRecipe: ConvertibleRecipe = {
      title: "Butter Chicken",
      servings: 4,
      ingredients: [ingredient("ghee", 30, "g"), ingredient("chicken thigh fillets", 680, "g")],
      steps: [
        "Combine the marinade ingredients and refrigerate for 1 hour.",
        "Heat the ghee, add the marinated chicken and brown or sear for 3 minutes.",
      ],
    };
    const text =
      "Heat 30 g ghee, add the marinated 680 g chicken pieces (without wiping off marinade) and brown or sear for 3 minutes.";
    for (const reviewer of [false, true]) {
      const result = await run(
        chickenRecipe,
        [
          ai(0, text, "brown_meat", {
            timeSec: 180,
            ingredientRefs: [0, 1],
            sourceStepIndexes: [0, 1],
            reordered: false,
          }),
        ],
        { reviewer }
      );
      assert.notEqual(result.steps[0]!.techniqueId, "manual_offmachine", `reviewer ${reviewer}`);
      assert.equal(
        result.steps[0]!.flags?.some((flag) => /Marinating/i.test(flag.message)),
        false,
        `reviewer ${reviewer}`
      );
    }
  });

  it("keeps a combined dry and wet dough step as mix_combine 20 s speed 3", async () => {
    const breadRecipe: ConvertibleRecipe = {
      title: "Basic white bread",
      servings: 8,
      ingredients: [
        ingredient("plain flour", 500, "g"),
        ingredient("dried yeast", 7, "g"),
        ingredient("salt", 6, "g"),
        ingredient("lukewarm water", 375, "ml"),
      ],
      steps: [
        "Place the flour, yeast and salt in a bowl and mix well to combine. Make a well in the centre and add the lukewarm water. Stir until combined and bring the dough together in the bowl.",
        "Use a wooden spoon to stir until combined and then use your hands to bring the dough together in the bowl.",
      ],
    };
    const text =
      "Place 500 g plain flour, 7 g dried yeast and 6 g salt in the bowl and mix well to combine. Make a well in the centre and add 375 ml lukewarm water to the dry ingredients. Stir until combined and bring the dough together in the bowl.";
    for (const reviewer of [false, true]) {
      const result = await run(
        breadRecipe,
        [
          ai(0, text, "mix_combine", {
            ingredientRefs: [0, 1, 2, 3],
            sourceStepIndexes: [0, 1],
            reordered: false,
          }),
        ],
        { reviewer }
      );
      assert.equal(result.steps.length, 1);
      assert.equal(result.steps[0]!.techniqueId, "mix_combine", `reviewer ${reviewer}`);
      assert.equal(result.steps[0]!.timeSec, 20);
      assert.equal(result.steps[0]!.speed, "3");
      assert.equal(
        result.steps[0]!.flags?.some((flag) => /hands-on/i.test(flag.message)),
        false,
        `reviewer ${reviewer}`
      );
    }
  });

  it("does not apply the doneness and seasoning rule to a combined cooking step", async () => {
    const raguRecipe: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 8,
      ingredients: [
        ingredient("beef mince", 1, "kg"),
        ingredient("crushed tomato", 800, "g"),
        ingredient("onion", 1),
      ],
      steps: [
        "Chop 1 onion and mince 2 garlic cloves.",
        "Add the beef mince and brown the meat.",
        "Add the crushed tomato and mix.",
        "Cover and slow cook for 1.5 to 2 hours.",
        "The ragu is ready when thick and rich. Adjust salt and pepper to taste and add sugar if needed.",
      ],
    };
    const text =
      "Chop 1 onion, brown 1 kg beef mince, add 800 g crushed tomato and stir, then slow cook for 1.5 to 2 hours. Adjust salt and pepper to taste and add sugar if needed. The ragu is ready when thick and rich.";
    for (const draft of ["slow_cook", "saute"] as const) {
      for (const reviewer of [false, true]) {
        const result = await run(
          raguRecipe,
          [
            ai(0, text, draft, {
              timeSec: draft === "slow_cook" ? 7200 : 600,
              ingredientRefs: [0, 1, 2],
              sourceStepIndexes: [0, 1, 2, 3, 4],
              reordered: false,
            }),
          ],
          { reviewer }
        );
        assert.notEqual(
          result.steps[0]!.techniqueId,
          "manual_offmachine",
          `${draft} reviewer ${reviewer}`
        );
        assert.equal(
          result.steps[0]!.flags?.some((flag) => /doneness and seasoning/i.test(flag.message)),
          false,
          `${draft} reviewer ${reviewer}`
        );
      }
    }
  });

  it("does not let combining kneading and proving drop the fermentation step", async () => {
    const breadRecipe: ConvertibleRecipe = {
      title: "Bread Machine White Bread",
      servings: 10,
      ingredients: [
        ingredient("lukewarm water", 375, "ml"),
        ingredient("plain flour", 500, "g"),
        ingredient("instant yeast", 7, "g"),
      ],
      steps: [
        "Add the liquid ingredients to the bread pan.",
        "Add the flour on top.",
        "Make a well and add the yeast.",
        "Select the Basic White cycle and press start.",
        "Watch the first 2 to 3 minutes of kneading.",
        "Let the machine complete the cycle without opening the lid.",
      ],
    };
    const aiSteps = [
      ai(0, "Add the liquid ingredients to the bread pan.", "manual_offmachine", {
        sourceStepIndexes: [0],
        reordered: false,
      }),
      ai(1, "Add the flour on top.", "manual_offmachine", {
        sourceStepIndexes: [1],
        reordered: false,
      }),
      ai(2, "Make a well and add the yeast.", "manual_offmachine", {
        sourceStepIndexes: [2],
        reordered: false,
      }),
      ai(3, "Knead the dough until smooth.", "knead_dough", {
        timeSec: 120,
        sourceStepIndexes: [3, 4, 5],
        reordered: false,
      }),
    ];
    for (const model of ["TM6", "TM7"] as const) {
      for (const reviewer of [false, true]) {
        const result = await run(breadRecipe, aiSteps, { model, reviewer });
        const prove = result.steps.find((step) => step.sourceStepIndexes?.includes(5));
        assert.ok(prove, `${model} reviewer ${reviewer} keeps step 6`);
        assert.equal(prove!.techniqueId, "manual_offmachine", `${model} reviewer ${reviewer}`);
        assert.equal(prove!.mode, undefined);
        const knead = result.steps.find((step) => step.sourceStepIndexes?.includes(3));
        assert.ok(knead);
        assert.equal(knead!.techniqueId, "knead_dough", `${model} reviewer ${reviewer}`);
        assert.equal(
          result.steps.length,
          5,
          `${model} reviewer ${reviewer} keeps four knead/load steps and the prove step`
        );
      }
    }
    for (const model of ["TM31", "TM5"] as const) {
      const result = await run(breadRecipe, aiSteps, { model });
      const prove = result.steps.find((step) => step.sourceStepIndexes?.includes(5));
      assert.ok(prove);
      assert.equal(prove!.techniqueId, "manual_offmachine", `${model} prove manual`);
      assert.match(prove!.text ?? "", /Let the machine complete the cycle/);
    }
  });

  it("explains the narrower combining rule in the conversion prompt", () => {
    const prompt = buildConversionPrompt(recipe, "TM6");
    assert.match(
      prompt.system,
      /2–3 closely related consecutive steps from the same cooking phase/
    );
    assert.match(prompt.system, /Never combine distinct cooking phases/);
    assert.match(prompt.system, /kneading with proving\/rising/);
  });
});

describe("Thermomix B22b metric insertion guards", () => {
  it("never inserts an amount inside an already metric ingredient phrase", () => {
    const oliveOil = {
      quantity: 100,
      unit: "ml" as const,
      name: "olive oil",
      kind: "wet" as const,
    };
    const vegetableOil = {
      quantity: 100,
      unit: "ml" as const,
      name: "vegetable oil",
      kind: "wet" as const,
    };
    const text =
      "With the motor running, gradually add 100 ml olive oil and 100 ml vegetable oil in a thin steady stream.";
    assert.equal(applyIngredientAmountsToStepText(text, [0, 1], [oliveOil, vegetableOil]), text);
  });

  it("does not repeat the full weight on partial or prepped references after an earlier step quantified the ingredient", () => {
    const broccoli = { quantity: 907, unit: "g", name: "broccoli" };
    const quantified = new Set<number>();
    assert.equal(
      applyIngredientAmountsToStepText(
        "Chop 907 g broccoli with stalks into pieces and set aside.",
        [0],
        [broccoli],
        {},
        undefined,
        quantified
      ),
      "Chop 907 g broccoli with stalks into pieces and set aside."
    );
    for (const text of [
      "Add the chopped broccoli stalk pieces and cook.",
      "Add half of the chopped broccoli florets and stir.",
      "Return the pot and add the remaining chopped broccoli florets.",
    ]) {
      assert.equal(
        applyIngredientAmountsToStepText(text, [0], [broccoli], {}, undefined, quantified),
        text,
        text
      );
    }

    const fresh = new Set<number>();
    assert.equal(
      applyIngredientAmountsToStepText(
        "Add the chopped broccoli and cook.",
        [0],
        [broccoli],
        {},
        undefined,
        fresh
      ),
      "Add the chopped broccoli (907 g) and cook."
    );
  });
});

describe("Thermomix b23 bowl capacity, advice and stress fixes", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const settings: ThermomixSettings = {
    ...DEFAULT_THERMOMIX_SETTINGS,
    enabled: true,
    aiProvider: "openai",
    aiModel: "gpt-4o-mini",
  };
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    overrides: Partial<AiStepOutput> = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: null,
    ingredientRefs: [],
    note: "",
    sourceStepIndexes: [stepIndex],
    reordered: false,
    ...overrides,
  });
  async function runCase(
    recipe: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    model: "TM31" | "TM5" | "TM6" | "TM7"
  ) {
    return convertRecipe({
      recipe,
      model,
      settings,
      apiKey: "test-key",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify({
            choices: [{ message: { content: JSON.stringify({ steps: aiSteps }) } }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        )) as typeof fetch,
    });
  }

  it("warns on TM31 2.0 L overflow but fits TM7 2.2 L with a clear batch suggestion", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Hot water",
      servings: 4,
      ingredients: [ingredient("water", 2.1, "l")],
      steps: ["Add the water to the bowl and simmer for 10 minutes."],
    };
    const aiSteps = [ai(0, recipe.steps[0]!, "simmer", { timeSec: 600, ingredientRefs: [0] })];
    const tm31 = await runCase(recipe, aiSteps, "TM31");
    const flag = tm31.steps[0]!.flags.find((item) => item.code === "bowl_capacity");
    assert.ok(flag);
    assert.equal(flag.severity, "warning");
    assert.match(
      flag.message,
      /Estimated ~2\.1 L exceeds the TM31 2\.0 L bowl max — cook in two batches or halve the servings/
    );
    for (const model of ["TM5", "TM6", "TM7"] as const) {
      const result = await runCase(recipe, aiSteps, model);
      assert.equal(
        result.steps[0]!.flags.some((item) => item.code === "bowl_capacity"),
        false,
        model
      );
    }
  });

  it("suggests a safe Varoma or simmering-basket opportunity and blocks unsafe ones", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Broccoli soup",
      servings: 4,
      ingredients: [
        ingredient("vegetable stock", 1, "l"),
        ingredient("onion"),
        ingredient("broccoli florets", 300, "g"),
      ],
      steps: [
        "Add the stock and onion to the bowl and simmer for 20 minutes.",
        "Steam the broccoli florets in a steamer until tender.",
      ],
    };
    const aiSteps = [
      ai(0, recipe.steps[0]!, "simmer", { timeSec: 1200, ingredientRefs: [0, 1] }),
      ai(1, recipe.steps[1]!, "steam_varoma", { timeSec: 600, ingredientRefs: [2] }),
    ];
    for (const model of ["TM6", "TM7"] as const) {
      const result = await runCase(recipe, aiSteps, model);
      assert.match(
        result.steps[0]!.varomaSuggestion ?? "",
        /Steam the broccoli florets in the Varoma on top while the bowl cooks/
      );
      assert.equal(result.steps[1]!.varomaSuggestion, undefined);
    }

    const blendRecipe: ConvertibleRecipe = {
      title: "Smooth soup",
      servings: 4,
      ingredients: [
        ingredient("vegetable stock", 1, "l"),
        ingredient("onion"),
        ingredient("broccoli florets", 300, "g"),
      ],
      steps: [
        "Blend the stock and onion until smooth.",
        "Steam the broccoli florets in a steamer until tender.",
      ],
    };
    const blend = await runCase(
      blendRecipe,
      [
        ai(0, blendRecipe.steps[0]!, "blend_smooth", { timeSec: 30, ingredientRefs: [0, 1] }),
        ai(1, blendRecipe.steps[1]!, "steam_varoma", { timeSec: 600, ingredientRefs: [2] }),
      ],
      "TM7"
    );
    assert.equal(blend.steps[0]!.varomaSuggestion, undefined);

    const overRecipe: ConvertibleRecipe = {
      title: "Big soup",
      servings: 4,
      ingredients: [
        ingredient("water", 2.2, "l"),
        ingredient("onion"),
        ingredient("broccoli florets", 300, "g"),
      ],
      steps: recipe.steps,
    };
    const over = await runCase(
      overRecipe,
      [
        ai(0, overRecipe.steps[0]!, "simmer", { timeSec: 1200, ingredientRefs: [0, 1] }),
        ai(1, overRecipe.steps[1]!, "steam_varoma", { timeSec: 600, ingredientRefs: [2] }),
      ],
      "TM7"
    );
    assert.equal(over.steps[0]!.varomaSuggestion, undefined);
  });

  it("emits wet-to-dry and same-base cleaning notes only between bowl steps", async () => {
    const dryRecipe: ConvertibleRecipe = {
      title: "Spice sugar",
      servings: 4,
      ingredients: [
        ingredient("onion"),
        ingredient("olive oil", 2, "tbsp"),
        ingredient("sugar", 100, "g"),
        ingredient("cinnamon", 1, "tsp"),
      ],
      steps: [
        "Sauté the onion in the olive oil until soft.",
        "Mill the sugar and cinnamon to a fine powder.",
      ],
    };
    const dry = await runCase(
      dryRecipe,
      [
        ai(0, dryRecipe.steps[0]!, "saute", { timeSec: 300, ingredientRefs: [0, 1] }),
        ai(1, dryRecipe.steps[1]!, "mill_grind", { timeSec: 10, ingredientRefs: [2, 3] }),
      ],
      "TM6"
    );
    assert.equal(dry.steps[0]!.cleaningNote, undefined);
    assert.equal(dry.steps[1]!.cleaningNote, "Rinse and dry the bowl thoroughly before this step");

    const soupRecipe: ConvertibleRecipe = {
      title: "Tomato soup",
      servings: 4,
      ingredients: [
        ingredient("onion"),
        ingredient("olive oil", 2, "tbsp"),
        ingredient("stock", 1, "l"),
      ],
      steps: [
        "Sauté the onion in the olive oil for 5 minutes.",
        "Add the stock and simmer for 20 minutes.",
      ],
    };
    const soup = await runCase(
      soupRecipe,
      [
        ai(0, soupRecipe.steps[0]!, "saute", { timeSec: 300, ingredientRefs: [0, 1] }),
        ai(1, soupRecipe.steps[1]!, "simmer", { timeSec: 1200, ingredientRefs: [2] }),
      ],
      "TM6"
    );
    assert.equal(soup.steps[1]!.cleaningNote, "No need to clean the bowl");

    const ovenRecipe: ConvertibleRecipe = {
      title: "Baked potatoes",
      servings: 4,
      ingredients: [ingredient("potatoes", 800, "g")],
      steps: ["Mix the potatoes in the bowl.", "Bake the potatoes in the oven for 40 minutes."],
    };
    const oven = await runCase(
      ovenRecipe,
      [
        ai(0, ovenRecipe.steps[0]!, "mix_combine", { timeSec: 20, ingredientRefs: [0] }),
        ai(1, ovenRecipe.steps[1]!, "manual_offmachine", { ingredientRefs: [0] }),
      ],
      "TM6"
    );
    assert.equal(oven.steps[1]!.cleaningNote, undefined);
  });

  it("clamps manual timers to TM31 3600 s and TM5/TM6/TM7 5940 s with a split-timer note", async () => {
    const twoHours = async (
      model: "TM31" | "TM5" | "TM6" | "TM7",
      timeSec: number,
      techniqueId = "simmer"
    ) => {
      const recipe: ConvertibleRecipe = {
        title: "Long simmer",
        servings: 4,
        ingredients: [ingredient("stock", 1, "l")],
        steps: [`Simmer the stock for ${timeSec / 3600} hours.`],
      };
      return runCase(
        recipe,
        [ai(0, recipe.steps[0]!, techniqueId, { timeSec, ingredientRefs: [0] })],
        model
      );
    };
    const tm31 = await twoHours("TM31", 7200);
    assert.equal(tm31.steps[0]!.timeSec, 3600);
    assert.equal(tm31.steps.length, 2);
    assert.equal(tm31.steps[1]!.timeSec, 3600);
    assert.match(tm31.steps[1]!.text ?? "", /Repeat for 60 min/);
    assert.deepEqual(
      tm31.steps.map((item) => item.stepIndex),
      [0, 1]
    );
    assert.equal(
      tm31.steps[0]!.flags.some(
        (flag) =>
          flag.code === "post_process_fix" &&
          /TM31 manual timer maxes out at 60 min/.test(flag.message)
      ),
      true
    );

    const tm5 = await twoHours("TM5", 10800);
    assert.equal(tm5.steps[0]!.timeSec, 5940);
    assert.equal(tm5.steps.length, 2);
    assert.equal(tm5.steps[1]!.timeSec, 10800 - 5940);
    assert.match(tm5.steps[1]!.text ?? "", /Repeat for 81 min/);

    for (const model of ["TM6", "TM7"] as const) {
      const slowCook = await twoHours(model, 10800);
      assert.equal(slowCook.steps[0]!.mode, "slow_cook");
      assert.equal(slowCook.steps[0]!.timeSec, 10800);
      assert.equal(
        slowCook.steps[0]!.flags.some(
          (flag) => flag.code === "post_process_fix" && /manual timer maxes out/.test(flag.message)
        ),
        false
      );
      const manualSimmer = await twoHours(model, 36000);
      const cap = model === "TM7" ? 5999 : 5940;
      assert.equal(manualSimmer.steps[0]!.timeSec, cap);
      assert.ok(manualSimmer.steps.length > 1);
      assert.match(manualSimmer.steps[1]!.text ?? "", /Repeat for/);
      assert.equal(
        manualSimmer.steps[0]!.flags.some(
          (flag) =>
            flag.code === "post_process_fix" &&
            (model === "TM7"
              ? /manual timer maxes out at 99:59/.test(flag.message)
              : /manual timer maxes out at 99 min/.test(flag.message))
        ),
        true
      );
    }
  });

  it("never moves grinding roasted nuts before the roasting step (S32)", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Nut butter",
      servings: 8,
      ingredients: [ingredient("almonds", 300, "g"), ingredient("cashews", 200, "g")],
      steps: [
        "Roast the almonds and cashews at 170°C for 12 minutes until fragrant.",
        "Grind the roasted nuts until smooth.",
      ],
    };
    const result = await runCase(
      recipe,
      [
        ai(0, recipe.steps[1]!, "mill_grind", {
          timeSec: 60,
          ingredientRefs: [0, 1],
          sourceStepIndexes: [1],
          reordered: true,
        }),
        ai(1, recipe.steps[0]!, "manual_offmachine", {
          ingredientRefs: [0, 1],
          sourceStepIndexes: [0],
        }),
      ],
      "TM7"
    );
    assert.match(
      result.steps[0]!.text ?? "",
      /^Roast .*almonds and .*cashews at 170°C for 12 minutes until fragrant\.$/
    );
    assert.match(result.steps[1]!.text ?? "", /^Grind the roasted nuts until smooth\.$/);
    assert.deepEqual(
      result.steps.map((step) => step.sourceStepIndexes),
      [[0], [1]]
    );
    assert.equal(result.steps[1]!.reordered, undefined);
    assert.equal(
      result.steps[1]!.flags.some(
        (flag) => flag.code === "post_process_fix" && /original order/.test(flag.message)
      ),
      true
    );
  });
});

describe("Thermomix duplicate converted steps keep split content (B24b)", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const b04Steps = [
    "Heat the stock and 1 cup of water in a medium saucepan over high heat until almost boiling. Remove from heat and cover to keep warm.",
    "Heat 1 tablespoon of the oil in a large saucepan over medium-high heat. Cook the onion, stirring, for 5 mins or until tender. Stir in the rice until well coated. Stir in the wine and cook for 1 min or until wine has evaporated. Add 1 ladleful of stock mixture and gently stir until stock is absorbed. Repeat with the remaining stock mixture until the rice is tender with just a slight bite.",
    "Meanwhile, heat the remaining oil in a large frying pan over medium-high heat. Cook the garlic, stirring, for 3-4 mins or until golden and crisp. Use a slotted spoon to transfer to a plate. In batches cook the mushrooms in the butter, stirring, for 5 mins or until golden and tender. Return one-quarter of the mushrooms to the pan. Add the garlic and parsley. Season and toss to combine. Reserve to garnish the risotto.",
    "Stir the plain mushrooms and parmesan into the risotto. Set aside, covered, for 2 mins to melt. Divide among plates and top with reserved garlic mushrooms. Season with pepper.",
  ];
  const risottoRecipe: ConvertibleRecipe = {
    title: "Mushroom risotto recipe",
    servings: 4,
    ingredients: [
      ingredient("salt-reduced vegetable stock", 1, "l"),
      ingredient("olive oil", 36, "ml"),
      ingredient("brown onion", 1),
      ingredient("garlic", 3, "clove"),
      ingredient("arborio rice", 300, "g"),
      ingredient("dry white wine", 125, "ml"),
      ingredient("portabella mushrooms", 500, "g"),
      ingredient("butter", 40, "g"),
      ingredient("parmesan", 159, "g"),
    ],
    steps: b04Steps,
  };
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    model: "TM31" | "TM5" | "TM6" | "TM7" = "TM7"
  ) {
    return convertRecipe({
      recipe: recipeInput,
      model,
      settings,
      apiKey: "key",
      fetchImpl: sequenceFetch([completion(JSON.stringify({ steps: aiSteps }))]).fetchImpl,
    });
  }

  it("merges split B04 sauté and rice/risotto content instead of dropping it", () => {
    const raw = {
      steps: [
        step({
          stepIndex: 0,
          text: "Heat 1 l salt-reduced vegetable stock in the bowl until almost boiling, then keep warm.",
          sourceStepIndexes: [0],
          techniqueId: "manual_offmachine",
        }),
        step({
          stepIndex: 1,
          text: "Heat 36 ml olive oil, add 1 finely chopped brown onion and 3 cloves garlic finely sliced, and sauté for 5 minutes until tender and aromatic.",
          sourceStepIndexes: [1],
          techniqueId: "saute",
          timeSec: 300,
        }),
        step({
          stepIndex: 2,
          text: "Add 300 g arborio rice and stir to coat. Add 125 ml dry white wine and cook for 1 minute until evaporated. Add 1 ladleful of warm stock and cook gently until absorbed. Repeat with the remaining stock until the rice is tender with a slight bite.",
          sourceStepIndexes: [1],
          techniqueId: "risotto",
          timeSec: 960,
        }),
        step({
          stepIndex: 3,
          text: "Meanwhile, heat the remaining oil in a large frying pan and cook the garlic, mushrooms and parsley until golden and tender; reserve to garnish.",
          sourceStepIndexes: [2],
          techniqueId: "manual_offmachine",
        }),
        step({
          stepIndex: 4,
          text: "Stir the plain mushrooms and 159 g parmesan into the risotto, cover and set aside for 2 minutes to melt.",
          sourceStepIndexes: [3],
          techniqueId: "mix_combine",
          timeSec: 20,
        }),
      ],
    };
    const output = validateAiOutput(raw, b04Steps.length, {
      fallbackText: (index) => b04Steps[index] ?? "",
    });
    assert.equal(output.steps.length, 4);
    const merged = output.steps[1]!;
    assert.match(merged.text, /sauté for 5 minutes/);
    assert.match(merged.text, /arborio rice/);
    assert.match(merged.text, /stock until the rice is tender/);
    assert.equal(merged.techniqueId, "risotto");
    assert.equal(merged.timeSec, 960);
    assert.deepEqual(merged.sourceStepIndexes, [1]);
    assert.equal(
      output.repairs?.some(
        (repair) =>
          /Merged/.test(repair.message) &&
          !/Dropped/.test(repair.message) &&
          repair.targetStepIndex === 1
      ),
      true
    );
    assert.equal(
      output.repairs?.some((repair) => /Dropped/.test(repair.message)),
      false
    );
  });

  it("gives merged B04 steps risotto 100 °C spoon speed even when drafted sauté, simmer or untagged", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Mushroom risotto recipe",
      servings: 4,
      ingredients: [
        ingredient("olive oil", 36, "ml"),
        ingredient("brown onion", 1),
        ingredient("arborio rice", 300, "g"),
        ingredient("vegetable stock", 1, "l"),
      ],
      steps: [b04Steps[1]!, "Stir the mushrooms into the risotto and serve."],
    };
    for (const draft of ["risotto", "saute", "simmer", null]) {
      for (const model of ["TM31", "TM5", "TM6", "TM7"] as const) {
        const result = await run(
          recipe,
          [
            step({
              stepIndex: 0,
              text: "Heat 36 ml olive oil, add 1 finely chopped brown onion and sauté for 5 minutes until tender.",
              sourceStepIndexes: [0],
              techniqueId: "saute",
              timeSec: 300,
            }),
            step({
              stepIndex: 1,
              text: "Add 300 g arborio rice, stir in 1 l warm stock and cook gently until absorbed and the rice is tender.",
              sourceStepIndexes: [0],
              techniqueId: draft,
              timeSec: 960,
            }),
            step({
              stepIndex: 2,
              text: "Stir the mushrooms into the risotto and serve.",
              sourceStepIndexes: [1],
              techniqueId: "manual_offmachine",
            }),
          ],
          model
        );
        assert.equal(result.steps.length, 2, `${draft} ${model}`);
        const merged = result.steps[0]!;
        assert.equal(merged.techniqueId, "risotto", `${draft} ${model}`);
        assert.equal(merged.timeSec, 960, `${draft} ${model}`);
        assert.equal(merged.temperature, 100, `${draft} ${model}`);
        assert.equal(merged.speed, "spoon", `${draft} ${model}`);
        assert.equal(merged.reverse, true, `${draft} ${model}`);
        assert.match(merged.text ?? "", /arborio rice/, `${draft} ${model}`);
        assert.match(merged.text ?? "", /onion/, `${draft} ${model}`);
        assert.equal(
          merged.flags?.some((flag) => /Merged/.test(flag.message)) ?? false,
          true,
          `${draft} ${model} merged flag`
        );
        assert.equal(
          merged.flags?.some((flag) => /Dropped/.test(flag.message)) ?? false,
          false,
          `${draft} ${model} no drop flag`
        );
      }
    }
    const guardOnly = await run(recipe, [
      step({
        stepIndex: 0,
        text: "Heat 36 ml olive oil, add 1 finely chopped brown onion and sauté for 5 minutes until tender.",
        sourceStepIndexes: [0],
        techniqueId: "saute",
        timeSec: 300,
      }),
      step({
        stepIndex: 1,
        text: "Add 125 ml dry white wine and cook for 1 minute until evaporated.",
        sourceStepIndexes: [0],
        techniqueId: "saute",
        timeSec: 60,
      }),
      step({
        stepIndex: 2,
        text: "Stir the mushrooms into the risotto and serve.",
        sourceStepIndexes: [1],
        techniqueId: "manual_offmachine",
      }),
    ]);
    assert.equal(guardOnly.steps.length, 2);
    assert.equal(guardOnly.steps[0]!.techniqueId, "risotto");
    assert.equal(guardOnly.steps[0]!.timeSec, 960);
    assert.equal(guardOnly.steps[0]!.temperature, 100);
    assert.equal(guardOnly.steps[0]!.speed, "spoon");
    assert.match(guardOnly.steps[0]!.text ?? "", /white wine/);
    assert.equal(
      guardOnly.steps[0]!.flags?.some((flag) =>
        /Cook the risotto rice in stock/.test(flag.message)
      ) ?? false,
      true
    );
  });

  it("keeps a separate pan-fry step and still runs the risotto guard when a merged step maps pan-fry source text", async () => {
    const result = await run(risottoRecipe, [
      step({
        stepIndex: 0,
        text: "Heat 1 l salt-reduced vegetable stock in the bowl until almost boiling, then keep warm.",
        sourceStepIndexes: [0],
        techniqueId: "manual_offmachine",
      }),
      step({
        stepIndex: 1,
        text: "Heat 36 ml olive oil, add 1 finely chopped brown onion and 3 cloves garlic finely sliced, and sauté for 5 minutes until tender and aromatic.",
        sourceStepIndexes: [1, 2],
        techniqueId: "saute",
        timeSec: 240,
      }),
      step({
        stepIndex: 2,
        text: "Add 300 g arborio rice and stir to coat. Add 125 ml dry white wine and cook for 1 minute until evaporated. Add 1 ladleful of warm stock and cook gently until absorbed. Repeat with the remaining stock until the rice is tender with a slight bite.",
        sourceStepIndexes: [1],
        techniqueId: "risotto",
        timeSec: 960,
      }),
      step({
        stepIndex: 3,
        text: "Meanwhile, heat the remaining oil in a large frying pan and cook the garlic, mushrooms and parsley until golden and tender; reserve to garnish.",
        sourceStepIndexes: [2],
        techniqueId: "manual_offmachine",
      }),
      step({
        stepIndex: 4,
        text: "Stir the plain mushrooms and 159 g parmesan into the risotto, cover and set aside for 2 minutes to melt.",
        sourceStepIndexes: [3],
        techniqueId: "mix_combine",
        timeSec: 20,
      }),
    ]);
    assert.equal(result.steps.length, 4);
    assert.equal(result.steps[1]!.techniqueId, "risotto");
    assert.equal(result.steps[1]!.temperature, 100);
    assert.equal(result.steps[1]!.speed, "spoon");
    assert.match(result.steps[1]!.text ?? "", /arborio rice/);
    assert.equal(result.steps[2]!.techniqueId, "manual_offmachine");
    assert.match(result.steps[2]!.text ?? "", /frying pan/);
    assert.equal(
      result.steps[1]!.flags?.some((flag) => /Merged/.test(flag.message)) ?? false,
      true
    );
    assert.equal(result.steps[2]!.flags?.some((flag) => /Kept/.test(flag.message)) ?? false, true);
    assert.equal(
      result.flags.some((flag) => /Dropped/.test(flag.message)),
      false
    );
  });

  it("keeps B03 sour cream split content as its own step when the phases differ, and merges when both simmer", async () => {
    const stroganoff: ConvertibleRecipe = {
      title: "Beef Stroganoff",
      servings: 4,
      ingredients: [
        ingredient("beef broth", 500, "ml"),
        ingredient("sour cream", 167, "ml"),
        ingredient("Dijon mustard", 20, "ml"),
      ],
      steps: [
        "Add the broth while stirring. Stir in the sour cream and mustard, then bring to a simmer and cook for 3 to 5 minutes until thickened.",
        "Serve over pasta or egg noodles.",
      ],
    };
    const kept = await run(stroganoff, [
      step({
        stepIndex: 0,
        text: "Add 250 ml beef broth while stirring, then add the remaining 250 ml broth.",
        sourceStepIndexes: [0],
        techniqueId: "mix_combine",
        timeSec: 20,
      }),
      step({
        stepIndex: 1,
        text: "Stir in 167 ml sour cream and 20 ml Dijon mustard. Bring to a simmer and cook for 3 to 5 minutes until thickened.",
        sourceStepIndexes: [0],
        techniqueId: "simmer",
        timeSec: 300,
      }),
      step({
        stepIndex: 2,
        text: "Serve over pasta or egg noodles.",
        sourceStepIndexes: [1],
        techniqueId: "manual_offmachine",
      }),
    ]);
    assert.equal(kept.steps.length, 3);
    assert.equal(kept.steps[0]!.techniqueId, "mix_combine");
    assert.equal(kept.steps[1]!.techniqueId, "simmer");
    assert.equal(kept.steps[1]!.timeSec, 300);
    assert.match(kept.steps[1]!.text ?? "", /sour cream/);
    assert.match(kept.steps[1]!.text ?? "", /mustard/);
    assert.deepEqual(kept.steps[1]!.sourceStepIndexes, [0]);
    assert.equal(kept.steps[1]!.flags?.some((flag) => /Kept/.test(flag.message)) ?? false, true);
    assert.equal(
      kept.flags.some((flag) => /Dropped/.test(flag.message)),
      false
    );

    const merged = await run(stroganoff, [
      step({
        stepIndex: 0,
        text: "Add 500 ml beef broth and bring to a simmer for 5 minutes.",
        sourceStepIndexes: [0],
        techniqueId: "simmer",
        timeSec: 300,
      }),
      step({
        stepIndex: 1,
        text: "Stir in 167 ml sour cream and 20 ml Dijon mustard and cook for 3 minutes.",
        sourceStepIndexes: [0],
        techniqueId: "simmer",
        timeSec: 180,
      }),
      step({
        stepIndex: 2,
        text: "Serve over pasta or egg noodles.",
        sourceStepIndexes: [1],
        techniqueId: "manual_offmachine",
      }),
    ]);
    assert.equal(merged.steps.length, 2);
    assert.equal(merged.steps[0]!.techniqueId, "simmer");
    assert.equal(merged.steps[0]!.timeSec, 300);
    assert.match(merged.steps[0]!.text ?? "", /beef broth/);
    assert.match(merged.steps[0]!.text ?? "", /sour cream/);
    assert.equal(
      merged.steps[0]!.flags?.some((flag) => /Merged/.test(flag.message)) ?? false,
      true
    );
    assert.equal(
      merged.flags.some((flag) => /Dropped/.test(flag.message)),
      false
    );
  });

  it("merges S01 green beans into the simmer step and keeps the longer 12 minute time", async () => {
    const s01: ConvertibleRecipe = {
      title: "Thai Green Chicken Curry",
      servings: 4,
      ingredients: [
        ingredient("coconut milk", 400, "ml"),
        ingredient("green curry paste", 40, "g"),
        ingredient("chicken thigh", 500, "g"),
        ingredient("fish sauce", 20, "ml"),
        ingredient("palm sugar", 17, "g"),
        ingredient("green beans", 150, "g"),
      ],
      steps: [
        "Heat 2 tablespoons of thick coconut cream in a wok over medium heat until oil separates.",
        "Add green curry paste and fry for 2 minutes until fragrant.",
        "Add chicken slices and stir-fry for 3 minutes until sealed.",
        "Pour in remaining coconut milk, fish sauce, palm sugar and kaffir lime leaves. Bring to a simmer.",
        "Simmer gently for 12 minutes, add green beans for the last 4 minutes until tender.",
        "Serve hot with steamed jasmine rice.",
      ],
    };
    const result = await run(s01, [
      step({
        stepIndex: 0,
        text: "Add 40 ml green curry paste and 40 ml thick coconut cream and sauté for 2 minutes until fragrant.",
        sourceStepIndexes: [0, 1],
        techniqueId: "saute",
        timeSec: 120,
      }),
      step({
        stepIndex: 1,
        text: "Add 500 g sliced chicken thigh and sauté for 3 minutes until sealed.",
        sourceStepIndexes: [2],
        techniqueId: "saute",
        timeSec: 180,
      }),
      step({
        stepIndex: 2,
        text: "Pour in remaining 360 ml coconut milk, 20 ml fish sauce, 17 g palm sugar and 4 kaffir lime leaves, bring to a simmer and cook gently for 12 minutes.",
        sourceStepIndexes: [3, 4],
        techniqueId: "simmer",
        timeSec: 720,
      }),
      step({
        stepIndex: 3,
        text: "Add the green beans for the last 4 minutes until tender.",
        sourceStepIndexes: [4],
        techniqueId: "simmer",
        timeSec: 240,
      }),
      step({
        stepIndex: 4,
        text: "Serve hot with steamed jasmine rice.",
        sourceStepIndexes: [5],
        techniqueId: "manual_offmachine",
      }),
    ]);
    assert.equal(result.steps.length, 4);
    const simmer = result.steps[2]!;
    assert.equal(simmer.techniqueId, "simmer");
    assert.equal(simmer.timeSec, 720);
    assert.equal(simmer.temperature, 100);
    assert.equal(simmer.speed, "1");
    assert.equal(simmer.reverse, true);
    assert.match(simmer.text ?? "", /coconut milk/);
    assert.match(simmer.text ?? "", /green beans/);
    assert.equal(simmer.flags?.some((flag) => /Merged/.test(flag.message)) ?? false, true);
    assert.equal(
      result.flags.some((flag) => /Dropped/.test(flag.message)),
      false
    );
  });

  it("still drops genuine duplicate non-reordered steps and reports the drop", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Lemon rice",
      servings: 4,
      ingredients: [ingredient("rice", 200, "g"), ingredient("stock", 500, "ml")],
      steps: ["Simmer 200 g rice in 500 ml stock for 12 minutes.", "Serve hot."],
    };
    const result = await run(recipe, [
      step({
        stepIndex: 0,
        text: "Simmer 200 g rice in 500 ml stock for 12 minutes.",
        sourceStepIndexes: [0],
        techniqueId: "simmer",
        timeSec: 720,
      }),
      step({
        stepIndex: 1,
        text: "Simmer the 200 g rice in the 500 ml stock for 12 minutes.",
        sourceStepIndexes: [0],
        techniqueId: "simmer",
        timeSec: 720,
      }),
      step({
        stepIndex: 2,
        text: "Serve hot.",
        sourceStepIndexes: [1],
        techniqueId: "manual_offmachine",
      }),
    ]);
    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[0]!.techniqueId, "simmer");
    assert.equal(result.steps[0]!.timeSec, 720);
    assert.equal(result.steps[0]!.text, "Simmer 200 g rice in 500 ml stock for 12 minutes.");
    assert.equal(
      result.steps[0]!.flags?.some((flag) =>
        /Dropped a duplicate converted step/.test(flag.message)
      ) ?? false,
      true
    );
    assert.equal(
      result.flags.some((flag) => /Merged|Kept/.test(flag.message)),
      false
    );
    assert.equal(
      result.steps[1]!.flags?.some((flag) => /Dropped/.test(flag.message)) ?? false,
      false
    );
  });
});

describe("TM7 timer and mode temperatures", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const recipe: ConvertibleRecipe = {
    title: "Long simmer",
    servings: 2,
    ingredients: [ingredient("stock", 1, "L")],
    steps: ["Simmer."],
  };
  it("allows a TM7 manual step of 99 min 59 sec and splits anything longer into consecutive steps", () => {
    const ok = applyPostValidationAutoFixes(
      "TM7",
      recipe,
      [
        {
          stepIndex: 0,
          techniqueId: "saute",
          text: "Cook.",
          timeSec: 5999,
          temperature: 100,
          speed: "1",
          flags: [],
        },
      ],
      buildTechniqueLibrary()
    );
    assert.equal(ok.length, 1);
    assert.equal(ok[0]!.timeSec, 5999);

    const split = applyPostValidationAutoFixes(
      "TM7",
      recipe,
      [
        {
          stepIndex: 0,
          techniqueId: "saute",
          text: "Cook.",
          timeSec: 5999 + 120,
          temperature: 100,
          speed: "1",
          flags: [],
        },
      ],
      buildTechniqueLibrary()
    );
    assert.equal(split.length, 2);
    assert.equal(split[0]!.timeSec, 5999);
    assert.equal(split[1]!.timeSec, 120);
    assert.match(split[1]!.text ?? "", /Repeat for 2 min/);
    assert.deepEqual(
      split.map((step) => step.stepIndex),
      [0, 1]
    );
  });

  it("snaps Slow Cook and Fermentation temperatures to the allowed TM7 values", () => {
    const slow = applyPostValidationAutoFixes(
      "TM7",
      recipe,
      [
        {
          stepIndex: 0,
          techniqueId: "slow_cook",
          mode: "slow_cook",
          text: "Slow cook.",
          timeSec: 7200,
          temperature: 96,
          flags: [],
        },
      ],
      buildTechniqueLibrary()
    );
    assert.equal(slow[0]!.temperature, 95);
    const hot = applyPostValidationAutoFixes(
      "TM7",
      recipe,
      [
        {
          stepIndex: 0,
          techniqueId: "slow_cook",
          mode: "slow_cook",
          text: "Slow cook.",
          timeSec: 7200,
          temperature: 100,
          flags: [],
        },
      ],
      buildTechniqueLibrary()
    );
    assert.equal(hot[0]!.temperature, 98);
    const ferment = applyPostValidationAutoFixes(
      "TM7",
      recipe,
      [
        {
          stepIndex: 0,
          techniqueId: "ferment",
          mode: "fermentation",
          text: "Prove the dough.",
          timeSec: 3600,
          temperature: 42,
          flags: [],
        },
      ],
      buildTechniqueLibrary()
    );
    assert.equal(ferment[0]!.temperature, 40);
    const fermentHigh = applyPostValidationAutoFixes(
      "TM7",
      recipe,
      [
        {
          stepIndex: 0,
          techniqueId: "ferment",
          mode: "fermentation",
          text: "Prove the dough.",
          timeSec: 3600,
          temperature: 80,
          flags: [],
        },
      ],
      buildTechniqueLibrary()
    );
    assert.equal(fermentHigh[0]!.temperature, 70);
  });
});

describe("Thermomix duplicate ingredient adds and chops (dup-adds)", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: {
      timeSec?: number | null;
      note?: string;
      ingredientRefs?: number[];
      sourceStepIndexes?: number[];
      reordered?: boolean;
      subSteps?: Array<{
        techniqueId: string;
        text: string;
        timeSec?: number | null;
        note?: string;
      }>;
    } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: options.ingredientRefs ?? [],
    note: options.note ?? "",
    ...(options.subSteps
      ? {
          subSteps: options.subSteps.map((sub) => ({
            techniqueId: sub.techniqueId,
            text: sub.text,
            timeSec: sub.timeSec ?? null,
            note: sub.note ?? "",
          })),
        }
      : {}),
    ...(options.sourceStepIndexes !== undefined
      ? { sourceStepIndexes: options.sourceStepIndexes }
      : {}),
    ...(options.reordered !== undefined ? { reordered: options.reordered } : {}),
  });
  async function run(
    recipeInput: ConvertibleRecipe,
    aiSteps: AiStepOutput[],
    options: { reviewer?: boolean } = {}
  ) {
    const responses = [completion(JSON.stringify({ steps: aiSteps }))];
    if (options.reviewer) {
      responses.push(completion(JSON.stringify({ corrections: [] })));
    }
    return convertRecipe({
      recipe: recipeInput,
      model: "TM6",
      settings: options.reviewer
        ? {
            ...DEFAULT_THERMOMIX_SETTINGS,
            reviewer: {
              enabled: true,
              provider: "openai",
              model: "gpt-4.1-mini",
              baseUrl: "",
            },
          }
        : { ...DEFAULT_THERMOMIX_SETTINGS },
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
  }
  const tomatoSoupRecipe: ConvertibleRecipe = {
    title: "Tomato Soup",
    servings: 4,
    ingredients: [
      ingredient("garlic", 50, "g"),
      ingredient("onions", 300, "g"),
      ingredient("oil", 1, "tbsp"),
    ],
    steps: [
      "Prepare the vegetables. Peel and finely chop the garlic, and dice the onions.",
      "Soften the onion and garlic. Heat the oil, add the onions and cook until soft, then add the garlic and cook briefly without browning.",
    ],
  };

  it("drops the duplicate onion chop from the garlic prep step (Dana's Tomato Soup bug)", async () => {
    const result = await run(tomatoSoupRecipe, [
      ai(
        0,
        "Place 50 g peeled garlic in the mixing bowl and chop 10 sec/speed 7, then set aside. Chop the onions 5 sec/speed 7.",
        "chop_coarse",
        {
          ingredientRefs: [0, 1],
          sourceStepIndexes: [0],
          reordered: true,
        }
      ),
      ai(
        1,
        "Place 300 g peeled onions in the mixing bowl and chop 5 sec/speed 1. Add 15–30 ml oil and sauté 8 min/120 °C/reverse/speed 1 until soft and translucent. Add the reserved chopped garlic and cook 1 min/120 °C/reverse/speed 1 without browning.",
        "saute",
        {
          ingredientRefs: [1, 2, 0],
          sourceStepIndexes: [1],
          subSteps: [
            {
              techniqueId: "chop_coarse",
              text: "Chop 300 g onions 5 sec/speed 1.",
            },
          ],
        }
      ),
    ]);
    assert.equal(result.steps.length, 2);
    const prep = result.steps[0]!;
    const onionStep = result.steps[1]!;
    assert.match(prep.text ?? "", /Place 50 g peeled garlic .* then set aside\.?$/i);
    assert.doesNotMatch(prep.text ?? "", /onion/i);
    assert.match(
      onionStep.text ?? "",
      /Place 300 g peeled onions in the mixing bowl and chop 5 sec/i
    );
    assert.match(onionStep.text ?? "", /Add the reserved chopped garlic/);
    assert.equal((onionStep.text ?? "").match(/\bchop\b/gi)?.length ?? 0, 1);
    assert.equal(
      onionStep.subSteps?.some(
        (sub) =>
          sub.techniqueId === "chop_coarse" &&
          /Chop 300 g onions 5 sec\/speed 5/i.test(sub.text ?? "")
      ),
      true
    );
    assert.equal(
      [...(prep.flags ?? []), ...(onionStep.flags ?? [])].some(
        (flag) => flag.code === "reviewer_check"
      ),
      false
    );
    assert.equal(
      prep.flags?.some(
        (flag) =>
          flag.code === "post_process_fix" && /duplicate chop of “onions”/i.test(flag.message)
      ),
      true
    );
  });

  it("keeps a genuine set-aside garlic re-add as reserved", async () => {
    const result = await run(tomatoSoupRecipe, [
      ai(
        0,
        "Place 50 g peeled garlic in the mixing bowl and chop 3 sec/speed 7, then set aside.",
        "chop_fine",
        { ingredientRefs: [0], sourceStepIndexes: [0], reordered: true }
      ),
      ai(
        1,
        "Place 300 g peeled onions in the mixing bowl and chop 5 sec/speed 5. Add 15–30 ml oil and sauté 8 min/120 °C/reverse/speed 1 until soft and translucent. Add the reserved chopped garlic and cook 1 min/120 °C/reverse/speed 1 without browning.",
        "saute",
        {
          ingredientRefs: [1, 2, 0],
          sourceStepIndexes: [1],
          subSteps: [{ techniqueId: "chop_coarse", text: "Chop 300 g onions 5 sec/speed 5." }],
        }
      ),
    ]);
    assert.equal(result.steps.length, 2);
    assert.match(result.steps[0]!.text ?? "", /set aside/i);
    assert.match(result.steps[1]!.text ?? "", /Add the reserved chopped garlic/);
    assert.equal(
      result.flags.some(
        (flag) =>
          flag.code === "reviewer_check" ||
          /duplicate (?:chop|addition)|missing placement/i.test(flag.message)
      ),
      false
    );
  });

  it("keeps legitimate batch adding with half and remaining", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Spinach pan",
      servings: 2,
      ingredients: [ingredient("spinach", 200, "g"), ingredient("oil", 1, "tbsp")],
      steps: [
        "Add half the spinach and sauté for 2 minutes.",
        "Add the remaining spinach and sauté for 2 minutes.",
      ],
    };
    const result = await run(recipe, [
      ai(0, "Add 100 g spinach and sauté for 2 min/120 °C/reverse/speed 1.", "saute", {
        timeSec: 120,
        ingredientRefs: [0],
        sourceStepIndexes: [0],
      }),
      ai(
        1,
        "Add the remaining 100 g spinach and sauté for 2 min/120 °C/reverse/speed 1.",
        "saute",
        {
          timeSec: 120,
          ingredientRefs: [0],
          sourceStepIndexes: [1],
        }
      ),
    ]);
    assert.equal(result.steps.length, 2);
    assert.match(result.steps[0]!.text ?? "", /spinach/i);
    assert.match(result.steps[1]!.text ?? "", /remaining 100 g spinach/i);
    assert.equal(
      result.flags.some(
        (flag) =>
          flag.code === "reviewer_check" ||
          /duplicate (?:chop|addition)|missing placement/i.test(flag.message)
      ),
      false
    );
  });

  it("removes a duplicate explicit addition and keeps the following stir", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Wilted spinach",
      servings: 2,
      ingredients: [ingredient("spinach", 200, "g")],
      steps: ["Place the spinach in the bowl.", "Stir the spinach."],
    };
    const result = await run(recipe, [
      ai(0, "Place 100 g spinach in the mixing bowl.", "mix_combine", {
        ingredientRefs: [0],
        sourceStepIndexes: [0],
      }),
      ai(1, "Add 100 g spinach and stir for 20 sec/speed 3.", "mix_combine", {
        ingredientRefs: [0],
        sourceStepIndexes: [1],
      }),
    ]);
    assert.match(result.steps[0]!.text ?? "", /Place 100 g spinach/);
    assert.doesNotMatch(result.steps[1]!.text ?? "", /Add 100 g spinach/i);
    assert.match(result.steps[1]!.text ?? "", /Stir for 20 sec\/speed 3/i);
    assert.equal(
      result.steps[1]!.flags?.some(
        (flag) =>
          flag.code === "post_process_fix" && /duplicate addition of “spinach”/i.test(flag.message)
      ),
      true
    );
  });

  it("adds the missing placement when an onion is sautéed without being added", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Onion base",
      servings: 2,
      ingredients: [ingredient("onions", 300, "g"), ingredient("oil", 1, "tbsp")],
      steps: ["Add the oil and sauté the onions for 5 minutes."],
    };
    const result = await run(recipe, [
      ai(
        0,
        "Add 15–30 ml oil to the mixing bowl and sauté 300 g onions for 5 min/120 °C/reverse/speed 1.",
        "saute",
        {
          timeSec: 300,
          ingredientRefs: [1, 0],
          sourceStepIndexes: [0],
        }
      ),
    ]);
    assert.match(
      result.steps[0]!.text ?? "",
      /Place 300 g onions in the mixing bowl, then add 15–30 ml oil .*sauté 300 g onions/i
    );
    assert.equal(
      result.steps[0]!.flags?.some(
        (flag) =>
          flag.code === "post_process_fix" && /missing placement for “onions”/i.test(flag.message)
      ),
      true
    );
  });

  it("does not add duplicate placements for salt and pepper already in the pesto list", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Pesto",
      servings: 4,
      ingredients: [
        ingredient("pine nuts", 23, "g"),
        ingredient("basil leaves", 60, "g"),
        ingredient("parmesan", 50, "g"),
        ingredient("cooking/kosher salt", 1.8, "g"),
        ingredient("black pepper", 0.6, "g"),
        ingredient("garlic", 1, ""),
        ingredient("extra virgin olive oil", 140, "ml"),
      ],
      steps: [
        "Toast the pine nuts until light brown, then let cool slightly.",
        "Place the pine nuts, basil, parmesan, salt, pepper and garlic in the bowl and chop finely.",
        "With the motor running, slowly pour in the olive oil and emulsify until smooth.",
      ],
    };
    const chopText =
      "Place 23 g toasted pine nuts, 60 g fresh basil leaves, 50 g finely grated parmesan, 1.8 g cooking/kosher salt, 0.6 g black pepper and 1 small garlic clove in the bowl and chop finely.";
    const result = await run(recipe, [
      ai(0, "Toast 23 g pine nuts in a dry pan until light brown, then let cool slightly.", null, {
        ingredientRefs: [0],
        sourceStepIndexes: [0],
      }),
      ai(1, chopText, "chop_fine", {
        timeSec: 10,
        ingredientRefs: [0, 1, 2, 3, 4, 5],
        sourceStepIndexes: [1],
      }),
      ai(
        2,
        "With the motor running, slowly pour in 140 ml extra virgin olive oil and emulsify until smooth.",
        "emulsify",
        {
          timeSec: 60,
          ingredientRefs: [6],
          sourceStepIndexes: [2],
        }
      ),
    ]);
    const chop = result.steps.find((step) => /chop finely/i.test(step.text ?? ""))!;
    assert.equal(
      (chop.text ?? "").match(/\bplace\b/gi)?.length,
      1,
      "keeps the single original placement for the whole ingredient list"
    );
    assert.match(chop.text ?? "", /^Place 23 g toasted pine nuts/);
    assert.doesNotMatch(chop.text ?? "", /place the kosher salt|place the black pepper/i);
    assert.equal(
      result.flags.some(
        (flag) =>
          flag.code === "reviewer_check" ||
          /missing placement|duplicate (?:chop|addition)/i.test(flag.message)
      ),
      false
    );
  });
});

describe("Thermomix duration text sync (dup-regress)", () => {
  it("writes the aligned duration once after a review pass rewrites the same step", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 10,
      ingredients: [{ quantity: 500, unit: "g", name: "beef mince" }],
      steps: [
        "Simmer gently with the lid on for 1.5 - 2 hours, stirring occasionally, then remove the lid and simmer for 30 minutes.",
      ],
    };
    const original =
      "Simmer gently with the lid on for 1.5 - 2 hours, stirring occasionally, then remove the lid and simmer for 30 minutes to thicken the sauce.";
    const responses = [
      completion(
        JSON.stringify({
          steps: [
            {
              stepIndex: 0,
              text: original,
              techniqueId: "simmer",
              timeSec: 5400,
              temperature: 100,
              speed: "1",
              reverse: true,
              ingredientRefs: [0],
              sourceStepIndexes: [0],
              note: "",
            },
          ],
        })
      ),
      completion(JSON.stringify({ corrections: [] })),
    ];
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: {
        ...DEFAULT_THERMOMIX_SETTINGS,
        reviewer: { enabled: true, provider: "openai", model: "gpt-4.1-mini", baseUrl: "" },
      },
      apiKey: "key",
      fetchImpl: sequenceFetch(responses).fetchImpl,
    });
    const text = result.steps[0]!.text ?? "";
    assert.match(text, /for 2 h, stirring occasionally/);
    assert.match(text, /simmer for 30 minutes to thicken the sauce/);
    assert.doesNotMatch(text, /2 h 2 h|2 h.*simmer for 2 h/);
    assert.equal((text.match(/\b2 h\b/g) ?? []).length, 1);
  });
});

interface BatteryFixture {
  recipe: ConvertibleRecipe;
  aiSteps: AiStepOutput[];
}

const batteryFixtures = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dup-regress2.fixtures.json"), "utf8")
) as Record<string, BatteryFixture>;
const dupRegress3Fixtures = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dup-regress3.fixtures.json"), "utf8")
) as Record<string, BatteryFixture>;
const dupRegress4Fixtures = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dup-regress4.fixtures.json"), "utf8")
) as Record<string, { recipe: ConvertibleRecipe; steps: ThermomixStepSetting[] }>;

function savedStepToAi(saved: ThermomixStepSetting): AiStepOutput {
  return {
    stepIndex: saved.stepIndex,
    text: saved.text ?? "",
    techniqueId: saved.techniqueId ?? null,
    timeSec: typeof saved.timeSec === "number" ? saved.timeSec : null,
    ingredientRefs: saved.ingredientRefs ?? [],
    note: saved.note ?? "",
    ...(saved.varomaSuggestion ? { varomaSuggestion: saved.varomaSuggestion } : {}),
    ...(saved.cleaningNote ? { cleaningNote: saved.cleaningNote } : {}),
    ...(saved.subSteps?.length
      ? {
          subSteps: saved.subSteps.map((sub) => ({
            techniqueId: sub.techniqueId,
            text: sub.text ?? "",
            timeSec: typeof sub.timeSec === "number" ? sub.timeSec : null,
            note: sub.note ?? "",
          })),
        }
      : {}),
    ...(saved.sourceStepIndexes ? { sourceStepIndexes: saved.sourceStepIndexes } : {}),
    ...(saved.reordered ? { reordered: true } : {}),
  };
}

async function runBatteryFixture(name: string) {
  const fixture = batteryFixtures[name]!;
  return convertRecipe({
    recipe: fixture.recipe,
    model: "TM7",
    settings: { ...DEFAULT_THERMOMIX_SETTINGS },
    apiKey: "key",
    fetchImpl: sequenceFetch([completion(JSON.stringify({ steps: fixture.aiSteps }))]).fetchImpl,
  });
}

async function runDupRegress3Fixture(name: string, options: { reviewer?: boolean } = {}) {
  const fixture = dupRegress3Fixtures[name]!;
  const responses = [completion(JSON.stringify({ steps: fixture.aiSteps }))];
  if (options.reviewer) responses.push(completion(JSON.stringify({ corrections: [] })));
  return convertRecipe({
    recipe: fixture.recipe,
    model: "TM7",
    settings: options.reviewer
      ? {
          ...DEFAULT_THERMOMIX_SETTINGS,
          reviewer: { enabled: true, provider: "openai", model: "gpt-4.1-mini", baseUrl: "" },
        }
      : { ...DEFAULT_THERMOMIX_SETTINGS },
    apiKey: "key",
    fetchImpl: sequenceFetch(responses).fetchImpl,
  });
}

describe("Thermomix battery regressions (dup-regress2)", () => {
  it("keeps the blend sub-step with the continued soup simmer (battery22/B26)", async () => {
    const fixture = batteryFixtures["battery22-B26"]!;
    const result = await runBatteryFixture("battery22-B26");
    const blendStep = result.steps.find((step) =>
      (step.subSteps ?? []).some(
        (sub) => sub.techniqueId === "blend_smooth" || sub.techniqueId === "puree"
      )
    );
    assert.ok(blendStep, "blend sub-step is kept");
    const sources = thermomixSourceStepIndexes(blendStep);
    assert.ok(sources.includes(6), "blend step covers recipe step 7");
    assert.ok(sources.includes(7), "blend step covers the continued simmer step 8");
    assert.equal(blendStep.timeSec, 420);
    assert.match(blendStep.text ?? "", /remaining chopped broccoli florets/i);
    let blendLost = 0;
    fixture.recipe.steps.forEach((source, index) => {
      if (!/\b(?:blend|blitz|pur[eé]e|process until smooth|until smooth)\b/i.test(source)) {
        return;
      }
      const mapped = result.steps.filter((step) =>
        thermomixSourceStepIndexes(step).includes(index)
      );
      const kept =
        mapped.some((step) => /blend|pur[eé]e|puree/i.test(`${step.techniqueId} ${step.text}`)) ||
        mapped.some((step) =>
          (step.subSteps ?? []).some((sub) =>
            /blend|pur[eé]e|puree/i.test(`${sub.techniqueId} ${sub.text}`)
          )
        );
      if (!kept) blendLost += 1;
    });
    assert.equal(blendLost, 0);
  });

  it("keeps oven baking times out of the mix step time check (battery23/B22)", async () => {
    const result = await runBatteryFixture("battery23-B22");
    const issues = detectNonThermomixText(
      batteryFixtures["battery23-B22"]!.recipe,
      "TM7",
      result.steps
    );
    assert.equal(
      issues.some((issue) =>
        ["time_mismatch", "temperature_mismatch", "speed_mismatch", "hot_blend_wording"].includes(
          issue.code
        )
      ),
      false
    );
    const mix = result.steps.find((step) => step.techniqueId === "mix_combine")!;
    assert.equal(mix.timeSec, 20);
    assert.match(mix.text ?? "", /bake for 25-30 minutes/i);
    assert.match(mix.text ?? "", /cool in the tins for 10 minutes/i);
  });

  it("keeps baking-pan wording on a bowl step and keeps it on off-machine steps (battery24/B15)", async () => {
    const result = await runBatteryFixture("battery24-B15");
    const issues = detectNonThermomixText(
      batteryFixtures["battery24-B15"]!.recipe,
      "TM7",
      result.steps
    );
    assert.equal(
      issues.some((issue) => issue.code === "equipment_wording" || issue.code === "batch_blending"),
      false
    );
    const bowlStep = result.steps.find((step) => step.techniqueId === "melt_butter")!;
    assert.match(bowlStep.text ?? "", /press into a pan/i);
    assert.doesNotMatch(bowlStep.text ?? "", /press into the bowl/i);
    assert.match(
      result.steps.find((step) => /tilting the pan/i.test(step.text ?? ""))?.text ?? "",
      /tilting the pan/i
    );
    assert.match(
      result.steps.find((step) => /shake pan/i.test(step.text ?? ""))?.text ?? "",
      /shake pan/i
    );
    assert.match(
      result.steps.find((step) => /bake the base/i.test(step.text ?? ""))?.text ?? "",
      /bake the base/i
    );
  });

  it("aligns per-batch wording with the batch time setting (stress-set/S02)", async () => {
    const result = await runBatteryFixture("stress-set-S02");
    const issues = detectNonThermomixText(
      batteryFixtures["stress-set-S02"]!.recipe,
      "TM7",
      result.steps
    );
    assert.equal(
      issues.some((issue) =>
        ["time_mismatch", "temperature_mismatch", "speed_mismatch", "hot_blend_wording"].includes(
          issue.code
        )
      ),
      false
    );
    const sear = result.steps.find((step) => step.techniqueId === "browning_mode")!;
    assert.equal(sear.timeSec, 300);
    assert.match(sear.text ?? "", /5 min per batch/i);
    assert.doesNotMatch(sear.text ?? "", /1 minute per batch/i);
  });
});

describe("Thermomix battery regressions (dup-regress3)", () => {
  it("keeps press-into-pan wording from the real battery4 Caramel Slice output (battery24/B15)", async () => {
    const fixture = dupRegress3Fixtures["battery4-B15"]!;
    const result = await runDupRegress3Fixture("battery4-B15");
    const baseStep = result.steps.find((step) => step.techniqueId === "melt_butter")!;
    assert.match(baseStep.text ?? "", /press into a pan/i);
    assert.doesNotMatch(baseStep.text ?? "", /press into the bowl/i);
    assert.equal(
      detectNonThermomixText(fixture.recipe, "TM7", result.steps).some(
        (issue) => issue.code === "equipment_wording" || issue.code === "batch_blending"
      ),
      false
    );

    const linedSteps = fixture.aiSteps.map((aiStep) =>
      aiStep.stepIndex === 2
        ? { ...aiStep, text: "Mix together the base ingredients and press into the lined pan." }
        : aiStep
    );
    const lined = await convertRecipe({
      recipe: fixture.recipe,
      model: "TM7",
      settings: { ...DEFAULT_THERMOMIX_SETTINGS },
      apiKey: "key",
      fetchImpl: sequenceFetch([completion(JSON.stringify({ steps: linedSteps }))]).fetchImpl,
    });
    const linedStep = lined.steps.find((step) => step.techniqueId === "melt_butter")!;
    assert.match(linedStep.text ?? "", /press into the lined pan/i);

    const vesselRecipe: ConvertibleRecipe = {
      title: "Simple saute",
      servings: 2,
      ingredients: [
        { quantity: 1, unit: "tbsp", name: "olive oil" },
        { quantity: 1, unit: "piece", name: "onion" },
      ],
      steps: ["Heat the oil in a pan and sauté the onion for 3 minutes."],
    };
    const vessel = await convertRecipe({
      recipe: vesselRecipe,
      model: "TM7",
      settings: { ...DEFAULT_THERMOMIX_SETTINGS },
      apiKey: "key",
      fetchImpl: sequenceFetch([
        completion(
          JSON.stringify({
            steps: [
              step({
                stepIndex: 0,
                text: vesselRecipe.steps[0]!,
                techniqueId: "saute",
                timeSec: 180,
                ingredientRefs: [0, 1],
              }),
            ],
          })
        ),
      ]).fetchImpl,
    });
    assert.match(vessel.steps[0]!.text ?? "", /in the bowl/i);
    assert.doesNotMatch(vessel.steps[0]!.text ?? "", /\bpan\b/i);
  });

  it("does not split or duplicate bicarbonate dissolving in the real battery4 ANZAC output (stress-set/S19)", async () => {
    const result = await runDupRegress3Fixture("battery4-S19", { reviewer: true });
    const bicarbonateSteps = result.steps.filter((step) =>
      thermomixSourceStepIndexes(step).includes(2)
    );
    assert.equal(bicarbonateSteps.length, 1);
    assert.equal(bicarbonateSteps[0]!.techniqueId, "mix_combine");
    assert.match(bicarbonateSteps[0]!.text ?? "", /dissolve .*bicarbonate of soda/i);
    assert.match(bicarbonateSteps[0]!.text ?? "", /until foamy/i);
    assert.equal(
      result.steps.some((step) => step.techniqueId === "ferment"),
      false
    );
    const texts = result.steps
      .filter((step) => !step.reordered)
      .map((step) => (step.text ?? "").toLowerCase().replace(/\s+/g, " ").trim())
      .filter(Boolean);
    assert.equal(texts.length, new Set(texts).size);
  });
});

describe("Thermomix battery regressions (dup-regress4)", () => {
  it("keeps the finishing parmesan step in original order (battery5 battery26/N03)", async () => {
    const fixture = dupRegress4Fixtures["battery26-N03"]!;
    const result = await convertRecipe({
      recipe: fixture.recipe,
      model: "TM7",
      settings: { ...DEFAULT_THERMOMIX_SETTINGS },
      apiKey: "key",
      fetchImpl: sequenceFetch([
        completion(JSON.stringify({ steps: fixture.steps.map(savedStepToAi) })),
      ]).fetchImpl,
    });
    const parmesan = result.steps.find((item) => thermomixSourceStepIndexes(item).includes(3))!;
    assert.equal(parmesan.reordered, undefined);
    assert.equal(result.steps[result.steps.length - 1], parmesan);
    assert.match(parmesan.text ?? "", /scatter over the pasta to finish/i);
    assert.equal(
      result.flags.some((flag) => flag.code === "set_aside_unused"),
      false
    );

    const originalOrder = fixture.steps
      .map(savedStepToAi)
      .map((item, index) => ({
        ...item,
        stepIndex: index,
        ...(item.reordered ? { reordered: undefined } : {}),
      }))
      .sort(
        (a, b) =>
          Math.min(...(a.sourceStepIndexes ?? [a.stepIndex])) -
          Math.min(...(b.sourceStepIndexes ?? [b.stepIndex]))
      )
      .map((item, index) => ({ ...item, stepIndex: index }));
    const repaired = await convertRecipe({
      recipe: fixture.recipe,
      model: "TM7",
      settings: { ...DEFAULT_THERMOMIX_SETTINGS },
      apiKey: "key",
      fetchImpl: sequenceFetch([completion(JSON.stringify({ steps: originalOrder }))]).fetchImpl,
    });
    const lastStep = repaired.steps[repaired.steps.length - 1]!;
    assert.ok(thermomixSourceStepIndexes(lastStep).includes(3));
    assert.match(lastStep.text ?? "", /scatter over the pasta to finish/i);
    assert.doesNotMatch(lastStep.text ?? "", /and set aside/i);
    assert.equal(
      repaired.flags.some((flag) => flag.code === "set_aside_unused"),
      false
    );
  });
});

const dupRegress5Fixtures = JSON.parse(
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), "dup-regress5.fixtures.json"), "utf8")
) as Record<string, { recipe: ConvertibleRecipe; steps: ThermomixStepSetting[] }>;

describe("Thermomix battery regressions (dup-regress5)", () => {
  it("keeps the split Lasagna simmer continuation at its remaining chunk time (battery23/B10)", async () => {
    const fixture = dupRegress5Fixtures["battery23-B10"]!;
    const savedRagu = fixture.steps.find((step) => (step.sourceStepIndexes ?? []).includes(3))!;
    const aiSteps: AiStepOutput[] = [
      {
        stepIndex: 3,
        text: savedRagu.text ?? "",
        techniqueId: "bechamel_white_sauce",
        timeSec: 7200,
        ingredientRefs: savedRagu.ingredientRefs ?? [],
        note: "",
        sourceStepIndexes: [3],
      },
    ];
    const result = await convertRecipe({
      recipe: fixture.recipe,
      model: "TM7",
      settings: {
        ...DEFAULT_THERMOMIX_SETTINGS,
        reviewer: { enabled: true, provider: "openai", model: "gpt-4.1-mini", baseUrl: "" },
      },
      apiKey: "key",
      fetchImpl: sequenceFetch([
        completion(JSON.stringify({ steps: aiSteps })),
        completion(
          JSON.stringify({
            corrections: [
              {
                stepIndex: 3,
                temperature: 100,
                speed: "1",
                reverse: true,
                reason:
                  "Use simmer technique at 100 °C with reverse and speed 1 for simmering ragu.",
              },
              {
                stepIndex: 4,
                techniqueId: "simmer",
                timeSec: 1201,
                temperature: 100,
                speed: "1",
                reverse: true,
                reason:
                  "Continuation of simmering for 30 minutes after lid removal; keep simmer technique with correct temperature and reverse.",
              },
            ],
          })
        ),
      ]).fetchImpl,
    });
    const raguSteps = result.steps.filter((step) => thermomixSourceStepIndexes(step).includes(3));
    const continuation = raguSteps.find((step) => /^Repeat for/.test(step.text ?? ""))!;
    assert.ok(continuation);
    assert.equal(continuation.timeSec, 1201);
    assert.equal(continuation.techniqueId, "simmer");
    assert.equal(continuation.text, "Repeat for 20 min.");
    assert.equal(continuation.note, undefined);
    assert.equal(
      detectNonThermomixText(fixture.recipe, "TM7", result.steps).some((issue) =>
        ["time_mismatch", "temperature_mismatch", "speed_mismatch", "hot_blend_wording"].includes(
          issue.code
        )
      ),
      false
    );
  });
});
