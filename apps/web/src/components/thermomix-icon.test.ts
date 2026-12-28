import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ThermomixIcon } from "./ThermomixIcon.tsx";

describe("ThermomixIcon", () => {
  it("renders Dana's traced icon unchanged, filled with currentColor", () => {
    const html = renderToStaticMarkup(createElement(ThermomixIcon, { className: "tm-icon" }));
    assert.match(html, /viewBox="79 19 831 952"/);
    assert.match(html, /width="34"/);
    assert.match(html, /height="34"/);
    assert.match(html, /fill="currentColor"/);
    assert.match(html, /stroke="none"/);
    assert.match(
      html,
      /<g transform="translate\(0\.000000,990\.000000\) scale\(0\.100000,-0\.100000\)"/
    );
    assert.match(html, /aria-hidden="true"/);
    assert.match(html, /class="tm-icon"/);
    assert.match(html, /<path/);
    assert.doesNotMatch(html, /vorwerk|thermomix/i);
  });
});
