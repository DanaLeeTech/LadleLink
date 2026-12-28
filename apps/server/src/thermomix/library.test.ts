import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildTechniqueLibrary, normaliseTechniqueName, resolveTechnique } from "./library.js";

describe("Thermomix technique matcher", () => {
  it("normalises case, accents, Unicode decomposition and separators", () => {
    assert.equal(normaliseTechniqueName("  Sauté  "), "saute");
    assert.equal(normaliseTechniqueName("SAUTÉ"), "saute");
    assert.equal(normaliseTechniqueName("saute\u0301"), "saute");
    assert.equal(normaliseTechniqueName("chop_coarse"), "chop coarse");
    assert.equal(normaliseTechniqueName("chop-coarse"), "chop coarse");
    assert.equal(normaliseTechniqueName("chop - coarse"), "chop coarse");
    assert.equal(normaliseTechniqueName("chop__coarse"), "chop coarse");
  });

  it("matches ids and labels regardless of accents, case, Unicode form and separators", () => {
    for (const name of ["sauté", "SAUTÉ", "Sauté", "saute\u0301", "saute", "SAUTE"]) {
      assert.equal(resolveTechnique(name)?.id, "saute", name);
    }
    for (const name of ["chop_coarse", "chop-coarse", "chop coarse", "CHOP__COARSE"]) {
      assert.equal(resolveTechnique(name)?.id, "chop_coarse", name);
    }
    assert.equal(resolveTechnique("Purée")?.id, "puree");
    assert.equal(resolveTechnique("MELT CHOCOLATE")?.id, "melt_chocolate");
    assert.equal(resolveTechnique("Cook béchamel or white sauce")?.id, "bechamel_white_sauce");
  });

  it("maps safe aliases to existing library ids only", () => {
    const cases: Array<[string, string]> = [
      ["sautee", "saute"],
      ["sauteing", "saute"],
      ["fry gently", "saute"],
      ["sweat", "saute"],
      ["sweating", "saute"],
      ["soften", "saute"],
      ["softening", "saute"],
      ["cook onions", "saute"],
      ["chopping", "chop_coarse"],
      ["dice", "chop_coarse"],
      ["mince", "chop_fine"],
      ["crush", "chop_fine"],
      ["blitz", "blend_smooth"],
      ["liquidise", "blend_smooth"],
      ["process", "blend_smooth"],
      ["purée", "puree"],
      ["kneading", "knead_dough"],
      ["melt chocolate", "melt_chocolate"],
      ["melt butter", "melt_butter"],
      ["warm milk", "warm_milk"],
      ["heat cream", "warm_milk"],
      ["whip cream", "whip_cream"],
      ["whip egg whites", "whip_egg_whites"],
      ["varoma", "steam_varoma"],
      ["simmering", "simmer"],
      ["boil", "simmer"],
      ["mayonnaise", "emulsify"],
      ["make hollandaise", "hollandaise"],
      ["hollandaise sauce", "hollandaise"],
      ["stick blender hollandaise", "hollandaise"],
      ["custard", "custard_egg_sauce"],
      ["creme anglaise", "custard_egg_sauce"],
      ["egg custard", "custard_egg_sauce"],
      ["bechamel", "bechamel_white_sauce"],
      ["roux", "cook_roux"],
      ["caramel sauce", "cook_caramel"],
      ["buttercream", "mix_combine"],
      ["risotto", "risotto"],
      ["cook rice", "cook_rice_basket"],
      ["caramelise onions", "caramelise_onions"],
      ["bake", "manual_offmachine"],
      ["baking", "manual_offmachine"],
      ["roast", "manual_offmachine"],
      ["grill", "manual_offmachine"],
      ["broil", "manual_offmachine"],
      ["preheat oven", "manual_offmachine"],
      ["deep fry", "manual_offmachine"],
      ["deep-fried", "manual_offmachine"],
      ["refrigerate", "manual_offmachine"],
      ["chill", "manual_offmachine"],
      ["cool", "manual_offmachine"],
      ["marinate", "manual_offmachine"],
      ["rest", "manual_offmachine"],
      ["serve", "manual_offmachine"],
      ["garnish", "manual_offmachine"],
      ["microwave", "manual_offmachine"],
      ["toast", "manual_offmachine"],
      ["temper", "manual_offmachine"],
      ["grate", "grate"],
    ];
    for (const [name, id] of cases) assert.equal(resolveTechnique(name)?.id, id, name);
  });

  it("resolves risky aliases only with clear step context", () => {
    assert.equal(resolveTechnique("melt"), undefined);
    assert.equal(
      resolveTechnique("melt", undefined, { text: "Melt the chocolate." })?.id,
      "melt_chocolate"
    );
    assert.equal(
      resolveTechnique("melt", undefined, { text: "Melt the butter." })?.id,
      "melt_butter"
    );
    assert.equal(resolveTechnique("melt", undefined, { text: "Melt the mixture." }), undefined);
    assert.equal(
      resolveTechnique("melt", undefined, { text: "Melt it.", ingredients: ["dark chocolate"] })
        ?.id,
      "melt_chocolate"
    );

    assert.equal(resolveTechnique("brown"), undefined);
    assert.equal(resolveTechnique("brown", undefined, { text: "Brown the onions." })?.id, "saute");
    assert.equal(
      resolveTechnique("browning", undefined, { text: "Brown the beef mince." })?.id,
      "brown_meat"
    );
    assert.equal(resolveTechnique("brown", undefined, { text: "Brown the butter." }), undefined);

    assert.equal(resolveTechnique("heat"), undefined);
    assert.equal(
      resolveTechnique("warm", undefined, { text: "Warm the milk gently." })?.id,
      "warm_milk"
    );
    assert.equal(
      resolveTechnique("heat", undefined, { text: "Heat the oil in a pan." }),
      undefined
    );
    assert.equal(
      resolveTechnique("heat", undefined, { text: "Preheat the oven." })?.id,
      "manual_offmachine"
    );

    assert.equal(resolveTechnique("steam"), undefined);
    assert.equal(resolveTechnique("steaming"), undefined);
    assert.equal(
      resolveTechnique("steam", undefined, { text: "Steam the fish in the Varoma." })?.id,
      "steam_varoma"
    );
    assert.equal(
      resolveTechnique("steam", undefined, {
        text: "Steam the vegetables in the simmering basket.",
      })?.id,
      "steam_basket"
    );
    assert.equal(
      resolveTechnique("steam", undefined, { text: "Cook rice in the simmering basket." })?.id,
      "cook_rice_basket"
    );

    assert.equal(
      resolveTechnique("fry", undefined, { text: "Deep-fry the chips." })?.id,
      "manual_offmachine"
    );
    assert.equal(
      resolveTechnique("fry", undefined, { text: "Fry the onions gently." })?.id,
      "saute"
    );
    assert.equal(
      resolveTechnique("beat", undefined, { text: "Beat the cream to soft peaks." })?.id,
      "whip_cream"
    );
    assert.equal(
      resolveTechnique("beat", undefined, { text: "Beat the egg whites stiff." })?.id,
      "whip_egg_whites"
    );
    assert.equal(
      resolveTechnique("whisk", undefined, { text: "Whisk the cream until thick." })?.id,
      "whip_cream"
    );
    assert.equal(
      resolveTechnique("whisk", undefined, { text: "Whisk the egg whites." })?.id,
      "whip_egg_whites"
    );
    assert.equal(resolveTechnique("whisk"), undefined);
    assert.equal(
      resolveTechnique("beat", undefined, { text: "Beat the eggs and sugar." })?.id,
      "mix_combine"
    );
    assert.equal(
      resolveTechnique("shred", undefined, { text: "Shred the cooked chicken." })?.id,
      "manual_offmachine"
    );
    assert.equal(resolveTechnique("shred", undefined, { text: "Shred the cheese." })?.id, "grate");
    assert.equal(
      resolveTechnique("caramelise", undefined, { text: "Caramelise the onions slowly." })?.id,
      "caramelise_onions"
    );
    assert.equal(
      resolveTechnique("caramelise", undefined, { text: "Caramelise the sugar for toffee." })?.id,
      "manual_offmachine"
    );
    assert.equal(
      resolveTechnique("caramelise", undefined, { text: "Caramelise the mixture." }),
      undefined
    );
    assert.equal(
      resolveTechnique("caramel", undefined, {
        text: "Cook the butter, sugar and condensed milk into caramel.",
      })?.id,
      "cook_caramel"
    );
    assert.equal(
      resolveTechnique("caramel", undefined, { text: "Make dry caramel sugar work." })?.id,
      "manual_offmachine"
    );
    assert.equal(
      resolveTechnique("buttercream", undefined, { text: "Beat the buttercream." })?.id,
      "mix_combine"
    );
    assert.equal(resolveTechnique("varoma")?.id, "steam_varoma");
  });

  it("includes custom techniques and overrides", () => {
    const library = buildTechniqueLibrary(
      [
        {
          techniqueId: "saute",
          model: "TM6",
          settings: { timeSec: 90, speed: "2" },
          createdAt: "2026-12-20T00:00:00.000Z",
          updatedAt: "2026-12-20T00:00:00.000Z",
        },
      ],
      [
        {
          id: "custom-gentle-fold",
          label: "Gentle Fold",
          models: ["TM6"],
          settings: { TM6: { timeSec: 45, speed: "1" } },
          status: "custom",
          createdAt: "2026-12-20T00:00:00.000Z",
          updatedAt: "2026-12-20T00:00:00.000Z",
        },
      ]
    );
    const saute = resolveTechnique("SAUTÉ", library);
    assert.equal(saute?.id, "saute");
    assert.deepEqual(saute?.settings.TM6, { timeSec: 90, speed: "2" });
    const custom = resolveTechnique("gentle-fold", library);
    assert.equal(custom?.id, "custom-gentle-fold");
    assert.equal(custom?.label, "Gentle Fold");
  });

  it("returns undefined for a genuinely unknown name", () => {
    assert.equal(resolveTechnique("not a real technique"), undefined);
    assert.equal(resolveTechnique("   "), undefined);
  });
});
