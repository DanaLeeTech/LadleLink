import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TemperatureText } from "./TemperatureText.tsx";

function html(text: string, includeKelvin = false): string {
  return renderToStaticMarkup(createElement(TemperatureText, { text, includeKelvin }));
}

describe("TemperatureText", () => {
  it("renders plain text without buttons when there is no temperature", () => {
    assert.equal(html("Mix the batter."), "Mix the batter.");
  });

  it("renders each temperature as a tappable button with its authored text", () => {
    const markup = html("Bake at 200c, then rest.");
    assert.match(markup, /<button[^>]*class="temp-toggle"[^>]*>200c<\/button>/);
    assert.match(markup, /aria-label="200c, Celsius\. Switch to Fahrenheit\."/);
    assert.match(markup, /Bake at <button/);
    assert.match(markup, /<\/button>, then rest\./);
  });

  it("names Kelvin as the next unit when the setting is on", () => {
    assert.match(html("400f", true), /Switch to Kelvin\./);
  });

  it("can start in Celsius for a US recipe shown in another region", () => {
    const markup = renderToStaticMarkup(
      createElement(TemperatureText, { text: "Bake at 350F.", defaultUnit: "c" })
    );
    assert.match(markup, />177C<\/button>/);
    assert.match(markup, /aria-label="177C, Celsius\. Switch to Fahrenheit\."/);
  });

  it("starts °F in Celsius but keeps authored Celsius and Kelvin as written", () => {
    const markup = renderToStaticMarkup(
      createElement(TemperatureText, {
        text: "Start at 380F, set 200C, finish at 300K.",
        defaultUnit: "c",
      })
    );
    assert.match(markup, />193C<\/button>/);
    assert.match(markup, />200C<\/button>/);
    assert.match(markup, />300K<\/button>/);
    // Tapping still cycles back to the authored Fahrenheit.
    assert.match(markup, /aria-label="193C, Celsius\. Switch to Fahrenheit\."/);
  });
});
