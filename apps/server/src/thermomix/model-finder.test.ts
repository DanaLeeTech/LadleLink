import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THERMOMIX_SETTINGS,
  MODEL_FINDER_EST_INPUT_TOKENS,
  MODEL_FINDER_EST_OUTPUT_TOKENS,
  THERMOMIX_DEFAULT_MODELS,
  THERMOMIX_PRICE_DATE_LABEL,
  THERMOMIX_PROVIDER_BASE_URLS,
  THERMOMIX_PROVIDER_CANDIDATES,
  THERMOMIX_PROVIDER_KEY_URLS,
  THERMOMIX_PROVIDER_LABELS,
  THERMOMIX_PROVIDERS,
  THERMOMIX_STATIC_MODEL_PRICES,
  estimateModelFinderCostUsd,
  estimateModelFinderPairs,
  modelFinderStage2PairCount,
  modelFinderTotalPairCount,
  orderModelFinderResult,
  planModelFinderStage2Pairs,
  sortModelFinderRows,
  thermomixModelFinderCandidates,
  type ThermomixModelFinderRow,
  type ThermomixProvider,
} from "@ladlelink/types";
import {
  candidatePairs,
  estimateModelFinder,
  loadModelFinderRecipes,
  resolveModelFinder,
  runModelFinder,
} from "./model-finder.js";

function row(
  converter: string,
  overrides: Partial<ThermomixModelFinderRow> = {}
): ThermomixModelFinderRow {
  return {
    converter,
    reviewer: converter,
    qualityScore: 50,
    costUsd: 0.01,
    seconds: 1,
    failures: 0,
    recipes: 3,
    ...overrides,
  };
}

describe("Find best models ordering", () => {
  it("orders by quality score descending with 100 first", () => {
    const rows = [
      row("low", { qualityScore: 70 }),
      row("perfect", { qualityScore: 100 }),
      row("mid", { qualityScore: 90 }),
    ];
    assert.deepEqual(
      sortModelFinderRows(rows).map((item) => item.converter),
      ["perfect", "mid", "low"]
    );
  });

  it("breaks score ties by cost ascending, with zero known and unknown costs last", () => {
    const rows = [
      row("unknown", { costUsd: null }),
      row("expensive", { costUsd: 0.02 }),
      row("free", { costUsd: 0 }),
      row("cheap", { costUsd: 0.0005 }),
    ];
    assert.deepEqual(
      sortModelFinderRows(rows).map((item) => item.converter),
      ["free", "cheap", "expensive", "unknown"]
    );
  });

  it("uses time ascending as the final tiebreak, including among unknown costs", () => {
    const rows = [
      row("slow", { costUsd: 0.01, seconds: 2 }),
      row("fast", { costUsd: 0.01, seconds: 1 }),
      row("middle", { costUsd: 0.01, seconds: 1.5 }),
      row("unknown-slow", { costUsd: null, seconds: 4 }),
      row("unknown-fast", { costUsd: null, seconds: 3 }),
    ];
    assert.deepEqual(
      sortModelFinderRows(rows).map((item) => item.converter),
      ["fast", "middle", "slow", "unknown-fast", "unknown-slow"]
    );
  });

  it("makes the first ordered row the recommendation, even when it has failures", () => {
    const legacy = orderModelFinderResult({
      rows: [
        row("flaky", {
          qualityScore: 100,
          costUsd: 0.02,
          seconds: 3,
          failures: 2,
        }),
        row("clean", { qualityScore: 90, costUsd: 0.01, seconds: 1 }),
      ],
      recommended: { converter: "clean", reviewer: "clean" },
      recipes: 3,
    });
    assert.equal(legacy.rows[0]?.converter, "flaky");
    assert.deepEqual(legacy.recommended, { converter: "flaky", reviewer: "flaky" });
  });

  it("keeps the input order for exact ties and does not mutate rows", () => {
    const rows = [row("first"), row("second"), row("third")];
    const snapshot = JSON.stringify(rows);
    const sorted = sortModelFinderRows(rows);
    assert.deepEqual(
      sorted.map((item) => item.converter),
      ["first", "second", "third"]
    );
    assert.equal(JSON.stringify(rows), snapshot);
  });

  it("restores old unsorted results with a fresh first-row recommendation", () => {
    const ordered = orderModelFinderResult({
      rows: [
        row("old-pick", {
          qualityScore: 80,
          costUsd: 0,
          seconds: 5,
          failures: 3,
        }),
        row("best", { qualityScore: 95, costUsd: 0.01, seconds: 2 }),
        row("tied-cheap", { qualityScore: 95, costUsd: 0.005, seconds: 2 }),
      ],
      recommended: { converter: "old-pick", reviewer: "old-pick" },
      recipes: 3,
    });
    assert.deepEqual(
      ordered.rows.map((item) => item.converter),
      ["tied-cheap", "best", "old-pick"]
    );
    assert.deepEqual(ordered.recommended, {
      converter: "tied-cheap",
      reviewer: "tied-cheap",
    });
  });

  it("keeps no recommendation when there are no results", () => {
    const ordered = orderModelFinderResult({
      rows: [],
      recommended: { converter: "stale", reviewer: "stale" },
      recipes: 3,
    });
    assert.deepEqual(ordered.rows, []);
    assert.equal(ordered.recommended, null);
  });

  it("runs an empty candidate list without AI calls and recommends nothing", async () => {
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      throw new Error("must not call AI");
    }) as typeof fetch;
    const result = await runModelFinder(
      {
        ...DEFAULT_THERMOMIX_SETTINGS,
        aiProvider: "openai-compatible",
        aiBaseUrl: "http://mock.test/v1",
        aiModel: "",
        reviewer: { ...DEFAULT_THERMOMIX_SETTINGS.reviewer, enabled: true, model: "" },
      },
      "test-key",
      null,
      fetchImpl
    );
    assert.equal(calls, 0);
    assert.deepEqual(result.rows, []);
    assert.equal(result.recommended, null);
  });
});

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

