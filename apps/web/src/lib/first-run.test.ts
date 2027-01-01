import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createElement, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FirstRunEmptyState } from "../components/FirstRunEmptyState";
import {
  computeFirstRunArrows,
  firstRunSetupPrefix,
  listEmptyKind,
  type Box,
  type FirstRunLayout,
} from "./first-run";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../styles.css"), "utf8");
const listPage = readFileSync(join(here, "../pages/ListPage.tsx"), "utf8");

function box(left: number, top: number, width: number, height: number): Box {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
  };
}

function renderEmpty(demo?: boolean): string {
  return renderToStaticMarkup(
    createElement(FirstRunEmptyState, {
      importRef: createRef<HTMLAnchorElement>(),
      addRef: createRef<HTMLAnchorElement>(),
      cardRef: createRef<HTMLElement>(),
      ...(demo === undefined ? {} : { demo }),
    })
  );
}

describe("first-run empty state", () => {
  it("shows only at 0 recipes and no search, never while loading", () => {
    assert.equal(listEmptyKind(0, "", false), "first-run");
    assert.equal(listEmptyKind(0, "   ", false), "first-run");
    assert.equal(listEmptyKind(1, "", false), "none");
    assert.equal(listEmptyKind(3, "", false), "none");
    assert.equal(listEmptyKind(0, "soup", false), "search-empty");
    assert.equal(listEmptyKind(1, "soup", false), "none");
    assert.equal(listEmptyKind(0, "", true), "none");
    assert.equal(listEmptyKind(0, "soup", true), "none");
    assert.equal(listEmptyKind(0, "", false, true), "none");
    assert.equal(listEmptyKind(0, "soup", false, true), "none");
  });

  it("never treats a filtered list as first-run when recipes exist", () => {
    assert.equal(listEmptyKind(0, "soup", false, false, true), "search-empty");
    assert.equal(listEmptyKind(0, "", false, false, true), "none");
    assert.equal(listEmptyKind(0, "", false, false, false), "first-run");
    assert.equal(listEmptyKind(2, "", false, false, true), "none");
    assert.equal(listEmptyKind(0, "", true, false, true), "none");
    assert.equal(listEmptyKind(0, "", false, true, true), "none");
  });

  it("shows the list intro only in the first-run state", () => {
    assert.match(
      listPage,
      /\{emptyKind === "first-run" && \(\s*<p className="lede">\s*Scale portions, convert units, and import from a URL or pasted text — all on here!\s*<\/p>\s*\)\}/s
    );
    assert.match(
      listPage,
      /listEmptyKind\(\s*recipes\.length,\s*q,\s*loading,\s*Boolean\(error\),\s*hasAnyRecipes\s*\)/s
    );
    assert.match(listPage, /if \(!query\) setHasAnyRecipes\(data\.length > 0\)/);
  });

  it("uses the full-site wording and the demo wording", () => {
    assert.equal(firstRunSetupPrefix(false), "Setup options are in");
    assert.equal(firstRunSetupPrefix(true), "Units and backup options are in");
    const full = renderEmpty();
    assert.match(full, /Setup options are in<br\/>the /);
    assert.match(full, /first recipe here!/);
    const demo = renderEmpty(true);
    assert.match(demo, /Units and backup options are in<br\/>the /);
    assert.doesNotMatch(demo, /Setup options are in/);
  });

  it("renders real text, a bare hidden hamburger glyph and a decorative SVG overlay", () => {
    const html = renderEmpty(false);
    assert.match(html, /Import or add your<br\/>first recipe here!/);
    assert.match(html, /class="nav-menu-icon first-run-menu-icon" aria-hidden="true"/);
    assert.doesNotMatch(html, /role="img"/);
    assert.doesNotMatch(html, /first-run-arrows/);
  });

  it("places each arrow tip at the bottom centre of its target, 7px below", () => {
    const layout: FirstRunLayout = {
      viewportWidth: 390,
      viewportHeight: 844,
      importButton: box(36, 250, 153, 44),
      addButton: box(201, 250, 153, 44),
      mainNote: box(70, 350, 250, 58),
      secondNote: box(110, 450, 170, 48),
      card: box(16, 120, 358, 500),
      hamburger: box(22.8, 30, 18.4, 18.4),
    };
    const arrows = computeFirstRunArrows(layout);
    assert.deepEqual(arrows.import.tip, { x: 112.5, y: 301 });
    assert.deepEqual(arrows.add.tip, { x: 277.5, y: 301 });
    assert.deepEqual(arrows.setup.tip, { x: 32, y: 55.4 });
    for (const arrow of Object.values(arrows)) {
      assert.match(arrow.line, /^M /);
      assert.match(arrow.head, /^M /);
      assert.ok(arrow.line.endsWith(`${arrow.tip.x} ${arrow.tip.y}`));
      assert.ok(arrow.head.includes(`${arrow.tip.x} ${arrow.tip.y}`));
    }
  });

  it("keeps the left-edge arrow inside the page margin and clear of the card", () => {
    const layout: FirstRunLayout = {
      viewportWidth: 360,
      viewportHeight: 800,
      importButton: box(36, 250, 140, 44),
      addButton: box(188, 250, 136, 44),
      mainNote: box(70, 350, 220, 58),
      secondNote: box(100, 450, 160, 48),
      card: box(16, 120, 328, 480),
      hamburger: box(22.8, 30, 18.4, 18.4),
    };
    const arrows = computeFirstRunArrows(layout);
    const numbers = [...arrows.setup.line.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
    const xs: number[] = [];
    for (let i = 0; i < numbers.length; i += 2) xs.push(numbers[i]!);
    assert.ok(Math.min(...xs) >= 4, "never clipped past the left edge");
    assert.ok(Math.min(...xs) < layout.card.left, "runs outside the card edge");
    assert.ok(Math.min(...xs) < layout.secondNote.left, "starts left of the setup note");
  });

  it("bows phone button arrows outward and turns them upright under each button", () => {
    const layout: FirstRunLayout = {
      viewportWidth: 390,
      viewportHeight: 844,
      importButton: box(36, 250, 153, 44),
      addButton: box(201, 250, 153, 44),
      mainNote: box(70, 350, 250, 58),
      secondNote: box(110, 450, 170, 48),
      card: box(16, 120, 358, 500),
      hamburger: box(22.8, 30, 18.4, 18.4),
    };
    const arrows = computeFirstRunArrows(layout);
    const points = (d: string) => {
      const nums = [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
      const out: { x: number; y: number }[] = [];
      for (let i = 0; i + 1 < nums.length; i += 2) out.push({ x: nums[i]!, y: nums[i + 1]! });
      return out;
    };
    const left = points(arrows.import.line);
    const right = points(arrows.add.line);
    const leftStart = left[0]!;
    const rightStart = right[0]!;
    const leftMid = left[Math.floor(left.length / 2)]!;
    const rightMid = right[Math.floor(right.length / 2)]!;
    assert.ok(Math.abs(leftStart.y - (layout.mainNote.top - 10)) < 0.01);
    assert.ok(Math.abs(rightStart.y - (layout.mainNote.top - 10)) < 0.01);
    assert.ok(leftMid.x < (leftStart.x + arrows.import.tip.x) / 2 - 3, "left arrow bows left");
    assert.ok(rightMid.x > (rightStart.x + arrows.add.tip.x) / 2 + 3, "right arrow bows right");
    for (const [pts, tip] of [
      [left, arrows.import.tip],
      [right, arrows.add.tip],
    ] as const) {
      const prev = pts[pts.length - 2]!;
      assert.ok(Math.abs(prev.x - tip.x) < 2, "enters the tip upright");
      assert.ok(prev.y > tip.y + 1, "enters the tip from below");
      assert.ok(
        pts.every((p) => p.y < layout.mainNote.top - 8),
        "stays above the main note"
      );
    }
  });

  it("leaves a visible gap before the desktop setup note", () => {
    const layout: FirstRunLayout = {
      viewportWidth: 1440,
      viewportHeight: 900,
      importButton: box(955, 260, 80, 44),
      addButton: box(1047, 260, 100, 44),
      mainNote: box(900, 360, 247, 58),
      secondNote: box(300, 450, 190, 48),
      card: box(260, 130, 920, 520),
      hamburger: box(266.8, 30, 18.4, 18.4),
    };
    const arrows = computeFirstRunArrows(layout);
    const first = arrows.setup.line
      .match(/-?\d+(?:\.\d+)?/g)!
      .slice(0, 2)
      .map(Number);
    assert.equal(first[0], 289);
    assert.ok(layout.secondNote.left - first[0]! >= 8);
    assert.ok(layout.secondNote.left - first[0]! <= 12);
  });

  it("keeps arrow order at desktop width", () => {
    const layout: FirstRunLayout = {
      viewportWidth: 1440,
      viewportHeight: 900,
      importButton: box(955, 260, 80, 44),
      addButton: box(1047, 260, 100, 44),
      mainNote: box(900, 360, 247, 58),
      secondNote: box(292, 450, 190, 48),
      card: box(260, 130, 920, 520),
      hamburger: box(266.8, 30, 18.4, 18.4),
    };
    const arrows = computeFirstRunArrows(layout);
    assert.equal(arrows.import.tip.x, 995);
    assert.equal(arrows.add.tip.x, 1097);
    assert.equal(arrows.setup.tip.x, 276);
    assert.ok(arrows.import.tip.x < arrows.add.tip.x);
  });

  it("draws tall outward-bowing desktop curves starting near each button", () => {
    const layout: FirstRunLayout = {
      viewportWidth: 1440,
      viewportHeight: 900,
      importButton: box(950, 234, 80, 44),
      addButton: box(1042, 234, 105, 44),
      mainNote: box(960, 398, 188, 58),
      secondNote: box(300, 420, 190, 49),
      card: box(260, 92, 920, 438),
      hamburger: box(266.8, 30, 18.4, 18.4),
    };
    const arrows = computeFirstRunArrows(layout);
    const points = (d: string) => {
      const nums = [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
      const out: { x: number; y: number }[] = [];
      for (let i = 0; i + 1 < nums.length; i += 2) out.push({ x: nums[i]!, y: nums[i + 1]! });
      return out;
    };
    const left = points(arrows.import.line);
    const right = points(arrows.add.line);
    const leftMid = left[Math.floor(left.length / 2)]!;
    const rightMid = right[Math.floor(right.length / 2)]!;
    assert.equal(left[0]!.x, 978);
    assert.equal(right[0]!.x, 1080.5);
    assert.ok(Math.abs(left[0]!.y - (layout.mainNote.top - 10)) < 0.01);
    assert.ok(leftMid.x < 978 - 8, "left desktop arrow bows outward left");
    assert.ok(rightMid.x > 1080.5 + 8, "right desktop arrow bows outward right");
    assert.ok(layout.importButton.bottom + 7 - left[0]!.y < -70, "tall desktop curve");
  });

  it("styles the notes, glyph, overlay and arrow colours", () => {
    assert.match(css, /:root,\s*\[data-theme="light"\]\s*\{[^}]*--first-run-arrow: #c2557a;/);
    assert.match(css, /\[data-theme="dark"\]\s*\{[^}]*--first-run-arrow: var\(--accent\);/);
    assert.match(css, /\.first-run-arrows\s*\{[^}]*pointer-events: none;/);
    assert.match(
      css,
      /\.first-run-arrows path\s*\{[^}]*stroke: var\(--first-run-arrow\);[^}]*stroke-width: 2\.6;/
    );
    assert.match(css, /\.first-run-main\s*\{[^}]*font-size: 1\.45rem;[^}]*font-weight: 600;/);
    assert.match(css, /\.first-run-sub\s*\{[^}]*font-size: 1\.08rem;[^}]*font-weight: 400;/);
    assert.match(
      css,
      /\.first-run-sub\s*\{[^}]*margin: 1\.4rem 0 0 0\.5rem;[^}]*text-align: left;/
    );
  });
});
