import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { ThermomixFlag, ThermomixModel } from "@ladlelink/types";
import { THERMOMIX_MODELS } from "@ladlelink/types";
import {
  normaliseIngredientLine,
  parseThermomixStepsInput,
  resolveThermomixStepTechniques,
  validateThermomixSteps,
} from "./validate.js";
import type { ThermomixStepInput } from "./validate.js";

function flagsFor(model: ThermomixModel, step: Partial<ThermomixStepInput>): ThermomixFlag[] {
  const result = validateThermomixSteps(model, [
    { stepIndex: 0, techniqueId: null, flags: [], ...step },
  ]);
  return result.steps[0]!.flags;
}

function has(flags: ThermomixFlag[], code: string, severity?: ThermomixFlag["severity"]): boolean {
  return flags.some((flag) => flag.code === code && (!severity || flag.severity === severity));
}

describe("Thermomix validation", () => {
  for (const model of THERMOMIX_MODELS) {
    it(`${model} flags temperatures below the minimum and above the manual maximum`, () => {
      const low = flagsFor(model, { temperature: 20, speed: "1" });
      assert.equal(has(low, "temperature_below_min", "error"), true);
      const max = model === "TM31" ? 100 : 120;
      const high = flagsFor(model, { temperature: max + 10, speed: "1" });
      assert.equal(has(high, "temperature_above_max", "error"), true);
      if (model === "TM31") {
        assert.match(high.find((flag) => flag.code === "temperature_above_max")!.message, /Varoma/);
      }
    });

    it(`${model} flags dough mode combined with heating`, () => {
      const doughWithHeat = flagsFor(model, {
        mode: "dough",
        speed: "dough",
        temperature: 50,
      });
      assert.equal(has(doughWithHeat, "dough_with_heat", "error"), true);
      const doughOnly = flagsFor(model, { mode: "dough", speed: "dough" });
      assert.equal(has(doughOnly, "dough_with_heat"), false);
      assert.equal(has(doughOnly, "dough_unavailable"), false);
    });
  }

  it("rounds TM31 temperatures to a supported step in the copy and flags it", () => {
    const input: ThermomixStepInput[] = [
      { stepIndex: 0, techniqueId: null, temperature: 65, speed: "1", timeSec: 60, flags: [] },
      { stepIndex: 1, techniqueId: null, temperature: 68, speed: "1", timeSec: 60, flags: [] },
      { stepIndex: 2, techniqueId: null, temperature: 50, speed: "1", timeSec: 60, flags: [] },
    ];
    const result = validateThermomixSteps("TM31", input);
    assert.equal(result.steps[0]!.temperature, 60);
    assert.equal(result.steps[1]!.temperature, 70);
    assert.equal(result.steps[2]!.temperature, 50);
    assert.equal(input[0]!.temperature, 65);
    assert.equal(has(result.steps[0]!.flags, "temperature_rounded", "info"), true);
    assert.match(
      result.steps[0]!.flags.find((flag) => flag.code === "temperature_rounded")!.message,
      /65 °C.*60 °C/
    );
    assert.equal(has(result.steps[1]!.flags, "temperature_rounded", "info"), true);
    assert.equal(has(result.steps[2]!.flags, "temperature_rounded"), false);
    assert.equal(result.flags.length, 2);
    assert.equal(result.steps[0]!.temperature, 60);
  });

  it("rounds TM6 temperatures to 5 °C steps plus 98 °C and leaves unstated models unrounded", () => {
    const tm6 = validateThermomixSteps("TM6", [
      { stepIndex: 0, techniqueId: null, temperature: 67, speed: "1", timeSec: 60 },
      { stepIndex: 1, techniqueId: null, temperature: 98, speed: "1", timeSec: 60 },
      { stepIndex: 2, techniqueId: null, temperature: 117, speed: "1", timeSec: 60 },
    ]);
    assert.equal(tm6.steps[0]!.temperature, 65);
    assert.equal(has(tm6.steps[0]!.flags, "temperature_rounded", "info"), true);
    assert.equal(tm6.steps[1]!.temperature, 98);
    assert.equal(has(tm6.steps[1]!.flags, "temperature_rounded"), false);
    assert.equal(tm6.steps[2]!.temperature, 115);
    for (const model of ["TM5", "TM7"] as const) {
      const flags = flagsFor(model, { temperature: 67, speed: "1" });
      assert.equal(has(flags, "temperature_rounded"), false);
      const result = validateThermomixSteps(model, [
        { stepIndex: 0, techniqueId: null, temperature: 67, speed: "1" },
      ]);
      assert.equal(result.steps[0]!.temperature, 67);
    }
  });

  it("flags speeds above 6 with heating and Turbo or fast speeds above 60 °C", () => {
    const fastWarm = flagsFor("TM6", { speed: "8", temperature: 50 });
    assert.equal(has(fastWarm, "speed_with_heat", "warning"), true);
    assert.equal(has(fastWarm, "hot_speed"), false);

    const turboWarm = flagsFor("TM6", { speed: "turbo", temperature: 50 });
    assert.equal(has(turboWarm, "speed_with_heat", "warning"), true);

    const fastHot = flagsFor("TM6", { speed: "8", temperature: 80 });
    assert.equal(has(fastHot, "speed_with_heat", "warning"), true);
    assert.equal(has(fastHot, "hot_speed", "warning"), true);

    const turboHot = flagsFor("TM7", { speed: "turbo", temperature: 80 });
    assert.equal(has(turboHot, "hot_speed", "error"), true);

    const hotHalf = flagsFor("TM7", { speed: "6.5", temperature: 80 });
    assert.equal(has(hotHalf, "hot_speed", "warning"), true);

    const safe = flagsFor("TM6", { speed: "6", temperature: 100 });
    assert.equal(has(safe, "speed_with_heat"), false);
    assert.equal(has(safe, "hot_speed"), false);
  });

  it("flags unsupported modes and warns for modes that need accessories", () => {
    assert.equal(
      has(flagsFor("TM31", { mode: "slow_cook", speed: "1" }), "mode_not_supported", "error"),
      true
    );
    assert.equal(
      has(flagsFor("TM5", { mode: "open_cooking", speed: "1" }), "mode_not_supported", "error"),
      true
    );
    assert.equal(
      has(flagsFor("TM6", { mode: "open_cooking", speed: "1" }), "mode_not_supported", "error"),
      true
    );
    assert.equal(
      has(flagsFor("TM7", { mode: "open_cooking", speed: "1" }), "mode_not_supported"),
      false
    );
    const accessory = flagsFor("TM6", { mode: "peeler", speed: "1" });
    assert.equal(has(accessory, "mode_needs_accessory", "warning"), true);
    assert.equal(has(accessory, "mode_not_supported"), false);
    const tm7Accessory = flagsFor("TM7", { mode: "sensor" });
    assert.equal(has(tm7Accessory, "mode_needs_accessory", "warning"), true);
  });

  it("warns for butterfly whisk speeds on every model", () => {
    for (const model of THERMOMIX_MODELS) {
      const over = flagsFor(model, { accessory: "butterfly", speed: "5" });
      assert.equal(has(over, "butterfly_speed", "warning"), true);
      const atLimit = flagsFor(model, { accessory: "butterfly", speed: "4" });
      assert.equal(has(atLimit, "butterfly_speed"), false);
      const turbo = flagsFor(model, { accessory: "butterfly", speed: "turbo" });
      assert.equal(has(turbo, "butterfly_speed", "warning"), true);
    }
  });

  it("warns for butterfly temperature and simmering basket limits", () => {
    for (const model of THERMOMIX_MODELS) {
      const butterflyHot = flagsFor(model, {
        accessory: "butterfly",
        temperature: 105,
        speed: "2",
        timeSec: 60,
      });
      assert.equal(has(butterflyHot, "butterfly_temperature", "warning"), true);
      const butterflyWarm = flagsFor(model, {
        accessory: "butterfly",
        temperature: 80,
        speed: "2",
        timeSec: 60,
      });
      assert.equal(has(butterflyWarm, "butterfly_temperature"), false);
      const basketHot = flagsFor(model, {
        accessory: "simmering_basket",
        temperature: 110,
        speed: "2",
        timeSec: 60,
      });
      assert.equal(has(basketHot, "basket_temperature", "warning"), true);
      const basketBoil = flagsFor(model, {
        accessory: "simmering_basket",
        temperature: 100,
        speed: "4",
        timeSec: 60,
      });
      assert.equal(has(basketBoil, "basket_temperature"), false);
      assert.equal(has(basketBoil, "speed_with_heat"), false);
    }
    const basketVaroma = flagsFor("TM7", {
      accessory: "simmering_basket",
      temperature: "varoma",
      speed: "2",
      timeSec: 60,
    });
    assert.equal(has(basketVaroma, "basket_temperature", "warning"), true);
  });

  it("warns for simmering above 100 °C and for heated steps without a time", () => {
    for (const model of ["TM5", "TM6", "TM7"] as const) {
      const hotSimmer = flagsFor(model, {
        techniqueId: "simmer",
        temperature: 110,
        speed: "1",
        timeSec: 600,
      });
      assert.equal(has(hotSimmer, "simmer_above_100", "warning"), true);
      const safeSimmer = flagsFor(model, {
        techniqueId: "simmer",
        temperature: 100,
        speed: "1",
        timeSec: 600,
      });
      assert.equal(has(safeSimmer, "simmer_above_100"), false);
      const reduce = flagsFor(model, {
        techniqueId: "reduce",
        temperature: 120,
        speed: "1",
        timeSec: 120,
      });
      assert.equal(has(reduce, "simmer_above_100"), false);
    }
    const noTime = flagsFor("TM6", { temperature: 90, speed: "2" });
    assert.equal(has(noTime, "heat_needs_time", "warning"), true);
    const withTime = flagsFor("TM6", { temperature: 90, speed: "2", timeSec: 60 });
    assert.equal(has(withTime, "heat_needs_time"), false);
    const manual = flagsFor("TM6", { techniqueId: "manual_offmachine" });
    assert.equal(has(manual, "heat_needs_time"), false);
  });

  it("warns when slow cook or fermentation exceed their mode maximums", () => {
    const longSlow = flagsFor("TM7", { mode: "slow_cook", timeSec: 9 * 3600 });
    assert.equal(has(longSlow, "slow_cook_max_time", "warning"), true);
    const okSlow = flagsFor("TM7", { mode: "slow_cook", timeSec: 8 * 3600 });
    assert.equal(has(okSlow, "slow_cook_max_time"), false);
    const longFerment = flagsFor("TM6", { mode: "fermentation", timeSec: 13 * 3600 });
    assert.equal(has(longFerment, "ferment_max_time", "warning"), true);
    const okFerment = flagsFor("TM6", { mode: "fermentation", timeSec: 12 * 3600 });
    assert.equal(has(okFerment, "ferment_max_time"), false);
  });

  it("flags invalid and out-of-range speeds", () => {
    assert.equal(has(flagsFor("TM6", { speed: "fast" }), "speed_invalid", "error"), true);
    assert.equal(has(flagsFor("TM6", { speed: "11" }), "speed_out_of_range", "error"), true);
    assert.equal(has(flagsFor("TM6", { speed: "10" }), "speed_invalid"), false);
    assert.equal(has(flagsFor("TM6", { speed: "10" }), "speed_out_of_range"), false);
  });

  it("warns for TM7 steaming at speed 6, errors above 6, and rejects TM7 Varoma temperature", () => {
    const steaming = flagsFor("TM7", { mode: "steaming", speed: "6" });
    assert.equal(has(steaming, "tm7_steaming_speed", "warning"), true);
    assert.equal(has(steaming, "steaming_temperature"), false);
    const tooFast = flagsFor("TM7", { mode: "steaming", speed: "7" });
    assert.equal(has(tooFast, "tm7_steaming_max_speed", "error"), true);
    const withTemp = flagsFor("TM7", { mode: "steaming", speed: "5", temperature: 100 });
    assert.equal(has(withTemp, "steaming_temperature", "error"), true);
    const varoma = flagsFor("TM7", { temperature: "varoma", speed: "6" });
    assert.equal(has(varoma, "varoma_unavailable", "error"), true);
    const safe = flagsFor("TM7", { mode: "steaming", speed: "5" });
    assert.equal(has(safe, "tm7_steaming_speed"), false);
    const otherModel = flagsFor("TM6", { mode: "steaming", speed: "5", temperature: 100 });
    assert.equal(has(otherModel, "tm7_steaming_speed"), false);
    assert.equal(has(otherModel, "mode_not_supported", "error"), true);
  });

  it("warns for unknown or unavailable technique ids", () => {
    const unknown = flagsFor("TM6", { techniqueId: "not_a_technique" });
    assert.equal(has(unknown, "unknown_technique", "warning"), true);
    const unavailable = flagsFor("TM5", { techniqueId: "slow_cook" });
    assert.equal(has(unavailable, "technique_unavailable", "warning"), true);
    const available = flagsFor("TM6", { techniqueId: "slow_cook" });
    assert.equal(has(available, "technique_unavailable"), false);
    assert.equal(has(available, "unknown_technique"), false);
    const none = flagsFor("TM6", { techniqueId: null });
    assert.equal(none.length, 0);
  });

  it("resolves accented, differently cased, decomposed, separator and alias technique names", () => {
    const cases: Array<[string, string]> = [
      ["sauté", "saute"],
      ["SAUTÉ", "saute"],
      ["Sauté", "saute"],
      ["saute\u0301", "saute"],
      ["chop_coarse", "chop_coarse"],
      ["chop-coarse", "chop_coarse"],
      ["chop coarse", "chop_coarse"],
      ["sautee", "saute"],
      ["fry gently", "saute"],
    ];
    for (const [name, canonical] of cases) {
      const result = validateThermomixSteps("TM6", [{ stepIndex: 0, techniqueId: name }]);
      assert.equal(result.steps[0]!.techniqueId, canonical, name);
      assert.equal(has(result.steps[0]!.flags, "unknown_technique"), false, name);
      assert.equal(has(result.steps[0]!.flags, "technique_unavailable"), false, name);
    }
    const unknown = validateThermomixSteps("TM6", [
      { stepIndex: 0, techniqueId: "not_a_real_technique" },
    ]);
    assert.equal(unknown.steps[0]!.techniqueId, "not_a_real_technique");
    assert.equal(has(unknown.steps[0]!.flags, "unknown_technique", "warning"), true);
  });

  it("resolves cached conversion steps with defaults and no unknown flag", () => {
    const stored = [
      {
        stepIndex: 0,
        techniqueId: "sauté",
        flags: [{ code: "unknown_technique", severity: "warning" as const, message: "old" }],
      },
      { stepIndex: 1, techniqueId: "fry gently", flags: [] },
      { stepIndex: 2, techniqueId: "mystery_move", flags: [] },
    ];
    const resolved = resolveThermomixStepTechniques("TM6", stored);
    for (const index of [0, 1]) {
      const step = resolved[index]!;
      assert.equal(step.techniqueId, "saute");
      assert.equal(step.timeSec, 180);
      assert.equal(step.temperature, 120);
      assert.equal(step.speed, "1");
      assert.equal(step.reverse, true);
      assert.deepEqual(step.flags, []);
    }
    assert.equal(resolved[2]!.techniqueId, "mystery_move");
    assert.equal(has(resolved[2]!.flags, "unknown_technique", "warning"), true);
    assert.equal(stored[0]!.techniqueId, "sauté");
    assert.equal("timeSec" in stored[0]!, false);
  });

  it("normalises ingredient units and lines through @ladlelink/units and @ladlelink/parser", () => {
    assert.equal(
      normaliseIngredientLine("2 cup plain flour, sifted"),
      "2 cups plain flour, sifted"
    );
    assert.equal(normaliseIngredientLine("0.5 cup milk"), "½ cup milk");
    assert.equal(normaliseIngredientLine("100 g butter"), "100 g butter");
    assert.equal(normaliseIngredientLine("1 tbsp olive oil"), "1 tbsp olive oil");
    assert.equal(normaliseIngredientLine("salt, to taste"), "salt, to taste");
  });

  it("parses and validates sub-steps like normal steps", () => {
    const input = [
      {
        stepIndex: 0,
        techniqueId: "saute",
        timeSec: 180,
        temperature: 120,
        speed: "1",
        reverse: true,
        subSteps: [
          {
            techniqueId: "chop_coarse",
            text: "Chop the onion first.",
            timeSec: 5,
            speed: "5",
            reverse: false,
            note: "",
          },
          { techniqueId: "baste", text: "Baste with oil.", timeSec: 10, speed: "8" },
        ],
      },
    ];
    const parsed = parseThermomixStepsInput(input, 1);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(parsed.steps[0]!.subSteps?.length, 2);
    assert.equal(parsed.steps[0]!.subSteps?.[1]!.techniqueId, "baste");
    const validated = validateThermomixSteps("TM6", parsed.steps);
    const step = validated.steps[0]!;
    assert.equal(step.subSteps?.length, 2);
    assert.equal(step.subSteps?.[0]!.techniqueId, "chop_coarse");
    assert.equal(step.subSteps?.[0]!.speed, "5");
    assert.deepEqual(step.subSteps?.[0]!.flags, []);
    assert.equal(
      step.subSteps?.[1]!.flags.some((flag) => flag.code === "unknown_technique"),
      true
    );
    assert.equal(
      step.flags.some((flag) => flag.code === "unknown_technique"),
      true
    );
    assert.equal(has(step.subSteps![1]!.flags, "speed_with_heat"), false);

    const bad = parseThermomixStepsInput([
      { stepIndex: 0, techniqueId: "saute", subSteps: [{ techniqueId: "", text: "x" }] },
    ]);
    assert.equal(bad.ok, false);
    const tooMany = parseThermomixStepsInput([
      {
        stepIndex: 0,
        techniqueId: "saute",
        subSteps: Array.from({ length: 11 }, () => ({ techniqueId: "chop_coarse" })),
      },
    ]);
    assert.equal(tooMany.ok, false);
  });

  it("resolves sub-step technique names on cached reads", () => {
    const stored = [
      {
        stepIndex: 0,
        techniqueId: "saute",
        subSteps: [
          { techniqueId: "sauté", text: "Chop the onion first.", flags: [] },
          { techniqueId: "mystery", text: "Mystery.", flags: [] },
        ],
        flags: [],
      },
    ];
    const resolved = resolveThermomixStepTechniques("TM6", stored);
    assert.equal(resolved[0]!.subSteps?.[0]!.techniqueId, "saute");
    assert.equal(resolved[0]!.subSteps?.[0]!.temperature, 120);
    assert.equal(
      resolved[0]!.subSteps?.[1]!.flags.some((flag) => flag.code === "unknown_technique"),
      true
    );
    assert.equal(stored[0]!.subSteps?.[0]!.techniqueId, "sauté");
  });

  it("keeps the step count cap unless a different step count is explicitly allowed", () => {
    const over = parseThermomixStepsInput(
      [
        { stepIndex: 0, techniqueId: null },
        { stepIndex: 1, techniqueId: null },
      ],
      1
    );
    assert.equal(over.ok, false);
    if (!over.ok) assert.match(over.error, /Expected at most 1 steps/);

    const allowed = parseThermomixStepsInput(
      [{ stepIndex: 0, techniqueId: null, sourceStepIndexes: [0] }],
      1,
      { allowDifferentStepCount: true }
    );
    assert.equal(allowed.ok, true);

    const badSource = parseThermomixStepsInput(
      [{ stepIndex: 0, techniqueId: null, sourceStepIndexes: [1] }],
      1,
      { allowDifferentStepCount: true }
    );
    assert.equal(badSource.ok, false);
    if (!badSource.ok) assert.match(badSource.error, /Source step index is out of range/);
  });
});