describe("Find best models two-stage plan and estimate", () => {
  it("plans stage 2 from the top three ranked converters with two best other reviewers", () => {
    const rows = [
      row("a", { qualityScore: 90, costUsd: 0.5 }),
      row("b", { qualityScore: 90, costUsd: 0.1 }),
      row("c", { qualityScore: 90, costUsd: 0.2 }),
      row("d", { qualityScore: 100, costUsd: 0.05 }),
      row("e", { qualityScore: 80, costUsd: 0 }),
    ];
    const pairs = planModelFinderStage2Pairs(
      rows,
      rows.map((item) => item.converter)
    );
    assert.deepEqual(pairs, [
      { converter: "d", reviewer: "b" },
      { converter: "d", reviewer: "c" },
      { converter: "b", reviewer: "d" },
      { converter: "b", reviewer: "c" },
      { converter: "c", reviewer: "d" },
      { converter: "c", reviewer: "b" },
    ]);
    assert.ok(pairs.every((pair) => pair.converter !== pair.reviewer));
    assert.equal(new Set(pairs.map((pair) => `${pair.converter}|${pair.reviewer}`)).size, 6);
  });

  it("handles 0, 1 and 2 candidates without self pairs in stage 2", () => {
    assert.deepEqual(planModelFinderStage2Pairs([], []), []);
    assert.deepEqual(planModelFinderStage2Pairs([row("a")], ["a"]), []);
    const two = planModelFinderStage2Pairs([row("a", { qualityScore: 90 }), row("b")], ["a", "b"]);
    assert.deepEqual(two, [
      { converter: "a", reviewer: "b" },
      { converter: "b", reviewer: "a" },
    ]);
    assert.equal(modelFinderStage2PairCount(0), 0);
    assert.equal(modelFinderStage2PairCount(1), 0);
    assert.equal(modelFinderStage2PairCount(2), 2);
    assert.equal(modelFinderStage2PairCount(3), 6);
    assert.equal(modelFinderStage2PairCount(6), 6);
    assert.equal(modelFinderTotalPairCount(6), 12);
  });

  it("dedupes repeated candidates and never produces converter == reviewer", () => {
    const pairs = planModelFinderStage2Pairs(
      [row("a"), row("b"), row("c"), row("d")],
      ["a", "b", "c", "d", "a", "b"]
    );
    assert.equal(pairs.length, 6);
    assert.equal(new Set(pairs.map((pair) => `${pair.converter}|${pair.reviewer}`)).size, 6);
    assert.ok(pairs.every((pair) => pair.converter !== pair.reviewer));
  });

  it("counts both stages in the pre-run estimate", () => {
    for (const [count, totalPairs, calls] of [
      [0, 0, 0],
      [1, 1, 6],
      [2, 4, 24],
      [3, 9, 54],
      [6, 12, 72],
    ] as const) {
      const candidates = Array.from({ length: count }, (_, index) => `m${index}`);
      const pairs = estimateModelFinderPairs(candidates);
      assert.equal(pairs.length, totalPairs, `pairs for ${count}`);
      assert.equal(pairs.length * 3 * 2, calls, `calls for ${count}`);
      assert.ok(pairs.slice(0, count).every((pair) => pair.converter === pair.reviewer));
      assert.ok(pairs.slice(count).every((pair) => pair.converter !== pair.reviewer));
    }
    const six = estimateModelFinderPairs(["a", "b", "c", "d", "e", "f"]);
    assert.equal(six.filter((pair) => pair.converter !== pair.reviewer).length, 6);
    assert.equal(six.length, 12);
  });

  it("prices stage 2 at the most expensive possible mixed pair", () => {
    const rates = new Map([
      ["a", { input: 1, output: 0 }],
      ["b", { input: 2, output: 0 }],
      ["c", { input: 10, output: 0 }],
    ]);
    const singleCall = (input: number) => 3 * MODEL_FINDER_EST_INPUT_TOKENS * input;
    const expected =
      2 * (singleCall(1) + singleCall(2) + singleCall(10)) + 6 * (singleCall(10) + singleCall(2));
    assert.equal(estimateModelFinderCostUsd(["a", "b", "c"], 3, rates), expected);
    const withOutput = new Map([["a", { input: 0, output: 1 }]]);
    assert.equal(
      estimateModelFinderCostUsd(["a"], 3, withOutput),
      2 * 3 * MODEL_FINDER_EST_OUTPUT_TOKENS
    );
    const six = new Map([
      ["a", { input: 1, output: 0 }],
      ["b", { input: 2, output: 0 }],
      ["c", { input: 3, output: 0 }],
      ["d", { input: 10, output: 0 }],
      ["e", { input: 20, output: 0 }],
      ["f", { input: 30, output: 0 }],
    ]);
    const sixExpected =
      2 * (27000 + 54000 + 81000 + 270000 + 540000 + 810000) +
      6 * (3 * MODEL_FINDER_EST_INPUT_TOKENS * 30 + 3 * MODEL_FINDER_EST_INPUT_TOKENS * 20);
    assert.equal(estimateModelFinderCostUsd(["a", "b", "c", "d", "e", "f"], 3, six), sixExpected);
    assert.equal(
      estimateModelFinderCostUsd(["a", "missing"], 3, new Map([["a", { input: 1, output: 0 }]])),
      null
    );
    assert.equal(estimateModelFinderCostUsd(["a"], 3, new Map()), null);
  });

  it("estimates abacus runs with both stages and no chat calls", async () => {
    let chatCalls = 0;
    const fetchImpl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return new Response(
          JSON.stringify({
            data: [
              { id: "gpt-4.1-mini", input_token_rate: "1", output_token_rate: "0" },
              { id: "gpt-4o-mini", input_token_rate: "2", output_token_rate: "0" },
              { id: "gpt-5.4-nano", input_token_rate: "3", output_token_rate: "0" },
              { id: "gemini-3.1-flash-lite", input_token_rate: "10", output_token_rate: "0" },
              { id: "zai-org/GLM-5.3-Flash", input_token_rate: "20", output_token_rate: "0" },
              {
                id: "deepseek-ai/DeepSeek-V4.1-Flash-1214",
                input_token_rate: "30",
                output_token_rate: "0",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      chatCalls += 1;
      throw new Error("estimate must not call the AI");
    }) as typeof fetch;
    const estimate = await estimateModelFinder(
      {
        ...DEFAULT_THERMOMIX_SETTINGS,
        aiProvider: "abacus",
        aiModel: "gpt-4.1-mini",
        reviewer: { ...DEFAULT_THERMOMIX_SETTINGS.reviewer, enabled: true, model: "gpt-4o-mini" },
      },
      "test-key",
      fetchImpl
    );
    assert.equal(chatCalls, 0);
    assert.equal(estimate.recipes, 3);
    assert.equal(estimate.pairs.length, 12);
    assert.equal(estimate.calls, 72);
    assert.equal(estimate.pairs.filter((pair) => pair.converter !== pair.reviewer).length, 6);
    assert.equal(estimate.estimatedCostUsd, 11664000);
  });
});

function mockAiFetch(options: {
  rates?: Record<string, { input: number; output: number }>;
  chatModels?: Record<string, "pass" | "fail">;
  calls?: Array<{ model: string; schema: string }>;
}): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith("/models")) {
      return new Response(JSON.stringify({ error: "not supported" }), { status: 404 });
    }
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const schema = String(body.response_format?.json_schema?.name ?? "");
    if (options.calls) options.calls.push({ model: String(body.model ?? ""), schema });
    if (options.chatModels && options.chatModels[body.model] === "fail") {
      return new Response(JSON.stringify({ error: { message: "mock model failure" } }), {
        status: 500,
        headers: { "content-type": "application/json" },
      });
    }
    const content =
      schema === "thermomix_review"
        ? JSON.stringify({ corrections: [] })
        : JSON.stringify({ steps: [] });
    return new Response(
      JSON.stringify({
        model: body.model,
        choices: [{ message: { content } }],
        usage:
          schema === "thermomix_review"
            ? { prompt_tokens: 100, completion_tokens: 10 }
            : { prompt_tokens: 1000, completion_tokens: 10 },
      }),
      { status: 200, headers: { "content-type": "application/json" } }
    );
  }) as typeof fetch;
}

