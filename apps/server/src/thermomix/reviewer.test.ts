import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ThermomixSettings } from "@ladlelink/types";
import { DEFAULT_THERMOMIX_SETTINGS } from "@ladlelink/types";
import { convertRecipe, type AiStepOutput, type ConvertibleRecipe } from "./convert.js";
import {
  REVIEWER_PROMPT_VERSION,
  applyReviewerCorrections,
  parseReviewerChangesInput,
  reconcileReviewerChanges,
  validateReviewerOutput,
} from "./reviewer.js";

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

function captureFetch(
  handler: (call: CapturedCall, index: number) => Response | Promise<Response>
): {
  fetchImpl: typeof fetch;
  calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    const body =
      typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const call: CapturedCall = {
      url: String(input),
      method: init?.method ?? "GET",
      headers,
      body,
    };
    calls.push(call);
    return handler(call, calls.length - 1);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function queueFetch(responses: Response[]): {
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
  title: "Test sauce",
  servings: 4,
  ingredients: [
    { quantity: 1, unit: "", name: "onion" },
    { quantity: 100, unit: "g", name: "butter" },
  ],
  steps: ["Sauté the onion for 3 minutes.", "Fry the vegetables for 10 minutes."],
};

const mainSteps: AiStepOutput[] = [
  {
    stepIndex: 0,
    text: recipe.steps[0]!,
    techniqueId: "saute",
    timeSec: 180,
    ingredientRefs: [0, 1],
    note: "",
  },
  {
    stepIndex: 1,
    text: recipe.steps[1]!,
    techniqueId: "simmer",
    timeSec: 600,
    ingredientRefs: [],
    note: "",
  },
];

const reviewerSettings = (
  overrides: Partial<ThermomixSettings["reviewer"]> = {}
): ThermomixSettings => ({
  ...DEFAULT_THERMOMIX_SETTINGS,
  enabled: true,
  aiProvider: "openai",
  aiModel: "main-model",
  reviewer: {
    enabled: true,
    provider: "openai",
    model: "review-model",
    baseUrl: "",
    useMainKey: true,
    ...overrides,
  },
});

describe("Thermomix optional reviewer model", () => {
  it("is off by default and has its own provider/model/key settings shape", () => {
    assert.equal(DEFAULT_THERMOMIX_SETTINGS.reviewer.enabled, false);
    assert.equal(DEFAULT_THERMOMIX_SETTINGS.reviewer.useMainKey, true);
    assert.equal(REVIEWER_PROMPT_VERSION, "2026-12-30.3");
  });

  it("applies valid reviewer corrections and stores draft values and reasons", async () => {
    const reviewerOutput = JSON.stringify({
      corrections: [
        {
          stepIndex: 0,
          note: "Use a gentle sauté.",
          reason: "Add a short sauté note.",
        },
        {
          stepIndex: 1,
          techniqueId: "sauté",
          reason: "This is a short sauté, not a simmer.",
        },
        {
          stepIndex: 0,
          reason: "No fields, ignore me.",
        },
      ],
    });
    const { fetchImpl, calls } = queueFetch([
      completion(JSON.stringify({ steps: mainSteps })),
      completion(reviewerOutput),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "main-secret-key",
      fetchImpl,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.body.model, "review-model");
    assert.equal(calls[1]!.headers.get("authorization"), "Bearer main-secret-key");
    const schema = calls[1]!.body.response_format as {
      json_schema: { name: string; strict: boolean };
    };
    assert.equal(schema.json_schema.name, "thermomix_review");
    assert.equal(schema.json_schema.strict, true);
    const reviewerMessages = calls[1]!.body.messages as Array<{ role: string; content: string }>;
    assert.match(reviewerMessages[0]!.content, /review a Thermomix conversion draft/i);
    assert.match(
      reviewerMessages[0]!.content,
      /Sauté, browning and caramelising run at 120 °C on TM7 \(the manual maximum\), not 100 °C/
    );
    assert.match(reviewerMessages[0]!.content, /Reverse is the normal default for sauté/);
    assert.match(
      reviewerMessages[0]!.content,
      /Focus on steps the draft left manual_offmachine or null that the Thermomix can actually do/
    );
    assert.match(reviewerMessages[0]!.content, /Do not undo correct draft conversions/);
    assert.match(
      reviewerMessages[0]!.content,
      /A technique_suggestion flag on a draft step is only a hint/
    );
    assert.match(
      reviewerMessages[0]!.content,
      /Never change a manual_offmachine step to a machine technique when the step is hands-on or off-machine/
    );
    assert.match(reviewerMessages[0]!.content, /Do not replace a correct specific draft technique/);
    assert.match(
      reviewerMessages[0]!.content,
      /Never raise a step containing cream, milk, cheese, custard, egg or sauce above 100 °C/
    );
    assert.match(
      reviewerMessages[0]!.content,
      /Do not shorten or lengthen a time the recipe text states/
    );
    assert.match(reviewerMessages[1]!.content, /## Model limits \(authoritative\)/);
    assert.match(
      reviewerMessages[1]!.content,
      /## Technique defaults for this model \(authoritative\)/
    );
    assert.match(reviewerMessages[1]!.content, /Manual temperature/);
    assert.match(reviewerMessages[1]!.content, /Original recipe/);
    assert.match(reviewerMessages[1]!.content, /Draft Thermomix conversion/);

    const first = result.steps[0]!;
    assert.equal(first.techniqueId, "saute");
    assert.equal(first.timeSec, 180);
    assert.equal(first.temperature, 120);
    assert.equal(first.speed, "1");
    assert.equal(first.reverse, true);
    assert.equal(first.note, "Use a gentle sauté.");

    const second = result.steps[1]!;
    assert.equal(second.techniqueId, "saute");
    assert.equal(second.timeSec, 600);
    assert.equal(second.temperature, 120);
    assert.equal(second.speed, "1");
    assert.equal(second.reverse, true);

    assert.equal(result.reviewer.status, "applied");
    assert.equal(result.reviewer.changes.length, 2);
    const firstChange = result.reviewer.changes.find((change) => change.stepIndex === 0)!;
    assert.equal(firstChange.reason, "Add a short sauté note.");
    assert.equal(firstChange.draft.timeSec, 180);
    assert.equal(firstChange.draft.temperature, 120);
    assert.equal(firstChange.draft.speed, "1");
    assert.equal(firstChange.draft.reverse, true);
    assert.deepEqual(firstChange.fields.sort(), ["note"]);
    const secondChange = result.reviewer.changes.find((change) => change.stepIndex === 1)!;
    assert.equal(secondChange.draft.techniqueId, "simmer");
    assert.equal(secondChange.reason, "This is a short sauté, not a simmer.");
    const serialised = JSON.stringify(result);
    assert.equal(serialised.includes("main-secret-key"), false);
  });

  it("rejects invalid corrections (including TM7 above 120 °C) and keeps the draft", async () => {
    const reviewerOutput = JSON.stringify({
      corrections: [
        {
          stepIndex: 0,
          techniqueId: "not_a_real_technique",
          timeSec: -5,
          temperature: 150,
          speed: "rapid",
          mode: "warp",
          reverse: true,
          reason: "Everything is wrong.",
        },
      ],
    });
    const { fetchImpl, calls } = queueFetch([
      completion(JSON.stringify({ steps: mainSteps })),
      completion(reviewerOutput),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings({ model: "review-model-2" }),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(calls.length, 2);
    const first = result.steps[0]!;
    assert.equal(first.techniqueId, "saute");
    assert.equal(first.timeSec, 180);
    assert.equal(first.temperature, 120);
    assert.equal(first.speed, "1");
    assert.equal(first.mode, undefined);
    assert.equal(first.reverse, true);
    assert.equal(
      first.flags.some((flag) => flag.severity === "error"),
      false
    );
    assert.equal(result.reviewer.status, "applied");
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("skips the reviewer with a non-blocking note when its key is missing", async () => {
    const { fetchImpl, calls } = queueFetch([completion(JSON.stringify({ steps: mainSteps }))]);
    const result = await convertRecipe({
      recipe,
      model: "TM6",
      settings: reviewerSettings({ useMainKey: false }),
      apiKey: "main-key",
      fetchImpl,
    });
    assert.equal(calls.length, 1);
    assert.equal(result.reviewer.status, "skipped");
    assert.match(result.reviewer.message ?? "", /no API key is saved/i);
    assert.equal(result.steps[0]!.techniqueId, "saute");
    assert.deepEqual(result.reviewer.changes, []);
    assert.equal(JSON.stringify(result).includes("main-key"), false);
  });

  it("uses the reviewer's own key and provider when selected, never echoing keys", async () => {
    const { fetchImpl, calls } = queueFetch([
      completion(JSON.stringify({ steps: mainSteps })),
      completion(JSON.stringify({ corrections: [] })),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM6",
      settings: reviewerSettings({
        useMainKey: false,
        provider: "openai",
        model: "own-model",
      }),
      apiKey: "main-secret-key",
      reviewerApiKey: "own-reviewer-key",
      fetchImpl,
    });
    assert.equal(calls.length, 2);
    assert.equal(calls[0]!.headers.get("authorization"), "Bearer main-secret-key");
    assert.equal(calls[1]!.headers.get("authorization"), "Bearer own-reviewer-key");
    assert.equal(calls[1]!.body.model, "own-model");
    assert.equal(result.reviewer.status, "applied");
    assert.equal(JSON.stringify(result).includes("own-reviewer-key"), false);
    assert.equal(JSON.stringify(result).includes("main-secret-key"), false);
  });

  it("falls back to the draft on reviewer failure, timeout or garbage after one retry", async () => {
    const failures = [
      () => {
        throw new Error("connection reset");
      },
      () => {
        throw new DOMException("aborted", "AbortError");
      },
    ];
    for (const fail of failures) {
      const { fetchImpl, calls } = captureFetch((_call, index) => {
        if (index === 0) return completion(JSON.stringify({ steps: mainSteps }));
        return fail() as never;
      });
      const result = await convertRecipe({
        recipe,
        model: "TM6",
        settings: reviewerSettings(),
        apiKey: "key",
        fetchImpl,
      });
      assert.equal(calls.length, 2);
      assert.equal(result.reviewer.status, "failed");
      assert.match(result.reviewer.message ?? "", /kept the draft/i);
      assert.deepEqual(
        result.steps[0],
        (
          await convertRecipe({
            recipe,
            model: "TM6",
            settings: {
              ...reviewerSettings(),
              reviewer: { ...reviewerSettings().reviewer, enabled: false },
            },
            apiKey: "key",
            fetchImpl: queueFetch([completion(JSON.stringify({ steps: mainSteps }))]).fetchImpl,
          })
        ).steps[0]
      );
    }

    const garbage = queueFetch([
      completion(JSON.stringify({ steps: mainSteps })),
      completion("not json"),
      completion("still not json"),
    ]);
    const garbageResult = await convertRecipe({
      recipe,
      model: "TM6",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl: garbage.fetchImpl,
    });
    assert.equal(garbage.calls.length, 3);
    assert.equal(garbageResult.reviewer.status, "failed");
    assert.match(garbageResult.reviewer.message ?? "", /invalid reply/i);
    assert.equal(garbageResult.steps[0]!.techniqueId, "saute");

    const recovered = queueFetch([
      completion(JSON.stringify({ steps: mainSteps })),
      completion('{"nope":true}'),
      completion(
        JSON.stringify({
          corrections: [{ stepIndex: 1, speed: "2", reason: "Faster simmer." }],
        })
      ),
    ]);
    const recoveredResult = await convertRecipe({
      recipe,
      model: "TM6",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl: recovered.fetchImpl,
    });
    assert.equal(recovered.calls.length, 3);
    assert.equal(recoveredResult.reviewer.status, "applied");
    assert.equal(recoveredResult.steps[1]!.speed, "2");
  });

  it("does not call the reviewer when it is switched off", async () => {
    const { fetchImpl, calls } = queueFetch([completion(JSON.stringify({ steps: mainSteps }))]);
    const result = await convertRecipe({
      recipe,
      model: "TM6",
      settings: {
        ...reviewerSettings(),
        reviewer: { ...reviewerSettings().reviewer, enabled: false },
      },
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(calls.length, 1);
    assert.equal(result.reviewer.status, "off");
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("drops wrong reviewer corrections with guardrails and logs without secrets", async () => {
    const guardRecipe: ConvertibleRecipe = {
      title: "Guardrails",
      servings: 4,
      ingredients: [
        { quantity: 1, unit: "", name: "onion" },
        { quantity: 1, unit: "cup", name: "sauce" },
      ],
      steps: [
        "Sauté the onion for 3 minutes.",
        "Sauté the onion gently over low heat for 3 minutes.",
        "Simmer the sauce for 10 minutes.",
        "Bake the dish in the oven for 25 minutes.",
        "Heat the sauce in a saucepan until boiling.",
        "Simmer the ragu for 1.5 - 2 hours, then 30 minutes.",
      ],
    };
    const draftSteps: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: guardRecipe.steps[0]!,
        techniqueId: "saute",
        timeSec: 180,
        ingredientRefs: [0],
        note: "",
      },
      {
        stepIndex: 1,
        text: guardRecipe.steps[1]!,
        techniqueId: "saute",
        timeSec: 180,
        ingredientRefs: [0],
        note: "",
      },
      {
        stepIndex: 2,
        text: guardRecipe.steps[2]!,
        techniqueId: "simmer",
        timeSec: 600,
        ingredientRefs: [1],
        note: "",
      },
      {
        stepIndex: 3,
        text: guardRecipe.steps[3]!,
        techniqueId: "manual_offmachine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 4,
        text: guardRecipe.steps[4]!,
        techniqueId: "simmer",
        timeSec: 600,
        ingredientRefs: [1],
        note: "",
      },
      {
        stepIndex: 5,
        text: guardRecipe.steps[5]!,
        techniqueId: "simmer",
        timeSec: 7200,
        ingredientRefs: [1],
        note: "",
      },
    ];
    const corrections = JSON.stringify({
      corrections: [
        {
          stepIndex: 0,
          temperature: 100,
          reverse: false,
          timeSec: 60,
          reason: "Lower temperature, no reverse and much shorter time.",
        },
        {
          stepIndex: 1,
          temperature: 100,
          reason: "Gentle heat was requested, so a lower sauté temperature is fine.",
        },
        {
          stepIndex: 2,
          techniqueId: "blend_smooth",
          reverse: false,
          timeSec: 240,
          reason: "Blend the simmering sauce and turn reverse off.",
        },
        {
          stepIndex: 3,
          techniqueId: "cook_rice_basket",
          timeSec: 1200,
          reason: "Bake with the rice basket.",
        },
        {
          stepIndex: 4,
          techniqueId: "blend_smooth",
          reason: "Blend the heated sauce.",
        },
        {
          stepIndex: 5,
          timeSec: 1800,
          reason: "Shorten the ragu to 30 minutes.",
        },
      ],
    });
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: draftSteps })),
      completion(corrections),
    ]);
    const result = await convertRecipe({
      recipe: guardRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "guard-secret-key",
      fetchImpl,
    });
    const [step0, step1, step2, step3, step4, step5] = result.steps;
    assert.equal(step0!.techniqueId, "saute");
    assert.equal(step0!.temperature, 120);
    assert.equal(step0!.reverse, true);
    assert.equal(step0!.timeSec, 180);
    assert.equal(step1!.temperature, 100);
    assert.equal(step1!.reverse, true);
    assert.equal(step2!.techniqueId, "simmer");
    assert.equal(step2!.reverse, true);
    assert.equal(step2!.timeSec, 600);
    assert.equal(step3!.techniqueId, "manual_offmachine");
    assert.equal(step4!.techniqueId, "simmer");
    assert.equal(step4!.temperature, 100);
    assert.equal(step5!.timeSec, 7200);
    assert.equal(step5!.techniqueId, "slow_cook");
    assert.equal(step5!.mode, "slow_cook");
    assert.equal(step5!.temperature, 98);
    assert.equal(step5!.speed, undefined);
    assert.equal(step5!.reverse, undefined);
    assert.deepEqual(
      result.reviewer.changes.map((change) => change.stepIndex),
      [1]
    );
    assert.equal(result.reviewer.changes[0]!.draft.temperature, 120);
    assert.equal(JSON.stringify(result).includes("guard-secret-key"), false);
  });

  it("allows a large time change only when the recipe states a different time", async () => {
    const timeRecipe: ConvertibleRecipe = {
      ...recipe,
      steps: ["Simmer the sauce for 20 minutes."],
    };
    const { fetchImpl } = queueFetch([
      completion(
        JSON.stringify({
          steps: [
            {
              stepIndex: 0,
              text: timeRecipe.steps[0]!,
              techniqueId: "simmer",
              timeSec: 600,
              ingredientRefs: [],
              note: "",
            },
          ],
        })
      ),
      completion(
        JSON.stringify({
          corrections: [
            {
              stepIndex: 0,
              timeSec: 1200,
              reason: "The recipe says 20 minutes.",
            },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe: timeRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.timeSec, 1200);
    assert.equal(result.reviewer.changes.length, 1);
    assert.equal(result.reviewer.changes[0]!.draft.timeSec, 600);
  });

  it("keeps or explicitly replaces sub-steps and records the draft sub-steps for undo", async () => {
    const multiRecipe: ConvertibleRecipe = {
      ...recipe,
      steps: ["Chop the onion, then sauté it in the butter for 3 minutes."],
    };
    const draftSteps = [
      {
        stepIndex: 0,
        text: multiRecipe.steps[0]!,
        techniqueId: "saute",
        timeSec: 180,
        ingredientRefs: [0, 1],
        note: "",
        subSteps: [
          { techniqueId: "chop_coarse", text: "Chop the onion first.", timeSec: null, note: "" },
        ],
      },
    ];
    const runWith = (correction: Record<string, unknown>) =>
      convertRecipe({
        recipe: multiRecipe,
        model: "TM7",
        settings: reviewerSettings(),
        apiKey: "key",
        fetchImpl: queueFetch([
          completion(JSON.stringify({ steps: draftSteps })),
          completion(JSON.stringify({ corrections: [correction] })),
        ]).fetchImpl,
      });

    const preserved = await runWith({ stepIndex: 0, note: "Faster.", reason: "Faster." });
    assert.equal(preserved.steps[0]!.subSteps?.length, 1);
    assert.equal(preserved.steps[0]!.subSteps?.[0]!.techniqueId, "chop_coarse");
    assert.deepEqual(preserved.reviewer.changes[0]!.fields, ["note"]);
    assert.equal(preserved.reviewer.changes[0]!.draft.subSteps?.[0]!.techniqueId, "chop_coarse");

    const removed = await runWith({ stepIndex: 0, subSteps: [], reason: "Remove sub-steps." });
    assert.equal(removed.steps[0]!.subSteps?.length, 1);
    assert.equal(removed.steps[0]!.subSteps?.[0]!.techniqueId, "chop_coarse");
    assert.deepEqual(removed.reviewer.changes, []);

    const replaced = await runWith({
      stepIndex: 0,
      subSteps: [
        { techniqueId: "chop_fine", text: "Chop the onion finely.", timeSec: null, note: "" },
      ],
      reason: "Use fine chop.",
    });
    assert.equal(replaced.steps[0]!.subSteps?.length, 1);
    assert.equal(replaced.steps[0]!.subSteps?.[0]!.techniqueId, "chop_fine");
    assert.equal(replaced.steps[0]!.subSteps?.[0]!.speed, "7");
    assert.deepEqual(replaced.reviewer.changes[0]!.fields, ["subSteps"]);
    assert.equal(replaced.reviewer.changes[0]!.draft.subSteps?.[0]!.techniqueId, "chop_coarse");
  });

  it("recomputes capacity and validation flags after review and records every draft difference", async () => {
    const bigRecipe: ConvertibleRecipe = {
      title: "Big batch",
      servings: 8,
      ingredients: [
        { quantity: 2.5, unit: "kg", name: "mystery solid" },
        { quantity: 100, unit: "ml", name: "water" },
      ],
      steps: ["Cook the vegetables."],
    };
    const reviewerCorrections = JSON.stringify({
      corrections: [
        {
          stepIndex: 0,
          techniqueId: "melt_chocolate",
          reason: "Cook the vegetables in the Thermomix.",
        },
      ],
    });
    const draft = await convertRecipe({
      recipe: bigRecipe,
      model: "TM6",
      settings: {
        ...reviewerSettings(),
        reviewer: { ...reviewerSettings().reviewer, enabled: false },
      },
      apiKey: "key",
      fetchImpl: queueFetch([
        completion(
          JSON.stringify({
            steps: [
              {
                stepIndex: 0,
                text: bigRecipe.steps[0]!,
                techniqueId: "manual_offmachine",
                timeSec: null,
                ingredientRefs: [],
                note: "",
              },
            ],
          })
        ),
      ]).fetchImpl,
    });
    const reviewed = await convertRecipe({
      recipe: bigRecipe,
      model: "TM6",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl: queueFetch([
        completion(
          JSON.stringify({
            steps: [
              {
                stepIndex: 0,
                text: bigRecipe.steps[0]!,
                techniqueId: "manual_offmachine",
                timeSec: null,
                ingredientRefs: [],
                note: "",
              },
            ],
          })
        ),
        completion(reviewerCorrections),
      ]).fetchImpl,
    });
    assert.equal(
      draft.steps[0]!.flags.some((flag) => flag.code === "bowl_capacity"),
      true
    );
    const capacity = reviewed.steps[0]!.flags.find((flag) => flag.code === "bowl_capacity");
    assert.ok(capacity);
    assert.equal(capacity.severity, "warning");
    const change = reviewed.reviewer.changes[0];
    assert.ok(change);
    const draftStep = draft.steps[0]!;
    const reviewedStep = reviewed.steps[0]!;
    for (const field of [
      "techniqueId",
      "timeSec",
      "temperature",
      "speed",
      "reverse",
      "mode",
      "accessory",
      "turboPulseSec",
      "subSteps",
    ] as const) {
      const before = draftStep[field];
      const after = reviewedStep[field];
      const differs = JSON.stringify(before ?? null) !== JSON.stringify(after ?? null);
      assert.equal(
        change.fields.includes(field as (typeof change.fields)[number]),
        differs,
        `field ${field} differs=${String(differs)}`
      );
      if (differs) {
        assert.deepEqual(
          (change.draft as Record<string, unknown>)[field],
          before === undefined ? undefined : JSON.parse(JSON.stringify(before))
        );
      }
    }
    assert.equal(reviewedStep.techniqueId, "melt_chocolate");
    assert.equal(reviewedStep.temperature, 50);
  });

  it("validates reviewer output and reviewer change snapshots", () => {
    assert.throws(() => validateReviewerOutput(null, 2), /JSON object/);
    assert.throws(() => validateReviewerOutput({ corrections: "no" }, 2), /corrections list/);
    const proposals = validateReviewerOutput(
      {
        corrections: [
          { stepIndex: 9, timeSec: 10, reason: "out of range" },
          { stepIndex: 0, timeSec: -1, reason: "bad time" },
          { stepIndex: 1, techniqueId: "sauté", reason: "good" },
          { stepIndex: 1, timeSec: 30, reason: "duplicate step" },
        ],
      },
      2
    );
    assert.equal(proposals.length, 1);
    assert.equal(proposals[0]!.stepIndex, 1);
    assert.equal(proposals[0]!.fields.techniqueId, "sauté");
    assert.equal(proposals[0]!.fields.timeSec, undefined);

    const parsed = parseReviewerChangesInput(
      [
        {
          stepIndex: 0,
          fields: ["timeSec", "temperature"],
          draft: { timeSec: 180, temperature: 120, techniqueId: "saute" },
          reason: "Undo test",
        },
      ],
      2
    );
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.changes[0]!.draft.timeSec, 180);
      assert.equal(parsed.changes[0]!.draft.temperature, 120);
      assert.equal(parsed.changes[0]!.draft.techniqueId, "saute");
    }
    assert.equal(parseReviewerChangesInput("no", 2).ok, false);
    const withSubSteps = parseReviewerChangesInput(
      [
        {
          stepIndex: 0,
          fields: ["subSteps"],
          draft: {
            subSteps: [{ techniqueId: "chop_coarse", text: "Chop first.", timeSec: 5, note: "" }],
          },
          reason: "Undo sub-steps",
        },
      ],
      2
    );
    assert.equal(withSubSteps.ok, true);
    if (withSubSteps.ok) {
      assert.equal(withSubSteps.changes[0]!.draft.subSteps?.[0]!.techniqueId, "chop_coarse");
    }
    assert.equal(
      parseReviewerChangesInput([{ stepIndex: 0, fields: ["nope"], draft: {}, reason: "x" }], 2).ok,
      false
    );
    assert.equal(
      parseReviewerChangesInput(
        [{ stepIndex: 0, fields: ["timeSec"], draft: { timeSec: -5 }, reason: "x" }],
        2
      ).ok,
      false
    );
  });

  it("records every note, flag and sub-step difference for several reviewer replies", async () => {
    const reviewRecipe: ConvertibleRecipe = {
      title: "Review soup",
      servings: 4,
      ingredients: [
        { quantity: 1, unit: "", name: "onion" },
        { quantity: 500, unit: "g", name: "pumpkin" },
        { quantity: 1, unit: "l", name: "vegetable stock" },
      ],
      steps: ["Sauté the onion for 3 minutes.", "Simmer the soup for 10 minutes."],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: reviewRecipe.steps[0]!,
        techniqueId: "saute",
        timeSec: 180,
        ingredientRefs: [0],
        note: "Draft note",
      },
      {
        stepIndex: 1,
        text: reviewRecipe.steps[1]!,
        techniqueId: "simmer",
        timeSec: 600,
        ingredientRefs: [1, 2],
        note: "",
      },
    ];
    const replies = [
      {
        corrections: [
          {
            stepIndex: 0,
            speed: "2",
            note: "Stir gently.",
            reason: "Use a gentler speed.",
          },
          {
            stepIndex: 1,
            subSteps: [
              {
                techniqueId: "blend_smooth",
                text: "Blend the soup smooth.",
                timeSec: 30,
                note: "",
              },
            ],
            reason: "Blend the simmered soup.",
          },
        ],
      },
      {
        corrections: [
          { stepIndex: 0, note: "", reason: "Remove the draft note." },
          {
            stepIndex: 1,
            techniqueId: "saute",
            reason: "Cook the soup a little hotter.",
          },
        ],
      },
    ];
    const fields = [
      "techniqueId",
      "timeSec",
      "temperature",
      "speed",
      "reverse",
      "mode",
      "accessory",
      "turboPulseSec",
      "ingredientRefs",
      "note",
      "subSteps",
      "flags",
    ] as const;
    for (const reply of replies) {
      const draft = await convertRecipe({
        recipe: reviewRecipe,
        model: "TM7",
        settings: {
          ...reviewerSettings(),
          reviewer: { ...reviewerSettings().reviewer, enabled: false },
        },
        apiKey: "key",
        fetchImpl: queueFetch([completion(JSON.stringify({ steps: draftAi }))]).fetchImpl,
      });
      const reviewed = await convertRecipe({
        recipe: reviewRecipe,
        model: "TM7",
        settings: reviewerSettings(),
        apiKey: "key",
        fetchImpl: queueFetch([
          completion(JSON.stringify({ steps: draftAi })),
          completion(JSON.stringify(reply)),
        ]).fetchImpl,
      });
      assert.equal(reviewed.reviewer.status, "applied");
      for (let index = 0; index < draft.steps.length; index += 1) {
        const before = draft.steps[index]!;
        const after = reviewed.steps[index]!;
        const beforeRecord = before as unknown as Record<string, unknown>;
        const afterRecord = after as unknown as Record<string, unknown>;
        const differing = fields.filter(
          (field) =>
            JSON.stringify(beforeRecord[field] ?? null) !==
            JSON.stringify(afterRecord[field] ?? null)
        );
        const change = reviewed.reviewer.changes.find((item) => item.stepIndex === index);
        if (!differing.length) {
          assert.equal(change, undefined, `unexpected change for step ${index}`);
          continue;
        }
        assert.ok(change, `step ${index} difference must be recorded: ${differing.join(",")}`);
        assert.deepEqual(
          [...change.fields].sort(),
          [...differing].sort(),
          `recorded fields for step ${index}`
        );
        assert.ok(change.reason.length > 0);
        for (const field of differing) {
          assert.deepEqual(
            (change.draft as Record<string, unknown>)[field],
            JSON.parse(JSON.stringify(beforeRecord[field] ?? null)) === null
              ? undefined
              : beforeRecord[field],
            `draft value for ${field}`
          );
        }
      }
    }
  });

  it("rejects harmful reviewer corrections and reverts any unrecordable change", async () => {
    const harmfulRecipe: ConvertibleRecipe = {
      title: "Guard soup",
      servings: 4,
      ingredients: [
        { quantity: 1, unit: "", name: "onion" },
        { quantity: 200, unit: "ml", name: "cream" },
        { quantity: 100, unit: "g", name: "cheese" },
      ],
      steps: [
        "Sauté the onion for 3 minutes.",
        "Simmer the vegetables for 30 minutes.",
        "Simmer the cream sauce for 10 minutes.",
        "Heat the milk and cheese until melted.",
        "Simmer the cheese sauce for 10 minutes.",
      ],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: harmfulRecipe.steps[0]!,
        techniqueId: "saute",
        timeSec: 180,
        ingredientRefs: [0],
        note: "",
      },
      {
        stepIndex: 1,
        text: harmfulRecipe.steps[1]!,
        techniqueId: "simmer",
        timeSec: 1800,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 2,
        text: harmfulRecipe.steps[2]!,
        techniqueId: "simmer",
        timeSec: 600,
        ingredientRefs: [1],
        note: "",
      },
      {
        stepIndex: 3,
        text: harmfulRecipe.steps[3]!,
        techniqueId: "warm_milk",
        timeSec: 300,
        ingredientRefs: [1, 2],
        note: "",
      },
      {
        stepIndex: 4,
        text: harmfulRecipe.steps[4]!,
        techniqueId: "simmer",
        timeSec: 600,
        ingredientRefs: [2],
        note: "",
      },
    ];
    const corrections = JSON.stringify({
      corrections: [
        { stepIndex: 0, techniqueId: "manual_offmachine", reason: "Leave the onions raw." },
        { stepIndex: 1, timeSec: 1200, reason: "Shorten the 30 minutes." },
        {
          stepIndex: 2,
          techniqueId: "reduce",
          temperature: 120,
          reason: "Boil the cream sauce hard.",
        },
        { stepIndex: 3, temperature: 120, reason: "Cook the milk and cheese hotter." },
        { stepIndex: 4, temperature: "varoma", reason: "Use Varoma on the cheese sauce." },
      ],
    });
    const result = await convertRecipe({
      recipe: harmfulRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl: queueFetch([
        completion(JSON.stringify({ steps: draftAi })),
        completion(corrections),
      ]).fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "saute");
    assert.equal(result.steps[1]!.timeSec, 1800);
    assert.equal(result.steps[2]!.techniqueId, "simmer");
    assert.equal(result.steps[2]!.temperature, 100);
    assert.equal(result.steps[3]!.temperature, 90);
    assert.equal(result.steps[4]!.temperature, 100);
    assert.deepEqual(result.reviewer.changes, []);

    // A null technique proposal never wipes a cooking technique either.
    const nullResult = applyReviewerCorrections(
      "TM7",
      { title: "Null guard", servings: 2, ingredients: [], steps: ["Sauté the onion."] },
      [
        {
          stepIndex: 0,
          techniqueId: "saute",
          timeSec: 180,
          temperature: 120,
          speed: "1",
          reverse: true,
          flags: [],
        },
      ],
      [
        {
          stepIndex: 0,
          fields: { techniqueId: null },
          reason: "Remove technique.",
        },
      ]
    );
    assert.equal(nullResult.steps[0]!.techniqueId, "saute");
    assert.deepEqual(nullResult.changes, []);

    const draftStep = {
      stepIndex: 0,
      techniqueId: "saute" as const,
      timeSec: 180,
      temperature: 120,
      speed: "1",
      reverse: true,
      note: "Draft",
      flags: [],
    };
    const flagsChanged = reconcileReviewerChanges(
      [draftStep],
      [
        {
          ...draftStep,
          note: "Changed note",
          flags: [{ code: "post_process_fix", severity: "info", message: "Adjusted" }],
        },
      ],
      []
    );
    assert.deepEqual(flagsChanged.changes[0]!.fields.sort(), ["flags", "note"]);
    assert.equal(flagsChanged.changes[0]!.draft.note, "Draft");
    assert.equal(flagsChanged.changes[0]!.reason, "Adjusted during review");

    const broken = {
      ...draftStep,
      timeSec: BigInt(5) as unknown as number,
    };
    const reverted = reconcileReviewerChanges([draftStep], [broken], []);
    assert.deepEqual(reverted.steps[0], draftStep);
    assert.deepEqual(reverted.changes, []);
  });

  it("rejects reviewer changes to hands-on, informational and tadka steps and protects specific techniques and sub-steps", async () => {
    const guardRecipe: ConvertibleRecipe = {
      title: "Dal with Tadka",
      servings: 4,
      ingredients: [
        { quantity: 100, unit: "g", name: "butter" },
        { quantity: 200, unit: "g", name: "lasagna sheets" },
        { quantity: 2, unit: "tbsp", name: "ghee" },
        { quantity: 1, unit: "tsp", name: "cumin seeds" },
        { quantity: 1, unit: "tsp", name: "mustard seeds" },
        { quantity: 500, unit: "g", name: "potatoes" },
        { quantity: 50, unit: "g", name: "pine nuts" },
        { quantity: 50, unit: "g", name: "parmesan" },
      ],
      steps: [
        "Brush a 10 x 20cm loaf pan with the melted butter, for greasing and brushing to lightly grease.",
        "Top with a 4th layer of lasagna sheets, then pour over the remaining cheese sauce.",
        "Heat the ghee in a small pan over medium heat until hot but not smoking.",
        "Add cumin and mustard seeds, stir until cumin is slightly golden.",
        "Immediately pour into Dahl.",
        "Add flavourings then mash well, using milk to make it looser if desired.",
        "Day before - use this recipe for Make Ahead Mashed Potatoes (uses a restaurant trick!)",
        "Blitz pesto - place all ingredients except oil in a food processor or blender. Blitz until finely chopped.",
        "Handheld blender stick - place all ingredients including oil in a bowl. Blitz with hand held blender until smooth.",
      ],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: guardRecipe.steps[0]!,
        techniqueId: "manual_offmachine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 1,
        text: guardRecipe.steps[1]!,
        techniqueId: "manual_offmachine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 2,
        text: guardRecipe.steps[2]!,
        techniqueId: "manual_offmachine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 3,
        text: guardRecipe.steps[3]!,
        techniqueId: "manual_offmachine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 4,
        text: guardRecipe.steps[4]!,
        techniqueId: "manual_offmachine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 5,
        text: guardRecipe.steps[5]!,
        techniqueId: "mix_combine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
        subSteps: [
          {
            techniqueId: "mash",
            text: "Mash the potatoes well.",
            timeSec: null,
            note: "",
          },
        ],
      },
      {
        stepIndex: 6,
        text: guardRecipe.steps[6]!,
        techniqueId: "manual_offmachine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 7,
        text: guardRecipe.steps[7]!,
        techniqueId: "chop_fine",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 8,
        text: guardRecipe.steps[8]!,
        techniqueId: "blend_smooth",
        timeSec: null,
        ingredientRefs: [],
        note: "",
      },
    ];
    const reply = JSON.stringify({
      corrections: [
        { stepIndex: 0, techniqueId: "cook_roux", reason: "Greasing looks like a roux." },
        { stepIndex: 1, techniqueId: "mix_combine", reason: "Layer the lasagna in the bowl." },
        { stepIndex: 2, techniqueId: "saute", reason: "Sauté the ghee in the bowl." },
        { stepIndex: 3, techniqueId: "mix_combine", reason: "Stir the spices." },
        { stepIndex: 4, techniqueId: "mix_combine", reason: "Pour everything together." },
        { stepIndex: 5, techniqueId: "mash", reason: "Mash the potatoes." },
        { stepIndex: 6, techniqueId: "mash", reason: "Make-ahead mash." },
        { stepIndex: 7, techniqueId: "mix_combine", reason: "Blitz is mixing." },
        { stepIndex: 8, techniqueId: "mix_combine", reason: "Blend is mixing." },
      ],
    });
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: draftAi })),
      completion(reply),
    ]);
    const result = await convertRecipe({
      recipe: guardRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "guard-secret-key",
      fetchImpl,
    });
    const expectedTechniques = [
      "manual_offmachine",
      "manual_offmachine",
      "manual_offmachine",
      "manual_offmachine",
      "manual_offmachine",
      "mash",
      "manual_offmachine",
      "chop_fine",
      "blend_smooth",
    ];
    assert.deepEqual(
      result.steps.map((item) => item.techniqueId),
      expectedTechniques
    );
    for (const index of [0, 1, 2, 3, 4, 6, 7, 8]) {
      assert.equal(
        result.reviewer.changes.some((change) => change.stepIndex === index),
        false
      );
    }
    const mashStep = result.steps[5]!;
    assert.equal(mashStep.subSteps?.length, 1);
    assert.equal(mashStep.subSteps?.[0]!.techniqueId, "mash");
    const mashChange = result.reviewer.changes.find((change) => change.stepIndex === 5);
    assert.ok(mashChange);
    assert.equal(mashChange.draft.subSteps?.[0]!.techniqueId, "mash");
    for (const index of [0, 1, 2, 3, 4, 6]) {
      assert.equal(
        result.steps[index]!.flags.some((flag) => flag.code === "technique_suggestion"),
        false,
        `unexpected suggestion flag on step ${index}`
      );
    }
    assert.equal(JSON.stringify(result).includes("guard-secret-key"), false);
  });

  it("falls back to the draft on reviewer HTTP errors, invalid schema and timeout without leaking keys", async () => {
    const draft = await convertRecipe({
      recipe,
      model: "TM6",
      settings: {
        ...reviewerSettings(),
        reviewer: { ...reviewerSettings().reviewer, enabled: false },
      },
      apiKey: "main-secret-key-1234",
      fetchImpl: queueFetch([completion(JSON.stringify({ steps: mainSteps }))]).fetchImpl,
    });
    const logs: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      logs.push(args.map((value) => String(value)).join(" "));
    };
    try {
      for (const status of [401, 429, 500]) {
        const { fetchImpl, calls } = queueFetch([
          completion(JSON.stringify({ steps: mainSteps })),
          jsonResponse({ error: { message: "bad key reviewer-secret-key-5678" } }, status),
        ]);
        const result = await convertRecipe({
          recipe,
          model: "TM6",
          settings: reviewerSettings({ useMainKey: false }),
          apiKey: "main-secret-key-1234",
          reviewerApiKey: "reviewer-secret-key-5678",
          fetchImpl,
        });
        assert.equal(calls.length, 2);
        assert.equal(result.reviewer.status, "failed");
        assert.equal(
          result.reviewer.message,
          "Reviewer could not be reached; kept the draft conversion."
        );
        assert.deepEqual(result.reviewer.changes, []);
        assert.deepEqual(result.steps, draft.steps);
        assert.equal(JSON.stringify(result).includes("reviewer-secret-key-5678"), false);
        assert.equal(JSON.stringify(result).includes("main-secret-key-1234"), false);
      }

      const invalidSchema = queueFetch([
        completion(JSON.stringify({ steps: mainSteps })),
        completion(JSON.stringify({ corrections: "not a list" })),
        completion(JSON.stringify({ wrong: [] })),
      ]);
      const schemaResult = await convertRecipe({
        recipe,
        model: "TM6",
        settings: reviewerSettings({ useMainKey: false }),
        apiKey: "main-secret-key-1234",
        reviewerApiKey: "reviewer-secret-key-5678",
        fetchImpl: invalidSchema.fetchImpl,
      });
      assert.equal(invalidSchema.calls.length, 3);
      assert.equal(schemaResult.reviewer.status, "failed");
      assert.match(schemaResult.reviewer.message ?? "", /invalid reply/i);
      assert.deepEqual(schemaResult.reviewer.changes, []);
      assert.deepEqual(schemaResult.steps, draft.steps);
      assert.equal(JSON.stringify(schemaResult).includes("reviewer-secret-key-5678"), false);

      const timeout = captureFetch((_call, index) => {
        if (index === 0) return completion(JSON.stringify({ steps: mainSteps }));
        throw new DOMException("aborted", "AbortError");
      });
      const timeoutResult = await convertRecipe({
        recipe,
        model: "TM6",
        settings: reviewerSettings({ useMainKey: false }),
        apiKey: "main-secret-key-1234",
        reviewerApiKey: "reviewer-secret-key-5678",
        fetchImpl: timeout.fetchImpl,
      });
      assert.equal(timeoutResult.reviewer.status, "failed");
      assert.deepEqual(timeoutResult.reviewer.changes, []);
      assert.deepEqual(timeoutResult.steps, draft.steps);
      assert.equal(logs.join("\n").includes("reviewer-secret-key-5678"), false);
      assert.equal(logs.join("\n").includes("main-secret-key-1234"), false);
    } finally {
      console.warn = originalWarn;
    }
  });
});