describe("Thermomix manual-backed per-model limits", () => {
  it("handles TM7 Browning, TM6 Guided high temperature and TM31 fixed buttons", () => {
    const browning = flagsFor("TM7", {
      mode: "browning",
      temperature: 160,
      timeSec: 300,
      speed: "1",
      note: "Browning Gentle, 20 ml oil.",
    });
    assert.equal(has(browning, "temperature_above_max"), false);
    assert.equal(has(browning, "browning_intensity"), false);
    assert.equal(has(browning, "browning_time"), false);
    assert.equal(
      has(
        flagsFor("TM7", {
          mode: "browning",
          temperature: 160,
          timeSec: 300,
          note: "Browning, 150 ml oil.",
        }),
        "browning_oil",
        "error"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { mode: "browning", temperature: 160, note: "Intense" }),
        "browning_time",
        "error"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { mode: "browning", temperature: 170, timeSec: 300, note: "Intense" }),
        "temperature_above_max",
        "error"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { temperature: 150, speed: "1", timeSec: 300 }),
        "temperature_above_max",
        "error"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", {
          mode: "high_temperature",
          temperature: 160,
          timeSec: 300,
          note: "Guided Cooking High Temp.",
        }),
        "high_temp_guided",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", { temperature: 160, speed: "1", timeSec: 300 }),
        "temperature_above_max",
        "error"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", { mode: "high_temperature", temperature: 160, note: "Manual" }),
        "high_temp_manual",
        "error"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM31", { temperature: 110, speed: "1", timeSec: 60 }),
        "temperature_above_max",
        "error"
      ),
      true
    );
  });

  it("caps Turbo, hot-food speeds and TM7 steaming per model", () => {
    const turbo = validateThermomixSteps("TM7", [
      { stepIndex: 0, techniqueId: "simmer", temperature: 100, speed: "1", timeSec: 60 },
      { stepIndex: 1, techniqueId: "pulse_chop", speed: "turbo", turboPulseSec: 1 },
    ]);
    assert.equal(has(turbo.steps[1]!.flags, "turbo_after_heat", "error"), true);
    const cooled = validateThermomixSteps("TM7", [
      { stepIndex: 0, techniqueId: "simmer", temperature: 100, speed: "1", timeSec: 60 },
      { stepIndex: 1, techniqueId: null, temperature: 50, speed: "1", timeSec: 60 },
      { stepIndex: 2, techniqueId: "pulse_chop", speed: "turbo", turboPulseSec: 1 },
    ]);
    assert.equal(has(cooled.steps[2]!.flags, "turbo_after_heat"), false);

    assert.equal(
      has(
        flagsFor("TM31", { temperature: "varoma", speed: "4", timeSec: 60 }),
        "hot_food_speed",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM5", { temperature: 100, speed: "7", timeSec: 60 }),
        "hot_food_speed",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { techniqueId: "simmer", temperature: 100, speed: "3", timeSec: 60 }),
        "hot_food_speed",
        "warning"
      ),
      true
    );
    assert.equal(
      has(flagsFor("TM7", { mode: "steaming", speed: "6" }), "tm7_steaming_speed", "warning"),
      true
    );
    assert.equal(
      has(flagsFor("TM7", { mode: "steaming", speed: "7" }), "tm7_steaming_max_speed", "error"),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { techniqueId: "whip_cream", speed: "5", accessory: "butterfly" }),
        "whip_cream_speed",
        "warning"
      ),
      true
    );
  });

  it("checks time caps, long modes, TM7 butterfly/basket limits and mode availability", () => {
    assert.equal(
      has(
        flagsFor("TM31", { temperature: 100, speed: "1", timeSec: 90 * 60 }),
        "time_over_max",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", { mode: "slow_cook", timeSec: 30 * 60, temperature: 90 }),
        "slow_cook_min_time",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", { mode: "slow_cook", timeSec: 4 * 3600, temperature: 100 }),
        "slow_cook_temperature",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", { mode: "slow_cook", speed: "1", timeSec: 4 * 3600, temperature: 90 }),
        "mode_no_speed",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", { mode: "sous_vide", timeSec: 13 * 3600, temperature: 60 }),
        "sous_vide_max_time",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { mode: "open_cooking", timeSec: 6 * 3600, temperature: 100, speed: "1" }),
        "open_cooking_speed",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { mode: "open_cooking", temperature: 110, timeSec: 3600 }),
        "open_cooking_temperature",
        "warning"
      ),
      true
    );
    assert.equal(
      has(flagsFor("TM7", { mode: "thicken", temperature: 90 }), "thicken_temperature", "warning"),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", { mode: "rice_cooker", timeSec: 600 }),
        "rice_cooker_settings",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", {
          accessory: "butterfly",
          temperature: 100,
          speed: "3",
          timeSec: 3 * 3600,
        }),
        "butterfly_time",
        "warning"
      ),
      true
    );
    assert.equal(
      has(
        flagsFor("TM7", {
          accessory: "simmering_basket",
          temperature: 100,
          speed: "2",
          note: "1.6 L water",
        }),
        "basket_capacity",
        "warning"
      ),
      true
    );
    assert.equal(
      has(flagsFor("TM6", { mode: "steaming", speed: "5" }), "mode_not_supported", "error"),
      true
    );
    assert.equal(
      has(
        flagsFor("TM6", { mode: "high_temperature", temperature: 120, timeSec: 60 }),
        "mode_guided_only",
        "warning"
      ),
      true
    );
  });
});