describe("Find best models two-stage runs", () => {
  const abacusSettings = {
    ...DEFAULT_THERMOMIX_SETTINGS,
    aiProvider: "abacus" as const,
    aiModel: "gpt-4.1-mini",
    reviewer: { ...DEFAULT_THERMOMIX_SETTINGS.reviewer, enabled: true, model: "gpt-4o-mini" },
  };
  const abacusModels = [
    "gpt-4.1-mini",
    "gpt-4o-mini",
    "gpt-5.4-nano",
    "gemini-3.1-flash-lite",
    "zai-org/GLM-5.3-Flash",
    "deepseek-ai/DeepSeek-V4.1-Flash-1214",
  ];
  const abacusRates = Object.fromEntries(
    abacusModels.map((model, index) => [model, { input: [1, 2, 4, 8, 16, 32][index], output: 0 }])
  );
  const mockRatesFetch = (calls?: Array<{ model: string; schema: string }>) => {
    const base = mockAiFetch({ calls });
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/models")) {
        return new Response(
          JSON.stringify({
            data: abacusModels.map((id) => ({
              id,
              input_token_rate: String(abacusRates[id as keyof typeof abacusRates].input),
              output_token_rate: "0",
            })),
          }),
          { status: 200, headers: { "content-type": "application/json" } }
        );
      }
      return base(input, init);
    }) as typeof fetch;
  };

  it("runs stage 2 mixed pairs, uses each role's model and ranks both stages together", async () => {
    const calls: Array<{ model: string; schema: string }> = [];
    const progress: Array<{ completed: number; total: number }> = [];
    const result = await runModelFinder(
      abacusSettings,
      "test-key",
      "reviewer-key",
      mockRatesFetch(calls),
      (item) => progress.push(item)
    );
    assert.equal(result.rows.length, 12);
    assert.equal(calls.length, 72);
    const mixed = result.rows.filter((item) => item.converter !== item.reviewer);
    assert.equal(mixed.length, 6);
    assert.equal(new Set(result.rows.map((item) => `${item.converter}|${item.reviewer}`)).size, 12);
    assert.ok(mixed.every((item) => abacusModels.slice(0, 3).includes(item.converter)));
    assert.ok(mixed.every((item) => abacusModels.slice(0, 3).includes(item.reviewer)));
    const expectedPairs = [
      { converter: "gpt-4.1-mini", reviewer: "gpt-4.1-mini", costUsd: 3300 },
      { converter: "gpt-4.1-mini", reviewer: "gpt-4o-mini", costUsd: 3600 },
      { converter: "gpt-4.1-mini", reviewer: "gpt-5.4-nano", costUsd: 4200 },
      { converter: "gpt-4o-mini", reviewer: "gpt-4.1-mini", costUsd: 6300 },
      { converter: "gpt-4o-mini", reviewer: "gpt-4o-mini", costUsd: 6600 },
      { converter: "gpt-4o-mini", reviewer: "gpt-5.4-nano", costUsd: 7200 },
      { converter: "gpt-5.4-nano", reviewer: "gpt-4.1-mini", costUsd: 12300 },
      { converter: "gpt-5.4-nano", reviewer: "gpt-4o-mini", costUsd: 12600 },
      { converter: "gpt-5.4-nano", reviewer: "gpt-5.4-nano", costUsd: 13200 },
    ];
    const cheapRows = result.rows.slice(0, expectedPairs.length);
    assert.deepEqual(
      cheapRows.map((item) => ({
        converter: item.converter,
        reviewer: item.reviewer,
        costUsd: item.costUsd,
      })),
      expectedPairs
    );
    assert.ok(
      result.rows.slice(expectedPairs.length).every((item) => item.converter === item.reviewer)
    );
    assert.deepEqual(result.recommended, {
      converter: result.rows[0].converter,
      reviewer: result.rows[0].reviewer,
    });
    assert.equal(progress[0]?.total, 36);
    assert.ok(progress.every((item) => item.total === 36));
    assert.deepEqual(progress[progress.length - 1], { completed: 36, total: 36 });
    assert.deepEqual(progress[progress.length - 2], { completed: 36, total: 36 });
    for (let index = 1; index < progress.length - 1; index += 1) {
      assert.ok(progress[index].completed >= progress[index - 1].completed);
    }
    const expectedRunOrder = [
      ...abacusModels.map((model) => ({ converter: model, reviewer: model })),
      { converter: "gpt-4.1-mini", reviewer: "gpt-4o-mini" },
      { converter: "gpt-4.1-mini", reviewer: "gpt-5.4-nano" },
      { converter: "gpt-4o-mini", reviewer: "gpt-4.1-mini" },
      { converter: "gpt-4o-mini", reviewer: "gpt-5.4-nano" },
      { converter: "gpt-5.4-nano", reviewer: "gpt-4.1-mini" },
      { converter: "gpt-5.4-nano", reviewer: "gpt-4o-mini" },
    ];
    assert.equal(expectedRunOrder.length, 12);
    for (let pairIndex = 0; pairIndex < expectedRunOrder.length; pairIndex += 1) {
      const pair = expectedRunOrder[pairIndex];
      const chunk = calls.slice(pairIndex * 6, pairIndex * 6 + 6);
      assert.equal(chunk.length, 6);
      for (let index = 0; index < 3; index += 1) {
        assert.deepEqual(chunk[index * 2], {
          model: pair.converter,
          schema: "thermomix_conversion",
        });
        assert.deepEqual(chunk[index * 2 + 1], {
          model: pair.reviewer,
          schema: "thermomix_review",
        });
      }
    }
  });

  it("handles one and two candidates and finishes progress at total", async () => {
    const oneCalls: Array<{ model: string; schema: string }> = [];
    const oneProgress: Array<{ completed: number; total: number }> = [];
    const one = await runModelFinder(
      {
        ...DEFAULT_THERMOMIX_SETTINGS,
        aiProvider: "openai-compatible",
        aiBaseUrl: "http://mock.test/v1",
        aiModel: "only",
        reviewer: { ...DEFAULT_THERMOMIX_SETTINGS.reviewer, enabled: true, model: "only" },
      },
      "key",
      null,
      mockAiFetch({ calls: oneCalls }),
      (item) => oneProgress.push(item)
    );
    assert.deepEqual(
      one.rows.map((item) => [item.converter, item.reviewer]),
      [["only", "only"]]
    );
    assert.equal(oneCalls.length, 6);
    assert.equal(oneProgress[0]?.total, 3);
    assert.deepEqual(oneProgress[oneProgress.length - 1], { completed: 3, total: 3 });

    const twoCalls: Array<{ model: string; schema: string }> = [];
    const two = await runModelFinder(
      {
        ...DEFAULT_THERMOMIX_SETTINGS,
        aiProvider: "openai-compatible",
        aiBaseUrl: "http://mock.test/v1",
        aiModel: "a",
        reviewer: { ...DEFAULT_THERMOMIX_SETTINGS.reviewer, enabled: true, model: "b" },
      },
      "key",
      null,
      mockAiFetch({ calls: twoCalls })
    );
    assert.equal(two.rows.length, 4);
    assert.equal(twoCalls.length, 24);
    assert.ok(two.rows.some((item) => item.converter === "a" && item.reviewer === "b"));
    assert.ok(two.rows.some((item) => item.converter === "b" && item.reviewer === "a"));
    assert.equal(new Set(two.rows.map((item) => `${item.converter}|${item.reviewer}`)).size, 4);
  });

  it("records failures and unknown cost without duplicate calls", async () => {
    const calls: Array<{ model: string; schema: string }> = [];
    const result = await runModelFinder(
      {
        ...DEFAULT_THERMOMIX_SETTINGS,
        aiProvider: "openai-compatible",
        aiBaseUrl: "http://mock.test/v1",
        aiModel: "ok",
        reviewer: { ...DEFAULT_THERMOMIX_SETTINGS.reviewer, enabled: true, model: "bad" },
      },
      "key",
      null,
      mockAiFetch({ calls, chatModels: { bad: "fail" } })
    );
    assert.ok(calls.length > 0 && calls.length <= 24);
    assert.equal(result.rows.length, 4);
    assert.equal(new Set(result.rows.map((item) => `${item.converter}|${item.reviewer}`)).size, 4);
    assert.ok(result.rows.every((item) => item.costUsd === null));
    const failed = result.rows.find((item) => item.converter === "bad" && item.reviewer === "bad");
    assert.equal(failed?.failures, 3);
    assert.equal(failed?.qualityScore, 0);
    assert.equal(result.recommended?.converter, result.rows[0].converter);
  });
});

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const LIVE_PROVIDERS: readonly ThermomixProvider[] = ["openrouter", "abacus"];
const STATIC_PROVIDERS: readonly ThermomixProvider[] = THERMOMIX_PROVIDERS.filter(
  (provider) =>
    provider !== "openrouter" && provider !== "abacus" && provider !== "openai-compatible"
);

