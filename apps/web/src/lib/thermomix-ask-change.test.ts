import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ThermomixAskChange, ThermomixStepSetting } from "@ladlelink/types";
import {
  applyThermomixAskChanges,
  askChangeIdsToApply,
  askChangeKindLabel,
  askChangeSummary,
  friendlyAskChangeError,
  parseThermomixAskChangeResult,
  ThermomixAskChangeRequestError,
} from "./thermomix-ask-change";

function step(index: number, text: string, speed = "5"): ThermomixStepSetting {
  return {
    stepIndex: index,
    text,
    techniqueId: null,
    speed,
    reverse: false,
    flags: [],
  };
}

const base = [
  { id: "s0", step: step(0, "Chop the garlic and onion.") },
  { id: "s1", step: step(1, "Add the stock and simmer.") },
  { id: "s2", step: step(2, "Blend until smooth.", "8") },
  { id: "s3", step: step(3, "Serve hot.") },
];

function changedSpeed(): ThermomixAskChange {
  return {
    id: "change-1",
    kind: "changed",
    title: "Use speed 4 for blending",
    stepIds: ["s2"],
    stepIndexes: [2],
    before: [{ id: "s2", stepIndex: 2, step: base[2]!.step }],
    after: [{ id: "s2", stepIndex: 2, step: step(2, "Blend until smooth at speed 4.", "4") }],
    fields: [{ field: "speed", label: "Speed", from: "8", to: "4" }],
  };
}

function movedStock(): ThermomixAskChange {
  return {
    id: "change-1",
    kind: "moved",
    title: "Move the stock to after blending",
    stepIds: ["s1"],
    stepIndexes: [1, 2],
    before: [{ id: "s1", stepIndex: 1, step: base[1]!.step }],
    after: [{ id: "s1", stepIndex: 2, step: base[1]!.step }],
    placeAfterStepId: "s2",
    fields: [],
  };
}

function splitGarlic(): ThermomixAskChange {
  return {
    id: "change-1",
    kind: "split",
    title: "Split the garlic and onion",
    stepIds: ["s0", "s0-split-1"],
    stepIndexes: [0, 1],
    before: [{ id: "s0", stepIndex: 0, step: base[0]!.step }],
    after: [
      { id: "s0", stepIndex: 0, step: step(0, "Chop the garlic and set aside.") },
      { id: "s0-split-1", stepIndex: 1, step: step(1, "Chop the onions.") },
    ],
    fields: [],
  };
}