describe("Thermomix advice fields on steps", () => {
  it("parses optional varomaSuggestion and cleaningNote and ignores legacy missing fields", () => {
    const parsed = parseThermomixStepsInput([
      {
        stepIndex: 0,
        techniqueId: "simmer",
        varomaSuggestion: "  Steam the broccoli in the Varoma on top while the bowl cooks  ",
        cleaningNote: "No need to clean the bowl",
      },
      { stepIndex: 1, techniqueId: "mill_grind" },
    ]);
    assert.equal(parsed.ok, true);
    if (!parsed.ok) return;
    assert.equal(
      parsed.steps[0]!.varomaSuggestion,
      "Steam the broccoli in the Varoma on top while the bowl cooks"
    );
    assert.equal(parsed.steps[0]!.cleaningNote, "No need to clean the bowl");
    assert.equal(parsed.steps[1]!.varomaSuggestion, undefined);
    assert.equal(parsed.steps[1]!.cleaningNote, undefined);
  });

  it("rejects non-text advice fields", () => {
    const badVaroma = parseThermomixStepsInput([
      { stepIndex: 0, techniqueId: null, varomaSuggestion: 42 },
    ]);
    assert.equal(badVaroma.ok, false);
    const badCleaning = parseThermomixStepsInput([
      { stepIndex: 0, techniqueId: null, cleaningNote: ["x"] },
    ]);
    assert.equal(badCleaning.ok, false);
  });
});