function settingsFor(provider: ThermomixProvider) {
  if (provider === "openai-compatible") {
    return {
      ...DEFAULT_THERMOMIX_SETTINGS,
      aiProvider: provider,
      aiModel: "compat-a",
      aiBaseUrl: "http://compat.test/v1",
      reviewer: {
        ...DEFAULT_THERMOMIX_SETTINGS.reviewer,
        enabled: true,
        provider,
        model: "compat-b",
        baseUrl: "http://compat.test/v1",
      },
    };
  }
  const model = THERMOMIX_DEFAULT_MODELS[provider];
  return {
    ...DEFAULT_THERMOMIX_SETTINGS,
    aiProvider: provider,
    aiModel: model,
    aiBaseUrl: "",
    reviewer: {
      ...DEFAULT_THERMOMIX_SETTINGS.reviewer,
      enabled: true,
      provider,
      model,
      baseUrl: "",
    },
  };
}

function staticRatesFor(
  provider: ThermomixProvider
): Map<string, { input: number; output: number }> {
  const rates = new Map<string, { input: number; output: number }>();
  const table = THERMOMIX_STATIC_MODEL_PRICES[provider];
  if (!table) return rates;
  for (const [model, price] of Object.entries(table)) {
    rates.set(model, { input: price.input / 1_000_000, output: price.output / 1_000_000 });
  }
  return rates;
}

