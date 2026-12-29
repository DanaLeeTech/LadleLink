import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { THERMOMIX_MODELS } from "@ladlelink/types";
import { convertRecipe } from "../convert.js";
import { buildTechniqueLibrary } from "../library.js";
import { PROMPT_VERSION } from "../prompt.js";
import { profileVersion } from "../profiles.js";
import {
  goldenAiSteps,
  goldenSettings,
  loadGoldenCases,
  loadGoldenExpected,
  runGoldenMockedCase,
} from "./golden.js";

const cases = loadGoldenCases();
const expected = loadGoldenExpected();

describe("Thermomix golden set", () => {
  it("has 123 hand-checkable recipes covering the required cases", () => {
    assert.equal(cases.recipes.length, 123);
    const covers = cases.recipes.map((entry) => entry.covers).join(" | ");
    for (const phrase of [
      "chopped onion base + sauté",
      "soup blended smooth",
      "bread dough",
      "Varoma",
      "chocolate melting",
      "mayonnaise",
      "reverse stirring",
      "slow-cooked stew",
      "whipped cream",
      "spices milled",
      "exceeding bowl capacity",
      "oven/rest step",
      "accented sauté",
      "deep-fry alias",
      "cake batter mixing",
      "custard egg sauce",
      "multi-section recipe",
      "other equipment converts to Thermomix",
      "manual step suggestion",
      "mayonnaise with food processor and blender equipment",
      "hollandaise with stick blender and butterfly",
      "custard with saucepan and whisk equipment",
      "microwave chocolate melting and buttercream",
      "flour cooked in fat gets heat",
      "condensed-milk caramel gets heat",
      "simmered soup keeps a blend sub-step",
      "manual caramel cooking steps and microwave chocolate melt convert in post-processing",
      "pavlova fold sub-step and oven shaping/baking stay manual",
      "steamed fish sauce boils at 100 °C and plating stays manual",
      "beef stew cornstarch slurry gets a gentle stir sub-step",
      "bread machine kneading, proving and manual baking",
      "overnight marinade stays manual",
      "chilli frying is sauté and separate-pan tadka stays manual",
      "buttercream keeps a mix sub-step with melting chocolate",
      "small boiling sauce gets about 4 minutes at 100 °C",
      "cream reheated gently at 90 °C",
      "first caramel simmer step is cook_caramel",
      "mashed potatoes stay mash and never blend_smooth",
      "pesto chop then oil emulsify",
      "long onion cooking caramelises at 120 C",
      "melt butter with flour is a roux",
      "rice cooking continuation after basket",
      "whisk egg yolks and sugar is mix_combine",
      "yolks lemon salt before oil is mix_combine",
      "B11 hollandaise pour, yolk and final blitz override cold emulsify",
      "B14 stovetop potato boil becomes simmer while mash keep-warm, serve and make-ahead stay manual",
      "B24 stovetop rice becomes cook_rice_basket while rest, oven and microwave stay manual",
      "B19 onion softening is sauté at 120 C, not simmer",
      "B10 long simmer over the manual cap uses Slow Cook on TM6/TM7 and keeps the stated time on TM31/TM5",
      "B09 tomatoes cooked down to a paste are sauté at 120 C",
      "B10 unknown thicken id maps to bechamel_white_sauce",
      "unknown warm_up id on a keep-warm stock step becomes manual_offmachine",
      "B02 cream reheat draft warm_milk 5 min becomes 2–3 min",
      "B22 chocolate melting is the main melt_chocolate action",
      "B10 Slow Cook draft without a time gets the stated 2 hours",
      "B15 pouring or spreading caramel onto the base stays manual_offmachine",
      "B11 broccoli soup boil-then-simmer step is a simmer and the pot step stays heating",
      "B11 stovetop boil, drain and transfer stays manual_offmachine",
      "B12 fish dusting stays manual_offmachine",
      "B12 serving, seasoning and ladling stay manual_offmachine",
      "B12 bread machine loading stays manual_offmachine and cycle selection is knead_dough",
      "B12 broccoli florets cook then blend as a heating step with blend sub-step",
      "B12 broccoli florets blend draft becomes simmer with blend sub-step",
      "B25 blend mode keeps speed 8 and no soup speed warning",
      "B13 B04 stock-and-water saucepan keep-warm draft warm_milk becomes manual_offmachine",
      "B13 B15 chocolate melt burst time 4 x 30 sec is 2 minutes",
      "B13 B26 step 8 heated pot cook draft mix_combine becomes simmer with the stated time",
      "B14 bread-machine loading and adding steps stay manual_offmachine while cycle selection and watching knead_dough stay",
      "B14 B16 caramelising onions stated range uses lower time 20 min and keeps first 30 min stage",
      "B14 B12 stated 2 minute whisk time kept as 120 s mix_combine",
      "B14 B16 flour roux cooks at 100 C speed 1 for 1 minute",
      "B14 B11 prep-only container placement stays manual_offmachine while the blitz combines",
      "B14 prep-only pot and water placement stays manual_offmachine while the next simmer step cooks",
      "B15 B06 cake batter stand-mixer 2 min stays 20 s",
      "B15 B04 risotto resting set-aside 2 mins is not a mixing time and stays 20 s",
      "B15 B10 ragu doneness and seasoning step stays manual_offmachine",
      "B15 B12 tempering milk into eggs while whisking stays emulsify 60 s",
      "B16 B10 bechamel sauce step drafted simmer becomes bechamel_white_sauce at 90 C speed 4",
      "B16 B14 potatoes boiled in a pot become simmer, never steam_basket",
      "B16 B26 stated range 4 to 7 minutes on a simmer uses the upper 420 s",
      "B16 B18 duplicate step index is dropped and the missing step is filled as manual with a repair flag",
      "B17 B10 ragu readiness check with bechamel ingredients stays manual_offmachine",
      "B17 B10 warming milk in a saucepan stays warm_milk at 90 C speed 2 with the stated time",
      "B17 B15 condensed-milk caramel drafted as custard becomes cook_caramel at 110 C speed 2 reverse",
      "B17 B13 mixing dry ingredients in a bowl with a wooden spoon becomes mix_combine 20 s",
      "B18 B04 risotto rice step drafted sauté stays risotto and meanwhile pan-frying stays manual",
      "B18 B25 stirring cream into hot soup gets 90 C reverse speed 2",
      "B19 B25 stirring cream into hot soup drafted warm_milk stays mix_combine 20 s at 90 C reverse speed 2",
      "B19 B15 condensed-milk caramel drafted emulsify becomes cook_caramel even with an egg flip in another step",
      "B19 B01 cooking chicken in fat in a fry pan becomes sauté, not melt_butter",
      "B19 B26 sauté with a stated 8 to 10 minute range keeps the stated time",
      "B20 B19 a stated simmer stays simmer at 100 C reverse speed 1 instead of Slow Cook",
      "B20 B13 combining wet ingredients into dry dough becomes mix_combine 20 s speed 3",
      "B21 B04 risotto step drafted manual stays risotto 960 s 100 C spoon reverse",
      "B21 B04 risotto step with no technique stays risotto 960 s 100 C spoon reverse",
      "B21 B13 Add wet with no technique becomes mix_combine 20 s speed 3",
      "B22 B26 broccoli cheese soup moves chopped broccoli and grated cheese prep steps first ending set aside",
      "B22 AI tries to reorder cooking steps out of order and the server repairs them back",
      "B22 combined consecutive steps keep sourceStepIndexes, reordered prep step and metric amounts through reviewer corrections",
      "B22b B10 prep chop and saute share sourceStepIndexes [0] without dropping the cooking step",
      "B22b B21 ginger chop and steam_varoma share sourceStepIndexes [0] without dropping the steam step",
      "B22b B25 onion chop keeps a prep time at most 15 s instead of inheriting the 900 s saute time",
      "B22b B01 browning marinated chicken stays a cooking step and is not turned manual by the marinating rule",
      "B22b B18 combining dry and wet dough ingredients in the bowl stays mix_combine 20 s speed 3",
      "B22b B10 combined ragu cooking step with a doneness and seasoning check stays a cooking step",
      "B22b B07 combining kneading and proving keeps the fermentation step separate on TM6/TM7 and manual on TM31/TM5",
      "B22b B17 metric step amounts never insert inside an already metric oil phrase",
      "B22b B26 partial and prepped broccoli references keep no repeated full weight after an earlier step quantified it",
      "B23 bowl capacity: 2.1 L overflows the TM31 2.0 L bowl but fits the TM5/TM6/TM7 2.2 L bowl",
      "B23 Varoma / simmering-basket opportunity while the bowl simmers with capacity to spare",
      "B23 wet-to-dry cleaning note: rinse and dry the bowl before dry milling after savoury sauté",
      "B23 same-base cleaning note: no need to clean the bowl for continuing soup or sauce",
      "B23 manual timer cap clamp: TM31 7200s becomes 3600s with a split-timer note",
      "B23 manual timer cap clamp: TM5 10800s becomes 5940s with a split-timer note",
      "B23 S32 nut butter roast before grind stays in original order (never reordered)",
      "B24b B04 split original step 1 into sauté and rice/risotto merges into one risotto step at 100 C spoon speed",
      "B24b B03 split broth and sour cream steps keep the sour cream simmer as its own step after the mixer step",
      "B24b S01 Thai green curry split simmer step keeps the green beans clause and the 12 minute simmer time",
      "B24b genuine duplicate non-reordered converted step with the same instruction is still dropped",
      "B26 Broccoli Cheese Soup occupied-bowl dry prep moves to the empty bowl",
      "B27 Tomato Soup chop then same-bowl saute keeps chopped onions and garlic in the bowl, adds oil and never sets aside",
      "B27 chopped onion set aside stays when a different bowl step (grate cheese and empty the bowl) comes before it is used",
      "B27 moved prep set aside stays when the bowl is needed in between before the chopped food is used",
    ]) {
      assert.match(covers, new RegExp(phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    }
    for (const entry of cases.recipes) {
      const aiSteps = goldenAiSteps(entry, "TM6");
      // Legacy fixtures without explicit sourceStepIndexes rely on alignment repair.
      if (!aiSteps.every((step) => Array.isArray(step.sourceStepIndexes))) continue;
      const covered = new Set(aiSteps.flatMap((step) => step.sourceStepIndexes ?? []));
      for (let index = 0; index < entry.recipe.steps.length; index += 1) {
        assert.ok(covered.has(index), `${entry.id} covers recipe step ${index + 1}`);
      }
    }
    assert.equal(expected.promptVersion, PROMPT_VERSION);
    assert.equal(expected.profileVersion, profileVersion);
  });

  for (const entry of cases.recipes) {
    it(`${entry.id}: mocked conversion matches expected settings on every model`, async () => {
      for (const model of THERMOMIX_MODELS) {
        const want = expected.models[entry.id]?.[model];
        assert.ok(want, `${entry.id} missing expected ${model}`);
        const got = await runGoldenMockedCase(entry, model);
        assert.deepEqual(got, want, `${entry.id} ${model}`);
      }
    });
  }

  it("flags a recipe over bowl capacity and an unsafe hot-speed override", async () => {
    const big = cases.recipes.find((entry) => entry.id === "big-batch");
    assert.ok(big);
    const capacity = await runGoldenMockedCase(big, "TM6");
    assert.equal(
      capacity[0]!.flags.some(
        (flag) =>
          flag.code === "bowl_capacity" &&
          flag.severity === "warning" &&
          /exceeds the TM6 2\.2 L bowl max/.test(flag.message)
      ),
      true
    );

    const risotto = cases.recipes.find((entry) => entry.id === "risotto-stir");
    assert.ok(risotto);
    const unsafeLibrary = buildTechniqueLibrary([
      {
        techniqueId: "simmer",
        model: "TM6",
        settings: { timeSec: 1200, temperature: 100, speed: "8", reverse: true },
        createdAt: "2026-12-20T00:00:00.000Z",
        updatedAt: "2026-12-20T00:00:00.000Z",
      },
    ]);
    const hot = await runGoldenMockedCase(risotto, "TM6", { library: unsafeLibrary });
    const simmerFlags = hot[2]!.flags;
    assert.equal(
      simmerFlags.some((flag) => flag.code === "speed_with_heat" && flag.severity === "warning"),
      true
    );
    assert.equal(
      simmerFlags.some((flag) => flag.code === "hot_speed" && flag.severity === "warning"),
      true
    );
  });

  it("preserves combined and moved-prep structure plus metric amounts through reviewer corrections", async () => {
    const entry = cases.recipes.find((item) => item.id === "b22-combined-step-reviewer");
    assert.ok(entry);
    for (const model of THERMOMIX_MODELS) {
      let call = 0;
      const fetchImpl = (async () => {
        call += 1;
        const payload =
          call === 1
            ? { steps: goldenAiSteps(entry, model) }
            : {
                corrections: [
                  {
                    stepIndex: 0,
                    techniqueId: null,
                    timeSec: null,
                    temperature: null,
                    speed: null,
                    reverse: null,
                    mode: null,
                    accessory: null,
                    note: "Chop briefly and set aside.",
                    subSteps: null,
                    reason: "Clear prep note.",
                  },
                ],
              };
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as unknown as typeof fetch;
      const result = await convertRecipe({
        recipe: entry.recipe,
        model,
        settings: goldenSettings({
          reviewer: {
            enabled: true,
            provider: "openai",
            model: "gpt-4.1-mini",
            baseUrl: "",
            useMainKey: true,
          },
        }),
        apiKey: "golden-mock-key",
        fetchImpl,
      });
      assert.equal(result.steps.length, 3, `${model} combined count`);
      assert.equal(result.steps[0]!.reordered, true, `${model} prep reordered`);
      assert.deepEqual(result.steps[0]!.sourceStepIndexes, [2], `${model} prep source`);
      assert.match(result.steps[0]!.text ?? "", /300 g broccoli/, `${model} prep metric`);
      assert.equal(result.steps[0]!.note, "Chop briefly and set aside.", `${model} prep note`);
      assert.deepEqual(result.steps[1]!.sourceStepIndexes, [0, 1], `${model} combined source`);
      assert.match(result.steps[1]!.text ?? "", /500 ml stock/, `${model} combined metric`);
      assert.deepEqual(result.steps[2]!.sourceStepIndexes, [3], `${model} last source`);
      assert.match(result.steps[2]!.text ?? "", /300 g broccoli/, `${model} last broccoli`);
      assert.match(result.steps[2]!.text ?? "", /40 g butter/, `${model} last butter`);
      assert.match(result.steps[2]!.text ?? "", /150 g cheddar cheese/, `${model} last cheese`);
      assert.equal(result.reviewer.status, "applied", `${model} reviewer applied`);
      assert.equal(
        result.reviewer.changes.some(
          (change) => change.stepIndex === 0 && change.fields.includes("note")
        ),
        true,
        `${model} reviewer change recorded`
      );
    }
  });

  it("removes set aside that the reviewer reintroduces for the same-bowl Tomato Soup chop", async () => {
    const entry = cases.recipes.find((item) => item.id === "b27-tomato-soup-same-bowl-chop");
    assert.ok(entry);
    for (const model of THERMOMIX_MODELS) {
      let call = 0;
      const fetchImpl = (async () => {
        call += 1;
        const payload =
          call === 1
            ? { steps: goldenAiSteps(entry, model) }
            : {
                corrections: [
                  {
                    stepIndex: 0,
                    techniqueId: null,
                    timeSec: null,
                    temperature: null,
                    speed: null,
                    reverse: null,
                    mode: null,
                    accessory: null,
                    note: "Chop the garlic and onions and set aside.",
                    subSteps: null,
                    reason: "Restored set-aside wording.",
                  },
                ],
              };
        return new Response(
          JSON.stringify({ choices: [{ message: { content: JSON.stringify(payload) } }] }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }) as unknown as typeof fetch;
      const result = await convertRecipe({
        recipe: entry.recipe,
        model,
        settings: goldenSettings({
          reviewer: {
            enabled: true,
            provider: "openai",
            model: "gpt-4.1-mini",
            baseUrl: "",
            useMainKey: true,
          },
        }),
        apiKey: "golden-mock-key",
        fetchImpl,
      });
      const allText = result.steps
        .flatMap((step) => [
          step.text ?? "",
          step.note ?? "",
          ...(step.subSteps ?? []).map((sub) => sub.text ?? ""),
        ])
        .join(" ");
      assert.doesNotMatch(allText, /set aside/i, `${model} no set aside`);
      assert.doesNotMatch(result.steps[0]!.text ?? "", /set aside/i, `${model} prep text`);
      assert.equal(result.steps[0]!.reordered, undefined, `${model} not reordered`);
      assert.doesNotMatch(
        result.steps[1]!.text ?? "",
        /chopped onions|chopped garlic|50 g garlic|300 g onions/i,
        `${model} sauté does not re-add chopped food`
      );
      assert.match(result.steps[1]!.text ?? "", /oil/i, `${model} oil stays`);
    }
  });

  it("warns when the merged Tomato Soup sauté drops the tomato paste", async () => {
    const entry = cases.recipes.find((item) => item.id === "b27-tomato-soup-same-bowl-chop");
    assert.ok(entry);
    for (const model of THERMOMIX_MODELS) {
      const aiSteps = goldenAiSteps(entry, model).map((step) => {
        if (step.stepIndex !== 1) return step;
        const rest = { ...step };
        delete rest.subSteps;
        return {
          ...rest,
          text: "Add 20 ml olive oil and sauté for 2 min until soft and translucent.",
          sourceStepIndexes: [1, 2],
          ingredientRefs: [2, 1, 0],
        };
      });
      const result = await convertRecipe({
        recipe: entry.recipe,
        model,
        settings: goldenSettings(),
        apiKey: "golden-mock-key",
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({
              choices: [{ message: { content: JSON.stringify({ steps: aiSteps }) } }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } }
          )) as unknown as typeof fetch,
      });
      const sauté = result.steps.find((step) =>
        [step.stepIndex, ...(step.sourceStepIndexes ?? [])].includes(1)
      );
      assert.ok(sauté, `${model} sauté step`);
      assert.equal(
        sauté.flags.some(
          (flag) => flag.code === "ingredient_missing" && /tomato paste/.test(flag.message)
        ),
        true,
        `${model} missing tomato paste warning`
      );
    }
  });

  it("covers yoghurt through marinated chicken and keeps the truly missing butter warning", async () => {
    const marinated = cases.recipes.find(
      (item) => item.id === "b22b-b01-marinated-browning-not-manual"
    );
    assert.ok(marinated);
    for (const model of THERMOMIX_MODELS) {
      const result = await runGoldenMockedCase(marinated, model);
      const text = result
        .flatMap((step) => [step.text ?? "", ...(step.subSteps ?? []).map((sub) => sub.text ?? "")])
        .join(" ");
      assert.match(text, /marinad/i, `${model} names the marinade`);
      assert.equal(
        result.some((step) =>
          step.flags.some(
            (flag) => flag.code === "ingredient_missing" && /yoghurt/.test(flag.message)
          )
        ),
        false,
        `${model} yoghurt covered by marinade`
      );
    }

    const risotto = cases.recipes.find((item) => item.id === "b24b-b04-split-risotto");
    assert.ok(risotto);
    for (const model of THERMOMIX_MODELS) {
      const result = await runGoldenMockedCase(risotto, model);
      const text = result
        .flatMap((step) => [step.text ?? "", ...(step.subSteps ?? []).map((sub) => sub.text ?? "")])
        .join(" ");
      assert.doesNotMatch(text, /butter/i, `${model} butter is absent from converted text`);
      const butterFlag = result
        .flatMap((step) => step.flags)
        .find((flag) => flag.code === "ingredient_missing" && /butter/.test(flag.message));
      assert.ok(butterFlag, `${model} keeps the butter warning`);
      assert.match(butterFlag.message, /from original step 3/);
    }
  });
});