describe("Thermomix reviewer safety net after battery 5", () => {
  const settings: ThermomixSettings = {
    ...DEFAULT_THERMOMIX_SETTINGS,
    enabled: true,
    aiProvider: "openai",
    aiModel: "gpt-4o-mini",
    reviewer: {
      enabled: true,
      provider: "openai",
      model: "gpt-4o-mini",
      baseUrl: "",
      useMainKey: true,
    },
  };

  it("drops reviewer moves of frying, cooking and heating steps to manual_offmachine", async () => {
    const guardRecipe: ConvertibleRecipe = {
      title: "Dal",
      servings: 4,
      ingredients: [
        { quantity: 2, unit: "tbsp", name: "ghee" },
        { quantity: 2, unit: "", name: "green chillies" },
        { quantity: 1, unit: "cup", name: "cream" },
        { quantity: 2, unit: "", name: "eggs" },
      ],
      steps: [
        "Heat ghee/oil in a heavy based saucepan over high heat. Add green chillies and fry for a minute.",
        "Add garlic, ginger and curry leaves. Cook for 1 minute until golden.",
        "Return soup to pan, stir through cream and reheat gently.",
        "Cook the custard gently, whisking until it coats the spoon.",
      ],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: guardRecipe.steps[0]!,
        techniqueId: "saute",
        timeSec: 60,
        ingredientRefs: [0, 1],
        note: "",
      },
      {
        stepIndex: 1,
        text: guardRecipe.steps[1]!,
        techniqueId: "saute",
        timeSec: 60,
        ingredientRefs: [],
        note: "",
      },
      {
        stepIndex: 2,
        text: guardRecipe.steps[2]!,
        techniqueId: "simmer",
        timeSec: 150,
        ingredientRefs: [2],
        note: "",
      },
      {
        stepIndex: 3,
        text: guardRecipe.steps[3]!,
        techniqueId: "custard_egg_sauce",
        timeSec: 300,
        ingredientRefs: [2, 3],
        note: "",
      },
    ];
    const reply = JSON.stringify({
      corrections: [0, 1, 2, 3].map((stepIndex) => ({
        stepIndex,
        techniqueId: "manual_offmachine",
        reason: "Do it by hand.",
      })),
    });
    const result = await convertRecipe({
      recipe: guardRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: queueFetch([completion(JSON.stringify({ steps: draftAi })), completion(reply)])
        .fetchImpl,
    });
    assert.deepEqual(
      result.steps.map((item) => item.techniqueId),
      ["saute", "saute", "simmer", "custard_egg_sauce"]
    );
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("re-runs item 1 post-processing after review and records any remaining difference", async () => {
    const caramelRecipe: ConvertibleRecipe = {
      title: "Caramel Slice",
      servings: 4,
      ingredients: [
        { quantity: 100, unit: "g", name: "butter" },
        { quantity: 100, unit: "g", name: "sugar" },
        { quantity: 1, unit: "tsp", name: "vanilla" },
      ],
      steps: [
        "Place butter, sugar and vanilla in a saucepan over medium low heat. When the butter is melted, whisk to combine with sugar, then just leave it until it comes to a simmer.",
      ],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: caramelRecipe.steps[0]!,
        techniqueId: "melt_butter",
        timeSec: null,
        ingredientRefs: [0, 1, 2],
        note: "",
      },
    ];
    // The reviewer tries to put back melt_butter; post-processing must restore cook_caramel
    // before the final diff, so the stored conversion stays equal to the draft.
    const reply = JSON.stringify({
      corrections: [{ stepIndex: 0, techniqueId: "melt_butter", reason: "Just melt it." }],
    });
    const result = await convertRecipe({
      recipe: caramelRecipe,
      model: "TM7",
      settings,
      apiKey: "key",
      fetchImpl: queueFetch([completion(JSON.stringify({ steps: draftAi })), completion(reply)])
        .fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "cook_caramel");
    assert.deepEqual(result.reviewer.changes, []);
  });
});

describe("Thermomix reviewer battery 6 guardrails", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });

  it("does not reset the draft time or add unsupported sub-steps when confirming the same technique", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Easy pumpkin soup",
      servings: 4,
      ingredients: [ingredient("thin cream", 0.5, "cup"), ingredient("onion")],
      steps: [
        "Return soup to pan, stir through cream 1/2 cup (125ml) thin cream and reheat gently.",
      ],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: recipe.steps[0]!,
        techniqueId: "mix_combine",
        timeSec: null,
        ingredientRefs: [0],
        note: "",
      },
    ];
    const reply = JSON.stringify({
      corrections: [
        {
          stepIndex: 0,
          techniqueId: "simmer",
          timeSec: 1200,
          subSteps: [
            {
              techniqueId: "blend_smooth",
              text: "Blend the soup until smooth.",
              timeSec: 30,
              note: "",
            },
          ],
          reason: "Retain the reheat at 20 minutes and blend.",
        },
      ],
    });
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: draftAi })),
      completion(reply),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    const step = result.steps[0]!;
    assert.equal(step.techniqueId, "simmer");
    assert.equal(step.timeSec, 150);
    assert.equal(step.temperature, 90);
    assert.equal(step.subSteps, undefined);
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("rejects copied or altered times when the recipe does not state that time", async () => {
    const recipe: ConvertibleRecipe = {
      title: "How to cook rice",
      servings: 4,
      ingredients: [ingredient("white rice", 300, "g"), ingredient("water", 600, "ml")],
      steps: ["Bring the water and rice to a simmer in a saucepan."],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: recipe.steps[0]!,
        techniqueId: "cook_rice_basket",
        timeSec: 1200,
        ingredientRefs: [0, 1],
        note: "",
      },
    ];
    const reply = JSON.stringify({
      corrections: [{ stepIndex: 0, timeSec: 600, reason: "Use the stovetop 10 minute timer." }],
    });
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: draftAi })),
      completion(reply),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.timeSec, 1200);
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("rejects unsupported technique switches, yolks to whipping, oil-free emulsify and caramel below 110 C", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Guard battery 6",
      servings: 4,
      ingredients: [
        ingredient("sauce", 1, "cup"),
        ingredient("vegetable stock", 1, "cup"),
        ingredient("milk", 1, "cup"),
        ingredient("egg yolks", 3),
        ingredient("sugar", 75, "g"),
        ingredient("lemon juice", 2, "tsp"),
        ingredient("salt", 1, "pinch"),
      ],
      steps: [
        "Cook the caramel sauce in a saucepan until it thickens.",
        "Add the stock/broth and stir until incorporated.",
        "While whisking, slowly pour the milk into the eggs, then pour back into the saucepan.",
        "Place the egg yolks and sugar in a bowl and whisk.",
        "Place the egg yolks, lemon juice and salt in a large bowl.",
      ],
    };
    const techniques = ["cook_caramel", "mix_combine", "mix_combine", "mix_combine", "mix_combine"];
    const draftAi: AiStepOutput[] = recipe.steps.map((text, stepIndex) => ({
      stepIndex,
      text,
      techniqueId: techniques[stepIndex]!,
      timeSec: null,
      ingredientRefs: [],
      note: "",
    }));
    const reply = JSON.stringify({
      corrections: [
        {
          stepIndex: 0,
          techniqueId: "custard_egg_sauce",
          temperature: 100,
          reason: "Use custard.",
        },
        { stepIndex: 1, techniqueId: "simmer", reason: "Simmer the stock." },
        { stepIndex: 2, techniqueId: "custard_egg_sauce", reason: "Cook as custard." },
        { stepIndex: 3, techniqueId: "whip_egg_whites", reason: "Whip the yolks." },
        { stepIndex: 4, techniqueId: "emulsify", reason: "Emulsify the yolks." },
      ],
    });
    const { fetchImpl, calls } = queueFetch([
      completion(JSON.stringify({ steps: draftAi })),
      completion(reply),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.deepEqual(
      result.steps.map((step) => step.techniqueId),
      techniques
    );
    assert.equal(result.steps[0]!.temperature, 110);
    assert.deepEqual(result.reviewer.changes, []);
    const prompt = (calls[1]!.body.messages as Array<{ content: string }>)[0]!.content;
    assert.equal(REVIEWER_PROMPT_VERSION, "2026-12-30.3");
    assert.match(
      prompt,
      /Keep a genuine garlic set-aside when the recipe adds garlic .* only after the onions have softened/
    );
    assert.match(prompt, /Never change a time the recipe states/);
    assert.match(prompt, /Never turn whisking egg yolks and sugar into whipping/);
    assert.match(prompt, /Never lower cook_caramel below 110 °C/);
    assert.match(prompt, /Do not add sub-steps that duplicate the main action/);
  });

  it("rejects straightforward caramel temperature lowering", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Caramel slice",
      servings: 8,
      ingredients: [ingredient("butter", 100, "g"), ingredient("sugar", 100, "g")],
      steps: ["Cook the caramel sauce in a saucepan for 5 minutes."],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: recipe.steps[0]!,
        techniqueId: "cook_caramel",
        timeSec: 300,
        ingredientRefs: [0, 1],
        note: "",
      },
    ];
    const reply = JSON.stringify({
      corrections: [{ stepIndex: 0, temperature: 100, reason: "Lower the caramel to 100 C." }],
    });
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: draftAi })),
      completion(reply),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.temperature, 110);
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("rejects added sub-steps that duplicate the main action or are not in the step text", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Soup",
      servings: 4,
      ingredients: [ingredient("soup", 1, "l"), ingredient("cream", 0.5, "cup")],
      steps: [
        "Simmer the soup for 10 minutes.",
        "Return soup to pan, stir through cream and reheat gently.",
      ],
    };
    const draftAi: AiStepOutput[] = [
      {
        stepIndex: 0,
        text: recipe.steps[0]!,
        techniqueId: "simmer",
        timeSec: 600,
        ingredientRefs: [0],
        note: "",
      },
      {
        stepIndex: 1,
        text: recipe.steps[1]!,
        techniqueId: "mix_combine",
        timeSec: null,
        ingredientRefs: [1],
        note: "",
      },
    ];
    const reply = JSON.stringify({
      corrections: [
        {
          stepIndex: 0,
          subSteps: [{ techniqueId: "simmer", text: "Simmer the soup.", timeSec: null, note: "" }],
          reason: "Duplicate the main action.",
        },
        {
          stepIndex: 1,
          subSteps: [
            {
              techniqueId: "blend_smooth",
              text: "Blend the soup until smooth.",
              timeSec: 30,
              note: "",
            },
          ],
          reason: "Add a blend.",
        },
      ],
    });
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: draftAi })),
      completion(reply),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.subSteps, undefined);
    assert.equal(result.steps[1]!.subSteps, undefined);
    assert.equal(result.steps[1]!.techniqueId, "simmer");
    assert.deepEqual(result.reviewer.changes, []);
  });
});

