import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  THERMOMIX_ACCESSORY_ICON_FILES,
  THERMOMIX_REMOVE_BUTTERFLY_MASK_ID,
  prepareThermomixAccessorySvg,
} from "./thermomix-accessory-icon";
import {
  THERMOMIX_ACCESSORY_LABELS,
  type ThermomixAccessoryBadgeKind,
} from "./thermomix-readability";
import { ThermomixAccessoryBadge } from "../components/ThermomixAccessoryBadge";

const here = dirname(fileURLToPath(import.meta.url));
const iconDir = join(here, "../components/thermomix/icons");

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

describe("thermomix accessory icons", () => {
  it("maps each accessory kind to an approved svg file and the icon component loads them as raw files", () => {
    const kinds = [
      ...(Object.keys(THERMOMIX_ACCESSORY_LABELS) as ThermomixAccessoryBadgeKind[]),
      "dough_blade" as const,
    ];
    assert.deepEqual(Object.keys(THERMOMIX_ACCESSORY_ICON_FILES).sort(), [...kinds].sort());
    const componentSource = readFileSync(
      join(here, "../components/ThermomixAccessoryIcon.tsx"),
      "utf8"
    );
    assert.doesNotMatch(componentSource, /<svg|d="M/i);
    for (const kind of kinds) {
      const file = THERMOMIX_ACCESSORY_ICON_FILES[kind];
      assert.match(componentSource, new RegExp(`\\./thermomix/icons/${escapeRegex(file)}\\?raw`));
      const raw = readFileSync(join(iconDir, file), "utf8");
      const html = prepareThermomixAccessorySvg(raw, "r1");
      assert.match(
        html,
        /^<svg aria-hidden="true" focusable="false" class="tm-accessory-glyph-svg"/,
        `${kind} icon is decorative`
      );
      assert.match(html, /viewBox="0 0 24 24"/, `${kind} keeps the 24x24 viewBox`);
      assert.match(html, /stroke="currentColor"/, `${kind} inherits the badge text colour`);
      assert.doesNotMatch(html, /<img/i, `${kind} is inline svg not img`);
    }
  });

  it("gives repeated remove-butterfly icons unique mask ids and keeps the cut ring", () => {
    const raw = readFileSync(
      join(iconDir, THERMOMIX_ACCESSORY_ICON_FILES.remove_butterfly),
      "utf8"
    );
    const first = prepareThermomixAccessorySvg(raw, ":r0:");
    const second = prepareThermomixAccessorySvg(raw, ":r1:");
    const firstId = `${THERMOMIX_REMOVE_BUTTERFLY_MASK_ID}-r0`;
    const secondId = `${THERMOMIX_REMOVE_BUTTERFLY_MASK_ID}-r1`;
    assert.ok(first.includes(`<mask id="${firstId}"`));
    assert.ok(first.includes(`mask="url(#${firstId})"`));
    assert.ok(second.includes(`<mask id="${secondId}"`));
    assert.ok(second.includes(`mask="url(#${secondId})"`));
    assert.notEqual(firstId, secondId);
    assert.ok(!first.includes(`id="${THERMOMIX_REMOVE_BUTTERFLY_MASK_ID}"`));
    assert.ok(
      new RegExp(
        `<mask id="${firstId}"[^>]*><rect[^>]*fill="#fff"/><circle[^>]*fill="#000"/>`
      ).test(first)
    );
    assert.match(first, /<rect[^>]*fill="#fff"\/>/);
    assert.match(first, /<circle[^>]*fill="#000"\/>/);
  });

  it("renders accessory badges with an aria-hidden icon and the visible text label", () => {
    for (const kind of Object.keys(THERMOMIX_ACCESSORY_LABELS) as ThermomixAccessoryBadgeKind[]) {
      const raw = readFileSync(join(iconDir, THERMOMIX_ACCESSORY_ICON_FILES[kind]), "utf8");
      const iconHtml = prepareThermomixAccessorySvg(raw, `case-${kind}`);
      const badge = renderToStaticMarkup(
        createElement(ThermomixAccessoryBadge, {
          accessory: kind,
          label: THERMOMIX_ACCESSORY_LABELS[kind],
          icon: createElement("span", {
            className: "tm-accessory-glyph",
            "aria-hidden": "true",
            dangerouslySetInnerHTML: { __html: iconHtml },
          }),
        })
      );
      const label = THERMOMIX_ACCESSORY_LABELS[kind];
      assert.ok(badge.includes(`<span class="tm-accessory-label">${label}</span>`));
      assert.match(badge, /class="tm-accessory-icon" aria-hidden="true"/);
      assert.match(badge, /<svg aria-hidden="true" focusable="false"/);
      assert.match(badge, /aria-hidden="true"[^>]*><svg/);
      assert.doesNotMatch(badge, /<img/i);
    }
  });
});
