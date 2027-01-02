import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_THERMOMIX_SETTINGS,
  orderModelFinderResult,
  sortModelFinderRows,
  type ThermomixModelFinderRow,
} from "@ladlelink/types";
import { candidatePairs, loadModelFinderRecipes, runModelFinder } from "./model-finder.js";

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
