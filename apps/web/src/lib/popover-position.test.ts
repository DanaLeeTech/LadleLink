import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { computePopoverPosition, POPOVER_GAP, POPOVER_MARGIN } from "./popover-position";

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, "../styles.css"), "utf8");
const readerPage = readFileSync(join(here, "../pages/ReaderPage.tsx"), "utf8");
const reviewPage = readFileSync(join(here, "../pages/ThermomixReviewPage.tsx"), "utf8");

function rect(left: number, top: number, width: number, height: number) {
  return { left, top, right: left + width, bottom: top + height, width, height };
}

function assertInside(
  position: { left: number; top: number },
  size: { width: number; height: number },
  viewport: { width: number; height: number }
) {
  assert.ok(position.left >= POPOVER_MARGIN, `left ${position.left} >= ${POPOVER_MARGIN}`);
  assert.ok(position.top >= POPOVER_MARGIN, `top ${position.top} >= ${POPOVER_MARGIN}`);
  assert.ok(
    position.left + size.width <= viewport.width - POPOVER_MARGIN,
    `right ${position.left + size.width} <= ${viewport.width - POPOVER_MARGIN}`
  );
  assert.ok(
    position.top + size.height <= viewport.height - POPOVER_MARGIN,
    `bottom ${position.top + size.height} <= ${viewport.height - POPOVER_MARGIN}`
  );
}

describe("popover positioning", () => {
  const viewport = { width: 390, height: 844 };
  const menu = { width: 144, height: 56 };

  it("opens below and right-aligned for a button on the right", () => {
    const anchor = rect(320, 100, 44, 44);
    const pos = computePopoverPosition(anchor, menu, viewport);
    assert.equal(pos.side, "below");
    assert.equal(pos.top, 150);
    assert.equal(pos.left, 320 + 44 - 144);
    assertInside(pos, menu, viewport);
  });

  it("keeps the menu inside the left edge when the button wraps to the next row", () => {
    const anchor = rect(16, 200, 44, 44);
    const pos = computePopoverPosition(anchor, menu, viewport);
    assert.equal(pos.left, 16);
    assert.ok(pos.left >= POPOVER_MARGIN);
    assertInside(pos, menu, viewport);
  });

  it("keeps the menu inside the left edge with an 8px margin at the very edge", () => {
    const anchor = rect(0, 200, 44, 44);
    const pos = computePopoverPosition(anchor, menu, viewport);
    assert.equal(pos.left, POPOVER_MARGIN);
    assertInside(pos, menu, viewport);
  });

  it("keeps the menu inside the right edge for a button at or past the right edge", () => {
    const anchor = rect(360, 200, 44, 44);
    const pos = computePopoverPosition(anchor, menu, viewport);
    assert.equal(pos.left, viewport.width - POPOVER_MARGIN - menu.width);
    assertInside(pos, menu, viewport);
  });

  it("clamps a popover wider than a narrow viewport", () => {
    const narrow = { width: 320, height: 568 };
    const wide = { width: 320, height: 100 };
    const anchor = rect(268, 100, 44, 44);
    const pos = computePopoverPosition(anchor, wide, narrow);
    assert.equal(pos.maxWidth, narrow.width - POPOVER_MARGIN * 2);
    assert.ok(pos.left >= POPOVER_MARGIN);
    assert.ok(pos.left + pos.maxWidth <= narrow.width - POPOVER_MARGIN);
  });

  it("flips above the button near the bottom of the viewport", () => {
    const anchor = rect(300, 780, 44, 44);
    const pos = computePopoverPosition(anchor, menu, viewport);
    assert.equal(pos.side, "above");
    assert.equal(pos.top, 780 - POPOVER_GAP - menu.height);
    assertInside(pos, menu, viewport);
  });

  it("clamps a tall popover between top and bottom margins", () => {
    const tall = { width: 144, height: 300 };
    const anchor = rect(16, 60, 44, 44);
    const pos = computePopoverPosition(anchor, tall, viewport);
    assert.ok(pos.top >= POPOVER_MARGIN);
    assert.ok(pos.top + tall.height <= viewport.height - POPOVER_MARGIN);
  });

  it("keeps fixed menus free of parent overflow and max-sized to the viewport", () => {
    assert.match(
      css,
      /\.more-menu-list\s*\{[^}]*position:\s*fixed;[^}]*max-width:\s*calc\(100vw - 16px\);[^}]*overflow-y:\s*auto;/
    );
    assert.match(
      css,
      /\.tm-popover\s*\{[^}]*position:\s*fixed;[^}]*max-width:\s*calc\(100vw - 16px\);[^}]*overflow-y:\s*auto;/
    );
    assert.match(readerPage, /usePopoverPosition\(menuOpen, moreButtonRef, moreMenuRef\)/);
    assert.match(
      readerPage,
      /usePopoverPosition\(thermomixPopoverOpen, thermomixOptionsButtonRef, thermomixPopoverRef\)/
    );
    assert.match(
      reviewPage,
      /usePopoverPosition\(moreActionsOpen, moreActionsButtonRef, moreActionsMenuRef\)/
    );
    assert.match(reviewPage, /ref=\{moreActionsMenuRef\}/);
    assert.doesNotMatch(css, /\.tm-more-actions-list\s*\{[^}]*(?:top|bottom|right):/);
  });
});
