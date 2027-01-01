import { useLayoutEffect, type RefObject } from "react";

export const POPOVER_MARGIN = 8;
export const POPOVER_GAP = 6;

export interface PopoverBox {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PopoverPosition {
  left: number;
  top: number;
  maxWidth: number;
  maxHeight: number;
  side: "above" | "below";
}

/**
 * Places a fixed popover near its trigger, right-aligned first, then clamped so it
 * keeps an 8px margin inside the viewport on every side.
 */
export function computePopoverPosition(
  anchor: PopoverBox,
  popover: Pick<PopoverBox, "width" | "height">,
  viewport: { width: number; height: number },
  margin = POPOVER_MARGIN,
  gap = POPOVER_GAP
): PopoverPosition {
  const maxWidth = Math.max(0, viewport.width - margin * 2);
  const maxHeight = Math.max(0, viewport.height - margin * 2);
  const width = Math.min(popover.width, maxWidth);
  const height = Math.min(popover.height, maxHeight);

  let left = anchor.right - width;
  if (left < margin) left = anchor.left;
  left = Math.min(Math.max(left, margin), viewport.width - margin - width);

  const below = anchor.bottom + gap;
  const above = anchor.top - gap - height;
  let top: number;
  let side: "above" | "below";
  if (below + height <= viewport.height - margin) {
    top = below;
    side = "below";
  } else if (above >= margin) {
    top = above;
    side = "above";
  } else {
    top = Math.min(Math.max(below, margin), viewport.height - margin - height);
    side = anchor.top > viewport.height / 2 ? "above" : "below";
  }

  return { left, top, maxWidth, maxHeight, side };
}

/** Keep an open fixed-position popover inside the viewport as the page moves or resizes. */
export function usePopoverPosition(
  open: boolean,
  anchorRef: RefObject<HTMLElement | null>,
  popoverRef: RefObject<HTMLElement | null>
): void {
  useLayoutEffect(() => {
    if (!open) return;
    const popover = popoverRef.current;
    const anchor = anchorRef.current;
    if (!popover || !anchor) return;

    let frame = 0;
    const place = () => {
      const anchorRect = anchor.getBoundingClientRect();
      const popoverRect = popover.getBoundingClientRect();
      const position = computePopoverPosition(
        anchorRect,
        popoverRect,
        { width: window.innerWidth, height: window.innerHeight },
        POPOVER_MARGIN,
        POPOVER_GAP
      );
      popover.style.left = `${Math.round(position.left)}px`;
      popover.style.top = `${Math.round(position.top)}px`;
      popover.style.right = "auto";
      popover.style.bottom = "auto";
      popover.style.maxWidth = `${Math.floor(position.maxWidth)}px`;
      popover.style.maxHeight = `${Math.floor(position.maxHeight)}px`;
    };
    const schedule = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };

    place();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    observer?.observe(popover);
    observer?.observe(anchor);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    window.visualViewport?.addEventListener("scroll", schedule);
    return () => {
      if (frame) window.cancelAnimationFrame(frame);
      observer?.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      window.visualViewport?.removeEventListener("scroll", schedule);
    };
  }, [open, anchorRef, popoverRef]);
}
