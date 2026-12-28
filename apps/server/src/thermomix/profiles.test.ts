import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  getLibrary,
  getTechnique,
  libraryVersion,
  techniqueSettingsFor,
  techniquesForModel,
} from "./library.js";
import { getProfile, getProfiles, profileVersion } from "./profiles.js";
import { THERMOMIX_MODELS } from "@ladlelink/types";

describe("Thermomix seed loaders", () => {
  it("loads profiles with versions and every status flag intact", () => {
    const profiles = getProfiles();
    assert.equal(profiles.schemaVersion, 1);
    assert.equal(profileVersion, "2026-12-21.1");
    assert.equal(profiles.profileVersion, profileVersion);
    assert.deepEqual(Object.keys(profiles.models).sort(), [...THERMOMIX_MODELS].sort());

    const tm31 = getProfile("TM31");
    assert.equal(tm31.bowlCapacityL.value, 2.0);
    assert.equal(tm31.temperature.steps?.status, "verified");
    assert.deepEqual(tm31.temperature.steps?.value, [37, 50, 60, 70, 80, 90, 100]);
    assert.equal(tm31.temperature.maxManualC.value, 100);
    assert.equal(tm31.accessories?.butterflyMaxSpeed?.value, 4);
    assert.equal(tm31.accessories?.butterflyMaxSpeed?.status, "verified");
    assert.equal(tm31.speeds.halfSteps.status, "UNVERIFIED");

    for (const model of ["TM5", "TM7"] as const) {
      const profile = getProfile(model);
      assert.equal(profile.bowlCapacityL.value, 2.2);
      assert.equal(profile.temperature.minC.value, 37);
      assert.equal(profile.temperature.steps?.value, null);
      assert.equal(profile.temperature.steps?.status, "UNVERIFIED");
    }
    const tm6Profile = getProfile("TM6");
    assert.equal(tm6Profile.bowlCapacityL.value, 2.2);
    assert.equal(tm6Profile.temperature.minC.value, 37);
    assert.equal(tm6Profile.temperature.steps?.status, "verified");
    assert.equal(tm6Profile.temperature.steps?.value?.includes(98), true);
    assert.equal(tm6Profile.temperature.steps?.value?.includes(120), true);
    assert.equal(tm6Profile.time.maxMin?.value, 99);
    assert.equal(getProfile("TM6").temperature.maxManualC.value, 120);
    assert.equal(getProfile("TM6").temperature.maxManualC.status, "verified");
    assert.equal(getProfile("TM6").accessories?.butterflyMaxSpeed?.value, 4);
    assert.equal(getProfile("TM6").accessories?.butterflyMaxSpeed?.status, "verified");

    const tm7 = getProfile("TM7");
    assert.equal(tm7.temperature.maxManualC.status, "UNVERIFIED");
    assert.equal(tm7.speeds.halfSteps.value, true);
    assert.equal(tm7.speeds.halfSteps.status, "UNVERIFIED");
    assert.equal(tm7.accessories?.butterflyMaxSpeed?.value, 4);
    assert.equal(tm7.accessories?.butterflyMaxSpeed?.status, "verified");
    assert.match(tm7.accessories!.butterflyMaxSpeed!.sources.join(" "), /Thermomix_TM7_Manual/);
    assert.deepEqual(tm7.varoma.value, { capacityLWithTray: 6.8, steamingMaxSpeed: 5 });
    assert.equal(tm7.modes.value.includes("steaming"), true);
    assert.equal(getProfile("TM5").speeds.halfSteps.status, "UNVERIFIED");
    assert.deepEqual(getProfile("TM5").speeds.turbo.value.pulseSeconds, [0.5, 1, 2]);
    assert.equal(getProfile("TM31").modes.value.includes("dough"), true);
    assert.equal(getProfile("TM6").modes.value.includes("slow_cook"), true);
  });

  it("loads the technique library with labels, statuses and per-model settings", () => {
    const library = getLibrary();
    assert.equal(library.schemaVersion, 1);
    assert.equal(libraryVersion, "2026-12-26.1");
    assert.equal(library.libraryVersion, libraryVersion);
    assert.equal(library.techniques.length, 45);
    assert.equal(getTechnique("whip_cream")?.status, "UNVERIFIED");
    assert.equal(getTechnique("pulse_chop")?.status, "verified");
    assert.equal(getTechnique("chop_coarse")?.label, "Chop coarsely");
    assert.equal(getTechnique("chop_coarse")?.status, "typical");
    assert.ok(getTechnique("manual_offmachine"));

    for (const id of [
      "custard_egg_sauce",
      "bechamel_white_sauce",
      "hollandaise",
      "risotto",
      "cook_rice_basket",
      "mix_batter",
      "whip_egg_whites",
      "caramelise_onions",
      "cook_roux",
      "cook_caramel",
    ]) {
      assert.ok(getTechnique(id), id);
    }
    assert.equal(techniqueSettingsFor("cook_roux", "TM7")?.temperature, 100);
    assert.equal(techniqueSettingsFor("cook_roux", "TM7")?.speed, "1");
    assert.equal(techniqueSettingsFor("cook_caramel", "TM7")?.temperature, 110);
    assert.equal(techniqueSettingsFor("cook_caramel", "TM31")?.temperature, 100);
    assert.equal(techniqueSettingsFor("melt_butter", "TM7")?.temperature, 60);
    assert.deepEqual(techniqueSettingsFor("custard_egg_sauce", "TM7"), {
      timeSec: 300,
      temperature: 80,
      speed: "4",
      reverse: false,
    });
    assert.equal(techniqueSettingsFor("cook_rice_basket", "TM7")?.speed, "4");
    assert.equal(techniqueSettingsFor("cook_rice_basket", "TM7")?.accessory, "simmering_basket");
    assert.equal(techniqueSettingsFor("hollandaise", "TM6")?.accessory, "butterfly");
    assert.equal(techniqueSettingsFor("caramelise_onions", "TM31")?.temperature, "varoma");
    assert.equal(techniqueSettingsFor("caramelise_onions", "TM7")?.temperature, 120);

    const tm31Saute = techniqueSettingsFor("saute", "TM31");
    assert.equal(tm31Saute?.temperature, "varoma");
    const tm6Saute = techniqueSettingsFor("saute", "TM6");
    assert.equal(tm6Saute?.temperature, 120);
    assert.equal(tm6Saute?.speed, "1");
    assert.equal(techniqueSettingsFor("slow_cook", "TM5"), null);
    assert.equal(techniqueSettingsFor("slow_cook", "TM6")?.mode, "slow_cook");
    assert.equal(techniqueSettingsFor("missing", "TM6"), null);

    const tm31Techniques = techniquesForModel("TM31");
    assert.equal(
      tm31Techniques.some((technique) => technique.id === "slow_cook"),
      false
    );
    assert.equal(
      tm31Techniques.some((technique) => technique.id === "whip_cream"),
      true
    );
    for (const technique of tm31Techniques) {
      assert.ok(technique.settings.TM31);
    }
  });
});