describe("Thermomix reviewer battery 7 guardrails", () => {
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

  it("rejects reviewer changes that turn onion or aromatic softening into simmer", async () => {
    const onionRecipe: ConvertibleRecipe = {
      title: "Classic chicken soup",
      servings: 6,
      ingredients: [ingredient("onions", 2), ingredient("garlic", 4)],
      steps: ["Cook the onions and garlic gently in a saucepan for 8 minutes until soft."],
    };
    const { fetchImpl } = queueFetch([
      completion(
        JSON.stringify({ steps: [ai(0, onionRecipe.steps[0]!, "saute", { timeSec: 480 })] })
      ),
      completion(
        JSON.stringify({
          corrections: [
            { stepIndex: 0, techniqueId: "simmer", timeSec: 480, reason: "Simmer onions." },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe: onionRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "saute");
    assert.equal(result.steps[0]!.temperature, 120);
    assert.equal(result.steps[0]!.reverse, true);
    assert.equal(result.steps[0]!.speed, "1");
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("keeps stovetop rice and hollandaise converted after reviewer proposals", async () => {
    const riceRecipe: ConvertibleRecipe = {
      title: "How to cook rice",
      servings: 4,
      ingredients: [ingredient("white rice", 300, "g"), ingredient("water", 600, "ml")],
      steps: [
        "Bring to simmer - Place water and rice in a large saucepan over medium high heat, then reduce heat and simmer.",
        "Cook 13 minutes - Cook for 13 minutes. Do not stir, do not remove lid. Water should now all be absorbed.",
      ],
    };
    const { fetchImpl } = queueFetch([
      completion(
        JSON.stringify({
          steps: [
            ai(0, riceRecipe.steps[0]!, "manual_offmachine"),
            ai(1, riceRecipe.steps[1]!, "manual_offmachine"),
          ],
        })
      ),
      completion(
        JSON.stringify({
          corrections: [
            { stepIndex: 0, techniqueId: "manual_offmachine", reason: "Use a saucepan." },
            { stepIndex: 1, techniqueId: "manual_offmachine", reason: "Use a saucepan." },
          ],
        })
      ),
    ]);
    const rice = await convertRecipe({
      recipe: riceRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.deepEqual(
      rice.steps.map((step) => step.techniqueId),
      ["cook_rice_basket", "cook_rice_basket"]
    );
    assert.equal(rice.steps[1]!.timeSec, 780);
    assert.deepEqual(rice.reviewer.changes, []);

    const hollandaiseRecipe: ConvertibleRecipe = {
      title: "Hollandaise sauce",
      servings: 4,
      ingredients: [ingredient("egg yolks", 3), ingredient("butter", 150, "g")],
      steps: [
        "Add water, lemon juice, cayenne pepper and salt. Blitz briefly to combine.",
        "With the blender stick going on high, slowly pour the butter in a thin stream into the eggs over around 45 seconds.",
        "Now blitz for a further 10 seconds, moving the stick up and down.",
      ],
    };
    const hollandaise = await convertRecipe({
      recipe: hollandaiseRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl: queueFetch([
        completion(
          JSON.stringify({
            steps: [
              ai(0, hollandaiseRecipe.steps[0]!, "emulsify"),
              ai(1, hollandaiseRecipe.steps[1]!, "emulsify"),
              ai(2, hollandaiseRecipe.steps[2]!, "emulsify"),
            ],
          })
        ),
        completion(
          JSON.stringify({
            corrections: [
              { stepIndex: 0, techniqueId: "emulsify", reason: "Cold emulsify." },
              { stepIndex: 1, techniqueId: "emulsify", reason: "Cold emulsify." },
              { stepIndex: 2, techniqueId: "emulsify", reason: "Cold emulsify." },
            ],
          })
        ),
      ]).fetchImpl,
    });
    assert.deepEqual(
      hollandaise.steps.map((step) => step.techniqueId),
      ["mix_combine", "hollandaise", "hollandaise"]
    );
    assert.equal(hollandaise.steps[0]!.accessory, "butterfly");
    assert.equal(hollandaise.steps[1]!.temperature, 80);
    assert.equal(hollandaise.steps[1]!.accessory, "butterfly");
    assert.equal(hollandaise.steps[2]!.timeSec, 10);
    assert.equal(hollandaise.steps[2]!.temperature, 80);
    assert.deepEqual(hollandaise.reviewer.changes, []);
  });

  it("keeps Slow Cook when the reviewer proposes a capped simmer for a long stated time", async () => {
    const raguRecipe: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 8,
      ingredients: [ingredient("beef mince", 500, "g"), ingredient("tomatoes", 800, "g")],
      steps: [
        "Stir then adjust the heat so it is bubbling gently. Place the lid on and cook for 1.5 - 2 hours.",
      ],
    };
    const { fetchImpl } = queueFetch([
      completion(
        JSON.stringify({ steps: [ai(0, raguRecipe.steps[0]!, "simmer", { timeSec: 7200 })] })
      ),
      completion(
        JSON.stringify({
          corrections: [
            {
              stepIndex: 0,
              techniqueId: "simmer",
              temperature: 100,
              reason: "Simmer instead of Slow Cook.",
            },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe: raguRecipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "slow_cook");
    assert.equal(result.steps[0]!.mode, "slow_cook");
    assert.equal(result.steps[0]!.timeSec, 7200);
    assert.equal(result.steps[0]!.temperature, 98);
    assert.equal(result.steps[0]!.speed, undefined);
    assert.equal(result.steps[0]!.reverse, undefined);
    assert.deepEqual(result.reviewer.changes, []);
  });
});

describe("Thermomix reviewer battery 8 guardrails", () => {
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

  it("rejects reviewer changes that lengthen a gentle cream reheat to 5 minutes", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Easy pumpkin soup",
      servings: 4,
      ingredients: [ingredient("thin cream", 0.5, "cup")],
      steps: [
        "Return soup to pan, stir through cream 1/2 cup (125ml) thin cream and reheat gently. Season and add a little more nutmeg if desired.",
      ],
    };
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: [ai(0, recipe.steps[0]!, "mix_combine")] })),
      completion(
        JSON.stringify({
          corrections: [
            {
              stepIndex: 0,
              techniqueId: "warm_milk",
              timeSec: 300,
              reverse: false,
              note: "Reheat gently at 90 °C for 5 minutes.",
              reason: "Switch to warm_milk for five minutes.",
            },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    const stepResult = result.steps[0]!;
    assert.equal(stepResult.techniqueId, "simmer");
    assert.equal(stepResult.timeSec, 150);
    assert.equal(stepResult.temperature, 90);
    assert.equal(stepResult.speed, "2");
    assert.equal(stepResult.reverse, true);
    assert.deepEqual(result.reviewer.changes, []);
  });

  it("keeps melt_chocolate as the main action after review when a mixing draft has melt as a sub-step", async () => {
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
    const { fetchImpl } = queueFetch([
      completion(
        JSON.stringify({
          steps: [
            ai(0, recipe.steps[0]!, "mix_combine", {
              timeSec: 20,
              subSteps: [
                {
                  techniqueId: "melt_chocolate",
                  text: "Melt the chocolate.",
                  timeSec: 180,
                  note: "",
                },
                {
                  techniqueId: "mix_combine",
                  text: "Beat the spread and icing sugar.",
                  timeSec: 20,
                  note: "",
                },
              ],
            }),
          ],
        })
      ),
      completion(
        JSON.stringify({
          corrections: [
            {
              stepIndex: 0,
              techniqueId: "mix_combine",
              note: "Mix the buttercream in the bowl.",
              reason: "The step includes mixing the buttercream.",
            },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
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

  it("drops a reviewer unknown technique id and keeps the normalised library technique", async () => {
    const recipe: ConvertibleRecipe = {
      title: "Lasagna",
      servings: 8,
      ingredients: [ingredient("milk", 500, "ml"), ingredient("flour", 50, "g")],
      steps: [
        "Turn heat up to medium high. Stir occasionally at first then regularly after a few minutes until sauce thickens - about 5 - 8 minutes. It should coat the back of the wooden spoon.",
      ],
    };
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: [ai(0, recipe.steps[0]!, "thicken")] })),
      completion(
        JSON.stringify({
          corrections: [
            {
              stepIndex: 0,
              techniqueId: "thicken",
              note: "Thicken sauce for 8 minutes.",
              reason: "Use thicken mode.",
            },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    const stepResult = result.steps[0]!;
    assert.equal(stepResult.techniqueId, "bechamel_white_sauce");
    assert.equal(stepResult.timeSec, 480);
    assert.equal(stepResult.temperature, 90);
    assert.equal(stepResult.speed, "4");
    assert.equal(
      stepResult.flags.some((flag) => flag.code === "unknown_technique"),
      false
    );
  });
});

describe("Thermomix reviewer battery 12 guardrails", () => {
  const ingredient = (name: string, quantity = 1, unit = "") => ({ quantity, unit, name });
  const ai = (
    stepIndex: number,
    text: string,
    techniqueId: string | null,
    options: { timeSec?: number | null; note?: string } = {}
  ): AiStepOutput => ({
    stepIndex,
    text,
    techniqueId,
    timeSec: options.timeSec ?? null,
    ingredientRefs: [],
    note: options.note ?? "",
  });

  it("rejects a reviewer Blend mode speed 2 (and its speed note) for a hot soup, keeping speed 8", async () => {
    const text =
      "Carefully transfer the mixture to a blender. Blend until completely smooth and creamy. (Work in batches if needed and allow steam to escape.)";
    const recipeInput: ConvertibleRecipe = {
      title: "Cream of Onion Soup with Jalapeño",
      servings: 4,
      ingredients: [ingredient("onion", 1, ""), ingredient("chicken broth", 1000, "ml")],
      steps: [text],
    };
    const { fetchImpl } = queueFetch([
      completion(JSON.stringify({ steps: [ai(0, text, "blend_smooth", { timeSec: 30 })] })),
      completion(
        JSON.stringify({
          corrections: [
            {
              stepIndex: 0,
              speed: "2",
              note: "Blend the soup at speed 2 for hot food.",
              reason: "Reduce blend speed to 2 for hot soups on TM7.",
            },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "blend_smooth");
    assert.equal(result.steps[0]!.speed, "8");
    assert.equal(result.steps[0]!.mode, "blend");
    assert.doesNotMatch(result.steps[0]!.note ?? "", /speed 2/i);
    assert.deepEqual(result.reviewer.changes, []);
    assert.equal(
      (result.steps[0]!.flags ?? []).some((flag) => flag.code === "hot_food_speed"),
      false
    );
  });

  it("rejects a reviewer change turning dusting into a machine technique and keeps manual serving manual", async () => {
    const dustText = "Meanwhile, lightly dust fish in flour and shake off any excess.";
    const serveText =
      "Serve: Season to taste with salt and pepper. Ladle into bowls. Top with 1 or 2 slices of cheesy toast.";
    const recipeInput: ConvertibleRecipe = {
      title: "Basic fish and chips",
      servings: 4,
      ingredients: [ingredient("flour", 200, "g"), ingredient("fish", 4, "")],
      steps: [dustText, serveText],
    };
    const { fetchImpl } = queueFetch([
      completion(
        JSON.stringify({
          steps: [ai(0, dustText, "manual_offmachine"), ai(1, serveText, "manual_offmachine")],
        })
      ),
      completion(
        JSON.stringify({
          corrections: [
            {
              stepIndex: 0,
              techniqueId: "mix_combine",
              timeSec: 20,
              reason: "Dusting is mixing.",
            },
            {
              stepIndex: 1,
              techniqueId: "mix_combine",
              timeSec: 20,
              reason: "Seasoning is mixing.",
            },
          ],
        })
      ),
    ]);
    const result = await convertRecipe({
      recipe: recipeInput,
      model: "TM7",
      settings: reviewerSettings(),
      apiKey: "key",
      fetchImpl,
    });
    assert.equal(result.steps[0]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[1]!.techniqueId, "manual_offmachine");
    assert.equal(result.steps[0]!.timeSec, undefined);
    assert.equal(result.steps[1]!.timeSec, undefined);
    assert.deepEqual(result.reviewer.changes, []);
  });
});

describe("Thermomix reviewer flexible converted steps (B22)", () => {
  it("preserves combined sourceStepIndexes, moved prep and metric text while reviewing settings", () => {
    const combinedRecipe: ConvertibleRecipe = {
      title: "Broccoli soup",
      servings: 4,
      ingredients: [
        { quantity: 300, unit: "g", name: "broccoli florets" },
        { quantity: 40, unit: "g", name: "unsalted butter" },
        { quantity: 500, unit: "ml", name: "vegetable stock" },
      ],
      steps: [
        "Add the stock and bring to the boil.",
        "Simmer for 10 minutes.",
        "Chop the broccoli into florets.",
        "Add the broccoli and stir in the butter.",
      ],
    };
    const draftSteps = [
      {
        stepIndex: 0,
        text: "Chop the broccoli and set aside.",
        sourceStepIndexes: [2],
        reordered: true,
        techniqueId: "chop_coarse",
        timeSec: 5,
        speed: "5",
        reverse: false,
        flags: [],
      },
      {
        stepIndex: 1,
        text: "Add 500 ml stock, bring to the boil and simmer for 10 minutes.",
        sourceStepIndexes: [0, 1],
        techniqueId: "simmer",
        timeSec: 600,
        temperature: 100,
        speed: "1",
        reverse: true,
        flags: [],
      },
      {
        stepIndex: 2,
        text: "Add the broccoli and stir in 40 g butter.",
        sourceStepIndexes: [3],
        techniqueId: "mix_combine",
        timeSec: 20,
        speed: "3",
        reverse: false,
        flags: [],
      },
    ];
    const proposals = validateReviewerOutput(
      {
        corrections: [
          {
            stepIndex: 0,
            techniqueId: "not_a_technique",
            timeSec: null,
            temperature: null,
            speed: null,
            reverse: null,
            mode: null,
            accessory: null,
            note: null,
            subSteps: null,
            reason: "Unknown technique must be dropped without dropping the step.",
          },
          {
            stepIndex: 1,
            techniqueId: null,
            timeSec: null,
            temperature: null,
            speed: null,
            reverse: null,
            mode: null,
            accessory: null,
            note: "Simmer gently at 100 °C, reverse, speed 1.",
            subSteps: null,
            reason: "Clear note.",
          },
        ],
      },
      3
    );
    const applied = applyReviewerCorrections("TM7", combinedRecipe, draftSteps, proposals);
    assert.equal(applied.steps.length, 3);
    assert.deepEqual(applied.steps[0]!.sourceStepIndexes, [2]);
    assert.equal(applied.steps[0]!.reordered, true);
    assert.equal(applied.steps[0]!.text, "Chop the broccoli and set aside.");
    assert.deepEqual(applied.steps[1]!.sourceStepIndexes, [0, 1]);
    assert.equal(
      applied.steps[1]!.text,
      "Add 500 ml stock, bring to the boil and simmer for 10 minutes."
    );
    assert.equal(applied.steps[1]!.note, "Simmer gently at 100 °C, reverse, speed 1.");
    assert.deepEqual(applied.steps[2]!.sourceStepIndexes, [3]);
    assert.equal(applied.steps[2]!.text, "Add the broccoli and stir in 40 g butter.");
    assert.equal(
      applied.changes.some((change) => change.stepIndex === 1 && change.fields.includes("note")),
      true
    );
  });
});

describe("WAN-43 reviewer reconciliation pairing", () => {
  const base = {
    techniqueId: "simmer" as const,
    timeSec: 300,
    temperature: 100,
    speed: "1",
    flags: [],
  };

  it("keeps WAN-41 index pairing when the step count is unchanged", () => {
    const draft = [
      {
        ...base,
        stepIndex: 0,
        sourceStepIndexes: [0],
        text: "Simmer for 5 minutes, then blend the soup until smooth.",
      },
      {
        ...base,
        stepIndex: 1,
        sourceStepIndexes: [1],
        text: "Stir through the cream and reheat gently.",
        speed: "2",
      },
    ];
    const final = [
      {
        ...draft[0]!,
        sourceStepIndexes: [0, 1],
        text: "Reviewer rewrote the simmer step.",
      },
      {
        ...draft[1]!,
        sourceStepIndexes: [1],
        text: "Blend the soup 30 sec, gradually increasing to speed 8, then stir through the cream.",
      },
    ];
    const result = reconcileReviewerChanges(draft, final, []);
    assert.equal(result.steps.length, 2);
    assert.equal(result.steps[0]!.text, draft[0]!.text);
    assert.equal(result.steps[1]!.text, draft[1]!.text);
    assert.deepEqual(result.steps[0]!.sourceStepIndexes, [0]);
  });

  it("pairs by source steps when inserted steps shift the indexes", () => {
    const draft = [
      {
        ...base,
        stepIndex: 0,
        sourceStepIndexes: [0],
        text: "Mix the dough.",
        techniqueId: "knead_dough" as const,
      },
      {
        ...base,
        stepIndex: 1,
        sourceStepIndexes: [1],
        text: "Do stretch-and-fold set 1 of 3 in the bowl: knead for 30 sec in Dough mode to develop the dough.",
      },
      {
        ...base,
        stepIndex: 2,
        sourceStepIndexes: [1],
        text: "Rest the dough in the bowl with the lid on for 40–50 min (rest 1 of 2).",
      },
    ];
    const final = [
      { ...draft[0]!, stepIndex: 0 },
      {
        ...base,
        stepIndex: 1,
        sourceStepIndexes: [2],
        text: "Let the dough rise.",
      },
      { ...draft[1]!, stepIndex: 2, text: "Reviewer changed set 1." },
      { ...draft[2]!, stepIndex: 3 },
    ];
    const result = reconcileReviewerChanges(draft, final, []);
    const texts = result.steps.map((step) => step.text);
    assert.equal(texts.filter((text) => text === draft[1]!.text).length, 1);
    assert.equal(texts.includes("Reviewer changed set 1."), false);
    assert.equal(new Set(texts).size, texts.length);
    assert.equal(texts.includes("Let the dough rise."), true);
  });
});