describe("program techniques and stored modes (Technique vs Mode)", () => {
  it("adds program techniques with model-valid modes", async () => {
    const { getLibrary } = await import("./library.js");
    const lib = getLibrary();
    const byId = Object.fromEntries(lib.techniques.map((t) => [t.id, t]));
    assert.equal(byId.browning_mode!.settings.TM7!.mode, "browning");
    assert.deepEqual(byId.browning_mode!.models, ["TM7"]);
    for (const id of [
      "thicken_mode",
      "rice_cooker",
      "sous_vide",
      "warm_up_mode",
      "kettle",
      "egg_boiler",
    ]) {
      assert.deepEqual(byId[id]!.models, ["TM6", "TM7"], id);
    }
    assert.equal(byId.open_cooking!.settings.TM7!.mode, "open_cooking");
    assert.equal(byId.open_cooking!.settings.TM7!.speed, undefined);
    assert.equal(byId.sous_vide!.settings.TM7!.speed, undefined);
    assert.equal(byId.rice_cooker!.settings.TM6!.timeSec, undefined);
    assert.ok(!lib.techniques.some((t) => t.settings.TM7?.mode === "turbo"), "Turbo stays a speed");
    assert.equal(byId.pulse_chop!.settings.TM7!.speed, "turbo");
  });

  it("accepts the Browning technique default without an intensity note", () => {
    const flags = flagsFor("TM7", {
      techniqueId: "browning_mode",
      mode: "browning",
      timeSec: 300,
      temperature: 140,
      speed: "1",
    });
    assert.ok(!has(flags, "browning_intensity"), JSON.stringify(flags));
  });

  it("keeps a stored mode that disagrees with the technique", () => {
    const flags = flagsFor("TM7", {
      techniqueId: "simmer",
      mode: "blend",
      timeSec: 600,
      temperature: 100,
      speed: "1",
    });
    assert.ok(!flags.some((f) => f.severity === "error"), JSON.stringify(flags));
  });

  it("validates new program defaults without errors", () => {
    const cases: Array<[ThermomixModel, Partial<ThermomixStepInput>]> = [
      ["TM7", { techniqueId: "thicken_mode", mode: "thicken", temperature: 80 }],
      ["TM6", { techniqueId: "rice_cooker", mode: "rice_cooker" }],
      ["TM7", { techniqueId: "open_cooking", mode: "open_cooking", temperature: 100 }],
      ["TM7", { techniqueId: "sous_vide", mode: "sous_vide", temperature: 60 }],
      ["TM6", { techniqueId: "warm_up_mode", mode: "warm_up", speed: "1" }],
      ["TM7", { techniqueId: "kettle", mode: "kettle", temperature: 100 }],
      ["TM7", { techniqueId: "egg_boiler", mode: "egg_boiler" }],
    ];
    for (const [model, step] of cases) {
      const flags = flagsFor(model, step);
      assert.ok(
        !flags.some((f) => f.severity === "error"),
        `${model} ${step.techniqueId}: ${JSON.stringify(flags)}`
      );
    }
  });
});
