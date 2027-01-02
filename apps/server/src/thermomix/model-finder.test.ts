import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THERMOMIX_SETTINGS,
  MODEL_FINDER_EST_INPUT_TOKENS,
  MODEL_FINDER_EST_OUTPUT_TOKENS,
  estimateModelFinderCostUsd,
  estimateModelFinderPairs,
  modelFinderStage2PairCount,
  modelFinderTotalPairCount,
  orderModelFinderResult,
  planModelFinderStage2Pairs,
  sortModelFinderRows,
  type ThermomixModelFinderRow,
} from "@ladlelink/types";
import {
  candidatePairs,
  estimateModelFinder,
  loadModelFinderRecipes,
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
        aiProvider: "openai",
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
  return (async (_input: RequestInfo | URL, init?: RequestInit) => {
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
        aiProvider: "openai",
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
        aiProvider: "openai",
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
        aiProvider: "openai",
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
