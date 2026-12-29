import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  computeSetAsideLinks,
  computeStepAccessoryReminders,
  computeThermomixTimeSummary,
  detectStepAccessories,
  extractStepIngredientIndexes,
  formatRemainingMachineTime,
  formatThermomixSummaryTime,
  lidCueForStep,
  readabilityStepText,
  remainingMachineTimeSeconds,
  setAsideCuesByStep,
  usesButterflyWhisk,
} from "./thermomix-readability";
import { ThermomixAccessoryBadge } from "../components/ThermomixAccessoryBadge";
import { ThermomixOriginalSteps, ThermomixStepChips } from "../components/ThermomixStepChips";

const step = (overrides: Record<string, unknown> = {}) =>
  ({
    stepIndex: 0,
    techniqueId: "simmer",
    flags: [],
    ...overrides,
  }) as never;

describe("thermomix readability helpers", () => {
  it("reads converted text and falls back to mapped original steps", () => {
    assert.equal(
      readabilityStepText(step({ text: "Chop the onion." }), ["Original step"]),
      "Chop the onion."
    );
    assert.equal(
      readabilityStepText(step({ stepIndex: 0, sourceStepIndexes: [0, 1] }), [
        "First original.",
        "Second original.",
      ]),
      "First original. Second original."
    );
  });

  it("links set-aside prep steps to later steps that use the item", () => {
    const steps = [
      step({ stepIndex: 0, text: "Chop the onion and set aside.", reordered: true }),
      step({ stepIndex: 1, text: "Simmer the tomatoes." }),
      step({ stepIndex: 2, text: "Add the chopped onion and garlic." }),
    ];
    const links = computeSetAsideLinks(steps);
    assert.equal(links.length, 1);
    assert.equal(links[0]!.fromIndex, 0);
    assert.equal(links[0]!.toIndex, 2);
    assert.equal(links[0]!.fromStep, 1);
    assert.equal(links[0]!.toStep, 3);
    const cues = setAsideCuesByStep(links, steps.length);
    assert.deepEqual(cues[0]!.neededIn, [3]);
    assert.deepEqual(cues[2]!.fromSteps, [1]);
    assert.deepEqual(cues[1], { neededIn: [], fromSteps: [] });
  });

  it("does not link a set-aside chop step to the next bowl step that uses it straight away", () => {
    const sameBowl = computeSetAsideLinks([
      step({
        stepIndex: 0,
        techniqueId: "chop_fine",
        text: "Peel and finely chop 50 g garlic, and dice 300 g onions, then set aside.",
        reordered: true,
      }),
      step({
        stepIndex: 1,
        techniqueId: "saute",
        text: "Heat 15–30 ml oil, add the chopped onions and 50 g garlic, and sauté for 2 min.",
      }),
    ]);
    assert.deepEqual(sameBowl, []);

    const manualBetween = computeSetAsideLinks([
      step({
        stepIndex: 0,
        techniqueId: "chop_fine",
        text: "Chop the onion and set aside.",
        reordered: true,
      }),
      step({
        stepIndex: 1,
        techniqueId: "manual_offmachine",
        text: "Peel the garlic.",
      }),
      step({ stepIndex: 2, techniqueId: "saute", text: "Add the chopped onion and sauté." }),
    ]);
    assert.deepEqual(manualBetween, []);

    const differentBowlFirst = computeSetAsideLinks([
      step({
        stepIndex: 0,
        techniqueId: "chop_fine",
        text: "Chop the onion and set aside.",
        reordered: true,
      }),
      step({ stepIndex: 1, techniqueId: "grate", text: "Grate the cheese." }),
      step({ stepIndex: 2, techniqueId: "saute", text: "Add the chopped onion and sauté." }),
    ]);
    assert.equal(differentBowlFirst.length, 1);
    assert.equal(differentBowlFirst[0]!.toStep, 3);
  });

  it("links reserved/prepped references and ignores unrelated set-aside steps", () => {
    const fallback = computeSetAsideLinks([
      step({ stepIndex: 0, text: "Cook the custard and set aside." }),
      step({ stepIndex: 1, text: "Whip the cream." }),
      step({ stepIndex: 2, text: "Fold in the reserved mixture." }),
    ]);
    assert.equal(fallback.length, 1);
    assert.equal(fallback[0]!.toStep, 3);

    const unrelated = computeSetAsideLinks([
      step({ stepIndex: 0, text: "Chop the onion and set aside." }),
      step({ stepIndex: 1, text: "Slice the cucumber and set aside." }),
      step({ stepIndex: 2, text: "Serve the dish." }),
    ]);
    assert.equal(unrelated.length, 0);
  });

  it("summarises machine and hands-on time", () => {
    const summary = computeThermomixTimeSummary([
      step({
        stepIndex: 0,
        techniqueId: "chop_coarse",
        timeSec: 5,
        text: "Chop the onion.",
      }),
      step({
        stepIndex: 1,
        techniqueId: "saute",
        timeSec: 180,
        text: "Sauté the onion.",
      }),
      step({ stepIndex: 2, techniqueId: "simmer", timeSec: 1200, text: "Simmer." }),
      step({
        stepIndex: 3,
        techniqueId: "manual_offmachine",
        timeSec: 600,
        text: "Bake in the oven for 30 minutes.",
      }),
      step({
        stepIndex: 4,
        techniqueId: "manual_offmachine",
        text: "Stir over low heat for 4 minutes.",
      }),
    ]);
    assert.equal(summary.machineSec, 1385);
    assert.equal(summary.handsOnSec, 30 + 30 + 30 + 60 + 240);
    assert.equal(summary.machineLabel, "23 min");
    assert.equal(summary.handsOnLabel, "~7 min");
    assert.equal(summary.text, "Machine: 23 min · Hands-on: ~7 min");
    assert.equal(formatThermomixSummaryTime(0), "0 min");
    assert.equal(formatThermomixSummaryTime(59), "59 sec");
    assert.equal(formatThermomixSummaryTime(2100), "35 min");
  });

  it("sums remaining machine time from the current step", () => {
    const steps = [
      step({ stepIndex: 0, techniqueId: "saute", timeSec: 180 }),
      step({ stepIndex: 1, techniqueId: "manual_offmachine", timeSec: 900 }),
      step({ stepIndex: 2, techniqueId: "simmer", timeSec: 1200 }),
      step({ stepIndex: 3, techniqueId: "mix_combine", timeSec: 20 }),
    ];
    assert.equal(remainingMachineTimeSeconds(steps, 0), 1400);
    assert.equal(remainingMachineTimeSeconds(steps, 1), 1220);
    assert.equal(remainingMachineTimeSeconds(steps, 2), 1220);
    assert.equal(remainingMachineTimeSeconds(steps, 3), 20);
    assert.equal(remainingMachineTimeSeconds(steps, 9), 0);
    assert.equal(formatRemainingMachineTime(0), "0 min");
    assert.equal(formatRemainingMachineTime(45), "45 sec");
    assert.equal(formatRemainingMachineTime(1220), "20 min 20 sec");
    assert.equal(formatRemainingMachineTime(1200), "20 min");
  });

  it("extracts per-step ingredient indexes from names and refs", () => {
    const ingredients = [
      { name: "brown onion" },
      { name: "olive oil" },
      { name: "eggs" },
      { name: "plain flour" },
      { name: "salt" },
    ];
    assert.deepEqual(
      extractStepIngredientIndexes("Add the chopped onion, olive oil and 2 eggs.", ingredients),
      [0, 1, 2]
    );
    assert.deepEqual(extractStepIngredientIndexes("Season with salt.", ingredients), [4]);
    assert.deepEqual(extractStepIngredientIndexes("Brown the meat.", ingredients), []);
    assert.deepEqual(
      extractStepIngredientIndexes("Mix the dry ingredients.", ingredients, [3, 99]),
      [3]
    );
  });

  it("detects accessories and the remove-butterfly reminder on the next bowl step", () => {
    assert.deepEqual(
      detectStepAccessories(
        step({ text: "Whip the cream with the butterfly whisk and scrape down the bowl." })
      ),
      ["butterfly", "spatula"]
    );
    assert.deepEqual(
      detectStepAccessories(
        step({
          techniqueId: "steam_varoma",
          mode: "steaming",
          varomaSuggestion: "Steam the broccoli in the Varoma",
        })
      ),
      ["varoma"]
    );
    assert.deepEqual(
      detectStepAccessories(
        step({ techniqueId: "cook_rice_basket", accessory: "simmering_basket", text: "Cook rice." })
      ),
      ["simmering_basket"]
    );
    const steps = [
      step({
        stepIndex: 0,
        techniqueId: "whip_egg_whites",
        accessory: "butterfly",
        text: "Whisk egg whites.",
      }),
      step({ stepIndex: 1, techniqueId: "fold_reverse", text: "Fold in the flour." }),
      step({ stepIndex: 2, techniqueId: "manual_offmachine", text: "Serve." }),
    ];
    const reminders = computeStepAccessoryReminders(steps, []);
    assert.equal(reminders[0]!.removeButterfly, false);
    assert.equal(reminders[1]!.removeButterfly, true);
    assert.equal(reminders[2]!.removeButterfly, false);
    assert.equal(usesButterflyWhisk(steps[0]!), true);
    assert.equal(usesButterflyWhisk(steps[1]!), false);
    const both = computeStepAccessoryReminders([
      step({ stepIndex: 0, techniqueId: "whip_egg_whites", accessory: "butterfly" }),
      step({ stepIndex: 1, techniqueId: "emulsify", accessory: "butterfly" }),
    ]);
    assert.equal(both[1]!.removeButterfly, false);
  });

  it("derives lid and measuring cup cues per bowl step", () => {
    assert.equal(
      lidCueForStep(step({ techniqueId: "reduce", text: "Reduce the sauce." })),
      "Basket on lid instead of measuring cup"
    );
    assert.equal(
      lidCueForStep(step({ techniqueId: "simmer", text: "Simmer uncovered until thickened." })),
      "Basket on lid instead of measuring cup"
    );
    assert.equal(
      lidCueForStep(step({ techniqueId: "simmer", text: "Simmer covered for 10 minutes." })),
      "Measuring cup on"
    );
    assert.equal(
      lidCueForStep(step({ techniqueId: "saute", text: "Sauté the onion." })),
      "Measuring cup on"
    );
    assert.equal(
      lidCueForStep(step({ techniqueId: "manual_offmachine", text: "Bake in the oven." })),
      null
    );
    assert.equal(lidCueForStep(step({ techniqueId: null, text: "Mix." })), null);
    assert.equal(
      lidCueForStep(
        step({ techniqueId: "steam_varoma", temperature: "varoma", text: "Steam the broccoli." })
      ),
      null
    );
    assert.equal(
      lidCueForStep(step({ techniqueId: "steam_varoma", mode: "steaming", text: "Steam." })),
      null
    );
  });

  it("renders text-only accessory badges, collapsed original disclosures and cooking settings", () => {
    const badge = renderToStaticMarkup(
      createElement(ThermomixAccessoryBadge, {
        accessory: "butterfly",
        label: "Butterfly whisk",
      })
    );
    assert.match(badge, /Butterfly whisk/);
    assert.doesNotMatch(badge, /<svg/i);
    const badgeWithSlot = renderToStaticMarkup(
      createElement(ThermomixAccessoryBadge, {
        accessory: "varoma",
        label: "Varoma",
        icon: createElement("span", { "data-slot": "icon" }),
      })
    );
    assert.match(badgeWithSlot, /tm-accessory-icon/);
    assert.match(badgeWithSlot, /data-slot="icon"/);

    const original = renderToStaticMarkup(
      createElement(ThermomixOriginalSteps, {
        recipeSteps: ["Chop the onion.", "Simmer the sauce."],
        setting: { stepIndex: 0, sourceStepIndexes: [0, 1] },
      })
    );
    assert.match(original, /<details class="tm-original-ref">/);
    assert.doesNotMatch(original, /<details[^>]*\bopen\b/);
    assert.match(original, /<summary class="tm-original-ref-label tm-original-summary">/);
    assert.match(original, /Original steps 1-2/);
    assert.match(original, /Chop the onion\./);

    const cooking = renderToStaticMarkup(
      createElement(ThermomixStepChips, {
        variant: "cooking",
        setting: step({
          techniqueId: "simmer",
          timeSec: 420,
          temperature: 100,
          speed: "1",
          reverse: true,
          mode: "slow_cook",
        }),
      })
    );
    assert.match(cooking, /tm-cooking-settings/);
    assert.match(cooking, /7 min/);
    assert.match(cooking, /100°C/);
    assert.match(cooking, /Speed 1/);
    assert.match(cooking, /Reverse/);
    assert.match(cooking, /Mode slow cook/);
    assert.doesNotMatch(cooking, /tm-chip-label/);
  });

  it("keeps the accessory badge icon slot optional and uses approved svg files for icons", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const badgeSource = readFileSync(
      join(here, "../components/ThermomixAccessoryBadge.tsx"),
      "utf8"
    );
    assert.match(badgeSource, /icon\?: ReactNode;/);
    assert.doesNotMatch(badgeSource, /<svg|\.svg/i);
    const iconSource = readFileSync(join(here, "../components/ThermomixAccessoryIcon.tsx"), "utf8");
    assert.doesNotMatch(iconSource, /<svg|d="M/i);
    const iconDir = join(here, "../components");
    const iconTest = readFileSync(join(iconDir, "thermomix-icon.test.ts"), "utf8");
    assert.match(iconTest, /ThermomixIcon/);
  });
});