describe("Thermomix ask-change client helpers", () => {
  it("changes only accepted steps and leaves unaccepted steps exactly as they were", () => {
    const change = changedSpeed();
    const rejected = applyThermomixAskChanges(base, [change], []);
    assert.deepEqual(rejected, base);

    const accepted = applyThermomixAskChanges(base, [change], ["change-1"]);
    assert.equal(accepted.length, 4);
    assert.equal(accepted[2]!.step.speed, "4");
    assert.equal(accepted[2]!.step.text, "Blend until smooth at speed 4.");
    assert.deepEqual(accepted[0], base[0]);
    assert.deepEqual(accepted[1], base[1]);
    assert.deepEqual(accepted[3]!.step, { ...base[3]!.step, stepIndex: 3 });
    assert.deepEqual(
      accepted.map((item) => item.step.stepIndex),
      [0, 1, 2, 3]
    );
    // Base is not mutated.
    assert.equal(base[2]!.step.speed, "8");
  });

  it("moves a step after its anchor and renumbers", () => {
    const applied = applyThermomixAskChanges(base, [movedStock()], ["change-1"]);
    assert.deepEqual(
      applied.map((item) => item.id),
      ["s0", "s2", "s1", "s3"]
    );
    assert.deepEqual(
      applied.map((item) => item.step.stepIndex),
      [0, 1, 2, 3]
    );
    assert.deepEqual(applied[2]!.step, { ...base[1]!.step, stepIndex: 2 });
  });

  it("splits a step into two with stable ids and unchanged rest", () => {
    const applied = applyThermomixAskChanges(base, [splitGarlic()], ["change-1"]);
    assert.deepEqual(
      applied.map((item) => item.id),
      ["s0", "s0-split-1", "s1", "s2", "s3"]
    );
    assert.deepEqual(
      applied.map((item) => item.step.stepIndex),
      [0, 1, 2, 3, 4]
    );
    assert.equal(applied[0]!.step.text, "Chop the garlic and set aside.");
    assert.equal(applied[1]!.step.text, "Chop the onions.");
  });

  it("inserts a step after an anchor and preserves insertion order for the same anchor", () => {
    const insertA: ThermomixAskChange = {
      id: "a",
      kind: "inserted",
      title: "Add a step",
      stepIds: ["new-a"],
      stepIndexes: [1],
      before: [],
      after: [{ id: "new-a", stepIndex: 1, step: step(1, "New first step.") }],
      placeAfterStepId: "s0",
      fields: [],
    };
    const insertB: ThermomixAskChange = {
      id: "b",
      kind: "inserted",
      title: "Add another step",
      stepIds: ["new-b"],
      stepIndexes: [2],
      before: [],
      after: [{ id: "new-b", stepIndex: 2, step: step(2, "New second step.") }],
      placeAfterStepId: "s0",
      fields: [],
    };
    const applied = applyThermomixAskChanges(base, [insertA, insertB], ["a", "b"]);
    assert.deepEqual(
      applied.map((item) => item.id),
      ["s0", "new-a", "new-b", "s1", "s2", "s3"]
    );
    assert.deepEqual(
      applied.map((item) => item.step.stepIndex),
      [0, 1, 2, 3, 4, 5]
    );
    const onlyB = applyThermomixAskChanges(base, [insertA, insertB], ["b"]);
    assert.deepEqual(
      onlyB.map((item) => item.id),
      ["s0", "new-b", "s1", "s2", "s3"]
    );
  });

  it("removes only accepted steps and renumbers the rest", () => {
    const remove: ThermomixAskChange = {
      id: "rm",
      kind: "removed",
      title: "Remove step 2",
      stepIds: ["s1"],
      stepIndexes: [1],
      before: [{ id: "s1", stepIndex: 1, step: base[1]!.step }],
      after: [],
      fields: [],
    };
    const applied = applyThermomixAskChanges(base, [remove], ["rm"]);
    assert.deepEqual(
      applied.map((item) => item.id),
      ["s0", "s2", "s3"]
    );
    assert.deepEqual(
      applied.map((item) => item.step.stepIndex),
      [0, 1, 2]
    );
    assert.deepEqual(applyThermomixAskChanges(base, [remove], []), base);
  });

  it("applies accepted and undecided changes on save while leaving rejected ones out", () => {
    const changes: ThermomixAskChange[] = [
      { ...splitGarlic(), id: "split" },
      { ...changedSpeed(), id: "speed" },
      { ...movedStock(), id: "move" },
    ];
    assert.deepEqual(askChangeIdsToApply(changes, {}, true), ["split", "speed", "move"]);
    assert.deepEqual(askChangeIdsToApply(changes, {}, false), []);
    assert.deepEqual(
      askChangeIdsToApply(changes, { split: "accepted", speed: "rejected" }, false),
      ["split"]
    );
    assert.deepEqual(askChangeIdsToApply(changes, { split: "accepted", speed: "rejected" }, true), [
      "split",
      "move",
    ]);
    const result = applyThermomixAskChanges(
      base,
      changes,
      askChangeIdsToApply(changes, { split: "accepted", speed: "rejected" }, true)
    );
    assert.deepEqual(
      result.map((item) => item.step.text),
      [
        "Chop the garlic and set aside.",
        "Chop the onions.",
        "Blend until smooth.",
        "Add the stock and simmer.",
        "Serve hot.",
      ]
    );
  });

  it("parses valid results and rejects malformed payloads", () => {
    const parsed = parseThermomixAskChangeResult({
      status: "no_changes",
      summary: "No changes needed.",
      changes: [],
    });
    assert.equal(parsed.status, "no_changes");
    assert.throws(() => parseThermomixAskChangeResult({ status: "changes" }));
    assert.throws(() =>
      parseThermomixAskChangeResult({
        status: "changes",
        summary: "x",
        changes: [
          {
            id: "c",
            kind: "bogus",
            title: "x",
            stepIds: [],
            stepIndexes: [],
            before: [],
            after: [],
            fields: [],
          },
        ],
        steps: [],
      })
    );
    assert.equal(askChangeKindLabel("inserted"), "Added");
    assert.equal(askChangeKindLabel("changed"), "Modified");
    assert.equal(askChangeKindLabel("split"), "Split");
    assert.equal(askChangeKindLabel("moved"), "Moved");
    assert.equal(askChangeKindLabel("removed"), "Removed");
  });

  it("builds short step-number summaries for each change kind", () => {
    assert.equal(askChangeSummary(splitGarlic()), "Step 1 is split into two steps");
    const shifted: ThermomixAskChange = {
      ...changedSpeed(),
      before: [{ id: "s2", stepIndex: 1, step: base[1]!.step }],
      after: [{ id: "s2", stepIndex: 2, step: step(2, "Blend until smooth at speed 4.", "4") }],
    };
    assert.equal(askChangeSummary(shifted), "Step 2 becomes step 3, text edited and speed changed");
    assert.equal(askChangeSummary(changedSpeed()), "Step 3 text edited and speed changed");
    assert.equal(askChangeSummary(movedStock()), "Step 2 moves to step 3");
    const removed: ThermomixAskChange = {
      id: "rm",
      kind: "removed",
      title: "Remove step 2",
      stepIds: ["s1"],
      stepIndexes: [1],
      before: [{ id: "s1", stepIndex: 1, step: base[1]!.step }],
      after: [],
      fields: [],
    };
    assert.equal(askChangeSummary(removed), "Step 2 is removed");
    const inserted: ThermomixAskChange = {
      id: "ins",
      kind: "inserted",
      title: "Add a step",
      stepIds: [],
      stepIndexes: [],
      before: [],
      after: [{ id: "new", stepIndex: 1, step: step(1, "New step.") }],
      fields: [],
    };
    assert.equal(askChangeSummary(inserted), "New step added as step 2");
  });

  it("gives friendly messages for error codes", () => {
    assert.match(
      friendlyAskChangeError(new ThermomixAskChangeRequestError("x", "out_of_credits", 503)),
      /out of credits/i
    );
    assert.match(
      friendlyAskChangeError(new ThermomixAskChangeRequestError("x", "timeout", 504)),
      /too long/i
    );
    assert.match(
      friendlyAskChangeError(new ThermomixAskChangeRequestError("x", "no_key", 400)),
      /API key/i
    );
    assert.equal(
      friendlyAskChangeError(new ThermomixAskChangeRequestError("x", "unknown", 422)),
      "Couldn't make that change, try rewording it."
    );
  });
});