describe("Provider catalogue", () => {
  it("lists the providers in popularity order with labels, base URLs, defaults and key links", () => {
    assert.deepEqual(
      [...THERMOMIX_PROVIDERS],
      [
        "openai",
        "gemini",
        "anthropic",
        "xai",
        "deepseek",
        "openrouter",
        "mistral",
        "groq",
        "together",
        "fireworks",
        "abacus",
        "openai-compatible",
      ]
    );
    assert.equal(THERMOMIX_PROVIDER_LABELS.openai, "OpenAI");
    assert.equal(THERMOMIX_PROVIDER_LABELS.gemini, "Google Gemini");
    assert.equal(THERMOMIX_PROVIDER_LABELS.anthropic, "Anthropic");
    assert.equal(THERMOMIX_PROVIDER_LABELS.xai, "xAI Grok");
    assert.equal(THERMOMIX_PROVIDER_LABELS.deepseek, "DeepSeek");
    assert.equal(THERMOMIX_PROVIDER_LABELS.openrouter, "OpenRouter");
    assert.equal(THERMOMIX_PROVIDER_LABELS.mistral, "Mistral");
    assert.equal(THERMOMIX_PROVIDER_LABELS.groq, "Groq");
    assert.equal(THERMOMIX_PROVIDER_LABELS.together, "Together AI");
    assert.equal(THERMOMIX_PROVIDER_LABELS.fireworks, "Fireworks");
    assert.equal(THERMOMIX_PROVIDER_LABELS.abacus, "Abacus.AI");
    assert.equal(
      THERMOMIX_PROVIDER_BASE_URLS.gemini,
      "https://generativelanguage.googleapis.com/v1beta/openai"
    );
    for (const provider of THERMOMIX_PROVIDERS) {
      assert.ok(THERMOMIX_PROVIDER_LABELS[provider].length > 0, provider);
      assert.ok(THERMOMIX_DEFAULT_MODELS[provider].length > 0, provider);
      if (provider === "openai-compatible") {
        assert.equal(THERMOMIX_PROVIDER_BASE_URLS[provider], "");
        assert.equal(THERMOMIX_PROVIDER_KEY_URLS[provider], "");
      } else {
        assert.match(THERMOMIX_PROVIDER_BASE_URLS[provider], /^https:\/\//, provider);
        assert.match(THERMOMIX_PROVIDER_KEY_URLS[provider], /^https:\/\//, provider);
      }
    }
    assert.equal(THERMOMIX_PRICE_DATE_LABEL, "Prices as of 2 January 2027");
  });

  it("gives every provider up to six unique curated candidates including current models", () => {
    for (const provider of THERMOMIX_PROVIDERS) {
      const curated = THERMOMIX_PROVIDER_CANDIDATES[provider];
      assert.ok(curated.length <= 6, provider);
      assert.equal(new Set(curated).size, curated.length, provider);
      if (provider === "openai-compatible") {
        assert.deepEqual([...curated], []);
      } else {
        assert.ok(curated.length > 0, provider);
      }
      const table = THERMOMIX_STATIC_MODEL_PRICES[provider];
      if (table) {
        for (const model of curated) assert.ok(table[model], `${provider} ${model} priced`);
      }
      const withCurrent = thermomixModelFinderCandidates(provider, [
        "current-converter",
        "current-reviewer",
      ]);
      assert.ok(withCurrent.length <= 6, provider);
      assert.equal(new Set(withCurrent).size, withCurrent.length, provider);
      assert.ok(withCurrent.includes("current-converter"), provider);
      assert.ok(withCurrent.includes("current-reviewer"), provider);
    }
    assert.deepEqual(
      thermomixModelFinderCandidates("openai-compatible", ["b", "a", "a", " ", null]),
      ["b", "a"]
    );
    const openAi = thermomixModelFinderCandidates("openai", ["custom-a", "custom-b"]);
    assert.ok(openAi.includes("custom-a") && openAi.includes("custom-b"));
    assert.equal(openAi.length, 6);
  });

  it("curates valid OpenRouter and Fireworks catalogue IDs", () => {
    assert.deepEqual(
      [...THERMOMIX_PROVIDER_CANDIDATES.openrouter],
      [
        "openai/gpt-4o-mini",
        "openai/gpt-5-mini",
        "google/gemini-2.5-flash-lite",
        "anthropic/claude-haiku-4.5",
        "deepseek/deepseek-v4.1-flash",
        "x-ai/grok-4.3",
      ]
    );
    assert.deepEqual(
      [...THERMOMIX_PROVIDER_CANDIDATES.fireworks],
      [
        "accounts/fireworks/models/deepseek-v4p1-flash",
        "accounts/fireworks/models/glm-5p3-flash",
        "accounts/fireworks/models/qwen3p8-27b",
      ]
    );
  });

  it("keeps the exact 2 January 2027 static prices per 1M tokens", () => {
    const expected: Record<string, Record<string, [number, number]>> = {
      openai: {
        "gpt-6-luna": [0.1, 0.5],
        "gpt-4o-mini": [0.15, 0.6],
        "gpt-4.1-mini": [0.4, 1.6],
        "gpt-4.1-nano": [0.1, 0.4],
        "gpt-5-nano": [0.05, 0.4],
        "gpt-5-mini": [0.25, 2],
        "gpt-5.4-nano": [0.2, 1.25],
        "gpt-5.4-mini": [0.75, 4.5],
      },
      gemini: {
        "gemini-2.5-flash-lite": [0.1, 0.4],
        "gemini-3.1-flash-lite": [0.25, 1.5],
        "gemini-3.5-flash-lite": [0.3, 2.5],
        "gemini-helium": [1.5, 7.5],
        "gemini-4-hydrogen": [1.5, 7.5],
        "gemini-3.8-flash": [1.5, 7.5],
      },
      anthropic: {
        "claude-haiku-5-5": [0.1, 0.5],
        "claude-haiku-4.5": [1, 5],
        "claude-sonnet-5-6": [2, 10],
      },
      xai: {
        "grok-4.7": [2, 6],
        "grok-4.3": [1.25, 2.5],
        "grok-4.20": [1.25, 2.5],
      },
      deepseek: {
        "deepseek-flash": [0.3, 1.2],
        "deepseek-v4-pro": [1.32, 3.96],
      },
      mistral: {
        "mistral-5-nano": [0.105, 0.3],
        "mistral-5-flash": [0.21, 0.6],
      },
      groq: {
        "openai/gpt-oss-20b": [0.17, 0.36],
        "openai/gpt-oss-120b": [0.33, 0.71],
        "qwen/qwen3.8-27b": [0.8, 4],
      },
      together: {
        "deepseek-ai/DeepSeek-V4.1-Flash-1214": [0.24, 0.96],
        "MiniMaxAI/MiniMax-M3.1-Flash": [0.15, 0.6],
        "zai-org/GLM-5.3-Flash": [0.15, 0.5],
        "Qwen/Qwen3.5-9B": [0.17, 0.25],
      },
      fireworks: {
        "accounts/fireworks/models/deepseek-v4p1-flash": [0.15, 0.6],
        "accounts/fireworks/models/glm-5p3-flash": [0.15, 0.5],
        "accounts/fireworks/models/qwen3p8-27b": [0.35, 1.5],
      },
    };
    assert.deepEqual(
      Object.fromEntries(
        Object.entries(THERMOMIX_STATIC_MODEL_PRICES).map(([provider, table]) => [
          provider,
          Object.fromEntries(
            Object.entries(table ?? {}).map(([model, price]) => [
              model,
              [price.input, price.output],
            ])
          ),
        ])
      ),
      expected
    );
  });
});

describe("Provider model catalog and estimates", () => {
  it("queries each provider's /models endpoint with the right auth and drops inaccessible candidates", async () => {
    for (const provider of THERMOMIX_PROVIDERS) {
      const settings = settingsFor(provider);
      const current =
        provider === "openai-compatible"
          ? ["compat-a", "compat-b"]
          : [settings.aiModel, settings.reviewer.model];
      const candidates = thermomixModelFinderCandidates(provider, current);
      const accessible = [candidates[0]!, candidates[candidates.length - 1]!];
      const requests: Array<{ url: string; headers: Headers }> = [];
      const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
        requests.push({ url: String(input), headers: new Headers(init?.headers) });
        return jsonResponse({
          data: ["unrelated-model", ...new Set(accessible)].map((id) => ({ id })),
        });
      }) as typeof fetch;
      const resolved = await resolveModelFinder(settings, "secret-key", fetchImpl);
      assert.deepEqual(resolved.candidates, accessible, provider);
      assert.equal(requests.length, 1, provider);
      const expectedUrl =
        provider === "anthropic"
          ? "https://api.anthropic.com/v1/models"
          : provider === "openai-compatible"
            ? "http://compat.test/v1/models"
            : `${THERMOMIX_PROVIDER_BASE_URLS[provider]}/models`;
      assert.equal(requests[0]!.url, expectedUrl, provider);
      assert.equal(requests[0]!.url.includes("secret-key"), false);
      if (provider === "anthropic") {
        assert.equal(requests[0]!.headers.get("x-api-key"), "secret-key");
        assert.equal(requests[0]!.headers.get("anthropic-version"), "2023-06-01");
      } else {
        assert.equal(requests[0]!.headers.get("authorization"), "Bearer secret-key");
      }
      if (STATIC_PROVIDERS.includes(provider)) {
        const table = THERMOMIX_STATIC_MODEL_PRICES[provider]!;
        const first = table[accessible[0]!]!;
        assert.deepEqual(resolved.rates.get(accessible[0]!), {
          input: first.input / 1_000_000,
          output: first.output / 1_000_000,
        });
      }
    }
  });

  it("uses live OpenRouter and Abacus pricing and leaves unknown prices unknown", async () => {
    for (const provider of LIVE_PROVIDERS) {
      const settings = settingsFor(provider);
      const candidates = thermomixModelFinderCandidates(provider, [
        settings.aiModel,
        settings.reviewer.model,
      ]);
      const accessible = [candidates[0]!, candidates[candidates.length - 1]!];
      const fetchImpl = (async () =>
        jsonResponse({
          data: accessible.map((id) =>
            provider === "openrouter"
              ? { id, pricing: { prompt: "0.000001", completion: "0.000002" } }
              : { id, input_token_rate: "0.000001", output_token_rate: "0.000002" }
          ),
        })) as typeof fetch;
      const estimate = await estimateModelFinder(settings, "key", fetchImpl);
      const expectedPairs = estimateModelFinderPairs(accessible);
      assert.equal(estimate.pairs.length, expectedPairs.length, provider);
      assert.equal(estimate.calls, expectedPairs.length * 3 * 2, provider);
      const rates = new Map(
        accessible.map((model) => [model, { input: 0.000001, output: 0.000002 }])
      );
      assert.equal(
        estimate.estimatedCostUsd,
        estimateModelFinderCostUsd(accessible, 3, rates),
        provider
      );
      assert.notEqual(estimate.estimatedCostUsd, null);

      const missingPriceFetch = (async () =>
        jsonResponse({
          data: accessible.map((id, index) => {
            if (index === 0) return { id };
            return provider === "openrouter"
              ? { id, pricing: { prompt: "0.000001", completion: "0.000002" } }
              : { id, input_token_rate: "0.000001", output_token_rate: "0.000002" };
          }),
        })) as typeof fetch;
      const unknown = await estimateModelFinder(settings, "key", missingPriceFetch);
      assert.equal(unknown.estimatedCostUsd, null, provider);
    }
  });

  it("keeps unfiltered candidates and static prices when /models fails, throws or returns junk", async () => {
    for (const provider of THERMOMIX_PROVIDERS) {
      const settings = settingsFor(provider);
      const current =
        provider === "openai-compatible"
          ? ["compat-a", "compat-b"]
          : [settings.aiModel, settings.reviewer.model];
      const expected = thermomixModelFinderCandidates(provider, current);
      const failures: Array<() => Promise<Response> | Response> = [
        () => jsonResponse({ error: "nope" }, 404),
        () => jsonResponse({ error: "boom" }, 500),
        () => {
          throw new TypeError("network down");
        },
        () =>
          new Response("not json", {
            status: 200,
            headers: { "Content-Type": "text/plain" },
          }),
        () => jsonResponse({ data: [] }),
      ];
      for (const failure of failures) {
        const resolved = await resolveModelFinder(settings, "key", (async () =>
          failure()) as typeof fetch);
        assert.deepEqual(resolved.candidates, expected, `${provider} failed /models`);
        if (STATIC_PROVIDERS.includes(provider)) {
          for (const model of expected) {
            assert.ok(resolved.rates.has(model), `${provider} ${model}`);
          }
        }
      }
    }
  });

  it("estimates both stages for every provider and still runs when /models is unavailable", async () => {
    for (const provider of THERMOMIX_PROVIDERS) {
      const settings = settingsFor(provider);
      const current =
        provider === "openai-compatible"
          ? ["compat-a", "compat-b"]
          : [settings.aiModel, settings.reviewer.model];
      const candidates = thermomixModelFinderCandidates(provider, current);
      const liveRates = new Map(
        candidates.map((model) => [model, { input: 0.000001, output: 0.000002 }])
      );
      const fetchImpl = (async (input: RequestInfo | URL) => {
        if (!String(input).endsWith("/models")) throw new Error("estimate must not call AI");
        if (LIVE_PROVIDERS.includes(provider)) {
          return jsonResponse({
            data: candidates.map((id) =>
              provider === "openrouter"
                ? { id, pricing: { prompt: "0.000001", completion: "0.000002" } }
                : { id, input_token_rate: "0.000001", output_token_rate: "0.000002" }
            ),
          });
        }
        return jsonResponse({ error: "unsupported" }, 404);
      }) as typeof fetch;
      const estimate = await estimateModelFinder(settings, "key", fetchImpl);
      const expectedPairs = estimateModelFinderPairs(candidates);
      assert.deepEqual(
        estimate.pairs.map((pair) => `${pair.converter}|${pair.reviewer}`),
        expectedPairs.map((pair) => `${pair.converter}|${pair.reviewer}`),
        provider
      );
      assert.equal(estimate.pairs.length, modelFinderTotalPairCount(candidates.length));
      assert.equal(estimate.calls, estimate.pairs.length * 3 * 2, provider);
      const rates =
        provider === "openai-compatible"
          ? new Map<string, { input: number; output: number }>()
          : LIVE_PROVIDERS.includes(provider)
            ? liveRates
            : staticRatesFor(provider);
      const expectedCost = estimateModelFinderCostUsd(candidates, 3, rates);
      assert.equal(estimate.estimatedCostUsd, expectedCost, provider);
      if (provider === "openai-compatible") {
        assert.equal(estimate.estimatedCostUsd, null);
      } else {
        assert.notEqual(estimate.estimatedCostUsd, null, provider);
      }
    }
  });

  it("runs with only the models the key can access (Gemini)", async () => {
    const settings = settingsFor("gemini");
    const candidates = thermomixModelFinderCandidates("gemini", [
      settings.aiModel,
      settings.reviewer.model,
    ]);
    const accessible = [candidates[0]!, candidates[1]!];
    const chatCalls: string[] = [];
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/models")) {
        return jsonResponse({
          data: accessible.map((id) => ({ id: `models/${id}` })),
        });
      }
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      chatCalls.push(String(body.model ?? ""));
      const schema = String(body.response_format?.json_schema?.name ?? "");
      const content =
        schema === "thermomix_review"
          ? JSON.stringify({ corrections: [] })
          : JSON.stringify({ steps: [] });
      return jsonResponse({
        model: body.model,
        choices: [{ message: { content } }],
        usage: { prompt_tokens: 1000, completion_tokens: 10 },
      });
    }) as typeof fetch;
    const result = await runModelFinder(settings, "key", null, fetchImpl);
    assert.equal(result.rows.length, 4);
    assert.equal(new Set(result.rows.map((row) => row.converter)).size, 2);
    assert.ok(result.rows.every((row) => accessible.includes(row.converter)));
    assert.equal(chatCalls.length, 24);
    assert.ok(result.rows.every((row) => typeof row.costUsd === "number"));
  });
});
