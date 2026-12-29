import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  REGION_OPTIONS,
  defaultRecipeRegionFor,
  displayRegionFor,
  legacyPrefsForRegion,
  normaliseMeasurementPrefs,
} from "@ladlelink/units";
import {
  RegionPicker,
  parseRegionSelectValue,
  regionSelectValue,
} from "../components/RegionPicker";

describe("RegionPicker", () => {
  it("groups countries by region and shows the region sizes hint", () => {
    const markup = renderToStaticMarkup(
      createElement(RegionPicker, { region: "us", country: "US", onChange: () => undefined })
    );
    assert.match(markup, /<optgroup label="Australian">/);
    assert.match(markup, /<optgroup label="Metric">/);
    assert.match(markup, /<optgroup label="UK &amp; Ireland">/);
    assert.match(markup, /<option value="country:AU">Australia<\/option>/);
    assert.match(markup, /<option value="country:US" selected="">United States<\/option>/);
    assert.match(markup, /US: 240 ml cup, 14\.8 ml tbsp, 4\.9 ml tsp/);
  });

  it("maps between stored region/country and select values", () => {
    assert.equal(regionSelectValue("us", "US"), "country:US");
    assert.equal(regionSelectValue("uk", "GB"), "country:GB");
    assert.equal(regionSelectValue("jp", null), "region:jp");
    assert.equal(regionSelectValue("mars" as never, "AU"), "");
    assert.deepEqual(parseRegionSelectValue("country:NZ"), { region: "metric", country: "NZ" });
    assert.deepEqual(parseRegionSelectValue("region:jp"), { region: "jp", country: null });
    assert.equal(parseRegionSelectValue("country:nope"), null);
  });
});

describe("settings and display region defaults", () => {
  it("offers all five groups and writes the old fields for older clients", () => {
    assert.equal(REGION_OPTIONS.length, 5);
    assert.deepEqual(
      REGION_OPTIONS.map((option) => option.value),
      ["au", "metric", "uk", "us", "jp"]
    );
    assert.equal(displayRegionFor(legacyPrefsForRegion("au")), "au");
    assert.equal(displayRegionFor(legacyPrefsForRegion("us")), "us");
    assert.equal(displayRegionFor(legacyPrefsForRegion("metric")), "metric");
  });

  it("migrates old browser prefs on load and keeps explicit default recipe regions", () => {
    const au = normaliseMeasurementPrefs({ cupStandard: "metric" });
    assert.equal(au.displayRegion, "au");
    assert.equal(au.defaultRecipeRegion, "au");
    const us = normaliseMeasurementPrefs({ cupStandard: "us", australianMeasures: false });
    assert.equal(us.displayRegion, "us");
    const metric = normaliseMeasurementPrefs({ cupStandard: "metric", australianMeasures: false });
    assert.equal(metric.displayRegion, "metric");
    assert.equal(defaultRecipeRegionFor({ displayRegion: "au", defaultRecipeRegion: "jp" }), "jp");
  });

  it("replaces the old Settings controls with Show recipes in and Default recipe region", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../pages/SettingsPage.tsx"), "utf8");
    assert.match(source, /Show recipes in/);
    assert.match(source, /Default recipe region/);
    assert.doesNotMatch(source, /Cup standard/);
    assert.doesNotMatch(source, /australianMeasures/);
  });

  it("offers None (as entered), grams and every other default unit option", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "../pages/SettingsPage.tsx"), "utf8");
    const wetStart = source.indexOf('id="wetPreferredUnit"');
    const wetSelect = source.slice(wetStart, source.indexOf("</select>", wetStart));
    for (const option of [
      ["none", "None (as entered)"],
      ["ml", "ml"],
      ["l", "l"],
      ["cup", "cup"],
      ["fl_oz", "fl oz (fluid ounces)"],
      ["tbsp", "tbsp"],
      ["tsp", "tsp"],
      ["g", "grams (g)"],
    ]) {
      assert.ok(wetSelect.includes(`<option value="${option[0]}">${option[1]}</option>`));
    }
    assert.equal((wetSelect.match(/<option /g) ?? []).length, 8);
    const dryStart = source.indexOf('id="dryPreferredUnit"');
    const drySelect = source.slice(dryStart, source.indexOf("</select>", dryStart));
    assert.deepEqual(
      [...drySelect.matchAll(/<option value="([^"]+)">([^<]+)<\/option>/g)].map((match) => [
        match[1],
        match[2],
      ]),
      [
        ["none", "None (as entered)"],
        ["g", "g"],
        ["kg", "kg"],
        ["oz", "oz"],
        ["lb", "lb"],
        ["cup", "cup"],
      ]
    );
  });
});
